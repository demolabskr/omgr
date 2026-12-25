//! XLSX, CSV와 JSON을 읽고 쓰는 파일 엔진.
//!
//! DOM, 네트워크와 시계를 쓰지 않는다. 서버와 브라우저가 같은 코드를 쓰고, 지금 시각과 시간대는
//! 부르는 쪽이 넘긴다. 파일은 신뢰하지 않는다. 한도를 넘거나 손상된 파일은 [`FileError`]로 거절하며
//! 오류에 셀 값을 담지 않는다.
//!
//! 규약은 `docs/files.md`다. 모든 옵션과 결과는 `serde`로
//! 읽고 쓰며 이름은 그 문서의 옵션과 같다.
//!
//! 읽기는 [`inspect`] → [`read`] → [`suggest`] → [`convert`] → [`compare`] 순서다. 여러 파일을 함께
//! 다루고 화면에서 고치려면 뒤의 두 단계 대신 [`Check`]를 쓴다. 쓰기는 [`write`]와 [`file_name`]이다.

mod check;
mod compare;
mod convert;
mod csv;
mod decimal;
mod encoding;
mod error;
mod inspect;
mod json;
mod name;
mod number_format;
mod pictures;
mod read;
mod split;
mod stamp;
mod suggest;
mod table;
mod total;
mod value;
mod write;
mod xlsx;

pub use crate::check::{
    Affected, Check, ErrorCount, FileCount, Filter, Marked, Marks, Only, Output, Summary, Totals,
    ViewCell, ViewRow,
};
pub use crate::compare::{
    Change, ComparedRow, Comparison, Counts, Existing, Mode, RowError, State, compare,
};
pub use crate::convert::{
    Advice, CURRENCY, CellCode, CellError, Choice, ColumnRule, ConvertPlan, Converted,
    ConvertedCell, ConvertedRow, DateRule, Detect, Empty, Mapping, Note, NumberRule, Percent,
    RowPlace, Unix, ValueType, convert,
};
pub use crate::decimal::Round;
pub use crate::encoding::EncodingGuess;
pub use crate::error::{ErrorCode, FileError, Limits, Position};
pub use crate::inspect::{Format, Inspection, SheetInfo, inspect};
pub use crate::name::{NameValues, file_name};
pub use crate::pictures::Picture;
pub use crate::read::{
    CsvRead, EmptyRows, JsonRead, Link, Merged, MergedRange, Notes, Place, ReadOptions, Source,
    Values, Workbook, XlsxRead, read,
};
pub use crate::split::{
    Overview, Part, PartNames, Section, SplitInto, SplitPlan, Splitter, bundle, part_names,
};
pub use crate::stamp::{DateOrder, Stamp, StampKind};
pub use crate::suggest::{Match, Suggestion, Target, suggest};
pub use crate::table::{Cell, Header, Row, Table};
pub use crate::total::Total;
pub use crate::value::Value;
pub use crate::write::{
    Align, CsvWrite, JsonNames, JsonShape, JsonWrite, Keep, Newline, OutBook, OutColumn, OutHead,
    OutSheet, Quote, Style, Watermark, WriteOptions, XlsxWrite, write,
};
