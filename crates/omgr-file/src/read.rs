//! 읽기 옵션과 읽은 결과.

use serde::{Deserialize, Deserializer, Serialize};

use crate::encoding::{self, EncodingGuess};
use crate::error::{ErrorCode, FileError, Limits, too_long};
use crate::inspect::{Format, Inspection, SheetInfo, inspect};
use crate::pictures::Picture;
use crate::table::{Cell, Grid, Header, Row, Shape, Table, check_names};
use crate::{csv, json, xlsx};

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EmptyRows {
    #[default]
    Keep,
    Drop,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CsvRead {
    pub encoding: Option<String>,
    pub delimiter: Option<String>,
    /// 큰따옴표로 감싼 칸을 푸는지. 기본 `true`.
    pub quote: Option<bool>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct JsonRead {
    pub path: Option<String>,
    pub keys: Option<Vec<String>>,
    /// 하위 행이 든 배열의 이름. 정하면 상위 행 뒤에 하위 행을 이어 읽는다.
    pub children: Option<String>,
    /// 한 줄에 값 하나(JSON Lines)로 읽는지. 정하지 않으면 검사한 대로다.
    pub lines: Option<bool>,
}

/// 셀에 저장된 값과 표시 형식을 적용한 글자 가운데 읽을 것.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Values {
    #[default]
    Raw,
    Display,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Merged {
    #[default]
    First,
    Repeat,
}

/// 숨긴 행, 열과 시트는 켜야만 읽는다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct XlsxRead {
    pub values: Values,
    pub merged: Merged,
    pub hidden_rows: bool,
    pub hidden_columns: bool,
    pub hidden_sheets: bool,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReadOptions {
    pub format: Option<Format>,
    /// 없으면 보이는 첫 시트.
    pub sheet: Option<String>,
    /// 바깥 `None`은 추측, 안쪽 `None`은 머리글 없음이다. JSON에서는 없는 것과 `null`로 구분한다.
    #[serde(deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub header: Option<Option<Header>>,
    pub empty_rows: EmptyRows,
    pub trim: bool,
    pub csv: CsvRead,
    pub json: JsonRead,
    pub xlsx: XlsxRead,
    /// CSV로 내보낼 때 붙인 보호 문자를 떼는지. 기본 `true`.
    pub unguard: Option<bool>,
}

fn present<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Option<Header>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

/// 셀의 자리. 행과 열은 1부터 센다.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Place {
    pub row: u32,
    pub column: u32,
}

/// 셀의 하이퍼링크. 엔진은 주소를 열지 않는다.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Link {
    pub row: u32,
    pub column: u32,
    pub address: String,
}

/// 병합한 범위. 행과 열은 1부터 센다.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct MergedRange {
    pub row: u32,
    pub column: u32,
    pub rows: u32,
    pub columns: u32,
}

/// 읽으면서 빼거나 바꾼 것. 사용자가 확인할 내용이다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Notes {
    /// 숨겨서 뺀 수.
    pub hidden_rows: u32,
    pub hidden_columns: u32,
    pub hidden_sheets: u32,
    /// 병합한 범위의 수.
    pub merged: u32,
    /// 앞의 100개. 머리글의 이름이 어느 칸에서 왔는지 견줄 때 쓴다.
    pub merged_list: Vec<MergedRange>,
    /// 저장된 결과가 없는 수식 셀의 수와 앞의 100개 자리.
    pub unresolved: u32,
    pub unresolved_at: Vec<Place>,
    /// 링크의 수와 앞의 100개.
    pub links: u32,
    pub link_list: Vec<Link>,
    /// 겹친 머리글.
    pub duplicates: Vec<String>,
    /// JSON 글자로 남긴 배열 셀의 수.
    pub nested: u32,
}

/// 읽은 파일.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workbook {
    pub format: Format,
    pub sheets: Vec<SheetInfo>,
    /// 읽은 시트.
    pub sheet: Option<String>,
    pub table: Table,
    pub notes: Notes,
    /// 쓴 머리글의 자리. 머리글이 없거나 JSON이면 `None`이다.
    pub header: Option<Header>,
    /// 머리글을 부르는 쪽이 정했거나 추측이 분명한지.
    pub header_sure: bool,
    /// 읽은 인코딩. `sure`가 `false`면 사용자가 고를 때까지 확정하지 않는다.
    pub encoding: Option<EncodingGuess>,
    pub delimiter: Option<String>,
}

/// 파일을 읽는다. 형식을 주지 않으면 내용으로 정한다.
pub fn read(bytes: &[u8], options: &ReadOptions, limits: &Limits) -> Result<Workbook, FileError> {
    let inspection = inspect("", bytes, limits)?;
    read_inspected(bytes, &inspection, options, limits)
}

/// 검사를 마친 파일. 옵션을 바꿔 다시 읽을 때 압축 구조를 되풀이해 확인하지 않는다.
#[derive(Clone, Debug)]
pub struct Source {
    name: String,
    bytes: Vec<u8>,
    limits: Limits,
    inspection: Inspection,
}

impl Source {
    pub fn open(name: &str, bytes: Vec<u8>, limits: Limits) -> Result<Self, FileError> {
        let inspection = inspect(name, &bytes, &limits)?;
        Ok(Self {
            name: name.to_owned(),
            bytes,
            limits,
            inspection,
        })
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn inspection(&self) -> &Inspection {
        &self.inspection
    }

    pub fn read(&self, options: &ReadOptions) -> Result<Workbook, FileError> {
        read_inspected(&self.bytes, &self.inspection, options, &self.limits)
    }

    /// 시트에 붙인 그림. XLSX가 아니면 비어 있다.
    pub fn pictures(&self, options: &XlsxRead) -> Result<Vec<Picture>, FileError> {
        if self.inspection.format != Format::Xlsx {
            return Ok(Vec::new());
        }
        match xlsx::open(&self.bytes, &self.limits, true)? {
            xlsx::Opened::Xlsx(mut package) => package.pictures(options),
            xlsx::Opened::Other(_) => Err(FileError::damaged()),
        }
    }

    /// [`Picture::id`]의 내용.
    pub fn picture(&self, id: &str) -> Result<Vec<u8>, FileError> {
        match xlsx::open(&self.bytes, &self.limits, true)? {
            xlsx::Opened::Xlsx(mut package) => package.picture(id, &self.limits),
            xlsx::Opened::Other(_) => Err(FileError::damaged()),
        }
    }
}

/// 머리글 위에 있는 행을 셀 때 더 받는 수.
const HEADER_ROOM: usize = 1_000;

fn read_inspected(
    bytes: &[u8],
    inspection: &Inspection,
    options: &ReadOptions,
    limits: &Limits,
) -> Result<Workbook, FileError> {
    let format = options.format.unwrap_or(inspection.format);
    // 글자 파일은 어느 쪽으로든 읽어 볼 수 있지만 XLSX는 아니다.
    if (format == Format::Xlsx) != (inspection.format == Format::Xlsx) {
        return Err(FileError::new(ErrorCode::TypeMismatch).detail(inspection.format.as_str()));
    }
    let room = match options.header {
        Some(Some(header)) => header.row.saturating_add(header.rows) as usize,
        _ => HEADER_ROOM,
    };
    let max_rows = limits.rows.saturating_add(room);
    let mut book = Workbook {
        format,
        sheets: inspection.sheets.clone(),
        sheet: None,
        table: Table::default(),
        notes: Notes::default(),
        header: None,
        header_sure: true,
        encoding: None,
        delimiter: None,
    };
    let mut shape = Shape {
        header: options.header,
        drop_empty: options.empty_rows == EmptyRows::Drop,
        trim: options.trim,
        limits,
    };
    let grid = match format {
        Format::Xlsx => read_xlsx(bytes, options, limits, max_rows, &mut book)?,
        Format::Csv => {
            let (text, guess) = encoding::decode(bytes, options.csv.encoding.as_deref())?;
            let delimiter = match options.csv.delimiter.as_deref() {
                Some(text) => delimiter(text)?,
                None => csv::detect_delimiter(&text),
            };
            book.encoding = Some(guess);
            book.delimiter = Some(delimiter.to_string());
            let mut rows = csv::parse(
                &text,
                delimiter,
                options.csv.quote.unwrap_or(true),
                limits,
                max_rows,
            )?;
            if options.unguard.unwrap_or(true) {
                unguard(&mut rows);
            }
            Grid {
                rows,
                ..Grid::default()
            }
        }
        Format::Json => {
            let (text, guess) = encoding::decode(bytes, None)?;
            book.encoding = Some(guess);
            let lines = options.json.lines.unwrap_or(inspection.lines);
            let text = if lines {
                json::joined(&text)?.into()
            } else {
                text
            };
            let path = options.json.path.as_deref().filter(|_| !lines);
            let parsed = json::parse(
                &text,
                path.unwrap_or(""),
                options.json.keys.as_deref(),
                options.json.children.as_deref(),
                limits,
            )?;
            book.notes.nested = parsed.nested;
            if parsed.headers.is_some() {
                shape.header = Some(None);
            }
            Grid {
                rows: parsed.rows,
                names: parsed.headers.unwrap_or_default(),
                ..Grid::default()
            }
        }
    };
    let shaped = grid.shape(&shape)?;
    book.table = shaped.table;
    book.header = shaped.header;
    book.header_sure = shaped.sure;
    book.notes.hidden_rows = shaped.hidden_rows;
    book.notes.hidden_columns = shaped.hidden_columns;
    book.notes.duplicates = shaped.duplicates;
    check_names(&book.table.headers, limits)?;
    Ok(book)
}

fn read_xlsx(
    bytes: &[u8],
    options: &ReadOptions,
    limits: &Limits,
    max_rows: usize,
    book: &mut Workbook,
) -> Result<Grid, FileError> {
    let xlsx::Opened::Xlsx(mut package) = xlsx::open(bytes, limits, true)? else {
        return Err(FileError::damaged());
    };
    let shown = |hidden: bool| options.xlsx.hidden_sheets || !hidden;
    let index = match &options.sheet {
        // 숨긴 시트는 이름을 적어도 켜지 않으면 읽지 않는다.
        Some(name) => package
            .sheets
            .iter()
            .position(|sheet| sheet.name == *name && shown(sheet.hidden))
            .ok_or_else(|| FileError::option("sheet"))?,
        None => package
            .sheets
            .iter()
            .position(|sheet| shown(sheet.hidden))
            .ok_or_else(|| FileError::new(ErrorCode::Empty))?,
    };
    let hidden = package
        .sheets
        .iter()
        .filter(|sheet| !shown(sheet.hidden))
        .count();
    book.notes.hidden_sheets = crate::error::count(hidden);
    book.sheet = package.sheets.get(index).map(|sheet| sheet.name.clone());
    package.read(index, &options.xlsx, limits, max_rows, &mut book.notes)
}

/// 구분자로 쓸 수 있는 글자 하나.
pub(crate) fn delimiter(text: &str) -> Result<char, FileError> {
    let mut letters = text.chars();
    match (letters.next(), letters.next()) {
        (Some(letter), None) if !matches!(letter, '"' | '\r' | '\n') => Ok(letter),
        _ => Err(FileError::option("csv.delimiter")),
    }
}

/// 수식으로 실행될 수 있는 첫 글자.
pub(crate) fn risky(text: &str) -> bool {
    text.starts_with(['=', '+', '-', '@', '\t', '\r', '\n'])
}

fn unguard(rows: &mut [Row]) {
    for cell in rows.iter_mut().flat_map(|row| &mut row.cells) {
        if let Cell::Text { value } = cell
            && let Some(rest) = value.strip_prefix('\'')
            && risky(rest.trim_start_matches('\''))
        {
            *cell = Cell::text(rest);
        }
    }
}

/// 셀 하나에 넣을 수 있는 길이인지.
pub(crate) fn fits(text: &str) -> bool {
    !too_long(text, crate::error::DEFAULT_TEXT)
}
