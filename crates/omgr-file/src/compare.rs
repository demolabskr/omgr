//! 바꾼 행과 기존 자료의 비교.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::convert::{
    CellCode, CellError, ColumnRule, Converted, ConvertedCell, ConvertedRow, RowPlace, ValueType,
};
use crate::decimal::Decimal;
use crate::error::count;
use crate::stamp::Stamp;
use crate::value::Value;

/// 반영 방식.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Append,
    Replace,
    Update,
    Upsert,
    Compare,
}

impl Mode {
    /// 파일에 없는 기존 행을 알리는지.
    pub(crate) fn lists_missing(self) -> bool {
        matches!(self, Self::Replace | Self::Compare)
    }
}

/// 기존 행. 열의 키와 값이다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Existing(pub HashMap<String, Value>);

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    #[default]
    New,
    Changed,
    Same,
    Error,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Change {
    pub key: String,
    pub before: Value,
    pub after: Value,
}

/// 행의 오류. 열을 정할 수 없으면 `key`가 없다.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct RowError {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    #[serde(flatten)]
    pub error: CellError,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct ComparedRow {
    /// [`Converted::rows`]의 순번.
    pub index: u32,
    pub state: State,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<Arc<str>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub changes: Vec<Change>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub errors: Vec<RowError>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(default)]
pub struct Counts {
    pub new: u32,
    pub changed: u32,
    pub same: u32,
    pub error: u32,
    pub missing: u32,
}

impl Counts {
    pub(crate) fn add(&mut self, state: State) {
        match state {
            State::New => self.new += 1,
            State::Changed => self.changed += 1,
            State::Same => self.same += 1,
            State::Error => self.error += 1,
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Comparison {
    pub rows: Vec<ComparedRow>,
    /// 파일에 없는 기존 행의 키. `replace`와 `compare`에만 있다.
    pub missing: Vec<Arc<str>>,
    pub counts: Counts,
}

/// 기존 자료와 견준다. 바꿀 때와 같은 방식을 넘긴다.
///
/// 기존 자료의 값에 키가 없는 행은 견줄 수 없어 지나친다.
pub fn compare(converted: &Converted, existing: &[Existing], mode: Mode) -> Comparison {
    let judge = Judge::new(&converted.columns, converted.row_key.as_deref(), mode);
    let keys = Keys::new(&judge, &converted.rows);
    let known = Known::new(converted.row_key.as_deref(), existing.to_vec());
    let mut counts = Counts::default();
    let rows = converted
        .rows
        .iter()
        .enumerate()
        .map(|(index, row)| {
            let index = count(index);
            let key = judge.key(row);
            let twins = keys.twins(key.as_deref(), index, MAX_PLACES, |_| true);
            let row = judge.row(index, row, key, &twins, &converted.rows, Some(&known));
            counts.add(row.state);
            row
        })
        .collect();
    let missing = if mode.lists_missing() {
        known.missing(&keys)
    } else {
        Vec::new()
    };
    counts.missing = count(missing.len());
    Comparison {
        rows,
        missing,
        counts,
    }
}

/// 기존 자료와 키의 색인.
pub(crate) struct Known {
    rows: Vec<Existing>,
    index: HashMap<Arc<str>, usize>,
    /// 키가 있는 행의 순서.
    order: Vec<Arc<str>>,
    /// 둘 이상의 행이 가진 키.
    repeated: HashSet<Arc<str>>,
}

impl Known {
    pub(crate) fn new(row_key: Option<&str>, rows: Vec<Existing>) -> Self {
        let mut index = HashMap::with_capacity(rows.len());
        let mut order = Vec::with_capacity(rows.len());
        let mut repeated = HashSet::new();
        for (at, row) in rows.iter().enumerate() {
            if let Some(key) = row_key
                .and_then(|name| row.0.get(name))
                .and_then(Value::key)
            {
                if index.insert(key.clone(), at).is_none() {
                    order.push(key);
                } else {
                    repeated.insert(key);
                }
            }
        }
        Self {
            rows,
            index,
            order,
            repeated,
        }
    }

    fn is_repeated(&self, key: &str) -> bool {
        self.repeated.contains(key)
    }

    pub(crate) fn get(&self, key: &str) -> Option<&Existing> {
        self.index.get(key).and_then(|at| self.rows.get(*at))
    }

    pub(crate) fn missing(&self, keys: &Keys) -> Vec<Arc<str>> {
        self.order
            .iter()
            .filter(|key| !keys.0.contains_key(*key))
            .cloned()
            .collect()
    }
}

/// 파일 안의 키와 그 키를 가진 행. 대부분 하나뿐이므로 첫 행은 따로 둔다.
pub(crate) struct Keys(HashMap<Arc<str>, (u32, Vec<u32>)>);

impl Keys {
    pub(crate) fn new(judge: &Judge<'_>, rows: &[ConvertedRow]) -> Self {
        let mut keys = Self(HashMap::with_capacity(rows.len()));
        for (index, row) in rows.iter().enumerate() {
            if let Some(key) = judge.key(row) {
                keys.add(key, count(index));
            }
        }
        keys
    }

    pub(crate) fn add(&mut self, key: Arc<str>, index: u32) {
        self.0
            .entry(key)
            .and_modify(|(_, others)| others.push(index))
            .or_insert((index, Vec::new()));
    }

    pub(crate) fn contains(&self, key: &str) -> bool {
        self.0.contains_key(key)
    }

    pub(crate) fn remove(&mut self, key: &str, index: u32) {
        let Some((first, others)) = self.0.get_mut(key) else {
            return;
        };
        if *first != index {
            others.retain(|other| *other != index);
        } else if others.is_empty() {
            self.0.remove(key);
        } else {
            *first = others.remove(0);
        }
    }

    /// 같은 키를 가진 다른 행 가운데 `keep`이 참인 것. 앞에서부터 `limit`개까지 찾는다.
    ///
    /// 행 키를 잘못 골라 수십만 행의 키가 같아도 행마다 모두 훑지 않게 한다.
    pub(crate) fn twins(
        &self,
        key: Option<&str>,
        index: u32,
        limit: usize,
        keep: impl Fn(u32) -> bool,
    ) -> Vec<u32> {
        match key.and_then(|key| self.0.get(key)) {
            // 겹치지 않은 행에서는 할당하지 않는다.
            None => Vec::new(),
            Some((first, others)) if others.is_empty() && *first == index => Vec::new(),
            Some((first, others)) => std::iter::once(first)
                .chain(others)
                .copied()
                .filter(|other| *other != index && keep(*other))
                .take(limit)
                .collect(),
        }
    }
}

/// 겹친 행의 자리를 알리는 최대 수.
pub(crate) const MAX_PLACES: usize = 10;

/// 행 하나의 상태를 정한다.
pub(crate) struct Judge<'a> {
    columns: &'a [ColumnRule],
    row_key: Option<&'a str>,
    key_column: Option<usize>,
    mode: Mode,
}

impl<'a> Judge<'a> {
    pub(crate) fn new(columns: &'a [ColumnRule], row_key: Option<&'a str>, mode: Mode) -> Self {
        Self {
            columns,
            row_key,
            key_column: row_key.and_then(|key| columns.iter().position(|column| column.key == key)),
            mode,
        }
    }

    pub(crate) fn key(&self, row: &ConvertedRow) -> Option<Arc<str>> {
        row.cells.get(self.key_column?)?.value.key()
    }

    /// 새 행에서 비어 있는 값을 채운다.
    pub(crate) fn fresh(&self, column: usize) -> ConvertedCell {
        self.columns
            .get(column)
            .map_or_else(ConvertedCell::default, ColumnRule::fresh)
    }

    /// `known`이 `None`이면 기존 자료를 아직 모른다. 서버 처리 표가 그렇다.
    pub(crate) fn row(
        &self,
        index: u32,
        row: &ConvertedRow,
        key: Option<Arc<str>>,
        twins: &[u32],
        rows: &[ConvertedRow],
        known: Option<&Known>,
    ) -> ComparedRow {
        let mut errors: Vec<RowError> = row
            .cells
            .iter()
            .zip(self.columns)
            .filter_map(|(cell, column)| {
                cell.error.as_ref().map(|error| RowError {
                    key: Some(column.key.clone()),
                    error: (**error).clone(),
                })
            })
            .collect();
        let mut add = |code: CellCode, places: Vec<RowPlace>| {
            errors.push(RowError {
                key: self.key_column.and(self.row_key).map(str::to_owned),
                error: CellError {
                    places,
                    ..CellError::new(code)
                },
            });
        };
        let key_failed = self
            .key_column
            .and_then(|column| row.cells.get(column))
            .is_some_and(|cell| cell.error.is_some());
        let found = match (&key, known) {
            (Some(key), Some(known)) => known.get(key),
            _ => None,
        };
        // 기존 행이 둘이면 어느 행과 견줄지 정할 수 없다. 파일에서는 고칠 수 없으므로 먼저 알린다.
        let ambiguous = key
            .as_deref()
            .is_some_and(|key| known.is_some_and(|known| known.is_repeated(key)));
        if ambiguous {
            add(CellCode::KeyAmbiguous, Vec::new());
        } else if key.is_none() {
            // 추가할 때는 키 열을 연결하지 않아도 된다. 저장하면서 키를 만드는 시스템이 있다.
            let needed = match self.mode {
                Mode::Append => self.key_column.is_some(),
                _ => true,
            };
            if needed && !key_failed {
                add(CellCode::KeyMissing, Vec::new());
            }
        } else if !twins.is_empty() {
            let places = twins
                .iter()
                .take(MAX_PLACES)
                .filter_map(|twin| {
                    rows.get(*twin as usize).map(|other| RowPlace {
                        index: *twin,
                        source: other.source,
                        number: other.number,
                    })
                })
                .collect();
            add(CellCode::KeyDuplicate, places);
        } else if self.mode == Mode::Append && found.is_some() {
            add(CellCode::KeyExists, Vec::new());
        } else if self.mode == Mode::Update && known.is_some() && found.is_none() {
            add(CellCode::KeyNotFound, Vec::new());
        }

        let mut changes = Vec::new();
        let state = if ambiguous {
            State::Error
        } else if let Some(existing) = found {
            for (cell, column) in row.cells.iter().zip(self.columns) {
                if cell.value.is_missing() {
                    self.keep(column, existing, cell, &mut errors);
                    continue;
                }
                let before = existing.0.get(&column.key).unwrap_or(&Value::Null);
                if !same(column, before, &cell.value) {
                    changes.push(Change {
                        key: column.key.clone(),
                        before: before.clone(),
                        after: cell.value.clone(),
                    });
                }
            }
            if changes.is_empty() {
                State::Same
            } else {
                State::Changed
            }
        } else {
            // 기존 행이 있는지 모르면 빈 값을 서버가 판단하게 둔다.
            if (known.is_some() || self.mode == Mode::Append) && self.mode != Mode::Update {
                for (column, cell) in row.cells.iter().enumerate() {
                    if cell.value.is_missing()
                        && cell.error.is_none()
                        && Some(column) != self.key_column
                        && let Some(error) = self.fresh(column).error
                    {
                        errors.push(RowError {
                            key: self.columns.get(column).map(|rule| rule.key.clone()),
                            error: *error,
                        });
                    }
                }
            }
            State::New
        };
        ComparedRow {
            index,
            state: if errors.is_empty() {
                state
            } else {
                State::Error
            },
            key,
            changes,
            errors,
        }
    }

    /// 기존 값을 그대로 둘 때도 필수값은 있어야 한다.
    fn keep(
        &self,
        column: &ColumnRule,
        existing: &Existing,
        cell: &ConvertedCell,
        errors: &mut Vec<RowError>,
    ) {
        let blank = || {
            existing.0.get(&column.key).is_none_or(|value| match value {
                Value::Missing | Value::Null => true,
                Value::Text(text) => text.is_empty(),
                _ => false,
            })
        };
        if column.required && cell.error.is_none() && blank() {
            errors.push(RowError {
                key: Some(column.key.clone()),
                error: CellError::new(CellCode::Required),
            });
        }
    }
}

/// 자료형의 표현 차이를 빼고 같은 값인지. `null`과 빈 글자는 다르다.
fn same(column: &ColumnRule, before: &Value, after: &Value) -> bool {
    let (before_text, after_text) = match (before, after) {
        (Value::Missing | Value::Null, Value::Missing | Value::Null) => return true,
        (Value::Missing | Value::Null, _) | (_, Value::Missing | Value::Null) => return false,
        (Value::Number(before), Value::Number(after)) => return before == after,
        (Value::Text(before), Value::Text(after)) if before == after => return true,
        _ => (before.label(), after.label()),
    };
    match column.kind {
        _ if column.identifier => before_text == after_text,
        // 고정밀 십진수는 글자다. `1.20`과 1.2는 같은 수다.
        ValueType::Number => Decimal::parse(&before_text)
            .zip(Decimal::parse(&after_text))
            .is_some_and(|(before, after)| before.same(&after)),
        ValueType::Date | ValueType::Datetime | ValueType::Time => {
            match (
                Stamp::parse(&before_text, None),
                Stamp::parse(&after_text, None),
            ) {
                (Ok(before), Ok(after)) if column.kind == ValueType::Date => {
                    before.only_date() == after.only_date()
                }
                (Ok(before), Ok(after)) => match (before.instant(), after.instant()) {
                    (Some(before), Some(after)) => before == after,
                    _ => before == after,
                },
                _ => false,
            }
        }
        _ => before_text == after_text,
    }
}
