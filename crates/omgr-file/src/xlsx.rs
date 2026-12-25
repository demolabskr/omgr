//! XLSX 읽기. 셀은 calamine으로 읽고, calamine이 주지 않는 숨긴 행·열, 병합, 링크와
//! 결과가 없는 수식의 자리만 시트 XML을 한 번 훑어 찾는다.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap};
use std::io::{BufReader, Cursor, Read};
use std::sync::Arc;

use calamine::{DataRef, ExcelDateTime, Reader as _, Xlsx, XlsxError};
use quick_xml::events::{BytesStart, Event};
use zip::ZipArchive;
use zip::result::ZipError;

use crate::error::{ErrorCode, FileError, Limits, Position, count, too_long};
use crate::number_format::{self, Look};
use crate::read::{Link, Merged, MergedRange, Notes, Place, Values, XlsxRead};
use crate::stamp::{DAY, SERIAL_END, Stamp, StampKind};
use crate::table::{Area, Cell, Grid, Row};

/// 꾸러미에 든 부분의 최대 수. 이보다 많은 통합 문서는 정상이 아니다.
const MAX_PARTS: usize = 10_000;
/// 이보다 작은 부분은 압축률을 따지지 않는다. 짧고 되풀이되는 XML은 정상이어도 많이 줄어든다.
const RATIO_FLOOR: u64 = 1024 * 1024;
/// 엑셀이 허용하는 셀 서식의 수.
const MAX_STYLES: usize = 65_490;
/// 서식의 속성 하나의 길이. calamine이 서식마다 글꼴 이름을 복사하므로 긴 이름은 메모리를 크게 늘린다.
const MAX_STYLE_TEXT: usize = 1_024;
/// 알림에 자리를 적는 최대 수.
const MAX_LISTED: usize = 100;
const MAX_ADDRESS: usize = 2_048;
const MAX_MERGES: usize = 100_000;

pub(crate) struct Sheet {
    pub(crate) name: String,
    pub(crate) hidden: bool,
    pub(crate) path: String,
}

pub(crate) struct Package<'a> {
    bytes: &'a [u8],
    zip: ZipArchive<Cursor<&'a [u8]>>,
    pub(crate) sheets: Vec<Sheet>,
    date1904: bool,
}

pub(crate) type Xml<R> = quick_xml::Reader<BufReader<R>>;

pub(crate) fn xml<R: Read>(input: R) -> Xml<R> {
    let mut reader = quick_xml::Reader::from_reader(BufReader::new(input));
    let config = reader.config_mut();
    config.check_end_names = false;
    config.expand_empty_elements = false;
    reader
}

pub(crate) fn damaged<E>(_: E) -> FileError {
    // 원래 오류의 문구에는 셀 값이 들어 있을 수 있어 버린다.
    FileError::damaged()
}

fn zip_error(error: ZipError) -> FileError {
    match error {
        ZipError::UnsupportedArchive(ZipError::PASSWORD_REQUIRED) => {
            FileError::new(ErrorCode::Encrypted)
        }
        _ => FileError::damaged(),
    }
}

fn attribute<'e>(element: &'e BytesStart<'_>, name: &str) -> Option<Cow<'e, str>> {
    element
        .attributes()
        .with_checks(false)
        .flatten()
        .find(|attribute| {
            attribute.key.0 == name || attribute.key.local_name().into_inner() == name
        })
        .map(|attribute| attribute.value)
}

pub(crate) fn unescaped(element: &BytesStart<'_>, name: &str) -> Option<String> {
    let value = attribute(element, name)?;
    quick_xml::escape::unescape(&value)
        .ok()
        .map(Cow::into_owned)
}

fn flag(element: &BytesStart<'_>, name: &str) -> bool {
    attribute(element, name).is_some_and(|value| matches!(&*value, "1" | "true"))
}

/// 꾸러미의 종류. XLSX가 아니면 알아본 형식의 이름이다.
pub(crate) enum Opened<'a> {
    Xlsx(Box<Package<'a>>),
    Other(&'static str),
}

/// 압축 구조를 확인하고 시트 목록을 읽는다. `verified`는 같은 바이트를 이미 확인했을 때만 `true`다.
pub(crate) fn open<'a>(
    bytes: &'a [u8],
    limits: &Limits,
    verified: bool,
) -> Result<Opened<'a>, FileError> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(zip_error)?;
    if !verified {
        check_sizes(&mut zip, limits)?;
    }
    let mut package = Package {
        bytes,
        zip,
        sheets: Vec::new(),
        date1904: false,
    };
    if let Some(other) = package.kind()? {
        return Ok(Opened::Other(other));
    }
    if !verified {
        package.verify(limits)?;
    }
    package.read_workbook(limits)?;
    Ok(Opened::Xlsx(Box::new(package)))
}

/// 풀기 전에 목록에 적힌 크기를 본다.
fn check_sizes(zip: &mut ZipArchive<Cursor<&[u8]>>, limits: &Limits) -> Result<(), FileError> {
    if zip.len() > MAX_PARTS {
        return Err(FileError::damaged());
    }
    let mut total = 0_u64;
    for index in 0..zip.len() {
        let part = zip.by_index_raw(index).map_err(zip_error)?;
        if part.encrypted() {
            return Err(FileError::new(ErrorCode::Encrypted));
        }
        total = total.saturating_add(part.size());
        if total > limits.unpacked {
            return Err(FileError::limit("unpacked"));
        }
        if part.size() > RATIO_FLOOR && part.size() / part.compressed_size().max(1) > limits.ratio {
            return Err(FileError::limit("ratio"));
        }
    }
    Ok(())
}

impl<'a> Package<'a> {
    /// 이름이 같은 부분의 순번. 대소문자와 `\` 구분자의 차이는 봐준다.
    fn find(&self, path: &str) -> Option<usize> {
        self.zip.index_for_name(path).or_else(|| {
            self.zip.file_names().position(|name| {
                name.is_ok_and(|name| name.replace('\\', "/").eq_ignore_ascii_case(path))
            })
        })
    }

    /// 적힌 크기. 없는 부분이면 `None`이다.
    pub(crate) fn size(&mut self, path: &str) -> Result<Option<u64>, FileError> {
        let Some(index) = self.find(path) else {
            return Ok(None);
        };
        let part = self.zip.by_index_raw(index).map_err(zip_error)?;
        Ok(Some(part.size()))
    }

    pub(crate) fn part(&mut self, path: &str) -> Result<Option<impl Read>, FileError> {
        match self.find(path) {
            Some(index) => self.zip.by_index(index).map(Some).map_err(zip_error),
            None => Ok(None),
        }
    }

    /// XLSX면 `None`.
    fn kind(&mut self) -> Result<Option<&'static str>, FileError> {
        if self.find("[Content_Types].xml").is_none() {
            let mut kind = String::new();
            if let Some(part) = self.part("mimetype")? {
                part.take(256).read_to_string(&mut kind).map_err(damaged)?;
            }
            return Ok(Some(if kind.contains("opendocument.spreadsheet") {
                "ods"
            } else {
                "zip"
            }));
        }
        let mut types = String::new();
        if let Some(part) = self.part("[Content_Types].xml")? {
            part.take(4 * 1024 * 1024)
                .read_to_string(&mut types)
                .map_err(damaged)?;
        }
        for (mark, kind) in [
            ("spreadsheetml.sheet.main+xml", None),
            ("sheet.macroEnabled.main+xml", Some("xlsm")),
            ("ms-excel.sheet.binary", Some("xlsb")),
            ("spreadsheetml.template.main+xml", Some("xltx")),
            ("template.macroEnabled.main+xml", Some("xltm")),
            ("wordprocessingml", Some("docx")),
            ("presentationml", Some("pptx")),
        ] {
            if types.contains(mark) {
                return Ok(kind);
            }
        }
        Ok(Some("zip"))
    }

    /// 읽을 부분을 흘려 보며 적힌 크기가 맞는지 확인한다. 크기를 속인 파일은 calamine이 풀기 전에 걸러야 한다.
    fn verify(&mut self, limits: &Limits) -> Result<(), FileError> {
        for index in 0..self.zip.len() {
            let mut part = self.zip.by_index(index).map_err(zip_error)?;
            let name = part.name().map_err(zip_error)?.to_ascii_lowercase();
            if !name.ends_with(".xml") && !name.ends_with(".rels") {
                continue;
            }
            // 문자열과 서식의 수는 여는 순간 모두 메모리에 올라가므로 먼저 센다. 문자열 하나에 태그가 넷 이상 든다.
            let max_tags = if name.ends_with("sharedstrings.xml") {
                limits.cells.saturating_mul(8)
            } else {
                usize::MAX
            };
            let size = part.size();
            let mut read = 0_u64;
            let mut tags = 0_usize;
            let mut buffer = [0; 16 * 1024];
            loop {
                let found = part.read(&mut buffer).map_err(damaged)?;
                if found == 0 {
                    break;
                }
                read += found as u64;
                if read > size {
                    return Err(FileError::damaged());
                }
                if max_tags < usize::MAX {
                    tags += buffer[..found].iter().filter(|byte| **byte == b'<').count();
                    if tags > max_tags {
                        return Err(FileError::limit("cells"));
                    }
                }
            }
            if read != size {
                return Err(FileError::damaged());
            }
            drop(part);
            if name.ends_with("styles.xml") {
                self.check_styles(index)?;
            }
        }
        Ok(())
    }

    fn check_styles(&mut self, index: usize) -> Result<(), FileError> {
        let mut reader = xml(self.zip.by_index(index).map_err(zip_error)?);
        let mut buffer = Vec::new();
        let mut styles = 0;
        loop {
            buffer.clear();
            match reader.read_event_into(&mut buffer).map_err(damaged)? {
                Event::Start(element) | Event::Empty(element) => {
                    styles += usize::from(element.local_name().into_inner() == "xf");
                    // `cellStyleXfs`와 `cellXfs`를 함께 센다.
                    let long = element
                        .attributes()
                        .with_checks(false)
                        .flatten()
                        .any(|attribute| attribute.value.len() > MAX_STYLE_TEXT);
                    if long || styles > MAX_STYLES * 2 {
                        return Err(FileError::damaged());
                    }
                }
                Event::Eof => return Ok(()),
                _ => {}
            }
        }
    }

    /// `rels`의 `(종류, 대상)`을 id로 찾는다. 대상은 꾸러미 안의 경로로 바꾸고 바깥 주소는 그대로 둔다.
    pub(crate) fn relations(
        &mut self,
        path: &str,
    ) -> Result<HashMap<String, (String, String)>, FileError> {
        let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
        let separator = if folder.is_empty() { "" } else { "/" };
        let file = format!("{folder}{separator}_rels/{name}.rels");
        let mut found = HashMap::new();
        let Some(part) = self.part(&file)? else {
            return Ok(found);
        };
        let mut reader = xml(part);
        let mut buffer = Vec::new();
        loop {
            buffer.clear();
            match reader.read_event_into(&mut buffer).map_err(damaged)? {
                Event::Start(element) | Event::Empty(element)
                    if element.local_name().into_inner() == "Relationship" =>
                {
                    let (Some(id), Some(kind), Some(target)) = (
                        unescaped(&element, "Id"),
                        unescaped(&element, "Type"),
                        unescaped(&element, "Target"),
                    ) else {
                        continue;
                    };
                    let external = attribute(&element, "TargetMode")
                        .is_some_and(|mode| mode.eq_ignore_ascii_case("external"));
                    let target = if external {
                        target
                    } else if let Some(absolute) = target.strip_prefix('/') {
                        absolute.to_owned()
                    } else {
                        climb(&format!("{folder}{separator}{target}"))
                    };
                    found.insert(id, (kind, target));
                }
                Event::Eof => return Ok(found),
                _ => {}
            }
        }
    }

    fn read_workbook(&mut self, limits: &Limits) -> Result<(), FileError> {
        let main = self
            .relations("")?
            .into_values()
            .find(|(kind, _)| kind.ends_with("/officeDocument"))
            .map(|(_, target)| target)
            .ok_or_else(FileError::damaged)?;
        let relations = self.relations(&main)?;
        let mut sheets = Vec::new();
        let mut date1904 = false;
        let mut reader = xml(self.part(&main)?.ok_or_else(FileError::damaged)?);
        let mut buffer = Vec::new();
        loop {
            buffer.clear();
            match reader.read_event_into(&mut buffer).map_err(damaged)? {
                Event::Start(element) | Event::Empty(element) => {
                    match element.local_name().into_inner() {
                        "sheet" => {
                            let name =
                                unescaped(&element, "name").ok_or_else(FileError::damaged)?;
                            // `id`를 이름으로 찾으면 `sheetId`가 아니라 `r:id`가 잡힌다.
                            let id = unescaped(&element, "id").ok_or_else(FileError::damaged)?;
                            let (kind, path) = relations.get(&id).ok_or_else(FileError::damaged)?;
                            // 차트만 있는 시트에는 행이 없다.
                            if !kind.ends_with("/worksheet") {
                                continue;
                            }
                            if sheets.len() >= limits.sheets {
                                return Err(FileError::limit("sheets"));
                            }
                            sheets.push(Sheet {
                                name,
                                hidden: attribute(&element, "state")
                                    .is_some_and(|state| &*state != "visible"),
                                path: path.clone(),
                            });
                        }
                        "workbookPr" => date1904 |= flag(&element, "date1904"),
                        _ => {}
                    }
                }
                Event::Eof => break,
                _ => {}
            }
        }
        drop(reader);
        self.sheets = sheets;
        self.date1904 = date1904;
        Ok(())
    }

    /// 시트 하나를 읽는다. `max_rows`는 머리글까지 넣은 행의 상한이다.
    pub(crate) fn read(
        &mut self,
        sheet: usize,
        options: &XlsxRead,
        limits: &Limits,
        max_rows: usize,
        notes: &mut Notes,
    ) -> Result<Grid, FileError> {
        let sheet = self.sheets.get(sheet).ok_or_else(FileError::damaged)?;
        let (name, path) = (sheet.name.clone(), sheet.path.clone());
        let extra = self.scan(&path, limits)?;
        let rows = self.cells(&name, options, limits, max_rows, &extra, notes)?;

        notes.merged = count(extra.merge_count);
        notes.merged_list = extra
            .merged
            .iter()
            .take(MAX_LISTED)
            .map(|(from, to)| MergedRange {
                row: from.0 + 1,
                column: from.1 + 1,
                rows: to.0 - from.0 + 1,
                columns: to.1 - from.1 + 1,
            })
            .collect();
        notes.links = count(extra.link_count);
        if !extra.links.is_empty() {
            let relations = self.relations(&path)?;
            notes.link_list = extra
                .links
                .into_iter()
                .map(|(place, id, location)| {
                    let address = id
                        .and_then(|id| relations.get(&id))
                        .map(|(_, target)| target.clone())
                        .or_else(|| location.map(|location| format!("#{location}")))
                        .unwrap_or_default();
                    Link {
                        row: place.0 + 1,
                        column: place.1 + 1,
                        address: address.chars().take(MAX_ADDRESS).collect(),
                    }
                })
                .collect();
        }

        let merged: Vec<_> = extra
            .merged
            .iter()
            .map(|(from, to)| ((from.0 + 1, from.1 as usize), (to.0 + 1, to.1 as usize)))
            .collect();
        let rows = if options.merged == Merged::Repeat {
            repeat(rows, &merged, limits, max_rows)?
        } else {
            rows
        };
        Ok(Grid {
            rows: rows
                .into_iter()
                .map(|(number, cells)| Row { number, cells })
                .collect(),
            hidden_rows: if options.hidden_rows {
                Default::default()
            } else {
                extra.hidden_rows.into_iter().map(|row| row + 1).collect()
            },
            hidden_columns: if options.hidden_columns {
                Default::default()
            } else {
                // 범위가 시트 전체여도 읽을 수 있는 열까지만 센다.
                extra
                    .hidden_columns
                    .into_iter()
                    .flat_map(|(from, to)| from as usize..=(to as usize).min(limits.columns))
                    .collect()
            },
            merged,
            sparse: true,
            names: Vec::new(),
            date1904: self.date1904,
        })
    }

    /// 셀 값을 뺀 나머지를 모은다.
    fn scan(&mut self, path: &str, limits: &Limits) -> Result<Extra, FileError> {
        let mut extra = Extra::default();
        let mut reader = xml(self.part(path)?.ok_or_else(FileError::damaged)?);
        let mut buffer = Vec::with_capacity(1024);
        // 자리를 적지 않은 행과 셀은 바로 앞의 다음 자리다. calamine과 같은 규칙이다.
        let (mut row, mut column) = (0_u32, 0_u32);
        let mut place = (0, 0);
        let (mut formula, mut value) = (false, false);
        // 값의 글자를 기다리는 중인지와 셀이 글자(`t="str"`)인지.
        let (mut inside, mut text) = (false, false);
        let mut visited = 0_usize;
        loop {
            buffer.clear();
            let event = reader.read_event_into(&mut buffer).map_err(damaged)?;
            let (element, empty) = match &event {
                Event::Start(element) => (element, false),
                Event::Empty(element) => (element, true),
                Event::End(element) => {
                    match element.local_name().into_inner() {
                        "row" => (row, column) = (row.saturating_add(1), 0),
                        "c" => {
                            if formula && !value {
                                extra.unresolved.push(place);
                            }
                            column = column.saturating_add(1);
                        }
                        "v" => inside = false,
                        _ => {}
                    }
                    continue;
                }
                // `<v></v>`처럼 자리만 있으면 결과가 아니다.
                Event::Text(content) => {
                    value |= inside && !content.as_ref().trim_ascii().is_empty();
                    continue;
                }
                Event::GeneralRef(_) => {
                    value |= inside;
                    continue;
                }
                Event::Eof => break,
                _ => continue,
            };
            match element.local_name().into_inner() {
                "c" => {
                    visited += 1;
                    // 서식만 있는 빈칸도 시간을 쓴다. 정상 파일이 걸리지 않게 두 배까지 받는다.
                    if visited > limits.cells.saturating_mul(2) {
                        return Err(FileError::limit("cells"));
                    }
                    place = match attribute(element, "r") {
                        Some(text) => {
                            let place = reference(&text).ok_or_else(FileError::damaged)?;
                            column = place.1;
                            place
                        }
                        None => (row, column),
                    };
                    (formula, value) = (false, false);
                    inside = false;
                    text = attribute(element, "t").is_some_and(|kind| &*kind == "str");
                    if empty {
                        column = column.saturating_add(1);
                    }
                }
                "f" => formula = true,
                "is" => value = true,
                // 글자 셀의 빈 결과는 빈 글자를 돌려준 수식이다.
                "v" if text => value = true,
                "v" => inside = !empty,
                "row" => {
                    if let Some(number) = attribute(element, "r") {
                        row = number
                            .parse::<u32>()
                            .ok()
                            .and_then(|number| number.checked_sub(1))
                            .ok_or_else(FileError::damaged)?;
                    }
                    if flag(element, "hidden") {
                        extra.hidden_rows.push(row);
                    }
                    if empty {
                        (row, column) = (row.saturating_add(1), 0);
                    }
                }
                "col" if flag(element, "hidden") => {
                    let at = |name| {
                        attribute(element, name)
                            .and_then(|text| text.parse::<u32>().ok())
                            .and_then(|number| number.checked_sub(1))
                    };
                    if let (Some(from), Some(to)) = (at("min"), at("max"))
                        && extra.hidden_columns.len() < 20_000
                    {
                        extra.hidden_columns.push((from, to));
                    }
                }
                "mergeCell" => {
                    // 잘못된 범위는 병합하지 않은 것으로 본다. 값은 셀에 그대로 있다.
                    if let Some(range) = attribute(element, "ref").and_then(|text| range(&text)) {
                        extra.merge_count += 1;
                        if extra.merged.len() < MAX_MERGES {
                            extra.merged.push(range);
                        }
                    }
                }
                "hyperlink" => {
                    if let Some((from, _)) = attribute(element, "ref").and_then(|text| range(&text))
                    {
                        extra.link_count += 1;
                        if extra.links.len() < MAX_LISTED {
                            extra.links.push((
                                from,
                                unescaped(element, "id"),
                                unescaped(element, "location"),
                            ));
                        }
                    }
                }
                _ => {}
            }
        }
        extra.unresolved.sort_unstable();
        Ok(extra)
    }

    fn cells(
        &self,
        name: &str,
        options: &XlsxRead,
        limits: &Limits,
        max_rows: usize,
        extra: &Extra,
        notes: &mut Notes,
    ) -> Result<BTreeMap<u32, Vec<Cell>>, FileError> {
        let mut book: Xlsx<_> = Xlsx::new(Cursor::new(self.bytes)).map_err(read_error)?;
        let mut reader = book.worksheet_cells_reader(name).map_err(read_error)?;
        let looks: Vec<Look> = reader
            .styles()
            .iter()
            .map(|style| {
                style
                    .number_format
                    .as_ref()
                    .map_or_else(Look::default, |format| {
                        Look::new(&format.format_code, format.format_id)
                    })
            })
            .collect();
        let fallback = Look::default();
        let display = options.values == Values::Display;
        // 같은 공유 문자열은 한 번만 만든다. 서로 다른 글자가 많으면 표가 커지기만 하므로 상한을 둔다.
        let mut shared: HashMap<usize, Arc<str>> = HashMap::new();
        let mut rows: BTreeMap<u32, Vec<Cell>> = BTreeMap::new();
        let mut current: (u32, Vec<Cell>) = (0, Vec::new());
        let (mut cells, mut bytes) = (0_usize, 0_u64);
        while let Some((cell, style)) = reader.next_cell_with_style_id().map_err(read_error)? {
            let (row, column) = cell.get_position();
            let look = looks.get(style).unwrap_or(&fallback);
            let too_wide = || FileError::limit("text").at(Position::cell(row + 1, column as usize));
            // 결과가 빈 오류나 날짜 셀은 calamine이 빈칸으로 주지 않으므로 값을 보기 전에 가린다.
            let value = match cell.get_value() {
                _ if extra.unresolved.binary_search(&(row, column)).is_ok() => {
                    notes.unresolved += 1;
                    if notes.unresolved_at.len() < MAX_LISTED {
                        notes.unresolved_at.push(Place {
                            row: row + 1,
                            column: column + 1,
                        });
                    }
                    Cell::Unresolved
                }
                DataRef::Empty => continue,
                DataRef::SharedString(text) => {
                    if too_long(text, limits.text) {
                        return Err(too_wide());
                    }
                    let key = text.as_ptr() as usize;
                    let value = match shared.get(&key) {
                        Some(value) => value.clone(),
                        None => {
                            let value: Arc<str> = Arc::from(*text);
                            if shared.len() < 100_000 {
                                shared.insert(key, value.clone());
                            }
                            value
                        }
                    };
                    Cell::Text { value }
                }
                DataRef::String(text) => {
                    if too_long(text, limits.text) {
                        return Err(too_wide());
                    }
                    Cell::text(text)
                }
                DataRef::Bool(value) => Cell::Bool { value: *value },
                DataRef::Int(value) => Cell::number(*value as f64),
                DataRef::Float(value) => number(*value, look, display, self.date1904),
                DataRef::DateTime(value) => date(value, look, display, self.date1904),
                DataRef::DateTimeIso(text) | DataRef::DurationIso(text) => {
                    match Stamp::parse(text, None) {
                        Ok(value) => Cell::Date { value },
                        Err(_) if too_long(text, limits.text) => return Err(too_wide()),
                        Err(_) => Cell::text(text),
                    }
                }
                DataRef::Error(error) => Cell::Error {
                    value: Arc::from(error.to_string()),
                },
            };
            let value = match value {
                Cell::Bool { value } if display => Cell::text(if value { "TRUE" } else { "FALSE" }),
                other => other,
            };
            let index = column as usize;
            if index >= limits.columns {
                return Err(FileError::limit("columns").at(Position::cell(row + 1, index)));
            }
            if let Cell::Text { value } = &value {
                bytes += value.len() as u64;
                if bytes > limits.unpacked {
                    return Err(FileError::limit("unpacked"));
                }
            }
            if current.0 != row + 1 {
                let (number, line) = std::mem::take(&mut current);
                if number > 0 {
                    rows.insert(number, line);
                }
                // 순서가 뒤섞인 파일은 앞에서 읽던 행을 잇는다.
                current = (row + 1, rows.remove(&(row + 1)).unwrap_or_default());
                if rows.len() >= max_rows {
                    return Err(FileError::limit("rows"));
                }
            }
            let line = &mut current.1;
            if line.len() <= index {
                cells += index + 1 - line.len();
                if cells > limits.cells {
                    return Err(FileError::limit("cells"));
                }
                line.resize(index + 1, Cell::Missing);
            }
            line[index] = value;
        }
        if current.0 > 0 {
            rows.insert(current.0, current.1);
        }
        Ok(rows)
    }
}

/// 병합한 범위의 모든 칸에 첫 셀의 값을 넣는다. 자료가 끝난 아래로는 넓히지 않는다.
fn repeat(
    mut rows: BTreeMap<u32, Vec<Cell>>,
    merged: &[Area],
    limits: &Limits,
    max_rows: usize,
) -> Result<BTreeMap<u32, Vec<Cell>>, FileError> {
    let Some(last) = rows.keys().next_back().copied() else {
        return Ok(rows);
    };
    let mut filled = 0_usize;
    for (from, to) in merged {
        let Some(value) = rows
            .get(&from.0)
            .and_then(|row| row.get(from.1))
            .filter(|cell| !cell.is_blank())
            .cloned()
        else {
            continue;
        };
        let end = to.0.min(last);
        let right = to.1.min(limits.columns.saturating_sub(1));
        // 겹친 범위를 수만 개 넣어 시간을 끌지 못하게 채우기 전에 센다.
        let area = (end - from.0 + 1) as usize * (right + 1);
        filled = filled.saturating_add(area);
        if filled > limits.cells {
            return Err(FileError::limit("cells"));
        }
        for number in from.0..=end {
            let row = rows.entry(number).or_default();
            if row.len() <= right {
                row.resize(right + 1, Cell::Missing);
            }
            row[from.1..=right].fill(value.clone());
        }
        if rows.len() > max_rows {
            return Err(FileError::limit("rows"));
        }
    }
    Ok(rows)
}

/// `xl/worksheets/../drawings/a.xml`의 `..`을 푼다.
fn climb(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    parts.join("/")
}

type At = (u32, u32);

#[derive(Default)]
struct Extra {
    hidden_rows: Vec<u32>,
    hidden_columns: Vec<At>,
    merged: Vec<(At, At)>,
    merge_count: usize,
    /// 자리, 관계 id와 문서 안의 자리.
    links: Vec<(At, Option<String>, Option<String>)>,
    link_count: usize,
    /// 결과가 없는 수식. 행과 열의 순서다.
    unresolved: Vec<At>,
}

/// `C5`를 0부터 센 행과 열로.
fn reference(text: &str) -> Option<At> {
    let letters = text.bytes().take_while(u8::is_ascii_alphabetic).count();
    if !(1..=3).contains(&letters) || text.len() - letters > 7 {
        return None;
    }
    let column = text[..letters].bytes().fold(0_u32, |column, letter| {
        column * 26 + u32::from(letter.to_ascii_uppercase() - b'A') + 1
    });
    let row = text[letters..].parse::<u32>().ok()?;
    ((1..=16_384).contains(&column) && (1..=1_048_576).contains(&row))
        .then(|| (row - 1, column - 1))
}

fn range(text: &str) -> Option<(At, At)> {
    let (from, to) = text.split_once(':').unwrap_or((text, text));
    let (from, to) = (reference(from)?, reference(to)?);
    (from.0 <= to.0 && from.1 <= to.1).then_some((from, to))
}

fn read_error(error: XlsxError) -> FileError {
    match error {
        XlsxError::Password => FileError::new(ErrorCode::Encrypted),
        XlsxError::Zip(error) => zip_error(error),
        _ => FileError::damaged(),
    }
}

fn number(value: f64, look: &Look, display: bool, date1904: bool) -> Cell {
    if !value.is_finite() {
        return Cell::text(&value.to_string());
    }
    if display {
        if let Some(text) = number_format::apply(&look.code, value, date1904) {
            return Cell::text(&text);
        }
        return Cell::text(&crate::decimal::number_text(value));
    }
    Cell::number(value)
}

fn date(value: &ExcelDateTime, look: &Look, display: bool, date1904: bool) -> Cell {
    let serial = value.as_f64();
    let clock_only = value.is_duration() || look.time && !look.date;
    let stamp = if clock_only && (value.is_duration() || serial < 1.0) {
        // 경과 시간은 하루를 넘을 수 있다. 엑셀의 일련번호를 벗어나면 숫자로 둔다.
        (0.0..SERIAL_END)
            .contains(&serial)
            .then(|| Stamp::time((serial * DAY as f64).round() as i64))
    } else {
        Stamp::from_serial(serial, date1904).map(|stamp| {
            if look.time && stamp.kind() == StampKind::Date {
                stamp.with_time(0)
            } else {
                stamp
            }
        })
    };
    let Some(stamp) = stamp else {
        return number(serial, &Look::default(), display, date1904);
    };
    if display {
        let text = number_format::apply(&look.code, serial, date1904);
        return Cell::text(&text.unwrap_or_else(|| stamp.to_string().replace('T', " ")));
    }
    Cell::Date { value: stamp }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn reads_references() {
        assert_eq!(reference("A1"), Some((0, 0)));
        assert_eq!(reference("xfd1048576"), Some((1_048_575, 16_383)));
        for text in [
            "",
            "A",
            "1",
            "A0",
            "XFE1",
            "A1048577",
            "AAAA1",
            "A-1",
            "가1",
            "A99999999999",
        ] {
            assert_eq!(reference(text), None, "{text}");
        }
        assert_eq!(range("B2:A1"), None);
        assert_eq!(range("A1"), Some(((0, 0), (0, 0))));
    }
}
