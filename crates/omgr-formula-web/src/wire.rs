//! 화면과 주고받는 JSON의 모양.

use omgr_formula::{
    ErrorCode, Limits, Numeric, ParseError, ParseErrorKind, Rounding, Settings, StoredTarget, Value,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value as Json, json};

/// JavaScript의 숫자가 하나씩 정확히 담는 정수의 끝
const SAFE: u64 = 9_007_199_254_740_991;

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RoundingName {
    #[default]
    HalfUp,
    HalfEven,
    Up,
    Down,
    Ceiling,
    Floor,
}

impl From<RoundingName> for Rounding {
    fn from(name: RoundingName) -> Self {
        match name {
            RoundingName::HalfUp => Self::HalfUp,
            RoundingName::HalfEven => Self::HalfEven,
            RoundingName::Up => Self::Up,
            RoundingName::Down => Self::Down,
            RoundingName::Ceiling => Self::Ceiling,
            RoundingName::Floor => Self::Floor,
        }
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct LimitsWire {
    length: Option<usize>,
    depth: Option<usize>,
    arguments: Option<usize>,
    cells: Option<usize>,
    operations: Option<usize>,
    formula_time: Option<f64>,
    total_time: Option<f64>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct SettingsWire {
    strict: bool,
    coerce: bool,
    extend: bool,
    rounding: RoundingName,
    functions: Option<Vec<String>>,
    limits: LimitsWire,
}

impl From<SettingsWire> for Settings {
    fn from(wire: SettingsWire) -> Self {
        let first = Limits::default();
        let LimitsWire {
            length,
            depth,
            arguments,
            cells,
            operations,
            formula_time,
            total_time,
        } = wire.limits;
        Self {
            strict: wire.strict,
            coerce: wire.coerce,
            extend: wire.extend,
            round_function: wire.rounding.into(),
            allowed: wire.functions.map(|names| {
                names
                    .iter()
                    .filter_map(|name| omgr_formula::Function::find(name))
                    .collect()
            }),
            limits: Limits {
                length: length.unwrap_or(first.length),
                depth: depth.unwrap_or(first.depth),
                arguments: arguments.unwrap_or(first.arguments),
                cells: cells.unwrap_or(first.cells),
                operations: operations.unwrap_or(first.operations),
                formula_ms: formula_time.unwrap_or(first.formula_ms),
                total_ms: total_time.unwrap_or(first.total_ms),
            },
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ColumnWire {
    pub key: String,
    pub title: String,
    #[serde(default)]
    decimal: bool,
    #[serde(default)]
    digits: Option<i32>,
    #[serde(default)]
    rounding: RoundingName,
    #[serde(default)]
    pub formula: Option<String>,
}

impl ColumnWire {
    pub(crate) fn numeric(&self) -> Numeric {
        Numeric {
            decimal: self.decimal,
            digits: self.digits,
            rounding: self.rounding.into(),
        }
    }
}

#[derive(Debug, Deserialize)]
pub(crate) struct NameWire {
    pub name: String,
    pub columns: Vec<String>,
    #[serde(default)]
    pub rows: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct LinkWire {
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub columns: Vec<LinkColumnWire>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct LinkColumnWire {
    pub key: String,
    pub title: String,
    /// 볼 수 없는 열에는 없다.
    pub values: Option<Vec<Json>>,
}

/// 저장하는 참조 대상. 셀, 현재 행의 열, 범위와 전체 열을 채운 칸으로 구분한다.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct TargetWire {
    #[serde(skip_serializing_if = "Option::is_none")]
    lost: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    row: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    column: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rows: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    columns: Option<Vec<String>>,
}

impl From<StoredTarget> for TargetWire {
    fn from(target: StoredTarget) -> Self {
        let empty = Self::default();
        match target {
            StoredTarget::Lost(code) => Self {
                lost: Some(code.as_str().to_owned()),
                ..empty
            },
            StoredTarget::Current(column) => Self {
                column: Some(column),
                ..empty
            },
            StoredTarget::Cell { row, column } => Self {
                row: Some(row),
                column: Some(column),
                ..empty
            },
            StoredTarget::Range { rows, columns } => Self {
                rows: Some(rows),
                columns: Some(columns),
                ..empty
            },
            StoredTarget::Columns(columns) => Self {
                columns: Some(columns),
                ..empty
            },
        }
    }
}

impl TargetWire {
    pub(crate) fn read(self) -> StoredTarget {
        let lost = || StoredTarget::Lost(ErrorCode::Reference);
        match self {
            Self {
                lost: Some(code), ..
            } => StoredTarget::Lost(ErrorCode::parse(&code)),
            Self {
                row: Some(row),
                column: Some(column),
                ..
            } => StoredTarget::Cell { row, column },
            Self {
                column: Some(column),
                ..
            } => StoredTarget::Current(column),
            Self {
                rows: Some(rows),
                columns: Some(columns),
                ..
            } => StoredTarget::Range { rows, columns },
            Self {
                columns: Some(columns),
                ..
            } => StoredTarget::Columns(columns),
            Self { .. } => lost(),
        }
    }
}

pub(crate) fn read_targets(wires: Option<Vec<TargetWire>>) -> Option<Vec<StoredTarget>> {
    wires.map(|wires| wires.into_iter().map(TargetWire::read).collect())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PlaceWire {
    First,
    Last,
    Before(String),
    After(String),
}

/// 셀에 넣을 것. `text`가 있으면 수식이고 `row`가 참이면 새 행이다.
#[derive(Debug, Deserialize)]
pub(crate) struct EditWire {
    pub key: String,
    #[serde(default)]
    pub column: Option<String>,
    #[serde(default)]
    pub value: Json,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub refs: Option<Vec<TargetWire>>,
    #[serde(default)]
    pub place: Option<PlaceWire>,
}

pub(crate) fn read_value(value: &Json) -> Value {
    match value {
        Json::Bool(value) => (*value).into(),
        Json::Number(number) => number.as_i64().map_or_else(
            || Value::number(number.as_f64().unwrap_or(f64::NAN)),
            Value::Integer,
        ),
        Json::String(text) => Value::text(text),
        Json::Object(fields) => fields
            .get("error")
            .and_then(Json::as_str)
            .map_or(Value::Empty, |code| ErrorCode::parse(code).into()),
        _ => Value::Empty,
    }
}

pub(crate) fn write_value(value: &Value) -> Json {
    match value {
        Value::Empty => Json::Null,
        Value::Bool(value) => json!(value),
        // 화면의 숫자로 정확히 담지 못하는 정수는 글자로 보내 정밀도를 잃는다고 알린다.
        Value::Integer(value) if value.unsigned_abs() > SAFE => {
            json!({ "decimal": value.to_string() })
        }
        Value::Integer(value) => json!(value),
        Value::Float(value) => json!(value),
        Value::Decimal(value) => json!({ "decimal": value.to_string() }),
        Value::Text(text) => json!(**text),
        Value::Error(code) => json!({ "error": code.as_str() }),
    }
}

/// 글자의 자리를 화면이 쓰는 UTF-16으로 바꾼다.
pub(crate) fn to_utf16(text: &str, at: usize) -> usize {
    text.get(..at).map_or_else(
        || text.encode_utf16().count(),
        |head| head.encode_utf16().count(),
    )
}

pub(crate) fn from_utf16(text: &str, at: usize) -> usize {
    let mut seen = 0;
    for (index, letter) in text.char_indices() {
        if seen >= at {
            return index;
        }
        seen += letter.len_utf16();
    }
    text.len()
}

pub(crate) fn write_problem(text: &str, error: &ParseError) -> Json {
    let mut problem = json!({
        "from": to_utf16(text, error.span.start),
        "to": to_utf16(text, error.span.end),
        "code": error.code().as_str(),
    });
    let (kind, more) = match &error.kind {
        ParseErrorKind::Empty => ("empty", Json::Null),
        ParseErrorKind::TooLong { limit } => ("tooLong", json!({ "limit": limit })),
        ParseErrorKind::TooDeep { limit } => ("tooDeep", json!({ "limit": limit })),
        ParseErrorKind::TooManyArguments { limit } => {
            ("tooManyArguments", json!({ "limit": limit }))
        }
        ParseErrorKind::MissingValue => ("missingValue", Json::Null),
        ParseErrorKind::Unexpected => ("unexpected", Json::Null),
        ParseErrorKind::UnclosedParenthesis => ("unclosedParenthesis", Json::Null),
        ParseErrorKind::UnclosedQuote => ("unclosedQuote", Json::Null),
        ParseErrorKind::UnsupportedOperator => ("unsupportedOperator", Json::Null),
        ParseErrorKind::ArgumentCount {
            function,
            least,
            most,
        } => (
            "argumentCount",
            json!({ "function": function.name(), "least": least, "most": most }),
        ),
        ParseErrorKind::Ambiguous { candidates } => {
            ("ambiguous", json!({ "candidates": candidates }))
        }
        ParseErrorKind::UnevenRange => ("unevenRange", Json::Null),
    };
    problem["kind"] = json!(kind);
    problem["detail"] = more;
    problem
}
