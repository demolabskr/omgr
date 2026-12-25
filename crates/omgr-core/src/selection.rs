//! 페이지를 넘어 유지하는 선택과 복귀 때의 확인.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::{Error, ErrorCode, ExportQuery, Grid, Notice, Outcome, RowKey};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PageSelection {
    None,
    Some,
    All,
}

impl PageSelection {
    pub(crate) fn of(selected: &[bool]) -> Self {
        match selected.iter().filter(|value| **value).count() {
            0 => Self::None,
            count if count == selected.len() => Self::All,
            _ => Self::Some,
        }
    }
}

/// `verifySelection`에 넘길 값.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyRequest {
    pub request_id: u32,
    pub keys: Vec<RowKey>,
    pub query: ExportQuery,
}

/// 저장과 복귀에 쓰는 선택. `all`이면 `keys`는 제외한 행이다.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedSelection {
    pub all: bool,
    pub keys: Vec<RowKey>,
}

#[derive(Debug, Default)]
pub(crate) struct Selection {
    /// 검색 결과 전체를 골랐다. 이때 `keys`는 제외한 행이다.
    all: bool,
    keys: BTreeSet<RowKey>,
    /// 복귀 상태에서 가져와 아직 확인하지 않은 키.
    unverified: BTreeSet<RowKey>,
    verifying: Option<(u32, BTreeSet<RowKey>)>,
    /// 제외한 행 가운데 지금 결과에 없는 것. 다시 나타날 수 있어 제외는 풀지 않고 건수에서만 뺀다.
    absent: BTreeSet<RowKey>,
    /// 제외한 행을 확인한 조회 결과
    checked: Option<String>,
}

impl Selection {
    pub(crate) fn restored(saved: SavedSelection) -> Self {
        let keys: BTreeSet<RowKey> = saved.keys.into_iter().collect();
        Self {
            unverified: keys.clone(),
            all: saved.all,
            keys,
            ..Self::default()
        }
    }

    fn everything() -> Self {
        Self {
            all: true,
            ..Self::default()
        }
    }

    /// 선택한 키를 다음 조회 뒤에 다시 확인하게 한다.
    pub(crate) fn distrust(&mut self) {
        self.unverified = self.keys.clone();
        self.verifying = None;
    }

    /// 전체 선택은 결과가 바뀌면 제외한 행이 아직 있는지 다시 확인해야 건수가 맞다.
    pub(crate) fn seen_in(&mut self, result_id: &str, page_keys: &[RowKey]) {
        if !self.all || self.keys.is_empty() {
            return;
        }
        if self.checked.as_deref() != Some(result_id) {
            self.checked = Some(result_id.to_owned());
            self.absent.clear();
            self.distrust();
        }
        for key in page_keys {
            self.absent.remove(key);
        }
    }

    /// 쪽을 나누지 않는 목록에서 결과 전체를 얼마나 골랐는지.
    pub(crate) fn whole(&self) -> PageSelection {
        match (self.all, self.keys.len() == self.absent.len()) {
            (true, true) => PageSelection::All,
            (false, _) if self.keys.is_empty() => PageSelection::None,
            _ => PageSelection::Some,
        }
    }

    pub(crate) fn is_empty(&self) -> bool {
        !self.all && self.keys.is_empty()
    }

    pub(crate) fn is_all(&self) -> bool {
        self.all
    }

    fn count(&self, total: Option<u64>) -> u64 {
        let keys = self.keys.len() as u64;
        if self.all {
            let excluded = keys - self.absent.len() as u64;
            total.unwrap_or(0).saturating_sub(excluded)
        } else {
            keys
        }
    }

    pub(crate) fn contains(&self, key: &RowKey) -> bool {
        self.keys.contains(key) != self.all
    }

    /// `(고른 키, 제외한 키)`. 둘 가운데 하나만 있다.
    pub(crate) fn targets(&self) -> (Option<Vec<RowKey>>, Option<Vec<RowKey>>) {
        let keys = self.keys.iter().cloned().collect();
        if self.all {
            (None, Some(keys))
        } else {
            (Some(keys), None)
        }
    }

    pub(crate) fn saved(&self) -> SavedSelection {
        SavedSelection {
            all: self.all,
            keys: self.keys.iter().cloned().collect(),
        }
    }

    pub(crate) fn is_verified(&self) -> bool {
        self.unverified.is_empty()
    }

    /// 바뀐 것이 있으면 `true`.
    fn set(&mut self, key: &RowKey, selected: bool) -> bool {
        if selected != self.all {
            self.keys.insert(key.clone())
        } else {
            self.unverified.remove(key);
            self.absent.remove(key);
            self.keys.remove(key)
        }
    }
}

impl Grid {
    pub(crate) fn selected_count(&self) -> u64 {
        self.selection.count(self.whole_count())
    }

    /// 조건에 맞는 모든 행의 수.
    pub(crate) fn whole_count(&self) -> Option<u64> {
        self.matched.or(self.total)
    }

    /// 전체 선택에서 모든 행을 뺐으면 선택이 없는 상태로 되돌린다.
    fn selection_changed(&mut self) {
        // 제외한 행이 아직 결과에 있는지 모르면 건수도 정확하지 않다.
        if self.selection.is_all()
            && self.selection.is_verified()
            && self.total.is_some()
            && self.selected_count() == 0
        {
            self.selection = Selection::default();
        }
        self.export_conditions_changed();
    }

    /// 보이지 않는 쪽까지 지금 조건의 결과를 모두 고른다.
    pub fn select_all(&mut self) -> Result<(), Error> {
        if !self.can().select {
            return Err(ErrorCode::RowKeyInvalid.into());
        }
        self.selection = Selection::everything();
        self.export_conditions_changed();
        Ok(())
    }

    /// 화면에 받은 여러 행을 한 번에 고르거나 해제한다.
    pub fn select_rows(&mut self, keys: &[RowKey], selected: bool) -> Result<(), Error> {
        if !self.can().select || !keys.iter().all(|key| self.is_loaded(key)) {
            return Err(ErrorCode::RowKeyInvalid.into());
        }
        let mut changed = false;
        for key in keys {
            changed |= self.selection.set(key, selected);
        }
        if changed {
            self.selection_changed();
        }
        Ok(())
    }

    /// 아직 받지 않은 행까지 고르거나 해제한다. 키는 서버나 자료에서 확인한 것이어야 한다.
    pub fn select_known(&mut self, keys: &[RowKey], selected: bool) -> Result<(), Error> {
        if !self.can().select || keys.iter().any(|key| key.0.is_empty()) {
            return Err(ErrorCode::RowKeyInvalid.into());
        }
        let mut changed = false;
        for key in keys {
            changed |= self.selection.set(key, selected);
        }
        if changed {
            self.selection_changed();
        }
        Ok(())
    }

    pub fn toggle_row(&mut self, key: &str) -> Result<(), Error> {
        let key = RowKey(key.to_owned());
        if !self.can().select || !self.is_loaded(&key) {
            return Err(ErrorCode::RowKeyInvalid.into());
        }
        let selected = !self.selection.contains(&key);
        self.selection.set(&key, selected);
        self.selection_changed();
        Ok(())
    }

    pub fn toggle_page(&mut self, selected: bool) -> Result<(), Error> {
        if !self.can().select {
            return Err(ErrorCode::RowKeyInvalid.into());
        }
        let mut changed = false;
        for key in &self.page_keys {
            changed |= self.selection.set(key, selected);
        }
        if changed {
            self.selection_changed();
        }
        Ok(())
    }

    pub fn is_selected(&self, key: &RowKey) -> bool {
        self.selection.contains(key)
    }

    pub fn clear_selection(&mut self) {
        let changed = !self.selection.is_empty();
        self.selection = Selection::default();
        if changed {
            self.export_conditions_changed();
        }
    }

    pub fn begin_verify(&mut self) -> Option<VerifyRequest> {
        if self.selection.unverified.is_empty() {
            return None;
        }
        let request_id = self.requests.advance()?;
        let keys = self.selection.unverified.clone();
        self.selection.verifying = Some((request_id, keys.clone()));
        Some(VerifyRequest {
            request_id,
            keys: keys.into_iter().collect(),
            query: self.export_query(),
        })
    }

    fn take_verifying(&mut self, request_id: u32) -> Option<BTreeSet<RowKey>> {
        self.selection
            .verifying
            .take_if(|(id, _)| *id == request_id)
            .map(|(_, keys)| keys)
    }

    /// 확인하는 사이 사용자가 다시 고른 행은 건드리지 않는다.
    fn drop_unconfirmed(&mut self, keys: &BTreeSet<RowKey>, notice: Notice) {
        let mut changed = false;
        for key in keys {
            if self.selection.unverified.contains(key) {
                changed |= self.selection.set(key, false);
            }
        }
        if changed {
            self.notify(notice);
            self.export_conditions_changed();
        }
    }

    /// 요청한 키 가운데 돌려받지 못한 것만 해제한다.
    pub fn accept_verified(&mut self, request_id: u32, keys: &[RowKey]) -> Outcome {
        let Some(mut requested) = self.take_verifying(request_id) else {
            return Outcome::Stale;
        };
        for key in keys {
            requested.remove(key);
        }
        if self.selection.all {
            requested.retain(|key| self.selection.keys.contains(key));
            self.selection.absent = requested;
            self.selection.unverified.clear();
            self.selection_changed();
            return Outcome::Applied;
        }
        self.drop_unconfirmed(&requested, Notice::SelectionCleared);
        self.selection.unverified.clear();
        Outcome::Applied
    }

    pub fn fail_verify(&mut self, request_id: u32) -> Outcome {
        let Some(requested) = self.take_verifying(request_id) else {
            return Outcome::Stale;
        };
        // 전체 선택에서 제외한 행은 확인하지 못해도 제외한 채로 두면 된다.
        if !self.selection.all {
            self.drop_unconfirmed(&requested, Notice::SelectionUnverified);
        }
        self.selection.unverified.clear();
        Outcome::Applied
    }
}
