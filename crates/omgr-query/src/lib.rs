//! 검색, 조건과 정렬 규칙. 브라우저와 서버가 같은 결과를 내도록 이 패키지 하나만 쓴다.
//!
//! 규약은 `docs/data.md`의 '검색 조건' 절이다.

mod calendar;
mod condition;
mod expr;
mod format;
mod group;
mod grouped;
mod mask;
mod matcher;
mod pivot;
mod run;
mod stats;
mod table;
mod text;
mod tree;

use std::collections::BTreeMap;
use std::fmt;

use serde::de::{Deserializer, Error, SeqAccess, Unexpected, Visitor};
use serde::{Deserialize, Serialize};

pub use crate::calendar::{Calendar, Unit};
pub use crate::condition::{Condition, MAX_DEPTH, MAX_RULES, Op, Rule};
pub use crate::expr::{Computed, Expr};
pub use crate::format::{FormatTest, Mark, Side, evaluate};
pub use crate::group::{Aggregate, Group, GroupBy, Groups, MAX_LEVELS, Measure, Measured, Steps};
pub use crate::grouped::{
    GroupAsked, GroupHeading, GroupNode, GroupPage, GroupView, Grouped, Line, Lines,
};
pub use crate::mask::{Keep, MaskRule, mask};
pub use crate::pivot::{
    Calculated, Heading, Pivot, PivotLimits, PivotPlan, PivotResult, PivotSpot, pivot, pivot_rows,
};
pub use crate::run::{Query, Rows, run};
pub use crate::stats::{Stats, Totals, decimal, from_decimal};
pub use crate::table::Table;
pub use crate::text::highlight;
pub use crate::tree::{GroupPlan, Match, Open, Scope, Shape, Tree, TreeOrder, TreePlan, TreeSort};

/// 셀 값. 역직렬화할 때 NaN과 무한대는 받지 않는다.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Value {
    Null,
    Bool(bool),
    Number(f64),
    Text(String),
    /// 여러 값을 고른 셀.
    List(Vec<String>),
}

impl<'de> Deserialize<'de> for Value {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(ValueVisitor)
    }
}

struct ValueVisitor;

impl<'de> Visitor<'de> for ValueVisitor {
    type Value = Value;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("null, 참거짓, 유한한 숫자, 문자열 또는 문자열의 배열")
    }

    fn visit_unit<E: Error>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_none<E: Error>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_bool<E: Error>(self, value: bool) -> Result<Value, E> {
        Ok(Value::Bool(value))
    }

    // JavaScript와 같이 모든 숫자를 배정밀도로 다룬다.
    fn visit_i64<E: Error>(self, value: i64) -> Result<Value, E> {
        Ok(Value::Number(value as f64))
    }

    fn visit_u64<E: Error>(self, value: u64) -> Result<Value, E> {
        Ok(Value::Number(value as f64))
    }

    fn visit_f64<E: Error>(self, value: f64) -> Result<Value, E> {
        if value.is_finite() {
            Ok(Value::Number(value))
        } else {
            Err(E::invalid_value(Unexpected::Float(value), &self))
        }
    }

    fn visit_str<E: Error>(self, value: &str) -> Result<Value, E> {
        Ok(Value::Text(value.to_owned()))
    }

    fn visit_string<E: Error>(self, value: String) -> Result<Value, E> {
        Ok(Value::Text(value))
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> Result<Value, A::Error> {
        let mut list = Vec::with_capacity(items.size_hint().unwrap_or(0).min(64));
        while let Some(item) = items.next_element()? {
            list.push(item);
        }
        Ok(Value::List(list))
    }
}

/// 빌려 쓰는 셀 값.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ValueRef<'a> {
    Null,
    Bool(bool),
    Number(f64),
    Text(&'a str),
    List(&'a [String]),
}

/// 여러 값의 묶음을 한 글자로 적을 때 값마다 앞에 붙인다. 고른 값에는 들어가지 않는 제어 문자다.
const LIST_MARK: char = '\u{1F}';

/// 여러 값을 한 묶음으로 가리키는 글자. 고른 순서가 달라도 같은 묶음이다.
fn list_token(items: &[String]) -> String {
    let mut items: Vec<&str> = items.iter().map(String::as_str).collect();
    items.sort_unstable();
    items.dedup();
    items
        .iter()
        .flat_map(|item| [LIST_MARK.into(), (*item).to_owned()])
        .collect()
}

impl<'a> From<&'a Value> for ValueRef<'a> {
    fn from(value: &'a Value) -> Self {
        match value {
            Value::Null => Self::Null,
            Value::Bool(value) => Self::Bool(*value),
            Value::Number(value) => Self::Number(*value),
            Value::Text(value) => Self::Text(value),
            Value::List(items) => Self::List(items),
        }
    }
}

impl From<ValueRef<'_>> for Value {
    fn from(value: ValueRef<'_>) -> Self {
        match value {
            ValueRef::Null => Self::Null,
            ValueRef::Bool(value) => Self::Bool(value),
            ValueRef::Number(value) => Self::Number(value),
            ValueRef::Text(value) => Self::Text(value.to_owned()),
            ValueRef::List(items) => Self::List(items.to_vec()),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum FieldType {
    #[default]
    Text,
    Number,
    Date,
    Select,
    Org,
    User,
}

/// 조회에 쓰는 열. 볼 수 없는 열은 목록에 넣지 않는다.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Field {
    pub key: String,
    #[serde(rename = "type")]
    pub kind: FieldType,
    pub searchable: bool,
    /// 상세 조건과 필터에 쓸 수 있는지.
    pub filterable: bool,
    pub sortable: bool,
    /// 조직 열의 `하위 → 상위`.
    #[serde(default)]
    pub parents: BTreeMap<String, String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Asc,
    Desc,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
pub struct Sort {
    pub key: String,
    pub direction: Direction,
}

/// 잘못된 입력의 위치. 값은 담지 않는다. 예: `condition.all[1].value`
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Invalid {
    pub path: String,
}

impl Invalid {
    pub fn at(path: impl Into<String>) -> Self {
        Self { path: path.into() }
    }
}

impl fmt::Display for Invalid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "잘못된 조회 입력: {}", self.path)
    }
}

impl std::error::Error for Invalid {}
