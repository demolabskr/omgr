//! 십진수. 이진 실수를 거치지 않으므로 0.1과 0.2를 더하면 0.3이다.

use std::cmp::Ordering;
use std::fmt;

/// 반올림 방식.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Rounding {
    /// 가장 가까운 값. 정확히 중간이면 0에서 먼 쪽이다.
    #[default]
    HalfUp,
    /// 가장 가까운 값. 정확히 중간이면 짝수 쪽이다.
    HalfEven,
    /// 0에서 멀어지는 올림.
    Up,
    /// 0에 가까워지는 내림.
    Down,
    /// 양의 무한대 방향.
    Ceiling,
    /// 음의 무한대 방향.
    Floor,
}

/// 소수점 아래 자릿수의 끝.
pub const MAX_SCALE: u32 = 28;
/// 나누어떨어지지 않을 때 남기는 유효 숫자.
const DIVISION_DIGITS: u32 = 28;

/// `units / 10^scale`. 소수점 아래의 끝 0은 없앤다.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Decimal {
    units: i128,
    scale: u32,
}

fn power(places: u32) -> Option<i128> {
    10_i128.checked_pow(places)
}

/// `value / divisor`를 정수로 맞춘다. `divisor`는 양수다.
fn divide(value: i128, divisor: i128, rounding: Rounding) -> Option<i128> {
    let whole = value / divisor;
    let rest = value % divisor;
    if rest == 0 {
        return Some(whole);
    }
    let away = if value < 0 { -1 } else { 1 };
    // `rest * 2`는 넘칠 수 있어 나머지와 견준다.
    let half = rest
        .unsigned_abs()
        .cmp(&(divisor.unsigned_abs() - rest.unsigned_abs()));
    let grows = match rounding {
        Rounding::HalfUp => half != Ordering::Less,
        Rounding::HalfEven => {
            half == Ordering::Greater || (half == Ordering::Equal && whole % 2 != 0)
        }
        Rounding::Up => true,
        Rounding::Down => false,
        Rounding::Ceiling => value > 0,
        Rounding::Floor => value < 0,
    };
    if grows {
        whole.checked_add(away)
    } else {
        Some(whole)
    }
}

/// `rest * 10`이 넘칠 때의 몫과 나머지. 열 번 더하면서 나눈다. 두 값은 `2^127`을 넘지 않는다.
fn ten_times(rest: u128, divisor: u128) -> (u128, u128) {
    let (mut digit, mut left) = (0, 0);
    for _ in 0..10 {
        left += rest;
        if left >= divisor {
            left -= divisor;
            digit += 1;
        }
    }
    (digit, left)
}

impl Decimal {
    pub const ZERO: Self = Self { units: 0, scale: 0 };

    /// 소수점 아래가 [`MAX_SCALE`]자리를 넘으면 `None`이다.
    #[must_use]
    pub fn new(units: i128, scale: u32) -> Option<Self> {
        let mut made = Self { units, scale };
        while made.scale > 0 && made.units % 10 == 0 {
            made.units /= 10;
            made.scale -= 1;
        }
        (made.scale <= MAX_SCALE).then_some(made)
    }

    /// `-12.50`이나 `1.5e3` 모양의 글자. 담을 수 없으면 `None`이다.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        let (mantissa, exponent) = match text.find(['e', 'E']) {
            Some(at) => (&text[..at], text[at + 1..].parse::<i32>().ok()?),
            None => (text, 0),
        };
        let (negative, digits) = match mantissa.as_bytes().first()? {
            b'-' => (true, &mantissa[1..]),
            b'+' => (false, &mantissa[1..]),
            _ => (false, mantissa),
        };
        let (whole, part) = digits.split_once('.').unwrap_or((digits, ""));
        if whole.is_empty() && part.is_empty() {
            return None;
        }
        let part = part.trim_end_matches('0');
        let mut units = 0_i128;
        for byte in whole.bytes().chain(part.bytes()) {
            if !byte.is_ascii_digit() {
                return None;
            }
            units = units
                .checked_mul(10)?
                .checked_add(i128::from(byte - b'0'))?;
        }
        if negative {
            units = -units;
        }
        if units == 0 {
            return Some(Self::ZERO);
        }
        let scale = i32::try_from(part.len()).ok()?.checked_sub(exponent)?;
        if scale < 0 {
            Self::new(units.checked_mul(power(scale.unsigned_abs())?)?, 0)
        } else {
            Self::new(units, scale.unsigned_abs())
        }
    }

    /// 실수를 가장 짧게 적은 십진수. 너무 크거나 잘아서 담을 수 없으면 `None`이다.
    #[must_use]
    pub fn from_f64(value: f64) -> Option<Self> {
        if !value.is_finite() || (value != 0.0 && !(1e-28..1e38).contains(&value.abs())) {
            return None;
        }
        Self::parse(&value.to_string())
    }

    #[must_use]
    pub fn to_f64(self) -> f64 {
        if self.scale == 0 {
            return self.units as f64;
        }
        // 나눗셈의 오차가 남지 않도록 글자로 만들어 가장 가까운 값을 읽는다.
        format!("{}e-{}", self.units, self.scale)
            .parse()
            .unwrap_or(f64::NAN)
    }

    /// 정수면 그 값이다.
    #[must_use]
    pub fn to_i64(self) -> Option<i64> {
        (self.scale == 0)
            .then(|| i64::try_from(self.units).ok())
            .flatten()
    }

    /// 앞의 0을 뺀 숫자의 수
    #[must_use]
    pub fn digits(self) -> u32 {
        self.units
            .unsigned_abs()
            .checked_ilog10()
            .map_or(0, |digits| digits + 1)
    }

    #[must_use]
    pub fn is_zero(self) -> bool {
        self.units == 0
    }

    #[must_use]
    pub fn scale(self) -> u32 {
        self.scale
    }

    /// 자릿수를 맞춘 두 값.
    fn align(self, other: Self) -> Option<(i128, i128, u32)> {
        let scale = self.scale.max(other.scale);
        let one = self.units.checked_mul(power(scale - self.scale)?)?;
        let two = other.units.checked_mul(power(scale - other.scale)?)?;
        Some((one, two, scale))
    }

    #[must_use]
    pub fn checked_add(self, other: Self) -> Option<Self> {
        let (one, two, scale) = self.align(other)?;
        Self::new(one.checked_add(two)?, scale)
    }

    #[must_use]
    pub fn checked_sub(self, other: Self) -> Option<Self> {
        self.checked_add(other.negated())
    }

    #[must_use]
    pub fn negated(self) -> Self {
        // 만들 때의 한도보다 커질 수 없어 넘치지 않는다. `i128::MIN`만 예외라 그대로 둔다.
        Self {
            units: self.units.checked_neg().unwrap_or(self.units),
            scale: self.scale,
        }
    }

    #[must_use]
    pub fn abs(self) -> Self {
        if self.units < 0 { self.negated() } else { self }
    }

    /// 소수점 아래가 [`MAX_SCALE`]자리를 넘으면 그 자리에서 반올림한다.
    #[must_use]
    pub fn checked_mul(self, other: Self) -> Option<Self> {
        let units = self.units.checked_mul(other.units)?;
        let scale = self.scale + other.scale;
        if scale <= MAX_SCALE {
            return Self::new(units, scale);
        }
        Self::new(
            divide(units, power(scale - MAX_SCALE)?, Rounding::HalfUp)?,
            MAX_SCALE,
        )
    }

    /// 나누어떨어지지 않으면 유효 숫자 28자리까지다. 0으로 나누면 `None`이다.
    #[must_use]
    pub fn checked_div(self, other: Self) -> Option<Self> {
        if other.units == 0 {
            return None;
        }
        // 한 자리씩 이어 나눠, 중간값이 넘치지 않는 데까지 정확히 구한다.
        let divisor = other.units.unsigned_abs();
        let negative = (self.units < 0) != (other.units < 0);
        let mut whole = self.units.unsigned_abs() / divisor;
        let mut rest = self.units.unsigned_abs() % divisor;
        let mut scale = i64::from(self.scale) - i64::from(other.scale);
        let limit = 10_u128.pow(DIVISION_DIGITS);
        while (rest != 0 && whole < limit && scale < i64::from(MAX_SCALE)) || scale < 0 {
            let (digit, left) = match rest.checked_mul(10) {
                Some(next) => (next / divisor, next % divisor),
                None => ten_times(rest, divisor),
            };
            whole = whole.checked_mul(10)?.checked_add(digit)?;
            rest = left;
            scale += 1;
        }
        if rest != 0 && rest >= divisor - rest {
            whole = whole.checked_add(1)?;
        }
        let units = i128::try_from(whole).ok()?;
        Self::new(
            if negative { -units } else { units },
            u32::try_from(scale).ok()?,
        )
    }

    /// 소수점 아래 `places`자리로 맞춘다. 음수면 소수점 위의 자리다.
    #[must_use]
    pub fn round(self, places: i32, rounding: Rounding) -> Option<Self> {
        let scale = i32::try_from(self.scale).ok()?;
        if places >= scale {
            return Some(self);
        }
        let cut = scale.checked_sub(places)?.unsigned_abs();
        let Some(divisor) = power(cut) else {
            // 값보다 큰 자리로 맞춘다. 방향이 있는 방식은 그 자리의 1이 되어 담을 수 없다.
            return match (rounding, self.units.signum()) {
                (Rounding::Up, 1 | -1) | (Rounding::Ceiling, 1) | (Rounding::Floor, -1) => None,
                _ => Some(Self::ZERO),
            };
        };
        let units = divide(self.units, divisor, rounding)?;
        if places >= 0 {
            Self::new(units, places.unsigned_abs())
        } else {
            Self::new(units.checked_mul(power(places.unsigned_abs())?)?, 0)
        }
    }
}

impl PartialOrd for Decimal {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Decimal {
    fn cmp(&self, other: &Self) -> Ordering {
        // 전체를 같은 자릿수로 맞추면 넘칠 수 있으므로 정수부와 소수부를 따로 견준다.
        let split = |value: &Self| {
            let one = power(value.scale).unwrap_or(1);
            (value.units / one, value.units % one)
        };
        let ((whole, part), (other_whole, other_part)) = (split(self), split(other));
        // 소수부는 10^28보다 작아 28자리로 맞춰도 넘치지 않는다.
        let even =
            |part: i128, scale: u32| part * power(MAX_SCALE.saturating_sub(scale)).unwrap_or(1);
        whole
            .cmp(&other_whole)
            .then_with(|| even(part, self.scale).cmp(&even(other_part, other.scale)))
    }
}

impl From<i64> for Decimal {
    fn from(value: i64) -> Self {
        Self {
            units: value.into(),
            scale: 0,
        }
    }
}

impl fmt::Display for Decimal {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.scale == 0 {
            return write!(out, "{}", self.units);
        }
        let digits = self.units.unsigned_abs().to_string();
        let scale = self.scale as usize;
        let padded = format!("{digits:0>width$}", width = scale + 1);
        let (whole, part) = padded.split_at(padded.len() - scale);
        let sign = if self.units < 0 { "-" } else { "" };
        write!(out, "{sign}{whole}.{part}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decimal(text: &str) -> Decimal {
        Decimal::parse(text).unwrap()
    }

    #[test]
    fn 여섯_가지_반올림이_표와_같다() {
        use Rounding::{Ceiling, Down, Floor, HalfEven, HalfUp, Up};
        let inputs = ["1.235", "-1.235", "1.225", "-1.225", "1.231", "-1.231"];
        for (rounding, wanted) in [
            (HalfUp, ["1.24", "-1.24", "1.23", "-1.23", "1.23", "-1.23"]),
            (Up, ["1.24", "-1.24", "1.23", "-1.23", "1.24", "-1.24"]),
            (Down, ["1.23", "-1.23", "1.22", "-1.22", "1.23", "-1.23"]),
            (Ceiling, ["1.24", "-1.23", "1.23", "-1.22", "1.24", "-1.23"]),
            (Floor, ["1.23", "-1.24", "1.22", "-1.23", "1.23", "-1.24"]),
            (
                HalfEven,
                ["1.24", "-1.24", "1.22", "-1.22", "1.23", "-1.23"],
            ),
        ] {
            let found = inputs.map(|text| decimal(text).round(2, rounding).unwrap().to_string());
            assert_eq!(found, wanted, "{rounding:?}");
        }
        assert_eq!(decimal("1250").round(-2, HalfUp).unwrap(), decimal("1300"));
        assert_eq!(decimal("4").round(-40, HalfUp).unwrap(), Decimal::ZERO);
        assert_eq!(decimal("4").round(-40, Up), None);
    }

    #[test]
    fn 십진수로_정확히_계산하고_넘치면_알린다() {
        assert_eq!(
            decimal("0.1").checked_add(decimal("0.2")).unwrap(),
            decimal("0.3")
        );
        let thrice = decimal("1.234").checked_add(decimal("1.234")).unwrap();
        assert_eq!(
            thrice.checked_add(decimal("1.234")).unwrap().to_string(),
            "3.702"
        );
        assert_eq!(
            decimal("1").checked_div(decimal("8")).unwrap().to_string(),
            "0.125"
        );
        assert_eq!(
            decimal("2").checked_div(decimal("3")).unwrap().to_string(),
            "0.6666666666666666666666666667"
        );
        assert_eq!(
            decimal("-1")
                .checked_div(decimal("0.02"))
                .unwrap()
                .to_string(),
            "-50"
        );
        assert_eq!(decimal("1").checked_div(Decimal::ZERO), None);
        let large = decimal("99999999999999999999999999999999999999");
        assert_eq!(large.checked_mul(decimal("10")), None);
        assert_eq!(large.checked_add(large), None);
        assert_eq!(Decimal::parse("1e400"), None);
        assert_eq!(Decimal::parse("1.2.3"), None);
        assert_eq!(decimal("-0.050").to_string(), "-0.05");
        assert_eq!(decimal("1.5e3").to_string(), "1500");
        assert_eq!(Decimal::from_f64(0.1).unwrap().to_string(), "0.1");
        assert!(decimal("2.50") == decimal("2.5") && decimal("-3") < decimal("0.01"));
    }

    #[test]
    fn 자릿수를_맞추면_넘치는_값도_정확히_견준다() {
        let ordered = [
            "-17014118346046923173168730371588410573",
            "-17014118346046923173168730371588410572.7",
            "-1.25",
            "-1.2",
            "-0.5",
            "0",
            "0.0000000000000000000000000001",
            "0.3",
            "1",
            "17014118346046923173168730371588410572.7",
            "17014118346046923173168730371588410573",
        ]
        .map(decimal);
        for (at, one) in ordered.iter().enumerate() {
            for (other_at, other) in ordered.iter().enumerate() {
                assert_eq!(one.cmp(other), at.cmp(&other_at), "{one} {other}");
                assert_eq!(one == other, at == other_at);
            }
        }
    }
}
