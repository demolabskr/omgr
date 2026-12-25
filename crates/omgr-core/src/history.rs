//! 실행 취소와 다시 실행을 위한 작업 이력.
//!
//! 무엇이 바뀌었는지만 적어 둔다. 지금도 되돌릴 수 있는지는 권한과 지금 값을 아는 쪽이 정하고,
//! 실제로 되돌린 부분만 반대쪽 이력에 넣는다.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use serde::{Deserialize, Serialize};

/// 셀의 한때 값. 값으로 읽지 못한 글자면 `unread`에 까닭의 이름이 있다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Shot<V> {
    pub value: V,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unread: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CellStep<V> {
    pub key: String,
    pub column: String,
    pub before: Shot<V>,
    pub after: Shot<V>,
}

/// 저장하지 않은 새 행. 없앤 뒤에도 다시 만들 수 있게 값과 자리를 갖는다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewRow<V> {
    pub key: String,
    pub values: BTreeMap<String, Shot<V>>,
    /// 화면에서의 자리. 해석하지 않는다.
    pub spot: V,
}

/// 옮긴 행이 형제 사이에서 놓이는 자리. 순서를 정하지 않았으면 적지 않는다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    First,
    Last,
    Before,
    After,
}

/// 행 하나를 부모 아래의 한 자리로 옮기는 일. 부모가 없으면 최상위다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Relocation {
    pub key: String,
    pub parent: Option<String>,
    pub place: Option<Place>,
    pub near: Option<String>,
}

/// 차례로 하면 옮겨지는 목록과, 차례로 하면 제자리로 돌아오는 목록.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Moved {
    pub to: Vec<Relocation>,
    pub back: Vec<Relocation>,
}

/// 한 번에 되돌릴 작업.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Step<V> {
    pub action: String,
    #[serde(default = "Vec::new")]
    pub cells: Vec<CellStep<V>>,
    /// 만든 새 행
    #[serde(default = "Vec::new")]
    pub added: Vec<NewRow<V>>,
    /// 없앤 새 행
    #[serde(default = "Vec::new")]
    pub dropped: Vec<NewRow<V>>,
    /// 지울 행으로 표시한 행의 키
    #[serde(default)]
    pub removed: Vec<String>,
    /// 계층에서 옮긴 행. 옮기는 순서와 되돌리는 순서가 다르므로 둘 다 갖는다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub moved: Option<Moved>,
}

impl<V> Step<V> {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.cells.is_empty()
            && self.added.is_empty()
            && self.dropped.is_empty()
            && self.removed.is_empty()
            && self.moved.is_none()
    }

    fn rename(&mut self, from: &str, to: &str) {
        let cells = self.cells.iter_mut().map(|cell| &mut cell.key);
        let rows = self.added.iter_mut().chain(&mut self.dropped);
        let keys = cells
            .chain(rows.map(|row| &mut row.key))
            .chain(&mut self.removed);
        for key in keys.filter(|key| *key == from) {
            to.clone_into(key);
        }
    }

    fn keep_columns(&mut self, columns: &BTreeSet<String>) -> bool {
        let mut changed = false;
        let mut keep = |column: &String| {
            let known = columns.contains(column);
            changed |= !known;
            known
        };
        self.cells.retain(|cell| keep(&cell.column));
        for row in self.added.iter_mut().chain(&mut self.dropped) {
            row.values.retain(|column, _| keep(column));
        }
        changed
    }

    fn keys(&self) -> impl Iterator<Item = &String> {
        let rows = self.added.iter().chain(&self.dropped);
        self.cells
            .iter()
            .map(|cell| &cell.key)
            .chain(rows.map(|row| &row.key))
            .chain(&self.removed)
    }

    /// 이 작업이 그 셀에 남긴 값.
    fn after(&mut self, key: &str, column: &str) -> Option<&mut Shot<V>> {
        let cell = self
            .cells
            .iter_mut()
            .find(|cell| cell.key == key && cell.column == column);
        if let Some(cell) = cell {
            return Some(&mut cell.after);
        }
        let row = self.added.iter_mut().find(|row| row.key == key)?;
        row.values.get_mut(column)
    }

    /// 이 작업을 하기 전의 값.
    fn before(&mut self, key: &str, column: &str) -> Option<&mut Shot<V>> {
        self.cells
            .iter_mut()
            .find(|cell| cell.key == key && cell.column == column)
            .map(|cell| &mut cell.before)
    }
}

/// 다음에 되돌리거나 다시 할 작업의 이름.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Next {
    pub undo: Option<String>,
    pub redo: Option<String>,
}

pub struct History<V> {
    limit: usize,
    past: VecDeque<Step<V>>,
    future: Vec<Step<V>>,
}

impl<V> History<V> {
    /// `limit`보다 오래된 작업은 잊는다.
    #[must_use]
    pub fn new(limit: usize) -> Self {
        Self {
            limit,
            past: VecDeque::new(),
            future: Vec::new(),
        }
    }

    /// 새 작업을 적는다. 되돌렸던 작업은 더는 다시 할 수 없다.
    pub fn push(&mut self, step: Step<V>) {
        if step.is_empty() {
            return;
        }
        self.future.clear();
        self.keep(step);
    }

    fn keep(&mut self, step: Step<V>) {
        self.past.push_back(step);
        while self.past.len() > self.limit {
            self.past.pop_front();
        }
    }

    /// 되돌릴 작업. 꺼내지 않는다.
    #[must_use]
    pub fn past(&self) -> Option<&Step<V>> {
        self.past.back()
    }

    /// 다시 할 작업. 꺼내지 않는다.
    #[must_use]
    pub fn future(&self) -> Option<&Step<V>> {
        self.future.last()
    }

    /// 마지막 작업을 꺼낸다. 되돌린 부분을 [`Self::undone`]으로 돌려준다.
    pub fn undo(&mut self) -> Option<Step<V>> {
        self.past.pop_back()
    }

    pub fn undone(&mut self, step: Step<V>) {
        if !step.is_empty() {
            self.future.push(step);
        }
    }

    /// 마지막으로 되돌린 작업을 꺼낸다. 다시 한 부분을 [`Self::redone`]으로 돌려준다.
    pub fn redo(&mut self) -> Option<Step<V>> {
        self.future.pop()
    }

    pub fn redone(&mut self, step: Step<V>) {
        if !step.is_empty() {
            self.keep(step);
        }
    }

    /// 행의 키가 바뀌었다. 저장한 새 행이거나 다시 만든 새 행이다.
    pub fn rename(&mut self, from: &str, to: &str) {
        for step in self.past.iter_mut().chain(&mut self.future) {
            step.rename(from, to);
        }
    }

    /// 저장하면서 서버가 값을 다듬었다. 보낸 값을 만든 작업과 그 뒤의 작업만 고쳐, 되돌릴 때 남이 고친 것으로 보지 않게 한다.
    /// 앞서 같은 값이었던 때의 기록은 그대로 둔다.
    pub fn amend(&mut self, key: &str, column: &str, sent: &V, saved: &V)
    where
        V: Clone + PartialEq,
    {
        let fix = |shot: Option<&mut Shot<V>>| match shot {
            Some(shot) if shot.value == *sent => {
                shot.value.clone_from(saved);
                true
            }
            _ => false,
        };
        // 되돌린 작업은 다음에 다시 할 것의 앞 값만 지금 값과 견준다.
        let undone = self
            .future
            .iter_mut()
            .rev()
            .find_map(|step| step.before(key, column));
        fix(undone);
        for step in self.past.iter_mut().rev() {
            if fix(step.after(key, column)) {
                break;
            }
            fix(step.before(key, column));
        }
    }

    /// 볼 수 없게 된 열의 값을 지운다. 지운 것이 있으면 `true`다.
    pub fn keep_columns(&mut self, columns: &BTreeSet<String>) -> bool {
        let mut changed = false;
        for step in self.past.iter_mut().chain(&mut self.future) {
            changed |= step.keep_columns(columns);
        }
        self.past.retain(|step| !step.is_empty());
        self.future.retain(|step| !step.is_empty());
        changed
    }

    pub fn clear(&mut self) {
        self.past.clear();
        self.future.clear();
    }

    #[must_use]
    pub fn next(&self) -> Next {
        Next {
            undo: self.past.back().map(|step| step.action.clone()),
            redo: self.future.last().map(|step| step.action.clone()),
        }
    }

    /// 이력에 든 모든 행의 키. 다른 쪽으로 넘어가도 이 행의 값은 갖고 있어야 한다.
    #[must_use]
    pub fn keys(&self) -> BTreeSet<&String> {
        self.past
            .iter()
            .chain(&self.future)
            .flat_map(Step::keys)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shot(value: i32) -> Shot<i32> {
        Shot {
            value,
            unread: None,
        }
    }

    fn step(action: &str, cells: &[(&str, i32, i32)]) -> Step<i32> {
        Step {
            action: action.to_owned(),
            cells: cells
                .iter()
                .map(|(key, before, after)| CellStep {
                    key: (*key).to_owned(),
                    column: "price".to_owned(),
                    before: shot(*before),
                    after: shot(*after),
                })
                .collect(),
            added: Vec::new(),
            dropped: Vec::new(),
            removed: Vec::new(),
            moved: None,
        }
    }

    fn names(history: &History<i32>) -> (Option<String>, Option<String>) {
        let Next { undo, redo } = history.next();
        (undo, redo)
    }

    fn some(name: &str) -> Option<String> {
        Some(name.to_owned())
    }

    #[test]
    fn ac193_moves_whole_steps_between_the_two_sides() {
        let mut history = History::new(10);
        history.push(step("paste", &[("a", 1, 2), ("b", 3, 4)]));
        history.push(step("fill", &[("a", 2, 5)]));
        let last = history.undo().unwrap();
        assert_eq!(last.action, "fill");
        history.undone(last);
        let first = history.undo().unwrap();
        assert_eq!(first.cells.len(), 2);
        history.undone(first);
        assert_eq!(names(&history), (None, some("paste")));
        let again = history.redo().unwrap();
        history.redone(again);
        assert_eq!(names(&history), (some("paste"), some("fill")));
    }

    #[test]
    fn new_work_drops_what_was_undone() {
        let mut history = History::new(10);
        history.push(step("paste", &[("a", 1, 2)]));
        let last = history.undo().unwrap();
        history.undone(last);
        // 바뀐 것이 없으면 작업으로 치지 않는다.
        history.push(step("clear", &[]));
        assert_eq!(names(&history), (None, some("paste")));
        history.push(step("fill", &[("a", 1, 9)]));
        assert_eq!(names(&history), (some("fill"), None));
    }

    #[test]
    fn keeps_only_the_part_that_was_undone() {
        let mut history = History::new(10);
        history.push(step("paste", &[("a", 1, 2), ("b", 3, 4)]));
        let mut last = history.undo().unwrap();
        last.cells.truncate(1);
        history.undone(last);
        assert_eq!(history.redo().unwrap().cells.len(), 1);
        history.undone(step("paste", &[]));
        assert_eq!(names(&history), (None, None));
    }

    #[test]
    fn forgets_the_oldest_beyond_the_limit() {
        let mut history = History::new(2);
        for action in ["one", "two", "three"] {
            history.push(step(action, &[("a", 1, 2)]));
        }
        assert_eq!(history.undo().unwrap().action, "three");
        assert_eq!(history.undo().unwrap().action, "two");
        assert!(history.undo().is_none());
    }

    #[test]
    fn keeps_a_move_that_changes_no_cell() {
        let relocation = |parent: &str| Relocation {
            key: "a".to_owned(),
            parent: some(parent),
            place: Some(Place::First),
            near: None,
        };
        let mut history = History::new(10);
        let mut moving = step("move", &[]);
        moving.moved = Some(Moved {
            to: vec![relocation("q")],
            back: vec![relocation("p")],
        });
        history.push(moving);
        let last = history.undo().unwrap();
        assert_eq!(last.moved.as_ref().unwrap().back, [relocation("p")]);
        history.undone(last);
        assert_eq!(names(&history), (None, some("move")));
    }

    #[test]
    fn follows_renamed_rows_on_both_sides() {
        let mut history = History::new(10);
        let mut add = step("addRows", &[]);
        add.added.push(NewRow {
            key: "new-1".to_owned(),
            values: BTreeMap::new(),
            spot: 0,
        });
        history.push(add);
        history.push(step("edit", &[("new-1", 1, 2)]));
        let last = history.undo().unwrap();
        history.undone(last);
        history.rename("new-1", "ORD-9");
        assert!(history.keys().contains(&"ORD-9".to_owned()));
        assert_eq!(history.redo().unwrap().cells[0].key, "ORD-9");
        assert_eq!(history.undo().unwrap().added[0].key, "ORD-9");
    }

    #[test]
    fn looking_does_not_take_the_step_and_saved_values_replace_sent_ones() {
        let mut history = History::new(10);
        let mut add = step("addRows", &[]);
        add.added.push(NewRow {
            key: "a".to_owned(),
            values: BTreeMap::from([("price".to_owned(), shot(1))]),
            spot: 0,
        });
        history.push(add);
        history.push(step("edit", &[("a", 1, 2)]));
        assert_eq!(history.past().unwrap().action, "edit");
        assert!(history.future().is_none());
        history.amend("a", "price", &2, &20);
        history.amend("b", "price", &1, &10);
        let last = history.undo().unwrap();
        assert_eq!(
            (last.cells[0].before.value, last.cells[0].after.value),
            (1, 20)
        );
        history.undone(last);
        assert_eq!(history.future().unwrap().action, "edit");
        history.amend("a", "price", &1, &10);
        assert_eq!(history.past().unwrap().added[0].values["price"].value, 10);
        assert_eq!(history.future().unwrap().cells[0].before.value, 10);
        assert!(history.keys().contains(&"a".to_owned()));
    }

    #[test]
    fn saved_values_do_not_rewrite_older_steps_with_the_same_value() {
        let mut history = History::new(10);
        for (before, after) in [(1, 20), (20, 30), (30, 20), (20, 40)] {
            history.push(step("edit", &[("a", before, after)]));
        }
        history.amend("a", "price", &20, &21);
        let values: Vec<(i32, i32)> = std::iter::from_fn(|| history.undo())
            .map(|step| (step.cells[0].before.value, step.cells[0].after.value))
            .collect();
        assert_eq!(values, [(21, 40), (30, 21), (20, 30), (1, 20)]);
    }

    #[test]
    fn drops_values_of_columns_that_can_no_longer_be_seen() {
        let mut history = History::new(10);
        history.push(step("paste", &[("a", 1, 2)]));
        let mut both = step("fill", &[("a", 2, 3)]);
        both.cells.push(CellStep {
            key: "a".to_owned(),
            column: "memo".to_owned(),
            before: shot(0),
            after: shot(1),
        });
        history.push(both);
        let both = BTreeSet::from(["memo".to_owned(), "price".to_owned()]);
        assert!(!history.keep_columns(&both));
        assert!(history.keep_columns(&BTreeSet::from(["memo".to_owned()])));
        assert_eq!(history.undo().unwrap().cells.len(), 1);
        assert!(history.undo().is_none());
    }
}
