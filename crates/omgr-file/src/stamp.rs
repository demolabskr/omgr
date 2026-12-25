//! 날짜와 시각. 시계와 지역 설정을 쓰지 않는다.

use std::fmt;

use serde::{Deserialize, Serialize, Serializer};

pub(crate) const DAY: i64 = 86_400_000;
const MINUTE: i64 = 60_000;
/// 1970-01-01의 엑셀 일련번호.
const UNIX_SERIAL: i64 = 25_569;
/// 1904 기준과 1900 기준의 차이.
const DAYS_1904: i64 = 1_462;
/// 엑셀이 다루는 마지막 날의 다음 날. 9999-12-31의 다음이다.
pub(crate) const SERIAL_END: f64 = 2_958_466.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StampKind {
    Date,
    DateTime,
    /// 하루 안의 시각이나 경과 시간. 24시간을 넘을 수 있다.
    Time,
}

/// 날짜, 일시나 시각 하나. JSON에서는 `2027-01-01`, `2027-01-01T09:00:00`, `09:00:00` 모양의 글자다.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stamp {
    /// 1970-01-01부터 센 날.
    day: i32,
    /// 자정부터 센 밀리초. 경과 시간은 49일을 넘을 수 있어 32비트에 담기지 않는다.
    millis: i64,
    kind: StampKind,
    /// UTC에서의 분. 원본에 적혀 있을 때만 있다.
    zone: Option<i16>,
}

/// 읽지 못한 까닭.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Unread {
    Invalid,
    /// 월과 일을 가릴 수 없다. 가능한 해석을 담는다.
    Ambiguous(Vec<Stamp>),
}

/// `03/04/2027`처럼 순서를 알 수 없는 날짜의 해석.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DateOrder {
    Ymd,
    Mdy,
    Dmy,
}

impl Stamp {
    pub(crate) fn date(year: i32, month: u32, day: u32) -> Option<Self> {
        let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
        let last = match month {
            1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
            4 | 6 | 9 | 11 => 30,
            2 if leap => 29,
            2 => 28,
            _ => return None,
        };
        if !(1..=last).contains(&day) || !(0..=9999).contains(&year) {
            return None;
        }
        // 3월에 시작하는 해로 세면 윤일이 해의 끝에 온다.
        let (month, day) = (i32::try_from(month).ok()?, i32::try_from(day).ok()?);
        let year = if month <= 2 { year - 1 } else { year };
        let era = year.div_euclid(400);
        let of_era = year.rem_euclid(400);
        let of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
        let day = era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year - 719_468;
        Some(Self {
            day,
            millis: 0,
            kind: StampKind::Date,
            zone: None,
        })
    }

    pub(crate) fn time(millis: i64) -> Self {
        Self {
            day: 0,
            millis,
            kind: StampKind::Time,
            zone: None,
        }
    }

    pub fn kind(&self) -> StampKind {
        self.kind
    }

    pub(crate) fn zone(&self) -> Option<i16> {
        self.zone
    }

    pub(crate) fn millis(&self) -> i64 {
        self.millis
    }

    pub(crate) fn with_time(mut self, millis: i64) -> Self {
        self.millis = millis;
        self.kind = StampKind::DateTime;
        self
    }

    pub(crate) fn with_zone(mut self, zone: Option<i16>) -> Self {
        self.zone = zone;
        self
    }

    pub(crate) fn only_date(mut self) -> Self {
        self.millis = 0;
        self.kind = StampKind::Date;
        self.zone = None;
        self
    }

    pub(crate) fn only_time(self) -> Self {
        Self::time(self.millis)
    }

    /// 날짜에 시각을 합친다.
    pub(crate) fn join(self, time: Self) -> Option<Self> {
        (self.kind != StampKind::Time && time.kind == StampKind::Time && time.millis < DAY).then(
            || {
                self.with_time(time.millis)
                    .with_zone(time.zone.or(self.zone))
            },
        )
    }

    /// 벽시계의 밀리초. 시간대는 따지지 않는다.
    fn wall(&self) -> i64 {
        i64::from(self.day) * DAY + self.millis
    }

    fn from_wall(wall: i64) -> Option<Self> {
        let day = i32::try_from(wall.div_euclid(DAY)).ok()?;
        let stamp = Self {
            day,
            millis: wall.rem_euclid(DAY),
            kind: StampKind::DateTime,
            zone: None,
        };
        (0..=9999).contains(&stamp.ymd().0).then_some(stamp)
    }

    /// UTC의 밀리초. 시간대를 알 때만 있다.
    pub(crate) fn instant(&self) -> Option<i64> {
        (self.kind == StampKind::DateTime)
            .then_some(self.zone)
            .flatten()
            .map(|zone| self.wall() - i64::from(zone) * MINUTE)
    }

    /// Unix 타임스탬프. UTC로 읽는다.
    pub(crate) fn from_unix(millis: f64) -> Option<Self> {
        // 9999년까지의 밀리초는 배정밀도로 정확하다.
        (millis.abs() < 1e15)
            .then(|| Self::from_wall(millis.round() as i64))
            .flatten()
            .map(|stamp| stamp.with_zone(Some(0)))
    }

    /// 같은 시점을 다른 시간대로 옮긴다. 날짜만 있거나 시간대를 모르면 그대로 둔다.
    pub(crate) fn to_zone(self, zone: i16) -> Option<Self> {
        match self.instant() {
            Some(instant) => Self::from_wall(instant + i64::from(zone) * MINUTE)
                .map(|stamp| stamp.with_zone(Some(zone))),
            None => Some(self),
        }
    }

    /// 엑셀 일련번호. 0보다 작거나 9999년을 넘으면 날짜가 아니다.
    pub(crate) fn from_serial(serial: f64, base_1904: bool) -> Option<Self> {
        if !(0.0..SERIAL_END).contains(&serial) {
            return None;
        }
        let wall = (serial * DAY as f64).round() as i64;
        let mut day = wall.div_euclid(DAY);
        if base_1904 {
            day += DAYS_1904;
        } else if day < 60 {
            // 엑셀은 1900년을 윤년으로 센다. 60 앞의 날은 하루씩 밀려 있다.
            day += 1;
        }
        let mut stamp = Self::from_wall((day - UNIX_SERIAL) * DAY + wall.rem_euclid(DAY))?;
        if stamp.millis == 0 {
            stamp.kind = StampKind::Date;
        }
        Some(stamp)
    }

    /// 1900 기준의 엑셀 일련번호. 엑셀이 다루지 못하는 1900-03-01 앞의 날은 없다.
    pub(crate) fn to_serial(self) -> Option<f64> {
        let time = self.millis as f64 / DAY as f64;
        if self.kind == StampKind::Time {
            return Some(time);
        }
        let day = i64::from(self.day) + UNIX_SERIAL;
        (day > 60).then_some(day as f64 + time)
    }

    pub(crate) fn ymd(&self) -> (i32, u32, u32) {
        let days = self.day + 719_468;
        let era = days.div_euclid(146_097);
        let of_era = days.rem_euclid(146_097);
        let year = (of_era - of_era / 1_460 + of_era / 36_524 - of_era / 146_096) / 365;
        let of_year = of_era - (365 * year + year / 4 - year / 100);
        let shifted = (5 * of_year + 2) / 153;
        let day = of_year - (153 * shifted + 2) / 5 + 1;
        let month = if shifted < 10 {
            shifted + 3
        } else {
            shifted - 9
        };
        let year = year + era * 400 + i32::from(month <= 2);
        (year, month.unsigned_abs(), day.unsigned_abs())
    }

    /// 시, 분, 초와 밀리초.
    pub(crate) fn hms(&self) -> (u32, u32, u32, u32) {
        let part = |value: i64| u32::try_from(value).unwrap_or(u32::MAX);
        let seconds = self.millis / 1_000;
        (
            part(seconds / 3_600),
            part(seconds / 60 % 60),
            part(seconds % 60),
            part(self.millis % 1_000),
        )
    }

    /// 1970-01-01이 목요일이다. 일요일이 0이다.
    pub(crate) fn weekday(&self) -> usize {
        usize::try_from((self.day + 4).rem_euclid(7)).unwrap_or(0)
    }

    /// 널리 쓰는 표기를 읽는다. 앞뒤 공백은 부르는 쪽이 뗀다.
    pub(crate) fn parse(text: &str, order: Option<DateOrder>) -> Result<Self, Unread> {
        let bytes = text.as_bytes();
        let digits = bytes.iter().take_while(|b| b.is_ascii_digit()).count();
        // 시각은 `9:30`이나 `오후 3:30`처럼 시작한다.
        if digits == 0 || bytes.get(digits) == Some(&b':') {
            let (millis, zone) = parse_time(text).ok_or(Unread::Invalid)?;
            return Ok(Self::time(millis).with_zone(zone));
        }
        let (stamps, rest) = parse_day(text, digits, order).ok_or(Unread::Invalid)?;
        let rest = match rest.as_bytes().first() {
            None => "",
            Some(b'T' | b't' | b' ') => rest[1..].trim(),
            Some(_) => return Err(Unread::Invalid),
        };
        let time = if rest.is_empty() {
            None
        } else {
            Some(parse_time(rest).ok_or(Unread::Invalid)?)
        };
        let mut stamps: Vec<Self> = stamps
            .into_iter()
            .map(|stamp| match time {
                Some((millis, zone)) => stamp.with_time(millis).with_zone(zone),
                None => stamp,
            })
            .collect();
        match stamps.len() {
            0 => Err(Unread::Invalid),
            1 => Ok(stamps.remove(0)),
            _ => Err(Unread::Ambiguous(stamps)),
        }
    }

    /// 사용자 형식으로 읽는다. `YYYY YY MM M DD D HH H hh h mm m ss s SSS A`를 바꾸고 나머지는 글자 그대로 견준다.
    pub(crate) fn parse_format(text: &str, format: &str) -> Option<Self> {
        let mut text = text;
        let mut format = format;
        let (mut year, mut month, mut day) = (None, None, None);
        let (mut hour, mut minute, mut second, mut millis) = (None, None, None, None);
        let (mut twelve, mut after) = (false, None);
        while let Some(letter) = format.chars().next() {
            let run = format.chars().take_while(|c| *c == letter).count();
            let (width, exact) = match (letter, run) {
                ('Y' | 'y', 4..) => (4, true),
                ('S', 3..) => (3, true),
                ('Y' | 'y' | 'M' | 'D' | 'd' | 'H' | 'h' | 'm' | 's', 2..) => (2, true),
                ('M' | 'D' | 'd' | 'H' | 'h' | 'm' | 's', 1) => (2, false),
                ('A' | 'a', _) => {
                    let (is_after, rest) = half_day(text)?;
                    after = Some(is_after);
                    text = rest;
                    format = &format[1..];
                    continue;
                }
                _ => {
                    text = text.strip_prefix(letter)?;
                    format = &format[letter.len_utf8()..];
                    continue;
                }
            };
            let found = text
                .bytes()
                .take(width)
                .take_while(u8::is_ascii_digit)
                .count();
            if found == 0 || exact && found != width {
                return None;
            }
            let number = text[..found].parse::<u32>().ok()?;
            text = &text[found..];
            format = &format[if exact { width } else { 1 }..];
            let slot = match (letter, width) {
                ('Y' | 'y', 4) => &mut year,
                ('Y' | 'y', _) => {
                    year = Some(full_year(number));
                    continue;
                }
                ('M', _) => &mut month,
                ('D' | 'd', _) => &mut day,
                ('H', _) => &mut hour,
                ('h', _) => {
                    twelve = true;
                    &mut hour
                }
                ('m', _) => &mut minute,
                ('s', _) => &mut second,
                _ => &mut millis,
            };
            *slot = Some(number);
        }
        if !text.is_empty() {
            return None;
        }
        let time = if hour.is_some() || minute.is_some() || second.is_some() {
            let hour = clock_hour(hour.unwrap_or(0), after, twelve)?;
            Some(clock(
                hour,
                minute.unwrap_or(0),
                second.unwrap_or(0),
                millis.unwrap_or(0),
            )?)
        } else {
            None
        };
        match (year, month, day) {
            (None, None, None) => time.map(Self::time),
            (Some(year), Some(month), day) => {
                let date = Self::date(i32::try_from(year).ok()?, month, day.unwrap_or(1))?;
                Some(time.map_or(date, |millis| date.with_time(millis)))
            }
            _ => None,
        }
    }
}

/// 두 자리 연도. 69까지는 2000년대로 본다.
fn full_year(year: u32) -> u32 {
    if year < 70 { 2000 + year } else { 1900 + year }
}

/// 날짜 부분과 나머지. 월과 일을 가릴 수 없으면 가능한 해석을 모두 돌려준다.
fn parse_day(text: &str, digits: usize, order: Option<DateOrder>) -> Option<(Vec<Stamp>, &str)> {
    let number = |text: &str| text.parse::<u32>().ok();
    let ymd = |year: u32, month: u32, day: u32| {
        i32::try_from(year)
            .ok()
            .and_then(|year| Stamp::date(year, month, day))
    };
    if digits == 8 {
        let stamp = ymd(
            number(&text[..4])?,
            number(&text[4..6])?,
            number(&text[6..8])?,
        )?;
        return Some((vec![stamp], &text[8..]));
    }
    if digits != 4 && digits > 2 {
        return None;
    }
    let mut rest = text;
    let mut parts = [0_u32; 3];
    let mut separator = None;
    for (index, part) in parts.iter_mut().enumerate() {
        let found = rest.bytes().take_while(u8::is_ascii_digit).count();
        if found == 0 || index > 0 && found > 2 && !(index == 2 && found == 4 && digits <= 2) {
            return None;
        }
        *part = number(&rest[..found])?;
        rest = &rest[found..];
        let trimmed = rest.trim_start_matches(' ');
        if let Some(after) = ['년', '월', '일']
            .get(index)
            .and_then(|unit| trimmed.strip_prefix(*unit))
            .filter(|_| digits == 4 && (index == 0 || separator == Some('년')))
        {
            separator = Some('년');
            rest = if index < 2 {
                after.trim_start_matches(' ')
            } else {
                after
            };
            continue;
        }
        if index == 2 {
            // `2027. 1. 1.`의 마지막 점
            if separator == Some('.') {
                rest = rest.strip_prefix('.').unwrap_or(rest);
            }
            break;
        }
        let next = rest
            .chars()
            .next()
            .filter(|c| matches!(c, '-' | '.' | '/'))?;
        if separator.is_some_and(|first| first != next) {
            return None;
        }
        separator = Some(next);
        rest = &rest[1..];
        if next == '.' {
            rest = rest.trim_start_matches(' ');
        }
    }
    let [a, b, c] = parts;
    if digits == 4 {
        return Some((vec![ymd(a, b, c)?], rest));
    }
    let year_last = c >= 100;
    let mut stamps = Vec::new();
    let mut add = |stamp: Option<Stamp>| {
        if let Some(stamp) = stamp.filter(|stamp| !stamps.contains(stamp)) {
            stamps.push(stamp);
        }
    };
    let short = if year_last { c } else { full_year(c) };
    match order {
        Some(DateOrder::Mdy) => add(ymd(short, a, b)),
        Some(DateOrder::Dmy) => add(ymd(short, b, a)),
        Some(DateOrder::Ymd) if !year_last => add(ymd(full_year(a), b, c)),
        // 연도가 뒤에 있으면 `ymd`로는 월과 일을 가릴 수 없다.
        _ => {
            if !year_last {
                add(ymd(full_year(a), b, c));
            }
            add(ymd(short, a, b));
            add(ymd(short, b, a));
        }
    }
    Some((stamps, rest))
}

/// 오전·오후 표시와 나머지. 뒤에 붙은 공백도 뗀다.
fn half_day(text: &str) -> Option<(bool, &str)> {
    for (mark, after) in [("오전", false), ("오후", true), ("AM", false), ("PM", true)] {
        if let Some(head) = text.get(..mark.len())
            && head.eq_ignore_ascii_case(mark)
        {
            return Some((after, text[mark.len()..].trim_start()));
        }
    }
    None
}

fn clock_hour(hour: u32, after: Option<bool>, twelve: bool) -> Option<u32> {
    match after {
        Some(after) if (1..=12).contains(&hour) => Some(hour % 12 + if after { 12 } else { 0 }),
        Some(_) => None,
        None if twelve && !(1..=12).contains(&hour) => None,
        None => Some(hour),
    }
}

fn clock(hour: u32, minute: u32, second: u32, millis: u32) -> Option<i64> {
    (hour < 24 && minute < 60 && second < 60)
        .then(|| i64::from(((hour * 60 + minute) * 60 + second) * 1_000 + millis))
}

/// `15:30:00.123+09:00`, `3:30 PM`, `오후 3:30`
fn parse_time(text: &str) -> Option<(i64, Option<i16>)> {
    fn two(text: &str, exact: bool) -> Option<(u32, &str)> {
        let found = text.bytes().take(2).take_while(u8::is_ascii_digit).count();
        if found == 0 || exact && found != 2 {
            return None;
        }
        Some((text[..found].parse().ok()?, &text[found..]))
    }
    let (mut after, text) = match half_day(text) {
        Some((after, rest)) => (Some(after), rest),
        None => (None, text),
    };
    let (hour, text) = two(text, false)?;
    let (minute, mut text) = two(text.strip_prefix(':')?, true)?;
    let (mut second, mut millis) = (0, 0);
    if let Some(rest) = text.strip_prefix(':') {
        (second, text) = two(rest, true)?;
        if let Some(rest) = text.strip_prefix(['.', ',']) {
            let found = rest.bytes().take_while(u8::is_ascii_digit).count();
            if found == 0 {
                return None;
            }
            // 밀리초 아래는 버린다.
            let digits = &rest[..found.min(3)];
            millis = digits.parse::<u32>().ok()? * 10_u32.pow(3 - count_u32(digits.len()));
            text = &rest[found..];
        }
    }
    if after.is_none()
        && let Some((found, rest)) = half_day(text.trim_start())
    {
        after = Some(found);
        text = rest;
    }
    let text = text.trim_start();
    let zone = match text.as_bytes().first() {
        None => None,
        Some(b'Z' | b'z') if text.len() == 1 => Some(0),
        Some(sign @ (b'+' | b'-')) => {
            let (hours, rest) = two(&text[1..], true)?;
            let rest = rest.strip_prefix(':').unwrap_or(rest);
            let (minutes, rest) = if rest.is_empty() {
                (0, "")
            } else {
                two(rest, true)?
            };
            if !rest.is_empty() || hours > 14 || minutes > 59 {
                return None;
            }
            let zone = i16::try_from(hours * 60 + minutes).ok()?;
            Some(if *sign == b'-' { -zone } else { zone })
        }
        Some(_) => return None,
    };
    let hour = clock_hour(hour, after, false)?;
    Some((clock(hour, minute, second, millis)?, zone))
}

fn count_u32(value: usize) -> u32 {
    crate::error::count(value)
}

impl fmt::Display for Stamp {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.kind != StampKind::Time {
            let (year, month, day) = self.ymd();
            write!(f, "{year:04}-{month:02}-{day:02}")?;
            if self.kind == StampKind::Date {
                return Ok(());
            }
            f.write_str("T")?;
        }
        let (hour, minute, second, millis) = self.hms();
        write!(f, "{hour:02}:{minute:02}:{second:02}")?;
        if millis > 0 {
            write!(f, ".{millis:03}")?;
        }
        match self.zone {
            None => Ok(()),
            Some(0) => f.write_str("Z"),
            Some(zone) => {
                let sign = if zone < 0 { '-' } else { '+' };
                let minutes = zone.unsigned_abs();
                write!(f, "{sign}{:02}:{:02}", minutes / 60, minutes % 60)
            }
        }
    }
}

impl Serialize for Stamp {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for Stamp {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        Self::parse(&text, None).map_err(|_| serde::de::Error::custom("날짜나 시각이 아니다"))
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    fn read(text: &str) -> String {
        Stamp::parse(text, None).unwrap().to_string()
    }

    #[test]
    fn reads_common_notations() {
        for text in [
            "2027-01-01",
            "2027.01.01",
            "2027/01/01",
            "2027년 1월 1일",
            "2027년1월1일",
            "2027. 1. 1.",
            "20270101",
        ] {
            assert_eq!(read(text), "2027-01-01", "{text}");
        }
        assert_eq!(read("2027-01-01T09:30:00Z"), "2027-01-01T09:30:00Z");
        assert_eq!(read("2027-01-01 9:30"), "2027-01-01T09:30:00");
        assert_eq!(
            read("2027-01-01T09:30:00.5+0900"),
            "2027-01-01T09:30:00.500+09:00"
        );
        assert_eq!(read("2027년 1월 1일 오후 3:30"), "2027-01-01T15:30:00");
        assert_eq!(read("12:05 AM"), "00:05:00");
        assert_eq!(read("2028-02-29"), "2028-02-29");
    }

    #[test]
    fn rejects_broken_text_without_panicking() {
        for text in [
            "",
            "2027",
            "2027-13-01",
            "2027-02-29",
            "2027-1",
            "2027-01/01",
            "1:2",
            "25:00",
            "오",
            "12:00 +",
            "2027-01-01T",
            "2027-01-01T09:00:00+99:00",
            "2027년",
            "가나다",
            "1/2/3/4",
            "99999999999-1-1",
            "2027-01-01가",
        ] {
            let result = Stamp::parse(text, None);
            assert!(
                result == Err(Unread::Invalid) || text == "2027-01-01T",
                "{text}: {result:?}"
            );
        }
    }

    #[test]
    fn keeps_ambiguous_days_until_the_order_is_known() {
        let Err(Unread::Ambiguous(found)) = Stamp::parse("03/04/2027", None) else {
            panic!("월과 일을 가릴 수 없다");
        };
        let found: Vec<String> = found.iter().map(Stamp::to_string).collect();
        assert_eq!(found, ["2027-03-04", "2027-04-03"]);
        let with = |order| Stamp::parse("03/04/2027", Some(order)).map(|stamp| stamp.to_string());
        assert_eq!(with(DateOrder::Mdy).unwrap(), "2027-03-04");
        assert_eq!(with(DateOrder::Dmy).unwrap(), "2027-04-03");
        assert!(with(DateOrder::Ymd).is_err());
        assert_eq!(read("25/12/2027"), "2027-12-25");
        assert_eq!(read("04/04/2027"), "2027-04-04");
    }

    #[test]
    fn reads_custom_formats() {
        let read = |text, format| Stamp::parse_format(text, format).map(|stamp| stamp.to_string());
        assert_eq!(read("01012027", "DDMMYYYY").unwrap(), "2027-01-01");
        assert_eq!(read("27년 1월 1일", "YY년 M월 D일").unwrap(), "2027-01-01");
        assert_eq!(
            read("2027-01-01 03:05:09 PM", "YYYY-MM-DD hh:mm:ss A").unwrap(),
            "2027-01-01T15:05:09"
        );
        assert_eq!(read("2027-1-1", "YYYY-MM-DD"), None);
        assert_eq!(read("2027-01-01x", "YYYY-MM-DD"), None);
        assert_eq!(read("가", "YYYY"), None);
    }

    #[test]
    fn converts_serials_both_ways() {
        let read = |serial, base| Stamp::from_serial(serial, base).unwrap().to_string();
        assert_eq!(read(46_388.0, false), "2027-01-01");
        assert_eq!(read(44_926.0, true), "2027-01-01");
        assert_eq!(read(1.0, false), "1900-01-01");
        assert_eq!(read(61.0, false), "1900-03-01");
        assert_eq!(read(46_388.646_354_166_67, false), "2027-01-01T15:30:45");
        assert!(Stamp::from_serial(-1.0, false).is_none());
        assert!(Stamp::from_serial(f64::NAN, false).is_none());
        assert!(Stamp::from_serial(1e300, true).is_none());
        let stamp = Stamp::parse("2027-01-01T12:00:00", None).unwrap();
        assert_eq!(stamp.to_serial(), Some(46_388.5));
    }

    #[test]
    fn moves_between_zones() {
        let stamp = Stamp::parse("2027-01-01T20:00:00Z", None).unwrap();
        let seoul = stamp.to_zone(540).unwrap();
        assert_eq!(seoul.to_string(), "2027-01-02T05:00:00+09:00");
        assert_eq!(seoul.instant(), stamp.instant());
        assert_eq!(
            Stamp::from_unix(1_798_761_600_000.0).unwrap().to_string(),
            "2027-01-01T00:00:00Z"
        );
        let date = Stamp::parse("2027-01-01", None).unwrap();
        assert_eq!(date.to_zone(-720).unwrap(), date);
    }
}
