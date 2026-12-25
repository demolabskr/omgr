//! 행과 열의 지금 자리. 주소와 키를 서로 바꾼다.

use std::collections::HashMap;
use std::sync::Arc;

use crate::ast::{ColumnId, RowId};
use crate::value::ErrorCode;

/// 자리에 없는 행이나 열.
const NOWHERE: u32 = u32::MAX;

/// 열의 이름표.
#[derive(Clone, Debug)]
pub(crate) struct ColumnInfo {
    pub key: Arc<str>,
    pub title: Arc<str>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Presence {
    Here,
    /// 키는 알지만 자료를 받지 않았다.
    Unread,
    Removed,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct Layout {
    pub columns: Vec<ColumnInfo>,
    column_ids: HashMap<Arc<str>, ColumnId>,
    /// 화면의 왼쪽부터. 숨긴 열은 뒤에 있다.
    pub column_order: Vec<ColumnId>,
    column_places: Vec<u32>,
    row_keys: Vec<Arc<str>>,
    row_ids: HashMap<Arc<str>, RowId>,
    row_presence: Vec<Presence>,
    /// 화면의 위부터. 지금 조건에서 빠진 행은 뒤에 있다.
    pub row_order: Vec<RowId>,
    row_places: Vec<u32>,
    /// 자리마다의 0부터 센 행 번호. 앞의 쪽이나 사이의 행을 받지 않았을 때만 있고, 비었으면 자리 그대로다.
    slots: Vec<u32>,
    /// 받지 않은 행이 있는지
    pub partial: bool,
}

fn places(order: impl Iterator<Item = usize>, count: usize) -> Vec<u32> {
    let mut found = vec![NOWHERE; count];
    for (place, index) in order.enumerate() {
        found[index] = u32::try_from(place).unwrap_or(NOWHERE);
    }
    found
}

fn place_of(places: &[u32], index: usize) -> Option<usize> {
    places
        .get(index)
        .filter(|place| **place != NOWHERE)
        .map(|place| *place as usize)
}

/// 0부터 센 열의 글자. 26이면 `AA`다.
#[must_use]
pub fn column_letters(mut index: usize) -> String {
    let mut letters = Vec::new();
    loop {
        letters.push(char::from(b'A' + u8::try_from(index % 26).unwrap_or(0)));
        if index < 26 {
            break;
        }
        index = index / 26 - 1;
    }
    letters.iter().rev().collect()
}

/// `AA`가 26인 0부터 센 자리. 세 글자까지만 읽는다.
pub(crate) fn letters_index(text: &str) -> Option<usize> {
    if text.is_empty() || text.len() > 3 || !text.bytes().all(|byte| byte.is_ascii_alphabetic()) {
        return None;
    }
    let count = text.bytes().fold(0, |sum, byte| {
        sum * 26 + usize::from(byte.to_ascii_uppercase() - b'A') + 1
    });
    Some(count - 1)
}

impl Layout {
    pub(crate) fn add_column(&mut self, key: &str, title: &str) -> ColumnId {
        if let Some(id) = self.column_ids.get(key) {
            self.columns[id.index()].title = title.into();
            return *id;
        }
        let id = ColumnId(u32::try_from(self.columns.len()).unwrap_or(NOWHERE));
        let key: Arc<str> = key.into();
        self.columns.push(ColumnInfo {
            key: Arc::clone(&key),
            title: title.into(),
        });
        self.column_ids.insert(key, id);
        self.column_order.push(id);
        self.place_columns();
        id
    }

    /// 새 행이면 번호를 만들고 맨 뒤에 둔다. `true`면 없던 행이거나 받지 않았던 행이다.
    pub(crate) fn add_row(&mut self, key: &str, presence: Presence) -> (RowId, bool) {
        if let Some(id) = self.row_ids.get(key).copied() {
            let before = self.row_presence[id.index()];
            if before == presence || presence == Presence::Unread {
                return (id, false);
            }
            self.row_presence[id.index()] = presence;
            if self.row_places[id.index()] == NOWHERE {
                self.row_places[id.index()] =
                    u32::try_from(self.row_order.len()).unwrap_or(NOWHERE);
                self.append(id);
            }
            return (id, true);
        }
        let id = RowId(u32::try_from(self.row_keys.len()).unwrap_or(NOWHERE));
        let key: Arc<str> = key.into();
        self.row_keys.push(Arc::clone(&key));
        self.row_ids.insert(key, id);
        self.row_presence.push(presence);
        if presence == Presence::Here {
            self.row_places
                .push(u32::try_from(self.row_order.len()).unwrap_or(NOWHERE));
            self.append(id);
        } else {
            self.row_places.push(NOWHERE);
        }
        (id, true)
    }

    fn append(&mut self, id: RowId) {
        if let Some(last) = self.slots.last() {
            self.slots.push(last + 1);
        }
        self.row_order.push(id);
    }

    pub(crate) fn drop_rows(&mut self, gone: &[RowId]) {
        for id in gone {
            self.row_presence[id.index()] = Presence::Removed;
        }
        if !self.slots.is_empty() {
            self.slots = std::mem::take(&mut self.slots)
                .into_iter()
                .zip(&self.row_order)
                .filter(|(_, id)| self.row_presence[id.index()] == Presence::Here)
                .map(|(slot, _)| slot)
                .collect();
        }
        let Self {
            row_order,
            row_presence,
            ..
        } = self;
        row_order.retain(|id| row_presence[id.index()] == Presence::Here);
        self.place_rows();
    }

    /// 자리가 없는 행이 지운 것인지 아직 받지 않은 것인지 정한다.
    pub(crate) fn set_absent(&mut self, id: RowId, presence: Presence) {
        self.row_presence[id.index()] = presence;
    }

    /// 새 키로 바꾼다. 저장한 새 행이 서버의 키를 받을 때다.
    pub(crate) fn rename_row(&mut self, from: &str, to: &str) -> bool {
        if self.row_ids.contains_key(to) {
            return false;
        }
        let Some(id) = self.row_ids.remove(from) else {
            return false;
        };
        let key: Arc<str> = to.into();
        self.row_keys[id.index()] = Arc::clone(&key);
        self.row_ids.insert(key, id);
        true
    }

    fn place_rows(&mut self) {
        self.row_places = places(
            self.row_order.iter().map(|id| id.index()),
            self.row_keys.len(),
        );
    }

    fn place_columns(&mut self) {
        self.column_places = places(
            self.column_order.iter().map(|id| id.index()),
            self.columns.len(),
        );
    }

    /// 화면에 보이는 행 번호. `numbers`는 `shown`과 짝이고 위에서부터 커진다.
    pub(crate) fn number_rows(&mut self, shown: &[RowId], numbers: &[u32]) {
        self.order_rows(shown.iter().copied());
        let known = shown.len() == numbers.len()
            && numbers.windows(2).all(|pair| pair[0] < pair[1])
            && self.row_order.starts_with(shown);
        if known
            && numbers
                .last()
                .is_some_and(|last| *last as usize >= numbers.len())
        {
            self.slots = numbers.to_vec();
            while self.slots.len() < self.row_order.len() {
                self.slots
                    .push(self.slots.last().map_or(0, |last| last + 1));
            }
        }
    }

    pub(crate) fn slots(&self) -> Vec<u32> {
        self.slots.clone()
    }

    /// 행을 넣어 보기 전의 번호로 되돌린다.
    pub(crate) fn restore_slots(&mut self, slots: Vec<u32>) {
        self.slots = slots;
    }

    /// 그 자리의 0부터 센 행 번호
    pub(crate) fn slot(&self, place: usize) -> usize {
        self.slots.get(place).map_or(place, |slot| *slot as usize)
    }

    pub(crate) fn row_slot(&self, id: RowId) -> Option<usize> {
        self.row_place(id).map(|place| self.slot(place))
    }

    /// 그 번호의 행. 받지 않은 자리면 까닭이 다르다.
    pub(crate) fn row_at(&self, slot: usize) -> Result<RowId, ErrorCode> {
        let place = if self.slots.is_empty() {
            Some(slot)
        } else {
            u32::try_from(slot)
                .ok()
                .and_then(|slot| self.slots.binary_search(&slot).ok())
        };
        place
            .and_then(|place| self.row_order.get(place).copied())
            // 자료를 받기 전이면 없는 행이 아니라 아직 모르는 행이다.
            .ok_or(if self.partial || self.row_order.is_empty() {
                ErrorCode::NotAvailable
            } else {
                ErrorCode::Reference
            })
    }

    /// 화면의 순서. 적지 않은 행은 앞선 순서대로 뒤에 둔다.
    pub(crate) fn order_rows(&mut self, shown: impl Iterator<Item = RowId>) {
        let mut seen = vec![false; self.row_keys.len()];
        let mut order = Vec::with_capacity(self.row_order.len());
        for id in shown {
            if self.row_presence[id.index()] == Presence::Here && !seen[id.index()] {
                seen[id.index()] = true;
                order.push(id);
            }
        }
        order.extend(self.row_order.iter().filter(|id| !seen[id.index()]));
        self.row_order = order;
        self.slots.clear();
        self.place_rows();
    }

    pub(crate) fn order_columns(&mut self, shown: impl Iterator<Item = ColumnId>) {
        let mut order: Vec<ColumnId> = Vec::with_capacity(self.columns.len());
        for id in shown {
            if !order.contains(&id) {
                order.push(id);
            }
        }
        let rest: Vec<ColumnId> = self
            .column_order
            .iter()
            .filter(|id| !order.contains(id))
            .copied()
            .collect();
        order.extend(rest);
        self.column_order = order;
        self.place_columns();
    }

    pub(crate) fn remove_column(&mut self, id: ColumnId) {
        self.column_order.retain(|other| *other != id);
        self.place_columns();
    }

    /// 없앤 열이면 되살리고 `true`를 돌려준다. 처음 더한 열은 이미 제자리에 있다.
    pub(crate) fn restore_column(&mut self, id: ColumnId) -> bool {
        let gone = self.column_place(id).is_none();
        if gone {
            self.column_order.push(id);
            self.place_columns();
        }
        gone
    }

    pub(crate) fn column(&self, key: &str) -> Option<ColumnId> {
        self.column_ids.get(key).copied()
    }

    /// 지운 열이 아니면 그 열이다.
    pub(crate) fn live_column(&self, key: &str) -> Option<ColumnId> {
        self.column(key)
            .filter(|id| self.column_place(*id).is_some())
    }

    pub(crate) fn row(&self, key: &str) -> Option<RowId> {
        self.row_ids.get(key).copied()
    }

    pub(crate) fn row_key(&self, id: RowId) -> &Arc<str> {
        &self.row_keys[id.index()]
    }

    pub(crate) fn presence(&self, id: RowId) -> Presence {
        self.row_presence[id.index()]
    }

    pub(crate) fn row_count(&self) -> usize {
        self.row_keys.len()
    }

    pub(crate) fn row_place(&self, id: RowId) -> Option<usize> {
        place_of(&self.row_places, id.index())
    }

    pub(crate) fn column_place(&self, id: ColumnId) -> Option<usize> {
        place_of(&self.column_places, id.index())
    }

    /// 그 제목을 쓰는 열
    pub(crate) fn titled(&self, title: &str) -> Vec<ColumnId> {
        self.column_order
            .iter()
            .filter(|id| self.columns[id.index()].title.trim() == title.trim())
            .copied()
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 열의_글자와_자리가_서로_바뀐다() {
        for (index, letters) in [
            (0, "A"),
            (25, "Z"),
            (26, "AA"),
            (51, "AZ"),
            (52, "BA"),
            (701, "ZZ"),
            (702, "AAA"),
        ] {
            assert_eq!(column_letters(index), letters);
            assert_eq!(letters_index(letters), Some(index));
        }
        assert_eq!(letters_index("A1"), None);
        assert_eq!(letters_index("ABCD"), None);
    }
}
