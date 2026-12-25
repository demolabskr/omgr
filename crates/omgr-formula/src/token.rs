//! 수식 글자를 조각으로 나눈다. 틀린 글자도 조각으로 남겨 편집기가 끝까지 색을 입힐 수 있다.

use std::ops::Range;

/// 글자의 자리. 바이트 단위다.
pub type Span = Range<usize>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenKind {
    Number,
    Text,
    /// 함수, 열 키, 주소와 `TRUE`. `$`를 품을 수 있다.
    Word,
    /// `[수량]`
    Title,
    /// `@salesRange`
    Name,
    /// `#REF!`
    Error,
    Operator,
    Open,
    Close,
    Comma,
    Colon,
    /// `orders!A1`의 `!`
    Bang,
    /// 닫지 않은 따옴표나 대괄호
    Unclosed,
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Token {
    pub kind: TokenKind,
    pub span: Span,
}

fn is_word_start(letter: char) -> bool {
    letter.is_alphabetic() || letter == '_' || letter == '$'
}

fn is_word(letter: char) -> bool {
    letter.is_alphanumeric() || matches!(letter, '_' | '.' | '$')
}

/// 이 글자 그대로 열 키나 이름으로 적을 수 있는지 본다.
#[must_use]
pub fn is_plain_word(text: &str) -> bool {
    let mut letters = text.chars();
    letters
        .next()
        .is_some_and(|first| first.is_alphabetic() || first == '_')
        && letters.all(|letter| is_word(letter) && letter != '$')
}

fn take(text: &str, from: usize, keep: impl Fn(char) -> bool) -> usize {
    text[from..]
        .find(|letter| !keep(letter))
        .map_or(text.len(), |at| from + at)
}

/// 닫는 글자까지의 끝. 두 번 적은 닫는 글자는 글자 하나다.
fn quoted(text: &str, from: usize, close: char) -> Option<usize> {
    let mut at = from + 1;
    loop {
        let found = at + text[at..].find(close)?;
        let next = found + close.len_utf8();
        if !text[next..].starts_with(close) {
            return Some(next);
        }
        at = next + close.len_utf8();
    }
}

fn number(text: &str, from: usize) -> usize {
    let digit = |letter: char| letter.is_ascii_digit();
    let mut end = take(text, from, digit);
    if text[end..].starts_with('.') {
        end = take(text, end + 1, digit);
    }
    if text[end..].starts_with(['e', 'E']) {
        let sign = usize::from(text[end + 1..].starts_with(['+', '-']));
        let after = take(text, end + 1 + sign, digit);
        if after > end + 1 + sign {
            end = after;
        }
    }
    end
}

/// `from`부터 나눈다. 빈칸은 버린다.
#[must_use]
pub fn tokenize(text: &str, from: usize) -> Vec<Token> {
    let mut tokens = Vec::new();
    let mut at = from;
    while let Some(letter) = text[at..].chars().next() {
        if letter.is_whitespace() {
            at += letter.len_utf8();
            continue;
        }
        let rest = &text[at..];
        let (kind, end) = match letter {
            '0'..='9' => (TokenKind::Number, number(text, at)),
            '.' if rest[1..].starts_with(|next: char| next.is_ascii_digit()) => {
                (TokenKind::Number, number(text, at))
            }
            '"' => quoted(text, at, '"').map_or((TokenKind::Unclosed, text.len()), |end| {
                (TokenKind::Text, end)
            }),
            '[' => quoted(text, at, ']').map_or((TokenKind::Unclosed, text.len()), |end| {
                (TokenKind::Title, end)
            }),
            '@' => (TokenKind::Name, take(text, at + 1, is_word)),
            '#' => {
                let end = take(text, at + 1, |next| {
                    next.is_ascii_alphanumeric() || matches!(next, '/' | '_')
                });
                match text[end..].chars().next() {
                    Some(close @ ('!' | '?')) => (TokenKind::Error, end + close.len_utf8()),
                    // `#N/A`는 끝 글자가 없다.
                    _ if &text[at..end] == "#N/A" => (TokenKind::Error, end),
                    _ => (TokenKind::Unknown, end),
                }
            }
            '(' => (TokenKind::Open, at + 1),
            ')' => (TokenKind::Close, at + 1),
            ',' => (TokenKind::Comma, at + 1),
            ':' => (TokenKind::Colon, at + 1),
            '!' => (TokenKind::Bang, at + 1),
            '<' if rest.starts_with("<=") || rest.starts_with("<>") => {
                (TokenKind::Operator, at + 2)
            }
            '>' if rest.starts_with(">=") => (TokenKind::Operator, at + 2),
            '+' | '-' | '*' | '/' | '%' | '=' | '<' | '>' | '^' | '&' => {
                (TokenKind::Operator, at + 1)
            }
            _ if is_word_start(letter) => (TokenKind::Word, take(text, at, is_word)),
            _ => (TokenKind::Unknown, at + letter.len_utf8()),
        };
        tokens.push(Token {
            kind,
            span: at..end,
        });
        at = end;
    }
    tokens
}

/// 따옴표나 대괄호를 벗긴 글자.
#[must_use]
pub fn unquote(text: &str, close: char) -> String {
    let inner = &text[1..text.len() - close.len_utf8()];
    inner.replace(&format!("{close}{close}"), &close.to_string())
}
