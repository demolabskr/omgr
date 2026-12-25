//! 조건부 서식의 판정. 색과 우선순위는 화면이 정한다.
//!
//! 규약은 `docs/columns.md`의 '조건부 서식' 절이다.

use std::collections::HashMap;
use std::slice;

use serde::Deserialize;

use crate::matcher::Matcher;
use crate::text::fold_into;
use crate::{Condition, Field, FieldType, Invalid, Op, Rows, Rule, Value, ValueRef, list_token};

/// 서식 규칙 하나의 판정 방식.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum FormatTest {
    /// 상세 조건과 같은 규칙으로 비교한다.
    Rule {
        op: Op,
        #[serde(default)]
        value: Option<Value>,
        #[serde(default)]
        to: Option<Value>,
        #[serde(default)]
        values: Option<Vec<String>>,
        #[serde(default)]
        include_children: bool,
    },
    Top(u32),
    Bottom(u32),
    Average(Side),
    Duplicate,
    Unique,
    Scale,
    Bar,
    Steps,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Above,
    Below,
}

/// 셀 하나의 판정.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Mark {
    No,
    Yes,
    /// 가장 작은 값(0)과 큰 값(1) 사이의 위치.
    Ratio(f64),
    /// 막대를 칠할 구간. 0 이상 1 이하다.
    Span {
        from: f64,
        to: f64,
    },
    /// 셋으로 나눈 단계. 0이 가장 낮다.
    Step(u8),
}

/// `scope`는 기준 자료, `cells`는 표시할 셀이다. 결과는 `cells`와 같은 순서다.
///
/// 값 비교를 뺀 방식에서 빈 값은 기준에 넣지 않고 맞지 않은 것으로 본다.
pub fn evaluate(
    field: &Field,
    test: &FormatTest,
    scope: &[Value],
    cells: &[Value],
) -> Result<Vec<Mark>, Invalid> {
    let numeric = matches!(
        test,
        FormatTest::Top(_)
            | FormatTest::Bottom(_)
            | FormatTest::Average(_)
            | FormatTest::Scale
            | FormatTest::Bar
            | FormatTest::Steps
    );
    if numeric && field.kind != FieldType::Number {
        return Err(Invalid::at("test"));
    }
    match *test {
        FormatTest::Rule {
            op,
            ref value,
            ref to,
            ref values,
            include_children,
        } => compare(
            field,
            Rule {
                key: field.key.clone(),
                op,
                value: value.clone(),
                to: to.clone(),
                values: values.clone(),
                include_children,
            },
            cells,
        ),
        FormatTest::Top(count) => ranked(count, scope, cells, true),
        FormatTest::Bottom(count) => ranked(count, scope, cells, false),
        FormatTest::Average(side) => Ok(average(side, scope, cells)),
        FormatTest::Duplicate => Ok(counted(scope, cells, |count| count > 1)),
        FormatTest::Unique => Ok(counted(scope, cells, |count| count == 1)),
        FormatTest::Scale => Ok(scale(scope, cells)),
        FormatTest::Bar => Ok(bar(scope, cells)),
        FormatTest::Steps => Ok(steps(scope, cells)),
    }
}

/// 표시할 셀만 담은 열 하나짜리 자료.
struct Cells<'a>(&'a [Value]);

impl Rows for Cells<'_> {
    fn len(&self) -> usize {
        self.0.len()
    }

    fn key(&self, _row: usize) -> &str {
        ""
    }

    fn value(&self, row: usize, _field: usize) -> ValueRef<'_> {
        self.0.get(row).map_or(ValueRef::Null, ValueRef::from)
    }
}

fn compare(field: &Field, rule: Rule, cells: &[Value]) -> Result<Vec<Mark>, Invalid> {
    // 서식은 조건 검색을 끈 열에도 걸 수 있다.
    let field = Field {
        filterable: true,
        ..field.clone()
    };
    let condition = Condition::Rule(rule);
    let matcher =
        Matcher::compile(&condition, slice::from_ref(&field), None).map_err(|invalid| Invalid {
            path: invalid.path.replacen("condition", "test", 1),
        })?;
    let rows = Cells(cells);
    let mut buffer = String::new();
    Ok((0..cells.len())
        .map(|row| {
            mark(
                matcher
                    .as_ref()
                    .is_some_and(|matcher| matcher.matches(&rows, row, &mut buffer)),
            )
        })
        .collect())
}

fn mark(found: bool) -> Mark {
    if found { Mark::Yes } else { Mark::No }
}

fn number(value: &Value) -> Option<f64> {
    match value {
        Value::Number(number) if number.is_finite() => Some(*number),
        _ => None,
    }
}

/// 숫자인 셀만 판정한다.
fn each(cells: &[Value], judge: impl Fn(f64) -> Mark) -> Vec<Mark> {
    cells
        .iter()
        .map(|cell| number(cell).map_or(Mark::No, &judge))
        .collect()
}

fn none(cells: &[Value]) -> Vec<Mark> {
    vec![Mark::No; cells.len()]
}

/// 기준 자료의 가장 작은 값과 큰 값.
fn bounds(scope: &[Value]) -> Option<(f64, f64)> {
    scope.iter().filter_map(number).fold(None, |bounds, value| {
        let (min, max) = bounds.unwrap_or((value, value));
        Some((min.min(value), max.max(value)))
    })
}

/// `min`에서 `max` 사이의 위치. 모두 같으면 가운데다.
fn position(value: f64, min: f64, max: f64) -> f64 {
    if max <= min {
        return 0.5;
    }
    // 반으로 나눠 빼면 아주 큰 수끼리도 넘치지 않는다.
    ((value / 2.0 - min / 2.0) / (max / 2.0 - min / 2.0)).clamp(0.0, 1.0)
}

/// 순위의 경계값과 같은 값은 모두 넣는다.
fn ranked(count: u32, scope: &[Value], cells: &[Value], top: bool) -> Result<Vec<Mark>, Invalid> {
    if count == 0 {
        return Err(Invalid::at("test"));
    }
    let mut values: Vec<f64> = scope.iter().filter_map(number).collect();
    let Some(last) = values.len().checked_sub(1) else {
        return Ok(none(cells));
    };
    // 전체를 정렬하지 않고 경계값 하나만 찾는다.
    let place = last.min(count as usize - 1);
    let (_, &mut edge, _) =
        values.select_nth_unstable_by(
            place,
            |a, b| {
                if top { b.total_cmp(a) } else { a.total_cmp(b) }
            },
        );
    Ok(each(cells, |value| {
        mark(if top { value >= edge } else { value <= edge })
    }))
}

fn average(side: Side, scope: &[Value], cells: &[Value]) -> Vec<Mark> {
    // 값이 모두 같으면 반올림 오차로 평균이 어긋나도 위아래가 없다.
    let Some((min, max)) = bounds(scope).filter(|(min, max)| min < max) else {
        return none(cells);
    };
    let count = scope.iter().filter_map(number).count() as f64;
    let sum: f64 = scope.iter().filter_map(number).sum();
    let mean = if sum.is_finite() {
        sum / count
    } else {
        scope.iter().filter_map(number).map(|n| n / count).sum()
    }
    .clamp(min, max);
    each(cells, |value| {
        mark(match side {
            Side::Above => value > mean,
            Side::Below => value < mean,
        })
    })
}

/// 같은 값인지 가리는 열쇠. 글자는 조건의 '일치'처럼 대소문자를 가리지 않는다.
#[derive(PartialEq, Eq, Hash)]
enum Same {
    Bool(bool),
    Number(u64),
    Text(String),
}

impl Same {
    fn new(value: &Value, buffer: &mut String) -> Option<Self> {
        if ValueRef::from(value).is_empty() {
            return None;
        }
        match value {
            Value::Null => None,
            Value::Bool(value) => Some(Self::Bool(*value)),
            // -0과 0은 같은 값이다.
            Value::Number(value) => Some(Self::Number((value + 0.0).to_bits())),
            Value::Text(text) => {
                fold_into(text, buffer);
                Some(Self::Text(buffer.clone()))
            }
            Value::List(items) => Some(Self::Text(list_token(items))),
        }
    }
}

fn counted(scope: &[Value], cells: &[Value], wanted: impl Fn(usize) -> bool) -> Vec<Mark> {
    let mut buffer = String::new();
    let mut counts: HashMap<Same, usize> = HashMap::new();
    for value in scope {
        if let Some(key) = Same::new(value, &mut buffer) {
            *counts.entry(key).or_default() += 1;
        }
    }
    cells
        .iter()
        .map(|cell| {
            let count = Same::new(cell, &mut buffer).and_then(|key| counts.get(&key));
            mark(count.is_some_and(|&count| wanted(count)))
        })
        .collect()
}

fn scale(scope: &[Value], cells: &[Value]) -> Vec<Mark> {
    let Some((min, max)) = bounds(scope) else {
        return none(cells);
    };
    each(cells, |value| Mark::Ratio(position(value, min, max)))
}

/// 음수가 있으면 0에서 시작하고, 없으면 가장 작은 값에서 시작한다.
fn bar(scope: &[Value], cells: &[Value]) -> Vec<Mark> {
    let Some((min, max)) = bounds(scope) else {
        return none(cells);
    };
    if min >= 0.0 {
        return each(cells, |value| Mark::Span {
            from: 0.0,
            to: position(value, min, max),
        });
    }
    let max = max.max(0.0);
    let zero = position(0.0, min, max);
    each(cells, |value| {
        let end = position(value, min, max);
        Mark::Span {
            from: zero.min(end),
            to: zero.max(end),
        }
    })
}

fn steps(scope: &[Value], cells: &[Value]) -> Vec<Mark> {
    let Some((min, max)) = bounds(scope) else {
        return none(cells);
    };
    each(cells, |value| {
        let ratio = position(value, min, max);
        Mark::Step(if ratio < 1.0 / 3.0 {
            0
        } else if ratio < 2.0 / 3.0 {
            1
        } else {
            2
        })
    })
}
