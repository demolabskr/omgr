//! 검사를 마친 조건과 한 값의 비교.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashSet};
use std::ops::{Bound, RangeBounds};

use crate::calendar::Calendar;
use crate::condition::{Condition, MAX_DEPTH, MAX_RULES, Op, Rule};
use crate::run::texts;
use crate::text::fold_into;
use crate::{Field, FieldType, Invalid, LIST_MARK, Rows, Value, ValueRef, list_token};

/// 검사와 실행이 어긋나지 않도록 검사도 이 타입을 만드는 것으로 한다.
pub(crate) enum Matcher<'a> {
    All(Vec<Matcher<'a>>),
    Any(Vec<Matcher<'a>>),
    Rule { field: usize, test: Test<'a> },
}

pub(crate) enum Test<'a> {
    Empty,
    NotEmpty,
    Text(TextTest, String),
    Number(Bound<f64>, Bound<f64>),
    /// 달력을 주면 시간대가 적힌 값을 그 시간대의 날짜로 바꿔 견준다.
    Date(Bound<&'a str>, Bound<&'a str>, Option<&'a Calendar>),
    In(HashSet<&'a str>),
}

pub(crate) enum TextTest {
    Contains,
    Equals,
    StartsWith,
    EndsWith,
    NotContains,
}

impl<'a> Matcher<'a> {
    /// 비교할 조건이 하나도 없으면 `None`이다. 빈 묶음은 정리한 것과 같게 없는 것으로 본다.
    pub(crate) fn compile(
        condition: &'a Condition,
        fields: &'a [Field],
        calendar: Option<&'a Calendar>,
    ) -> Result<Option<Self>, Invalid> {
        Self::node(condition, fields, calendar, 0, &mut 0)
            .map_err(|path| Invalid::at(format!("condition{path}")))
    }

    /// 오류는 이 조건 아래의 상대 위치다.
    fn node(
        condition: &'a Condition,
        fields: &'a [Field],
        calendar: Option<&'a Calendar>,
        depth: usize,
        rules: &mut usize,
    ) -> Result<Option<Self>, String> {
        let (name, items) = match condition {
            Condition::All { all } => ("all", all),
            Condition::Any { any } => ("any", any),
            Condition::Rule(rule) => {
                *rules += 1;
                if *rules > MAX_RULES {
                    return Err(String::new());
                }
                let field = fields
                    .iter()
                    .position(|field| field.key == rule.key && field.filterable)
                    .ok_or(".key")?;
                let test = Test::compile(rule, &fields[field], calendar)?;
                return Ok(Some(Self::Rule { field, test }));
            }
        };
        if depth == MAX_DEPTH {
            return Err(String::new());
        }
        let mut nodes = Vec::with_capacity(items.len());
        for (index, item) in items.iter().enumerate() {
            let node = Self::node(item, fields, calendar, depth + 1, rules)
                .map_err(|path| format!(".{name}[{index}]{path}"))?;
            nodes.extend(node);
        }
        Ok(match condition {
            _ if nodes.is_empty() => None,
            Condition::Any { .. } => Some(Self::Any(nodes)),
            _ => Some(Self::All(nodes)),
        })
    }

    /// `buffer`는 행마다 새로 할당하지 않으려고 돌려쓰는 공간이다.
    pub(crate) fn matches(&self, rows: &impl Rows, row: usize, buffer: &mut String) -> bool {
        match self {
            Self::All(nodes) => nodes.iter().all(|node| node.matches(rows, row, buffer)),
            Self::Any(nodes) => nodes.iter().any(|node| node.matches(rows, row, buffer)),
            Self::Rule { field, test } => test.matches(rows.value(row, *field), buffer),
        }
    }
}

impl<'a> Test<'a> {
    fn compile(
        rule: &'a Rule,
        field: &'a Field,
        calendar: Option<&'a Calendar>,
    ) -> Result<Self, String> {
        let allowed = match rule.op {
            Op::Empty | Op::NotEmpty => true,
            Op::Contains | Op::StartsWith | Op::EndsWith | Op::NotContains => {
                field.kind == FieldType::Text
            }
            Op::Equals => matches!(
                field.kind,
                FieldType::Text | FieldType::Number | FieldType::Date
            ),
            Op::Gte | Op::Lte | Op::Gt | Op::Lt => field.kind == FieldType::Number,
            Op::Between => matches!(field.kind, FieldType::Number | FieldType::Date),
            Op::OnOrBefore | Op::OnOrAfter => field.kind == FieldType::Date,
            Op::In => matches!(
                field.kind,
                FieldType::Text | FieldType::Select | FieldType::Org | FieldType::User
            ),
        };
        if !allowed {
            return Err(".op".into());
        }
        // 쓰지 않을 값이 있으면 조건을 잘못 만든 것이다. 조용히 무시하지 않는다.
        let takes_value = !matches!(rule.op, Op::Empty | Op::NotEmpty | Op::In);
        for (extra, path) in [
            (rule.value.is_some() && !takes_value, ".value"),
            (rule.to.is_some() && rule.op != Op::Between, ".to"),
            (rule.values.is_some() && rule.op != Op::In, ".values"),
            (
                rule.include_children && (rule.op != Op::In || field.kind != FieldType::Org),
                ".includeChildren",
            ),
        ] {
            if extra {
                return Err(path.into());
            }
        }
        match rule.op {
            Op::Empty => Ok(Self::Empty),
            Op::NotEmpty => Ok(Self::NotEmpty),
            Op::In => Self::one_of(rule, field),
            _ => match field.kind {
                FieldType::Number => {
                    let (from, to) = range(rule, number)?;
                    Ok(Self::Number(from, to))
                }
                FieldType::Date => {
                    let (from, to) = range(rule, date)?;
                    Ok(Self::Date(from, to, calendar))
                }
                _ => Self::text(rule),
            },
        }
    }

    fn text(rule: &Rule) -> Result<Self, String> {
        let Some(Value::Text(value)) = rule.value.as_ref().filter(|value| !is_empty(value)) else {
            return Err(".value".into());
        };
        let test = match rule.op {
            Op::Equals => TextTest::Equals,
            Op::StartsWith => TextTest::StartsWith,
            Op::EndsWith => TextTest::EndsWith,
            Op::NotContains => TextTest::NotContains,
            _ => TextTest::Contains,
        };
        let mut folded = String::new();
        fold_into(value, &mut folded);
        Ok(Self::Text(test, folded))
    }

    fn one_of(rule: &'a Rule, field: &'a Field) -> Result<Self, String> {
        let values = rule.values.as_deref().unwrap_or_default();
        if values.is_empty() {
            return Err(".values".into());
        }
        if let Some(index) = values.iter().position(String::is_empty) {
            return Err(format!(".values[{index}]"));
        }
        let mut found: HashSet<&str> = values.iter().map(String::as_str).collect();
        if rule.include_children {
            let mut children: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
            for (child, parent) in &field.parents {
                children.entry(parent).or_default().push(child);
            }
            let mut waiting: Vec<&str> = found.iter().copied().collect();
            while let Some(parent) = waiting.pop() {
                for &child in children.get(parent).into_iter().flatten() {
                    // 이미 넣은 조직은 다시 따라가지 않으므로 순환해도 끝난다.
                    if found.insert(child) {
                        waiting.push(child);
                    }
                }
            }
        }
        Ok(Self::In(found))
    }

    fn matches(&self, value: ValueRef<'_>, buffer: &mut String) -> bool {
        match self {
            Self::Empty => value.is_empty(),
            Self::NotEmpty => !value.is_empty(),
            Self::Text(TextTest::NotContains, _) if value.is_empty() => true,
            _ if value.is_empty() => false,
            Self::Text(test, wanted) => {
                if !matches!(value, ValueRef::Text(_) | ValueRef::List(_)) {
                    return false;
                }
                // 여러 값을 고른 셀은 하나라도 맞으면 맞는다. «포함하지 않음»은 하나도 없어야 한다.
                let negative = matches!(test, TextTest::NotContains);
                let found = texts(value).any(|text| {
                    fold_into(text, buffer);
                    match test {
                        TextTest::Contains | TextTest::NotContains => {
                            buffer.contains(wanted.as_str())
                        }
                        TextTest::Equals => buffer == wanted,
                        TextTest::StartsWith => buffer.starts_with(wanted.as_str()),
                        TextTest::EndsWith => buffer.ends_with(wanted.as_str()),
                    }
                });
                found != negative
            }
            Self::Number(from, to) => {
                matches!(value, ValueRef::Number(number) if (*from, *to).contains(&number))
            }
            Self::Date(from, to, calendar) => match value {
                ValueRef::Text(text) => {
                    let date = match calendar {
                        Some(calendar) => calendar.date(text),
                        None => stored_date(text).map(Cow::Borrowed),
                    };
                    date.is_some_and(|date| (*from, *to).contains(&&*date))
                }
                _ => false,
            },
            Self::In(values) => match value {
                ValueRef::Text(text) => values.contains(text),
                // 묶음과 차트는 참과 거짓도 글자로 적는다.
                ValueRef::Bool(flag) => values.contains(if flag { "true" } else { "false" }),
                ValueRef::List(items) => {
                    // 묶음이나 차트에서 고른 것이면 값의 조합이 같아야 한다.
                    items.iter().any(|item| values.contains(item.as_str()))
                        || (values.iter().any(|value| value.starts_with(LIST_MARK))
                            && values.contains(list_token(items).as_str()))
                }
                _ => false,
            },
        }
    }
}

impl ValueRef<'_> {
    /// 유한하지 않은 숫자는 값으로 받지 않으므로 빈 값과 같게 다룬다.
    pub(crate) fn is_empty(self) -> bool {
        match self {
            Self::Null => true,
            Self::Bool(_) => false,
            Self::Number(number) => !number.is_finite(),
            Self::Text(text) => text.is_empty(),
            Self::List(items) => items.iter().all(String::is_empty),
        }
    }
}

fn is_empty(value: &Value) -> bool {
    ValueRef::from(value).is_empty()
}

fn number(value: &Value) -> Option<f64> {
    match value {
        Value::Number(number) if number.is_finite() => Some(*number),
        _ => None,
    }
}

fn date(value: &Value) -> Option<&str> {
    match value {
        Value::Text(text) if text.len() == 10 && is_date(text) => Some(text),
        _ => None,
    }
}

/// 숫자와 날짜의 비교 연산자를 범위 하나로 바꾼다.
fn range<'a, T: PartialOrd + Copy>(
    rule: &'a Rule,
    read: impl Fn(&'a Value) -> Option<T>,
) -> Result<(Bound<T>, Bound<T>), String> {
    let value = rule.value.as_ref().and_then(&read).ok_or(".value")?;
    Ok(match rule.op {
        Op::Gt => (Bound::Excluded(value), Bound::Unbounded),
        Op::Lt => (Bound::Unbounded, Bound::Excluded(value)),
        Op::Gte | Op::OnOrAfter => (Bound::Included(value), Bound::Unbounded),
        Op::Lte | Op::OnOrBefore => (Bound::Unbounded, Bound::Included(value)),
        Op::Between => {
            let to = rule.to.as_ref().and_then(&read).ok_or(".to")?;
            if value > to {
                return Err(".to".into());
            }
            (Bound::Included(value), Bound::Included(to))
        }
        _ => (Bound::Included(value), Bound::Included(value)),
    })
}

/// 저장된 값의 날짜 부분. 시간이 붙어 있으면 앞 10자리만 쓴다.
pub(crate) fn stored_date(text: &str) -> Option<&str> {
    let date = text.get(..10).filter(|date| is_date(date))?;
    let digit_follows = text.as_bytes().get(10).is_some_and(u8::is_ascii_digit);
    (!digit_follows).then_some(date)
}

/// 달력에 있는 `YYYY-MM-DD`인지 본다.
fn is_date(text: &str) -> bool {
    let &[y1, y2, y3, y4, b'-', m1, m2, b'-', d1, d2] = text.as_bytes() else {
        return false;
    };
    if ![y1, y2, y3, y4, m1, m2, d1, d2]
        .iter()
        .all(u8::is_ascii_digit)
    {
        return false;
    }
    let read = |digits: &[u8]| {
        digits
            .iter()
            .fold(0_u32, |sum, digit| sum * 10 + u32::from(digit - b'0'))
    };
    let (year, month, day) = (read(&[y1, y2, y3, y4]), read(&[m1, m2]), read(&[d1, d2]));
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    (1..=days).contains(&day)
}
