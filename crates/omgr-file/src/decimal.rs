//! 십진수 글자의 계산. 이진 실수를 거치지 않아 표시한 자릿수 그대로 반올림한다.

use serde::{Deserialize, Serialize};

/// 지수를 풀어 쓴 십진수의 최대 자릿수. `1e999999999` 같은 짧은 글자가 큰 메모리를 쓰지 못하게 한다.
const MAX_DIGITS: i64 = 400;

/// 자릿수를 줄이는 방법.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Round {
    /// 반올림. 절반은 0에서 먼 쪽으로 간다.
    #[default]
    Half,
    /// 올림. 0에서 먼 쪽으로 간다.
    Up,
    /// 내림. 0에 가까운 쪽으로 간다.
    Down,
}

/// `digits × 10^-scale`. `scale`은 0 이상이고 `digits`는 `scale`보다 길다.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Decimal {
    negative: bool,
    digits: Vec<u8>,
    scale: usize,
}

impl Decimal {
    /// `-12.50e3` 모양의 글자. 부호, 숫자, 소수점과 지수만 받는다.
    pub(crate) fn parse(text: &str) -> Option<Self> {
        let (negative, text) = match text.as_bytes().first()? {
            b'-' => (true, &text[1..]),
            b'+' => (false, &text[1..]),
            _ => (false, text),
        };
        let (mantissa, exponent) = match text.find(['e', 'E']) {
            Some(at) => (&text[..at], text[at + 1..].parse::<i64>().ok()?),
            None => (text, 0),
        };
        let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
        if whole.is_empty() && fraction.is_empty()
            || !whole
                .bytes()
                .chain(fraction.bytes())
                .all(|b| b.is_ascii_digit())
        {
            return None;
        }
        let mut digits: Vec<u8> = whole.bytes().chain(fraction.bytes()).collect();
        let zero = digits.iter().all(|digit| *digit == b'0');
        let mut scale = i64::try_from(fraction.len()).ok()?;
        if !zero {
            scale = scale.checked_sub(exponent)?;
            if exponent != 0 && scale.unsigned_abs() > MAX_DIGITS.unsigned_abs() {
                return None;
            }
        }
        if scale < 0 {
            digits.resize(digits.len() + usize::try_from(-scale).ok()?, b'0');
            scale = 0;
        }
        let mut decimal = Self {
            negative: negative && !zero,
            digits,
            scale: usize::try_from(scale).ok()?,
        };
        decimal.normalize();
        Some(decimal)
    }

    pub(crate) fn from_f64(value: f64) -> Option<Self> {
        value
            .is_finite()
            .then(|| Self::parse(&format!("{value:e}")))
            .flatten()
    }

    /// 정수부의 앞자리 0을 한 자리만 남긴다.
    fn normalize(&mut self) {
        let whole = self.scale + 1;
        if self.digits.len() < whole {
            let missing = whole - self.digits.len();
            self.digits.splice(0..0, std::iter::repeat_n(b'0', missing));
        }
        let extra = self.digits.len() - whole;
        let zeros = self.digits[..extra]
            .iter()
            .take_while(|digit| **digit == b'0')
            .count();
        self.digits.drain(..zeros);
    }

    pub(crate) fn is_zero(&self) -> bool {
        self.digits.iter().all(|digit| *digit == b'0')
    }

    /// 백분율처럼 소수점을 왼쪽으로 옮긴다.
    pub(crate) fn shift_right(&mut self, places: usize) {
        self.scale += places;
        self.normalize();
    }

    /// 소수점을 오른쪽으로 옮긴다.
    pub(crate) fn shift_left(&mut self, places: usize) {
        if places > self.scale {
            let zeros = places - self.scale;
            self.digits.resize(self.digits.len() + zeros, b'0');
        }
        self.scale = self.scale.saturating_sub(places);
        self.normalize();
    }

    /// 소수 자릿수를 줄인다. 값이 달라지면 `true`.
    pub(crate) fn round(&mut self, places: usize, mode: Round) -> bool {
        if self.scale <= places {
            return false;
        }
        let keep = self.digits.len() - (self.scale - places);
        let rest = self.digits.split_off(keep);
        self.scale = places;
        if rest.iter().all(|digit| *digit == b'0') {
            return false;
        }
        let up = match mode {
            Round::Half => rest[0] >= b'5',
            Round::Up => true,
            Round::Down => false,
        };
        if up {
            let mut at = self.digits.len();
            loop {
                if at == 0 {
                    self.digits.insert(0, b'1');
                    break;
                }
                at -= 1;
                if self.digits[at] == b'9' {
                    self.digits[at] = b'0';
                } else {
                    self.digits[at] += 1;
                    break;
                }
            }
        }
        self.negative &= !self.is_zero();
        true
    }

    pub(crate) fn whole(&self) -> &[u8] {
        &self.digits[..self.digits.len() - self.scale]
    }

    pub(crate) fn fraction(&self) -> &[u8] {
        &self.digits[self.digits.len() - self.scale..]
    }

    pub(crate) fn to_f64(&self) -> Option<f64> {
        self.to_string()
            .parse::<f64>()
            .ok()
            .filter(|value| value.is_finite())
    }

    /// 뒤에 붙은 소수부의 0을 빼고 견준다.
    pub(crate) fn same(&self, other: &Self) -> bool {
        fn trimmed(fraction: &[u8]) -> &[u8] {
            let zeros = fraction
                .iter()
                .rev()
                .take_while(|digit| **digit == b'0')
                .count();
            &fraction[..fraction.len() - zeros]
        }
        self.negative == other.negative
            && self.whole() == other.whole()
            && trimmed(self.fraction()) == trimmed(other.fraction())
    }
}

impl std::fmt::Display for Decimal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        use std::fmt::Write;
        if self.negative {
            f.write_char('-')?;
        }
        for digit in self.whole() {
            f.write_char(char::from(*digit))?;
        }
        if self.scale > 0 {
            f.write_char('.')?;
            for digit in self.fraction() {
                f.write_char(char::from(*digit))?;
            }
        }
        Ok(())
    }
}

/// 숫자를 글자로. 되읽으면 같은 값이 되는 가장 짧은 십진수이며 아주 크거나 작으면 지수로 쓴다.
pub(crate) fn number_text(value: f64) -> String {
    if value == 0.0 {
        return "0".to_owned();
    }
    if (1e-7..1e21).contains(&value.abs()) {
        value.to_string()
    } else {
        format!("{value:e}")
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    fn rounded(text: &str, places: usize, mode: Round) -> String {
        let mut decimal = Decimal::parse(text).unwrap();
        decimal.round(places, mode);
        decimal.to_string()
    }

    #[test]
    fn rounds_in_decimal() {
        // 배정밀도로 계산하면 1.00이 된다.
        assert_eq!(rounded("1.005", 2, Round::Half), "1.01");
        assert_eq!(rounded("-1.005", 2, Round::Half), "-1.01");
        assert_eq!(rounded("9.999", 2, Round::Half), "10.00");
        assert_eq!(rounded("1.001", 2, Round::Up), "1.01");
        assert_eq!(rounded("-1.009", 2, Round::Down), "-1.00");
        assert_eq!(rounded("-0.001", 2, Round::Down), "0.00");
        assert_eq!(rounded("0.5", 0, Round::Half), "1");
        assert_eq!(rounded("1.10", 1, Round::Up), "1.1");
    }

    #[test]
    fn parses_exponents_without_growing() {
        assert_eq!(Decimal::parse("1.2e3").unwrap().to_string(), "1200");
        assert_eq!(Decimal::parse("12e-3").unwrap().to_string(), "0.012");
        assert_eq!(Decimal::parse("000.50").unwrap().to_string(), "0.50");
        assert_eq!(Decimal::parse("-0").unwrap().to_string(), "0");
        assert_eq!(Decimal::parse(".5").unwrap().to_string(), "0.5");
        assert!(Decimal::parse("1e999999999").is_none());
        assert!(Decimal::parse("1e99999999999999999999").is_none());
        assert!(Decimal::parse("").is_none());
        assert!(Decimal::parse(".").is_none());
        assert!(Decimal::parse("1-2").is_none());
    }

    #[test]
    fn shifts_and_compares() {
        let mut percent = Decimal::parse("12.5").unwrap();
        percent.shift_right(2);
        assert_eq!(percent.to_string(), "0.125");
        percent.shift_left(4);
        assert_eq!(percent.to_string(), "1250");
        let left = Decimal::parse("1.20").unwrap();
        assert!(left.same(&Decimal::parse("1.2").unwrap()));
        assert!(!left.same(&Decimal::parse("-1.2").unwrap()));
    }

    #[test]
    fn writes_the_shortest_text() {
        assert_eq!(number_text(3.0), "3");
        assert_eq!(number_text(0.1), "0.1");
        assert_eq!(number_text(-0.0), "0");
        assert_eq!(number_text(1e300), "1e300");
        assert_eq!(number_text(123_456_789_012.5), "123456789012.5");
    }
}
