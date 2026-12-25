//! 파일에 넣는 합계. 더하는 동안 이진 실수를 거치지 않아 `0.1`을 열 번 더하면 1이다.

use std::cmp::Ordering;

use serde::{Deserialize, Serialize};

use crate::convert::ValueType;
use crate::decimal::Decimal;
use crate::value::Value;
use crate::write::{OutColumn, OutSheet};

/// 열의 합계 행에 넣을 값.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Total {
    Sum,
    Avg,
    Min,
    Max,
    Count,
}

/// `value × 10^-scale`
#[derive(Clone, Copy, Debug)]
struct Exact {
    value: i128,
    scale: u32,
}

impl Exact {
    const ZERO: Self = Self { value: 0, scale: 0 };

    fn of(column: &OutColumn, value: &Value) -> Option<Self> {
        let decimal = match value {
            Value::Number(number) if number.fract() == 0.0 && number.abs() < 9.0e15 => {
                return Some(Self {
                    value: *number as i128,
                    scale: 0,
                });
            }
            Value::Number(number) => Decimal::from_f64(*number)?,
            Value::Text(text) if column.kind == Some(ValueType::Number) && !column.identifier => {
                Decimal::parse(text)?
            }
            _ => return None,
        };
        // 숫자지만 담을 수 없을 만큼 길면 넘친 것으로 알게 `scale`에 표시한다.
        Some(Self::parse(&decimal).unwrap_or(Self {
            value: 0,
            scale: u32::MAX,
        }))
    }

    fn parse(decimal: &Decimal) -> Option<Self> {
        let digits = decimal.to_string().replace('.', "");
        Some(Self {
            value: digits.parse().ok()?,
            scale: u32::try_from(decimal.fraction().len()).ok()?,
        })
    }

    /// 두 값의 소수 자릿수를 맞춘다.
    fn aligned(self, other: Self) -> Option<(i128, i128, u32)> {
        let scale = self.scale.max(other.scale);
        let raise = |one: Self| {
            one.value
                .checked_mul(10_i128.checked_pow(scale - one.scale)?)
        };
        Some((raise(self)?, raise(other)?, scale))
    }

    fn value(self) -> Value {
        let Some(mut decimal) = Decimal::parse(&self.value.to_string()) else {
            return Value::Missing;
        };
        decimal.shift_right(self.scale as usize);
        let text = decimal.to_string();
        let text = if text.contains('.') {
            text.trim_end_matches('0').trim_end_matches('.')
        } else {
            &text
        };
        match crate::write::exact_number(text) {
            Some(number) => Value::Number(number),
            None => Value::text(text),
        }
    }
}

/// 열마다의 합계. 합계가 없는 열은 [`Value::Missing`]이다. 자료가 아닌 행은 세지 않는다.
pub(crate) fn totals(sheet: &OutSheet, rows: &[Vec<Value>], marks: &[u8]) -> Vec<Value> {
    sheet
        .columns
        .iter()
        .enumerate()
        .map(|(at, column)| {
            let Some(total) = column.total else {
                return Value::Missing;
            };
            let values = rows
                .iter()
                .enumerate()
                .filter(|(row, _)| marks.get(*row).is_none_or(|mark| *mark == 0))
                .filter_map(|(_, row)| row.get(at));
            total_of(column, total, values).unwrap_or(Value::Missing)
        })
        .collect()
}

/// 담을 수 없을 만큼 큰 값이면 틀린 합계 대신 비워 둔다.
fn total_of<'a>(
    column: &OutColumn,
    total: Total,
    values: impl Iterator<Item = &'a Value>,
) -> Option<Value> {
    let mut count = 0_u32;
    let mut found: Option<Exact> = None;
    for value in values.filter_map(|value| Exact::of(column, value)) {
        count += 1;
        let last = found.unwrap_or(if matches!(total, Total::Min | Total::Max) {
            value
        } else {
            Exact::ZERO
        });
        if total == Total::Count {
            continue;
        }
        if value.scale == u32::MAX {
            return None;
        }
        let (one, other, scale) = last.aligned(value)?;
        found = Some(match total {
            Total::Min if other.cmp(&one) == Ordering::Less => value,
            Total::Max if other.cmp(&one) == Ordering::Greater => value,
            Total::Min | Total::Max => last,
            _ => Exact {
                value: one.checked_add(other)?,
                scale,
            },
        });
    }
    match total {
        Total::Count => Some(Value::Number(f64::from(count))),
        Total::Sum => Some(found.unwrap_or(Exact::ZERO).value()),
        Total::Avg => {
            let sum = match found?.value() {
                Value::Number(number) => number,
                Value::Text(text) => text.parse().ok()?,
                _ => return None,
            };
            Some(Value::Number(sum / f64::from(count)))
        }
        Total::Min | Total::Max => found.map(Exact::value),
    }
}

/// 합계 행. 앱이 직접 준 것이 있으면 그것을 쓰고, 이름만 줬으면 계산한다.
pub(crate) fn summary(sheet: &OutSheet) -> Option<Vec<Value>> {
    if let Some(summary) = &sheet.summary {
        return Some(summary.clone());
    }
    let label = sheet.total_label.as_ref()?;
    let mut row = totals(sheet, &sheet.rows, &sheet.marks);
    if let Some(at) = sheet
        .columns
        .iter()
        .position(|column| column.total.is_none())
    {
        row[at] = Value::text(label);
    }
    Some(row)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    fn total(kind: Total, values: &[Value]) -> Option<Value> {
        let column = OutColumn {
            kind: Some(ValueType::Number),
            ..OutColumn::default()
        };
        total_of(&column, kind, values.iter())
    }

    #[test]
    fn adds_without_binary_errors() {
        let tenths = vec![Value::Number(0.1); 10];
        assert_eq!(total(Total::Sum, &tenths), Some(Value::Number(1.0)));
        let long = [
            Value::text("12345678901234567890.05"),
            Value::text("0.95"),
            Value::Null,
        ];
        assert_eq!(
            total(Total::Sum, &long),
            Some(Value::text("12345678901234567891"))
        );
        assert_eq!(total(Total::Min, &long), Some(Value::Number(0.95)));
        assert_eq!(total(Total::Count, &long), Some(Value::Number(2.0)));
        let mixed = [Value::Number(-2.5), Value::Number(4.0)];
        assert_eq!(total(Total::Avg, &mixed), Some(Value::Number(0.75)));
        assert_eq!(total(Total::Max, &mixed), Some(Value::Number(4.0)));
        assert_eq!(total(Total::Sum, &[]), Some(Value::Number(0.0)));
        assert_eq!(total(Total::Avg, &[]), None);
        // 담을 수 없는 값이 있으면 나머지만 더한 합을 보이지 않는다.
        let huge = [Value::text(&"9".repeat(60)), Value::Number(1.0)];
        assert_eq!(total(Total::Sum, &huge), None);
        assert_eq!(total(Total::Count, &huge), Some(Value::Number(2.0)));
    }
}
