//! 숫자 열의 집계. 브라우저의 집계 행, 상태 표시줄과 서버가 함께 쓴다.
//!
//! 빈 값은 부르는 쪽이 넣지 않는다. 0은 값이므로 넣는다.

use serde::Serialize;

/// 이보다 잘게 나눈 소수가 섞이면 십진수로 더하지 않는다.
const MAX_SCALE: u32 = 18;
/// 배정밀도로 정확히 나타내는 정수의 끝.
const EXACT: f64 = 9_007_199_254_740_992.0;

/// 합계. 0.1과 0.2를 더해 0.3이 되도록 십진수로 더한다.
#[derive(Clone, Copy, Debug)]
enum Sum {
    /// `units / 10^scale`
    Decimal { units: i128, scale: u32 },
    /// 십진수로 담을 수 없는 크기다.
    Float(f64),
}

impl Sum {
    fn value(self) -> f64 {
        match self {
            Self::Decimal { units, scale } => from_decimal(units, scale),
            Self::Float(value) => value,
        }
    }

    fn add(self, number: f64) -> Self {
        let added = match self {
            Self::Decimal { units, scale } => decimal(number).and_then(|(more, more_scale)| {
                let common = scale.max(more_scale);
                let units = shift(units, common - scale)?;
                let more = shift(more, common - more_scale)?;
                Some(Self::Decimal {
                    units: units.checked_add(more)?,
                    scale: common,
                })
            }),
            Self::Float(_) => None,
        };
        added.unwrap_or_else(|| Self::Float(self.value() + number))
    }
}

fn shift(units: i128, places: u32) -> Option<i128> {
    units.checked_mul(10_i128.checked_pow(places)?)
}

/// `units / 10^scale`에 가장 가까운 값.
#[must_use]
pub fn from_decimal(units: i128, scale: u32) -> f64 {
    if scale == 0 {
        return units as f64;
    }
    // 나눗셈의 오차가 남지 않도록 글자로 만들어 가장 가까운 값을 읽는다.
    format!("{units}e-{scale}").parse().unwrap_or(f64::NAN)
}

/// 값을 가장 짧게 적은 십진수 `units / 10^scale`로 나눈다. 너무 크거나 잘면 `None`이다.
#[must_use]
pub fn decimal(number: f64) -> Option<(i128, u32)> {
    if number.fract() == 0.0 && number.abs() < EXACT {
        return Some((number as i128, 0));
    }
    let text = number.to_string();
    let (whole, part) = text.split_once('.').unwrap_or((&text, ""));
    let scale = u32::try_from(part.len())
        .ok()
        .filter(|scale| *scale <= MAX_SCALE)?;
    Some((format!("{whole}{part}").parse().ok()?, scale))
}

/// 값을 하나씩 넣어 가며 구하는 집계.
#[derive(Clone, Copy, Debug)]
pub struct Stats {
    count: u64,
    sum: Sum,
    range: Option<(f64, f64)>,
}

/// 집계한 결과. 값이 하나도 없으면 평균, 최솟값과 최댓값이 없다.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Totals {
    pub count: u64,
    pub sum: f64,
    pub avg: Option<f64>,
    pub min: Option<f64>,
    pub max: Option<f64>,
}

impl Default for Stats {
    fn default() -> Self {
        Self {
            count: 0,
            sum: Sum::Decimal { units: 0, scale: 0 },
            range: None,
        }
    }
}

impl Stats {
    /// 유한하지 않은 숫자는 세지 않는다.
    pub fn add(&mut self, number: f64) {
        if !number.is_finite() {
            return;
        }
        self.count += 1;
        self.sum = self.sum.add(number);
        self.range = Some(self.range.map_or((number, number), |(min, max)| {
            (min.min(number), max.max(number))
        }));
    }

    pub fn totals(&self) -> Totals {
        let sum = self.sum.value();
        Totals {
            count: self.count,
            sum,
            avg: (self.count > 0).then(|| sum / self.count as f64),
            min: self.range.map(|(min, _)| min),
            max: self.range.map(|(_, max)| max),
        }
    }
}

impl Extend<f64> for Stats {
    fn extend<I: IntoIterator<Item = f64>>(&mut self, numbers: I) {
        for number in numbers {
            self.add(number);
        }
    }
}

impl FromIterator<f64> for Stats {
    fn from_iter<I: IntoIterator<Item = f64>>(numbers: I) -> Self {
        let mut stats = Self::default();
        stats.extend(numbers);
        stats
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn totals(numbers: &[f64]) -> Totals {
        numbers.iter().copied().collect::<Stats>().totals()
    }

    #[test]
    fn adds_as_decimals() {
        assert_eq!(totals(&[0.1, 0.2]).sum, 0.3);
        assert_eq!(totals(&[0.1; 10]).sum, 1.0);
        assert_eq!(totals(&[1.005, -1.005, 2.5]).sum, 2.5);
    }

    #[test]
    fn zero_counts_and_nothing_is_not_zero() {
        let some = totals(&[0.0, 10.0, -4.0]);
        assert_eq!((some.count, some.sum, some.avg), (3, 6.0, Some(2.0)));
        assert_eq!((some.min, some.max), (Some(-4.0), Some(10.0)));
        let none = totals(&[]);
        assert_eq!(
            (none.count, none.sum, none.avg, none.min),
            (0, 0.0, None, None)
        );
    }

    #[test]
    fn huge_and_tiny_numbers_do_not_break_the_sum() {
        assert_eq!(totals(&[1e300, 1.0]).sum, 1e300);
        assert_eq!(totals(&[1e-300, 0.5]).sum, 0.5);
        assert_eq!(
            totals(&[9_007_199_254_740_991.0; 3]).sum,
            27_021_597_764_222_973.0
        );
        let broken = totals(&[f64::NAN, f64::INFINITY, 2.0]);
        assert_eq!((broken.count, broken.sum), (1, 2.0));
    }
}
