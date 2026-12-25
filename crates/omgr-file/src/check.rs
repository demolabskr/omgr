//! 여러 파일을 한 번에 바꾸고 견주며, 화면에서 고친 셀을 다시 검사한다.
//!
//! 자료를 화면으로 되풀이해 보내지 않도록 상태를 여기에 두고 보일 행만 꺼낸다.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use serde::ser::{SerializeMap, Serializer};
use serde::{Deserialize, Serialize};

use crate::compare::{
    Change, ComparedRow, Counts, Existing, Judge, Keys, Known, MAX_PLACES, Mode, RowError, State,
};
use crate::convert::{
    Advice, CellCode, CellError, ColumnRule, ConvertPlan, ConvertedRow, Converter, Mapping, Note,
    RowPlace, bind, derived_rows,
};
use crate::error::{FileError, count};
use crate::inspect::Format;
use crate::table::{Cell, Table};
use crate::value::Value;
use crate::write::{OutBook, OutColumn, OutSheet, WriteOptions, write};

struct File {
    name: String,
    sheet: Option<String>,
    table: Arc<Table>,
    mapping: Vec<Mapping>,
    /// 합계, 소계나 묶음의 제목으로 보이는 행. 처음 바꿀 때 한 번만 정해, 되돌린 행을 다시 빼지 않는다.
    derived: Option<Vec<usize>>,
}

/// 여러 파일의 가져오기 상태.
#[derive(Default)]
pub struct Check {
    files: Vec<File>,
    plan: ConvertPlan,
    converter: Option<Converter>,
    columns: Vec<ColumnRule>,
    rows: Vec<ConvertedRow>,
    /// 파일마다 `rows`가 시작하는 순번.
    starts: Vec<usize>,
    /// 열마다 읽은 머리글. 파일의 순서다.
    binds: Vec<Vec<[Option<usize>; 2]>>,
    keys: Option<Keys>,
    known: Option<Known>,
    states: Vec<State>,
    excluded: Vec<bool>,
    /// 이미 반영한 행. 뺀 행과 달리 되돌릴 수 없다. 두 번 반영하지 않게 한다.
    applied: Vec<bool>,
    /// 화면에서 고친 글자. 규칙을 바꿔 다시 바꿀 때도 남긴다.
    edits: BTreeMap<(u32, String), String>,
    /// 앱의 검사 함수나 서버가 알린 오류.
    failures: HashMap<u32, Vec<RowError>>,
    /// 서버가 정한 상태.
    marks: HashMap<u32, Marked>,
    missing: Vec<Arc<str>>,
    missing_count: u32,
}

/// 서버가 견준 결과.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Marks {
    pub rows: Vec<Marked>,
    pub missing: Vec<Arc<str>>,
    /// 키를 모두 보내지 않을 때의 건수. 없으면 `missing`의 수다.
    pub missing_count: Option<u32>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(default)]
pub struct Marked {
    pub index: u32,
    pub state: State,
    pub changes: Vec<Change>,
    pub errors: Vec<RowError>,
}

/// 화면이 고른 행.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Filter {
    #[default]
    All,
    Error,
    New,
    Changed,
    Same,
    Missing,
    /// 사용자가 뺀 행. 다른 조건에는 나오지 않고 `all`에는 나온다. 이미 반영한 행도 `all`에만 나온다.
    Excluded,
}

/// 반영할 행의 범위.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Only {
    /// 새 행과 바뀐 행. `replace`에서는 그대로인 행도 넣는다.
    #[default]
    Valid,
    /// `Valid` 가운데 오류가 하나도 없는 파일의 행. 뺀 행의 오류는 세지 않는다.
    Clean,
    /// 빼거나 반영하지 않은 모든 행. 서버가 검사할 때 쓴다. 오류가 있는 셀의 값은 빠진다.
    All,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Totals {
    /// 뺀 행과 이미 반영한 행까지 센 모든 행. 반영한 행은 다른 건수에 넣지 않는다.
    pub total: u32,
    #[serde(flatten)]
    pub counts: Counts,
    pub excluded: u32,
    /// 오류가 없는 파일의 행만 센 건수. 파일이 둘 이상일 때만 있다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clean: Option<Counts>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ErrorCount {
    pub code: CellCode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    pub count: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FileCount {
    pub file: String,
    pub sheet: Option<String>,
    pub total: u32,
    pub error: u32,
}

/// 전체의 건수와 오류 요약. 셀 값은 없다.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Summary {
    #[serde(flatten)]
    pub totals: Totals,
    /// 많은 것부터.
    pub errors: Vec<ErrorCount>,
    pub advice: Vec<Advice>,
    pub files: Vec<FileCount>,
    /// 합계, 소계나 묶음의 제목으로 보여 뺀 행의 수. 되돌린 것은 세지 않는다.
    pub derived: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ViewCell {
    pub value: Value,
    /// 바뀐 값의 글자와 다르거나 오류가 있을 때만 있는 원본 글자.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw: Option<Arc<str>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<CellCode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<Note>,
    /// 바뀐 열의 기존 값.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub candidates: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub places: Vec<RowPlace>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// 화면에서 고쳤다.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub edited: bool,
    /// 파일에 값이 없어 기존 값을 둔다. `value`는 그 기존 값이다.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub kept: bool,
}

/// 화면에 그릴 행. 파일에 없는 기존 행은 `file`과 `number`가 없다.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ViewRow {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// 파일의 순번. 이름이 같은 파일을 가린다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sheet: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number: Option<u32>,
    /// `new`, `changed`, `same`, `error`나 `missing`
    pub state: &'static str,
    /// 반영할 행에서 빠졌다. 이미 반영한 행도 `true`다.
    pub excluded: bool,
    /// 이미 반영해 되돌릴 수 없다.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub applied: bool,
    pub key: Option<Arc<str>>,
    pub cells: BTreeMap<String, ViewCell>,
    pub errors: Vec<RowError>,
}

/// 셀을 고치거나 행을 뺀 뒤 달라진 행과 건수.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Affected {
    pub rows: Vec<ViewRow>,
    pub counts: Totals,
}

/// 고친 뒤 한 번에 돌려주는 행의 수. 같은 키가 수만 개여도 화면이 멈추지 않게 한다.
const MAX_AFFECTED: usize = 100;

impl Check {
    pub fn new() -> Self {
        Self::default()
    }

    /// 읽은 파일을 더한다. 표는 나눠 갖고 복사하지 않는다. 앞의 결과는 다음 [`Check::convert`]까지 비운다.
    pub fn add(
        &mut self,
        name: &str,
        sheet: Option<&str>,
        table: Arc<Table>,
        mapping: Vec<Mapping>,
    ) {
        self.files.push(File {
            name: name.to_owned(),
            sheet: sheet.map(str::to_owned),
            table,
            mapping,
            derived: None,
        });
    }

    /// 모든 파일을 바꾼다. 앞서 고친 셀, 뺀 행과 반영한 행은 남기고 앱이나 서버가 알린 오류는 버린다.
    /// `plan.mapping`은 쓰지 않는다. 연결은 파일마다 다르다.
    pub fn convert(&mut self, plan: ConvertPlan) -> Summary {
        let mappings: Vec<&[Mapping]> = self
            .files
            .iter()
            .map(|file| file.mapping.as_slice())
            .collect();
        let mut converter = Converter::new(&plan, &mappings);
        let mut rows = Vec::new();
        self.starts.clear();
        self.binds.clear();
        for (source, file) in self.files.iter().enumerate() {
            self.starts.push(rows.len());
            self.binds.push(bind(&converter.readers, &file.mapping));
            // 방식을 바꿔 다시 견줄 수 있도록 새 행의 값은 미리 채우지 않는다.
            converter.table(count(source), &file.table, &file.mapping, false, &mut rows);
        }
        self.columns = converter
            .readers
            .iter()
            .map(|reader| reader.rule.clone())
            .collect();
        for ((index, key), text) in &self.edits {
            if let Some(column) = self.columns.iter().position(|column| column.key == *key)
                && let Some(row) = rows.get_mut(*index as usize)
                && let Some(cell) = converter.edit(column, text)
            {
                row.cells[column] = cell;
            }
        }
        self.excluded.resize(rows.len(), false);
        self.applied.resize(rows.len(), false);
        for (file, start) in self.files.iter_mut().zip(&self.starts) {
            if file.derived.is_none() {
                let found = derived_rows(&file.table, &plan);
                for at in &found {
                    self.excluded[start + at] = true;
                }
                file.derived = Some(found);
            }
        }
        self.rows = rows;
        self.plan = plan;
        self.converter = Some(converter);
        self.failures.clear();
        self.marks.clear();
        self.known = None;
        self.missing.clear();
        self.missing_count = 0;
        let judge = self.judge();
        self.keys = Some(Keys::new(&judge, &self.rows));
        self.review();
        self.summary()
    }

    /// 기존 자료와 견준다. `None`이면 기존 자료를 모르는 것이고, 빈 목록이면 기존 행이 없는 것이다.
    pub fn compare(&mut self, existing: Option<Vec<Existing>>, mode: Mode) -> Totals {
        self.plan.mode = mode;
        self.known = existing.map(|rows| Known::new(self.plan.row_key.as_deref(), rows));
        self.marks.clear();
        self.missing.clear();
        self.missing_count = 0;
        self.review();
        self.totals()
    }

    /// 서버가 견준 결과를 받는다. 앞서 받은 결과와 [`Check::fail`]로 붙인 오류는 모두 버린다.
    /// 알리지 않은 행은 엔진의 판단을 그대로 둔다.
    ///
    /// 뺀 행은 서버에 보내지 않으므로 서버는 그 키가 파일에 없다고 볼 수 있다. 파일에 있는 키는
    /// `missing`에서 뺀다. 건수만 받았으면 어느 키인지 몰라 그대로 쓴다.
    pub fn mark(&mut self, marks: Marks) -> Totals {
        self.failures.clear();
        self.marks.clear();
        for mut mark in marks.rows {
            if (mark.index as usize) < self.rows.len() {
                let errors = std::mem::take(&mut mark.errors);
                let index = mark.index;
                self.failures.entry(index).or_default().extend(errors);
                self.marks.insert(index, mark);
            }
        }
        self.judge_all();
        let told = count(marks.missing.len());
        self.missing = marks.missing;
        if let Some(keys) = &self.keys {
            self.missing.retain(|key| !keys.contains(key));
        }
        let kept = count(self.missing.len());
        self.missing_count = marks
            .missing_count
            .map_or(kept, |count| count.saturating_sub(told - kept));
        self.totals()
    }

    fn judge(&self) -> Judge<'_> {
        Judge::new(&self.columns, self.plan.row_key.as_deref(), self.plan.mode)
    }

    fn verdict(&self, index: u32) -> Option<ComparedRow> {
        let row = self.rows.get(index as usize)?;
        let judge = self.judge();
        let key = judge.key(row);
        let twins = self.keys.as_ref().map_or_else(Vec::new, |keys| {
            // 뺀 행은 겹친 것으로 치지 않는다. 하나를 빼면 다른 하나를 반영할 수 있다.
            keys.twins(key.as_deref(), index, MAX_PLACES, |other| {
                !self.is_out(other)
            })
        });
        let mut verdict = judge.row(index, row, key, &twins, &self.rows, self.known.as_ref());
        if let Some(mark) = self.marks.get(&index) {
            if verdict.state != State::Error {
                verdict.state = mark.state;
            }
            verdict.changes.clone_from(&mark.changes);
        }
        if let Some(failures) = self
            .failures
            .get(&index)
            .filter(|failures| !failures.is_empty())
        {
            verdict.errors.extend(failures.iter().cloned());
            verdict.state = State::Error;
        }
        Some(verdict)
    }

    fn review(&mut self) {
        self.judge_all();
        self.find_missing();
    }

    fn judge_all(&mut self) {
        self.states = (0..count(self.rows.len()))
            .map(|index| {
                self.verdict(index)
                    .map_or(State::New, |verdict| verdict.state)
            })
            .collect();
    }

    fn find_missing(&mut self) {
        // 기존 자료를 모르면 여기서 정할 수 없다. 서버가 알린 목록이 있으면 그대로 둔다.
        let Some(known) = &self.known else {
            return;
        };
        // 오류가 있거나 뺀 행도 파일에는 있다. 사용자가 뺀 행의 기존 자료를 지우지 않는다.
        self.missing = match &self.keys {
            Some(keys) if self.plan.mode.lists_missing() => known.missing(keys),
            _ => Vec::new(),
        };
        self.missing_count = count(self.missing.len());
    }

    fn refresh(&mut self, index: u32) {
        if let Some(verdict) = self.verdict(index)
            && let Some(state) = self.states.get_mut(index as usize)
        {
            *state = verdict.state;
        }
    }

    fn is_applied(&self, index: u32) -> bool {
        self.applied.get(index as usize).copied().unwrap_or(false)
    }

    /// 뺐거나 이미 반영해 더 다루지 않는 행.
    fn is_out(&self, index: u32) -> bool {
        self.is_applied(index) || self.excluded.get(index as usize).copied().unwrap_or(false)
    }

    pub fn totals(&self) -> Totals {
        let mut totals = Totals {
            total: count(self.rows.len()),
            ..Totals::default()
        };
        for (index, state) in self.states.iter().enumerate() {
            let index = count(index);
            if self.is_applied(index) {
                continue;
            }
            if self.is_out(index) {
                totals.excluded += 1;
            } else {
                totals.counts.add(*state);
            }
        }
        totals.counts.missing = self.missing_count;
        if self.files.len() > 1 {
            let broken = self.broken_files();
            let mut clean = Counts::default();
            for (index, state) in self.states.iter().enumerate() {
                if !self.is_out(count(index)) && !self.is_in(index, &broken) {
                    clean.add(*state);
                }
            }
            totals.clean = Some(clean);
        }
        totals
    }

    /// 빼지 않은 행에 오류가 있는 파일의 순번.
    fn broken_files(&self) -> HashSet<u32> {
        self.states
            .iter()
            .enumerate()
            .filter(|(index, state)| **state == State::Error && !self.is_out(count(*index)))
            .filter_map(|(index, _)| self.rows.get(index).map(|row| row.source))
            .collect()
    }

    fn is_in(&self, index: usize, files: &HashSet<u32>) -> bool {
        self.rows
            .get(index)
            .is_some_and(|row| files.contains(&row.source))
    }

    pub fn summary(&self) -> Summary {
        let mut errors: HashMap<(String, Option<String>), u32> = HashMap::new();
        let mut files: Vec<FileCount> = self
            .files
            .iter()
            .map(|file| FileCount {
                file: file.name.clone(),
                sheet: file.sheet.clone(),
                total: 0,
                error: 0,
            })
            .collect();
        for (index, row) in self.rows.iter().enumerate() {
            let failed = self.states.get(index) == Some(&State::Error);
            if let Some(file) = files.get_mut(row.source as usize) {
                file.total += 1;
                file.error += u32::from(failed && !self.is_out(count(index)));
            }
            if failed
                && !self.is_out(count(index))
                && let Some(verdict) = self.verdict(count(index))
            {
                for error in verdict.errors {
                    let code = error.error.code.as_str().to_owned();
                    *errors.entry((code, error.key)).or_default() += 1;
                }
            }
        }
        let mut errors: Vec<ErrorCount> = errors
            .into_iter()
            .map(|((code, key), count)| ErrorCount {
                code: CellCode::from_code(&code),
                key,
                count,
            })
            .collect();
        errors.sort_by(|left, right| {
            (right.count, left.code.as_str(), &left.key).cmp(&(
                left.count,
                right.code.as_str(),
                &right.key,
            ))
        });
        Summary {
            totals: self.totals(),
            errors,
            advice: self
                .converter
                .as_ref()
                .map(Converter::advice)
                .unwrap_or_default(),
            files,
            derived: count(
                self.files
                    .iter()
                    .zip(&self.starts)
                    .flat_map(|(file, start)| {
                        file.derived.iter().flatten().map(move |at| start + at)
                    })
                    .filter(|at| self.excluded.get(*at) == Some(&true))
                    .count(),
            ),
        }
    }

    /// 조건에 맞는 행 가운데 `from`번째부터 `size`개.
    pub fn rows(&self, from: usize, size: usize, filter: Filter) -> Vec<ViewRow> {
        if filter == Filter::Missing {
            return self
                .missing
                .iter()
                .skip(from)
                .take(size)
                .map(|key| self.missing_row(key))
                .collect();
        }
        let wanted = match filter {
            Filter::Error => Some(State::Error),
            Filter::New => Some(State::New),
            Filter::Changed => Some(State::Changed),
            Filter::Same => Some(State::Same),
            _ => None,
        };
        self.states
            .iter()
            .enumerate()
            .filter(|(index, state)| {
                let index = count(*index);
                match filter {
                    Filter::All => true,
                    Filter::Excluded => self.is_out(index) && !self.is_applied(index),
                    _ => !self.is_out(index) && Some(**state) == wanted,
                }
            })
            .skip(from)
            .take(size)
            .filter_map(|(index, _)| self.view(count(index)))
            .collect()
    }

    /// 순번으로 고른 행. 받은 순서대로이고 없는 순번은 지나친다.
    pub fn some(&self, indexes: &[u32]) -> Vec<ViewRow> {
        indexes
            .iter()
            .filter_map(|index| self.view(*index))
            .collect()
    }

    fn missing_row(&self, key: &Arc<str>) -> ViewRow {
        let existing = self.known.as_ref().and_then(|known| known.get(key));
        ViewRow {
            index: None,
            file: None,
            source: None,
            sheet: None,
            number: None,
            state: "missing",
            excluded: false,
            applied: false,
            key: Some(key.clone()),
            cells: self
                .columns
                .iter()
                .filter_map(|column| {
                    let value = existing?.0.get(&column.key)?.clone();
                    Some((column.key.clone(), blank_view(value)))
                })
                .collect(),
            errors: Vec::new(),
        }
    }

    /// 원본의 글자. 두 머리글을 합친 열은 공백으로 잇는다.
    fn raw(&self, index: u32, column: usize) -> Option<Arc<str>> {
        let row = self.rows.get(index as usize)?;
        let source = row.source as usize;
        let line = (index as usize).checked_sub(*self.starts.get(source)?)?;
        let cells = &self.files.get(source)?.table.rows.get(line)?.cells;
        let [first, second] = self.binds.get(source)?.get(column)?;
        let label = |at: &Option<usize>| at.and_then(|at| cells.get(at)).map(Cell::label);
        match (label(first), label(second)) {
            (Some(first), Some(second)) => Some(Arc::from(format!("{first} {second}"))),
            (first, _) => first,
        }
    }

    fn view(&self, index: u32) -> Option<ViewRow> {
        let row = self.rows.get(index as usize)?;
        let file = self.files.get(row.source as usize)?;
        let verdict = self.verdict(index)?;
        let known = verdict
            .key
            .as_deref()
            .and_then(|key| self.known.as_ref()?.get(key));
        // 어느 기존 행인지 모르면 그 값을 보이지 않는다.
        let existing = known.filter(|_| {
            !verdict
                .errors
                .iter()
                .any(|error| error.error.code == CellCode::KeyAmbiguous)
        });
        let judge = self.judge();
        let mut cells = BTreeMap::new();
        for (at, (cell, column)) in row.cells.iter().zip(&self.columns).enumerate() {
            let mut view = blank_view(cell.value.clone());
            view.note = cell.note;
            view.edited = self.edits.contains_key(&(index, column.key.clone()));
            if cell.value.is_missing() && cell.error.is_none() {
                match existing {
                    Some(existing) => {
                        view.value = existing.0.get(&column.key).cloned().unwrap_or(Value::Null);
                        view.kept = true;
                    }
                    None if known.is_none() && self.fills() => view.value = judge.fresh(at).value,
                    None => {}
                }
            }
            if let Some(error) = verdict
                .errors
                .iter()
                .find(|error| error.key.as_ref() == Some(&column.key))
            {
                let error = &error.error;
                view.code = Some(error.code.clone());
                view.candidates.clone_from(&error.candidates);
                view.places.clone_from(&error.places);
                view.message.clone_from(&error.message);
            }
            if let Some(change) = verdict
                .changes
                .iter()
                .find(|change| change.key == column.key)
            {
                view.before = Some(change.before.clone());
            }
            view.raw = self
                .raw(index, at)
                .filter(|raw| view.code.is_some() || **raw != *view.value.label());
            // 고친 글자가 잘못됐으면 원본이 아니라 고친 글자를 보여야 한다.
            if view.edited
                && view.value.is_missing()
                && let Some(text) = self.edits.get(&(index, column.key.clone()))
            {
                view.value = Value::text(text);
            }
            cells.insert(column.key.clone(), view);
        }
        Some(ViewRow {
            index: Some(index),
            file: Some(file.name.clone()),
            source: Some(row.source),
            sheet: file.sheet.clone(),
            number: Some(row.number),
            state: match verdict.state {
                State::New => "new",
                State::Changed => "changed",
                State::Same => "same",
                State::Error => "error",
            },
            excluded: self.is_out(index),
            applied: self.is_applied(index),
            key: verdict.key,
            cells,
            errors: verdict.errors,
        })
    }

    /// 기존 행이 없는 행을 새 행으로 채울 수 있는지. 기존 자료를 모르면 추가할 때만 새 행이 분명하다.
    fn fills(&self) -> bool {
        self.known.is_some() || self.plan.mode == Mode::Append
    }

    /// 셀을 고치고 그 행과 키가 겹친 행을 다시 검사한다. 앱이나 서버가 그 행에 알린 결과는 버린다.
    pub fn edit(&mut self, index: u32, key: &str, text: &str) -> Result<Affected, FileError> {
        let column = self
            .columns
            .iter()
            .position(|column| column.key == key)
            .ok_or_else(|| FileError::option("key"))?;
        let old = self
            .key_of(index)
            .ok_or_else(|| FileError::option("index"))?;
        let cell = self
            .converter
            .as_mut()
            .and_then(|converter| converter.edit(column, text));
        if let Some(row) = self.rows.get_mut(index as usize)
            && let Some(cell) = cell
        {
            row.cells[column] = cell;
        }
        self.edits.insert((index, key.to_owned()), text.to_owned());
        self.failures.remove(&index);
        self.marks.remove(&index);
        let new = self.key_of(index).flatten();
        let mut touched = vec![index];
        if old != new {
            touched.extend(self.twins(old.as_deref(), index));
            touched.extend(self.twins(new.as_deref(), index));
            if let Some(keys) = &mut self.keys {
                if let Some(old) = &old {
                    keys.remove(old, index);
                }
                if let Some(new) = new {
                    keys.add(new, index);
                }
            }
            self.find_missing();
        }
        Ok(self.affected(&touched))
    }

    /// 행을 빼거나 되돌린다. 키가 겹친 행도 다시 검사한다. 이미 반영한 행은 바꾸지 않는다.
    pub fn exclude(&mut self, index: u32, on: bool) -> Result<Affected, FileError> {
        let key = self
            .key_of(index)
            .ok_or_else(|| FileError::option("index"))?;
        if !self.is_applied(index)
            && let Some(excluded) = self.excluded.get_mut(index as usize)
        {
            *excluded = on;
        }
        let mut touched = vec![index];
        touched.extend(self.twins(key.as_deref(), index));
        Ok(self.affected(&touched))
    }

    /// 이미 반영한 행을 알린다. 뺀 행처럼 다시 내보내지 않으며 되돌릴 수 없다. 없는 순번은 지나친다.
    pub fn mark_applied(&mut self, indexes: &[u32]) {
        for index in indexes {
            if let Some(applied) = self.applied.get_mut(*index as usize) {
                *applied = true;
            }
        }
        self.judge_all();
    }

    /// 앱의 검사 함수나 서버가 알린 오류를 붙인다. `key`가 비어 있으면 행의 오류다.
    pub fn fail(
        &mut self,
        index: u32,
        key: &str,
        code: &str,
        message: &str,
    ) -> Result<(), FileError> {
        if index as usize >= self.rows.len() {
            return Err(FileError::option("index"));
        }
        self.failures.entry(index).or_default().push(RowError {
            key: (!key.is_empty()).then(|| key.to_owned()),
            error: CellError {
                message: (!message.is_empty()).then(|| message.to_owned()),
                ..CellError::new(CellCode::from_code(code))
            },
        });
        self.refresh(index);
        Ok(())
    }

    fn key_of(&self, index: u32) -> Option<Option<Arc<str>>> {
        self.rows
            .get(index as usize)
            .map(|row| self.judge().key(row))
    }

    fn twins(&self, key: Option<&str>, index: u32) -> Vec<u32> {
        self.keys.as_ref().map_or_else(Vec::new, |keys| {
            keys.twins(key, index, usize::MAX, |_| true)
        })
    }

    fn affected(&mut self, touched: &[u32]) -> Affected {
        for index in touched {
            self.refresh(*index);
        }
        Affected {
            rows: touched
                .iter()
                .take(MAX_AFFECTED)
                .filter_map(|index| self.view(*index))
                .collect(),
            counts: self.totals(),
        }
    }

    /// 반영할 행. 순서대로 JSON 배열로 쓸 수 있다.
    pub fn output(&self, only: Only) -> Output<'_> {
        Output { check: self, only }
    }

    /// 오류 목록을 CSV로 쓴다. 파일, 시트, 원본 행 번호, 열과 까닭이며 셀 값은 없다.
    ///
    /// `titles`는 코드의 문구다. 머리글은 `FILE`, `SHEET`, `ROW`, `COLUMN`, `REASON`으로 바꾸고
    /// 열 이름은 `COLUMN:키`로 준다. 열 이름이 없으면 원본의 머리글을 쓴다.
    pub fn errors_csv(&self, titles: &HashMap<String, String>) -> Result<Vec<u8>, FileError> {
        let title = |code: &str, fallback: &str| {
            titles
                .get(code)
                .map_or_else(|| fallback.to_owned(), Clone::clone)
        };
        let columns = [
            ("FILE", "파일"),
            ("SHEET", "시트"),
            ("ROW", "행"),
            ("COLUMN", "열"),
            ("REASON", "까닭"),
        ]
        .into_iter()
        .map(|(code, fallback)| OutColumn {
            key: code.to_owned(),
            title: title(code, fallback),
            ..OutColumn::default()
        })
        .collect();
        let mut rows = Vec::new();
        for (index, state) in self.states.iter().enumerate() {
            if *state != State::Error {
                continue;
            }
            let (Some(row), Some(verdict)) = (self.rows.get(index), self.verdict(count(index)))
            else {
                continue;
            };
            let Some(file) = self.files.get(row.source as usize) else {
                continue;
            };
            for error in verdict.errors {
                let code = error.error.code.as_str();
                let reason = error
                    .error
                    .message
                    .clone()
                    .unwrap_or_else(|| title(code, code));
                let column = error.key.map_or_else(String::new, |key| {
                    let header = self
                        .header(row.source as usize, &key)
                        .unwrap_or(key.as_str())
                        .to_owned();
                    title(&format!("COLUMN:{key}"), &header)
                });
                rows.push(vec![
                    Value::text(&file.name),
                    Value::text(file.sheet.as_deref().unwrap_or("")),
                    Value::Number(f64::from(row.number)),
                    Value::text(&column),
                    Value::text(&reason),
                ]);
            }
        }
        write(
            &OutBook {
                sheets: vec![OutSheet {
                    name: "오류".to_owned(),
                    columns,
                    rows,
                    ..OutSheet::default()
                }],
            },
            &WriteOptions {
                format: Format::Csv,
                ..WriteOptions::default()
            },
        )
    }

    fn header(&self, source: usize, key: &str) -> Option<&str> {
        let file = self.files.get(source)?;
        let entry = file.mapping.iter().find(|entry| entry.key == key)?;
        file.table.headers.get(entry.header).map(String::as_str)
    }
}

fn blank_view(value: Value) -> ViewCell {
    ViewCell {
        value,
        raw: None,
        code: None,
        note: None,
        before: None,
        candidates: Vec::new(),
        places: Vec::new(),
        message: None,
        edited: false,
        kept: false,
    }
}

/// 반영할 `{ index, state, key, row }`의 목록. 20만 행의 값을 한 번 더 만들지 않고 바로 JSON으로 쓴다.
pub struct Output<'a> {
    check: &'a Check,
    only: Only,
}

struct OutputRow<'a> {
    check: &'a Check,
    index: usize,
    state: State,
}

struct OutputCells<'a>(&'a OutputRow<'a>);

impl Serialize for Output<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let check = self.check;
        let broken = if self.only == Only::Clean {
            check.broken_files()
        } else {
            HashSet::new()
        };
        serializer.collect_seq(
            check
                .states
                .iter()
                .enumerate()
                .filter(|(index, state)| {
                    !check.is_out(count(*index))
                        && !check.is_in(*index, &broken)
                        && (self.only == Only::All
                            || match state {
                                State::New | State::Changed => true,
                                // 서버가 범위 전체를 지우고 넣는 방식이어도 자료를 잃지 않게 한다.
                                State::Same => check.plan.mode == Mode::Replace,
                                State::Error => false,
                            })
                })
                .map(|(index, state)| OutputRow {
                    check,
                    index,
                    state: *state,
                }),
        )
    }
}

impl Serialize for OutputRow<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let key = self
            .check
            .rows
            .get(self.index)
            .and_then(|row| self.check.judge().key(row));
        let mut map = serializer.serialize_map(Some(4))?;
        map.serialize_entry("index", &self.index)?;
        map.serialize_entry("state", &self.state)?;
        map.serialize_entry("key", &key)?;
        map.serialize_entry("row", &OutputCells(self))?;
        map.end()
    }
}

impl Serialize for OutputCells<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let OutputRow { check, index, .. } = self.0;
        let judge = check.judge();
        let mut map = serializer.serialize_map(None)?;
        let row = check.rows.get(*index);
        // 기존 값을 두는 열은 보내지 않는다. 새 행에서는 기본값이나 `null`로 채운다.
        let new = row.is_some_and(|row| {
            check.fills()
                && judge.key(row).is_none_or(|key| {
                    check
                        .known
                        .as_ref()
                        .is_none_or(|known| known.get(&key).is_none())
                })
        });
        for (at, (cell, column)) in row
            .iter()
            .flat_map(|row| &row.cells)
            .zip(&check.columns)
            .enumerate()
        {
            if !cell.value.is_missing() {
                map.serialize_entry(&column.key, &cell.value)?;
            } else if new && cell.error.is_none() {
                let fresh = judge.fresh(at);
                if !fresh.value.is_missing() {
                    map.serialize_entry(&column.key, &fresh.value)?;
                }
            }
        }
        map.end()
    }
}
