//! 주문의 값을 검사하는 업무 규칙. 가져오기와 저장이 함께 쓴다.

use omgr_file::CellCode;
use serde::Serialize;
use serde_json::Value;

use crate::orders::{Column, Order};

const CATEGORIES: [&str; 2] = ["도서", "문구"];
pub const STATUSES: [&str; 4] = ["접수", "준비", "배송", "완료"];
const NAME_LIMIT: usize = 100;
const MEMO_LIMIT: usize = 1000;
/// 모든 주문을 더해도 합계가 넘치지 않는 크기.
const NUMBER_LIMIT: i64 = 1_000_000_000_000;

pub const CODE_TAKEN: &str = "이미 쓰는 주문 코드입니다.";

/// 셀이나 행의 오류. 값은 담지 않는다.
#[derive(Clone, Serialize)]
pub struct Problem {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<&'static str>,
    pub code: CellCode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<&'static str>,
}

impl Problem {
    pub fn new(column: Column, code: CellCode) -> Self {
        Self {
            key: Some(column.key()),
            code,
            message: None,
        }
    }

    /// 계약에 맞는 코드가 없는 업무 규칙은 까닭을 글로 알린다.
    pub fn invalid(column: Column, message: &'static str) -> Self {
        Self {
            message: Some(message),
            ..Self::new(column, CellCode::Other("INVALID".into()))
        }
    }

    /// 화면에 그대로 보일 한 문장.
    pub fn sentence(&self) -> &'static str {
        self.message.unwrap_or(match self.code {
            CellCode::Required => "값을 입력해야 합니다.",
            CellCode::NumberInvalid => "숫자가 아닙니다.",
            CellCode::DateInvalid => "날짜가 올바르지 않습니다.",
            CellCode::OptionUnknown => "선택할 수 없는 값입니다.",
            CellCode::TextTooLong => "글자가 너무 깁니다.",
            CellCode::KeyExists => CODE_TAKEN,
            _ => "값이 올바르지 않습니다.",
        })
    }
}

pub const CODE_RULE: &str = "주문 코드는 숫자 네 자리입니다.";

pub fn is_code(code: &str) -> bool {
    code.len() == 4 && code.bytes().all(|letter| letter.is_ascii_digit())
}

/// 주지 않은 열을 채운 새 주문. 품목은 비워 두고 필수값으로 확인한다.
pub fn fresh(code: &str) -> Order {
    Order {
        key: format!("ord-{code}"),
        code: code.into(),
        category: "문구".into(),
        item: String::new(),
        quantity: 1,
        amount: 0,
        status: "접수".into(),
        ordered_on: "2027-01-01".into(),
        buyer: String::new(),
        contact: String::new(),
        memo: String::new(),
        version: 1,
    }
}

/// 규칙에 맞는 값만 주문에 넣는다.
pub fn put(order: &mut Order, column: Column, value: &Value) -> Result<(), Problem> {
    match column {
        // 업무 키는 바꾸지 않는다.
        Column::Code => {}
        Column::Category => order.category = option(column, value, &CATEGORIES)?,
        Column::Status => order.status = option(column, value, &STATUSES)?,
        Column::Item => {
            let item = text(column, value, NAME_LIMIT)?;
            if item.trim().is_empty() {
                return Err(Problem::new(column, CellCode::Required));
            }
            order.item = item;
        }
        Column::Buyer => order.buyer = text(column, value, NAME_LIMIT)?,
        Column::Contact => order.contact = text(column, value, NAME_LIMIT)?,
        Column::Memo => order.memo = text(column, value, MEMO_LIMIT)?,
        Column::Quantity => {
            let quantity = integer(column, value)?;
            if quantity == 0 {
                return Err(Problem::invalid(column, "수량은 0일 수 없습니다."));
            }
            order.quantity = quantity;
        }
        Column::Amount => {
            let amount = integer(column, value)?;
            if amount < 0 {
                return Err(Problem::invalid(column, "금액은 0 이상이어야 합니다."));
            }
            order.amount = amount;
        }
        Column::OrderedOn => {
            let date = required(column, value)?.as_str().unwrap_or_default();
            if !is_date(date) {
                return Err(Problem::new(column, CellCode::DateInvalid));
            }
            order.ordered_on = date.into();
        }
    }
    Ok(())
}

/// 비울 수 없는 열의 값.
fn required(column: Column, value: &Value) -> Result<&Value, Problem> {
    if value.is_null() || value.as_str().is_some_and(str::is_empty) {
        return Err(Problem::new(column, CellCode::Required));
    }
    Ok(value)
}

fn option(column: Column, value: &Value, known: &[&str]) -> Result<String, Problem> {
    let text = required(column, value)?.as_str();
    text.filter(|text| known.contains(text))
        .map(str::to_owned)
        .ok_or_else(|| Problem::new(column, CellCode::OptionUnknown))
}

/// 자료형을 값마다 추측하면 글자 열에도 숫자가 온다.
fn text(column: Column, value: &Value, limit: usize) -> Result<String, Problem> {
    let text = match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        _ => return Err(Problem::invalid(column, "글자가 아닙니다.")),
    };
    if text.chars().count() > limit {
        return Err(Problem::new(column, CellCode::TextTooLong));
    }
    Ok(text)
}

/// 정확도를 지키려고 글자로 보낸 정수도 받는다.
fn integer(column: Column, value: &Value) -> Result<i64, Problem> {
    let number = match required(column, value)? {
        Value::Number(number) => match (number.as_i64(), number.as_f64()) {
            (Some(number), _) => Some(number),
            (None, Some(number)) if number.fract() != 0.0 => {
                return Err(Problem::invalid(column, "정수가 아닙니다."));
            }
            // 넘치는 값은 가장 큰 정수가 되어 아래에서 걸린다.
            (None, number) => number.map(|number| number as i64),
        },
        Value::String(text) => text.parse().ok(),
        _ => None,
    };
    match number {
        None => Err(Problem::new(column, CellCode::NumberInvalid)),
        Some(number) if !(-NUMBER_LIMIT..=NUMBER_LIMIT).contains(&number) => {
            Err(Problem::invalid(column, "1조를 넘을 수 없습니다."))
        }
        Some(number) => Ok(number),
    }
}

/// `YYYY-MM-DD` 모양이고 달력에 있는 날인지.
fn is_date(text: &str) -> bool {
    let shaped = text.len() == 10
        && text.bytes().enumerate().all(|(at, letter)| match at {
            4 | 7 => letter == b'-',
            _ => letter.is_ascii_digit(),
        });
    let part = |from: usize, to: usize| {
        text.get(from..to)
            .and_then(|digits| digits.parse::<u32>().ok())
            .unwrap_or(0)
    };
    let (year, month, day) = (part(0, 4), part(5, 7), part(8, 10));
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => 0,
    };
    shaped && (1..=days).contains(&day)
}

#[cfg(test)]
mod tests {
    use super::is_date;

    #[test]
    fn 달력에_있는_날만_받는다() {
        for date in ["2027-01-31", "2024-02-29", "2000-02-29", "2027-12-01"] {
            assert!(is_date(date), "{date}");
        }
        for date in [
            "",
            "2027-02-29",
            "1900-02-29",
            "2027-04-31",
            "2027-13-01",
            "2027-00-10",
            "2027-01-00",
            "2027-1-1",
            "2027/01/01",
            "2027-01-011",
            "２027-1-1",
        ] {
            assert!(!is_date(date), "{date}");
        }
    }
}
