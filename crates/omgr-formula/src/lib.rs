//! 표의 수식을 읽고 계산하는 엔진.
//!
//! 화면, 그리드와 저장소를 모른다. 행과 열을 키로 받고, 바뀐 값에 기대는 수식만 다시 계산한다.
//!
//! ```
//! use omgr_formula::{Numeric, Sheet, Value};
//!
//! let mut sheet = Sheet::default();
//! for (key, title) in [("quantity", "수량"), ("price", "단가"), ("amount", "금액")] {
//!     sheet.set_column(key, title, Numeric::default());
//! }
//! sheet.add_row("order-1");
//! sheet.set_value("order-1", "quantity", Value::Integer(3));
//! sheet.set_value("order-1", "price", Value::Integer(2_000));
//! sheet.set_column_formula("amount", Some("=quantity*[단가]"))?;
//! sheet.recalculate();
//! assert_eq!(sheet.value("order-1", "amount"), Some(Value::Integer(6_000)));
//! # Ok::<(), omgr_formula::ParseError>(())
//! ```

mod ast;
mod criteria;
mod decimal;
mod eval;
mod functions;
mod layout;
mod limits;
mod links;
mod parse;
mod render;
mod sheet;
mod token;
mod value;

pub use ast::{Cell, ColumnId, Notation, RowId};
pub use decimal::{Decimal, MAX_SCALE, Rounding};
pub use functions::{FUNCTIONS, Function, Kind, PLANNED, Parameter, Signature};
pub use layout::column_letters;
pub use limits::Limits;
pub use links::{Link, LinkColumn};
pub use parse::{ParseError, ParseErrorKind};
pub use sheet::{
    Beside, Described, Edit, Numeric, Preview, Reach, Recalculation, ReferenceSpan, Settings,
    Sheet, StoredTarget,
};
pub use token::{Span, Token, TokenKind, is_plain_word, tokenize};
pub use value::{ErrorCode, Value};
