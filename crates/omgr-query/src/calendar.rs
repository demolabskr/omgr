//! 날짜와 시각의 묶음. 달력만 쓰고 시간대 자료는 쓰지 않는다.

use std::borrow::Cow;

use serde::{Deserialize, Serialize};

use crate::matcher::stored_date;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Unit {
    Year,
    Half,
    Quarter,
    Month,
    Week,
    Day,
    /// 월요일이 1이고 일요일이 7이다.
    Weekday,
    /// 하루 가운데의 시. 0부터 23까지다.
    Hour,
    /// 시작하는 달이 든 해로 적는 회계연도.
    Fiscal,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Calendar {
    /// 한 주를 시작하는 요일. 월요일이 1이다.
    pub week_start: u8,
    /// 회계연도를 시작하는 달과 날.
    pub fiscal_month: u8,
    pub fiscal_day: u8,
    /// 시간대가 적힌 값을 옮길 곳: `(시작하는 때, 협정 세계시보다 앞선 분)`. 때는 1970년부터 센 분이다.
    /// 서머타임처럼 차이가 바뀌는 곳은 바뀔 때마다 하나씩 적는다. 비어 있으면 적힌 시각을 그대로 쓴다.
    pub offsets: Vec<(i64, i32)>,
}

impl Default for Calendar {
    fn default() -> Self {
        Self {
            week_start: 1,
            fiscal_month: 1,
            fiscal_day: 1,
            offsets: Vec::new(),
        }
    }
}

const DAY: i64 = 24 * 60;

impl Calendar {
    pub(crate) fn is_valid(&self) -> bool {
        (1..=7).contains(&self.week_start)
            && (1..=12).contains(&self.fiscal_month)
            && (1..=28).contains(&self.fiscal_day)
            && self
                .offsets
                .iter()
                .all(|(_, offset)| offset.abs() <= 24 * 60)
            && self.offsets.windows(2).all(|pair| pair[0].0 < pair[1].0)
    }

    /// 그 값이 든 묶음의 표기와 순서. 읽을 수 없으면 `None`이다.
    pub(crate) fn part(&self, text: &str, unit: Unit) -> Option<(String, i64)> {
        let (days, hour) = self.read(text)?;
        let (year, month, day) = civil(days);
        let numbered = |name: &str, size: i64| {
            let part = (month - 1) / size;
            (
                format!("{year:04}-{name}{}", part + 1),
                year * (12 / size) + part,
            )
        };
        Some(match unit {
            Unit::Year => (format!("{year:04}"), year),
            Unit::Half => numbered("H", 6),
            Unit::Quarter => numbered("Q", 3),
            Unit::Month => (format!("{year:04}-{month:02}"), year * 12 + month),
            Unit::Week => {
                let start = days - (weekday(days) - i64::from(self.week_start)).rem_euclid(7);
                (written(start), start)
            }
            Unit::Day => (written(days), days),
            Unit::Weekday => {
                let day = weekday(days);
                let place = (day - i64::from(self.week_start)).rem_euclid(7);
                (day.to_string(), place)
            }
            Unit::Hour => {
                let hour = hour?;
                (format!("{hour:02}"), hour)
            }
            Unit::Fiscal => {
                let start = (i64::from(self.fiscal_month), i64::from(self.fiscal_day));
                let year = if (month, day) < start { year - 1 } else { year };
                (format!("{year:04}"), year)
            }
        })
    }

    /// 시간대가 적힌 값을 옮긴 날짜(`YYYY-MM-DD`). 시각을 읽을 수 없으면 적힌 날짜를 쓴다.
    pub(crate) fn date<'a>(&self, text: &'a str) -> Option<Cow<'a, str>> {
        let date = stored_date(text)?;
        if text.len() == date.len() {
            return Some(Cow::Borrowed(date));
        }
        Some(
            self.read(text)
                .map_or(Cow::Borrowed(date), |(days, _)| Cow::Owned(written(days))),
        )
    }

    /// 그때의 차이. 적힌 첫 때보다 앞이면 첫 차이를 쓴다.
    fn offset(&self, minutes: i64) -> Option<i64> {
        let after = self.offsets.partition_point(|(from, _)| *from <= minutes);
        self.offsets
            .get(after.saturating_sub(1))
            .map(|(_, offset)| i64::from(*offset))
    }

    /// 1970-01-01부터 센 날과 시. 시각이 적혀 있지 않으면 시가 없다.
    fn read(&self, text: &str) -> Option<(i64, Option<i64>)> {
        let date = stored_date(text)?;
        let mut parts = date.split('-').map(|part| part.parse::<i64>().ok());
        let days = days(parts.next()??, parts.next()??, parts.next()??);
        let rest = &text[date.len()..];
        if rest.is_empty() {
            return Some((days, None));
        }
        let time = rest.strip_prefix(['T', ' '])?;
        let (hour, minute) = (two(time, 0)?, two(time, 3)?);
        if hour > 23 || minute > 59 || time.as_bytes().get(2) != Some(&b':') {
            return None;
        }
        let zone = zone(time.get(5..)?)?;
        let written = days * DAY + hour * 60 + minute;
        let minutes = zone
            .and_then(|zone| Some(written - zone + self.offset(written - zone)?))
            .unwrap_or(written);
        Some((
            minutes.div_euclid(DAY),
            Some(minutes.rem_euclid(DAY).div_euclid(60)),
        ))
    }
}

fn two(text: &str, at: usize) -> Option<i64> {
    let part = text.get(at..at + 2)?;
    part.bytes()
        .all(|byte| byte.is_ascii_digit())
        .then(|| part.parse().ok())?
}

/// 분 뒤에 적힌 초와 시간대. 시간대가 없으면 `Some(None)`, 읽을 수 없으면 `None`이다.
fn zone(rest: &str) -> Option<Option<i64>> {
    let rest = rest.trim_start_matches(|letter: char| {
        letter.is_ascii_digit() || letter == ':' || letter == '.'
    });
    let sign = match rest.as_bytes().first() {
        None => return Some(None),
        Some(b'Z' | b'z') if rest.len() == 1 => return Some(Some(0)),
        Some(b'+') => 1,
        Some(b'-') => -1,
        _ => return None,
    };
    let digits: String = rest[1..].chars().filter(|letter| *letter != ':').collect();
    let hours = two(&digits, 0)?;
    let minutes = if digits.len() == 2 {
        0
    } else {
        two(&digits, 2)?
    };
    (digits.len() <= 4).then_some(Some(sign * (hours * 60 + minutes)))
}

/// 월요일이 1이다.
fn weekday(days: i64) -> i64 {
    (days + 3).rem_euclid(7) + 1
}

fn written(days: i64) -> String {
    let (year, month, day) = civil(days);
    format!("{year:04}-{month:02}-{day:02}")
}

/// 그레고리력의 날짜를 1970-01-01부터 센 날로 바꾼다. 3월을 한 해의 처음으로 두면 윤일이 끝에 온다.
fn days(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let of_era = year.rem_euclid(400);
    let of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year - 719_468
}

fn civil(days: i64) -> (i64, i64, i64) {
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let of_era = shifted.rem_euclid(146_097);
    let year = (of_era - of_era / 1_460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year + year / 4 - year / 100);
    let part = (5 * of_year + 2) / 153;
    let day = of_year - (153 * part + 2) / 5 + 1;
    let month = if part < 10 { part + 3 } else { part - 9 };
    (year + era * 400 + i64::from(month <= 2), month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(text: &str, unit: Unit, calendar: &Calendar) -> Option<String> {
        calendar.part(text, unit).map(|(name, _)| name)
    }

    #[test]
    fn 아홉_가지_단위의_경계() {
        let plain = Calendar::default();
        for (text, unit, wanted) in [
            ("2026-12-31", Unit::Year, "2026"),
            ("2027-01-01", Unit::Year, "2027"),
            ("2026-06-30", Unit::Half, "2026-H1"),
            ("2026-07-01", Unit::Half, "2026-H2"),
            ("2026-03-31", Unit::Quarter, "2026-Q1"),
            ("2026-04-01", Unit::Quarter, "2026-Q2"),
            ("2024-02-29", Unit::Month, "2024-02"),
            ("2026-12-27", Unit::Week, "2026-12-21"),
            ("2026-12-28", Unit::Week, "2026-12-28"),
            ("2027-01-03", Unit::Week, "2026-12-28"),
            ("2026-12-24T23:59:59", Unit::Day, "2026-12-24"),
            ("2026-12-24", Unit::Weekday, "4"),
            ("1969-12-31", Unit::Weekday, "3"),
            ("2026-12-24 09:05", Unit::Hour, "09"),
        ] {
            assert_eq!(part(text, unit, &plain).as_deref(), Some(wanted), "{text}");
        }
        assert_eq!(part("2026-12-24", Unit::Hour, &plain), None);
        assert_eq!(part("2026-02-30", Unit::Day, &plain), None);
        assert_eq!(part("어제", Unit::Day, &plain), None);
    }

    #[test]
    fn 주와_회계연도의_시작을_바꾼다() {
        let own = Calendar {
            week_start: 7,
            fiscal_month: 4,
            ..Calendar::default()
        };
        assert_eq!(
            part("2026-12-27", Unit::Week, &own).as_deref(),
            Some("2026-12-27")
        );
        assert_eq!(
            part("2026-03-31", Unit::Fiscal, &own).as_deref(),
            Some("2025")
        );
        assert_eq!(
            part("2026-04-01", Unit::Fiscal, &own).as_deref(),
            Some("2026")
        );
        let order = |text| own.part(text, Unit::Weekday).map(|(_, order)| order);
        assert_eq!(
            (order("2026-12-27"), order("2026-12-28")),
            (Some(0), Some(1))
        );
    }

    #[test]
    fn 시간대가_적힌_값만_옮긴다() {
        let seoul = Calendar {
            offsets: vec![(0, 540)],
            ..Calendar::default()
        };
        for (text, wanted) in [
            ("2026-12-31T15:00:00Z", "2027-01-01"),
            ("2026-12-31T14:59:59.999Z", "2026-12-31"),
            ("2026-12-31T23:30:00-05:00", "2027-01-01"),
            ("2026-12-31T23:30:00", "2026-12-31"),
        ] {
            assert_eq!(
                part(text, Unit::Day, &seoul).as_deref(),
                Some(wanted),
                "{text}"
            );
        }
        assert_eq!(
            part("2026-12-31T15:00Z", Unit::Hour, &seoul).as_deref(),
            Some("00")
        );
    }

    #[test]
    fn 서머타임이_바뀌는_때를_따른다() {
        // 뉴욕은 2026-03-08 07:00Z에 -300분에서 -240분이 된다.
        let turn = days(2026, 3, 8) * DAY + 7 * 60;
        let york = Calendar {
            offsets: vec![(0, -300), (turn, -240)],
            ..Calendar::default()
        };
        for (text, wanted) in [("2026-03-08T06:59Z", "01"), ("2026-03-08T07:00Z", "03")] {
            assert_eq!(part(text, Unit::Hour, &york).as_deref(), Some(wanted));
        }
    }

    #[test]
    fn 날짜와_센_날이_서로_바뀐다() {
        for day in (-800_000..800_000).step_by(97) {
            let (year, month, of_month) = civil(day);
            assert_eq!(days(year, month, of_month), day);
        }
    }
}
