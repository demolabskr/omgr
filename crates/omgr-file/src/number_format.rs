//! 엑셀 표시 형식으로 숫자와 날짜를 글자로 만든다.
//!
//! 표시값 읽기(`xlsx.values: "display"`)에만 쓴다. 자릿수, 천 단위, 백분율, 통화, 지수와 날짜를 다루고,
//! 분수나 조건처럼 다루지 않는 형식은 `None`이다. 그때는 원본 값을 쓴다.

use crate::decimal::{Decimal, Round, number_text};
use crate::stamp::{Stamp, StampKind};

/// 셀 서식의 표시 형식.
#[derive(Default)]
pub(crate) struct Look {
    pub(crate) code: String,
    pub(crate) date: bool,
    pub(crate) time: bool,
}

impl Look {
    /// `id`가 14~22인 형식은 엑셀이 지역 설정에 맞춰 보인다. 어느 지역에서나 뜻이 같은 표기를 쓴다.
    pub(crate) fn new(code: &str, id: Option<u32>) -> Self {
        let code = match id {
            Some(14) => "yyyy-mm-dd",
            Some(22) => "yyyy-mm-dd h:mm",
            _ => code,
        };
        let (mut date, mut time) = (false, false);
        for token in tokens(section(code, 1.0).map_or(code, |(code, _)| code)).unwrap_or_default() {
            match token {
                Token::Date('y' | 'd', _) => date = true,
                Token::Date('h' | 's', _) | Token::Elapsed(..) | Token::Half => time = true,
                _ => {}
            }
        }
        Self {
            code: code.to_owned(),
            date,
            time,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
enum Token {
    Literal(String),
    /// `0`, `#`, `?`
    Digit(char),
    Point,
    Comma,
    Percent,
    /// `E+00`. 더하기 표시를 쓰는지와 지수의 자릿수.
    Exponent(bool, usize),
    /// `y`, `m`, `d`, `h`, `s`와 이어진 수.
    Date(char, usize),
    /// `[h]`, `[mm]`
    Elapsed(char, usize),
    /// `.000`의 자릿수.
    Fraction(usize),
    /// `AM/PM`
    Half,
}

/// 값의 부호에 맞는 구역과 부호를 직접 붙여야 하는지.
fn section(code: &str, value: f64) -> Option<(&str, bool)> {
    let mut parts = Vec::new();
    let (mut start, mut quoted, mut escaped) = (0, false, false);
    for (at, letter) in code.char_indices() {
        if escaped {
            escaped = false;
        } else if letter == '"' {
            quoted = !quoted;
        } else if !quoted && matches!(letter, '\\' | '_' | '*') {
            escaped = true;
        } else if !quoted && letter == ';' {
            parts.push(&code[start..at]);
            start = at + 1;
        }
    }
    parts.push(&code[start..]);
    if value < 0.0 && parts.len() > 1 {
        Some((parts[1], false))
    } else if value == 0.0 && parts.len() > 2 {
        Some((parts[2], false))
    } else {
        parts.first().map(|part| (*part, value < 0.0))
    }
}

fn tokens(code: &str) -> Option<Vec<Token>> {
    let mut found: Vec<Token> = Vec::new();
    let literal = |found: &mut Vec<Token>, text: &str| match found.last_mut() {
        Some(Token::Literal(last)) => last.push_str(text),
        _ => found.push(Token::Literal(text.to_owned())),
    };
    let mut rest = code;
    while let Some(letter) = rest.chars().next() {
        let next = &rest[letter.len_utf8()..];
        let run = rest
            .chars()
            .take_while(|c| c.eq_ignore_ascii_case(&letter))
            .count();
        match letter {
            '"' => {
                let end = next.find('"')?;
                literal(&mut found, &next[..end]);
                rest = &next[end + 1..];
            }
            '\\' => {
                let kept = next.chars().next()?;
                literal(&mut found, kept.encode_utf8(&mut [0; 4]));
                rest = &next[kept.len_utf8()..];
            }
            // `_x`는 글자 너비의 공백, `*x`는 칸을 채우는 글자다. 글자로 옮길 때는 공백 하나와 빈 글자로 둔다.
            '_' | '*' => {
                let skipped = next.chars().next()?;
                if letter == '_' {
                    literal(&mut found, " ");
                }
                rest = &next[skipped.len_utf8()..];
            }
            '[' => {
                let end = next.find(']')?;
                let inner = &next[..end];
                rest = &next[end + 1..];
                let first = inner.chars().next()?.to_ascii_lowercase();
                if matches!(first, 'h' | 'm' | 's')
                    && inner.chars().all(|c| c.to_ascii_lowercase() == first)
                {
                    found.push(Token::Elapsed(first, inner.len()));
                } else if let Some(currency) = inner.strip_prefix('$') {
                    literal(&mut found, currency.split('-').next().unwrap_or(""));
                } else if matches!(first, '<' | '>' | '=') {
                    return None;
                }
                // 색과 지역 표시는 글자에 영향이 없다.
            }
            '0' | '#' | '?' => {
                found.push(Token::Digit(letter));
                rest = next;
            }
            '.' => {
                let zeros = next.bytes().take_while(|b| *b == b'0').count();
                if zeros > 0
                    && matches!(
                        found.last(),
                        Some(Token::Date('s', _) | Token::Elapsed('s', _))
                    )
                {
                    found.push(Token::Fraction(zeros));
                    rest = &next[zeros..];
                } else {
                    found.push(Token::Point);
                    rest = next;
                }
            }
            ',' => {
                found.push(Token::Comma);
                rest = next;
            }
            '%' => {
                found.push(Token::Percent);
                rest = next;
            }
            'E' | 'e' if next.starts_with(['+', '-']) => {
                let zeros = next[1..].bytes().take_while(|b| *b == b'0').count();
                found.push(Token::Exponent(next.starts_with('+'), zeros));
                rest = &next[1 + zeros..];
            }
            'y' | 'Y' | 'm' | 'M' | 'd' | 'D' | 'h' | 'H' | 's' | 'S' => {
                found.push(Token::Date(letter.to_ascii_lowercase(), run));
                rest = &rest[run..];
            }
            'A' | 'a' => {
                if let Some(mark) = ["AM/PM", "A/P"].into_iter().find(|mark| {
                    rest.get(..mark.len())
                        .is_some_and(|head| head.eq_ignore_ascii_case(mark))
                }) {
                    found.push(Token::Half);
                    rest = &rest[mark.len()..];
                } else if run >= 3 {
                    // `aaa`와 `aaaa`는 한국어 요일이다.
                    found.push(Token::Date('a', run));
                    rest = &rest[run..];
                } else {
                    return None;
                }
            }
            '/' if found.iter().any(|token| matches!(token, Token::Digit(_))) => return None,
            'G' | 'g' | 'b' | 'B' | 'e' | 'E' | 'n' | 'N' => return None,
            _ => {
                literal(&mut found, letter.encode_utf8(&mut [0; 4]));
                rest = next;
            }
        }
    }
    // `h` 뒤나 `s` 앞의 `m`은 분이다.
    let times: Vec<(usize, char)> = found
        .iter()
        .enumerate()
        .filter_map(|(at, token)| match token {
            Token::Date(letter, _) | Token::Elapsed(letter, _) => Some((at, *letter)),
            _ => None,
        })
        .collect();
    for (order, (at, letter)) in times.iter().enumerate() {
        let before = order.checked_sub(1).and_then(|order| times.get(order));
        let minute = before.is_some_and(|(_, letter)| *letter == 'h')
            || times
                .get(order + 1)
                .is_some_and(|(_, letter)| *letter == 's');
        if *letter == 'm'
            && minute
            && let Token::Date(kept, _) = &mut found[*at]
        {
            *kept = 'n';
        }
    }
    Some(found)
}

/// 표시 형식을 적용한다.
pub(crate) fn apply(code: &str, value: f64, date1904: bool) -> Option<String> {
    let general = code.is_empty() || code.eq_ignore_ascii_case("general") || code == "@";
    if general {
        return Some(number_text(value));
    }
    let (code, minus) = section(code, value)?;
    if code.eq_ignore_ascii_case("general") {
        return Some(number_text(if minus { value } else { value.abs() }));
    }
    let tokens = tokens(code)?;
    if tokens
        .iter()
        .any(|token| matches!(token, Token::Date(..) | Token::Elapsed(..)))
    {
        return date(&tokens, value, date1904);
    }
    let text = number(&tokens, value.abs())?;
    // 반올림해 0이 된 음수에는 부호를 붙이지 않는다.
    let zero = !text.bytes().any(|b| matches!(b, b'1'..=b'9'));
    Some(if minus && !zero {
        format!("-{text}")
    } else {
        text
    })
}

fn number(tokens: &[Token], value: f64) -> Option<String> {
    let mut decimal = Decimal::from_f64(value)?;
    let digits = |tokens: &[Token]| {
        tokens
            .iter()
            .filter(|token| matches!(token, Token::Digit(_)))
            .count()
    };
    let end = tokens
        .iter()
        .position(|token| matches!(token, Token::Exponent(..)))
        .unwrap_or(tokens.len());
    let point = tokens[..end]
        .iter()
        .position(|token| *token == Token::Point)
        .unwrap_or(end);
    let places = digits(&tokens[point..end]);
    let mut exponent = 0;
    if end < tokens.len() {
        // `##0.0E+0`처럼 지수를 묶는 형식은 다루지 않는다.
        if digits(&tokens[..point]) != 1 {
            return None;
        }
        let text = format!("{value:.places$e}");
        let (mantissa, power) = text.split_once('e')?;
        decimal = Decimal::parse(mantissa)?;
        exponent = power.parse::<i32>().ok()?;
    }
    let percents = tokens
        .iter()
        .filter(|token| **token == Token::Percent)
        .count();
    decimal.shift_left(percents.min(8) * 2);
    // 마지막 자리 뒤의 쉼표는 천으로 나누고 자리 사이의 쉼표는 천 단위로 끊는다.
    let last = tokens[..point]
        .iter()
        .rposition(|token| matches!(token, Token::Digit(_)));
    let (mut thousands, mut scale) = (false, 0);
    for (at, token) in tokens[..end].iter().enumerate() {
        if *token == Token::Comma {
            if last.is_some_and(|last| at < last) {
                thousands = true;
            } else {
                scale += 1;
            }
        }
    }
    decimal.shift_right(scale * 3);
    decimal.round(places, Round::Half);

    let whole: Vec<u8> = decimal
        .whole()
        .iter()
        .copied()
        .skip_while(|digit| *digit == b'0')
        .collect();
    let mut left = String::new();
    let mut remaining = whole.iter().rev();
    let mut written = 0;
    let push = |left: &mut String, digit: char, written: &mut usize| {
        if thousands && *written > 0 && written.is_multiple_of(3) {
            left.push(',');
        }
        left.push(digit);
        *written += 1;
    };
    let first = tokens[..point]
        .iter()
        .position(|token| matches!(token, Token::Digit(_)));
    // 오른쪽에서부터 채운다. 남은 자리는 맨 왼쪽 자리에 모두 쓴다.
    for (at, token) in tokens[..point].iter().enumerate().rev() {
        match token {
            Token::Digit(kind) => {
                match remaining.next() {
                    Some(digit) => push(&mut left, char::from(*digit), &mut written),
                    None if *kind == '0' => push(&mut left, '0', &mut written),
                    None if *kind == '?' => left.push(' '),
                    None => {}
                }
                if Some(at) == first {
                    for digit in remaining.by_ref() {
                        push(&mut left, char::from(*digit), &mut written);
                    }
                }
            }
            Token::Literal(text) => left.extend(text.chars().rev()),
            Token::Percent => left.push('%'),
            Token::Comma => {}
            _ => return None,
        }
    }
    let mut text: String = left.chars().rev().collect();
    if first.is_none() && point < end {
        text.extend(whole.iter().map(|digit| char::from(*digit)));
    }
    let fraction = decimal.fraction();
    let kept = fraction
        .iter()
        .rposition(|digit| *digit != b'0')
        .map_or(0, |at| at + 1);
    let mut index = 0;
    let mut tail = String::new();
    for token in &tokens[point..] {
        match token {
            Token::Point => tail.push('.'),
            Token::Digit(kind) => {
                let digit = fraction.get(index).copied().unwrap_or(b'0');
                if index < kept || *kind == '0' {
                    tail.push(char::from(digit));
                } else if *kind == '?' {
                    tail.push(' ');
                }
                index += 1;
            }
            Token::Literal(literal) => tail.push_str(literal),
            Token::Percent => tail.push('%'),
            Token::Comma => {}
            Token::Exponent(plus, zeros) => {
                tail.push('E');
                if exponent < 0 {
                    tail.push('-');
                } else if *plus {
                    tail.push('+');
                }
                tail.push_str(&format!("{:0zeros$}", exponent.unsigned_abs()));
            }
            _ => return None,
        }
    }
    Some(text + &tail)
}

fn date(tokens: &[Token], serial: f64, date1904: bool) -> Option<String> {
    // 소수 초를 보이지 않으면 엑셀과 같이 가까운 초로 맞춘다.
    let precise = tokens
        .iter()
        .any(|token| matches!(token, Token::Fraction(_)));
    let serial = if precise {
        serial
    } else {
        (serial * 86_400.0).round() / 86_400.0
    };
    let stamp = Stamp::from_serial(serial, date1904)?;
    let (year, month, day) = stamp.ymd();
    let (hour, minute, second, millis) = match stamp.kind() {
        StampKind::Date => (0, 0, 0, 0),
        _ => stamp.hms(),
    };
    let half = tokens.contains(&Token::Half);
    let seconds = (serial * 86_400.0 + 1e-6).floor() as u64;
    let mut text = String::new();
    for token in tokens {
        let (number, width) = match token {
            Token::Literal(literal) => {
                text.push_str(literal);
                continue;
            }
            Token::Point => {
                text.push('.');
                continue;
            }
            Token::Comma => {
                text.push(',');
                continue;
            }
            Token::Half => {
                text.push_str(if hour < 12 { "AM" } else { "PM" });
                continue;
            }
            Token::Fraction(places) => {
                let digits = format!("{millis:03}");
                text.push('.');
                text.push_str(digits.get(..(*places).min(3))?);
                continue;
            }
            Token::Elapsed(letter, width) => {
                let unit = match letter {
                    'h' => 3_600,
                    'm' => 60,
                    _ => 1,
                };
                (seconds / unit, *width)
            }
            Token::Date('y', 1..=2) => (u64::from(year.unsigned_abs() % 100), 2),
            Token::Date('y', _) => (u64::from(year.unsigned_abs()), 4),
            Token::Date('m', width @ 3..) => {
                const MONTHS: [&str; 12] = [
                    "January",
                    "February",
                    "March",
                    "April",
                    "May",
                    "June",
                    "July",
                    "August",
                    "September",
                    "October",
                    "November",
                    "December",
                ];
                let name = MONTHS.get(month as usize - 1)?;
                text.push_str(match width {
                    3 => &name[..3],
                    5 => &name[..1],
                    _ => name,
                });
                continue;
            }
            Token::Date('d', width @ 3..) => {
                const DAYS: [&str; 7] = [
                    "Sunday",
                    "Monday",
                    "Tuesday",
                    "Wednesday",
                    "Thursday",
                    "Friday",
                    "Saturday",
                ];
                let name = DAYS.get(stamp.weekday())?;
                text.push_str(if *width == 3 { &name[..3] } else { name });
                continue;
            }
            Token::Date('a', width) => {
                text.push(['일', '월', '화', '수', '목', '금', '토'][stamp.weekday() % 7]);
                if *width > 3 {
                    text.push_str("요일");
                }
                continue;
            }
            Token::Date('m', width) => (u64::from(month), *width),
            Token::Date('d', width) => (u64::from(day), *width),
            Token::Date('h', width) => {
                let hour = if half { (hour + 11) % 12 + 1 } else { hour };
                (u64::from(hour), *width)
            }
            Token::Date('n', width) => (u64::from(minute), *width),
            Token::Date('s', width) => (u64::from(second), *width),
            _ => return None,
        };
        let width = width.min(4);
        text.push_str(&format!("{number:0width$}"));
    }
    Some(text)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    fn show(code: &str, value: f64) -> String {
        apply(code, value, false).unwrap()
    }

    #[test]
    fn formats_numbers() {
        assert_eq!(show("General", 1200.5), "1200.5");
        assert_eq!(show("#,##0", 1_234_567.0), "1,234,567");
        assert_eq!(show("#,##0.00", 1234.5), "1,234.50");
        assert_eq!(show("0.0%", 0.125), "12.5%");
        assert_eq!(show("[$₩-412]#,##0", -1200.0), "-₩1,200");
        assert_eq!(show("#,##0;(#,##0)", -300.0), "(300)");
        assert_eq!(show("0.00;-0.00;\"없음\"", 0.0), "없음");
        assert_eq!(show("0.00E+00", 1234.0), "1.23E+03");
        assert_eq!(show("000-0000-0000", 1_000_000_001.0), "010-0000-0001");
        assert_eq!(show("0.##", 1.5), "1.5");
        assert_eq!(show("#,##0,", 1_234_567.0), "1,235");
        assert_eq!(show("0\"개\"", 3.0), "3개");
        assert_eq!(show("00000", 123.0), "00123");
        assert_eq!(show("0.00", -0.001), "0.00");
        assert_eq!(apply("# ?/?", 0.5, false), None);
        assert_eq!(apply("[>100]0;0.0", 5.0, false), None);
        assert_eq!(apply("\"", 5.0, false), None);
    }

    #[test]
    fn formats_dates() {
        let value = 46_388.646_354_166_67;
        assert_eq!(show("yyyy-mm-dd hh:mm:ss", value), "2027-01-01 15:30:45");
        assert_eq!(show("yyyy\"년\" m\"월\" d\"일\"", value), "2027년 1월 1일");
        assert_eq!(show("h:mm AM/PM", value), "3:30 PM");
        assert_eq!(show("d-mmm-yy", value), "1-Jan-27");
        assert_eq!(show("aaaa", value), "금요일");
        assert_eq!(show("[h]:mm", 1.5), "36:00");
        let look = Look::new("yyyy-mm-dd", None);
        assert!(look.date && !look.time);
        let look = Look::new("h:mm:ss", None);
        assert!(!look.date && look.time);
    }
}
