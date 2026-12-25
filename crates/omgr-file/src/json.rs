//! JSON에서 행을 읽는다.
//!
//! `serde_json`의 값으로 모두 읽으면 숫자의 원본 글자가 사라지고 큰 배열을 두 벌 갖게 된다.
//! 필요한 배열만 앞에서부터 한 번 읽는다.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Arc;

use crate::error::{ErrorCode, FileError, Limits, Position, count, too_long};
use crate::table::{Cell, Row};

/// 받아들이는 중첩 깊이. 더 깊으면 `FILE_JSON_INVALID`이고 `detail`은 `depth`다.
const MAX_DEPTH: usize = 64;
/// `order.qty`처럼 이은 이름의 최대 바이트 수.
const MAX_NAME: usize = 1_024;
/// 검사할 때 알려 주는 배열 경로의 수와 깊이.
const MAX_PATHS: usize = 20;
const PATH_DEPTH: usize = 6;

pub(crate) struct Parsed {
    /// 객체 배열이거나 열 이름을 받았을 때의 머리글. 배열의 배열이면 `None`이다.
    pub(crate) headers: Option<Vec<String>>,
    pub(crate) rows: Vec<Row>,
    /// 셀 안에 JSON 글자로 남긴 배열의 수.
    pub(crate) nested: u32,
}

struct Parser<'a> {
    text: &'a str,
    at: usize,
}

fn broken(offset: usize) -> FileError {
    FileError::new(ErrorCode::JsonInvalid).at(Position::offset(offset))
}

impl<'a> Parser<'a> {
    fn new(text: &'a str) -> Self {
        Self { text, at: 0 }
    }

    /// 공백을 건너뛴 다음 바이트. 옮기지는 않는다.
    fn peek(&mut self) -> Option<u8> {
        let bytes = self.text.as_bytes();
        while matches!(bytes.get(self.at), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
        bytes.get(self.at).copied()
    }

    /// 여는 괄호 다음의 바이트.
    fn second(&self) -> Option<u8> {
        let mut inner = Self {
            text: self.text,
            at: self.at + 1,
        };
        inner.peek()
    }

    fn take(&mut self, wanted: u8) -> Result<(), FileError> {
        if self.peek() == Some(wanted) {
            self.at += 1;
            Ok(())
        } else {
            Err(broken(self.at))
        }
    }

    /// 배열이나 객체의 다음 항목이 있으면 `true`. 닫는 괄호까지 읽는다.
    fn more(&mut self, first: &mut bool, close: u8) -> Result<bool, FileError> {
        if self.peek() == Some(close) {
            self.at += 1;
            return Ok(false);
        }
        if !std::mem::replace(first, false) {
            self.take(b',')?;
        }
        Ok(true)
    }

    fn string(&mut self) -> Result<Cow<'a, str>, FileError> {
        self.take(b'"')?;
        let bytes = self.text.as_bytes();
        let mut start = self.at;
        let mut joined = String::new();
        loop {
            match bytes.get(self.at) {
                None | Some(0..=0x1F) => return Err(broken(self.at)),
                Some(b'"') => {
                    let last = &self.text[start..self.at];
                    self.at += 1;
                    if joined.is_empty() {
                        return Ok(Cow::Borrowed(last));
                    }
                    joined.push_str(last);
                    return Ok(Cow::Owned(joined));
                }
                Some(b'\\') => {
                    joined.push_str(&self.text[start..self.at]);
                    self.at += 1;
                    let letter = match bytes.get(self.at) {
                        Some(b'n') => '\n',
                        Some(b't') => '\t',
                        Some(b'r') => '\r',
                        Some(b'b') => '\u{8}',
                        Some(b'f') => '\u{c}',
                        Some(letter @ (b'"' | b'\\' | b'/')) => char::from(*letter),
                        Some(b'u') => self.unicode()?,
                        _ => return Err(broken(self.at)),
                    };
                    joined.push(letter);
                    self.at += 1;
                    start = self.at;
                    // 빈 이스케이프 결과와 구분할 필요가 없도록 글자가 이미 하나 이상 들어 있다.
                }
                Some(_) => self.at += 1,
            }
        }
    }

    /// `u` 자리에서 시작해 마지막 16진수 자리에서 끝난다. 짝이 없는 대리 문자는 U+FFFD로 바꾼다.
    fn unicode(&mut self) -> Result<char, FileError> {
        let hex = |at: usize| {
            self.text
                .as_bytes()
                .get(at..at + 4)
                .filter(|digits| digits.iter().all(u8::is_ascii_hexdigit))
                .and_then(|digits| std::str::from_utf8(digits).ok())
                .and_then(|digits| u32::from_str_radix(digits, 16).ok())
        };
        let high = hex(self.at + 1).ok_or_else(|| broken(self.at))?;
        let mut used = 4;
        let mut code = high;
        if (0xD800..0xDC00).contains(&high)
            && self.text.as_bytes().get(self.at + 5..self.at + 7) == Some(b"\\u")
            && let Some(low) = hex(self.at + 7).filter(|low| (0xDC00..0xE000).contains(low))
        {
            code = 0x10000 + ((high - 0xD800) << 10) + (low - 0xDC00);
            used = 10;
        }
        self.at += used;
        Ok(char::from_u32(code).unwrap_or(char::REPLACEMENT_CHARACTER))
    }

    fn number(&mut self) -> Result<&'a str, FileError> {
        let start = self.at;
        let bytes = self.text.as_bytes();
        let digits = |at: &mut usize| {
            let from = *at;
            while bytes.get(*at).is_some_and(u8::is_ascii_digit) {
                *at += 1;
            }
            *at > from
        };
        if bytes.get(self.at) == Some(&b'-') {
            self.at += 1;
        }
        let zero = bytes.get(self.at) == Some(&b'0');
        let whole = self.at;
        let mut good = digits(&mut self.at) && !(zero && self.at - whole > 1);
        if bytes.get(self.at) == Some(&b'.') {
            self.at += 1;
            good &= digits(&mut self.at);
        }
        if matches!(bytes.get(self.at), Some(b'e' | b'E')) {
            self.at += 1;
            if matches!(bytes.get(self.at), Some(b'+' | b'-')) {
                self.at += 1;
            }
            good &= digits(&mut self.at);
        }
        if good {
            Ok(&self.text[start..self.at])
        } else {
            Err(broken(start))
        }
    }

    fn word(&mut self, word: &str) -> Result<(), FileError> {
        if self.text.as_bytes()[self.at..].starts_with(word.as_bytes()) {
            self.at += word.len();
            Ok(())
        } else {
            Err(broken(self.at))
        }
    }

    /// 값 하나를 읽지 않고 지난다. 문법은 확인한다.
    fn skip(&mut self, depth: usize) -> Result<(), FileError> {
        if depth > MAX_DEPTH {
            return Err(broken(self.at).detail("depth"));
        }
        match self.peek() {
            Some(b'{') => {
                self.at += 1;
                let mut first = true;
                while self.more(&mut first, b'}')? {
                    self.string()?;
                    self.take(b':')?;
                    self.skip(depth + 1)?;
                }
                Ok(())
            }
            Some(b'[') => {
                self.at += 1;
                let mut first = true;
                while self.more(&mut first, b']')? {
                    self.skip(depth + 1)?;
                }
                Ok(())
            }
            Some(b'"') => self.string().map(drop),
            Some(b't') => self.word("true"),
            Some(b'f') => self.word("false"),
            Some(b'n') => self.word("null"),
            Some(_) => self.number().map(drop),
            None => Err(broken(self.at)),
        }
    }

    /// 객체가 아닌 값을 셀로 읽는다. 배열은 JSON 글자로 남긴다.
    fn cell(&mut self, depth: usize, limits: &Limits, nested: &mut u32) -> Result<Cell, FileError> {
        let start = self.at;
        let cell = match self.peek() {
            Some(b'"') => Cell::text(&self.string()?),
            Some(b't') => {
                self.word("true")?;
                Cell::Bool { value: true }
            }
            Some(b'f') => {
                self.word("false")?;
                Cell::Bool { value: false }
            }
            Some(b'n') => {
                self.word("null")?;
                Cell::Null
            }
            Some(b'[' | b'{') => {
                let start = self.at;
                self.skip(depth)?;
                *nested = nested.saturating_add(1);
                Cell::text(&self.text[start..self.at])
            }
            Some(_) => {
                let raw = self.number()?;
                match raw.parse::<f64>() {
                    Ok(value) if value.is_finite() => Cell::Number {
                        value,
                        raw: Arc::from(raw),
                    },
                    // 배정밀도로 나타낼 수 없는 큰 수는 글자로 둔다.
                    _ => Cell::text(raw),
                }
            }
            None => return Err(broken(self.at)),
        };
        // 원본의 길이가 한도보다 짧으면 셀의 글자도 짧다.
        if self.at - start > limits.text {
            let text = match &cell {
                Cell::Text { value } => value,
                Cell::Number { raw, .. } => raw,
                _ => return Ok(cell),
            };
            if too_long(text, limits.text) {
                return Err(FileError::limit("text").at(Position::offset(start)));
            }
        }
        Ok(cell)
    }

    /// `data.rows`의 값 앞까지 간다. 들어간 객체의 수를 돌려준다.
    fn find(&mut self, path: &str) -> Result<usize, FileError> {
        let missing = |parser: &Self| broken(parser.at).detail("path");
        let mut entered = 0;
        'part: for (depth, part) in path.split('.').filter(|part| !part.is_empty()).enumerate() {
            if self.peek() != Some(b'{') {
                return Err(missing(self));
            }
            self.at += 1;
            let mut first = true;
            while self.more(&mut first, b'}')? {
                let key = self.string()?;
                self.take(b':')?;
                if key == part {
                    entered = depth + 1;
                    continue 'part;
                }
                self.skip(depth + 1)?;
            }
            return Err(missing(self));
        }
        Ok(entered)
    }

    /// 찾은 값의 뒤를 문서 끝까지 확인한다. 중간에 잘린 파일의 앞부분만 받아들이지 않게 한다.
    fn finish(&mut self, entered: usize) -> Result<(), FileError> {
        for depth in (1..=entered).rev() {
            while self.more(&mut false, b'}')? {
                self.string()?;
                self.take(b':')?;
                self.skip(depth)?;
            }
        }
        match self.peek() {
            None => Ok(()),
            Some(_) => Err(broken(self.at)),
        }
    }
}

/// 문서 전체의 문법이 맞는지.
pub(crate) fn is_json(text: &str) -> bool {
    let mut parser = Parser::new(text);
    parser.skip(0).is_ok() && parser.peek().is_none()
}

/// 한 줄에 객체가 하나씩 있는지. 문서 하나로 읽히면 아니다. 앞의 몇 줄만 본다.
pub(crate) fn is_lines(text: &str) -> bool {
    let lines = || text.lines().filter(|line| !line.trim().is_empty());
    lines().nth(1).is_some()
        && lines()
            .take(3)
            .all(|line| line.trim_start().starts_with('{') && is_json(line))
}

/// JSON Lines를 배열 하나로 잇는다. 줄마다 따로 확인하므로 틀린 줄의 번호를 알려 준다.
pub(crate) fn joined(text: &str) -> Result<String, FileError> {
    let mut output = String::with_capacity(text.len() + 2);
    output.push('[');
    for (at, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let mut parser = Parser::new(line);
        if parser.skip(0).is_err() || parser.peek().is_some() {
            return Err(FileError::new(ErrorCode::JsonInvalid).at(Position {
                row: Some(count(at) + 1),
                ..Position::default()
            }));
        }
        if output.len() > 1 {
            output.push(',');
        }
        output.push_str(line);
    }
    output.push(']');
    Ok(output)
}

/// 최상위가 객체이거나 객체나 배열을 담은 배열인지. 문법이 맞는 문서를 받는다.
pub(crate) fn has_rows(text: &str) -> bool {
    let mut parser = Parser::new(text);
    if parser.peek() != Some(b'[') {
        return parser.peek() == Some(b'{');
    }
    parser.at += 1;
    let mut first = true;
    while matches!(parser.more(&mut first, b']'), Ok(true)) {
        if matches!(parser.peek(), Some(b'{' | b'[')) {
            return true;
        }
        if parser.skip(1).is_err() {
            break;
        }
    }
    false
}

/// 배열이 있는 경로. 문서 자체가 배열이면 빈 글자다. 화면이 고를 거리를 준다.
pub(crate) fn array_paths(text: &str) -> Vec<String> {
    fn walk(
        parser: &mut Parser<'_>,
        path: &str,
        depth: usize,
        found: &mut Vec<String>,
    ) -> Result<(), FileError> {
        match parser.peek() {
            Some(b'[') => {
                found.push(path.to_owned());
                parser.skip(depth)
            }
            Some(b'{') if depth < PATH_DEPTH => {
                parser.at += 1;
                let mut first = true;
                while found.len() < MAX_PATHS && parser.more(&mut first, b'}')? {
                    let key = parser.string()?;
                    parser.take(b':')?;
                    // 점이 든 키는 경로로 가리킬 수 없다.
                    if key.contains('.') || key.is_empty() || path.len() + key.len() > MAX_NAME {
                        parser.skip(depth + 1)?;
                        continue;
                    }
                    let next = if path.is_empty() {
                        key.into_owned()
                    } else {
                        format!("{path}.{key}")
                    };
                    walk(parser, &next, depth + 1, found)?;
                }
                Ok(())
            }
            _ => parser.skip(depth),
        }
    }
    let mut found = Vec::new();
    // 문법 오류는 읽을 때 알린다. 여기서는 그 앞까지 찾은 경로만 준다.
    let _ = walk(&mut Parser::new(text), "", 0, &mut found);
    // 열의 정의를 함께 담은 문서에서는 `columns`보다 자료를 먼저 권한다.
    if found.first().is_some_and(|path| path == "columns")
        && let Some(at) = found.iter().position(|path| path == "rows")
    {
        found.swap(0, at);
    }
    found
}

/// 자리에서 이름을 잇는 바이트. UTF-8에 나오지 않으므로 점이 든 키 `order.qty`와 중첩한 `order`의 `qty`가
/// 섞이지 않는다.
const JOINT: u8 = 0xFF;

/// 객체 배열의 열. 처음 나온 순서로 모은다.
#[derive(Default)]
struct Columns {
    paths: Vec<Arc<[u8]>>,
    index: HashMap<Arc<[u8]>, usize>,
}

impl Columns {
    /// 화면에 쓰는 이름. 자리가 달라도 같을 수 있으며 표를 만들 때 겹친 머리글로 구분한다.
    fn names(&self) -> Vec<String> {
        self.paths
            .iter()
            .map(|path| {
                path.split(|byte| *byte == JOINT)
                    .map(String::from_utf8_lossy)
                    .collect::<Vec<_>>()
                    .join(".")
            })
            .collect()
    }
}

struct RowReader<'l> {
    columns: Columns,
    limits: &'l Limits,
    nested: u32,
    /// 지금 읽는 자리까지 [`JOINT`]로 이은 이름.
    path: Vec<u8>,
    cells: Vec<Cell>,
    /// 바로 앞에 쓴 열. 행마다 키의 순서가 같으면 이름을 찾지 않아도 된다.
    last: usize,
    /// 하위 행이 든 배열의 이름과, 지금 행에서 찾은 자리.
    children: Option<&'l str>,
    below: Option<usize>,
}

/// 같은 이름의 열이 있어 `children (2)`처럼 번호를 붙여 적은 것도 하위 행이다.
fn is_children(key: &str, name: &str) -> bool {
    key.strip_prefix(name).is_some_and(|rest| {
        rest.is_empty()
            || rest
                .strip_prefix(" (")
                .and_then(|rest| rest.strip_suffix(')'))
                .is_some_and(|number| number.parse::<u32>().is_ok())
    })
}

impl RowReader<'_> {
    fn object(&mut self, parser: &mut Parser<'_>, depth: usize) -> Result<(), FileError> {
        if depth > MAX_DEPTH {
            return Err(broken(parser.at).detail("depth"));
        }
        parser.take(b'{')?;
        let mut first = true;
        while parser.more(&mut first, b'}')? {
            let start = parser.at;
            let key = parser.string()?;
            parser.take(b':')?;
            if depth == 1
                && self.below.is_none()
                && self.children.is_some_and(|name| is_children(&key, name))
                && parser.peek() == Some(b'[')
                && matches!(parser.second(), Some(b'{' | b']'))
            {
                // 하위 행은 상위 행을 다 읽은 뒤에 읽는다.
                self.below = Some(parser.at);
                parser.skip(1)?;
                continue;
            }
            let length = self.path.len();
            if length + key.len() >= MAX_NAME {
                return Err(FileError::limit("text").at(Position::offset(start)));
            }
            if depth > 1 {
                self.path.push(JOINT);
            }
            self.path.extend_from_slice(key.as_bytes());
            if parser.peek() == Some(b'{') {
                self.object(parser, depth + 1)?;
            } else {
                let cell = parser.cell(depth + 1, self.limits, &mut self.nested)?;
                let column = self.column()?;
                if self.cells.len() <= column {
                    self.cells.resize(column + 1, Cell::Missing);
                }
                // 같은 키가 둘이면 JavaScript와 같이 뒤의 값을 쓴다.
                self.cells[column] = cell;
            }
            self.path.truncate(length);
        }
        Ok(())
    }

    fn column(&mut self) -> Result<usize, FileError> {
        let next = self.last;
        if self
            .columns
            .paths
            .get(next)
            .is_some_and(|path| **path == *self.path)
        {
            self.last = next + 1;
            return Ok(next);
        }
        if let Some(index) = self.columns.index.get(self.path.as_slice()) {
            self.last = index + 1;
            return Ok(*index);
        }
        let index = self.columns.paths.len();
        if index >= self.limits.columns {
            return Err(FileError::limit("columns"));
        }
        let path: Arc<[u8]> = Arc::from(self.path.as_slice());
        self.columns.paths.push(path.clone());
        self.columns.index.insert(path, index);
        self.last = index + 1;
        Ok(index)
    }
}

pub(crate) fn parse(
    text: &str,
    path: &str,
    keys: Option<&[String]>,
    children: Option<&str>,
    limits: &Limits,
) -> Result<Parsed, FileError> {
    let mut parser = Parser::new(text);
    let entered = parser.find(path)?;
    if parser.peek() != Some(b'[') {
        // 문법이 틀린 것과 배열이 없는 것을 구분한다.
        let at = parser.at;
        parser.skip(0)?;
        return Err(broken(at).detail("path"));
    }
    parser.at += 1;
    let mut reader = RowReader {
        columns: Columns::default(),
        limits,
        nested: 0,
        path: Vec::new(),
        cells: Vec::new(),
        last: 0,
        children,
        below: None,
    };
    let mut rows: Vec<Row> = Vec::new();
    let mut arrays = None;
    let mut total = 0_usize;
    let mut first = true;
    while parser.more(&mut first, b']')? {
        let number = count(rows.len()).saturating_add(1);
        if rows.len() > limits.rows {
            return Err(FileError::limit("rows"));
        }
        let is_array = match parser.peek() {
            Some(b'{') => false,
            Some(b'[') => true,
            _ => {
                parser.skip(1)?;
                return Err(broken(parser.at).detail("row"));
            }
        };
        // 객체와 배열을 섞으면 열을 맞출 수 없다.
        if *arrays.get_or_insert(is_array) != is_array {
            return Err(broken(parser.at).detail("row"));
        }
        if is_array {
            parser.at += 1;
            let mut first = true;
            while parser.more(&mut first, b']')? {
                if reader.cells.len() >= limits.columns {
                    return Err(FileError::limit("columns"));
                }
                let cell = parser.cell(2, limits, &mut reader.nested)?;
                reader.cells.push(cell);
            }
        } else {
            reader.last = 0;
            reader.object(&mut parser, 1)?;
        }
        total += reader.cells.len();
        if total > limits.cells {
            return Err(FileError::limit("cells"));
        }
        let width = reader.cells.len();
        rows.push(Row {
            number,
            cells: std::mem::replace(&mut reader.cells, Vec::with_capacity(width)),
        });
        // 이어 읽을 배열의 자리와 단계. 뒤의 것이 더 깊다.
        let mut waiting: Vec<(usize, bool)> = reader
            .below
            .take()
            .map(|at| (at + 1, true))
            .into_iter()
            .collect();
        while let Some((at, mut first)) = waiting.pop() {
            let mut inner = Parser { text, at };
            if !inner.more(&mut first, b']')? {
                continue;
            }
            if waiting.len() >= MAX_DEPTH {
                return Err(broken(inner.at).detail("depth"));
            }
            if rows.len() > limits.rows {
                return Err(FileError::limit("rows"));
            }
            if inner.peek() != Some(b'{') {
                return Err(broken(inner.at).detail("row"));
            }
            reader.last = 0;
            reader.object(&mut inner, 1)?;
            total += reader.cells.len();
            if total > limits.cells {
                return Err(FileError::limit("cells"));
            }
            rows.push(Row {
                number: count(rows.len()).saturating_add(1),
                cells: std::mem::take(&mut reader.cells),
            });
            waiting.push((inner.at, false));
            waiting.extend(reader.below.take().map(|at| (at + 1, true)));
        }
    }
    parser.finish(entered)?;
    let headers = if arrays == Some(true) {
        keys.map(<[String]>::to_vec)
    } else {
        Some(reader.columns.names())
    };
    Ok(Parsed {
        headers,
        rows,
        nested: reader.nested,
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    fn read(text: &str, path: &str) -> Result<Parsed, FileError> {
        parse(text, path, None, None, &Limits::default())
    }

    #[test]
    fn ac383_reads_numbered_children() {
        let text = r#"[{"children":"셋","children (2)":[{"children":"없음"}]}]"#;
        let parsed = parse(text, "", None, Some("children"), &Limits::default()).unwrap();
        assert_eq!(parsed.rows.len(), 2);
        assert_eq!(parsed.headers.unwrap(), ["children"]);
    }

    #[test]
    fn ac383_reads_children_after_their_parent() {
        let text = r#"[{"code":"001","children":[{"code":"002","children":[{"code":"003"}],"qty":2},{"code":"004","children":[]}],"qty":1},{"code":"005","children":[1]}]"#;
        let parsed = parse(text, "", None, Some("children"), &Limits::default()).unwrap();
        let codes: Vec<String> = parsed
            .rows
            .iter()
            .map(|row| match &row.cells[0] {
                Cell::Text { value } => value.to_string(),
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(codes, ["001", "002", "003", "004", "005"]);
        assert_eq!(
            parsed.rows.iter().map(|row| row.number).collect::<Vec<_>>(),
            [1, 2, 3, 4, 5]
        );
        // 객체가 아닌 배열은 하위 행이 아니므로 셀에 남긴다.
        assert_eq!(parsed.headers.unwrap(), ["code", "qty", "children"]);
        assert_eq!(parsed.nested, 1);
    }

    #[test]
    fn collects_keys_in_order() {
        let parsed = read(
            r#"[{"code":"0012","order":{"qty":3}},{"memo":"가\n나","code":"\ud83d\ude00","tags":["a",{"b":1}]}]"#,
            "",
        )
        .unwrap();
        assert_eq!(
            parsed.headers.unwrap(),
            ["code", "order.qty", "memo", "tags"]
        );
        assert_eq!(parsed.nested, 1);
        assert_eq!(parsed.rows[0].cells.len(), 2);
        assert_eq!(parsed.rows[1].cells[0], Cell::text("😀"));
        assert_eq!(parsed.rows[1].cells[1], Cell::Missing);
        assert_eq!(parsed.rows[1].cells[2], Cell::text("가\n나"));
        assert_eq!(parsed.rows[1].cells[3], Cell::text(r#"["a",{"b":1}]"#));
    }

    #[test]
    fn keeps_the_original_number() {
        let parsed = read(r#"[{"n":12345678901234567890.10,"big":1e999}]"#, "").unwrap();
        let Cell::Number { raw, .. } = &parsed.rows[0].cells[0] else {
            panic!("숫자여야 한다");
        };
        assert_eq!(&**raw, "12345678901234567890.10");
        assert_eq!(parsed.rows[0].cells[1], Cell::text("1e999"));
    }

    #[test]
    fn finds_the_path() {
        let text = r#"{"info":{"v":1},"data":{"rows":[{"qty":3}]}}"#;
        assert_eq!(read(text, "data.rows").unwrap().rows.len(), 1);
        assert_eq!(array_paths(text), ["data.rows"]);
        for path in ["", "data", "data.none", "info.v.x"] {
            let error = read(text, path).err().unwrap();
            assert_eq!(error.detail.as_deref(), Some("path"), "{path}");
        }
    }

    #[test]
    fn refuses_broken_or_deep_documents() {
        for text in [
            "",
            "[",
            "[{",
            "[{\"a\"}]",
            "[{\"a\":01}]",
            "[{\"a\":1,}]",
            "[{\"a\":1}] x",
            "[\"\\u12\"]",
            "[{\"a\":\"\\x\"}]",
            "[tru]",
            "[{\"a\":-}]",
            "[1]",
            "[{},[]]",
            "[{\"a\":\"\n\"}]",
        ] {
            assert_eq!(
                read(text, "").err().unwrap().code,
                ErrorCode::JsonInvalid,
                "{text}"
            );
        }
        let deep = format!("{}{}", "[".repeat(200_000), "]".repeat(200_000));
        assert_eq!(
            read(&deep, "").err().unwrap().detail.as_deref(),
            Some("depth")
        );
        let deep = format!("[{}1{}]", "{\"a\":".repeat(200_000), "}".repeat(200_000));
        assert_eq!(
            read(&deep, "").err().unwrap().detail.as_deref(),
            Some("depth")
        );
        assert!(!is_json(&deep));
    }
}
