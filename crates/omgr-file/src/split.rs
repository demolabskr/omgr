//! 큰 자료를 여러 파일이나 시트로 나누고 ZIP으로 묶는다.
//!
//! 파일을 하나씩 만들므로 부르는 쪽은 그 사이에 진행률을 알리거나 멈출 수 있다.

use std::collections::{HashMap, VecDeque};
use std::io::{Cursor, Write as _};

use serde::{Deserialize, Serialize};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::convert::ValueType;
use crate::error::FileError;
use crate::inspect::Format;
use crate::name::{NameValues, file_name};
use crate::total;
use crate::value::Value;
use crate::write::{JsonShape, OutBook, OutColumn, OutSheet, WriteOptions, write};

/// 엑셀의 시트 하나에 들어가는 행. 머리글도 센다.
const XLSX_ROWS: usize = 1_048_576;
/// 정하지 않았을 때 한 묶음에 넣을 자료의 행 수.
const DEFAULT_ROWS: usize = 100_000;

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SplitInto {
    #[default]
    Files,
    /// XLSX에서만 쓴다.
    Sheets,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SplitPlan {
    /// 한 묶음에 넣을 자료의 행 수. 머리글과 합계 행은 세지 않는다. 정하지 않으면 100,000이다.
    pub rows: Option<usize>,
    pub into: SplitInto,
    /// 파일 하나의 최대 크기. 넘으면 반으로 나눠 다시 만든다.
    pub max_bytes: Option<usize>,
    /// 첫 시트를 먼저 끊을 구간. 비면 행 수로만 나눈다.
    pub sections: Vec<Section>,
    /// 있으면 구간마다의 합계를 모은 시트나 파일을 끝에 더한다. JSON에는 더하지 않는다.
    pub overview: Option<Overview>,
}

/// 첫 시트의 앞에서부터 차례로 끊은 구간. 값, 날짜나 묶음마다 하나다.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default)]
pub struct Section {
    pub name: String,
    pub rows: usize,
}

/// 구간마다의 건수와 합계를 모은 표의 이름.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default)]
pub struct Overview {
    /// 시트나 파일의 이름.
    pub name: String,
    /// 구간의 이름을 적는 열의 제목.
    pub section: String,
    /// 건수를 적는 열의 제목.
    pub count: String,
    /// 전체를 더한 행의 이름.
    pub total: String,
}

/// 만든 파일 하나.
#[derive(Clone, Debug, PartialEq)]
pub struct Part {
    pub bytes: Vec<u8>,
    /// 머리글, 소계와 합계 행을 뺀 자료의 행 수.
    pub rows: usize,
    /// 이 파일에 담은 구간의 이름. 구간으로 나누지 않았으면 빈 글자다.
    pub section: String,
}

/// 자료를 나눠 하나씩 파일로 만든다.
#[derive(Debug)]
pub struct Splitter {
    options: WriteOptions,
    max_bytes: Option<usize>,
    into: SplitInto,
    /// 하위 행을 상위 행과 떼지 않는다.
    whole: bool,
    /// 구간의 이름과 그 파일의 내용.
    waiting: VecDeque<(String, OutBook)>,
}

impl Splitter {
    pub fn new(book: OutBook, options: WriteOptions, plan: &SplitPlan) -> Result<Self, FileError> {
        let rows = plan.rows.unwrap_or(DEFAULT_ROWS);
        let mut most = usize::MAX;
        if rows == 0 {
            return Err(FileError::option("split.rows"));
        }
        if plan.max_bytes == Some(0) {
            return Err(FileError::option("split.maxBytes"));
        }
        if plan.into == SplitInto::Sheets && options.format != Format::Xlsx {
            return Err(FileError::option("split.into"));
        }
        if options.format == Format::Xlsx {
            // 머리글과 합계 행의 자리를 남긴다.
            let heads = book.sheets.iter().flat_map(|sheet| &sheet.heads);
            let heads = heads.map(|head| head.row as usize + head.rows as usize);
            most = XLSX_ROWS - 1 - heads.max().unwrap_or(1).min(XLSX_ROWS / 2);
        }
        let whole = options.format == Format::Json && options.json.shape == JsonShape::Tree;
        let mut sheets = book.sheets.into_iter();
        let first = sheets.next().ok_or_else(|| FileError::option("sheets"))?;
        // JSON은 자료만 담으므로 계산한 표를 함께 넣지 않는다.
        let overview = plan
            .overview
            .as_ref()
            .filter(|_| options.format != Format::Json && !plan.sections.is_empty())
            .map(|labels| overview(&first, &plan.sections, labels));
        let sections = cut(first, &plan.sections)?;
        let waiting = match plan.into {
            SplitInto::Sheets => {
                let mut all: Vec<OutSheet> = sections
                    .into_iter()
                    .chain(sheets.map(|sheet| (String::new(), sheet)))
                    .flat_map(|(_, sheet)| numbered(pieces(sheet, rows, most, whole)))
                    .collect();
                all.extend(overview);
                VecDeque::from([(String::new(), OutBook { sheets: all })])
            }
            SplitInto::Files => {
                let mut books: VecDeque<(String, OutBook)> = sections
                    .into_iter()
                    .flat_map(|(name, sheet)| {
                        pieces(sheet, rows, most, whole)
                            .into_iter()
                            .map(move |sheet| {
                                let sheets = vec![sheet];
                                (name.clone(), OutBook { sheets })
                            })
                    })
                    .collect();
                // 함께 넣는 다른 시트는 같은 행이 두 번 나가지 않게 첫 파일에만 넣는다.
                if let Some((_, book)) = books.front_mut() {
                    book.sheets.extend(
                        sheets.flat_map(|sheet| numbered(pieces(sheet, rows, most, whole))),
                    );
                }
                books.extend(overview.map(|sheet| {
                    let name = sheet.name.clone();
                    let sheets = vec![sheet];
                    (name, OutBook { sheets })
                }));
                books
            }
        };
        Ok(Self {
            options,
            max_bytes: plan.max_bytes,
            into: plan.into,
            waiting,
            whole,
        })
    }

    /// 남은 파일 수. 크기 때문에 더 나누면 늘어난다.
    #[must_use]
    pub fn left(&self) -> usize {
        self.waiting.len()
    }

    /// 다음 파일을 만든다. 남은 것이 없으면 `None`이다.
    pub fn next_part(&mut self) -> Result<Option<Part>, FileError> {
        while let Some((section, mut book)) = self.waiting.pop_front() {
            let bytes = write(&book, &self.options)?;
            if self.max_bytes.is_none_or(|max| bytes.len() <= max) {
                let rows = book.sheets.iter().map(OutSheet::count).sum();
                return Ok(Some(Part {
                    bytes,
                    rows,
                    section,
                }));
            }
            let single = book
                .sheets
                .iter()
                .all(|sheet| middle(sheet, self.whole).is_none());
            if book.sheets.len() > 1 && (single || self.into == SplitInto::Sheets) {
                // 시트를 나눠 담는다. 순서와 이름은 그대로 둔다.
                let sheets = book.sheets.split_off(book.sheets.len().div_ceil(2));
                self.waiting
                    .push_front((section.clone(), OutBook { sheets }));
                self.waiting.push_front((section, book));
                continue;
            }
            // 가장 긴 시트를 나눠도 넘치면 받을 수 있는 파일을 만들 수 없다.
            let longest = (0..book.sheets.len())
                .filter_map(|at| middle(&book.sheets[at], self.whole).map(|half| (at, half)))
                .max_by_key(|(at, _)| book.sheets[*at].rows.len());
            let Some((at, half)) = longest else {
                return Err(FileError::limit("bytes"));
            };
            // 뒤의 시트는 나눈 뒷부분을 따라간다. 파일을 이어 읽으면 행의 순서가 그대로다.
            let after = book.sheets.split_off(at + 1);
            if let Some(sheet) = book.sheets.last_mut() {
                let later = sheet.split_off(half);
                let sheets = std::iter::once(later).chain(after).collect();
                self.waiting
                    .push_front((section.clone(), OutBook { sheets }));
            }
            self.waiting.push_front((section, book));
        }
        Ok(None)
    }
}

/// 구간마다 시트로 끊는다. 구간이 없으면 그대로 하나다.
fn cut(mut sheet: OutSheet, sections: &[Section]) -> Result<Vec<(String, OutSheet)>, FileError> {
    if sections.is_empty() {
        return Ok(vec![(String::new(), sheet)]);
    }
    if sections.iter().map(|section| section.rows).sum::<usize>() != sheet.rows.len() {
        return Err(FileError::option("split.sections"));
    }
    let mut parts = Vec::with_capacity(sections.len());
    // 뒤에서부터 떼어 남은 행을 구간마다 옮기지 않는다.
    for section in sections.iter().rev() {
        let mut part = sheet.split_off(sheet.rows.len() - section.rows);
        part.name.clone_from(&section.name);
        parts.push((section.name.clone(), part));
    }
    parts.reverse();
    Ok(parts)
}

/// 구간마다의 건수와 합계. 마지막 행은 소계를 더한 것이 아니라 자료를 모두 다시 센 것이다.
fn overview(sheet: &OutSheet, sections: &[Section], labels: &Overview) -> OutSheet {
    let totals: Vec<usize> = (0..sheet.columns.len())
        .filter(|at| sheet.columns[*at].total.is_some())
        .collect();
    let line = |name: &str, from: usize, to: usize| {
        let part = |list: &[u8]| list.get(from..to).unwrap_or_default().to_vec();
        let marks = part(&sheet.marks);
        let rows = sheet.rows.get(from..to).unwrap_or_default();
        let count = rows.len() - marks.iter().filter(|mark| **mark != 0).count();
        let mut found = total::totals(sheet, rows, &marks);
        let mut line = vec![Value::text(name), Value::Number(count as f64)];
        line.extend(totals.iter().map(|at| std::mem::take(&mut found[*at])));
        line
    };
    let mut from = 0;
    let rows: Vec<Vec<Value>> = sections
        .iter()
        .map(|section| {
            let to = from + section.rows;
            let row = line(&section.name, from, to);
            from = to;
            row
        })
        .collect();
    let column = |key: &str, title: &str, kind: ValueType| OutColumn {
        key: key.to_owned(),
        title: title.to_owned(),
        kind: Some(kind),
        ..OutColumn::default()
    };
    let mut columns = vec![
        column("section", &labels.section, ValueType::Text),
        column("count", &labels.count, ValueType::Number),
    ];
    columns.extend(totals.iter().map(|at| OutColumn {
        total: None,
        link: None,
        image: None,
        ..sheet.columns[*at].clone()
    }));
    OutSheet {
        name: labels.name.clone(),
        columns,
        marks: vec![2; rows.len()],
        rows,
        summary: Some(line(&labels.total, 0, sheet.rows.len())),
        ..OutSheet::default()
    }
}

/// `at`번째 줄이 상위 행이 없는 행인지.
fn is_top(sheet: &OutSheet, at: usize) -> bool {
    sheet.levels.get(at).is_none_or(|level| *level == 0)
}

/// 시트를 둘로 나눌 자리. `whole`이면 한가운데에서 가장 가까운 최상위 행이다. 나눌 수 없으면 `None`이다.
fn middle(sheet: &OutSheet, whole: bool) -> Option<usize> {
    let half = sheet.rows.len().div_ceil(2);
    (1..sheet.rows.len())
        .filter(|at| !whole || is_top(sheet, *at))
        .min_by_key(|at| at.abs_diff(half))
}

/// 자료 `size`행마다 끊는다. 제목과 소계는 세지 않지만 한 조각의 줄은 모두 합쳐 `most`를 넘지 않는다.
/// `whole`이면 하위 행이 상위 행과 떨어지지 않도록 최상위 행에서만 끊는다. 그래서 조각이 더 길 수 있다.
fn pieces(mut sheet: OutSheet, size: usize, most: usize, whole: bool) -> Vec<OutSheet> {
    let mut cuts = Vec::new();
    // 지금 조각의 첫 줄, 자료의 수, 바로 앞에 이어진 제목의 첫 줄.
    let (mut start, mut count, mut title) = (0, 0, None);
    for at in 0..sheet.rows.len() {
        let mark = sheet.marks.get(at).copied().unwrap_or(0);
        if mark == 1 {
            title = title.or(Some(at));
        } else if mark == 0 && count >= size && (!whole || is_top(&sheet, at)) {
            // 제목은 그 아래의 자료를 따라간다.
            start = title.unwrap_or(at);
            count = 0;
            cuts.push(start);
        }
        if at - start >= most {
            start = at;
            count = 0;
            cuts.push(at);
        }
        if mark != 1 {
            title = None;
        }
        count += usize::from(mark == 0);
    }
    let mut parts = Vec::with_capacity(cuts.len() + 1);
    // 뒤에서부터 떼어 앞의 행을 여러 번 옮기지 않는다.
    for at in cuts.into_iter().rev() {
        parts.push(sheet.split_off(at));
    }
    parts.push(sheet);
    parts.reverse();
    parts
}

/// 둘 이상이면 이름에 순번을 붙인다. 정렬해도 순서가 맞게 자릿수를 맞춘다.
fn numbered(mut parts: Vec<OutSheet>) -> Vec<OutSheet> {
    let count = parts.len();
    if count > 1 {
        let digits = count.to_string().len();
        for (at, sheet) in parts.iter_mut().enumerate() {
            sheet.name = format!("{:0digits$} {}", at + 1, sheet.name);
        }
    }
    parts
}

/// 파일을 ZIP 하나로 묶는다. 이름은 겹치지 않아야 한다. 만든 시각은 적지 않는다.
pub fn bundle<'a>(
    files: impl IntoIterator<Item = (&'a str, &'a [u8])>,
) -> Result<Vec<u8>, FileError> {
    // 메모리에 쓰므로 이름이 겹치거나 ZIP의 한도를 넘을 때만 실패한다.
    let failed = |_| FileError::limit("bytes");
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in files {
        // XLSX는 이미 압축된 파일이다.
        let method = if bytes.starts_with(b"PK") {
            CompressionMethod::Stored
        } else {
            CompressionMethod::Deflated
        };
        let options = SimpleFileOptions::default().compression_method(method);
        zip.start_file(name, options).map_err(failed)?;
        zip.write_all(bytes)
            .map_err(|_| FileError::limit("bytes"))?;
    }
    Ok(zip.finish().map_err(failed)?.into_inner())
}

/// 나눈 파일과 묶음의 이름.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PartNames {
    pub files: Vec<String>,
    pub bundle: String,
}

/// 파일마다 담은 구간의 이름으로 파일의 이름을 짓는다. 구간이 없으면 빈 글자를 준다.
///
/// 템플릿에 `{groupName}`이나 `{partNumber}`가 없으면 필요한 만큼 끝에 붙인다. 순번은 구간마다 새로 센다.
/// 묶음의 이름에는 둘 다 없다.
#[must_use]
pub fn part_names(template: &str, values: &NameValues, sections: &[String]) -> PartNames {
    let mut values = values.clone();
    let mut files = Vec::with_capacity(sections.len());
    let mut sizes: HashMap<&str, u32> = HashMap::new();
    for section in sections {
        *sizes.entry(section).or_default() += 1;
    }
    let mut seen: HashMap<&str, u32> = HashMap::new();
    for section in sections {
        let number = seen.entry(section).or_default();
        *number += 1;
        let several = sizes.get(section.as_str()).is_some_and(|size| *size > 1);
        let mut own = template.to_owned();
        if !section.is_empty() && !template.contains("{groupName}") {
            own.push_str("_{groupName}");
        }
        if (several || section.is_empty()) && !template.contains("{partNumber}") {
            own.push_str("_{partNumber}");
        }
        values.group_name = Some(section.clone()).filter(|name| !name.is_empty());
        values.part_number = Some(*number);
        let name = file_name(&own, &values);
        values.taken.push(name.clone());
        files.push(name);
    }
    values.group_name = None;
    values.part_number = None;
    values.taken.clear();
    let whole = file_name(template, &values);
    let stem = whole
        .rsplit_once('.')
        .map_or(whole.as_str(), |(stem, _)| stem);
    PartNames {
        bundle: format!("{stem}.zip"),
        files,
    }
}
