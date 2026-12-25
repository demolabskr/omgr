//! 검색, 조건, 정렬의 실행.

use std::borrow::Cow;
use std::cmp::Ordering;
use std::collections::BTreeMap;

use crate::matcher::Matcher;
use crate::text::{Finder, fold_into};
use crate::{Calendar, Condition, Direction, Field, FieldType, Invalid, Sort, ValueRef};

/// 조회할 자료. `field`는 `run`에 준 열 목록의 순번이다.
#[allow(
    clippy::len_without_is_empty,
    reason = "규약에 정한 세 함수만 구현하게 한다"
)]
pub trait Rows {
    fn len(&self) -> usize;
    fn key(&self, row: usize) -> &str;
    fn value(&self, row: usize, field: usize) -> ValueRef<'_>;
}

#[derive(Clone, Copy, Debug)]
pub struct Query<'a> {
    pub search: &'a str,
    /// 값이 정확히 같은 행을 찾는다.
    pub filters: &'a BTreeMap<String, String>,
    pub condition: Option<&'a Condition>,
    pub sort: &'a [Sort],
    /// 날짜 조건에 쓸 달력. 없으면 시간대를 바꾸지 않고 저장된 글자의 날짜를 견준다.
    pub calendar: Option<&'a Calendar>,
}

/// 조건에 맞는 모든 행의 순번을 정렬해 돌려준다. 페이지는 부르는 쪽이 나눈다.
pub fn run(rows: &impl Rows, fields: &[Field], query: &Query<'_>) -> Result<Vec<usize>, Invalid> {
    let filters = filters(fields, query.filters)?;
    let condition = match query.condition {
        Some(condition) => Matcher::compile(condition, fields, query.calendar)?,
        None => None,
    };
    let orders = orders(fields, query.sort)?;
    let searched: Vec<usize> = (0..fields.len())
        .filter(|&field| fields[field].searchable && fields[field].kind != FieldType::Number)
        .collect();

    let mut finder = Finder::new(query.search);
    let mut buffer = String::new();
    let found: Vec<usize> = (0..rows.len())
        .filter(|&row| {
            filters
                .iter()
                .all(|(field, wanted)| wanted.matches(rows.value(row, *field)))
                && condition
                    .as_ref()
                    .is_none_or(|condition| condition.matches(rows, row, &mut buffer))
                && finder.matches(
                    searched
                        .iter()
                        .flat_map(|&field| texts(rows.value(row, field))),
                )
        })
        .collect();
    // 정렬을 고르지 않았으면 받은 순서가 뜻이 있을 수 있으므로 그대로 둔다.
    Ok(if orders.is_empty() {
        found
    } else {
        sorted(rows, found, &orders)
    })
}

/// 검색하거나 견줄 글자. 여러 값을 고른 셀이면 값마다 하나다.
pub(crate) fn texts(value: ValueRef<'_>) -> impl Iterator<Item = &str> {
    let (one, many) = match value {
        ValueRef::Text(text) => (Some(text), &[][..]),
        ValueRef::List(items) => (None, items),
        _ => (None, &[][..]),
    };
    one.into_iter().chain(many.iter().map(String::as_str))
}

/// 필터의 값. 필터는 문자열로만 오므로 숫자와 참거짓은 표기가 같은 값도 받는다.
struct Exact<'a> {
    text: &'a str,
    number: Option<f64>,
}

impl Exact<'_> {
    fn matches(&self, value: ValueRef<'_>) -> bool {
        match value {
            ValueRef::Null => false,
            ValueRef::Bool(value) => self.text == if value { "true" } else { "false" },
            ValueRef::Number(value) => self.number == Some(value),
            ValueRef::Text(value) => self.text == value,
            ValueRef::List(items) => items.iter().any(|item| self.text == item),
        }
    }
}

fn filters<'a>(
    fields: &[Field],
    filters: &'a BTreeMap<String, String>,
) -> Result<Vec<(usize, Exact<'a>)>, Invalid> {
    filters
        .iter()
        .map(|(key, text)| {
            let field = fields
                .iter()
                .position(|field| field.key == *key && field.filterable)
                .ok_or_else(|| Invalid::at(format!("filters.{key}")))?;
            let number = text
                .parse()
                .ok()
                .filter(|number: &f64| number.is_finite() && number.to_string() == *text);
            Ok((field, Exact { text, number }))
        })
        .collect()
}

/// `(열 순번, 내림차순 여부)`
fn orders(fields: &[Field], sort: &[Sort]) -> Result<Vec<(usize, bool)>, Invalid> {
    let mut orders: Vec<(usize, bool)> = Vec::with_capacity(sort.len());
    for (index, sort) in sort.iter().enumerate() {
        let field = fields
            .iter()
            .position(|field| field.key == sort.key && field.sortable)
            .filter(|field| orders.iter().all(|(used, _)| used != field))
            .ok_or_else(|| Invalid::at(format!("sort[{index}].key")))?;
        orders.push((field, sort.direction == Direction::Desc));
    }
    Ok(orders)
}

/// 정렬에 쓰는 값. 빈 값은 담지 않는다. 선언한 순서가 자료형의 순서다.
#[derive(PartialEq, PartialOrd)]
pub(crate) enum SortKey<'a> {
    Number(f64),
    Bool(bool),
    Text(Cow<'a, str>, &'a str),
}

impl<'a> SortKey<'a> {
    pub(crate) fn new(value: ValueRef<'a>) -> Option<Self> {
        if value.is_empty() {
            return None;
        }
        match value {
            ValueRef::Null => None,
            ValueRef::Bool(value) => Some(Self::Bool(value)),
            ValueRef::Number(value) => Some(Self::Number(value)),
            ValueRef::Text(text) => {
                // 바뀌지 않는 글은 원문을 그대로 쓴다.
                let same = text.chars().all(|letter| {
                    let mut lower = letter.to_lowercase();
                    lower.next() == Some(letter) && lower.next().is_none()
                });
                let folded = if same {
                    Cow::Borrowed(text)
                } else {
                    let mut folded = String::new();
                    fold_into(text, &mut folded);
                    Cow::Owned(folded)
                };
                Some(Self::Text(folded, text))
            }
            // 고른 순서대로 견준다. 원문까지 같은 행은 키의 차례로 놓는다.
            ValueRef::List(items) => {
                let mut folded = String::new();
                fold_into(&items.join(", "), &mut folded);
                Some(Self::Text(Cow::Owned(folded), ""))
            }
        }
    }
}

fn sorted(rows: &impl Rows, found: Vec<usize>, orders: &[(usize, bool)]) -> Vec<usize> {
    // 비교할 때마다 소문자로 바꾸지 않도록 행마다 한 번만 만든다.
    let columns: Vec<(Vec<Option<SortKey<'_>>>, bool)> = orders
        .iter()
        .map(|&(field, descending)| {
            let keys = found
                .iter()
                .map(|&row| SortKey::new(rows.value(row, field)))
                .collect();
            (keys, descending)
        })
        .collect();
    let mut places: Vec<usize> = (0..found.len()).collect();
    places.sort_unstable_by(|&a, &b| {
        for (keys, descending) in &columns {
            let order = match (&keys[a], &keys[b]) {
                // 숫자는 모두 유한하므로 순서를 정할 수 없는 경우가 없다.
                (Some(a), Some(b)) => {
                    let order = a.partial_cmp(b).unwrap_or(Ordering::Equal);
                    if *descending { order.reverse() } else { order }
                }
                (Some(_), None) => Ordering::Less,
                (None, Some(_)) => Ordering::Greater,
                (None, None) => Ordering::Equal,
            };
            if order.is_ne() {
                return order;
            }
        }
        rows.key(found[a])
            .cmp(rows.key(found[b]))
            .then_with(|| a.cmp(&b))
    });
    places.into_iter().map(|place| found[place]).collect()
}
