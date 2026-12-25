//! 연결한 다른 표. 그 표의 열 전체만 읽는다.

use std::collections::HashMap;
use std::sync::Arc;

use crate::ast::{Cell, ColumnId, RowId};
use crate::value::{ErrorCode, Value};

/// 이 번호부터는 다른 표의 열이다. 한 표가 가질 수 있는 열보다 훨씬 크다.
const LINKED: u32 = 1 << 30;

pub(crate) fn is_linked(column: ColumnId) -> bool {
    column.0 >= LINKED
}

/// 다른 표의 열 하나.
#[derive(Clone, Debug, PartialEq)]
pub struct LinkColumn {
    pub key: String,
    pub title: String,
    /// 볼 수 없는 열이면 `None`이다.
    pub values: Option<Vec<Value>>,
}

/// 연결한 표의 지금 모습.
#[derive(Clone, Debug, PartialEq)]
pub enum Link {
    Ready(Vec<LinkColumn>),
    /// 읽을 수 없는 까닭. 다 받지 않았으면 `#N/A`, 서로 가리키면 `#CIRC!`다.
    Refused(ErrorCode),
}

struct Kept {
    first: u32,
    link: Link,
}

#[derive(Default)]
pub(crate) struct Links {
    tables: HashMap<Arc<str>, Kept>,
}

/// 읽을 칸. 줄 순서로 본다.
pub(crate) struct LinkedRange {
    pub rows: u32,
    pub columns: std::ops::Range<u32>,
}

impl LinkedRange {
    pub(crate) fn at(&self, row: u32, column: usize) -> Cell {
        let column = self.columns.start + u32::try_from(column).unwrap_or(u32::MAX);
        Cell {
            row: RowId(row),
            column: ColumnId(LINKED + column),
        }
    }
}

impl Links {
    pub(crate) fn set(&mut self, name: &str, link: Option<Link>) {
        self.tables.remove(name);
        // 번호는 계산하는 동안만 쓰므로 바꿀 때마다 새로 매긴다.
        if let Some(link) = link {
            self.tables.insert(name.into(), Kept { first: 0, link });
        }
        let mut next = 0;
        for kept in self.tables.values_mut() {
            kept.first = next;
            if let Link::Ready(columns) = &kept.link {
                next += u32::try_from(columns.len()).unwrap_or(LINKED);
            }
        }
    }

    pub(crate) fn range(&self, name: &str, from: &str, to: &str) -> Result<LinkedRange, ErrorCode> {
        let kept = self.tables.get(name).ok_or(ErrorCode::Reference)?;
        let columns = match &kept.link {
            Link::Ready(columns) => columns,
            Link::Refused(code) => return Err(code.clone()),
        };
        let place = |wanted: &str| {
            let titled: Vec<usize> = (0..columns.len())
                .filter(|at| columns[*at].title == wanted)
                .collect();
            match titled.as_slice() {
                [only] => Ok(*only),
                // 제목이 같은 열이 여럿이면 고르지 않는다.
                [_, _, ..] => Err(ErrorCode::Reference),
                [] => columns
                    .iter()
                    .position(|column| column.key == wanted)
                    .ok_or(ErrorCode::Reference),
            }
        };
        let (one, other) = (place(from)?, place(to)?);
        let (low, high) = (one.min(other), one.max(other));
        let mut rows = 0;
        for column in &columns[low..=high] {
            rows = column.values.as_ref().ok_or(ErrorCode::Permission)?.len();
        }
        let at = |place: usize| kept.first + u32::try_from(place).unwrap_or(0);
        Ok(LinkedRange {
            rows: u32::try_from(rows).unwrap_or(u32::MAX),
            columns: at(low)..at(high) + 1,
        })
    }

    pub(crate) fn value(&self, cell: Cell) -> Result<&Value, ErrorCode> {
        let place = cell.column.0 - LINKED;
        let column = self.tables.values().find_map(|kept| match &kept.link {
            Link::Ready(columns) => columns.get(place.checked_sub(kept.first)? as usize),
            Link::Refused(_) => None,
        });
        let values = column.ok_or(ErrorCode::Reference)?.values.as_ref();
        let values = values.ok_or(ErrorCode::Permission)?;
        values.get(cell.row.index()).ok_or(ErrorCode::Reference)
    }
}
