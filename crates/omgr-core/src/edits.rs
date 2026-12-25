//! 저장하지 않은 변경과 그 처리 상태.
//!
//! 값이 같은지만 견주고 내용은 해석하지 않는다. 시각, 난수와 통신은 부르는 쪽이 맡는다.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

/// 열 키와 값.
pub type Values<V> = BTreeMap<String, V>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    New,
    Changed,
    Deleted,
}

/// 새 행을 둘 자리.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    First,
    Last,
}

/// 처리 상태. 여러 가지에 해당하면 사용자가 먼저 풀어야 할 것을 보인다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Idle,
    Checking,
    Invalid,
    Saving,
    Failed,
    Conflict,
    Waiting,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Change<V> {
    pub key: String,
    pub kind: Kind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<V>,
    pub values: Values<V>,
    pub before: Values<V>,
}

/// 앱의 저장 함수에 넘기는 묶음. 답을 받지 못했으면 같은 묶음을 그대로 다시 보낸다.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Batch<V> {
    pub request_id: String,
    pub changes: Vec<Change<V>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Saved,
    Failed,
    Conflict,
    Waiting,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Problem {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default)]
    pub message: String,
}

/// 행 하나를 저장한 결과. `version`과 `current`는 볼 수 있는 열만 담는다.
#[derive(Debug, Clone, PartialEq)]
pub struct Saved<V> {
    pub key: String,
    pub status: Status,
    /// 저장한 뒤의 행이나 충돌한 지금의 행.
    pub row: Option<Values<V>>,
    pub version: Option<V>,
    pub errors: Vec<Problem>,
    pub code: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
struct Cell<V> {
    before: V,
    value: V,
    error: Option<String>,
    /// 서버가 확인 중인 순번.
    check: Option<u64>,
    /// 다른 사용자가 바꾼 지금의 값. 안쪽이 `None`이면 볼 수 없는 값이다.
    current: Option<Option<V>>,
}

impl<V> Cell<V> {
    fn new(before: V, value: V) -> Self {
        Self {
            before,
            value,
            error: None,
            check: None,
            current: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
struct Row<V> {
    kind: Kind,
    place: Place,
    version: Option<V>,
    cells: BTreeMap<String, Cell<V>>,
    /// 행 전체의 오류.
    error: Option<String>,
    /// 저장하지 못한 까닭의 코드.
    failed: Option<String>,
    /// 셀 하나로 나타낼 수 없는 충돌. 지우려던 행이 바뀌었거나 이미 지워졌다.
    clash: bool,
    gone: bool,
    /// 사용자가 다시 누르기 전에는 저절로 저장하지 않는다.
    held: bool,
    /// 판만 맞춰 다시 보낸 적이 있다.
    merged: bool,
    /// 승인을 기다리는 새 행을 그 뒤에 더 고쳤다. 청한 값이고, 행이 생길 때까지 보내지 않는다.
    asked: Option<Values<V>>,
}

impl<V> Row<V> {
    fn new(kind: Kind, version: Option<V>) -> Self {
        Self {
            kind,
            place: Place::First,
            version,
            cells: BTreeMap::new(),
            error: None,
            failed: None,
            clash: false,
            gone: false,
            held: false,
            merged: false,
            asked: None,
        }
    }

    fn conflicted(&self) -> bool {
        self.clash || self.gone || self.cells.values().any(|cell| cell.current.is_some())
    }

    fn invalid(&self) -> bool {
        self.kind != Kind::Deleted
            && (self.error.is_some() || self.cells.values().any(|cell| cell.error.is_some()))
    }

    fn checking(&self) -> bool {
        self.kind != Kind::Deleted && self.cells.values().any(|cell| cell.check.is_some())
    }

    fn state(&self, saving: bool) -> State {
        if saving {
            State::Saving
        } else if self.asked.is_some() {
            State::Waiting
        } else if self.conflicted() {
            State::Conflict
        } else if self.invalid() {
            State::Invalid
        } else if self.failed.is_some() {
            State::Failed
        } else if self.checking() {
            State::Checking
        } else {
            State::Idle
        }
    }

    fn sendable(&self) -> bool {
        self.asked.is_none() && !self.conflicted() && !self.invalid() && !self.checking()
    }

    /// 다시 고쳤으면 앞선 실패는 지난 일이다.
    fn touch(&mut self) {
        self.failed = None;
        self.held = false;
        self.merged = false;
    }
}

struct Sent<V> {
    batch: Batch<V>,
    /// 답을 기다리는 중이다. 아니면 답을 받지 못해 다시 보내야 한다.
    open: bool,
    /// 한 번이라도 답을 잃어 서버가 처리했는지 모르는 묶음이다. 다시 보내는 동안에도 그대로다.
    lost: bool,
    /// 답을 받은 행. 묶음은 같은 내용으로 다시 보내야 하므로 빼지 않고 적어 둔다.
    settled: BTreeSet<String>,
}

impl<V> Sent<V> {
    /// 아직 답을 받지 못한 행.
    fn pending(&self) -> impl Iterator<Item = &Change<V>> {
        let changes = self.batch.changes.iter();
        changes.filter(|change| !self.settled.contains(&change.key))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CellView<V> {
    pub before: V,
    pub value: V,
    pub state: State,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// 충돌한 지금의 값. 볼 수 없으면 빈다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<V>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RowView<V> {
    pub key: String,
    pub kind: Kind,
    pub state: State,
    /// 답을 잃어 서버가 처리했는지 모르는 저장에 든 행이다. 다시 보내 답을 받을 때까지 참이다.
    pub lost: bool,
    pub place: Place,
    pub cells: BTreeMap<String, CellView<V>>,
    pub gone: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Counts {
    /// 저장하지 않은 행. 승인을 기다리는 행은 세지 않는다.
    pub rows: usize,
    pub cells: usize,
    pub new: usize,
    pub changed: usize,
    pub deleted: usize,
    pub checking: usize,
    pub invalid: usize,
    pub saving: usize,
    pub failed: usize,
    pub conflict: usize,
    pub waiting: usize,
    /// 지금 보낼 수 있는 행.
    pub ready: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Snapshot<V> {
    pub rows: Vec<RowView<V>>,
    pub counts: Counts,
    /// 답을 기다리거나 답을 잃어 다시 보낼 수 있는 저장. 보내는 쪽이 실제로 보낸 내용을 이것이 있는 동안 갖고 있는다.
    pub requests: Vec<String>,
}

/// 저장한 답을 받아 화면과 자료에서 할 일.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Settled<V> {
    /// 저장된 행. 값은 서버가 준 행이 있으면 그것, 없으면 보낸 값이다.
    pub saved: Vec<SavedRow<V>>,
    /// 답에 없는 행. 서버가 처리했는지 알 수 없어 같은 묶음으로 다시 물어야 한다.
    pub missing: Vec<String>,
    /// 다시 보낸 묶음에서 이미 답을 받았던 행. 이번 답은 쓰지 않는다.
    pub skipped: Vec<String>,
    /// 판만 맞춰 바로 다시 보내도 되는 행이 있다.
    pub retry: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SavedRow<V> {
    pub key: String,
    pub kind: Kind,
    pub place: Place,
    pub values: Values<V>,
    pub before: Values<V>,
}

/// 충돌을 푸는 방법.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Choice {
    /// 지금 값을 쓰고 내 입력을 버린다.
    Current,
    /// 지금 판을 기준으로 내 입력을 저장한다.
    Mine,
}

/// 승인을 기다리는 변경.
struct Asked<V> {
    kind: Kind,
    before: Values<V>,
    values: Values<V>,
}

pub struct Edits<V> {
    /// 새 행의 임시 키 앞에 붙이는 글자. 자료의 키와 겹치지 않게 부르는 쪽이 정한다.
    prefix: String,
    rows: BTreeMap<String, Row<V>>,
    /// 고친 순서. 저장도 이 순서로 보낸다.
    order: Vec<String>,
    /// 승인을 기다리는 값. 셀에는 원래 값을 보인다.
    waiting: BTreeMap<String, Asked<V>>,
    sent: Vec<Sent<V>>,
    checks: u64,
    added: u64,
}

impl<V> Default for Edits<V> {
    fn default() -> Self {
        Self {
            prefix: "omgr-new-".to_owned(),
            rows: BTreeMap::new(),
            order: Vec::new(),
            waiting: BTreeMap::new(),
            sent: Vec::new(),
            checks: 0,
            added: 0,
        }
    }
}

impl<V: Clone + PartialEq> Edits<V> {
    #[must_use]
    pub fn with_prefix(prefix: String) -> Self {
        Self {
            prefix,
            ..Self::default()
        }
    }

    // ── 고치기 ───────────────────────────────────────────────

    /// 셀 하나의 값을 정한다. `before`와 `version`은 화면이 갖고 있던 값이다.
    /// 처음 값으로 돌아오면 변경에서 뺀다. 실제로 달라졌으면 `true`다.
    pub fn set(
        &mut self,
        key: &str,
        column: &str,
        before: V,
        value: V,
        version: Option<V>,
    ) -> bool {
        let sent = self.sent_value(key, column).cloned();
        let known = self.rows.get(key).and_then(|row| row.cells.get(column));
        // 충돌한 셀을 다시 입력하면 다른 사용자가 바꾼 지금 값을 보고 정한 것이다.
        let start = known
            .map_or(&before, |cell| match &cell.current {
                Some(Some(current)) => current,
                _ => &cell.before,
            })
            .clone();
        let shown = known.map_or(&before, |cell| &cell.value);
        if *shown == value {
            return false;
        }
        self.stop_waiting(key, column);
        if !self.rows.contains_key(key) {
            self.order.push(key.to_owned());
        }
        let row = self
            .rows
            .entry(key.to_owned())
            .or_insert_with(|| Row::new(Kind::Changed, version));
        row.touch();
        if row.kind == Kind::Deleted {
            row.kind = Kind::Changed;
        }
        // 보낸 값과 다르면 처음 값으로 돌아왔어도 저장해야 한다.
        if row.kind == Kind::Changed && start == value && sent.is_none() {
            row.cells.remove(column);
        } else {
            row.cells.insert(column.to_owned(), Cell::new(start, value));
        }
        self.drop_if_done(key);
        true
    }

    /// 승인을 기다리던 셀의 표시를 지운다. 같은 행의 다른 셀은 계속 기다린다.
    fn stop_waiting(&mut self, key: &str, column: &str) -> bool {
        let Some(asked) = self.waiting.get_mut(key) else {
            return false;
        };
        let known = asked.values.remove(column).is_some();
        if asked.kind != Kind::Changed || asked.values.is_empty() {
            self.waiting.remove(key);
        }
        known
    }

    /// 새 행을 만들고 임시 키를 돌려준다.
    pub fn add(&mut self, values: Values<V>, empty: V, place: Place) -> String {
        self.added += 1;
        let key = format!("{}{}", self.prefix, self.added);
        let mut row = Row::new(Kind::New, None);
        row.place = place;
        row.cells = values
            .into_iter()
            .map(|(column, value)| (column, Cell::new(empty.clone(), value)))
            .collect();
        self.rows.insert(key.clone(), row);
        self.order.push(key.clone());
        key
    }

    /// 지울 행으로 표시한다. 저장하지 않은 새 행은 바로 없앤다. 저장 중인 행은 두고 `false`다.
    pub fn remove(&mut self, key: &str, version: Option<V>) -> bool {
        if self.is_sent(key) {
            return false;
        }
        self.waiting.remove(key);
        match self.rows.get_mut(key) {
            Some(row) if row.kind == Kind::New => self.forget(key),
            Some(row) => {
                row.touch();
                row.kind = Kind::Deleted;
            }
            None => {
                self.rows
                    .insert(key.to_owned(), Row::new(Kind::Deleted, version));
                self.order.push(key.to_owned());
            }
        }
        true
    }

    /// 지우려던 행을 되살린다. 그 전에 고친 값은 남는다.
    pub fn restore(&mut self, key: &str) -> bool {
        if self.is_sent(key) {
            return false;
        }
        let Some(row) = self.rows.get_mut(key) else {
            return false;
        };
        if row.kind != Kind::Deleted {
            return false;
        }
        row.touch();
        row.clash = false;
        row.kind = Kind::Changed;
        self.drop_if_done(key);
        true
    }

    /// 고친 것을 버린다. `column`이 없으면 행 전체다.
    /// 저장 중이던 행이면 서버에 반영됐을 수 있으므로 답을 받을 때까지 기다린다.
    /// 답을 받지 못한 저장에 든 행은 버릴 수 없다. 다시 보내 반영됐는지부터 확인해야 한다.
    pub fn discard(&mut self, key: &str, column: Option<&str>) -> bool {
        if self.is_sent(key) && !self.is_open(key) {
            return false;
        }
        let Some(row) = self.rows.get_mut(key) else {
            return match column {
                Some(column) => self.stop_waiting(key, column),
                None => self.waiting.remove(key).is_some(),
            };
        };
        match column {
            Some(column) if row.kind != Kind::New => {
                if row.cells.remove(column).is_none() {
                    return self.stop_waiting(key, column);
                }
                row.touch();
                self.drop_if_done(key);
            }
            Some(_) => return false,
            None => self.forget(key),
        }
        true
    }

    /// 모두 버린다. 답을 받지 못한 저장이 있었으면 `true`이고 자료를 다시 받아야 한다.
    /// 답을 기다리는 저장은 남긴다. 저장된 값을 화면에 옮겨야 한다.
    pub fn clear(&mut self) -> bool {
        let count = self.sent.len();
        self.rows.clear();
        self.order.clear();
        self.waiting.clear();
        self.sent.retain(|sent| sent.open);
        self.sent.len() < count
    }

    /// 보낸 것까지 모두 잊는다.
    pub fn reset(&mut self) {
        self.clear();
        self.sent.clear();
    }

    /// 더는 할 수 없는 변경을 버린다. 답을 받지 못한 저장에 들었어도 다시 묻지 않는다.
    /// `column`을 주면 그 셀만 버리고 나머지는 새 요청으로 저장하게 남긴다.
    pub fn abandon(&mut self, key: &str, column: Option<&str>) -> bool {
        let known = match column {
            None => {
                let known = self.rows.contains_key(key);
                self.forget(key);
                self.waiting.remove(key).is_some() || known
            }
            Some(column) => {
                let row = self.rows.get_mut(key);
                let known = row.is_some_and(|row| row.cells.remove(column).is_some());
                self.drop_if_done(key);
                self.stop_waiting(key, column) || known
            }
        };
        for sent in self.sent.iter_mut().filter(|sent| !sent.open) {
            sent.settled.insert(key.to_owned());
        }
        self.sent.retain(|sent| sent.pending().next().is_some());
        known
    }

    fn forget(&mut self, key: &str) {
        self.rows.remove(key);
        self.order.retain(|other| other != key);
    }

    /// 고친 값이 남지 않은 행을 뺀다.
    fn drop_if_done(&mut self, key: &str) {
        let done = self
            .rows
            .get(key)
            .is_some_and(|row| row.kind == Kind::Changed && row.cells.is_empty() && !row.gone);
        if done {
            self.forget(key);
        }
    }

    // ── 검증 ─────────────────────────────────────────────────

    /// 검증한 결과로 바꾼다. `column`이 없으면 행 전체의 오류다.
    pub fn set_error(&mut self, key: &str, column: Option<&str>, message: Option<String>) {
        let Some(row) = self.rows.get_mut(key) else {
            return;
        };
        match column {
            None => row.error = message,
            Some(column) => {
                if let Some(cell) = row.cells.get_mut(column) {
                    cell.error = message;
                }
            }
        }
    }

    /// 서버의 확인을 시작하고 순번을 돌려준다. 앞선 확인의 답은 버리게 된다.
    pub fn begin_check(&mut self, key: &str, column: &str) -> Option<u64> {
        let cell = self.rows.get_mut(key)?.cells.get_mut(column)?;
        self.checks += 1;
        cell.check = Some(self.checks);
        Some(self.checks)
    }

    /// 확인한 답을 받는다. 그사이 값이 바뀌었으면 `false`이고 아무것도 바꾸지 않는다.
    pub fn end_check(
        &mut self,
        key: &str,
        column: &str,
        ticket: u64,
        message: Option<String>,
    ) -> bool {
        let cell = self
            .rows
            .get_mut(key)
            .and_then(|row| row.cells.get_mut(column))
            .filter(|cell| cell.check == Some(ticket));
        let Some(cell) = cell else {
            return false;
        };
        cell.check = None;
        cell.error = message;
        true
    }

    /// 기다리던 확인을 모두 그만둔다. 답을 받을 곳이 사라졌다.
    pub fn stop_checks(&mut self) {
        for cell in self
            .rows
            .values_mut()
            .flat_map(|row| row.cells.values_mut())
        {
            cell.check = None;
        }
    }

    // ── 저장 ─────────────────────────────────────────────────

    fn is_sent(&self, key: &str) -> bool {
        self.change_sent(key).is_some()
    }

    fn change_sent(&self, key: &str) -> Option<&Change<V>> {
        self.sent
            .iter()
            .flat_map(Sent::pending)
            .find(|change| change.key == key)
    }

    fn sent_value(&self, key: &str, column: &str) -> Option<&V> {
        self.change_sent(key)?.values.get(column)
    }

    /// 보낼 묶음을 만든다. 답을 받지 못한 묶음에 든 행이면 그 묶음을 그대로 다시 준다.
    ///
    /// `keys`가 없으면 모든 행이다. `force`가 아니면 앞서 실패한 행은 보내지 않는다.
    pub fn begin_save(
        &mut self,
        request_id: String,
        keys: Option<&BTreeSet<String>>,
        force: bool,
    ) -> Option<Batch<V>> {
        let wanted = |sent: &Sent<V>| {
            keys.is_none_or(|keys| sent.pending().any(|change| keys.contains(&change.key)))
        };
        if let Some(lost) = self.sent.iter_mut().find(|sent| !sent.open && wanted(sent)) {
            lost.open = true;
            return Some(lost.batch.clone());
        }
        let mut changes = Vec::new();
        for key in &self.order {
            if keys.is_some_and(|keys| !keys.contains(key)) || self.is_sent(key) {
                continue;
            }
            let Some(row) = self.rows.get(key) else {
                continue;
            };
            if !row.sendable() || (!force && (row.held || row.failed.is_some())) {
                continue;
            }
            let pick = |read: fn(&Cell<V>) -> &V| -> Values<V> {
                if row.kind == Kind::Deleted {
                    return Values::new();
                }
                let cells = row.cells.iter();
                cells
                    .map(|(column, cell)| (column.clone(), read(cell).clone()))
                    .collect()
            };
            changes.push(Change {
                key: key.clone(),
                kind: row.kind,
                version: row.version.clone(),
                values: pick(|cell| &cell.value),
                before: match row.kind {
                    Kind::New => Values::new(),
                    _ => pick(|cell| &cell.before),
                },
            });
        }
        if changes.is_empty() {
            return None;
        }
        for change in &changes {
            if let Some(row) = self.rows.get_mut(&change.key) {
                row.failed = None;
                row.held = false;
            }
        }
        let batch = Batch {
            request_id,
            changes,
        };
        self.sent.push(Sent {
            batch: batch.clone(),
            open: true,
            lost: false,
            settled: BTreeSet::new(),
        });
        Some(batch)
    }

    /// 답을 잃어 다시 보내는 묶음이면 아직 답을 받지 못한 행. 처음 보내는 묶음이면 `None`이다.
    pub fn resent(&self, request_id: &str) -> Option<Vec<String>> {
        let sent = &self.sent[self.find_sent(request_id)?];
        sent.lost.then(|| {
            let keys = sent.pending().map(|change| &change.key);
            keys.filter(|key| self.rows.contains_key(*key))
                .cloned()
                .collect()
        })
    }

    /// 요청 전체가 실패했다. `lost`면 서버가 처리했는지 알 수 없어 같은 묶음을 남겨 둔다.
    pub fn fail_save(&mut self, request_id: &str, code: &str, lost: bool) -> bool {
        let Some(at) = self.find_sent(request_id) else {
            return false;
        };
        let keys: Vec<String> = self.sent[at]
            .pending()
            .map(|change| change.key.clone())
            .collect();
        // 그사이 모두 취소했으면 다시 보내지 않는다.
        if lost && keys.iter().any(|key| self.rows.contains_key(key)) {
            self.sent[at].open = false;
            self.sent[at].lost = true;
        } else {
            self.sent.remove(at);
        }
        for key in &keys {
            if let Some(row) = self.rows.get_mut(key) {
                row.failed = Some(code.to_owned());
            }
        }
        true
    }

    /// 앱에 묻는 동안 거둔 묶음이다. 아직 보내지 않았으므로 행은 그대로 둔다.
    /// `lost`면 앞서 답을 받지 못한 묶음이라 다시 물을 수 있게 남긴다.
    pub fn recall_save(&mut self, request_id: &str, lost: bool) -> bool {
        let Some(at) = self.find_sent(request_id) else {
            return false;
        };
        if lost {
            self.sent[at].open = false;
        } else {
            self.sent.remove(at);
        }
        true
    }

    fn find_sent(&self, request_id: &str) -> Option<usize> {
        self.sent
            .iter()
            .position(|sent| sent.batch.request_id == request_id)
    }

    /// 저장한 답을 받는다. 모르는 요청이면 `None`이다.
    /// 답에 없는 행은 처리됐는지 알 수 없으므로 묶음을 남겨 같은 번호로 다시 묻는다.
    pub fn end_save(&mut self, request_id: &str, results: Vec<Saved<V>>) -> Option<Settled<V>> {
        let at = self.find_sent(request_id)?;
        let mut sent = self.sent.remove(at);
        let mut answers: BTreeMap<String, Saved<V>> = results
            .into_iter()
            .map(|result| (result.key.clone(), result))
            .collect();
        let mut settled = Settled {
            saved: Vec::new(),
            missing: Vec::new(),
            skipped: sent.settled.iter().cloned().collect(),
            retry: false,
        };
        let pending: Vec<Change<V>> = sent.pending().cloned().collect();
        for change in pending {
            let Some(answer) = answers.remove(&change.key) else {
                if let Some(row) = self.rows.get_mut(&change.key) {
                    row.failed = Some("RESPONSE_INVALID".into());
                    row.held = true;
                }
                settled.missing.push(change.key);
                continue;
            };
            sent.settled.insert(change.key.clone());
            match answer.status {
                Status::Saved => {
                    let row = self.accept(change, answer);
                    settled.saved.push(row);
                }
                Status::Failed => self.refuse(&change, answer.code, answer.errors),
                Status::Conflict => {
                    settled.retry |= self.clash(&change, answer.row, answer.version);
                }
                Status::Waiting => self.wait(change),
            }
        }
        if settled
            .missing
            .iter()
            .any(|key| self.rows.contains_key(key))
        {
            sent.open = false;
            sent.lost = true;
            self.sent.push(sent);
        }
        Some(settled)
    }

    /// 저장된 값을 새 기준으로 삼는다. 보낸 뒤에 다시 고친 셀은 남긴다.
    fn accept(&mut self, change: Change<V>, answer: Saved<V>) -> SavedRow<V> {
        let Change {
            key,
            kind,
            values,
            before,
            ..
        } = change;
        let stored = |column: &str| {
            let given = answer.row.as_ref().and_then(|row| row.get(column));
            given.or_else(|| values.get(column)).cloned()
        };
        let mut place = Place::First;
        if let Some(row) = self.rows.get_mut(&key) {
            place = row.place;
            row.version = answer.version.clone().or(row.version.take());
            row.failed = None;
            row.merged = false;
            let mut rest = BTreeMap::new();
            for (column, mut cell) in std::mem::take(&mut row.cells) {
                if values.get(&column) == Some(&cell.value) {
                    continue;
                }
                if let Some(value) = stored(&column) {
                    cell.before = value;
                }
                if cell.before != cell.value {
                    rest.insert(column, cell);
                }
            }
            row.cells = rest;
            // 답을 잃어 멈췄던 행도 이제 결과를 안다. 이어서 고친 값을 저장할 수 있다.
            row.held = row.conflicted();
            if kind == Kind::New {
                row.kind = Kind::Changed;
            }
            if kind == Kind::Deleted {
                self.forget(&key);
            } else {
                self.drop_if_done(&key);
            }
        }
        SavedRow {
            key,
            kind,
            place,
            values: answer.row.unwrap_or(values),
            before,
        }
    }

    /// 새 행이 저장되며 키를 받았다. 저장한 뒤에 다시 고친 값도 새 키로 옮긴다.
    pub fn rename(&mut self, from: &str, to: &str) {
        if let Some(row) = self.rows.remove(from) {
            self.rows.insert(to.to_owned(), row);
        }
        for key in &mut self.order {
            if key == from {
                to.clone_into(key);
            }
        }
    }

    /// 서버가 거절했다. 보낸 뒤에 다시 고친 셀의 오류는 지난 값의 것이므로 버린다.
    fn refuse(&mut self, change: &Change<V>, code: Option<String>, errors: Vec<Problem>) {
        let Some(row) = self.rows.get_mut(&change.key) else {
            return;
        };
        let count = errors.len();
        let errors: Vec<Problem> = errors
            .into_iter()
            .filter(|problem| {
                let column = problem.column.as_ref();
                let cell = column.and_then(|column| Some((column, row.cells.get(column)?)));
                cell.is_none_or(|(column, cell)| change.values.get(column) == Some(&cell.value))
            })
            .collect();
        if count > 0 && errors.is_empty() {
            return;
        }
        for problem in errors {
            let cell = problem
                .column
                .as_ref()
                .and_then(|column| row.cells.get_mut(column));
            match cell {
                Some(cell) => cell.error = Some(problem.message),
                None => row.error = Some(problem.message),
            }
        }
        row.failed = Some(code.unwrap_or_else(|| "SERVER_ERROR".into()));
        row.held = true;
    }

    /// 승인을 기다린다. 보낸 뒤에 다시 고친 셀은 남긴다. 있는 행이면 그 셀을 이어서 저장하고,
    /// 새 행이면 행이 생길 때까지 갖고 있는다.
    fn wait(&mut self, change: Change<V>) {
        let Change {
            key,
            kind,
            mut values,
            mut before,
            ..
        } = change;
        if let Some(row) = self.rows.get_mut(&key) {
            row.failed = None;
            let later = |column: &String, cell: &Cell<V>| values.get(column) != Some(&cell.value);
            if kind == Kind::New && row.cells.iter().any(|(column, cell)| later(column, cell)) {
                row.asked = Some(values);
                return;
            }
            if kind == Kind::Changed {
                row.cells.retain(|column, cell| later(column, cell));
                values.retain(|column, _| !row.cells.contains_key(column));
                self.drop_if_done(&key);
            } else {
                self.forget(&key);
            }
        }
        if kind == Kind::Changed {
            if values.is_empty() {
                return;
            }
            // 앞서 청한 다른 셀도 계속 기다린다.
            if let Some(earlier) = self.waiting.remove(&key) {
                for (column, value) in earlier.values {
                    if let Some(old) = earlier.before.get(&column)
                        && !values.contains_key(&column)
                    {
                        before.insert(column.clone(), old.clone());
                        values.insert(column, value);
                    }
                }
            }
        }
        let asked = Asked {
            kind,
            before,
            values,
        };
        self.waiting.insert(key, asked);
    }

    /// 승인을 기다리던 새 행이 `to`로 생겼다. 청한 뒤에 더 고친 셀이 있으면 보통 행의 변경으로
    /// 바꾸고 `true`를 돌려준다. 없으면 대기 표시만 지운다.
    pub fn arrive(&mut self, from: &str, to: &str, values: &Values<V>, version: Option<V>) -> bool {
        self.waiting.remove(from);
        let Some(row) = self.rows.get_mut(from) else {
            return false;
        };
        let Some(asked) = row.asked.take() else {
            self.forget(from);
            return false;
        };
        row.cells.retain(|column, cell| {
            let Some(want) = asked.get(column) else {
                return true;
            };
            if *want == cell.value {
                return false;
            }
            values
                .get(column)
                .unwrap_or(want)
                .clone_into(&mut cell.before);
            cell.before != cell.value
        });
        row.kind = Kind::Changed;
        row.version = version;
        row.touch();
        self.rename(from, to);
        self.drop_if_done(to);
        self.rows.contains_key(to)
    }

    /// 판이 달랐다. 내가 고치지 않은 열만 달라졌으면 판을 맞추고 `true`를 돌려준다.
    fn clash(
        &mut self,
        change: &Change<V>,
        current: Option<Values<V>>,
        version: Option<V>,
    ) -> bool {
        let Some(row) = self.rows.get_mut(&change.key) else {
            return false;
        };
        let Some(current) = current else {
            row.gone = true;
            row.held = true;
            return false;
        };
        row.version = version.or(row.version.take());
        if row.kind == Kind::Deleted {
            row.clash = true;
            row.held = true;
            return false;
        }
        let met = meet(&mut row.cells, |column| Some(current.get(column)));
        // 두 번째에도 어긋나면 사용자가 정한다. 다른 사용자와 끝없이 주고받지 않는다.
        let retry = !met && !row.merged;
        row.merged = true;
        row.held = !retry;
        if !met && !retry {
            row.failed = Some("SAVE_CONFLICT".into());
        }
        if row.cells.is_empty() {
            self.forget(&change.key);
            return false;
        }
        retry
    }

    // ── 밖에서 바뀐 자료 ─────────────────────────────────────

    /// 다시 받은 행이나 다른 사용자의 변경을 견준다. 적은 열만 바뀐 것으로 본다.
    /// 내가 고친 셀이 다른 값으로 바뀌었으면 충돌로 표시한다.
    pub fn observe(&mut self, key: &str, values: &Values<V>, version: Option<V>) {
        if let Some(asked) = self.waiting.get_mut(key) {
            let Asked {
                before,
                values: want,
                ..
            } = asked;
            let count = want.len();
            want.retain(|column, _| {
                let (now, old) = (values.get(column), before.get(column));
                now.is_none() || old.is_none() || now == old
            });
            if want.len() < count && want.is_empty() {
                self.waiting.remove(key);
            }
        }
        // 저장한 답보다 내 변경의 통지가 먼저 왔을 수 있다. 답을 받아 정리한다.
        if self.is_sent(key) {
            return;
        }
        let Some(row) = self.rows.get_mut(key) else {
            return;
        };
        row.version = version.or(row.version.take());
        if meet(&mut row.cells, |column| values.get(column).map(Some)) {
            row.held = true;
        }
        self.drop_if_done(key);
    }

    /// 편집기를 연 동안 다른 사용자가 바꾼 셀이다. 사용자는 `seen`을 보고 고쳤으므로 충돌로 둔다.
    pub fn contest(
        &mut self,
        key: &str,
        column: &str,
        seen: V,
        current: V,
        version: Option<V>,
    ) -> bool {
        let Some(row) = self.rows.get_mut(key) else {
            return false;
        };
        let Some(cell) = row.cells.get_mut(column) else {
            return false;
        };
        cell.before = seen;
        cell.current = Some(Some(current));
        row.version = version.or(row.version.take());
        row.held = true;
        true
    }

    /// 그 행이 지워졌거나 더는 볼 수 없다. 고친 것이 없으면 `false`다.
    pub fn observe_gone(&mut self, key: &str) -> bool {
        self.waiting.remove(key);
        if self.is_sent(key) {
            return false;
        }
        match self.rows.get_mut(key) {
            // 지우려던 행이 이미 지워졌으면 할 일이 끝났다.
            Some(row) if row.kind == Kind::Deleted => {
                self.forget(key);
                false
            }
            Some(row) if row.kind == Kind::Changed => {
                row.gone = true;
                row.held = true;
                true
            }
            _ => false,
        }
    }

    /// 충돌을 푼다. `column`이 없으면 그 행의 모든 충돌이다. 풀 것이 없으면 `false`다.
    pub fn resolve(&mut self, key: &str, column: Option<&str>, choice: Choice) -> bool {
        let Some(row) = self.rows.get_mut(key) else {
            return false;
        };
        if row.gone {
            if choice == Choice::Mine {
                return false;
            }
            self.forget(key);
            return true;
        }
        let mut found = std::mem::take(&mut row.clash);
        if found && choice == Choice::Current {
            row.kind = Kind::Changed;
        }
        let columns: Vec<String> = row
            .cells
            .iter()
            .filter(|(name, cell)| {
                cell.current.is_some() && column.is_none_or(|column| column == name.as_str())
            })
            .map(|(name, _)| name.clone())
            .collect();
        for name in columns {
            found = true;
            if choice == Choice::Current {
                row.cells.remove(&name);
            } else if let Some(cell) = row.cells.get_mut(&name)
                && let Some(current) = cell.current.take().flatten()
            {
                cell.before = current;
            }
        }
        if found && !row.conflicted() {
            row.touch();
        }
        self.drop_if_done(key);
        found
    }

    // ── 읽기 ─────────────────────────────────────────────────

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty() && self.sent.is_empty()
    }

    pub fn counts(&self) -> Counts {
        let mut counts = Counts {
            waiting: self.waiting.len(),
            ..Counts::default()
        };
        let open = self.open_changes();
        for (key, row) in &self.rows {
            counts.rows += 1;
            match row.kind {
                Kind::New => counts.new += 1,
                Kind::Changed => {
                    counts.changed += 1;
                    counts.cells += row.cells.len();
                }
                Kind::Deleted => counts.deleted += 1,
            }
            let saving = open.contains_key(key.as_str());
            match row.state(saving) {
                State::Checking => counts.checking += 1,
                State::Invalid => counts.invalid += 1,
                State::Saving => counts.saving += 1,
                State::Failed => counts.failed += 1,
                State::Conflict => counts.conflict += 1,
                State::Waiting => counts.waiting += 1,
                State::Idle => {}
            }
            if !saving && row.sendable() {
                counts.ready += 1;
            }
        }
        counts
    }

    /// 답을 기다리는 변경. 행마다 묶음을 훑지 않도록 한 번에 모은다.
    fn open_changes(&self) -> BTreeMap<&str, &Change<V>> {
        self.sent
            .iter()
            .filter(|sent| sent.open)
            .flat_map(Sent::pending)
            .map(|change| (change.key.as_str(), change))
            .collect()
    }

    fn is_open(&self, key: &str) -> bool {
        self.sent
            .iter()
            .filter(|sent| sent.open)
            .any(|sent| sent.pending().any(|change| change.key == key))
    }

    pub fn snapshot(&self) -> Snapshot<V> {
        let open = self.open_changes();
        let lost: BTreeSet<&str> = self
            .sent
            .iter()
            .filter(|sent| sent.lost)
            .flat_map(Sent::pending)
            .map(|change| change.key.as_str())
            .collect();
        let edited = self.order.iter().filter_map(|key| {
            let row = self.rows.get(key)?;
            let sent = open.get(key.as_str());
            let saving = sent.is_some();
            let mut cells: BTreeMap<String, CellView<V>> = row
                .cells
                .iter()
                .map(|(column, cell)| {
                    let state = if row.asked.is_some() {
                        State::Waiting
                    } else if cell.current.is_some() {
                        State::Conflict
                    } else if cell.error.is_some() {
                        State::Invalid
                    } else if cell.check.is_some() {
                        State::Checking
                    } else if sent
                        .is_some_and(|change| change.values.get(column) == Some(&cell.value))
                    {
                        State::Saving
                    } else if row.failed.is_some() {
                        State::Failed
                    } else {
                        State::Idle
                    };
                    let view = CellView {
                        before: cell.before.clone(),
                        value: cell.value.clone(),
                        state,
                        error: cell.error.clone(),
                        current: cell.current.clone().flatten(),
                    };
                    (column.clone(), view)
                })
                .collect();
            for (column, view) in self.waiting.get(key).into_iter().flat_map(Asked::cells) {
                cells.entry(column).or_insert(view);
            }
            Some(RowView {
                key: key.clone(),
                kind: row.kind,
                state: row.state(saving),
                lost: lost.contains(key.as_str()),
                place: row.place,
                cells,
                gone: row.gone,
                error: row.error.clone(),
                code: row.failed.clone(),
            })
        });
        let waiting = self
            .waiting
            .iter()
            .filter(|(key, _)| !self.rows.contains_key(*key));
        let waiting = waiting.map(|(key, asked)| {
            let cells = asked.cells().collect();
            RowView {
                key: key.clone(),
                kind: asked.kind,
                state: State::Waiting,
                lost: false,
                place: Place::First,
                cells,
                gone: false,
                error: None,
                code: None,
            }
        });
        Snapshot {
            rows: edited.chain(waiting).collect(),
            counts: self.counts(),
            requests: self
                .sent
                .iter()
                .map(|sent| sent.batch.request_id.clone())
                .collect(),
        }
    }
}

impl<V: Clone> Asked<V> {
    fn cells(&self) -> impl Iterator<Item = (String, CellView<V>)> {
        self.values.iter().filter_map(|(column, value)| {
            let before = match self.kind {
                Kind::New => value,
                _ => self.before.get(column)?,
            };
            let view = CellView {
                before: before.clone(),
                value: value.clone(),
                state: State::Waiting,
                error: None,
                current: None,
            };
            Some((column.clone(), view))
        })
    }
}

/// 고친 셀과 지금 값을 견준다. `now`가 `None`이면 바뀌지 않은 열, `Some(None)`이면 볼 수 없는 열이다.
/// 겹친 셀이 하나라도 있으면 `true`다.
fn meet<'a, V: Clone + PartialEq + 'a>(
    cells: &mut BTreeMap<String, Cell<V>>,
    now: impl Fn(&str) -> Option<Option<&'a V>>,
) -> bool {
    let mut met = false;
    cells.retain(|column, cell| match now(column) {
        None => {
            met |= cell.current.is_some();
            true
        }
        // 다른 사용자도 같은 값으로 바꿨다.
        Some(Some(value)) if *value == cell.value => false,
        Some(Some(value)) if *value == cell.before => {
            cell.current = None;
            true
        }
        Some(value) => {
            cell.current = Some(value.cloned());
            met = true;
            true
        }
    });
    met
}

#[cfg(test)]
mod tests {
    use super::*;

    type Edit = Edits<i32>;

    fn values(list: &[(&str, i32)]) -> Values<i32> {
        list.iter()
            .map(|(column, value)| ((*column).to_owned(), *value))
            .collect()
    }

    fn answer(key: &str, status: Status, version: i32, row: Option<Values<i32>>) -> Saved<i32> {
        Saved {
            key: key.into(),
            status,
            row,
            version: Some(version),
            errors: Vec::new(),
            code: None,
        }
    }

    fn view(edits: &Edit, key: &str) -> RowView<i32> {
        edits
            .snapshot()
            .rows
            .into_iter()
            .find(|row| row.key == key)
            .unwrap()
    }

    fn send(edits: &mut Edit, id: &str) -> Option<Batch<i32>> {
        edits.begin_save(id.into(), None, false)
    }

    #[test]
    fn going_back_to_the_first_value_is_not_a_change() {
        let mut edits = Edit::default();
        assert!(!edits.set("a", "qty", 1, 1, Some(1)));
        assert!(edits.set("a", "qty", 1, 2, Some(1)));
        assert!(edits.set("a", "qty", 1, 1, Some(1)));
        assert!(edits.is_empty());
    }

    #[test]
    fn a_later_edit_survives_the_answer_and_goes_out_on_the_new_version() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        send(&mut edits, "r1").unwrap();
        // 저장하는 동안 다시 고쳤다. 같은 행은 겹쳐 보내지 않는다.
        edits.set("a", "qty", 1, 3, Some(1));
        assert_eq!(send(&mut edits, "r2"), None);
        let row = Some(values(&[("qty", 2)]));
        edits.end_save("r1", vec![answer("a", Status::Saved, 2, row)]);
        let next = send(&mut edits, "r2").unwrap();
        assert_eq!(next.changes[0].version, Some(2));
        assert_eq!(next.changes[0].before, values(&[("qty", 2)]));
        assert_eq!(next.changes[0].values, values(&[("qty", 3)]));
    }

    #[test]
    fn going_back_while_saving_still_saves_the_first_value() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        send(&mut edits, "r1");
        edits.set("a", "qty", 1, 1, Some(1));
        edits.end_save("r1", vec![answer("a", Status::Saved, 2, None)]);
        assert_eq!(
            send(&mut edits, "r2").unwrap().changes[0].values,
            values(&[("qty", 1)])
        );
    }

    #[test]
    fn a_lost_answer_repeats_the_same_batch() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        let first = send(&mut edits, "r1").unwrap();
        assert!(edits.fail_save("r1", "NETWORK_ERROR", true));
        edits.set("a", "qty", 1, 5, Some(1));
        edits.set("b", "qty", 1, 9, Some(1));
        assert_eq!(send(&mut edits, "r2").unwrap(), first);
        edits.end_save("r1", vec![answer("a", Status::Saved, 2, None)]);
        let rest = send(&mut edits, "r3").unwrap();
        assert_eq!(rest.changes.len(), 2);
        assert_eq!(rest.changes[0].before, values(&[("qty", 2)]));
        // 서버가 거절한 요청은 새 요청으로 다시 보낸다.
        assert!(edits.fail_save("r3", "SERVER_ERROR", false));
        assert_eq!(send(&mut edits, "r4"), None);
        let again = edits.begin_save("r4".into(), None, true).unwrap();
        assert_eq!(again.request_id, "r4");
    }

    #[test]
    fn a_resent_batch_names_the_rows_still_without_an_answer() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        edits.set("b", "qty", 1, 3, Some(1));
        let lost = |edits: &Edit| -> Vec<bool> {
            edits.snapshot().rows.iter().map(|row| row.lost).collect()
        };
        send(&mut edits, "r1").unwrap();
        assert_eq!(edits.resent("r1"), None);
        assert_eq!(lost(&edits), [false, false]);
        edits.fail_save("r1", "NETWORK_ERROR", true);
        assert_eq!(lost(&edits), [true, true]);
        // 처음 번호로 다시 보내고, 한 행만 답을 받으면 나머지만 남는다.
        assert_eq!(send(&mut edits, "r2").unwrap().request_id, "r1");
        assert_eq!(edits.resent("r1"), Some(vec!["a".into(), "b".into()]));
        edits.end_save("r1", vec![answer("a", Status::Saved, 2, None)]);
        assert_eq!(lost(&edits), [true]);
        let again = edits.begin_save("r3".into(), None, true).unwrap();
        assert_eq!((again.request_id.as_str(), again.changes.len()), ("r1", 2));
        assert_eq!(edits.resent("r1"), Some(vec!["b".into()]));
        // 서버가 분명히 거절했으면 모르는 저장이 아니다.
        edits.fail_save("r1", "SERVER_ERROR", false);
        assert_eq!(lost(&edits), [false]);
    }

    #[test]
    fn an_unanswered_change_is_not_thrown_away_alone() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        send(&mut edits, "r1");
        edits.fail_save("r1", "NETWORK_ERROR", true);
        assert!(!edits.discard("a", None));
        assert!(edits.clear());
        assert!(edits.is_empty());
    }

    #[test]
    fn untouched_columns_merge_once() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        send(&mut edits, "r1");
        let other = Some(values(&[("qty", 1), ("memo", 7)]));
        let settled = edits
            .end_save("r1", vec![answer("a", Status::Conflict, 5, other.clone())])
            .unwrap();
        assert!(settled.retry);
        assert_eq!(send(&mut edits, "r2").unwrap().changes[0].version, Some(5));
        // 또 어긋나면 멈춘다.
        let settled = edits
            .end_save("r2", vec![answer("a", Status::Conflict, 6, other)])
            .unwrap();
        assert!(!settled.retry);
        assert_eq!(send(&mut edits, "r3"), None);
        assert_eq!(view(&edits, "a").state, State::Failed);
    }

    #[test]
    fn the_same_column_waits_for_a_choice() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        edits.set("a", "memo", 0, 4, Some(1));
        send(&mut edits, "r1");
        let other = Some(values(&[("qty", 8), ("memo", 0)]));
        edits.end_save("r1", vec![answer("a", Status::Conflict, 5, other)]);
        let cell = &view(&edits, "a").cells["qty"];
        assert_eq!((cell.before, cell.value, cell.current), (1, 2, Some(8)));
        assert_eq!(edits.begin_save("r2".into(), None, true), None);
        assert!(edits.resolve("a", Some("qty"), Choice::Mine));
        let next = send(&mut edits, "r2").unwrap();
        assert_eq!(next.changes[0].version, Some(5));
        assert_eq!(next.changes[0].before, values(&[("memo", 0), ("qty", 8)]));
    }

    #[test]
    fn typing_again_over_a_conflict_starts_from_the_current_value() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        edits.observe("a", &values(&[("qty", 8)]), Some(5));
        assert!(edits.set("a", "qty", 1, 9, Some(1)));
        let next = send(&mut edits, "r1").unwrap();
        assert_eq!(next.changes[0].before, values(&[("qty", 8)]));
        assert_eq!(next.changes[0].version, Some(5));
    }

    #[test]
    fn taking_the_current_value_sends_nothing() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        edits.observe("a", &values(&[("qty", 8)]), Some(5));
        assert_eq!(view(&edits, "a").state, State::Conflict);
        assert!(edits.resolve("a", None, Choice::Current));
        assert!(edits.is_empty());
    }

    #[test]
    fn hidden_values_are_not_shown_in_a_conflict() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        send(&mut edits, "r1");
        edits.end_save(
            "r1",
            vec![answer("a", Status::Conflict, 5, Some(values(&[])))],
        );
        let cell = &view(&edits, "a").cells["qty"];
        assert_eq!((cell.state, cell.current), (State::Conflict, None));
    }

    #[test]
    fn a_removed_row_keeps_my_input_but_cannot_come_back() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        assert!(edits.observe_gone("a"));
        assert!(!edits.resolve("a", None, Choice::Mine));
        assert_eq!(view(&edits, "a").cells["qty"].value, 2);
        assert!(edits.resolve("a", None, Choice::Current));
        assert!(edits.is_empty());
        // 지우려던 행이 먼저 지워졌으면 끝난 일이다.
        edits.remove("b", Some(1));
        assert!(!edits.observe_gone("b"));
        assert!(edits.is_empty());
    }

    #[test]
    fn deleting_a_changed_row_asks_again() {
        let mut edits = Edit::default();
        edits.remove("a", Some(1));
        send(&mut edits, "r1");
        let other = Some(values(&[("qty", 8)]));
        edits.end_save("r1", vec![answer("a", Status::Conflict, 5, other)]);
        assert_eq!(edits.begin_save("r2".into(), None, true), None);
        assert!(edits.resolve("a", None, Choice::Mine));
        let next = send(&mut edits, "r2").unwrap();
        assert_eq!(
            (next.changes[0].kind, next.changes[0].version),
            (Kind::Deleted, Some(5))
        );
    }

    #[test]
    fn restoring_keeps_what_was_typed_before() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        edits.remove("a", Some(1));
        assert_eq!(edits.counts().deleted, 1);
        assert!(edits.restore("a"));
        assert_eq!(view(&edits, "a").cells["qty"].value, 2);
        edits.remove("b", Some(1));
        edits.restore("b");
        assert_eq!(edits.counts().rows, 1);
    }

    #[test]
    fn invalid_and_checking_rows_stay_while_others_go() {
        let mut edits = Edit::default();
        for key in ["a", "b", "c"] {
            edits.set(key, "qty", 1, 2, Some(1));
        }
        edits.set_error("a", Some("qty"), Some("너무 큽니다.".into()));
        let old = edits.begin_check("b", "qty").unwrap();
        let sent = send(&mut edits, "r1").unwrap();
        assert_eq!(sent.changes.len(), 1);
        // 값이 바뀌면 앞선 확인의 답은 쓰지 않는다.
        edits.set("b", "qty", 1, 3, Some(1));
        let new = edits.begin_check("b", "qty").unwrap();
        assert!(!edits.end_check("b", "qty", old, Some("중복".into())));
        assert!(edits.end_check("b", "qty", new, None));
        assert_eq!(edits.counts().ready, 1);
    }

    #[test]
    fn new_rows_take_the_server_key() {
        let mut edits = Edit::default();
        let key = edits.add(values(&[("qty", 1)]), 0, Place::Last);
        let sent = send(&mut edits, "r1").unwrap();
        assert_eq!(sent.changes[0].before, values(&[]));
        edits.set(&key, "qty", 0, 5, None);
        let row = Some(values(&[("qty", 1)]));
        let settled = edits
            .end_save("r1", vec![answer(&key, Status::Saved, 1, row)])
            .unwrap();
        assert_eq!(settled.saved[0].place, Place::Last);
        edits.rename(&key, "ord-9");
        let next = send(&mut edits, "r2").unwrap();
        assert_eq!(
            (next.changes[0].key.as_str(), next.changes[0].kind),
            ("ord-9", Kind::Changed)
        );
        // 저장하지 않은 새 행은 지우면 바로 없어진다.
        let other = edits.add(values(&[]), 0, Place::First);
        assert!(edits.remove(&other, None));
        assert_eq!(edits.counts().new, 0);
    }

    #[test]
    fn waiting_shows_the_old_value_until_it_moves() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        send(&mut edits, "r1");
        edits.end_save("r1", vec![answer("a", Status::Waiting, 1, None)]);
        let counts = edits.counts();
        assert_eq!((counts.rows, counts.waiting), (0, 1));
        edits.observe("a", &values(&[("qty", 1)]), Some(1));
        assert_eq!(edits.counts().waiting, 1);
        edits.observe("a", &values(&[("qty", 2)]), Some(2));
        assert_eq!(edits.counts().waiting, 0);
    }

    #[test]
    fn a_missing_answer_asks_again_with_the_same_batch() {
        let mut edits = Edit::default();
        let one = edits.add(values(&[("qty", 1)]), 0, Place::First);
        let two = edits.add(values(&[("qty", 2)]), 0, Place::First);
        let first = send(&mut edits, "r1").unwrap();
        let settled = edits
            .end_save("r1", vec![answer(&one, Status::Saved, 1, None)])
            .unwrap();
        assert_eq!(settled.missing, std::slice::from_ref(&two));
        assert_eq!(view(&edits, &two).code.as_deref(), Some("RESPONSE_INVALID"));
        // 다른 행의 저장을 막지 않고, 그 행을 다시 저장할 때만 같은 번호로 묻는다.
        edits.set("a", "qty", 1, 2, Some(1));
        let only = |key: &str| BTreeSet::from([key.to_owned()]);
        let other = edits
            .begin_save("r2".into(), Some(&only("a")), true)
            .unwrap();
        assert_eq!(other.request_id, "r2");
        let again = edits
            .begin_save("r3".into(), Some(&only(&two)), true)
            .unwrap();
        assert_eq!(again, first);
        let answers = vec![
            answer(&one, Status::Saved, 1, None),
            answer(&two, Status::Saved, 1, None),
        ];
        let settled = edits.end_save("r1", answers).unwrap();
        assert_eq!(settled.skipped, [one]);
        assert_eq!(settled.saved.len(), 1);
        assert_eq!(settled.saved[0].key, two);
        // 답을 다 받은 묶음만 놓는다. r2는 아직 답을 기다린다.
        assert_eq!(edits.snapshot().requests, ["r2"]);
        assert_eq!(edits.end_save("r1", Vec::new()), None);
    }

    #[test]
    fn clearing_keeps_the_open_save_but_not_the_lost_one() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        send(&mut edits, "r1");
        assert!(!edits.clear());
        let settled = edits.end_save("r1", vec![answer("a", Status::Saved, 2, None)]);
        assert_eq!(settled.unwrap().saved[0].values, values(&[("qty", 2)]));

        edits.set("a", "qty", 2, 3, Some(2));
        send(&mut edits, "r2");
        edits.fail_save("r2", "NETWORK_ERROR", true);
        assert_eq!(edits.snapshot().requests, ["r2"]);
        assert!(edits.clear());
        assert!(edits.snapshot().requests.is_empty());
        assert!(send(&mut edits, "r3").is_none());

        // 답을 잃기 전에 모두 취소했으면 다시 보내지 않는다.
        edits.set("a", "qty", 2, 3, Some(2));
        send(&mut edits, "r4");
        edits.clear();
        edits.fail_save("r4", "NETWORK_ERROR", true);
        assert!(send(&mut edits, "r5").is_none());
    }

    #[test]
    fn an_abandoned_change_is_not_asked_again() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        send(&mut edits, "r1");
        edits.fail_save("r1", "NETWORK_ERROR", true);
        assert!(!edits.discard("a", None));
        assert!(edits.abandon("a", None));
        assert!(edits.is_empty());
    }

    #[test]
    fn a_value_changed_under_the_editor_is_a_conflict() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 3, 2, Some(2));
        assert!(edits.contest("a", "qty", 1, 3, Some(2)));
        let cell = view(&edits, "a").cells["qty"].clone();
        assert_eq!((cell.before, cell.value, cell.current), (1, 2, Some(3)));
        assert!(send(&mut edits, "r1").is_none());
        edits.resolve("a", None, Choice::Mine);
        let batch = send(&mut edits, "r2").unwrap();
        assert_eq!(batch.changes[0].before, values(&[("qty", 3)]));
    }

    #[test]
    fn waiting_keeps_only_what_was_asked() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        send(&mut edits, "r1");
        edits.set("a", "memo", 5, 6, Some(1));
        edits.end_save("r1", vec![answer("a", Status::Waiting, 1, None)]);
        let row = view(&edits, "a");
        assert_eq!(row.cells["qty"].state, State::Waiting);
        assert_eq!(row.cells["memo"].state, State::Idle);
        let batch = send(&mut edits, "r2").unwrap();
        assert_eq!(batch.changes[0].values, values(&[("memo", 6)]));
        edits.end_save("r2", vec![answer("a", Status::Saved, 2, None)]);
        assert_eq!(edits.counts().waiting, 1);
        assert_eq!(view(&edits, "a").state, State::Waiting);
        // 기다리던 셀을 다시 고치면 그 셀만 기다림에서 빠진다.
        edits.set("a", "qty", 1, 9, Some(2));
        assert_eq!(edits.counts().waiting, 0);
    }

    #[test]
    fn an_old_refusal_does_not_mark_the_new_value() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 5, Some(1));
        send(&mut edits, "r1");
        edits.set("a", "qty", 1, 3, Some(1));
        let mut failed = answer("a", Status::Failed, 1, None);
        failed.errors = vec![Problem {
            column: Some("qty".into()),
            code: None,
            message: "5는 쓸 수 없습니다.".into(),
        }];
        edits.end_save("r1", vec![failed]);
        assert_eq!(view(&edits, "a").cells["qty"].error, None);
        let batch = send(&mut edits, "r2").unwrap();
        assert_eq!(batch.changes[0].values, values(&[("qty", 3)]));
    }

    #[test]
    fn stopped_checks_do_not_hold_the_row() {
        let mut edits = Edit::with_prefix("표-".into());
        assert_eq!(edits.add(values(&[]), 0, Place::First), "표-1");
        edits.set("a", "qty", 1, 2, Some(1));
        let ticket = edits.begin_check("a", "qty").unwrap();
        edits.stop_checks();
        assert_eq!(view(&edits, "a").state, State::Idle);
        assert!(!edits.end_check("a", "qty", ticket, None));
    }

    #[test]
    fn answers_put_errors_on_cells() {
        let mut edits = Edit::default();
        edits.set("a", "qty", 1, 2, Some(1));
        send(&mut edits, "r1");
        let mut failed = answer("a", Status::Failed, 1, None);
        failed.errors = vec![Problem {
            column: Some("qty".into()),
            code: None,
            message: "완료한 주문입니다.".into(),
        }];
        edits.end_save("r1", vec![failed]);
        assert_eq!(view(&edits, "a").cells["qty"].state, State::Invalid);
        edits.set("a", "qty", 1, 3, Some(1));
        assert_eq!(edits.counts().ready, 1);
    }

    #[test]
    fn a_new_row_edited_after_asking_is_not_asked_twice() {
        let mut edits = Edit::default();
        let key = edits.add(values(&[("a", 1), ("b", 5)]), 0, Place::First);
        send(&mut edits, "r1").unwrap();
        edits.set(&key, "a", 0, 2, None);
        edits.end_save("r1", vec![answer(&key, Status::Waiting, 1, None)]);
        assert_eq!(view(&edits, &key).state, State::Waiting);
        assert_eq!(view(&edits, &key).cells["a"].value, 2);
        assert_eq!((edits.counts().rows, edits.counts().waiting), (1, 1));
        assert!(edits.begin_save("r2".into(), None, true).is_none());
        // 승인한 사람이 b를 바꿨어도 그 값을 두고, 뒤에 고친 a만 저장한다.
        assert!(edits.arrive(&key, "s1", &values(&[("a", 1), ("b", 6)]), Some(3)));
        let batch = send(&mut edits, "r3").unwrap();
        assert_eq!(batch.changes[0].key, "s1");
        assert_eq!(batch.changes[0].kind, Kind::Changed);
        assert_eq!(batch.changes[0].version, Some(3));
        assert_eq!(batch.changes[0].values, values(&[("a", 2)]));
        assert_eq!(batch.changes[0].before, values(&[("a", 1)]));
    }

    #[test]
    fn an_untouched_new_row_just_arrives() {
        let mut edits = Edit::default();
        let key = edits.add(values(&[("a", 1)]), 0, Place::First);
        send(&mut edits, "r1").unwrap();
        edits.end_save("r1", vec![answer(&key, Status::Waiting, 1, None)]);
        assert!(!edits.arrive(&key, "s1", &values(&[("a", 1)]), None));
        assert!(edits.snapshot().rows.is_empty());
    }

    #[test]
    fn a_second_request_keeps_the_first_one_waiting() {
        let mut edits = Edit::default();
        for (column, id) in [("a", "r1"), ("b", "r2")] {
            edits.set("k", column, 1, 2, Some(1));
            send(&mut edits, id).unwrap();
            edits.end_save(id, vec![answer("k", Status::Waiting, 1, None)]);
        }
        let cells = view(&edits, "k").cells;
        assert_eq!(cells.keys().collect::<Vec<_>>(), ["a", "b"]);
        // 볼 수 없게 된 셀의 표시만 지운다.
        assert!(edits.discard("k", Some("a")));
        assert_eq!(view(&edits, "k").cells.len(), 1);
    }

    #[test]
    fn a_found_answer_lets_later_input_go() {
        let mut edits = Edit::default();
        edits.set("a", "x", 1, 2, Some(1));
        send(&mut edits, "r1").unwrap();
        edits.set("a", "x", 1, 3, Some(1));
        edits.end_save("r1", Vec::new());
        assert_eq!(send(&mut edits, "r2").unwrap().request_id, "r1");
        edits.end_save("r1", vec![answer("a", Status::Saved, 2, None)]);
        assert_eq!(
            send(&mut edits, "r3").unwrap().changes[0].values,
            values(&[("x", 3)])
        );
    }

    #[test]
    fn a_recalled_save_leaves_rows_ready() {
        let mut edits = Edit::default();
        edits.set("a", "x", 1, 2, None);
        edits.set("b", "x", 1, 2, None);
        send(&mut edits, "r1").unwrap();
        assert!(edits.recall_save("r1", false));
        assert!(edits.discard("a", None));
        let batch = send(&mut edits, "r2").unwrap();
        assert_eq!((batch.request_id.as_str(), batch.changes.len()), ("r2", 1));
        assert!(!edits.recall_save("r1", false));
    }

    #[test]
    fn abandoning_a_cell_keeps_the_rest_of_the_row() {
        let mut edits = Edit::default();
        edits.set("a", "x", 1, 2, None);
        edits.set("a", "y", 1, 2, None);
        send(&mut edits, "r1").unwrap();
        edits.fail_save("r1", "NETWORK_ERROR", true);
        assert!(!edits.discard("a", Some("x")));
        assert!(edits.abandon("a", Some("x")));
        let batch = edits.begin_save("r2".into(), None, true).unwrap();
        assert_eq!(batch.request_id, "r2");
        assert_eq!(batch.changes[0].values, values(&[("y", 2)]));
    }
}
