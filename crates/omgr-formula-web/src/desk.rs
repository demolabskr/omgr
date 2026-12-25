//! 화면의 요청을 엔진의 일로 바꾼다.

use std::collections::HashSet;

use omgr_formula::{
    Beside, Cell, Described, Edit, ErrorCode, FUNCTIONS, Function, Kind, Link, LinkColumn,
    ParseError, Reach, Recalculation, Settings, Sheet, StoredTarget, Token, TokenKind, Value,
    tokenize,
};
use serde::de::DeserializeOwned;
use serde_json::{Value as Json, json};

use crate::wire::{
    ColumnWire, EditWire, LinkColumnWire, LinkWire, NameWire, PlaceWire, SettingsWire, TargetWire,
    from_utf16, read_targets, read_value, to_utf16, write_problem, write_value,
};

type Answer<T> = Result<T, String>;

pub(crate) struct Desk {
    pub sheet: Sheet,
    allowed: Option<Vec<Function>>,
    /// 표의 열
    columns: Vec<String>,
}

fn read<T: DeserializeOwned>(text: &str) -> Answer<T> {
    serde_json::from_str(text).map_err(|_| "FORMULA_INPUT".to_owned())
}

fn beside(place: &PlaceWire) -> Beside<'_> {
    match place {
        PlaceWire::First => Beside::First,
        PlaceWire::Last => Beside::Last,
        PlaceWire::Before(key) => Beside::Before(key),
        PlaceWire::After(key) => Beside::After(key),
    }
}

impl Desk {
    pub(crate) fn new(settings: &str, clock: Box<dyn Fn() -> f64>) -> Answer<Self> {
        let settings: Settings = read::<SettingsWire>(settings)?.into();
        Ok(Self {
            allowed: settings.allowed.clone(),
            columns: Vec::new(),
            sheet: Sheet::with_clock(settings, clock),
        })
    }

    pub(crate) fn set_columns(&mut self, columns: &str) -> Answer<String> {
        let columns: Vec<ColumnWire> = read(columns)?;
        for column in &columns {
            self.sheet
                .set_column(&column.key, &column.title, column.numeric());
        }
        self.sheet
            .order_columns(columns.iter().map(|column| column.key.as_str()));
        self.columns = columns.iter().map(|column| column.key.clone()).collect();
        let mut problems = Vec::new();
        for column in &columns {
            let Some(text) = column.formula.as_deref() else {
                continue;
            };
            if let Err(error) = self.sheet.set_column_formula(&column.key, Some(text)) {
                problems
                    .push(json!({ "column": column.key, "problem": write_problem(text, &error) }));
            }
        }
        Ok(json!(problems).to_string())
    }

    pub(crate) fn set_names(&mut self, names: &str) -> Answer<String> {
        let names: Vec<NameWire> = read(names)?;
        let mut lost = Vec::new();
        for NameWire {
            name,
            columns,
            rows,
        } in &names
        {
            let columns: Vec<&str> = columns.iter().map(String::as_str).collect();
            let rows: Option<Vec<&str>> = rows
                .as_ref()
                .map(|rows| rows.iter().map(String::as_str).collect());
            if !self.sheet.set_name_by_keys(name, &columns, rows.as_deref()) {
                lost.push(name);
            }
        }
        Ok(json!(lost).to_string())
    }

    pub(crate) fn set_link(&mut self, name: &str, link: &str) -> Answer<()> {
        let link = if link.is_empty() {
            None
        } else {
            let LinkWire { error, columns } = read(link)?;
            Some(match error {
                Some(code) => Link::Refused(ErrorCode::parse(&code)),
                None => Link::Ready(
                    columns
                        .into_iter()
                        .map(|LinkColumnWire { key, title, values }| LinkColumn {
                            key,
                            title,
                            values: values.map(|values| values.iter().map(read_value).collect()),
                        })
                        .collect(),
                ),
            })
        };
        self.sheet.set_link(name, link);
        Ok(())
    }

    pub(crate) fn linked_names(&self) -> String {
        let names = self.sheet.linked_names();
        json!(names.iter().map(AsRef::as_ref).collect::<Vec<&str>>()).to_string()
    }

    pub(crate) fn load(
        &mut self,
        keys: &str,
        columns: &str,
        values: &str,
        formulas: &str,
    ) -> Answer<()> {
        let keys: Vec<String> = read(keys)?;
        let columns: Vec<String> = read(columns)?;
        let values: Vec<Vec<Json>> = read(values)?;
        let formulas: Vec<(usize, String, String, Option<Vec<TargetWire>>)> = read(formulas)?;
        let rows: Vec<_> = keys.iter().map(|key| self.sheet.add_row(key)).collect();
        for (key, values) in columns.iter().zip(&values) {
            let Some(column) = self.sheet.column(key) else {
                continue;
            };
            for (row, value) in rows.iter().zip(values) {
                self.sheet
                    .put_value(Cell { row: *row, column }, read_value(value));
            }
        }
        for (row, column, text, refs) in formulas {
            let Some(key) = keys.get(row) else { continue };
            let refs = read_targets(refs);
            self.sheet
                .load_formula(key, &column, &text, refs.as_deref());
        }
        Ok(())
    }

    pub(crate) fn number_rows(&mut self, keys: &str, numbers: &[u32]) -> Answer<()> {
        let keys: Vec<String> = read(keys)?;
        self.sheet
            .number_rows(keys.iter().map(String::as_str).zip(numbers.iter().copied()));
        Ok(())
    }

    pub(crate) fn order_columns(&mut self, keys: &str) -> Answer<()> {
        let keys: Vec<String> = read(keys)?;
        self.sheet.order_columns(keys.iter().map(String::as_str));
        Ok(())
    }

    pub(crate) fn deny(&mut self, columns: &str, cells: &str) -> Answer<()> {
        let columns: Vec<String> = read(columns)?;
        let cells: Vec<(String, String)> = read(cells)?;
        self.sheet.deny(
            columns.iter().map(String::as_str),
            cells
                .iter()
                .map(|(row, column)| (row.as_str(), column.as_str())),
        );
        Ok(())
    }

    pub(crate) fn apply(&mut self, edits: &str) -> Answer<()> {
        let edits: Vec<EditWire> = read(edits)?;
        for edit in edits {
            self.sheet.add_row(&edit.key);
            let Some(column) = edit.column else { continue };
            match edit.text {
                Some(text) => {
                    let refs = read_targets(edit.refs);
                    self.sheet
                        .load_formula(&edit.key, &column, &text, refs.as_deref());
                }
                None => {
                    self.sheet
                        .set_value(&edit.key, &column, read_value(&edit.value));
                }
            }
        }
        Ok(())
    }

    fn names_of(&self, cells: impl IntoIterator<Item = Cell>) -> Vec<Json> {
        cells
            .into_iter()
            .map(|cell| {
                json!([
                    self.sheet.row_key(cell.row),
                    self.sheet.column_key(cell.column)
                ])
            })
            .collect()
    }

    pub(crate) fn insert_row(&mut self, key: &str, place: &str) -> Answer<String> {
        let place: PlaceWire = read(place)?;
        let (_, grown) = self.sheet.insert_row(key, beside(&place));
        Ok(json!(self.names_of(grown)).to_string())
    }

    pub(crate) fn remove_rows(&mut self, keys: &str) -> Answer<()> {
        let keys: Vec<String> = read(keys)?;
        self.sheet.remove_rows(keys.iter().map(String::as_str));
        Ok(())
    }

    pub(crate) fn pending(&mut self) -> String {
        let cells = self.sheet.pending_cells();
        json!(self.names_of(cells)).to_string()
    }

    fn cells(&self, values: &[(Cell, Value)], rough: impl Fn(Cell) -> bool) -> Json {
        values
            .iter()
            .map(|(cell, value)| {
                json!([
                    self.sheet.row_key(cell.row),
                    self.sheet.column_key(cell.column),
                    write_value(value),
                    rough(*cell),
                ])
            })
            .collect()
    }

    fn answer(
        &self,
        values: &[(Cell, Value)],
        done: &Recalculation,
        rough: impl Fn(Cell) -> bool,
    ) -> Json {
        json!({ "cells": self.cells(values, rough), "elapsed": done.elapsed_ms, "stopped": done.stopped })
    }

    pub(crate) fn recalculate(&mut self) -> String {
        let done = self.sheet.recalculate();
        self.outcome(&done)
    }

    pub(crate) fn recalculate_only(&mut self, cells: &str) -> Answer<String> {
        let cells: Vec<(String, String)> = read(cells)?;
        let cells: Vec<Cell> = cells
            .iter()
            .filter_map(|(row, column)| self.sheet.cell(row, column))
            .collect();
        let done = self.sheet.recalculate_only(&cells);
        Ok(self.outcome(&done))
    }

    fn outcome(&self, done: &Recalculation) -> String {
        let values: Vec<(Cell, Value)> = done
            .cells
            .iter()
            .map(|cell| (*cell, self.sheet.value_at(*cell)))
            .collect();
        self.answer(&values, done, |cell| self.sheet.is_approximate(cell))
            .to_string()
    }

    pub(crate) fn carry(&mut self, rows: &str) -> Answer<String> {
        let rows: Vec<(String, String, PlaceWire)> = read(rows)?;
        let rows: Vec<_> = rows
            .iter()
            .map(|(from, to, place)| (from.as_str(), to.as_str(), beside(place)))
            .collect();
        let made: Vec<Json> = self
            .sheet
            .carried(&rows)
            .into_iter()
            .map(|(at, column, described)| {
                let refs: Vec<TargetWire> = described.targets.into_iter().map(Into::into).collect();
                json!([at, column, described.text, refs])
            })
            .collect();
        Ok(json!(made).to_string())
    }

    pub(crate) fn preview(&mut self, edits: &str, own: bool) -> Answer<String> {
        let edits: Vec<EditWire> = read(edits)?;
        let targets: Vec<Option<Vec<StoredTarget>>> = edits
            .iter()
            .map(|edit| read_targets(edit.refs.clone()))
            .collect();
        let list: Vec<Edit<'_>> = edits
            .iter()
            .zip(&targets)
            .map(|(edit, targets)| match (&edit.column, &edit.text) {
                (None, _) => Edit::Row {
                    row: &edit.key,
                    beside: edit.place.as_ref().map(beside),
                },
                (Some(column), Some(text)) => Edit::Formula {
                    row: &edit.key,
                    column,
                    text,
                    targets: targets.as_deref(),
                },
                (Some(column), None) => Edit::Value {
                    row: &edit.key,
                    column,
                    value: read_value(&edit.value),
                },
            })
            .collect();
        let reach = if own { Reach::Own } else { Reach::All };
        Ok(match self.sheet.preview(&list, reach) {
            Ok(done) => {
                let rough: HashSet<Cell> = done.approximate.iter().copied().collect();
                let mut answer = self.answer(&done.values, &done.calculation, |cell| {
                    rough.contains(&cell)
                });
                answer["pending"] = json!(self.names_of(done.pending));
                answer
            }
            Err((index, error)) => {
                let text = edits[index].text.as_deref().unwrap_or_default();
                json!({ "failed": index, "problem": write_problem(text, &error) })
            }
        }
        .to_string())
    }

    fn written(described: Result<Described, ParseError>, text: &str) -> String {
        match described {
            Ok(described) => {
                let refs: Vec<TargetWire> = described.targets.into_iter().map(Into::into).collect();
                json!({ "text": described.text, "refs": refs })
            }
            Err(error) => json!({ "problem": write_problem(text, &error) }),
        }
        .to_string()
    }

    pub(crate) fn results(&self, keys: &str) -> Answer<String> {
        let keys: Vec<String> = read(keys)?;
        let columns: Vec<_> = self
            .columns
            .iter()
            .filter_map(|key| self.sheet.column(key))
            .collect();
        let values: Vec<(Cell, Value)> = keys
            .iter()
            .filter_map(|key| self.sheet.row(key))
            .flat_map(|row| {
                columns.iter().map(move |column| Cell {
                    row,
                    column: *column,
                })
            })
            .filter(|cell| self.sheet.has_formula(*cell) && !self.sheet.is_pending(*cell))
            .map(|cell| (cell, self.sheet.value_at(cell)))
            .collect();
        Ok(self
            .cells(&values, |cell| self.sheet.is_approximate(cell))
            .to_string())
    }

    pub(crate) fn describe(&self, row: &str, column: &str) -> Option<String> {
        let described = self.sheet.describe(self.sheet.cell(row, column)?)?;
        Some(Self::written(Ok(described), ""))
    }

    pub(crate) fn on_own_row(
        &mut self,
        text: &str,
        refs: Option<&str>,
        row: &str,
    ) -> Answer<String> {
        let refs = read_targets(refs.map(read).transpose()?);
        Ok(Self::written(
            self.sheet.on_own_row(text, refs.as_deref(), row),
            text,
        ))
    }

    pub(crate) fn express(
        &mut self,
        text: &str,
        refs: Option<&str>,
        row: Option<&str>,
    ) -> Answer<String> {
        let refs = read_targets(refs.map(read).transpose()?);
        Ok(Self::written(
            self.sheet.express(text, refs.as_deref(), row),
            text,
        ))
    }

    pub(crate) fn shift(
        &mut self,
        text: &str,
        refs: Option<&str>,
        rows: i32,
        columns: i32,
    ) -> Answer<String> {
        let refs = read_targets(refs.map(read).transpose()?);
        let made = self
            .sheet
            .shift(text, refs.as_deref(), rows as isize, columns as isize);
        Ok(Self::written(made, text))
    }

    pub(crate) fn inspect(
        &mut self,
        text: &str,
        caret: u32,
        row: Option<&str>,
        drawn: &str,
    ) -> Answer<String> {
        let drawn: Vec<String> = read(drawn)?;
        let start = text.find('=').map_or(0, |at| at + 1);
        let tokens = tokenize(text, start);
        let caret = from_utf16(text, caret as usize);
        let place =
            |span: &omgr_formula::Span| (to_utf16(text, span.start), to_utf16(text, span.end));
        let marks = self.marks(text, &tokens, row, &drawn);
        let pieces: Vec<Json> = tokens
            .iter()
            .enumerate()
            .map(|(at, token)| {
                let (from, to) = place(&token.span);
                json!([kind_name(token, tokens.get(at + 1)), from, to])
            })
            .collect();
        let problem = self
            .sheet
            .inspect(text, row)
            .err()
            .map(|error| write_problem(text, &error));
        let before = tokens.iter().rev().find(|token| token.span.end <= caret);
        let word = tokens
            .iter()
            .find(|token| {
                token.span.start < caret
                    && caret <= token.span.end
                    && matches!(
                        token.kind,
                        TokenKind::Word | TokenKind::Name | TokenKind::Title | TokenKind::Unclosed
                    )
            })
            .map(|token| {
                let (from, to) = place(&token.span);
                json!({ "from": from, "to": to, "text": &text[token.span.clone()] })
            });
        let open = caret >= start
            && !tokens
                .iter()
                .any(|token| token.span.start < caret && caret < token.span.end)
            && before.is_none_or(|token| {
                matches!(token.kind, TokenKind::Open | TokenKind::Comma)
                    || (token.kind == TokenKind::Operator && &text[token.span.clone()] != "%")
            });
        Ok(json!({
            "tokens": pieces,
            "marks": marks,
            "problem": problem,
            "word": word,
            // 여기에 참조를 새로 넣을 수 있는지
            "open": open,
            "call": enclosing(text, &tokens, caret),
        })
        .to_string())
    }

    /// 참조 조각마다 가리키는 셀. 다 적지 않은 식에서도 읽히는 조각은 알려 준다.
    fn marks(
        &self,
        text: &str,
        tokens: &[Token],
        row: Option<&str>,
        drawn: &[String],
    ) -> Vec<Json> {
        let mut found = Vec::new();
        let mut known: Vec<Json> = Vec::new();
        let is_end = |token: &Token| matches!(token.kind, TokenKind::Word | TokenKind::Title);
        let mut at = 0;
        while let Some(token) = tokens.get(at) {
            let mut last = at;
            if is_end(token) {
                if let (Some(colon), Some(end)) = (tokens.get(at + 1), tokens.get(at + 2))
                    && colon.kind == TokenKind::Colon
                    && is_end(end)
                {
                    last = at + 2;
                }
            } else if token.kind != TokenKind::Name {
                at += 1;
                continue;
            }
            let after = tokens.get(last + 1).map(|token| token.kind);
            at = last + 1;
            if matches!(after, Some(TokenKind::Open | TokenKind::Bang)) {
                continue;
            }
            let span = token.span.start..tokens[last].span.end;
            let Ok(references) = self
                .sheet
                .inspect(&format!("={}", &text[span.clone()]), row)
            else {
                continue;
            };
            for reference in references {
                let columns: Vec<&str> = reference
                    .columns
                    .iter()
                    .map(|column| self.sheet.column_key(*column))
                    .collect();
                let rows: HashSet<&str> = reference
                    .rows
                    .iter()
                    .map(|row| self.sheet.row_key(*row))
                    .collect();
                let shown: Vec<usize> = drawn
                    .iter()
                    .enumerate()
                    .filter(|(_, key)| reference.every_row || rows.contains(key.as_str()))
                    .map(|(at, _)| at)
                    .collect();
                let target = json!([columns, reference.every_row, shown, rows.len()]);
                // 같은 대상은 같은 색으로 보인다.
                let color = known
                    .iter()
                    .position(|other| *other == target)
                    .unwrap_or_else(|| {
                        known.push(target);
                        known.len() - 1
                    });
                found.push(json!({
                    "from": to_utf16(text, span.start),
                    "to": to_utf16(text, span.end),
                    "color": color,
                    "columns": columns,
                    "rows": shown,
                }));
            }
        }
        found
    }

    pub(crate) fn address(&self, row: &str, column: &str) -> Option<String> {
        self.sheet.address(self.sheet.cell(row, column)?)
    }

    pub(crate) fn functions(&self) -> String {
        let allowed = |function: Function| {
            self.allowed
                .as_ref()
                .is_none_or(|allowed| allowed.contains(&function))
        };
        let list: Vec<Json> = FUNCTIONS
            .iter()
            .filter(|signature| allowed(signature.function))
            .map(|signature| {
                let parameters: Vec<Json> = signature
                    .parameters
                    .iter()
                    .map(|parameter| {
                        json!({
                            "name": parameter.name,
                            "optional": parameter.optional,
                            "repeats": parameter.repeats,
                            "range": matches!(parameter.kind, Kind::Range | Kind::Numbers),
                        })
                    })
                    .collect();
                json!({ "name": signature.name, "parameters": parameters, "example": signature.example })
            })
            .collect();
        json!(list).to_string()
    }
}

fn kind_name(token: &Token, next: Option<&Token>) -> &'static str {
    match token.kind {
        TokenKind::Number => "number",
        TokenKind::Text => "text",
        TokenKind::Word if next.is_some_and(|next| next.kind == TokenKind::Open) => "function",
        TokenKind::Word | TokenKind::Title | TokenKind::Name | TokenKind::Bang => "reference",
        TokenKind::Error | TokenKind::Unclosed | TokenKind::Unknown => "wrong",
        TokenKind::Operator | TokenKind::Comma | TokenKind::Colon => "operator",
        TokenKind::Open | TokenKind::Close => "bracket",
    }
}

/// 커서를 품은 가장 안쪽 함수와 지금 적는 인수의 순번
fn enclosing(text: &str, tokens: &[Token], caret: usize) -> Json {
    let mut stack: Vec<(Option<&str>, usize)> = Vec::new();
    for (at, token) in tokens.iter().enumerate() {
        if token.span.start >= caret {
            break;
        }
        match token.kind {
            TokenKind::Open => {
                let name = at
                    .checked_sub(1)
                    .and_then(|at| tokens.get(at))
                    .filter(|before| before.kind == TokenKind::Word)
                    .map(|before| &text[before.span.clone()]);
                stack.push((name, 0));
            }
            TokenKind::Close if token.span.end <= caret => {
                stack.pop();
            }
            TokenKind::Comma => {
                if let Some((_, argument)) = stack.last_mut() {
                    *argument += 1;
                }
            }
            _ => {}
        }
    }
    stack
        .iter()
        .rev()
        .find_map(|(name, argument)| {
            Some(json!({ "name": (*name)?.to_uppercase(), "argument": argument }))
        })
        .unwrap_or(Json::Null)
}

/// 시험에서 결과를 찾기 쉽게 셀마다의 값으로 바꾼다.
#[cfg(test)]
fn by_cell(answer: &str) -> std::collections::HashMap<String, Json> {
    let answer: Json = serde_json::from_str(answer).unwrap_or_default();
    answer["cells"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|cell| {
            let name = |at: usize| cell[at].as_str().unwrap_or_default().to_owned();
            (format!("{} {}", name(0), name(1)), cell[2].clone())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn desk(settings: &str) -> Desk {
        let mut desk = Desk::new(settings, Box::new(|| 0.0)).unwrap();
        let columns = json!([
            { "key": "quantity", "title": "수량" },
            { "key": "price", "title": "단가" },
            { "key": "amount", "title": "금액", "formula": "=quantity*[단가]" },
            { "key": "note", "title": "예상", "decimal": true },
        ]);
        assert_eq!(desk.set_columns(&columns.to_string()).unwrap(), "[]");
        desk.load(
            r#"["a","b","c"]"#,
            r#"["quantity","price"]"#,
            "[[2,3,4],[100,100,0.5]]",
            r#"[[0,"note","=SUM(A1:A3)",[{"rows":["a","b","c"],"columns":["quantity"]}]]]"#,
        )
        .unwrap();
        desk
    }

    fn read_json(text: &str) -> Json {
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn 넣은_자료를_계산해_값의_종류대로_돌려준다() {
        let mut desk = desk("{}");
        let cells = by_cell(&desk.recalculate());
        assert_eq!(cells["a amount"], json!(200));
        assert_eq!(cells["c amount"], json!(2.0));
        assert_eq!(cells["a note"], json!({ "decimal": "9" }));
        desk.apply(r#"[{"key":"b","column":"price","value":"많음"}]"#)
            .unwrap();
        assert_eq!(
            by_cell(&desk.recalculate())["b amount"],
            json!({ "error": "#VALUE!" })
        );
    }

    #[test]
    fn 미리보기는_새_행까지_보고_되돌린다() {
        let mut desk = desk("{}");
        desk.recalculate();
        let edits = r#"[{"key":"새","place":{"after":"a"}},{"key":"새","column":"quantity","value":5},{"key":"b","column":"note","text":"=C2+1"}]"#;
        let cells = by_cell(&desk.preview(edits, false).unwrap());
        assert_eq!(cells["a note"], json!({ "decimal": "14" }));
        // 새 행을 b의 위에 넣었으므로 C2는 새 행의 금액이다.
        assert_eq!(cells["b note"], json!({ "decimal": "1" }));
        assert_eq!(read_json(&desk.pending()), json!([]));
        let failed = read_json(
            &desk
                .preview(r#"[{"key":"a","column":"note","text":"=합(1"}]"#, false)
                .unwrap(),
        );
        assert_eq!(failed["problem"]["kind"], "unclosedParenthesis");
        assert_eq!(failed["problem"]["from"], 2);
    }

    #[test]
    fn 다_적지_않은_식에서도_참조와_함수를_알려_준다() {
        let mut desk = desk("{}");
        let text = "=SUMIF(A1:A2,\"가나\",[금액]+B1";
        let seen = read_json(
            &desk
                .inspect(text, 23, Some("c"), r#"["a","b","c"]"#)
                .unwrap(),
        );
        assert_eq!(seen["call"], json!({ "name": "SUMIF", "argument": 2 }));
        assert_eq!(
            seen["marks"][0],
            json!({ "from": 7, "to": 12, "color": 0, "columns": ["quantity"], "rows": [0, 1] })
        );
        assert_eq!(seen["marks"][1]["rows"], json!([2]));
        assert_eq!(seen["open"], true);
        assert_eq!(seen["problem"]["kind"], "unclosedParenthesis");
        assert_eq!(seen["tokens"][0], json!(["function", 1, 6]));
        let typing = read_json(&desk.inspect("=su", 3, None, "[]").unwrap());
        assert_eq!(typing["word"]["text"], "su");
        assert_eq!(typing["open"], false);
        assert_eq!(
            read_json(&desk.inspect("=", 1, None, "[]").unwrap())["open"],
            true
        );
    }

    #[test]
    fn 옮겨_적고_저장한_대상으로_다시_적는다() {
        let mut desk = desk("{}");
        let moved = read_json(&desk.shift("=A1+$B$1", None, 1, 0).unwrap());
        assert_eq!(moved["text"], "=A2+$B$1");
        assert_eq!(
            moved["refs"][0],
            json!({ "row": "b", "column": "quantity" })
        );
        desk.number_rows(r#"["c","b","a"]"#, &[0, 1, 2]).unwrap();
        let again = desk
            .express("=A2+$B$1", Some(&moved["refs"].to_string()), None)
            .unwrap();
        assert_eq!(read_json(&again)["text"], "=A2+$B$3");
        assert_eq!(desk.address("a", "price").as_deref(), Some("B3"));
        desk.number_rows(r#"["c","b","a"]"#, &[30, 31, 32]).unwrap();
        assert_eq!(desk.address("a", "price").as_deref(), Some("B33"));
    }

    #[test]
    fn 복사한_행의_수식은_새_행을_가리키고_고른_셀만_계산한다() {
        let mut desk = desk("{}");
        desk.recalculate();
        desk.apply(r##"[{"key":"b","column":"note","text":"=A2*B2+A1"},{"key":"a","column":"price","value":{"error":"#STOCK!"}}]"##).unwrap();
        let made = read_json(&desk.carry(r#"[["b","새",{"after":"b"}]]"#).unwrap());
        assert_eq!(made[0][2], "=A3*B3+A2");
        assert_eq!(made[0][3][0], json!({ "row": "새", "column": "quantity" }));
        assert_eq!(made[0][3][2], json!({ "row": "b", "column": "quantity" }));
        let cells = by_cell(&desk.recalculate_only(r#"[["b","note"]]"#).unwrap());
        assert_eq!(cells.len(), 1);
        assert_eq!(cells["b note"], json!({ "decimal": "302" }));
        assert_eq!(read_json(&desk.pending()), json!([["a", "amount"]]));
        assert_eq!(
            by_cell(&desk.recalculate())["a amount"],
            json!({ "error": "#STOCK!" })
        );
    }

    #[test]
    fn 행이_많은_범위도_저장한_행만_다시_찾는다() {
        let load = |keys: &[String]| {
            let mut desk = Desk::new("{}", Box::new(|| 0.0)).unwrap();
            desk.set_columns(r#"[{"key":"n","title":"수"}]"#).unwrap();
            let values = json!([vec![1; keys.len()]]).to_string();
            desk.load(&json!(keys).to_string(), r#"["n"]"#, &values, "[]")
                .unwrap();
            desk
        };
        let mut keys: Vec<String> = (0..3_000).map(|at| format!("r{at}")).collect();
        let made = read_json(&load(&keys).express("=SUM(A1:A2500)", None, None).unwrap());
        // 범위 밖의 행이 두 끝 사이로 들어온 순서로 다시 연다.
        let outside = keys.pop().unwrap();
        keys.insert(1, outside);
        let again = load(&keys)
            .express("=SUM(A1:A2)", Some(&made["refs"].to_string()), None)
            .unwrap();
        assert_eq!(read_json(&again)["text"], "=SUM((A1:A1,A3:A2501))");
        assert_eq!(read_json(&again)["refs"][0]["rows"], json!(["r0"]));
    }

    #[test]
    fn 화면이_정확히_담지_못하는_정수는_글자로_보낸다() {
        let mut desk = desk("{}");
        let edits = r#"[{ "key": "a", "column": "quantity", "text": "=9007199254740991+2" },
            { "key": "b", "column": "quantity", "text": "=9007199254740990+1" }]"#;
        let answer = by_cell(&desk.preview(edits, true).unwrap());
        assert_eq!(
            answer["a quantity"],
            json!({ "decimal": "9007199254740993" })
        );
        assert_eq!(answer["b quantity"], json!(9_007_199_254_740_991_i64));
    }

    #[test]
    fn 허용한_함수만_추천한다() {
        let desk = desk(r#"{"functions":["sum","ROUND","없음"]}"#);
        let names: Vec<Json> = read_json(&desk.functions())
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["name"].clone())
            .collect();
        assert_eq!(names, ["SUM", "ROUND"]);
        assert!(Desk::new(r#"{"rounding":"nope"}"#, Box::new(|| 0.0)).is_err());
    }
}
