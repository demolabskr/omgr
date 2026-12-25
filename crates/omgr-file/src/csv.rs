//! CSV 읽기와 구분자 감지.

use std::sync::Arc;

use crate::error::{FileError, Limits, Position, count, too_long};
use crate::table::{Cell, Row};

const DELIMITERS: [char; 4] = [',', '\t', ';', '|'];
/// 구분자를 정할 때 보는 행의 수.
const SAMPLE: usize = 20;

/// 앞의 몇 행을 후보마다 나눠 보고 열 수가 가장 고른 것을 고른다. 같으면 앞의 후보가 이긴다.
pub(crate) fn detect_delimiter(text: &str) -> char {
    let mut best = (0.0, 0, ',');
    for delimiter in DELIMITERS {
        let mut widths = Vec::with_capacity(SAMPLE);
        let mut records = Records::new(text, delimiter, true);
        let mut width = 0;
        while widths.len() < SAMPLE
            && let Some(field) = records.next_field()
        {
            width += 1;
            if field.last {
                // 빈 줄은 세지 않는다.
                if width > 1 || !field.text.is_empty() {
                    widths.push(width);
                }
                width = 0;
            }
        }
        let widest = widths
            .iter()
            .copied()
            .max_by_key(|width| {
                (
                    widths.iter().filter(|other| *other == width).count(),
                    *width,
                )
            })
            .unwrap_or(1);
        if widest < 2 {
            continue;
        }
        let same = widths.iter().filter(|width| **width == widest).count();
        let share = same as f64 / widths.len() as f64;
        if (share, widest) > (best.0, best.1) {
            best = (share, widest, delimiter);
        }
    }
    best.2
}

struct Field<'a> {
    text: std::borrow::Cow<'a, str>,
    /// 행의 마지막 칸인지.
    last: bool,
    quoted: bool,
}

struct Records<'a> {
    text: &'a str,
    at: usize,
    delimiter: char,
    quote: bool,
    done: bool,
    /// 닫히지 않은 따옴표를 만났다.
    unclosed: bool,
}

impl<'a> Records<'a> {
    fn new(text: &'a str, delimiter: char, quote: bool) -> Self {
        Self {
            text,
            at: 0,
            delimiter,
            quote,
            done: text.is_empty(),
            unclosed: false,
        }
    }

    /// 따옴표가 없는 부분을 구분자나 줄바꿈 앞까지 읽는다.
    fn plain(&mut self) -> &'a str {
        let bytes = self.text.as_bytes();
        let start = self.at;
        // UTF-8의 이어지는 바이트는 아스키와 겹치지 않으므로 첫 바이트만 견준다.
        let mut buffer = [0; 4];
        let delimiter = self.delimiter.encode_utf8(&mut buffer).as_bytes();
        while let Some(byte) = bytes.get(self.at) {
            if matches!(byte, b'\r' | b'\n')
                || *byte == delimiter[0] && bytes[self.at..].starts_with(delimiter)
            {
                break;
            }
            self.at += 1;
        }
        &self.text[start..self.at]
    }

    fn next_field(&mut self) -> Option<Field<'a>> {
        if self.done {
            return None;
        }
        let bytes = self.text.as_bytes();
        let quoted = self.quote && bytes.get(self.at) == Some(&b'"');
        let text = if quoted {
            self.at += 1;
            let mut start = self.at;
            let mut joined = String::new();
            loop {
                match bytes.get(self.at) {
                    None => {
                        self.unclosed = true;
                        break;
                    }
                    Some(b'"') if bytes.get(self.at + 1) == Some(&b'"') => {
                        joined.push_str(&self.text[start..=self.at]);
                        self.at += 2;
                        start = self.at;
                    }
                    Some(b'"') => break,
                    Some(_) => self.at += 1,
                }
            }
            let inner = &self.text[start..self.at];
            self.at = (self.at + 1).min(self.text.len());
            // 닫은 따옴표 뒤에 글자가 더 있으면 버리지 않고 잇는다.
            let rest = self.plain();
            if joined.is_empty() && rest.is_empty() {
                inner.into()
            } else {
                joined.push_str(inner);
                joined.push_str(rest);
                joined.into()
            }
        } else {
            self.plain().into()
        };
        let last = match bytes.get(self.at) {
            None => {
                self.done = true;
                true
            }
            Some(b'\r') => {
                self.at += if bytes.get(self.at + 1) == Some(&b'\n') {
                    2
                } else {
                    1
                };
                true
            }
            Some(b'\n') => {
                self.at += 1;
                true
            }
            Some(_) => {
                self.at += self.delimiter.len_utf8();
                false
            }
        };
        // 마지막 줄바꿈 뒤에는 행이 없다.
        if last && self.at >= self.text.len() {
            self.done = true;
        }
        Some(Field { text, last, quoted })
    }
}

/// 모든 행을 읽는다. 행 번호는 표 계산 프로그램에서 연 것과 같이 레코드의 순번이다.
/// 셀 안의 줄바꿈은 행 번호를 늘리지 않는다. 빈 줄은 셀이 없는 행이다.
pub(crate) fn parse(
    text: &str,
    delimiter: char,
    quote: bool,
    limits: &Limits,
    max_rows: usize,
) -> Result<Vec<Row>, FileError> {
    let mut records = Records::new(text, delimiter, quote);
    let empty: Arc<str> = Arc::from("");
    let mut rows = Vec::new();
    let mut cells = Vec::new();
    let mut total = 0_usize;
    let mut number = 1_u32;
    while let Some(field) = records.next_field() {
        if too_long(&field.text, limits.text) && !records.unclosed {
            return Err(FileError::limit("text").at(Position::cell(number, cells.len())));
        }
        if records.unclosed {
            return Err(FileError::damaged()
                .detail("quote")
                .at(Position::cell(number, cells.len())));
        }
        if cells.len() >= limits.columns && !(field.last && field.text.is_empty()) {
            return Err(FileError::limit("columns").at(Position::cell(number, cells.len())));
        }
        cells.push(Cell::Text {
            value: if field.text.is_empty() {
                empty.clone()
            } else {
                Arc::from(&*field.text)
            },
        });
        if !field.last {
            continue;
        }
        // `""`만 있는 줄은 빈 글자가 든 행이다.
        if cells.len() == 1 && cells[0].is_blank() && !field.quoted {
            cells.clear();
        }
        total += cells.len();
        if total > limits.cells {
            return Err(FileError::limit("cells"));
        }
        if rows.len() >= max_rows {
            return Err(FileError::limit("rows"));
        }
        let width = cells.len();
        rows.push(Row {
            number,
            cells: std::mem::replace(&mut cells, Vec::with_capacity(width)),
        });
        number = count(rows.len()).saturating_add(1);
    }
    Ok(rows)
}
