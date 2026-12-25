//! 수식 글자를 읽어 참조를 행과 열에 묶는다.

use std::sync::Arc;

use crate::ast::{Cell, ColumnId, Expr, Fixed, Node, Notation, Operator, Reference, RowId, RowOf};
use crate::functions::Function;
use crate::layout::{Layout, letters_index};
use crate::limits::Limits;
use crate::token::{Span, Token, TokenKind, tokenize, unquote};
use crate::value::{ErrorCode, Value};

/// 읽을 수 없는 까닭.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ParseErrorKind {
    /// `=` 뒤에 아무것도 없다.
    Empty,
    TooLong {
        limit: usize,
    },
    TooDeep {
        limit: usize,
    },
    TooManyArguments {
        limit: usize,
    },
    /// 값이 올 자리다.
    MissingValue,
    /// 여기에 올 수 없는 글자다.
    Unexpected,
    /// 닫지 않은 괄호
    UnclosedParenthesis,
    /// 닫지 않은 따옴표나 대괄호
    UnclosedQuote,
    /// `^`와 `&`
    UnsupportedOperator,
    /// 인수가 모자라거나 많다. `most`가 없으면 끝이 없다.
    ArgumentCount {
        function: Function,
        least: usize,
        most: Option<usize>,
    },
    /// 여러 대상이 같은 이름을 쓴다. 후보는 열의 키다.
    Ambiguous {
        candidates: Vec<String>,
    },
    /// 떨어진 범위를 하나로 묶을 수 없다.
    UnevenRange,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParseError {
    pub kind: ParseErrorKind,
    /// 틀린 자리. 바이트 단위다.
    pub span: Span,
}

impl ParseError {
    fn new(kind: ParseErrorKind, span: Span) -> Self {
        Self { kind, span }
    }

    /// 이미 저장된 수식이 읽히지 않을 때 셀에 보일 오류.
    #[must_use]
    pub fn code(&self) -> ErrorCode {
        match self.kind {
            ParseErrorKind::TooLong { .. }
            | ParseErrorKind::TooDeep { .. }
            | ParseErrorKind::TooManyArguments { .. } => ErrorCode::Limit,
            ParseErrorKind::ArgumentCount { .. } => ErrorCode::Value,
            _ => ErrorCode::Name,
        }
    }
}

type Parsed<T> = Result<T, ParseError>;

/// 괄호와 부호까지 센 깊이의 끝. 함수의 한도를 크게 잡아도 호출이 쌓여 멈추지 않게 한다.
const MOST_NESTED: usize = 100;
/// 이어 적는 `%`의 끝.
const MOST_PERCENT: usize = 16;

/// 참조가 가리키는 대상. 수식을 저장할 때 글자와 함께 남기면 자리가 바뀐 뒤에도 같은 대상을 찾는다.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Target {
    Lost(ErrorCode),
    /// 현재 행의 열
    Current(ColumnId),
    Cell(Cell),
    Range {
        rows: Vec<RowId>,
        columns: Vec<ColumnId>,
    },
    Columns(Vec<ColumnId>),
}

pub(crate) struct Parser<'a> {
    text: &'a str,
    tokens: Vec<Token>,
    at: usize,
    layout: &'a Layout,
    limits: &'a Limits,
    /// 열 전체의 수식이면 주소의 1행이 현재 행이다.
    column_wide: bool,
    /// 저장해 둔 참조 대상. 있으면 이름과 주소를 지금 자리로 찾지 않는다.
    bound: Option<&'a [Target]>,
    /// 읽은 순서대로 적은 참조 대상
    targets: Vec<Target>,
    calls: usize,
    depth: usize,
}

/// `$A$1`을 나눈 것. 행이 없으면 열만 적은 것이다.
struct Address {
    column: usize,
    row: Option<usize>,
    fixed: Fixed,
}

fn read_address(text: &str) -> Option<Address> {
    let (fixed_column, rest) = text
        .strip_prefix('$')
        .map_or((false, text), |rest| (true, rest));
    let end = rest
        .find(|letter: char| !letter.is_ascii_alphabetic())
        .unwrap_or(rest.len());
    let column = letters_index(&rest[..end])?;
    let (fixed_row, digits) = rest[end..]
        .strip_prefix('$')
        .map_or((false, &rest[end..]), |digits| (true, digits));
    let row = if digits.is_empty() {
        if fixed_row {
            return None;
        }
        None
    } else {
        if !digits.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        Some(digits.parse::<usize>().ok()?.checked_sub(1)?)
    };
    Some(Address {
        column,
        row,
        fixed: Fixed {
            column: fixed_column,
            row: fixed_row,
        },
    })
}

/// 참조 하나의 끝. 범위를 만들 때 쓴다.
enum Corner {
    Cell {
        row: RowOf,
        column: ColumnId,
        fixed: Fixed,
    },
    /// 행이 없는 열. 홀로 쓰면 현재 행이다.
    Column {
        column: ColumnId,
        notation: Notation,
        fixed: bool,
    },
    Lost(ErrorCode),
}

impl<'a> Parser<'a> {
    pub(crate) fn new(text: &'a str, layout: &'a Layout, limits: &'a Limits) -> Self {
        Self {
            text,
            tokens: Vec::new(),
            at: 0,
            layout,
            limits,
            column_wide: false,
            bound: None,
            targets: Vec::new(),
            calls: 0,
            depth: 0,
        }
    }

    pub(crate) fn column_wide(mut self) -> Self {
        self.column_wide = true;
        self
    }

    pub(crate) fn bound(mut self, targets: Option<&'a [Target]>) -> Self {
        self.bound = targets;
        self
    }

    /// `=`로 시작하는 글자를 읽는다. `=`는 없어도 된다.
    pub(crate) fn read(self) -> Parsed<Node> {
        self.read_targets().map(|(node, _)| node)
    }

    /// 읽은 수식과, 적은 순서대로 참조 대상을 돌려준다.
    pub(crate) fn read_targets(mut self) -> Parsed<(Node, Vec<Target>)> {
        let limit = self.limits.length;
        if self.text.chars().take(limit + 1).count() > limit {
            return Err(ParseError::new(
                ParseErrorKind::TooLong { limit },
                self.text.len()..self.text.len(),
            ));
        }
        let start = self.text.len() - self.text.trim_start().len();
        let from = if self.text[start..].starts_with('=') {
            start + 1
        } else {
            start
        };
        self.tokens = tokenize(self.text, from);
        if self.tokens.is_empty() {
            return Err(self.error(ParseErrorKind::Empty));
        }
        let node = self.comparison()?;
        match self.peek() {
            None => Ok((node, self.targets)),
            Some(token) => Err(ParseError::new(self.unexpected(token), token.span.clone())),
        }
    }

    fn unexpected(&self, token: &Token) -> ParseErrorKind {
        match token.kind {
            TokenKind::Unclosed => ParseErrorKind::UnclosedQuote,
            TokenKind::Operator if matches!(self.slice(&token.span), "^" | "&") => {
                ParseErrorKind::UnsupportedOperator
            }
            _ => ParseErrorKind::Unexpected,
        }
    }

    fn slice(&self, span: &Span) -> &'a str {
        &self.text[span.clone()]
    }

    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.at)
    }

    fn peek_kind(&self) -> Option<TokenKind> {
        self.peek().map(|token| token.kind)
    }

    fn next(&mut self) -> Option<Token> {
        let token = self.tokens.get(self.at).cloned();
        self.at += usize::from(token.is_some());
        token
    }

    fn take(&mut self, kind: TokenKind) -> Option<Token> {
        if self.peek_kind() == Some(kind) {
            self.next()
        } else {
            None
        }
    }

    /// 지금 자리의 오류. 끝까지 읽었으면 글자의 끝이다.
    fn error(&self, kind: ParseErrorKind) -> ParseError {
        let end = self.text.len();
        let span = self.peek().map_or(end..end, |token| token.span.clone());
        ParseError::new(kind, span)
    }

    fn operator(&mut self, known: &[(&str, Operator)]) -> Option<Operator> {
        let token = self
            .peek()
            .filter(|token| token.kind == TokenKind::Operator)?;
        let text = self.slice(&token.span);
        let found = known.iter().find(|(name, _)| *name == text)?.1;
        self.at += 1;
        Some(found)
    }

    fn chain(
        &mut self,
        known: &[(&str, Operator)],
        next: impl Fn(&mut Self) -> Parsed<Node>,
    ) -> Parsed<Node> {
        let first = next(self)?;
        let mut rest = Vec::new();
        while let Some(operator) = self.operator(known) {
            rest.push((operator, next(self)?));
        }
        let Some((_, last)) = rest.last() else {
            return Ok(first);
        };
        let span = first.span.start..last.span.end;
        Ok(Node {
            expr: Expr::Chain(Box::new(first), rest),
            span,
        })
    }

    fn comparison(&mut self) -> Parsed<Node> {
        self.chain(
            &[
                ("=", Operator::Equal),
                ("<>", Operator::NotEqual),
                ("<", Operator::Less),
                ("<=", Operator::LessOrEqual),
                (">", Operator::Greater),
                (">=", Operator::GreaterOrEqual),
            ],
            Self::sum,
        )
    }

    fn sum(&mut self) -> Parsed<Node> {
        self.chain(
            &[("+", Operator::Add), ("-", Operator::Subtract)],
            Self::product,
        )
    }

    fn product(&mut self) -> Parsed<Node> {
        self.chain(
            &[("*", Operator::Multiply), ("/", Operator::Divide)],
            Self::signed,
        )
    }

    fn deeper<T>(&mut self, run: impl FnOnce(&mut Self) -> Parsed<T>) -> Parsed<T> {
        if self.depth >= MOST_NESTED {
            return Err(self.error(ParseErrorKind::TooDeep { limit: MOST_NESTED }));
        }
        self.depth += 1;
        let done = run(self);
        self.depth -= 1;
        done
    }

    fn signed(&mut self) -> Parsed<Node> {
        let start = self.peek().map(|token| token.span.start);
        let Some(sign) = self.operator(&[("-", Operator::Subtract), ("+", Operator::Add)]) else {
            return self.percent();
        };
        let inner = Box::new(self.deeper(Self::signed)?);
        let span = start.unwrap_or(inner.span.start)..inner.span.end;
        let expr = if sign == Operator::Subtract {
            Expr::Negate(inner)
        } else {
            Expr::Plus(inner)
        };
        Ok(Node { expr, span })
    }

    fn percent(&mut self) -> Parsed<Node> {
        let mut node = self.primary()?;
        let mut count = 0;
        while let Some(token) = self
            .peek()
            .filter(|token| token.kind == TokenKind::Operator && self.slice(&token.span) == "%")
        {
            let span = node.span.start..token.span.end;
            if count >= MOST_PERCENT {
                return Err(self.error(ParseErrorKind::TooDeep {
                    limit: MOST_PERCENT,
                }));
            }
            count += 1;
            self.at += 1;
            node = Node {
                expr: Expr::Percent(Box::new(node)),
                span,
            };
        }
        Ok(node)
    }

    fn primary(&mut self) -> Parsed<Node> {
        let Some(token) = self.next() else {
            return Err(self.error(ParseErrorKind::MissingValue));
        };
        let span = token.span.clone();
        let text = self.slice(&span);
        let expr = match token.kind {
            TokenKind::Number => {
                if text.parse::<f64>().is_ok_and(f64::is_finite) {
                    Expr::Number(text.into())
                } else {
                    Expr::Broken(text.into(), ErrorCode::Number)
                }
            }
            TokenKind::Text => Expr::Literal(Value::text(&unquote(text, '"'))),
            TokenKind::Error => {
                let code = ErrorCode::parse(text);
                Expr::Broken(text.into(), code)
            }
            TokenKind::Name if text.len() > 1 => Expr::Reference(Reference::Name(text[1..].into())),
            TokenKind::Open => return self.group(span),
            TokenKind::Word if self.peek_kind() == Some(TokenKind::Open) => {
                return self.call(span);
            }
            TokenKind::Word if self.peek_kind() == Some(TokenKind::Bang) => {
                self.at += 1;
                return Ok(self.linked(&span));
            }
            TokenKind::Word if text.eq_ignore_ascii_case("true") => {
                Expr::Literal(Value::Bool(true))
            }
            TokenKind::Word if text.eq_ignore_ascii_case("false") => {
                Expr::Literal(Value::Bool(false))
            }
            TokenKind::Word | TokenKind::Title => return self.reference(&token),
            _ => {
                let kind = match token.kind {
                    TokenKind::Close | TokenKind::Comma => ParseErrorKind::MissingValue,
                    TokenKind::Operator if !matches!(text, "^" | "&") => {
                        ParseErrorKind::MissingValue
                    }
                    _ => self.unexpected(&token),
                };
                return Err(ParseError::new(kind, span));
            }
        };
        Ok(Node { expr, span })
    }

    /// 연결한 다른 표의 열. 그 표를 정렬하면 `B2`가 다른 행이 되므로 주소는 받지 않는다.
    fn linked(&mut self, sheet: &Span) -> Node {
        let mut end = sheet.end + 1;
        let mut ends: Vec<Arc<str>> = Vec::new();
        let mut addressed = false;
        while let Some(token) = self
            .peek()
            .filter(|token| matches!(token.kind, TokenKind::Word | TokenKind::Title))
            .cloned()
        {
            end = token.span.end;
            self.at += 1;
            let text = self.slice(&token.span);
            ends.push(match token.kind {
                TokenKind::Title => unquote(text, ']').into(),
                _ => text.into(),
            });
            addressed |= token.kind == TokenKind::Word && read_address(text).is_some();
            if self.take(TokenKind::Colon).is_none() {
                break;
            }
        }
        let span = sheet.start..end;
        let text: Arc<str> = self.slice(&span).into();
        let expr = match ends.as_slice() {
            [from, rest @ ..] if !addressed && rest.len() < 2 => Expr::Linked {
                sheet: self.slice(sheet).into(),
                from: Arc::clone(from),
                to: Arc::clone(rest.first().unwrap_or(from)),
                text,
            },
            _ => Expr::Broken(text, ErrorCode::Reference),
        };
        Node { expr, span }
    }

    fn group(&mut self, open: Span) -> Parsed<Node> {
        let inner = self.deeper(Self::comparison)?;
        let mut parts = vec![inner];
        while self.take(TokenKind::Comma).is_some() {
            parts.push(self.deeper(Self::comparison)?);
        }
        let Some(close) = self.take(TokenKind::Close) else {
            return Err(self.unclosed(open));
        };
        let span = open.start..close.span.end;
        let expr = if parts.len() == 1 {
            Expr::Group(Box::new(parts.remove(0)))
        } else {
            union(&parts)
                .ok_or_else(|| ParseError::new(ParseErrorKind::UnevenRange, span.clone()))?
        };
        Ok(Node { expr, span })
    }

    /// 닫는 괄호가 올 자리에 다른 것이 있으면 그것을, 끝이면 연 괄호를 가리킨다.
    fn unclosed(&self, open: Span) -> ParseError {
        match self.peek() {
            Some(token) => ParseError::new(self.unexpected(token), token.span.clone()),
            None => ParseError::new(ParseErrorKind::UnclosedParenthesis, open),
        }
    }

    fn call(&mut self, name: Span) -> Parsed<Node> {
        let Some(open) = self.take(TokenKind::Open) else {
            return Err(self.error(ParseErrorKind::Unexpected));
        };
        if self.calls >= self.limits.depth {
            let limit = self.limits.depth;
            return Err(ParseError::new(ParseErrorKind::TooDeep { limit }, name));
        }
        self.calls += 1;
        let mut arguments = Vec::new();
        if self.peek_kind() != Some(TokenKind::Close) {
            loop {
                if arguments.len() >= self.limits.arguments {
                    let limit = self.limits.arguments;
                    return Err(self.error(ParseErrorKind::TooManyArguments { limit }));
                }
                arguments.push(self.deeper(Self::comparison)?);
                if self.take(TokenKind::Comma).is_none() {
                    break;
                }
            }
        }
        let Some(close) = self.take(TokenKind::Close) else {
            return Err(self.unclosed(open.span));
        };
        self.calls -= 1;
        let span = name.start..close.span.end;
        let Some(function) = Function::find(self.slice(&name)) else {
            return Ok(Node {
                expr: Expr::Broken(self.slice(&span).into(), ErrorCode::Name),
                span,
            });
        };
        let (least, most) = function.arity();
        if arguments.len() < least || most.is_some_and(|most| arguments.len() > most) {
            return Err(ParseError::new(
                ParseErrorKind::ArgumentCount {
                    function,
                    least,
                    most,
                },
                span,
            ));
        }
        Ok(Node {
            expr: Expr::Call(function, arguments),
            span,
        })
    }

    fn reference(&mut self, token: &Token) -> Parsed<Node> {
        let ranged = self.take(TokenKind::Colon).is_some();
        let end = if ranged {
            let end = self
                .peek()
                .filter(|token| matches!(token.kind, TokenKind::Word | TokenKind::Title))
                .cloned();
            let Some(end) = end else {
                return Err(self.error(ParseErrorKind::MissingValue));
            };
            self.at += 1;
            Some(end)
        } else {
            None
        };
        let span = token.span.start..end.as_ref().map_or(token.span.end, |end| end.span.end);
        let text = self.slice(&span);
        let expr = if let Some(target) = self.bound.and_then(|all| all.get(self.targets.len())) {
            self.restore(target, token, end.as_ref())
        } else {
            let first = self.corner(token, ranged)?;
            match end {
                None => single(first, text),
                Some(end) => {
                    let second = self.corner(&end, true)?;
                    self.range(first, second)
                        .map_or_else(|code| Expr::Broken(text.into(), code), Expr::Reference)
                }
            }
        };
        self.targets.push(target_of(&expr));
        Ok(Node { expr, span })
    }

    /// 저장해 둔 대상에 글자의 표기와 고정 표시를 입힌다.
    fn restore(&self, target: &Target, token: &Token, end: Option<&Token>) -> Expr {
        let read = |token: &Token| read_address(self.slice(&token.span));
        let from = read(token).map(|address| address.fixed).unwrap_or_default();
        let to = end.and_then(read).map_or(from, |address| address.fixed);
        // 행까지 적은 것과 `A:A`만 주소다. 홀로 적은 낱말은 열의 키다.
        let notation = if token.kind == TokenKind::Title {
            Notation::Title
        } else if read(token).is_some_and(|address| address.row.is_some() || end.is_some()) {
            Notation::Address
        } else {
            Notation::Key
        };
        let reference = match target {
            Target::Lost(code) => {
                let last = end.unwrap_or(token).span.end;
                return Expr::Broken(self.slice(&(token.span.start..last)).into(), code.clone());
            }
            Target::Current(column) => Reference::Cell {
                row: RowOf::Current,
                column: *column,
                notation,
                fixed: from,
            },
            Target::Cell(cell) => Reference::Cell {
                row: RowOf::At(cell.row),
                column: cell.column,
                notation: Notation::Address,
                fixed: from,
            },
            Target::Range { rows, columns } => Reference::Range {
                rows: rows.clone(),
                columns: columns.clone(),
                from,
                to,
            },
            Target::Columns(columns) => Reference::Columns {
                columns: columns.clone(),
                notation,
                from: from.column,
                to: to.column,
            },
        };
        Expr::Reference(reference)
    }

    fn corner(&self, token: &Token, ranged: bool) -> Parsed<Corner> {
        let text = self.slice(&token.span);
        let ambiguous = |ids: &[ColumnId], layout: &Layout| {
            let candidates = ids
                .iter()
                .map(|id| layout.columns[id.index()].key.to_string())
                .collect();
            ParseError::new(ParseErrorKind::Ambiguous { candidates }, token.span.clone())
        };
        if token.kind == TokenKind::Title {
            let title = unquote(text, ']');
            let found = self.layout.titled(&title);
            return match found.as_slice() {
                [column] => Ok(Corner::Column {
                    column: *column,
                    notation: Notation::Title,
                    fixed: false,
                }),
                [] => Ok(self.layout.live_column(&title).map_or(
                    Corner::Lost(ErrorCode::Name),
                    |column| Corner::Column {
                        column,
                        notation: Notation::Title,
                        fixed: false,
                    },
                )),
                many => Err(ambiguous(many, self.layout)),
            };
        }
        let key = self.layout.live_column(text);
        let address = read_address(text).filter(|address| ranged || address.row.is_some());
        let placed = address.as_ref().and_then(|address| {
            let column = *self.layout.column_order.get(address.column)?;
            // 행을 적었으면 그 행도 있어야 같은 이름의 주소로 본다.
            match address.row {
                Some(row) if self.layout.row_at(row).is_err() => None,
                _ => Some(column),
            }
        });
        match (key, address) {
            (Some(column), None) => Ok(Corner::Column {
                column,
                notation: Notation::Key,
                fixed: false,
            }),
            (Some(column), Some(_)) => match placed {
                Some(other) => Err(ambiguous(&[column, other], self.layout)),
                None => Ok(Corner::Column {
                    column,
                    notation: Notation::Key,
                    fixed: false,
                }),
            },
            (None, Some(address)) => Ok(self.address(&address)),
            (None, None) => Ok(Corner::Lost(ErrorCode::Name)),
        }
    }

    fn address(&self, address: &Address) -> Corner {
        let Some(column) = self.layout.column_order.get(address.column).copied() else {
            return Corner::Lost(ErrorCode::Reference);
        };
        let Some(place) = address.row else {
            return Corner::Column {
                column,
                notation: Notation::Address,
                fixed: address.fixed.column,
            };
        };
        // 열 전체의 식에서 `A1`은 그 행의 A열이다. 다른 행은 `$`로 고정해야 뜻이 하나다.
        let row = if self.column_wide && !address.fixed.row {
            (place == 0)
                .then_some(RowOf::Current)
                .ok_or(ErrorCode::Reference)
        } else {
            self.layout.row_at(place).map(RowOf::At)
        };
        row.map_or_else(Corner::Lost, |row| Corner::Cell {
            row,
            column,
            fixed: address.fixed,
        })
    }

    fn range(&self, first: Corner, second: Corner) -> Result<Reference, ErrorCode> {
        let columns = |one: ColumnId, other: ColumnId| -> Result<Vec<ColumnId>, ErrorCode> {
            let (one, other) = (
                self.layout.column_place(one),
                self.layout.column_place(other),
            );
            let (one, other) = (
                one.ok_or(ErrorCode::Reference)?,
                other.ok_or(ErrorCode::Reference)?,
            );
            Ok(self.layout.column_order[one.min(other)..=one.max(other)].to_vec())
        };
        match (first, second) {
            (Corner::Lost(code), _) | (_, Corner::Lost(code)) => Err(code),
            (
                Corner::Cell {
                    row: RowOf::At(top),
                    column: left,
                    fixed: from,
                },
                Corner::Cell {
                    row: RowOf::At(bottom),
                    column: right,
                    fixed: to,
                },
            ) => {
                let (top, bottom) = (self.layout.row_place(top), self.layout.row_place(bottom));
                let (top, bottom) = (
                    top.ok_or(ErrorCode::Reference)?,
                    bottom.ok_or(ErrorCode::Reference)?,
                );
                // 거꾸로 적었으면 고정한 표시도 끝을 따라간다.
                let (mut from, mut to) = (from, to);
                if top > bottom {
                    std::mem::swap(&mut from.row, &mut to.row);
                }
                if self.layout.column_place(left) > self.layout.column_place(right) {
                    std::mem::swap(&mut from.column, &mut to.column);
                }
                let (top, bottom) = (top.min(bottom), top.max(bottom));
                let rows: &[RowId] = &self.layout.row_order[top..=bottom];
                if self.layout.slot(bottom) - self.layout.slot(top) != bottom - top {
                    // 사이에 받지 않은 행이 있다.
                    return Err(ErrorCode::NotAvailable);
                }
                Ok(Reference::Range {
                    rows: rows.to_vec(),
                    columns: columns(left, right)?,
                    from,
                    to,
                })
            }
            (
                Corner::Column {
                    column: left,
                    notation,
                    fixed: from,
                },
                Corner::Column {
                    column: right,
                    notation: other,
                    fixed: to,
                },
            ) if (notation == Notation::Address) == (other == Notation::Address) => {
                let turned = self.layout.column_place(left) > self.layout.column_place(right);
                Ok(Reference::Columns {
                    columns: columns(left, right)?,
                    notation,
                    from: if turned { to } else { from },
                    to: if turned { from } else { to },
                })
            }
            _ => Err(ErrorCode::Reference),
        }
    }
}

fn single(corner: Corner, text: &str) -> Expr {
    match corner {
        Corner::Cell { row, column, fixed } => Expr::Reference(Reference::Cell {
            row,
            column,
            notation: Notation::Address,
            fixed,
        }),
        Corner::Column {
            column, notation, ..
        } => Expr::Reference(Reference::Cell {
            row: RowOf::Current,
            column,
            notation,
            fixed: Fixed::default(),
        }),
        Corner::Lost(code) => Expr::Broken(text.into(), code),
    }
}

fn target_of(expr: &Expr) -> Target {
    match expr {
        Expr::Reference(Reference::Cell {
            row: RowOf::Current,
            column,
            ..
        }) => Target::Current(*column),
        Expr::Reference(Reference::Cell {
            row: RowOf::At(row),
            column,
            ..
        }) => Target::Cell(Cell {
            row: *row,
            column: *column,
        }),
        Expr::Reference(Reference::Range { rows, columns, .. }) => Target::Range {
            rows: rows.clone(),
            columns: columns.clone(),
        },
        Expr::Reference(Reference::Columns { columns, .. }) => Target::Columns(columns.clone()),
        Expr::Broken(_, code) => Target::Lost(code.clone()),
        _ => Target::Lost(ErrorCode::Reference),
    }
}

/// `(A1:A3,A5)`처럼 떨어진 조각을 한 범위로 묶는다. 모두 모아 네모가 되지 않으면 `None`이다.
fn union(parts: &[Node]) -> Option<Expr> {
    if let Some(columns) = union_columns(parts) {
        return Some(columns);
    }
    let mut rows: Vec<RowId> = Vec::new();
    let mut columns: Vec<ColumnId> = Vec::new();
    let mut area = 0;
    let mut ends = Fixed::default();
    for (index, part) in parts.iter().enumerate() {
        let (part_rows, part_columns, fixed) = match &part.expr {
            Expr::Reference(Reference::Range {
                rows,
                columns,
                from,
                ..
            }) => (rows.clone(), columns.clone(), *from),
            Expr::Reference(Reference::Cell {
                row: RowOf::At(row),
                column,
                fixed,
                ..
            }) => (vec![*row], vec![*column], *fixed),
            _ => return None,
        };
        if index == 0 {
            ends = fixed;
        }
        area += part_rows.len() * part_columns.len();
        // 이어 적은 조각이 많아도 느려지지 않도록 모은 뒤에 한 번에 센다.
        rows.extend(part_rows);
        columns.extend(part_columns);
    }
    let mut seen = std::collections::HashSet::new();
    rows.retain(|row| seen.insert(*row));
    let mut seen = std::collections::HashSet::new();
    columns.retain(|column| seen.insert(*column));
    (area == rows.len() * columns.len()).then_some(Expr::Reference(Reference::Range {
        rows,
        columns,
        from: ends,
        to: ends,
    }))
}

/// `(A:A,C:C)`처럼 떨어진 전체 열. 조각이 모두 전체 열이 아니면 `None`이다.
fn union_columns(parts: &[Node]) -> Option<Expr> {
    let mut found: Vec<ColumnId> = Vec::new();
    let mut first = None;
    for part in parts {
        let Expr::Reference(Reference::Columns {
            columns,
            notation,
            from,
            ..
        }) = &part.expr
        else {
            return None;
        };
        first.get_or_insert((*notation, *from));
        for column in columns {
            if found.contains(column) {
                return None;
            }
            found.push(*column);
        }
    }
    let (notation, fixed) = first?;
    Some(Expr::Reference(Reference::Columns {
        columns: found,
        notation,
        from: fixed,
        to: fixed,
    }))
}
