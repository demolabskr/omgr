//! 묶어 둔 참조를 지금 자리의 글자로 적는다.

use crate::ast::{ColumnId, Expr, Fixed, Node, Notation, Reference, RowId, RowOf};
use crate::layout::{Layout, Presence, column_letters};
use crate::limits::Limits;
use crate::parse::Parser;
use crate::token::is_plain_word;
use crate::value::{ErrorCode, Value};

pub(crate) struct Renderer<'a> {
    layout: &'a Layout,
    out: String,
}

fn quote(text: &str, open: char, close: char) -> String {
    format!(
        "{open}{}{close}",
        text.replace(close, &format!("{close}{close}"))
    )
}

/// 잇달은 자리끼리 묶는다.
fn runs(places: &[usize]) -> Vec<(usize, usize)> {
    let mut found: Vec<(usize, usize)> = Vec::new();
    for place in places {
        match found.last_mut() {
            Some((_, end)) if *end + 1 == *place => *end = *place,
            _ => found.push((*place, *place)),
        }
    }
    found
}

/// 수식을 `=`부터 적고 조각의 자리를 새 글자에 맞춘다.
pub(crate) fn render(node: &mut Node, layout: &Layout) -> String {
    let mut renderer = Renderer {
        layout,
        out: String::from("="),
    };
    renderer.node(node);
    renderer.out
}

impl Renderer<'_> {
    fn node(&mut self, node: &mut Node) {
        let start = self.out.len();
        match &mut node.expr {
            Expr::Number(text) | Expr::Broken(text, _) | Expr::Linked { text, .. } => {
                self.out.push_str(text);
            }
            Expr::Literal(Value::Text(text)) => self.out.push_str(&quote(text, '"', '"')),
            Expr::Literal(Value::Bool(value)) => {
                self.out.push_str(if *value { "TRUE" } else { "FALSE" });
            }
            Expr::Literal(_) => {}
            Expr::Negate(inner) => {
                self.out.push('-');
                self.node(inner);
            }
            Expr::Plus(inner) => {
                self.out.push('+');
                self.node(inner);
            }
            Expr::Percent(inner) => {
                self.node(inner);
                self.out.push('%');
            }
            Expr::Group(inner) => {
                self.out.push('(');
                self.node(inner);
                self.out.push(')');
            }
            Expr::Chain(first, rest) => {
                self.node(first);
                for (operator, inner) in rest {
                    self.out.push_str(operator.as_str());
                    self.node(inner);
                }
            }
            Expr::Call(function, arguments) => {
                self.out.push_str(function.name());
                self.out.push('(');
                for (index, inner) in arguments.iter_mut().enumerate() {
                    if index > 0 {
                        self.out.push(',');
                    }
                    self.node(inner);
                }
                self.out.push(')');
            }
            Expr::Reference(reference) => {
                let text = self
                    .reference(reference)
                    .unwrap_or_else(|| ErrorCode::Reference.as_str().to_owned());
                self.out.push_str(&text);
            }
        }
        node.span = start..self.out.len();
    }

    fn letters(&self, column: ColumnId, fixed: bool) -> Option<String> {
        let letters = column_letters(self.layout.column_place(column)?);
        Some(if fixed {
            format!("${letters}")
        } else {
            letters
        })
    }

    fn address(&self, column: ColumnId, place: usize, fixed: Fixed) -> Option<String> {
        let sign = if fixed.row { "$" } else { "" };
        Some(format!(
            "{}{sign}{}",
            self.letters(column, fixed.column)?,
            place + 1
        ))
    }

    /// 열을 가리키는 이름. 고른 표기가 뜻을 잃었으면 다른 표기로 적는다.
    fn column_name(&self, column: ColumnId, notation: Notation) -> Option<String> {
        self.layout.column_place(column)?;
        let info = &self.layout.columns[column.index()];
        let title = || {
            (!info.title.trim().is_empty() && self.layout.titled(&info.title).len() == 1)
                .then(|| quote(info.title.trim(), '[', ']'))
        };
        // 키가 함수, 주소나 참거짓으로 읽히면 쓰지 않는다. 읽어 보면 알 수 있다.
        let key = || {
            let limits = Limits::default();
            let read = Parser::new(&info.key, self.layout, &limits).read();
            (is_plain_word(&info.key)
                && read.is_ok_and(|node| {
                    matches!(node.expr, Expr::Reference(Reference::Cell { row: RowOf::Current, column: found, .. }) if found == column)
                }))
            .then(|| info.key.to_string())
        };
        // 제목이 같은 다른 열이 없으면 대괄호 안의 키도 이 열이다.
        let boxed = || {
            self.layout
                .titled(&info.key)
                .is_empty()
                .then(|| quote(&info.key, '[', ']'))
        };
        match notation {
            Notation::Title => title().or_else(key).or_else(boxed),
            _ => key().or_else(boxed).or_else(title),
        }
    }

    fn reference(&self, reference: &Reference) -> Option<String> {
        match reference {
            Reference::Name(name) => Some(format!("@{name}")),
            Reference::Cell {
                row: RowOf::Current,
                column,
                notation: Notation::Address,
                fixed,
            } => self.address(*column, 0, *fixed),
            Reference::Cell {
                row: RowOf::Current,
                column,
                notation,
                ..
            } => self.column_name(*column, *notation),
            Reference::Cell {
                row: RowOf::At(row),
                column,
                fixed,
                ..
            } => self.address(*column, self.layout.row_slot(*row)?, *fixed),
            Reference::Columns {
                columns,
                notation,
                from,
                to,
            } => {
                let live = self.live_columns(columns);
                let places: Vec<usize> = live
                    .iter()
                    .filter_map(|id| self.layout.column_place(*id))
                    .collect();
                // 사이에 다른 열이 들어왔으면 나눠 적는다.
                let mut parts = Vec::new();
                for (left, right) in runs(&places) {
                    let (first, last) = (
                        self.layout.column_order[left],
                        self.layout.column_order[right],
                    );
                    parts.push(if *notation == Notation::Address {
                        format!(
                            "{}:{}",
                            self.letters(first, *from)?,
                            self.letters(last, *to)?
                        )
                    } else {
                        format!(
                            "{}:{}",
                            self.column_name(first, *notation)?,
                            self.column_name(last, *notation)?
                        )
                    });
                }
                joined(parts)
            }
            Reference::Range {
                rows,
                columns,
                from,
                to,
            } => self.range(rows, columns, *from, *to),
        }
    }

    fn live_columns(&self, columns: &[ColumnId]) -> Vec<ColumnId> {
        let mut live: Vec<ColumnId> = columns
            .iter()
            .filter(|id| self.layout.column_place(**id).is_some())
            .copied()
            .collect();
        live.sort_by_key(|id| self.layout.column_place(*id));
        live
    }

    fn range(
        &self,
        rows: &[RowId],
        columns: &[ColumnId],
        from: Fixed,
        to: Fixed,
    ) -> Option<String> {
        let live: Vec<usize> = rows
            .iter()
            .filter(|id| self.layout.presence(**id) != Presence::Removed)
            .filter_map(|id| self.layout.row_slot(*id))
            .collect();
        let columns: Vec<usize> = columns
            .iter()
            .filter_map(|id| self.layout.column_place(*id))
            .collect();
        let mut parts = Vec::new();
        for (left, right) in runs(&columns) {
            for (top, bottom) in runs(&live) {
                let start = self.address(self.layout.column_order[left], top, from)?;
                let end = self.address(self.layout.column_order[right], bottom, to)?;
                parts.push(format!("{start}:{end}"));
            }
        }
        joined(parts)
    }
}

fn joined(mut parts: Vec<String>) -> Option<String> {
    match parts.len() {
        0 | 1 => parts.pop(),
        _ => Some(format!("({})", parts.join(","))),
    }
}
