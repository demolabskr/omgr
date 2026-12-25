//! 읽은 수식. 참조는 주소가 아니라 행과 열의 번호로 묶여 있다.

use std::sync::Arc;

use crate::functions::Function;
use crate::token::Span;
use crate::value::{ErrorCode, Value};

/// 행의 번호. 표 하나에서만 뜻이 있고 자리가 바뀌어도 그대로다.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct RowId(pub(crate) u32);

/// 열의 번호.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ColumnId(pub(crate) u32);

impl RowId {
    pub(crate) fn index(self) -> usize {
        self.0 as usize
    }
}

impl ColumnId {
    pub(crate) fn index(self) -> usize {
        self.0 as usize
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Cell {
    pub row: RowId,
    pub column: ColumnId,
}

/// 사용자가 적은 표기. 다시 보일 때 같은 표기를 쓴다.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Notation {
    Address,
    Title,
    Key,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RowOf {
    /// 수식이 있는 행
    Current,
    At(RowId),
}

/// `$`로 고정했는지. 복사하거나 채울 때만 본다.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Fixed {
    pub column: bool,
    pub row: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Reference {
    Cell {
        row: RowOf,
        column: ColumnId,
        notation: Notation,
        fixed: Fixed,
    },
    /// 넣고 지우는 데 따라 늘고 준다. 정렬하면 떨어진 자리가 될 수 있다.
    Range {
        rows: Vec<RowId>,
        columns: Vec<ColumnId>,
        from: Fixed,
        to: Fixed,
    },
    /// 모든 행. `A:A`나 `quantity:quantity`
    Columns {
        columns: Vec<ColumnId>,
        notation: Notation,
        from: bool,
        to: bool,
    },
    /// `@이름`. 계산할 때 찾는다.
    Name(Arc<str>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Operator {
    Add,
    Subtract,
    Multiply,
    Divide,
    Equal,
    NotEqual,
    Less,
    LessOrEqual,
    Greater,
    GreaterOrEqual,
}

impl Operator {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Add => "+",
            Self::Subtract => "-",
            Self::Multiply => "*",
            Self::Divide => "/",
            Self::Equal => "=",
            Self::NotEqual => "<>",
            Self::Less => "<",
            Self::LessOrEqual => "<=",
            Self::Greater => ">",
            Self::GreaterOrEqual => ">=",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Node {
    pub expr: Expr,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Expr {
    /// 숫자는 적은 글자를 함께 둔다. 십진수로 계산할 때 그 글자를 읽는다.
    Number(Arc<str>),
    Literal(Value),
    Negate(Box<Node>),
    Plus(Box<Node>),
    Percent(Box<Node>),
    /// 같은 순위의 연산을 왼쪽부터. `1+2+3+…`이 길어도 깊어지지 않는다.
    Chain(Box<Node>, Vec<(Operator, Node)>),
    Group(Box<Node>),
    Call(Function, Vec<Node>),
    Reference(Reference),
    /// 연결한 다른 표의 열 전체. `단가표![단가]`나 `단가표![가]:[나]`. 계산할 때 찾는다.
    Linked {
        text: Arc<str>,
        sheet: Arc<str>,
        from: Arc<str>,
        to: Arc<str>,
    },
    /// 읽었지만 쓸 수 없는 것. 적은 글자를 그대로 두고 계산하면 오류다.
    Broken(Arc<str>, ErrorCode),
}

impl Node {
    /// 자신과 모든 하위 조각을 앞에서부터 본다.
    pub(crate) fn walk<'a>(&'a self, seen: &mut impl FnMut(&'a Node)) {
        seen(self);
        match &self.expr {
            Expr::Negate(inner) | Expr::Plus(inner) | Expr::Percent(inner) | Expr::Group(inner) => {
                inner.walk(seen);
            }
            Expr::Chain(first, rest) => {
                first.walk(seen);
                for (_, node) in rest {
                    node.walk(seen);
                }
            }
            Expr::Call(_, arguments) => {
                for node in arguments {
                    node.walk(seen);
                }
            }
            _ => {}
        }
    }

    pub(crate) fn walk_mut(&mut self, seen: &mut impl FnMut(&mut Node)) {
        seen(self);
        match &mut self.expr {
            Expr::Negate(inner) | Expr::Plus(inner) | Expr::Percent(inner) | Expr::Group(inner) => {
                inner.walk_mut(seen);
            }
            Expr::Chain(first, rest) => {
                first.walk_mut(seen);
                for (_, node) in rest {
                    node.walk_mut(seen);
                }
            }
            Expr::Call(_, arguments) => {
                for node in arguments {
                    node.walk_mut(seen);
                }
            }
            _ => {}
        }
    }
}
