//! 셀을 열의 자료형으로 바꾼다.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::compare::Mode;
use crate::decimal::{Decimal, Round, number_text};
use crate::error::{DEFAULT_TEXT, too_long};
use crate::stamp::{DAY, DateOrder, Stamp, StampKind, Unread};
use crate::table::{Cell, Row, Table};
use crate::value::Value;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ValueType {
    #[default]
    Text,
    Number,
    Boolean,
    Date,
    Datetime,
    Time,
}

/// 자료형을 정하는 방법. `identifier` 열은 언제나 글자다.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Detect {
    #[default]
    Column,
    /// 값마다 추측한다. 앞자리가 0이거나 15자리를 넘는 숫자는 식별자일 수 있어 글자로 둔다.
    Auto,
    Text,
}

/// 빈 셀의 처리.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Empty {
    #[default]
    Keep,
    Null,
    /// 길이가 0인 글자. 글자를 담지 못하는 자료형에서는 `null`과 같다.
    Blank,
    Default,
    Error,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Percent {
    /// `12.5%`를 0.125로 읽는다.
    #[default]
    Ratio,
    /// `12.5%`를 12.5로 읽는다.
    Number,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NumberRule {
    /// 기본 `.`
    pub decimal: Option<String>,
    /// 기본 `,`. 소수점이 `,`면 `.`이다. 빈 글자면 천 단위를 받지 않는다.
    pub group: Option<String>,
    /// 떼고 읽을 통화 표시. 없으면 [`CURRENCY`]를 받는다.
    pub currency: Option<Vec<String>>,
    pub percent: Percent,
    /// 남길 소수 자릿수.
    pub digits: Option<usize>,
    pub round: Round,
    /// 배정밀도로 바꾸지 않고 십진수 글자로 둔다.
    pub exact: bool,
}

/// 따로 정하지 않았을 때 받는 통화 표시.
pub const CURRENCY: [&str; 9] = ["₩", "￦", "$", "€", "£", "¥", "￥", "원", "KRW"];

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Unix {
    Seconds,
    Milliseconds,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DateRule {
    /// 먼저 맞춰 볼 형식. 맞지 않으면 널리 쓰는 표기로 읽는다.
    pub formats: Vec<String>,
    pub order: Option<DateOrder>,
    pub unix: Option<Unix>,
    /// 시간대가 적혀 있지 않은 값의 시간대. UTC에서의 분이다.
    pub zone: Option<i16>,
    /// 바꿀 시간대. 없으면 원본의 시간대로 둔다.
    pub to: Option<i16>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub struct Choice {
    pub value: String,
    pub label: String,
}

/// 열 하나의 변환 규칙.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ColumnRule {
    pub key: String,
    #[serde(rename = "type")]
    pub kind: ValueType,
    pub identifier: bool,
    pub required: bool,
    /// 기본 `true`.
    pub nullable: Option<bool>,
    pub empty: Empty,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default: Option<Value>,
    pub null_text: Vec<String>,
    pub number: NumberRule,
    pub date: DateRule,
    pub options: Vec<Choice>,
    /// 글자 열의 최대 길이. 없으면 32,767자다. UTF-16 단위로 센다.
    pub max_length: Option<usize>,
}

impl ColumnRule {
    /// 새 행에서 값이 없을 때.
    pub(crate) fn fresh(&self) -> ConvertedCell {
        match &self.default {
            Some(value) => ConvertedCell::value(value.clone()),
            None => self.null(),
        }
    }

    fn null(&self) -> ConvertedCell {
        if self.required {
            ConvertedCell::code(CellCode::Required)
        } else if self.nullable == Some(false) {
            ConvertedCell::code(CellCode::NullNotAllowed)
        } else {
            ConvertedCell::value(Value::Null)
        }
    }
}

/// 머리글의 순번과 열의 키. 한 머리글을 두 열에 연결하면 일시를 날짜와 시각으로 나누고,
/// 두 머리글을 `datetime` 열 하나에 연결하면 날짜와 시각을 합친다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub struct Mapping {
    pub header: usize,
    pub key: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ConvertPlan {
    pub mapping: Vec<Mapping>,
    pub rules: Vec<ColumnRule>,
    pub detect: Detect,
    pub row_key: Option<String>,
    /// `append`면 모든 행이 새 행이므로 없는 값을 바로 기본값이나 `null`로 채우고 필수값을 확인한다.
    /// 다른 방식에서는 기존 행이 있는지 아는 비교에서 한다.
    pub mode: Mode,
    /// 합계 행의 이름. 표의 마지막 행이 이 이름과 숫자뿐이면 자료로 보지 않고 뺀 행으로 시작한다.
    pub total_labels: Vec<String>,
    /// 묶음 제목의 건수와 소계의 앞뒤 글자. `(4건)`이면 `["(", "건)"]`이고 `대구 소계`면 `["", " 소계"]`다.
    pub heading_marks: Vec<[String; 2]>,
    pub subtotal_marks: Vec<[String; 2]>,
}

/// 내보낼 때 계산해 넣은 것으로 보이는 행의 순번. 묶음의 제목, 소계와 마지막의 합계다.
pub(crate) fn derived_rows(table: &Table, plan: &ConvertPlan) -> Vec<usize> {
    let mut found = grouping_rows(table, plan);
    if is_footer(table, &plan.total_labels) {
        found.push(table.rows.len() - 1);
    }
    found
}

/// 묶은 모습으로 내보낸 파일은 늘 묶음의 제목으로 시작한다. 첫 행이 제목이 아니면 묶은 파일로 보지 않는다.
fn grouping_rows(table: &Table, plan: &ConvertPlan) -> Vec<usize> {
    let mut names: Vec<&str> = Vec::new();
    let mut found = Vec::new();
    for (at, row) in table.rows.iter().enumerate() {
        let Some(label) = lone_label(row) else {
            if at == 0 {
                break;
            }
            continue;
        };
        if let Some(name) = heading_name(label, &plan.heading_marks) {
            names.push(name);
            found.push(at);
        } else if at == 0 {
            break;
        } else if plan.subtotal_marks.iter().any(|[before, after]| {
            // 제목은 `지역 대구`이고 소계는 `대구 소계`다.
            label
                .strip_prefix(before.as_str())
                .and_then(|rest| rest.split_once(after.as_str()))
                .is_some_and(|(own, rest)| {
                    is_result(rest) && names.iter().any(|name| ends_with_name(name, own))
                })
        }) {
            found.push(at);
        }
    }
    found
}

/// 글자가 든 첫 칸. 나머지 칸에 계산한 결과로 볼 수 없는 글자가 있으면 `None`이다.
fn lone_label(row: &Row) -> Option<&str> {
    let mut label = None;
    for cell in &row.cells {
        match cell {
            Cell::Missing | Cell::Null | Cell::Number { .. } | Cell::Date { .. } => {}
            Cell::Text { value } => {
                let text = value.trim();
                if label.is_none() {
                    label = Some(text).filter(|text| !text.is_empty());
                } else if !is_result(text) {
                    return None;
                }
            }
            _ => return None,
        }
    }
    label
}

/// 묶음 제목에서 건수를 뺀 이름. 건수 뒤에는 소계만 올 수 있다.
fn heading_name<'a>(label: &'a str, marks: &[[String; 2]]) -> Option<&'a str> {
    marks.iter().find_map(|[before, after]| {
        let (name, rest) = label.rsplit_once(before.as_str())?;
        let (count, rest) = rest.split_once(after.as_str())?;
        (is_amount(count) && is_result(rest)).then_some(name.trim())
    })
}

fn ends_with_name(title: &str, name: &str) -> bool {
    title
        .strip_suffix(name)
        .is_some_and(|before| before.is_empty() || before.ends_with(' '))
}

/// 소계로 적은 글자인지. 비었거나 숫자이고, `평균 3.2`처럼 이름이 앞에 붙을 수 있다.
fn is_result(text: &str) -> bool {
    let text = text.trim();
    text.is_empty() || is_amount(text) || text.rsplit(' ').next().is_some_and(is_amount)
}

/// 표의 마지막 행이 내보낸 합계인지. 이름이 든 칸 하나를 빼고 모두 비었거나 숫자여야 한다.
fn is_footer(table: &Table, labels: &[String]) -> bool {
    let [_, .., last] = table.rows.as_slice() else {
        return false;
    };
    let mut named = false;
    for cell in &last.cells {
        match cell {
            Cell::Missing | Cell::Null | Cell::Number { .. } => {}
            Cell::Text { value } => {
                let text = value.trim();
                if labels.iter().any(|label| label == text) {
                    if std::mem::replace(&mut named, true) {
                        return false;
                    }
                } else if !text.is_empty() && !is_amount(text) {
                    return false;
                }
            }
            _ => return false,
        }
    }
    named
}

/// 통화와 천 단위 구분이 섞인 숫자인지. 값을 바꾸지 않고 모양만 본다.
fn is_amount(text: &str) -> bool {
    let currency = CURRENCY.map(str::to_owned);
    plain(text, '.', Some(','), &currency).is_some()
        || plain(text, ',', Some('.'), &currency).is_some()
}

/// 값이 바뀐 까닭.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Note {
    Rounded,
    /// 배정밀도로 나타낼 수 없어 값이 달라졌다.
    Inexact,
    Trimmed,
    /// 시간대를 바꿔 벽시계가 달라졌다.
    Zone,
    /// 대체 문자열을 `null`로 읽었다.
    Null,
    /// 날짜 열이어서 시각을 버렸다.
    Time,
}

/// 값을 받지 못한 까닭.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CellCode {
    Required,
    NumberInvalid,
    DateInvalid,
    DateAmbiguous,
    BooleanInvalid,
    OptionUnknown,
    NullNotAllowed,
    EmptyNotAllowed,
    FormulaWithoutResult,
    CellError,
    TextTooLong,
    KeyMissing,
    KeyDuplicate,
    KeyExists,
    KeyNotFound,
    /// 기존 자료에 같은 키가 둘 이상 있어 어느 행인지 알 수 없다.
    KeyAmbiguous,
    /// 앱의 검사 함수나 서버가 정한 코드.
    Other(String),
}

impl CellCode {
    const KNOWN: [Self; 16] = [
        Self::Required,
        Self::NumberInvalid,
        Self::DateInvalid,
        Self::DateAmbiguous,
        Self::BooleanInvalid,
        Self::OptionUnknown,
        Self::NullNotAllowed,
        Self::EmptyNotAllowed,
        Self::FormulaWithoutResult,
        Self::CellError,
        Self::TextTooLong,
        Self::KeyMissing,
        Self::KeyDuplicate,
        Self::KeyExists,
        Self::KeyNotFound,
        Self::KeyAmbiguous,
    ];

    pub fn as_str(&self) -> &str {
        match self {
            Self::Required => "REQUIRED",
            Self::NumberInvalid => "NUMBER_INVALID",
            Self::DateInvalid => "DATE_INVALID",
            Self::DateAmbiguous => "DATE_AMBIGUOUS",
            Self::BooleanInvalid => "BOOLEAN_INVALID",
            Self::OptionUnknown => "OPTION_UNKNOWN",
            Self::NullNotAllowed => "NULL_NOT_ALLOWED",
            Self::EmptyNotAllowed => "EMPTY_NOT_ALLOWED",
            Self::FormulaWithoutResult => "FORMULA_WITHOUT_RESULT",
            Self::CellError => "CELL_ERROR",
            Self::TextTooLong => "TEXT_TOO_LONG",
            Self::KeyMissing => "KEY_MISSING",
            Self::KeyDuplicate => "KEY_DUPLICATE",
            Self::KeyExists => "KEY_EXISTS",
            Self::KeyNotFound => "KEY_NOT_FOUND",
            Self::KeyAmbiguous => "KEY_AMBIGUOUS",
            Self::Other(code) => code,
        }
    }

    pub fn from_code(code: &str) -> Self {
        Self::KNOWN
            .into_iter()
            .find(|known| known.as_str() == code)
            .unwrap_or_else(|| Self::Other(code.to_owned()))
    }
}

impl Serialize for CellCode {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

impl<'de> Deserialize<'de> for CellCode {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        String::deserialize(deserializer).map(|code| Self::from_code(&code))
    }
}

/// 같은 키가 있는 다른 행.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct RowPlace {
    /// [`Converted::rows`]의 순번.
    pub index: u32,
    /// 파일의 순번.
    pub source: u32,
    pub number: u32,
}

/// 셀이나 행의 오류. `raw`는 화면에 보일 원본 글자이므로 기록에 남기지 않는다.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct CellError {
    pub code: CellCode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<Arc<str>>,
    /// 가능한 해석.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub candidates: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub places: Vec<RowPlace>,
    /// 앱이나 서버가 적은 까닭.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl CellError {
    pub(crate) fn new(code: CellCode) -> Self {
        Self {
            code,
            raw: None,
            candidates: Vec::new(),
            places: Vec::new(),
            message: None,
        }
    }
}

/// 바꾼 셀. 값이 없고 오류도 없으면 기존 값을 그대로 둔다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct ConvertedCell {
    #[serde(default, skip_serializing_if = "Value::is_missing")]
    pub value: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<Note>,
    #[serde(default, flatten, skip_serializing_if = "Option::is_none")]
    pub error: Option<Box<CellError>>,
}

impl ConvertedCell {
    fn value(value: Value) -> Self {
        Self {
            value,
            note: None,
            error: None,
        }
    }

    fn error(error: CellError) -> Self {
        Self {
            value: Value::Missing,
            note: None,
            error: Some(Box::new(error)),
        }
    }

    fn code(code: CellCode) -> Self {
        Self::error(CellError::new(code))
    }

    fn failed(code: CellCode, cell: &Cell) -> Self {
        Self::error(CellError {
            raw: Some(cell.label()),
            ..CellError::new(code)
        })
    }

    fn note(mut self, note: Option<Note>) -> Self {
        self.note = note;
        self
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct ConvertedRow {
    /// 파일의 순번. [`convert`]는 언제나 0이다.
    #[serde(default)]
    pub source: u32,
    /// 원본의 행 번호.
    pub number: u32,
    /// [`Converted::columns`]와 순서가 같다.
    pub cells: Vec<ConvertedCell>,
}

/// 규칙을 바꾸라는 권고. 지금은 `exact` 하나다.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Advice {
    pub key: String,
    pub code: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Converted {
    /// 연결한 열과, 연결하지 않았어도 필수이거나 기본값이 있는 열의 규칙.
    pub columns: Vec<ColumnRule>,
    pub row_key: Option<String>,
    pub rows: Vec<ConvertedRow>,
    pub advice: Vec<Advice>,
}

/// 표를 열의 자료형으로 바꾼다. 잘못된 값은 오류로 남기고 나머지를 계속 바꾼다.
///
/// 규칙이 없는 연결은 글자 열로 보고, 없는 머리글을 가리키는 연결은 누락한 항목으로 본다.
pub fn convert(table: &Table, plan: &ConvertPlan) -> Converted {
    let mut converter = Converter::new(plan, &[&plan.mapping]);
    let mut rows = Vec::with_capacity(table.rows.len());
    converter.table(
        0,
        table,
        &plan.mapping,
        plan.mode == Mode::Append,
        &mut rows,
    );
    converter.finish(plan, rows)
}

/// 여러 파일에 같은 규칙을 쓴다.
pub(crate) struct Converter {
    pub(crate) readers: Vec<CellReader>,
    detect: Detect,
}

impl Converter {
    pub(crate) fn new(plan: &ConvertPlan, mappings: &[&[Mapping]]) -> Self {
        let mapped: HashSet<&str> = mappings
            .iter()
            .flat_map(|mapping| mapping.iter().map(|entry| entry.key.as_str()))
            .collect();
        let mut known = HashSet::new();
        let mut readers: Vec<CellReader> = plan
            .rules
            .iter()
            .filter(|rule| {
                mapped.contains(rule.key.as_str()) || rule.required || rule.default.is_some()
            })
            .filter(|rule| known.insert(rule.key.as_str()))
            .map(|rule| CellReader::new(rule.clone()))
            .collect();
        for entry in mappings.iter().flat_map(|mapping| mapping.iter()) {
            if known.insert(&entry.key) {
                readers.push(CellReader::new(ColumnRule {
                    key: entry.key.clone(),
                    ..ColumnRule::default()
                }));
            }
        }
        Self {
            readers,
            detect: plan.detect,
        }
    }

    /// 표 하나를 바꿔 `rows` 뒤에 붙인다. `new`면 없는 값을 새 행의 값으로 채운다.
    pub(crate) fn table(
        &mut self,
        source: u32,
        table: &Table,
        mapping: &[Mapping],
        new: bool,
        rows: &mut Vec<ConvertedRow>,
    ) {
        let binds = bind(&self.readers, mapping);
        rows.reserve(table.rows.len());
        for row in &table.rows {
            let mut cells = Vec::with_capacity(self.readers.len());
            for (reader, bind) in self.readers.iter_mut().zip(&binds) {
                let mut cell = match *bind {
                    [Some(at), Some(with)] => reader.joined(
                        row.cells.get(at),
                        row.cells.get(with),
                        self.detect,
                        table.date1904,
                    ),
                    [Some(at), None] => match row.cells.get(at) {
                        Some(cell) => reader.read(cell, self.detect, table.date1904),
                        None => ConvertedCell::default(),
                    },
                    _ => ConvertedCell::default(),
                };
                if new && cell.value.is_missing() && cell.error.is_none() {
                    cell = reader.rule.fresh();
                }
                cells.push(cell);
            }
            rows.push(ConvertedRow {
                source,
                number: row.number,
                cells,
            });
        }
    }

    /// 사용자가 고친 글자를 다시 읽는다.
    pub(crate) fn edit(&mut self, column: usize, text: &str) -> Option<ConvertedCell> {
        let detect = self.detect;
        self.readers
            .get_mut(column)
            .map(|reader| reader.read(&Cell::text(text), detect, false))
    }

    pub(crate) fn advice(&self) -> Vec<Advice> {
        self.readers
            .iter()
            .filter(|reader| reader.inexact)
            .map(|reader| Advice {
                key: reader.rule.key.clone(),
                code: "exact".to_owned(),
            })
            .collect()
    }

    pub(crate) fn finish(self, plan: &ConvertPlan, rows: Vec<ConvertedRow>) -> Converted {
        Converted {
            advice: self.advice(),
            columns: self.readers.into_iter().map(|reader| reader.rule).collect(),
            row_key: plan.row_key.clone(),
            rows,
        }
    }
}

/// 열마다 읽을 머리글. 둘이면 날짜와 시각이다.
pub(crate) fn bind(readers: &[CellReader], mapping: &[Mapping]) -> Vec<[Option<usize>; 2]> {
    readers
        .iter()
        .map(|reader| {
            let mut headers = mapping
                .iter()
                .filter(|entry| entry.key == reader.rule.key)
                .map(|entry| entry.header);
            let first = headers.next();
            // 합칠 수 있는 자료형이 아니면 먼저 연결한 머리글만 쓴다.
            let second = headers
                .next()
                .filter(|_| reader.rule.kind == ValueType::Datetime);
            [first, second]
        })
        .collect()
}

/// 열의 규칙을 미리 풀어 둔 것.
pub(crate) struct CellReader {
    pub(crate) rule: ColumnRule,
    decimal: char,
    group: Option<char>,
    /// 긴 것부터 견준다.
    currency: Vec<String>,
    /// 값이나 이름에서 저장할 값. 이름이 겹쳐 하나로 정할 수 없으면 `None`이다.
    options: HashMap<String, Option<Arc<str>>>,
    /// 배정밀도로 나타낼 수 없는 숫자를 만났다.
    inexact: bool,
}

impl CellReader {
    fn new(rule: ColumnRule) -> Self {
        let letter = |text: &Option<String>| text.as_ref().map(|text| text.chars().next());
        let decimal = letter(&rule.number.decimal).flatten().unwrap_or('.');
        let group = letter(&rule.number.group)
            .unwrap_or(Some(if decimal == ',' { '.' } else { ',' }))
            .filter(|group| *group != decimal);
        let mut currency = match &rule.number.currency {
            Some(currency) => currency.clone(),
            None => CURRENCY.iter().map(|mark| (*mark).to_owned()).collect(),
        };
        currency.retain(|mark| !mark.is_empty());
        currency.sort_by_key(|mark| std::cmp::Reverse(mark.len()));
        let mut options: HashMap<String, Option<Arc<str>>> = HashMap::new();
        for choice in &rule.options {
            let value: Arc<str> = Arc::from(choice.value.as_str());
            options
                .entry(choice.label.trim().to_owned())
                .and_modify(|known| {
                    if known.as_ref() != Some(&value) {
                        *known = None;
                    }
                })
                .or_insert(Some(value));
        }
        // 저장할 값이 그대로 적혀 있으면 이름보다 앞선다.
        for choice in &rule.options {
            options.insert(choice.value.clone(), Some(Arc::from(choice.value.as_str())));
        }
        Self {
            rule,
            decimal,
            group,
            currency,
            options,
            inexact: false,
        }
    }

    fn null(&self, note: Option<Note>) -> ConvertedCell {
        let cell = self.rule.null();
        if cell.error.is_some() {
            cell
        } else {
            cell.note(note)
        }
    }

    fn empty(&self) -> ConvertedCell {
        match self.rule.empty {
            Empty::Keep => ConvertedCell::default(),
            Empty::Null => self.null(None),
            Empty::Blank if self.rule.kind == ValueType::Text || self.rule.identifier => {
                if self.rule.required {
                    ConvertedCell::code(CellCode::Required)
                } else {
                    ConvertedCell::value(Value::text(""))
                }
            }
            Empty::Blank => self.null(None),
            Empty::Default => self.rule.fresh(),
            Empty::Error => ConvertedCell::code(CellCode::EmptyNotAllowed),
        }
    }

    pub(crate) fn read(&mut self, cell: &Cell, detect: Detect, date1904: bool) -> ConvertedCell {
        match cell {
            Cell::Missing => return ConvertedCell::default(),
            Cell::Null => return self.null(None),
            Cell::Error { .. } => return ConvertedCell::failed(CellCode::CellError, cell),
            Cell::Unresolved => return ConvertedCell::code(CellCode::FormulaWithoutResult),
            Cell::Text { value } => {
                if self.rule.null_text.iter().any(|text| **text == **value) {
                    return self.null(Some(Note::Null));
                }
                if value.is_empty() {
                    return self.empty();
                }
            }
            _ => {}
        }
        if self.rule.identifier || detect == Detect::Text {
            return self.text(cell);
        }
        if detect == Detect::Auto {
            return self.guess(cell);
        }
        if !self.options.is_empty() {
            return self.option(cell);
        }
        match self.rule.kind {
            ValueType::Text => self.text(cell),
            ValueType::Number => self.number(cell),
            ValueType::Boolean => boolean(cell),
            ValueType::Date | ValueType::Datetime | ValueType::Time => {
                match self.stamp(cell, date1904) {
                    Ok(stamp) => self.finish(stamp, cell),
                    Err(error) => ConvertedCell::error(error),
                }
            }
        }
    }

    fn text(&self, cell: &Cell) -> ConvertedCell {
        let (text, note) = match cell {
            Cell::Number { value, raw } => {
                // 엑셀이 숫자로 저장한 긴 식별자는 이미 끝자리를 잃었다.
                let lost = value.abs() >= 9_007_199_254_740_992.0 && **raw == *number_text(*value);
                let text = match Decimal::parse(raw).filter(|_| raw.contains(['e', 'E'])) {
                    Some(decimal) => Arc::from(decimal.to_string()),
                    None => raw.clone(),
                };
                (text, lost.then_some(Note::Inexact))
            }
            other => (other.label(), None),
        };
        if too_long(&text, self.rule.max_length.unwrap_or(DEFAULT_TEXT)) {
            return ConvertedCell::failed(CellCode::TextTooLong, cell);
        }
        ConvertedCell::value(Value::Text(text)).note(note)
    }

    fn option(&self, cell: &Cell) -> ConvertedCell {
        let label = cell.label();
        let found = match self.options.get(&*label) {
            Some(found) => found,
            None => self.options.get(label.trim()).unwrap_or(&None),
        };
        match found {
            Some(value) => ConvertedCell::value(Value::Text(value.clone()))
                .note((label.trim().len() != label.len()).then_some(Note::Trimmed)),
            None => ConvertedCell::failed(CellCode::OptionUnknown, cell),
        }
    }

    fn guess(&mut self, cell: &Cell) -> ConvertedCell {
        match cell {
            Cell::Number { value, raw } if !is_exact(raw, *value) => {
                if too_long(raw, self.rule.max_length.unwrap_or(DEFAULT_TEXT)) {
                    return ConvertedCell::failed(CellCode::TextTooLong, cell);
                }
                ConvertedCell::value(Value::Text(raw.clone())).note(Some(Note::Inexact))
            }
            Cell::Number { value, .. } => ConvertedCell::value(Value::Number(*value)),
            Cell::Bool { value } => ConvertedCell::value(Value::Bool(*value)),
            Cell::Text { value } => {
                let digits = value.bytes().filter(u8::is_ascii_digit).count();
                let whole = value.trim_start_matches('-');
                let numeric = (1..=15).contains(&digits)
                    && whole.starts_with(|c: char| c.is_ascii_digit())
                    && !(whole.starts_with('0') && whole.len() > 1 && !whole.starts_with("0."))
                    && whole
                        .bytes()
                        .all(|b| b.is_ascii_digit() || matches!(b, b'.' | b','));
                if numeric
                    && let Some((plain, false)) = plain(value, '.', Some(','), &[])
                    && let Ok(number) = plain.parse()
                {
                    return ConvertedCell::value(Value::Number(number));
                }
                if value.eq_ignore_ascii_case("true") || value.eq_ignore_ascii_case("false") {
                    return ConvertedCell::value(Value::Bool(value.eq_ignore_ascii_case("true")));
                }
                // 네 자리 연도로 시작하는 분명한 날짜만 고친다.
                let year = value.bytes().take_while(u8::is_ascii_digit).count() == 4;
                match Stamp::parse(value, None) {
                    Ok(stamp) if year && stamp.kind() != StampKind::Time => {
                        ConvertedCell::value(Value::text(&stamp.to_string()))
                    }
                    _ => self.text(cell),
                }
            }
            _ => self.text(cell),
        }
    }

    fn number(&mut self, cell: &Cell) -> ConvertedCell {
        let failed = || ConvertedCell::failed(CellCode::NumberInvalid, cell);
        let rule = &self.rule.number;
        let shaped = rule.digits.is_some() || rule.exact;
        let mut note = None;
        let (plain, percent) = match cell {
            Cell::Number { value, raw } if !shaped && is_short(raw) => {
                return ConvertedCell::value(Value::Number(*value));
            }
            Cell::Number { raw, .. } => (raw.to_string(), false),
            Cell::Text { value } => {
                let text = value.trim();
                if text.len() != value.len() {
                    note = Some(Note::Trimmed);
                }
                match plain(text, self.decimal, self.group, &self.currency) {
                    Some(found) => found,
                    None => return failed(),
                }
            }
            _ => return failed(),
        };
        let percent = percent && rule.percent == Percent::Ratio;
        if !shaped && !percent && is_short(&plain) {
            // 15자리까지는 배정밀도로 바꿔도 되돌릴 수 있다.
            return match plain.parse() {
                Ok(number) => ConvertedCell::value(Value::Number(number)).note(note),
                Err(_) => failed(),
            };
        }
        let Some(mut decimal) = Decimal::parse(&plain) else {
            // 지수가 십진수로 풀 수 없을 만큼 작으면 0이 된다. 큰 쪽은 유한한 수가 아니다.
            return match plain.parse::<f64>() {
                Ok(number) if !shaped && !percent && number.is_finite() => {
                    self.inexact = true;
                    ConvertedCell::value(Value::Number(number)).note(Some(Note::Inexact))
                }
                _ => failed(),
            };
        };
        if percent {
            decimal.shift_right(2);
        }
        if let Some(digits) = rule.digits
            && decimal.round(digits, rule.round)
        {
            note = Some(Note::Rounded);
        }
        if rule.exact {
            return ConvertedCell::value(Value::text(&decimal.to_string())).note(note);
        }
        let Some(number) = decimal.to_f64() else {
            return failed();
        };
        if !Decimal::from_f64(number).is_some_and(|other| other.same(&decimal)) {
            self.inexact = true;
            note = Some(Note::Inexact);
        }
        ConvertedCell::value(Value::Number(number)).note(note)
    }

    /// 날짜와 시각을 한 열로 합친다. 어느 쪽이 날짜인지는 값으로 안다.
    fn joined(
        &mut self,
        left: Option<&Cell>,
        right: Option<&Cell>,
        detect: Detect,
        date1904: bool,
    ) -> ConvertedCell {
        let (left, right) = (
            left.unwrap_or(&Cell::Missing),
            right.unwrap_or(&Cell::Missing),
        );
        let is_blank = |cell: &Cell| cell.is_blank() || *cell == Cell::Null;
        if is_blank(right) {
            return self.read(left, detect, date1904);
        }
        if is_blank(left) {
            return self.read(right, detect, date1904);
        }
        // 1보다 작은 숫자는 시각의 일련번호다.
        let part = |cell: &Cell| match cell {
            Cell::Number { value, .. } if (0.0..1.0).contains(value) => {
                Ok(Stamp::time(clock(*value)))
            }
            _ => self.stamp(cell, date1904),
        };
        let raw = Cell::text(&format!("{} {}", left.label(), right.label()));
        match (part(left), part(right)) {
            (Ok(left), Ok(right)) => match left.join(right).or_else(|| right.join(left)) {
                Some(stamp) => self.finish(stamp, &raw),
                None => ConvertedCell::failed(CellCode::DateInvalid, &raw),
            },
            (Err(error), _) | (_, Err(error)) => ConvertedCell::error(error),
        }
    }

    fn stamp(&self, cell: &Cell, date1904: bool) -> Result<Stamp, CellError> {
        let invalid = || CellError {
            raw: Some(cell.label()),
            ..CellError::new(CellCode::DateInvalid)
        };
        let from_number = |value: f64| match self.rule.date.unix {
            Some(Unix::Seconds) => Stamp::from_unix(value * 1_000.0),
            Some(Unix::Milliseconds) => Stamp::from_unix(value),
            None if self.rule.kind == ValueType::Time && (0.0..1.0).contains(&value) => {
                Some(Stamp::time(clock(value)))
            }
            // 1만(1927년)보다 작은 수는 `2027`처럼 연도나 순번일 때가 많아 날짜로 보지 않는다.
            None if value >= 10_000.0 => Stamp::from_serial(value, date1904),
            None => None,
        };
        match cell {
            Cell::Date { value } => Ok(*value),
            Cell::Number { value, .. } => from_number(*value).ok_or_else(invalid),
            Cell::Text { value } => {
                let text = value.trim();
                let rule = &self.rule.date;
                if let Some(stamp) = rule
                    .formats
                    .iter()
                    .find_map(|format| Stamp::parse_format(text, format))
                {
                    return Ok(stamp);
                }
                // `20270101`은 날짜고 `46388`은 일련번호다. 1970년 앞의 타임스탬프에는 부호가 있다.
                let digits = match rule.unix {
                    Some(_) => text.strip_prefix(['-', '+']).unwrap_or(text),
                    None => text,
                };
                let numeric = digits.bytes().all(|b| b.is_ascii_digit() || b == b'.')
                    && digits.bytes().filter(|b| *b == b'.').count() < 2;
                let whole = digits.split('.').next().map_or(0, str::len);
                if numeric && (rule.unix.is_some() || whole < 8) {
                    return text.parse().ok().and_then(from_number).ok_or_else(invalid);
                }
                match Stamp::parse(text, rule.order) {
                    Ok(stamp) => Ok(stamp),
                    Err(Unread::Invalid) => Err(invalid()),
                    Err(Unread::Ambiguous(found)) => Err(CellError {
                        candidates: found.iter().map(Stamp::to_string).collect(),
                        code: CellCode::DateAmbiguous,
                        ..invalid()
                    }),
                }
            }
            _ => Err(invalid()),
        }
    }

    /// 시간대를 맞추고 열의 자료형에 필요한 부분만 남긴다.
    fn finish(&self, stamp: Stamp, cell: &Cell) -> ConvertedCell {
        let rule = &self.rule.date;
        let invalid = || ConvertedCell::failed(CellCode::DateInvalid, cell);
        let kind = self.rule.kind;
        let (stamp, note) = match stamp.kind() {
            StampKind::DateTime => {
                let known = stamp.with_zone(stamp.zone().or(rule.zone));
                let Some(moved) = rule.to.map_or(Some(known), |to| known.to_zone(to)) else {
                    return invalid();
                };
                let same = moved.ymd() == known.ymd() && moved.millis() == known.millis();
                (moved, (!same).then_some(Note::Zone))
            }
            // 날짜만 있는 값은 시간대를 옮기지 않고 그 시간대의 자정으로 둔다.
            StampKind::Date if kind == ValueType::Datetime => {
                (stamp.with_time(0).with_zone(rule.to.or(rule.zone)), None)
            }
            StampKind::Date if kind == ValueType::Time => return invalid(),
            StampKind::Date => (stamp, None),
            StampKind::Time if kind != ValueType::Time || stamp.millis() >= DAY => {
                return invalid();
            }
            StampKind::Time => (stamp, None),
        };
        let (stamp, note) = match kind {
            ValueType::Date => {
                let cut = stamp.millis() > 0;
                (stamp.only_date(), note.or(cut.then_some(Note::Time)))
            }
            ValueType::Time => (stamp.only_time(), note),
            _ => (stamp, note),
        };
        ConvertedCell::value(Value::text(&stamp.to_string())).note(note)
    }
}

/// 자릿수만으로 배정밀도와 값이 같다고 할 수 있는 글자인지. 지수가 있으면 짧아도 0이 될 수 있다.
fn is_short(raw: &str) -> bool {
    raw.len() <= 15 && !raw.contains(['e', 'E'])
}

/// 원본 글자와 배정밀도의 값이 같은지.
fn is_exact(raw: &str, value: f64) -> bool {
    is_short(raw)
        || Decimal::parse(raw)
            .zip(Decimal::from_f64(value))
            .is_some_and(|(raw, value)| raw.same(&value))
}

/// 하루보다 작은 일련번호의 밀리초.
fn clock(serial: f64) -> i64 {
    ((serial * DAY as f64).round() as i64).min(DAY - 1)
}

fn boolean(cell: &Cell) -> ConvertedCell {
    let label = match cell {
        Cell::Bool { value } => return ConvertedCell::value(Value::Bool(*value)),
        Cell::Text { .. } | Cell::Number { .. } => cell.label(),
        _ => return ConvertedCell::failed(CellCode::BooleanInvalid, cell),
    };
    let text = label.trim();
    let is = |words: &[&str]| words.iter().any(|word| text.eq_ignore_ascii_case(word));
    let value = if is(&["true", "1", "y", "yes", "예", "참"]) {
        true
    } else if is(&["false", "0", "n", "no", "아니오", "아니요", "거짓"]) {
        false
    } else {
        return ConvertedCell::failed(CellCode::BooleanInvalid, cell);
    };
    ConvertedCell::value(Value::Bool(value))
        .note((text.len() != label.len()).then_some(Note::Trimmed))
}

/// 사람이 적은 숫자를 `-1200.5e3` 모양으로 고친다. 백분율이었는지도 알린다.
fn plain(
    text: &str,
    decimal: char,
    group: Option<char>,
    currency: &[String],
) -> Option<(String, bool)> {
    let mut rest = text;
    let (mut sign, mut money, mut bracket, mut percent) = (None, false, false, false);
    // 부호, 통화와 괄호는 `-₩1,200`, `₩-1,200`, `(₩300)`처럼 섞여 나온다. 저마다 한 번만 받는다.
    loop {
        rest = rest.trim_start();
        if let Some(after) = rest.strip_prefix(['-', '−', '+']) {
            if sign.replace(!rest.starts_with('+')).is_some() {
                return None;
            }
            rest = after;
        } else if let Some(after) = currency
            .iter()
            .find_map(|mark| rest.strip_prefix(mark.as_str()))
        {
            if std::mem::replace(&mut money, true) {
                return None;
            }
            rest = after;
        } else if let Some(after) = rest.strip_prefix('(') {
            if std::mem::replace(&mut bracket, true) {
                return None;
            }
            rest = after.trim_end().strip_suffix(')')?;
        } else {
            break;
        }
    }
    loop {
        rest = rest.trim_end();
        if let Some(before) = rest.strip_suffix(['%', '％']) {
            if std::mem::replace(&mut percent, true) {
                return None;
            }
            rest = before;
        } else if let Some(before) = currency
            .iter()
            .find_map(|mark| rest.strip_suffix(mark.as_str()))
        {
            if std::mem::replace(&mut money, true) {
                return None;
            }
            rest = before;
        } else {
            break;
        }
    }
    if bracket && sign.is_some() {
        return None;
    }
    let mut output = String::with_capacity(rest.len() + 1);
    if bracket || sign == Some(true) {
        output.push('-');
    }
    let (body, exponent) = match rest.find(['e', 'E']) {
        Some(at) => (&rest[..at], Some(&rest[at + 1..])),
        None => (rest, None),
    };
    let (whole, fraction) = match body.split_once(decimal) {
        Some((whole, fraction)) => (whole, Some(fraction)),
        None => (body, None),
    };
    let digits = |text: &str| text.bytes().all(|b| b.is_ascii_digit());
    let is_group = |letter: char| {
        group == Some(letter) || group == Some(' ') && matches!(letter, '\u{A0}' | '\u{202F}')
    };
    if whole.contains(is_group) {
        // `1,20`이나 `1,2,3`은 천 단위로 끊은 숫자가 아니다.
        for (index, part) in whole.split(is_group).enumerate() {
            let fits = if index == 0 {
                (1..=3).contains(&part.len())
            } else {
                part.len() == 3
            };
            if !fits || !digits(part) {
                return None;
            }
            output.push_str(part);
        }
    } else if digits(whole) {
        output.push_str(whole);
    } else {
        return None;
    }
    if let Some(fraction) = fraction {
        if !digits(fraction) {
            return None;
        }
        if whole.is_empty() {
            output.push('0');
        }
        output.push('.');
        output.push_str(fraction);
    }
    if whole.is_empty() && fraction.is_none_or(str::is_empty) {
        return None;
    }
    if let Some(exponent) = exponent {
        let power = exponent.strip_prefix(['+', '-']).unwrap_or(exponent);
        if power.is_empty() || !digits(power) {
            return None;
        }
        output.push('e');
        output.push_str(exponent.strip_prefix('+').unwrap_or(exponent));
    }
    Some((output, percent))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    fn read(rule: serde_json::Value, cell: &Cell) -> ConvertedCell {
        CellReader::new(serde_json::from_value(rule).unwrap()).read(cell, Detect::Column, false)
    }

    fn number(text: &str) -> Option<f64> {
        match read(serde_json::json!({"type": "number"}), &Cell::text(text)).value {
            Value::Number(value) => Some(value),
            _ => None,
        }
    }

    #[test]
    fn reads_written_numbers() {
        for (text, wanted) in [
            ("1,200", 1200.0),
            ("₩1,200", 1200.0),
            ("1,200원", 1200.0),
            ("(300)", -300.0),
            ("(₩1,300)", -1300.0),
            ("-₩1,200", -1200.0),
            ("₩ -1,200", -1200.0),
            ("12.5%", 0.125),
            ("1.1%", 0.011),
            ("1.2e3", 1200.0),
            ("1.2E-3", 0.0012),
            (".5", 0.5),
            ("+7", 7.0),
            ("0", 0.0),
            (" 42 ", 42.0),
        ] {
            assert_eq!(number(text), Some(wanted), "{text}");
        }
        for text in [
            "1,20", "1,2,3", ",100", "1.2.3", "--1", "(-3)", "₩₩1", "12개", "%", "₩", "(", "()",
            " ", "e3", "1e", "1 200", "1e999", "NaN", "inf", "0x10", "1_000", ".",
        ] {
            assert_eq!(number(text), None, "{text}");
        }
    }

    #[test]
    fn marks_inexact_numbers() {
        let cell = Cell::text("12345678901234567890");
        let converted = read(serde_json::json!({"type": "number"}), &cell);
        assert_eq!(converted.note, Some(Note::Inexact));
        let converted = read(
            serde_json::json!({"type": "number", "number": {"exact": true}}),
            &cell,
        );
        assert_eq!(
            converted,
            ConvertedCell::value(Value::text("12345678901234567890"))
        );
        // 16자리지만 배정밀도로 정확한 값
        let converted = read(
            serde_json::json!({"type": "number"}),
            &Cell::text("1234567890123456"),
        );
        assert_eq!(converted.note, None);
    }

    #[test]
    fn small_numbers_are_not_dates() {
        let rule = serde_json::json!({"type": "date"});
        assert!(read(rule.clone(), &Cell::number(2027.0)).error.is_some());
        assert!(read(rule.clone(), &Cell::text("2027")).error.is_some());
        assert_eq!(
            read(rule, &Cell::text("46388")).value,
            Value::text("2027-01-01")
        );
    }
}
