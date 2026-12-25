//! 고른 값에서 이어지는 값을 정하는 자동 채우기의 규칙.
//!
//! 값은 채우는 방향의 순서로 받는다. 위나 왼쪽으로 채우면 부르는 쪽이 뒤집어 준다.

use omgr_query::{decimal, from_decimal};
use serde::{Deserialize, Serialize};

const MONTHS: i64 = 12;

/// 열의 자료형. 글자 열의 `2027-01-01`은 날짜로 보지 않는다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Number,
    Date,
    Text,
    /// 고르는 값처럼 이어서 셀 수 없는 것
    Other,
}

/// 고른 값. 이어 갈 수 없는 값은 `null`로 받는다.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(untagged)]
pub enum Given {
    Number(f64),
    Text(String),
    Other(()),
}

/// 채울 값.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Filled {
    /// 고른 값 가운데 이 순번의 것을 그대로 쓴다.
    Same(usize),
    Value(Next),
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Next {
    Number(f64),
    Text(String),
}

/// `values`에 이어지는 값 `count`개. `back`이면 거꾸로 채우므로 날짜 하나를 하루씩 줄인다.
#[must_use]
pub fn fill(values: &[Given], count: usize, kind: Kind, back: bool) -> Vec<Filled> {
    if values.is_empty() {
        return Vec::new();
    }
    let next = match kind {
        Kind::Number => numbers(values, count),
        Kind::Date => dates(values, count, back),
        Kind::Text => numbered(values, count),
        Kind::Other => None,
    };
    next.map_or_else(
        || {
            (0..count)
                .map(|at| Filled::Same(at % values.len()))
                .collect()
        },
        |next| next.into_iter().map(Filled::Value).collect(),
    )
}

fn texts(values: &[Given]) -> Option<Vec<&str>> {
    values
        .iter()
        .map(|value| match value {
            Given::Text(text) => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

/// 이웃한 값의 간격이 모두 같으면 그 간격이다. 값이 하나면 `None`이다.
fn even(values: &[i128]) -> Option<i128> {
    let [first, second, ..] = values else {
        return None;
    };
    let step = second.checked_sub(*first)?;
    values
        .windows(2)
        .all(|pair| matches!(pair, [one, other] if other.checked_sub(*one) == Some(step)))
        .then_some(step)
}

/// `last`에서 `step`씩 이어 간 값.
fn onward(last: i128, step: i128, count: usize) -> Option<Vec<i128>> {
    let mut value = last;
    (0..count)
        .map(|_| {
            value = value.checked_add(step)?;
            Some(value)
        })
        .collect()
}

/// 0.1씩 늘려도 끝자리가 틀어지지 않게 십진수의 정수로 바꿔 센다.
fn numbers(values: &[Given], count: usize) -> Option<Vec<Next>> {
    let parts: Vec<(i128, u32)> = values
        .iter()
        .map(|value| match value {
            Given::Number(number) => decimal(*number),
            _ => None,
        })
        .collect::<Option<_>>()?;
    let scale = parts.iter().map(|(_, scale)| *scale).max()?;
    let units: Vec<i128> = parts
        .into_iter()
        .map(|(units, own)| units.checked_mul(10_i128.checked_pow(scale - own)?))
        .collect::<Option<_>>()?;
    let next = onward(*units.last()?, even(&units)?, count)?;
    Some(
        next.into_iter()
            .map(|units| Next::Number(from_decimal(units, scale)))
            .collect(),
    )
}

/// 앞 글자와 자릿수가 이어지는 번호. `A-009`와 `A-010` 다음은 `A-011`이다.
fn numbered(values: &[Given], count: usize) -> Option<Vec<Next>> {
    let parts: Vec<(&str, &str)> = texts(values)?
        .into_iter()
        .map(|text| text.split_at(text.trim_end_matches(|c: char| c.is_ascii_digit()).len()))
        .collect();
    let (head, _) = *parts.first()?;
    if parts.iter().any(|(own, _)| *own != head) {
        return None;
    }
    let numbers: Vec<i128> = parts
        .iter()
        .map(|(_, digits)| digits.parse().ok())
        .collect::<Option<_>>()?;
    let step = even(&numbers)?;
    // 앞자리를 0으로 채운 번호면 자릿수를 맞춘다.
    let width = parts
        .iter()
        .map(|(_, digits)| digits)
        .filter(|digits| digits.len() > 1 && digits.starts_with('0'))
        .map(|digits| digits.len())
        .max()
        .unwrap_or(0);
    onward(*numbers.last()?, step, count)?
        .into_iter()
        .map(|number| (number >= 0).then(|| Next::Text(format!("{head}{number:0width$}"))))
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Day {
    year: i64,
    month: i64,
    day: i64,
}

const fn is_leap(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

const fn days_in(year: i64, month: i64) -> i64 {
    match month {
        2 if is_leap(year) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

impl Day {
    /// `2027-01-01`로 시작하는 글자를 날짜와 나머지로 나눈다.
    fn read(text: &str) -> Option<(Self, &str)> {
        let (date, rest) = text.split_at_checked(10)?;
        let number = |from: usize, to: usize| {
            let digits = date.get(from..to)?;
            digits
                .bytes()
                .all(|byte| byte.is_ascii_digit())
                .then(|| digits.parse::<i64>().ok())
                .flatten()
        };
        let bytes = date.as_bytes();
        if bytes.get(4) != Some(&b'-') || bytes.get(7) != Some(&b'-') {
            return None;
        }
        let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
        let real = (1..=12).contains(&month) && (1..=days_in(year, month)).contains(&day);
        (real && (rest.is_empty() || rest.starts_with(['T', ' '])))
            .then_some((Self { year, month, day }, rest))
    }

    fn write(self, rest: &str) -> Option<Next> {
        let Self { year, month, day } = self;
        (0..=9999)
            .contains(&year)
            .then(|| Next::Text(format!("{year:04}-{month:02}-{day:02}{rest}")))
    }

    /// 1970-01-01부터 센 날. 3월에 해를 시작하면 윤일이 끝에 온다.
    fn number(self) -> i64 {
        let year = if self.month <= 2 {
            self.year - 1
        } else {
            self.year
        };
        let era = year.div_euclid(400);
        let of_era = year.rem_euclid(400);
        let of_year = (153 * ((self.month + 9) % 12) + 2) / 5 + self.day - 1;
        era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year - 719_468
    }

    fn from_number(number: i64) -> Self {
        let shifted = number + 719_468;
        let era = shifted.div_euclid(146_097);
        let of_era = shifted.rem_euclid(146_097);
        let year = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
        let of_year = of_era - (365 * year + year / 4 - year / 100);
        let month = (5 * of_year + 2) / 153;
        let day = of_year - (153 * month + 2) / 5 + 1;
        let month = if month < 10 { month + 3 } else { month - 9 };
        Self {
            year: era * 400 + year + i64::from(month <= 2),
            month,
            day,
        }
    }

    const fn months(self) -> i64 {
        self.year * MONTHS + self.month - 1
    }

    const fn is_last(self) -> bool {
        self.day == days_in(self.year, self.month)
    }
}

fn dates(values: &[Given], count: usize, back: bool) -> Option<Vec<Next>> {
    let parts: Vec<(Day, &str)> = texts(values)?
        .into_iter()
        .map(Day::read)
        .collect::<Option<_>>()?;
    let (last, rest) = *parts.last()?;
    // 시각이 서로 다르면 하루 단위로 이어 갈 수 없다.
    if parts.iter().any(|(_, own)| *own != rest) {
        return None;
    }
    if let Some(step) = month_step(&parts) {
        // 1월 31일, 2월 28일처럼 모두 월말이면 월말로 이어 간다.
        let ends = parts.iter().all(|(day, _)| day.is_last());
        let wanted = parts.iter().map(|(day, _)| day.day).max()?;
        return onward(last.months().into(), step.into(), count)?
            .into_iter()
            .map(|months| {
                let months = i64::try_from(months).ok()?;
                let (year, month) = (months.div_euclid(MONTHS), months.rem_euclid(MONTHS) + 1);
                let most = days_in(year, month);
                let day = if ends { most } else { wanted.min(most) };
                Day { year, month, day }.write(rest)
            })
            .collect();
    }
    let numbers: Vec<i128> = parts.iter().map(|(day, _)| day.number().into()).collect();
    let step = match numbers.len() {
        1 => {
            if back {
                -1
            } else {
                1
            }
        }
        _ => even(&numbers)?,
    };
    onward(*numbers.last()?, step, count)?
        .into_iter()
        .map(|number| Day::from_number(i64::try_from(number).ok()?).write(rest))
        .collect()
}

/// 같은 날이나 월말로 몇 달씩 떨어져 있으면 그 달 수다.
fn month_step(parts: &[(Day, &str)]) -> Option<i64> {
    let months: Vec<i128> = parts.iter().map(|(day, _)| day.months().into()).collect();
    let step = even(&months).filter(|step| *step != 0)?;
    let day = parts.iter().map(|(day, _)| day.day).max()?;
    let same = parts
        .iter()
        .all(|(own, _)| own.day == day || (own.is_last() && own.day < day));
    let ends = parts.iter().all(|(own, _)| own.is_last());
    if same || ends {
        i64::try_from(step).ok()
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(values: &[&str]) -> Vec<Given> {
        values
            .iter()
            .map(|value| Given::Text((*value).to_owned()))
            .collect()
    }

    fn number(values: &[f64]) -> Vec<Given> {
        values.iter().copied().map(Given::Number).collect()
    }

    fn numbers_of(filled: Vec<Filled>) -> Vec<f64> {
        filled
            .into_iter()
            .map(|value| match value {
                Filled::Value(Next::Number(number)) => number,
                other => panic!("숫자가 아니다: {other:?}"),
            })
            .collect()
    }

    fn texts_of(filled: Vec<Filled>) -> Vec<String> {
        filled
            .into_iter()
            .map(|value| match value {
                Filled::Value(Next::Text(text)) => text,
                other => panic!("글자가 아니다: {other:?}"),
            })
            .collect()
    }

    fn same(filled: &[Filled]) -> Vec<usize> {
        filled
            .iter()
            .map(|value| match value {
                Filled::Same(at) => *at,
                other => panic!("되풀이가 아니다: {other:?}"),
            })
            .collect()
    }

    #[test]
    fn ac192_continues_even_numbers() {
        let fill = |values: &[f64], count| fill(&number(values), count, Kind::Number, false);
        assert_eq!(numbers_of(fill(&[2.0, 4.0], 2)), [6.0, 8.0]);
        assert_eq!(numbers_of(fill(&[0.1, 0.2], 3)), [0.3, 0.4, 0.5]);
        assert_eq!(numbers_of(fill(&[10.0, 7.5], 2)), [5.0, 2.5]);
        assert_eq!(numbers_of(fill(&[3.0, 3.0], 1)), [3.0]);
        // 하나이거나 간격이 다르면 되풀이한다.
        assert_eq!(same(&fill(&[5.0], 3)), [0, 0, 0]);
        assert_eq!(same(&fill(&[1.0, 2.0, 5.0], 4)), [0, 1, 2, 0]);
    }

    #[test]
    fn ac192_repeats_what_cannot_be_counted() {
        let halves = text(&["오전", "오후"]);
        assert_eq!(same(&fill(&halves, 3, Kind::Text, false)), [0, 1, 0]);
        let mixed = [Given::Number(1.0), Given::Other(())];
        assert_eq!(same(&fill(&mixed, 3, Kind::Number, false)), [0, 1, 0]);
        let choices = text(&["A1", "A2"]);
        assert_eq!(same(&fill(&choices, 2, Kind::Other, false)), [0, 1]);
        assert!(fill(&[], 3, Kind::Text, false).is_empty());
    }

    #[test]
    fn ac192_continues_dates() {
        let fill = |values: &[&str], count, back| {
            texts_of(super::fill(&text(values), count, Kind::Date, back))
        };
        assert_eq!(
            fill(&["2027-02-27"], 3, false),
            ["2027-02-28", "2027-03-01", "2027-03-02"]
        );
        assert_eq!(fill(&["2027-01-01"], 1, true), ["2026-12-31"]);
        assert_eq!(
            fill(&["2027-01-01T09:30", "2027-01-08T09:30"], 1, false),
            ["2027-01-15T09:30"]
        );
        assert_eq!(
            fill(&["2027-01-31", "2027-02-28"], 2, false),
            ["2027-03-31", "2027-04-30"]
        );
        assert_eq!(
            fill(&["2027-11-15", "2027-12-15"], 2, false),
            ["2028-01-15", "2028-02-15"]
        );
        // 30일은 2월에만 월말로 줄인다.
        assert_eq!(
            fill(&["2026-12-30", "2027-01-30"], 2, false),
            ["2027-02-28", "2027-03-30"]
        );
        assert_eq!(
            fill(&["2027-03-02", "2027-03-01"], 1, false),
            ["2027-02-28"]
        );
    }

    #[test]
    fn dates_that_cannot_be_counted_are_repeated() {
        for values in [
            &["2027-01-01T09:00", "2027-01-02T10:00"][..],
            &["2027-02-30"],
            &["곧"],
            &["2027-01-01", "2027-01-02", "2027-01-09"],
        ] {
            let filled = fill(&text(values), 1, Kind::Date, false);
            assert_eq!(same(&filled), [0], "{values:?}");
        }
        // 네 자리 해를 벗어나면 만들지 않는다.
        let last = fill(&text(&["9999-12-31"]), 1, Kind::Date, false);
        assert_eq!(same(&last), [0]);
    }

    #[test]
    fn continues_trailing_numbers() {
        let fill = |values: &[&str], count| super::fill(&text(values), count, Kind::Text, false);
        assert_eq!(texts_of(fill(&["A-009", "A-010"], 2)), ["A-011", "A-012"]);
        assert_eq!(texts_of(fill(&["주문 1", "주문 3"], 1)), ["주문 5"]);
        // 자릿수가 섞이면 0으로 채운 번호에 맞춘다.
        assert_eq!(texts_of(fill(&["A-10", "A-009"], 1)), ["A-008"]);
        assert_eq!(same(&fill(&["A-001"], 2)), [0, 0]);
        assert_eq!(same(&fill(&["A-1", "B-2"], 2)), [0, 1]);
        // 0보다 작아지는 번호는 만들지 않는다.
        assert_eq!(same(&fill(&["A-1", "A-0"], 1)), [0]);
    }

    #[test]
    fn day_numbers_round_trip() {
        for number in [-719_528, -1, 0, 59, 11_016, 20_454, 2_932_896] {
            assert_eq!(Day::from_number(number).number(), number);
        }
        let (day, _) = Day::read("1970-01-01").unwrap();
        assert_eq!(day.number(), 0);
    }
}
