//! `SUMIF`와 `COUNTIF`의 조건. `">=3"`, `"서울"`, `"가상*"`과 숫자를 받는다.

use std::cmp::Ordering;

use crate::eval::{compare_numbers, read_exactly};
use crate::value::Value;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Test {
    Equal,
    NotEqual,
    Less,
    LessOrEqual,
    Greater,
    GreaterOrEqual,
}

#[derive(Clone, Debug)]
pub(crate) struct Criterion {
    test: Test,
    wanted: Value,
}

impl Criterion {
    pub(crate) fn read(value: &Value) -> Self {
        let Value::Text(text) = value else {
            return Self {
                test: Test::Equal,
                wanted: value.clone(),
            };
        };
        let (test, rest) = [
            (">=", Test::GreaterOrEqual),
            ("<=", Test::LessOrEqual),
            ("<>", Test::NotEqual),
            (">", Test::Greater),
            ("<", Test::Less),
            ("=", Test::Equal),
        ]
        .into_iter()
        .find_map(|(sign, test)| text.strip_prefix(sign).map(|rest| (test, rest)))
        .unwrap_or((Test::Equal, text));
        let wanted = if rest.is_empty() {
            Value::Empty
        } else if rest.eq_ignore_ascii_case("true") || rest.eq_ignore_ascii_case("false") {
            Value::Bool(rest.eq_ignore_ascii_case("true"))
        } else {
            read_exactly(rest).unwrap_or_else(|| Value::text(rest))
        };
        Self { test, wanted }
    }

    pub(crate) fn matches(&self, value: &Value) -> bool {
        if matches!(value, Value::Error(_)) {
            return false;
        }
        match self.test {
            Test::Equal => self.equals(value),
            Test::NotEqual => !self.equals(value),
            _ => {
                let order = match (&self.wanted, value) {
                    (Value::Text(wanted), Value::Text(text)) => {
                        Some(text.to_lowercase().cmp(&wanted.to_lowercase()))
                    }
                    (wanted, value) if wanted.is_number() && value.is_number() => {
                        order_of(value, wanted)
                    }
                    _ => None,
                };
                match self.test {
                    Test::Less => order == Some(Ordering::Less),
                    Test::LessOrEqual => order.is_some_and(Ordering::is_le),
                    Test::Greater => order == Some(Ordering::Greater),
                    _ => order.is_some_and(Ordering::is_ge),
                }
            }
        }
    }

    fn equals(&self, value: &Value) -> bool {
        match (&self.wanted, value) {
            (Value::Empty, Value::Empty) => true,
            (Value::Empty, Value::Text(text)) => text.is_empty(),
            (Value::Text(pattern), Value::Text(text)) => {
                wildcard(&letters(pattern), &letters(text))
            }
            (Value::Bool(wanted), Value::Bool(value)) => wanted == value,
            // 숫자로 읽히는 글자끼리는 숫자로 견준다.
            (wanted, Value::Text(text)) if wanted.is_number() => read_exactly(text)
                .is_some_and(|number| order_of(&number, wanted) == Some(Ordering::Equal)),
            (wanted, value) if wanted.is_number() && value.is_number() => {
                order_of(value, wanted) == Some(Ordering::Equal)
            }
            _ => false,
        }
    }
}

/// 실수 셀은 이미 배정밀도로 읽은 값이므로 조건도 배정밀도로 견준다.
fn order_of(value: &Value, wanted: &Value) -> Option<Ordering> {
    if matches!(value, Value::Float(_)) {
        return value.as_f64()?.partial_cmp(&wanted.as_f64()?);
    }
    compare_numbers(value, wanted)
}

fn letters(text: &str) -> Vec<char> {
    text.to_lowercase().chars().collect()
}

/// `*`는 아무 글자, `?`는 한 글자, `~` 뒤의 글자는 그대로다. 되짚는 자리를 하나만 두어 길이의 곱을 넘지 않는다.
fn wildcard(pattern: &[char], text: &[char]) -> bool {
    let (mut at, mut read) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while read < text.len() {
        let (literal, width) = match pattern.get(at) {
            Some('~') if matches!(pattern.get(at + 1), Some('*' | '?' | '~')) => {
                (pattern.get(at + 1), 2)
            }
            Some('*') => {
                star = Some((at + 1, read));
                at += 1;
                continue;
            }
            Some('?') => (Some(&text[read]), 1),
            other => (other, 1),
        };
        if literal == Some(&text[read]) {
            at += width;
            read += 1;
        } else if let Some((after, from)) = star {
            at = after;
            read = from + 1;
            star = Some((after, read));
        } else {
            return false;
        }
    }
    pattern[at..].iter().all(|letter| *letter == '*')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 조건을_읽고_견준다() {
        let test = |criterion: &str, value: Value| {
            Criterion::read(&Value::text(criterion)).matches(&value)
        };
        assert!(test(">=3", 3.into()) && test(">=3", Value::float(3.5)) && !test(">=3", 2.into()));
        assert!(!test(">=3", Value::text("많음")) && !test(">=3", Value::Empty));
        assert!(test("가상*", Value::text("가상 상사")) && !test("가상*", Value::text("상사")));
        assert!(
            test("a?c", Value::text("ABC"))
                && test("a~?c", Value::text("a?c"))
                && !test("a~?c", Value::text("abc"))
        );
        assert!(test("", Value::Empty) && test("=", Value::text("")) && test("<>", 0.into()));
        assert!(test("<>서울", Value::text("부산")) && test("<>서울", Value::Empty));
        assert!(test("3", Value::text("3")) && test("3", Value::float(3.0)));
        assert!(!wildcard(
            &letters(&"*a".repeat(40)),
            &letters(&"b".repeat(2000))
        ));
    }
}
