//! 읽은 표와 머리글 처리.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::decimal::Decimal;
use crate::error::{ErrorCode, FileError, Limits, Position, count, too_long};
use crate::stamp::Stamp;

/// 파일에서 읽은 셀. 파일이 구분하는 만큼 그대로 구분한다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Cell {
    /// 항목이 없다. JSON의 없는 키와 CSV에서 칸이 모자란 행이다.
    #[default]
    Missing,
    Null,
    /// 글자. 빈칸은 길이가 0인 글자다.
    Text {
        value: Arc<str>,
    },
    /// 숫자와 원본 글자. XLSX는 되읽어 같은 값이 되는 가장 짧은 십진수를 원본으로 삼는다.
    Number {
        value: f64,
        raw: Arc<str>,
    },
    Bool {
        value: bool,
    },
    Date {
        value: Stamp,
    },
    /// `#N/A` 같은 오류값.
    Error {
        value: Arc<str>,
    },
    /// 저장된 결과가 없는 수식.
    Unresolved,
}

impl Cell {
    pub fn text(value: &str) -> Self {
        Self::Text {
            value: Arc::from(value),
        }
    }

    pub fn number(value: f64) -> Self {
        Self::Number {
            value,
            raw: Arc::from(crate::decimal::number_text(value)),
        }
    }

    /// 없거나 길이가 0인 글자. 공백과 `null`은 빈칸이 아니다.
    pub(crate) fn is_blank(&self) -> bool {
        match self {
            Self::Missing => true,
            Self::Text { value } => value.is_empty(),
            _ => false,
        }
    }

    /// 화면과 머리글에 쓰는 글자.
    pub(crate) fn label(&self) -> Arc<str> {
        match self {
            Self::Missing | Self::Null | Self::Unresolved => Arc::from(""),
            Self::Text { value } | Self::Error { value } => value.clone(),
            Self::Number { raw, .. } => raw.clone(),
            Self::Bool { value } => Arc::from(if *value { "true" } else { "false" }),
            Self::Date { value } => Arc::from(value.to_string()),
        }
    }

    fn trim(&mut self) {
        if let Self::Text { value } = self {
            let trimmed = value.trim();
            if trimmed.len() != value.len() {
                *value = Arc::from(trimmed);
            }
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Row {
    /// 원본의 행 번호. 1부터 센다. JSON은 배열의 순번이다.
    pub number: u32,
    /// 머리글보다 짧으면 나머지는 [`Cell::Missing`]이다.
    pub cells: Vec<Cell>,
}

impl Row {
    fn is_blank(&self) -> bool {
        self.cells.iter().all(Cell::is_blank)
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Table {
    /// 서로 다른 이름. 겹치면 `이름 (2)`, 비면 `열 3`이다.
    pub headers: Vec<String>,
    pub rows: Vec<Row>,
    /// 숫자로 적힌 엑셀 날짜의 기준이 1904년인지.
    #[serde(default)]
    pub date1904: bool,
}

/// 머리글의 자리. 행은 1부터 센다.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Header {
    pub row: u32,
    #[serde(default = "one")]
    pub rows: u32,
}

fn one() -> u32 {
    1
}

/// 머리글의 이름 하나를 잇는 최대 행 수. 거대한 `rows`로 셀을 되풀이해 읽지 못하게 한다.
const MAX_HEADER_ROWS: u32 = 20;
/// 머리글을 추측할 때 보는 행의 수.
const GUESS: usize = 20;

/// 왼쪽 위와 오른쪽 아래. 행은 1부터 센 번호, 열은 0부터 센 순번이다.
pub(crate) type Area = ((u32, usize), (u32, usize));

/// 형식마다 읽은 결과. 아직 머리글과 자료를 나누지 않았다.
#[derive(Default)]
pub(crate) struct Grid {
    /// 번호가 커지는 순서다. 번호가 비어 있으면 그 행에는 셀이 없다.
    pub(crate) rows: Vec<Row>,
    /// 뺄 행의 번호.
    pub(crate) hidden_rows: BTreeSet<u32>,
    /// 뺄 열의 순번.
    pub(crate) hidden_columns: BTreeSet<usize>,
    /// 머리글에 쓸 병합 범위.
    pub(crate) merged: Vec<Area>,
    /// 모자란 칸이 빈칸인지. XLSX는 빈칸을 파일에 적지 않는다.
    pub(crate) sparse: bool,
    /// 이미 아는 열 이름. JSON의 키다. 머리글 행이 없을 때만 쓴다.
    pub(crate) names: Vec<String>,
    pub(crate) date1904: bool,
}

pub(crate) struct Shape<'a> {
    /// `None`이면 추측한다.
    pub(crate) header: Option<Option<Header>>,
    pub(crate) drop_empty: bool,
    pub(crate) trim: bool,
    pub(crate) limits: &'a Limits,
}

pub(crate) struct Shaped {
    pub(crate) table: Table,
    pub(crate) header: Option<Header>,
    pub(crate) sure: bool,
    pub(crate) duplicates: Vec<String>,
    pub(crate) hidden_rows: u32,
    pub(crate) hidden_columns: u32,
}

impl Grid {
    /// 머리글을 정하고 자료만 남긴다.
    pub(crate) fn shape(mut self, shape: &Shape<'_>) -> Result<Shaped, FileError> {
        let limits = shape.limits;
        if shape.trim {
            for row in &mut self.rows {
                row.cells.iter_mut().for_each(Cell::trim);
            }
        }
        while self.rows.last().is_some_and(Row::is_blank) {
            self.rows.pop();
        }
        let (header, sure) = match shape.header {
            Some(Some(header))
                if header.row == 0 || header.rows == 0 || header.rows > MAX_HEADER_ROWS =>
            {
                return Err(FileError::option("header"));
            }
            Some(header) => (header, true),
            None => self.guess_header(),
        };
        let names = match header {
            Some(header) => self.header_names(header),
            None => std::mem::take(&mut self.names),
        };
        let end = header.map_or(0, |header| header.row.saturating_add(header.rows - 1));
        let first = self.rows.partition_point(|row| row.number <= end);
        let mut body = self.rows.split_off(first);
        drop(self.rows);

        let before = body.len();
        if !self.hidden_rows.is_empty() {
            body.retain(|row| !self.hidden_rows.contains(&row.number));
        }
        let hidden_rows = count(before - body.len());
        if !self.hidden_columns.is_empty() {
            // 뺄 열에만 값이 있는 행은 셀을 적지 않은 빈 행과 같다.
            for row in &mut body {
                let shown = |(index, cell): (usize, &Cell)| {
                    *cell != Cell::Missing && !self.hidden_columns.contains(&index)
                };
                if !row.cells.iter().enumerate().any(shown) {
                    row.cells.clear();
                }
            }
        }
        let is_blank = |row: &Row| {
            row.cells
                .iter()
                .enumerate()
                .all(|(index, cell)| cell.is_blank() || self.hidden_columns.contains(&index))
        };
        if shape.drop_empty {
            body.retain(|row| !is_blank(row));
        }
        while body.last().is_some_and(is_blank) {
            body.pop();
        }
        let Some(last) = body.last().map(|row| row.number) else {
            return Err(FileError::new(ErrorCode::Empty));
        };
        if !shape.drop_empty {
            // 만들기 전에 센다. 마지막 행에만 값이 있는 시트가 백만 행을 만들지 못하게 한다.
            let hidden = self.hidden_rows.range(end.saturating_add(1)..=last).count();
            if (last - end) as usize - hidden > limits.rows {
                return Err(FileError::limit("rows"));
            }
            body = fill_gaps(body, end, last, &self.hidden_rows);
        }
        if body.len() > limits.rows {
            return Err(FileError::limit("rows"));
        }

        // 머리글도 값도 없는 끝의 열은 뺀다.
        let named = names
            .iter()
            .rposition(|name| !name.is_empty())
            .map_or(0, |at| at + 1);
        let width = body
            .iter()
            .filter_map(|row| row.cells.iter().rposition(|cell| !cell.is_blank()))
            .max()
            .map_or(named, |at| named.max(at + 1));
        if width > limits.columns {
            return Err(FileError::limit("columns"));
        }
        let mut total = 0_usize;
        let blank = Cell::text("");
        for row in &mut body {
            row.cells.truncate(width);
            if self.sparse && !row.cells.is_empty() {
                row.cells.resize(width, blank.clone());
                for cell in &mut row.cells {
                    if *cell == Cell::Missing {
                        *cell = blank.clone();
                    }
                }
            }
            total += row.cells.len();
            if total > limits.cells {
                return Err(FileError::limit("cells"));
            }
        }
        let mut names: Vec<(usize, String)> = (0..width)
            .map(|index| (index, names.get(index).cloned().unwrap_or_default()))
            .collect();
        self.hidden_columns.retain(|index| *index < width);
        if !self.hidden_columns.is_empty() {
            names.retain(|(index, _)| !self.hidden_columns.contains(index));
            for row in &mut body {
                let mut index = 0;
                row.cells.retain(|_| {
                    index += 1;
                    !self.hidden_columns.contains(&(index - 1))
                });
            }
        }
        let (headers, duplicates) = unique_names(names);
        Ok(Shaped {
            table: Table {
                headers,
                rows: body,
                date1904: self.date1904,
            },
            header,
            sure,
            duplicates,
            hidden_rows,
            hidden_columns: count(self.hidden_columns.len()),
        })
    }

    /// 앞의 행에서 머리글을 고른다. 가장 넓은 행의 절반 넘게 차 있고 모두 숫자가 아닌 글자이며
    /// 서로 다른 첫 행이면 분명하다고 본다. 표 위의 제목은 칸이 적어 걸러진다.
    fn guess_header(&self) -> (Option<Header>, bool) {
        let rows: Vec<&Row> = self
            .rows
            .iter()
            .filter(|row| !row.is_blank() && !self.hidden_rows.contains(&row.number))
            .take(GUESS)
            .collect();
        let filled = |row: &Row| row.cells.iter().filter(|cell| !cell.is_blank()).count();
        let widest = rows.iter().map(|row| filled(row)).max().unwrap_or(0);
        let wide = |row: &&&Row| filled(row) * 2 > widest;
        let word = |cell: &Cell| match cell {
            Cell::Text { value } => {
                let value = value.trim();
                !value.is_empty()
                    && Decimal::parse(&value.replace(',', "")).is_none()
                    && Stamp::parse(value, None).is_err()
            }
            _ => false,
        };
        let header = |row: &Row| {
            Some(Header {
                row: row.number,
                rows: 1,
            })
        };
        let clear = rows.iter().filter(wide).find(|row| {
            let mut seen = HashSet::new();
            row.cells
                .iter()
                .filter(|cell| !cell.is_blank())
                .all(|cell| word(cell) && seen.insert(cell.label()))
        });
        let Some(first) = rows.iter().find(wide) else {
            return (None, false);
        };
        if let Some(clear) = clear {
            // 자료가 모두 글자면 첫 행이 머리글인지 자료인지 알 수 없지만 첫 행이면 머리글로 본다.
            // 넓은 행을 건너뛰었으면 자료를 버리게 되므로 확인을 받는다.
            return (header(clear), clear.number == first.number);
        }
        let words = first.cells.iter().filter(|cell| word(cell)).count();
        if words * 2 > filled(first) {
            (header(first), false)
        } else {
            (None, false)
        }
    }

    /// 여러 행의 이름을 ` / `로 잇는다. 가로로 병합한 윗줄은 아래 열마다 되풀이하고,
    /// 세로로 병합해 같은 이름이 이어지면 한 번만 쓴다. 값을 읽는 병합 옵션과는 관계가 없다.
    fn header_names(&self, header: Header) -> Vec<String> {
        let end = header.row.saturating_add(header.rows - 1);
        let first = self.rows.partition_point(|row| row.number < header.row);
        let rows = &self.rows[first
            ..self
                .rows
                .partition_point(|row| row.number <= end)
                .max(first)];
        let mut width = rows.iter().map(|row| row.cells.len()).max().unwrap_or(0);
        let merged: Vec<_> = self
            .merged
            .iter()
            .filter(|(from, to)| from.0 >= header.row && from.0 <= end && to.0 >= from.0)
            .collect();
        for (_, to) in &merged {
            // 표보다 넓게 병합한 제목이 열을 늘리지 않게 자료의 너비까지만 본다.
            let widest = self
                .rows
                .iter()
                .map(|row| row.cells.len())
                .max()
                .unwrap_or(0);
            width = width.max((to.1 + 1).min(widest));
        }
        let mut names: Vec<Vec<Arc<str>>> = vec![Vec::new(); width];
        for number in header.row..=end {
            let mut line: Vec<Arc<str>> = vec![Arc::from(""); width];
            let label = |number: u32, column: usize| {
                rows.iter()
                    .find(|row| row.number == number)
                    .and_then(|row| row.cells.get(column))
                    .map_or_else(|| Arc::from(""), Cell::label)
            };
            for (column, name) in line.iter_mut().enumerate() {
                *name = label(number, column);
            }
            for (from, to) in merged
                .iter()
                .filter(|(from, to)| from.0 <= number && number <= to.0)
            {
                let name = label(from.0, from.1);
                for slot in line.iter_mut().take(to.1.saturating_add(1)).skip(from.1) {
                    *slot = name.clone();
                }
            }
            for (parts, name) in names.iter_mut().zip(line) {
                // 머리글 안의 줄바꿈은 이름을 견줄 때 방해가 되므로 공백으로 바꾼다.
                let name: Arc<str> =
                    Arc::from(name.split_whitespace().collect::<Vec<_>>().join(" "));
                if !name.is_empty() && parts.last() != Some(&name) {
                    parts.push(name);
                }
            }
        }
        names.into_iter().map(|parts| parts.join(" / ")).collect()
    }
}

/// 사이의 빈 행을 채운다. 숨겨서 뺀 행은 채우지 않는다.
fn fill_gaps(body: Vec<Row>, end: u32, last: u32, hidden: &BTreeSet<u32>) -> Vec<Row> {
    if body.len() == (last - end) as usize {
        return body;
    }
    let mut filled = Vec::with_capacity((last - end) as usize);
    let mut next = end + 1;
    for row in body {
        filled.extend(
            (next..row.number)
                .filter(|number| !hidden.contains(number))
                .map(|number| Row {
                    number,
                    cells: Vec::new(),
                }),
        );
        next = row.number + 1;
        filled.push(row);
    }
    filled
}

/// 열의 원래 순번과 이름에서 서로 다른 이름을 만든다. 겹친 이름도 돌려준다.
fn unique_names(names: Vec<(usize, String)>) -> (Vec<String>, Vec<String>) {
    let mut used: HashSet<String> = names.iter().map(|(_, name)| name.clone()).collect();
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut duplicates = Vec::new();
    let names = names
        .into_iter()
        .map(|(index, name)| {
            let blank = name.is_empty();
            let name = if blank {
                format!("열 {}", index + 1)
            } else {
                name
            };
            let times = seen.entry(name.clone()).or_insert(0);
            *times += 1;
            if *times == 1 && !(blank && used.contains(&name)) {
                return name;
            }
            if !blank && *times == 2 {
                duplicates.push(name.clone());
            }
            let mut number = (*times).max(2);
            loop {
                let next = format!("{name} ({number})");
                if used.insert(next.clone()) {
                    *times = number;
                    return next;
                }
                number += 1;
            }
        })
        .collect();
    (names, duplicates)
}

/// 이름이 한도를 넘는지 본다.
pub(crate) fn check_names(headers: &[String], limits: &Limits) -> Result<(), FileError> {
    match headers.iter().position(|name| too_long(name, limits.text)) {
        Some(column) => Err(FileError::limit("text").at(Position {
            column: Some(count(column) + 1),
            ..Position::default()
        })),
        None => Ok(()),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    fn grid(rows: &[&[&str]]) -> Grid {
        Grid {
            rows: rows
                .iter()
                .enumerate()
                .map(|(index, cells)| Row {
                    number: count(index) + 1,
                    cells: cells.iter().map(|cell| Cell::text(cell)).collect(),
                })
                .collect(),
            ..Grid::default()
        }
    }

    #[test]
    fn guesses_the_header_below_a_title() {
        let (header, sure) = grid(&[
            &["7월 주문"],
            &[],
            &["번호", "이름", "수량"],
            &["0012", "가상구매자", "3"],
        ])
        .guess_header();
        assert_eq!(header.unwrap().row, 3);
        assert!(sure);
        let (header, sure) = grid(&[&["1", "2"], &["3", "4"]]).guess_header();
        assert_eq!((header, sure), (None, false));
        let (header, sure) =
            grid(&[&["지역", "구분", "2026"], &["서울", "가", "1"]]).guess_header();
        assert_eq!((header.unwrap().row, sure), (1, false));
    }

    #[test]
    fn names_are_unique() {
        let names = ["이름", "", "이름", "이름 (2)", "이름"];
        let (names, duplicates) = unique_names(
            names
                .iter()
                .enumerate()
                .map(|(at, name)| (at, (*name).to_owned()))
                .collect(),
        );
        assert_eq!(names, ["이름", "열 2", "이름 (3)", "이름 (2)", "이름 (4)"]);
        assert_eq!(duplicates, ["이름"]);
    }
}
