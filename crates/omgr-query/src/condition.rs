//! 상세 조건의 형식, 검사와 정리.

use std::collections::BTreeSet;
use std::fmt;

use serde::de::{DeserializeSeed, Deserializer, Error, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};

use crate::matcher::Matcher;
use crate::{Field, Invalid, Value};

/// 묶음을 겹칠 수 있는 단계. 위치 배열의 최대 길이와 같다.
pub const MAX_DEPTH: usize = 5;
/// 한 번에 쓸 수 있는 조건 수.
pub const MAX_RULES: usize = 50;
/// 읽어 들이는 단계의 상한. 정리하면 얕아지는 입력은 받되 스택은 넘치지 않게 한다.
const READ_DEPTH: usize = 32;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum Op {
    Contains,
    Equals,
    StartsWith,
    EndsWith,
    NotContains,
    Gte,
    Lte,
    Gt,
    Lt,
    Between,
    OnOrBefore,
    OnOrAfter,
    In,
    Empty,
    NotEmpty,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Condition {
    All { all: Vec<Condition> },
    Any { any: Vec<Condition> },
    Rule(Rule),
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub key: String,
    pub op: Op,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub values: Option<Vec<String>>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub include_children: bool,
}

impl Condition {
    /// 열, 연산자와 값이 맞는지, 깊이와 조건 수가 한도 안인지 확인한다.
    ///
    /// 한도는 정리하기 전의 나무에 적용한다.
    pub fn check(&self, fields: &[Field]) -> Result<(), Invalid> {
        Matcher::compile(self, fields, None).map(drop)
    }

    /// 빈 묶음을 지우고 항목이 하나인 묶음을 풀고 같은 종류의 중첩 묶음을 합친다.
    pub fn normalize(self) -> Option<Self> {
        let (is_all, items) = match self {
            Self::All { all } => (true, all),
            Self::Any { any } => (false, any),
            Self::Rule(_) => return Some(self),
        };
        let mut merged = Vec::with_capacity(items.len());
        for item in items.into_iter().filter_map(Self::normalize) {
            match item {
                Self::All { all } if is_all => merged.extend(all),
                Self::Any { any } if !is_all => merged.extend(any),
                item => merged.push(item),
            }
        }
        if merged.len() < 2 {
            return merged.pop();
        }
        Some(if is_all {
            Self::All { all: merged }
        } else {
            Self::Any { any: merged }
        })
    }

    /// 정리한 나무에서 `path`가 가리키는 조건이나 묶음을 지우고 다시 정리한다.
    /// 없는 위치면 정리만 한다.
    pub fn remove(self, path: &[usize]) -> Option<Self> {
        let mut root = self.normalize()?;
        // 뿌리를 가리키면 남는 조건이 없다.
        let (&last, parents) = path.split_last()?;
        let mut items = root.items_mut();
        for &index in parents {
            items = items
                .and_then(|items| items.get_mut(index))
                .and_then(Self::items_mut);
        }
        if let Some(items) = items
            && last < items.len()
        {
            items.remove(last);
        }
        root.normalize()
    }

    /// 조건에 쓴 모든 열의 키.
    pub fn keys(&self) -> BTreeSet<&str> {
        match self {
            Self::All { all: items } | Self::Any { any: items } => {
                items.iter().flat_map(Self::keys).collect()
            }
            Self::Rule(rule) => BTreeSet::from([rule.key.as_str()]),
        }
    }

    fn items_mut(&mut self) -> Option<&mut Vec<Self>> {
        match self {
            Self::All { all: items } | Self::Any { any: items } => Some(items),
            Self::Rule(_) => None,
        }
    }
}

// 파생한 untagged 역직렬화는 단계마다 입력을 통째로 복사하고 깊이를 막지 못해 직접 읽는다.
impl<'de> Deserialize<'de> for Condition {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Node(0).deserialize(deserializer)
    }
}

/// 조건 하나. 값은 이 조건을 감싼 묶음의 수다.
struct Node(usize);

impl<'de> DeserializeSeed<'de> for Node {
    type Value = Condition;

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<Condition, D::Error> {
        if self.0 > READ_DEPTH {
            return Err(D::Error::custom("조건의 묶음이 너무 깊습니다"));
        }
        deserializer.deserialize_map(self)
    }
}

#[derive(Deserialize)]
#[serde(field_identifier, rename_all = "camelCase")]
enum Name {
    All,
    Any,
    Key,
    Op,
    Value,
    To,
    Values,
    IncludeChildren,
}

fn put<T, E: Error>(slot: &mut Option<T>, name: &'static str, value: T) -> Result<(), E> {
    match slot.replace(value) {
        None => Ok(()),
        Some(_) => Err(E::duplicate_field(name)),
    }
}

impl<'de> Visitor<'de> for Node {
    type Value = Condition;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("`all`, `any` 묶음 또는 `key`와 `op`이 있는 조건")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Condition, A::Error> {
        let (mut all, mut any, mut key, mut op) = (None, None, None, None);
        let (mut value, mut to, mut values, mut include_children) = (None, None, None, None);
        while let Some(name) = map.next_key()? {
            match name {
                Name::All => put(&mut all, "all", map.next_value_seed(Items(self.0 + 1))?)?,
                Name::Any => put(&mut any, "any", map.next_value_seed(Items(self.0 + 1))?)?,
                Name::Key => put(&mut key, "key", map.next_value::<String>()?)?,
                Name::Op => put(&mut op, "op", map.next_value::<Op>()?)?,
                // null과 undefined는 없는 값과 같다.
                Name::Value => put(&mut value, "value", map.next_value::<Option<Value>>()?)?,
                Name::To => put(&mut to, "to", map.next_value::<Option<Value>>()?)?,
                Name::Values => put(&mut values, "values", map.next_value()?)?,
                Name::IncludeChildren => put(
                    &mut include_children,
                    "includeChildren",
                    map.next_value::<Option<bool>>()?,
                )?,
            }
        }
        let (value, to, values) = (value.flatten(), to.flatten(), values.flatten());
        let include_children = include_children.flatten().unwrap_or_default();
        let bare = key.is_none()
            && op.is_none()
            && value.is_none()
            && to.is_none()
            && values.is_none()
            && !include_children;
        match (all, any) {
            (Some(all), None) if bare => Ok(Condition::All { all }),
            (None, Some(any)) if bare => Ok(Condition::Any { any }),
            (None, None) => Ok(Condition::Rule(Rule {
                key: key.ok_or_else(|| A::Error::missing_field("key"))?,
                op: op.ok_or_else(|| A::Error::missing_field("op"))?,
                value,
                to,
                values,
                include_children,
            })),
            _ => Err(A::Error::custom("묶음에는 `all`이나 `any` 하나만 씁니다")),
        }
    }
}

/// 묶음의 항목. 값은 항목을 감싼 묶음의 수다.
struct Items(usize);

impl<'de> DeserializeSeed<'de> for Items {
    type Value = Vec<Condition>;

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<Self::Value, D::Error> {
        deserializer.deserialize_seq(self)
    }
}

impl<'de> Visitor<'de> for Items {
    type Value = Vec<Condition>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("조건의 배열")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let mut items = Vec::new();
        while let Some(item) = seq.next_element_seed(Node(self.0))? {
            items.push(item);
        }
        Ok(items)
    }
}
