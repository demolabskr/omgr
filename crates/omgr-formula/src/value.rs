//! 셀의 값과 오류 코드.

use std::fmt;
use std::sync::Arc;

use crate::decimal::Decimal;

/// 수식의 오류. 코드는 언어가 달라도 같다.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum ErrorCode {
    /// 0으로 나눴다.
    DivideByZero,
    /// 자료형이 맞지 않는다.
    Value,
    /// 참조한 대상이 삭제됐거나 연결되지 않았다.
    Reference,
    /// 모르는 함수나 이름이다.
    Name,
    /// 숫자의 범위를 넘었다.
    Number,
    /// 아직 받지 않은 값이다.
    NotAvailable,
    /// 자기 자신을 참조한다.
    Circular,
    /// 볼 수 없는 값이나 쓸 수 없는 함수다.
    Permission,
    /// 계산 시간을 넘겼다.
    Timeout,
    /// 계산량을 넘겼다.
    Limit,
    /// 개발자가 정한 오류. `#STOCK!`처럼 적는다.
    Custom(Arc<str>),
}

impl ErrorCode {
    #[must_use]
    pub fn as_str(&self) -> &str {
        match self {
            Self::DivideByZero => "#DIV/0!",
            Self::Value => "#VALUE!",
            Self::Reference => "#REF!",
            Self::Name => "#NAME?",
            Self::Number => "#NUM!",
            Self::NotAvailable => "#N/A",
            Self::Circular => "#CIRC!",
            Self::Permission => "#PERMISSION!",
            Self::Timeout => "#TIMEOUT!",
            Self::Limit => "#LIMIT!",
            Self::Custom(code) => code,
        }
    }

    /// 코드의 글자를 읽는다. 모르는 코드는 개발자가 정한 오류다.
    #[must_use]
    pub fn parse(code: &str) -> Self {
        for known in [
            Self::DivideByZero,
            Self::Value,
            Self::Reference,
            Self::Name,
            Self::Number,
            Self::NotAvailable,
            Self::Circular,
            Self::Permission,
            Self::Timeout,
            Self::Limit,
        ] {
            if known.as_str() == code {
                return known;
            }
        }
        Self::Custom(code.into())
    }
}

impl fmt::Display for ErrorCode {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(self.as_str())
    }
}

/// 셀이나 계산 결과의 값.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Value {
    /// 값이 없다. 빈 문자열은 [`Value::Text`]다.
    #[default]
    Empty,
    Bool(bool),
    Integer(i64),
    /// 유한한 실수만 담는다. [`Value::float`]로 만든다.
    Float(f64),
    Decimal(Decimal),
    Text(Arc<str>),
    Error(ErrorCode),
}

/// 실수가 정확히 나타내는 정수의 끝.
const EXACT: f64 = 9_007_199_254_740_992.0;

impl Value {
    /// 유한하지 않으면 `#NUM!`이다.
    #[must_use]
    pub fn float(value: f64) -> Self {
        if value.is_finite() {
            // -0은 화면과 비교에서 0과 다르게 보이지 않아야 한다.
            Self::Float(if value == 0.0 { 0.0 } else { value })
        } else {
            Self::Error(ErrorCode::Number)
        }
    }

    /// 자료의 숫자. 소수점 아래가 없으면 정수로 읽는다.
    #[must_use]
    pub fn number(value: f64) -> Self {
        if value.fract() == 0.0 && value.abs() < EXACT {
            Self::Integer(value as i64)
        } else {
            Self::float(value)
        }
    }

    #[must_use]
    pub fn text(value: &str) -> Self {
        Self::Text(value.into())
    }

    #[must_use]
    pub fn is_number(&self) -> bool {
        matches!(self, Self::Integer(_) | Self::Float(_) | Self::Decimal(_))
    }

    /// 숫자를 실수로 읽는다. 숫자가 아니면 `None`이다.
    #[must_use]
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Integer(value) => Some(*value as f64),
            Self::Float(value) => Some(*value),
            Self::Decimal(value) => Some(value.to_f64()),
            _ => None,
        }
    }

    #[must_use]
    pub fn error(&self) -> Option<&ErrorCode> {
        match self {
            Self::Error(code) => Some(code),
            _ => None,
        }
    }
}

impl From<i64> for Value {
    fn from(value: i64) -> Self {
        Self::Integer(value)
    }
}

impl From<bool> for Value {
    fn from(value: bool) -> Self {
        Self::Bool(value)
    }
}

impl From<Decimal> for Value {
    fn from(value: Decimal) -> Self {
        Self::Decimal(value)
    }
}

impl From<ErrorCode> for Value {
    fn from(code: ErrorCode) -> Self {
        Self::Error(code)
    }
}
