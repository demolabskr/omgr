//! 표가 갖는 값.

use std::fmt;
use std::sync::Arc;

use serde::de::{Deserializer, Error, MapAccess, SeqAccess, Unexpected, Visitor, value};
use serde::ser::{SerializeMap, Serializer};
use serde::{Deserialize, Serialize};

use crate::decimal::number_text;

/// 표의 값. 날짜와 고정밀 십진수는 글자로 갖는다.
///
/// JSON에는 없는 값을 적을 방법이 없어 [`Value::Missing`]은 빈 객체 `{}`로 읽고 쓴다.
/// 값이 든 객체는 버리지 않고 JSON 글자로 바꾼다.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Value {
    /// 전달하지 않은 항목. 비교에서는 기존 값을 그대로 둔다는 뜻이다.
    #[default]
    Missing,
    Null,
    Bool(bool),
    Number(f64),
    Text(Arc<str>),
    /// 여러 값을 가진 셀. JSON에는 배열로, 다른 형식에는 `, `로 이은 글자로 쓴다.
    List(Vec<Value>),
}

impl Value {
    pub fn text(text: &str) -> Self {
        Self::Text(Arc::from(text))
    }

    pub fn is_missing(&self) -> bool {
        *self == Self::Missing
    }

    /// 행의 키로 쓰는 글자. 빈 값은 키가 아니다.
    pub(crate) fn key(&self) -> Option<Arc<str>> {
        match self {
            Self::Missing | Self::Null => None,
            Self::Text(text) => (!text.is_empty()).then(|| text.clone()),
            other => Some(other.label()),
        }
    }

    pub(crate) fn label(&self) -> Arc<str> {
        match self {
            Self::Missing | Self::Null => Arc::from(""),
            Self::Bool(value) => Arc::from(if *value { "true" } else { "false" }),
            Self::Number(value) => Arc::from(number_text(*value)),
            Self::Text(text) => text.clone(),
            Self::List(items) => {
                let labels: Vec<Arc<str>> = items.iter().map(Self::label).collect();
                Arc::from(labels.join(", "))
            }
        }
    }
}

impl Serialize for Value {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Missing => serializer.serialize_map(Some(0))?.end(),
            Self::Null => serializer.serialize_unit(),
            Self::Bool(value) => serializer.serialize_bool(*value),
            Self::Number(value) if value.fract() == 0.0 && value.abs() < 9e15 => {
                serializer.serialize_i64(*value as i64)
            }
            Self::Number(value) => serializer.serialize_f64(*value),
            Self::Text(text) => serializer.serialize_str(text),
            Self::List(items) => serializer.collect_seq(items),
        }
    }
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
        f.write_str("JSON 값")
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
        Ok(Value::text(value))
    }

    fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Value, A::Error> {
        let map = serde_json::Map::deserialize(value::MapAccessDeserializer::new(map))?;
        Ok(if map.is_empty() {
            Value::Missing
        } else {
            Value::text(&serde_json::Value::Object(map).to_string())
        })
    }

    fn visit_seq<A: SeqAccess<'de>>(self, seq: A) -> Result<Value, A::Error> {
        Vec::deserialize(value::SeqAccessDeserializer::new(seq)).map(Value::List)
    }
}
