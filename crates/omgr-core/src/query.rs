//! 조회 조건, 요청 순서와 페이지 응답.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::{
    ColumnKey, Condition, Config, Direction, Error, ErrorCode, FilterConfig, Grid, Notice, Outcome,
    Permissions, RowKey, SavedSelection, Sort, selection::Selection, trail::Trail,
};

/// JavaScript number가 정확히 담을 수 있는 가장 큰 정수.
pub(crate) const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    pub search: String,
    pub filters: BTreeMap<String, String>,
    pub condition: Option<Condition>,
    pub sort: Vec<Sort>,
    pub page: u32,
    pub page_size: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Idle,
    Loading,
    Ready,
    Empty,
    NoMatch,
    Denied,
    Failed,
    InvalidQuery,
    InvalidKeys,
    /// 필수 필터를 고르지 않아 조회하지 않았다.
    NeedsInput,
}

/// 복귀할 때 쓰는 상태. 이전 형식도 읽어 지금 형식으로 바꾼다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", try_from = "AnyState")]
pub struct SavedState {
    pub version: u32,
    pub search: String,
    pub filters: BTreeMap<String, String>,
    pub condition: Option<Condition>,
    pub sort: Vec<Sort>,
    pub page: u32,
    pub page_size: u32,
    pub selection: SavedSelection,
    /// 커서로 이어 받는 표에서 둘째 구간부터의 시작 커서
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cursors: Vec<String>,
    /// 차트에서 고른 항목처럼 사용자의 조건과 따로 덧붙인 조건
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focus: Option<Condition>,
    /// 저장소가 볼 수 없는 조건을 뺐다고 알렸다. 보기를 적용할 때만 쓴다.
    #[serde(skip_serializing)]
    pub blocked: bool,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum AnySort {
    Many(Vec<Sort>),
    One(Option<Sort>),
}

/// 1판은 `sort`가 하나이고 선택이 `selectedKeys`다.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnyState {
    version: u32,
    search: String,
    filters: BTreeMap<String, String>,
    #[serde(default)]
    condition: Option<Condition>,
    sort: AnySort,
    page: u32,
    page_size: u32,
    #[serde(default)]
    selected_keys: Vec<RowKey>,
    #[serde(default)]
    selection: Option<SavedSelection>,
    #[serde(default)]
    cursors: Vec<String>,
    #[serde(default)]
    focus: Option<Condition>,
    #[serde(default)]
    blocked: bool,
}

impl TryFrom<AnyState> for SavedState {
    type Error = &'static str;

    fn try_from(state: AnyState) -> Result<Self, Self::Error> {
        let old = state.version == 1;
        let selection = if old {
            SavedSelection {
                all: false,
                keys: state.selected_keys,
            }
        } else {
            state.selection.ok_or("selection")?
        };
        Ok(Self {
            version: if old { 2 } else { state.version },
            search: state.search,
            filters: state.filters,
            condition: state.condition,
            sort: match state.sort {
                AnySort::Many(sort) => sort,
                AnySort::One(sort) => sort.into_iter().collect(),
            },
            page: state.page,
            page_size: state.page_size,
            selection,
            cursors: state.cursors,
            focus: state.focus,
            blocked: state.blocked,
        })
    }
}

/// 볼 수 없는 열을 쓰는 조건을 뺀다.
fn visible_only(condition: Condition, visible: &dyn Fn(&str) -> bool) -> Option<Condition> {
    let keep = |items: Vec<Condition>| {
        items
            .into_iter()
            .filter_map(|item| visible_only(item, visible))
            .collect()
    };
    match condition {
        Condition::All { all } => Condition::All { all: keep(all) }.normalize(),
        Condition::Any { any } => Condition::Any { any: keep(any) }.normalize(),
        Condition::Rule(rule) => visible(&rule.key).then_some(Condition::Rule(rule)),
    }
}

impl Query {
    fn is_unfiltered(&self, config: &Config) -> bool {
        self.search.is_empty()
            && self.filters.keys().all(|key| config.is_outer(key))
            && self.condition.is_none()
    }
}

/// `loadPage`에 넘길 요청.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadRequest {
    pub request_id: u32,
    /// 커서로 이어 받는 표에서 둘째 구간부터 있다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(flatten)]
    pub query: Query,
}

/// `loadPage`의 응답에서 행 값을 뺀 것.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageResponse {
    /// 문자열이 아니던 키는 `None`이다.
    pub keys: Vec<Option<RowKey>>,
    /// 커서로 이어 받는 표에서만 뺄 수 있다.
    #[serde(default)]
    pub total: Option<u64>,
    /// 다음 구간의 시작 커서. 커서로 이어 받는 표에서 마지막 구간이면 없다.
    #[serde(default)]
    pub next: Option<String>,
    pub page: u32,
    pub page_size: u32,
    pub result_id: String,
    /// 계층에서 이 쪽에 든 최상위 행의 수. 있으면 펼친 하위 행은 쪽 크기로 세지 않는다.
    #[serde(default)]
    pub roots: Option<u32>,
    /// 조건에 맞는 모든 행의 수. `total`이 최상위나 펼친 행만 셀 때 준다.
    #[serde(default)]
    pub matched: Option<u64>,
    #[serde(default)]
    pub columns: Option<Vec<ColumnKey>>,
    #[serde(default)]
    pub permissions: Option<Permissions>,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Pending {
    id: u32,
    page: u32,
    is_reload: bool,
}

/// 볼 수 없는 열 때문에 조회 조건에서 뺀 것
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Dropped {
    Nothing,
    /// 정렬을 뺐거나 처음 조건을 다시 채웠다. 다시 조회하면 된다.
    Sort,
    /// 필터나 상세 조건. 빼면 결과가 넓어진다.
    Condition,
    /// 바꿀 권한이 없어진 검색어나 조건. 언제나 조회를 멈춘다.
    Refused,
}

impl Grid {
    pub fn begin_load(&mut self) -> Result<LoadRequest, Error> {
        match self.status {
            Status::Denied => return Err(ErrorCode::AccessDenied.into()),
            Status::InvalidQuery => return Err(ErrorCode::QueryInvalid.into()),
            _ => {}
        }
        if self.refuse_unpermitted(None) == Dropped::Refused {
            self.stop_view();
            return Err(ErrorCode::QueryInvalid.into());
        }
        if !self.missing_filters().is_empty() {
            self.pending = None;
            self.reload_queued = false;
            self.clear_rows();
            self.total = None;
            self.matched = None;
            self.status = Status::NeedsInput;
            self.error = None;
            return Err(ErrorCode::RequiredInput.into());
        }
        self.pending = None;
        self.begin_trail();
        if !self.reload_queued {
            self.blocks.begin();
        }
        let id = self.requests.advance().ok_or(ErrorCode::ResponseInvalid)?;
        self.pending = Some(Pending {
            id,
            page: self.query.page,
            is_reload: std::mem::take(&mut self.reload_queued),
        });
        self.status = Status::Loading;
        self.error = None;
        self.clear_rows();
        Ok(LoadRequest {
            request_id: id,
            cursor: self.cursor_of(self.query.page),
            query: self.asked_query(),
        })
    }

    pub(crate) fn missing_filters(&self) -> Vec<String> {
        self.config
            .filters
            .iter()
            .filter(|filter| {
                // 볼 수 없는 열의 필터는 고를 수도 없다. 화면 밖에서 정하는 값은 열과 관계없이 기다린다.
                filter.outer || (filter.required && !self.is_hidden(&filter.key))
            })
            .filter(|filter| !self.query.filters.contains_key(&filter.key))
            .map(|filter| filter.key.clone())
            .collect()
    }

    pub(crate) fn allowed_columns(&self, allowed: Option<&[ColumnKey]>) -> Vec<ColumnKey> {
        self.config
            .columns
            .iter()
            .map(|column| &column.key)
            .filter(|key| allowed.is_none_or(|allowed| allowed.contains(key)))
            .cloned()
            .collect()
    }

    /// 볼 수 없게 된 열을 쓰는 필터, 정렬과 조건을 뺀다. 뺀 것이 있으면 `true`.
    fn drop_hidden(&mut self, visible: &[ColumnKey]) -> Dropped {
        let seen = |key: &str| visible.iter().any(|column| column.0 == key);
        let before = self.query.clone();
        // 표에 없는 키로 만든 필터는 열의 권한과 관계없다.
        let config = &self.config;
        self.query
            .filters
            .retain(|key, _| seen(key) || !config.has_column(key) || config.is_outer(key));
        self.query.sort.retain(|sort| seen(&sort.key));
        self.query.condition = self
            .query
            .condition
            .take()
            .and_then(|condition| visible_only(condition, &seen));
        // 고른 항목의 일부만 남기면 다른 것을 고른 셈이 되므로 통째로 푼다.
        let blind = self
            .focus
            .as_ref()
            .is_some_and(|focus| focus.keys().iter().any(|key| !seen(key)));
        if blind {
            self.focus = None;
        }
        if before.filters != self.query.filters || before.condition != self.query.condition {
            Dropped::Condition
        } else if blind || before.sort != self.query.sort {
            Dropped::Sort
        } else {
            Dropped::Nothing
        }
    }

    fn pending(&self, request_id: u32) -> Option<Pending> {
        self.pending.filter(|pending| pending.id == request_id)
    }

    pub(crate) fn fail_load(&mut self, code: ErrorCode) {
        self.pending = None;
        self.reload_queued = false;
        self.clear_rows();
        self.total = None;
        self.matched = None;
        self.status = if code == ErrorCode::QueryInvalid {
            Status::InvalidQuery
        } else {
            Status::Failed
        };
        self.error = Some(code);
    }

    /// `columns`는 서버가 오류와 함께 알려 준 볼 수 있는 열이다. 권한을 잃은 열로 조회해 거절됐으면
    /// 그 조건을 빼고 다시 조회한다. `permissions`도 함께 알려 주면 쓸 수 없게 된 검색어와 조건을 지우고 멈춘다.
    pub fn fail_page(
        &mut self,
        request_id: u32,
        code: ErrorCode,
        columns: Option<&[ColumnKey]>,
        permissions: Option<Permissions>,
    ) -> Outcome {
        let Some(pending) = self.pending(request_id) else {
            return Outcome::Stale;
        };
        if code == ErrorCode::QueryInvalid && (columns.is_some() || permissions.is_some()) {
            if let Some(permissions) = permissions {
                self.server_permissions = permissions;
                if !permissions.read {
                    self.revoke(ErrorCode::AccessDenied);
                    return Outcome::Applied;
                }
            }
            // 열과 기능의 권한을 함께 잃을 수 있다. 볼 수 있는 열을 먼저 정해야 처음 조건에도 숨긴 열이 남지 않는다.
            let was = self.columns.clone().or_else(|| self.known.clone());
            let mut dropped = Dropped::Nothing;
            if let Some(allowed) = columns {
                let visible = self.allowed_columns(Some(allowed));
                dropped = self.drop_hidden(&visible);
                self.columns = Some(visible);
            }
            let dropped = self.refuse_unpermitted(was.as_deref()).max(dropped);
            self.apply_permission_changes();
            if self.stops_view(dropped) {
                return Outcome::Applied;
            }
            if dropped != Dropped::Nothing && !pending.is_reload {
                self.reload_without_hidden();
                return Outcome::Reload;
            }
        }
        // 오래된 커서일 수 있다. 조건이 틀렸으면 첫 구간에서도 거절된다.
        if code == ErrorCode::QueryInvalid
            && self.config.cursor
            && pending.page > 1
            && !pending.is_reload
        {
            self.trail = Trail::default();
            self.query.page = 1;
            self.pending = None;
            self.reload_queued = true;
            return Outcome::Reload;
        }
        if code.is_access_loss() {
            self.revoke(code);
        } else {
            self.fail_load(code);
        }
        Outcome::Applied
    }

    pub fn accept_page(&mut self, request_id: u32, response: PageResponse) -> Outcome {
        let Some(pending) = self.pending(request_id) else {
            return Outcome::Stale;
        };
        let permissions = response.permissions.unwrap_or_default();
        // 다른 내용이 잘못됐어도 권한 회수가 먼저다.
        if !permissions.read {
            self.revoke(ErrorCode::AccessDenied);
            return Outcome::Applied;
        }

        let size = u64::from(response.page_size);
        let rows = response.roots.map_or(response.keys.len() as u64, u64::from);
        let enough = rows <= response.keys.len() as u64
            && response
                .matched
                .is_none_or(|matched| matched <= MAX_SAFE_INTEGER);
        if !self.config.page_sizes.contains(&response.page_size)
            || response.page == 0
            || !enough
            || !self.counts(&response, rows, pending.page)
        {
            self.fail_load(ErrorCode::ResponseInvalid);
            return Outcome::Applied;
        }
        // 커서로 이어 받는 답은 앞에서 다 확인했다. 요청한 구간까지를 전체로 보면 아래의 계산이 맞는다.
        let total = match response.total {
            Some(total) if !self.config.cursor => total,
            _ => u64::from(response.page - 1).saturating_mul(size) + rows,
        };
        let last = total.div_ceil(size).max(1);
        let page = u64::from(response.page);
        let consistent = page <= last
            && (page - 1)
                .checked_mul(size)
                .and_then(|before| total.checked_sub(before))
                .is_some_and(|rest| rows == rest.min(size));
        let missing = !consistent && rows == 0 && u64::from(pending.page) > last;
        if !consistent && !missing {
            self.fail_load(ErrorCode::ResponseInvalid);
            return Outcome::Applied;
        }

        let visible = self.allowed_columns(response.columns.as_deref());
        let hidden = self.adopt_access(permissions, visible);
        if self.stops_view(hidden) {
            return Outcome::Applied;
        }
        let hidden_query = hidden != Dropped::Nothing;
        if (missing || hidden_query) && pending.is_reload {
            self.fail_load(ErrorCode::ResponseInvalid);
            return Outcome::Applied;
        }
        if hidden_query {
            self.reload_without_hidden();
            return Outcome::Reload;
        }
        if missing {
            // last는 요청한 페이지(u32)보다 작다.
            self.query.page = u32::try_from(last).unwrap_or(1);
            self.pending = None;
            self.reload_queued = true;
            self.total = Some(total);
            return Outcome::Reload;
        }

        self.pending = None;
        self.query.page = response.page;
        self.query.page_size = response.page_size;
        self.total = response.total;
        if self.config.cursor {
            self.follow(response.page, rows, response.next, response.total);
        }
        self.matched = response.matched;
        self.row_count = rows;
        self.error = None;

        let mut seen = BTreeSet::new();
        let keys_valid = response.keys.iter().all(|key| {
            key.as_ref()
                .is_some_and(|key| !key.0.is_empty() && seen.insert(key))
        });
        if !keys_valid {
            self.status = Status::InvalidKeys;
            self.error = Some(ErrorCode::RowKeyInvalid);
            self.page_keys.clear();
            self.result_id = None;
            return Outcome::Applied;
        }
        let keys: Vec<RowKey> = response.keys.into_iter().flatten().collect();
        self.selection.seen_in(&response.result_id, &keys);
        if self.config.blocks {
            self.row_count = 0;
            self.blocks.insert(response.page, keys);
        } else {
            self.page_keys = keys;
        }
        self.result_id = Some(response.result_id);
        self.status = if total > 0 {
            Status::Ready
        } else if self.focus.is_none() && self.query.is_unfiltered(&self.config) {
            Status::Empty
        } else {
            Status::NoMatch
        };
        Outcome::Applied
    }

    /// 답의 건수가 그 쪽의 행 수와 맞을 수 있는지.
    fn counts(&self, response: &PageResponse, rows: u64, page: u32) -> bool {
        if self.config.cursor {
            return self.continues(response, page);
        }
        let most = if self.config.blocks {
            u64::from(u32::MAX)
        } else {
            MAX_SAFE_INTEGER
        };
        rows <= u64::from(response.page_size)
            && response
                .total
                .is_some_and(|total| (rows..=most).contains(&total))
    }

    /// 응답이 알려 준 권한과 볼 수 있는 열을 바로 적용한다. 볼 수 없게 된 열의 조건에서 뺀 것을 돌려준다.
    pub(crate) fn adopt_access(
        &mut self,
        permissions: Permissions,
        visible: Vec<ColumnKey>,
    ) -> Dropped {
        let permissions_changed = self.server_permissions != permissions;
        self.server_permissions = permissions;
        let hidden = self.drop_hidden(&visible);
        let access_changed = self
            .columns
            .as_ref()
            .is_some_and(|columns| permissions_changed || *columns != visible);
        let was = self.columns.replace(visible).or_else(|| self.known.take());
        let hidden = self.refuse_unpermitted(was.as_deref()).max(hidden);
        self.apply_permission_changes();
        // 이전 권한으로 고른 행은 지금도 볼 수 있는지 알 수 없다.
        if access_changed && !self.selection.is_empty() {
            self.clear_selection();
            self.notify(Notice::SelectionCleared);
        }
        hidden
    }

    /// 볼 수 있는 열만 쓰는 처음 조건
    pub(crate) fn initial_for(&self, visible: &dyn Fn(&str) -> bool) -> Query {
        let mut initial = self.config.initial_query();
        initial
            .filters
            .retain(|key, _| visible(key) || !self.config.has_column(key));
        self.keep_outer(&mut initial);
        initial.condition = initial
            .condition
            .and_then(|condition| visible_only(condition, visible));
        initial.sort.retain(|sort| visible(&sort.key));
        initial
    }

    /// 화면 밖에서 정한 필터를 지금 값 그대로 옮긴다.
    fn keep_outer(&self, query: &mut Query) {
        for FilterConfig { key, .. } in self.config.filters.iter().filter(|filter| filter.outer) {
            match self.query.filters.get(key) {
                Some(value) => query.filters.insert(key.clone(), value.clone()),
                None => query.filters.remove(key),
            };
        }
    }

    /// 화면 밖에서 정하는 필터의 값. 사용자의 필터 권한과 관계없다.
    pub fn set_outer(&mut self, key: &str, value: Option<&str>) -> Result<bool, Error> {
        if !self.config.is_outer(key) {
            return Err(ErrorCode::QueryInvalid.into());
        }
        if self.status == Status::Denied || self.query.filters.get(key).map(String::as_str) == value
        {
            return Ok(false);
        }
        match value {
            Some(value) => self.query.filters.insert(key.to_owned(), value.to_owned()),
            None => self.query.filters.remove(key),
        };
        self.conditions_changed();
        Ok(true)
    }

    /// 권한 없이 바꾼 조건이 남았는지 본다. 개발자가 정한 처음 조건은 그대로 쓴다.
    /// 조건을 빼면 결과가 넓어지므로 멈추게 하고, 결과가 같은 정렬은 처음으로 돌린다.
    /// `was`는 앞서 볼 수 있던 열이다. 그 열로 정한 처음 조건 그대로면 지금 볼 수 있는 열에 맞춰 다시 채운다.
    fn refuse_unpermitted(&mut self, was: Option<&[ColumnKey]>) -> Dropped {
        let permissions = self.permissions();
        let config = &self.config;
        let locked = config.filters.iter().any(|filter| filter.locked)
            || config
                .columns
                .iter()
                .any(|column| column.sort_locked || column.filter_locked);
        if permissions.search && permissions.filter && permissions.sort && !locked {
            return Dropped::Nothing;
        }
        let initial = self.initial_for(&|key| self.is_visible(key));
        let former = self.initial_for(&|key| {
            self.is_visible(key) && was.is_none_or(|was| was.iter().any(|column| column.0 == key))
        });
        let mut refused = false;
        let mut renewed = self.refuse_focus();
        // 멈춘 동안에도 넣었던 값을 상태에 남기지 않는다.
        if !permissions.search && !self.query.search.is_empty() {
            self.query.search.clear();
            refused = true;
        }
        for filter in &self.config.filters {
            let key = &filter.key;
            let now = self.query.filters.get(key);
            if (permissions.filter && !filter.locked) || now == initial.filters.get(key) {
                continue;
            }
            if now == former.filters.get(key) {
                renewed = true;
            } else {
                refused = true;
            }
            match initial.filters.get(key) {
                Some(value) => self.query.filters.insert(key.clone(), value.clone()),
                None => self.query.filters.remove(key),
            };
        }
        let condition = if permissions.filter {
            self.config
                .keep_fixed(self.query.condition.clone(), initial.condition.as_ref())
        } else {
            [&initial.condition, &former.condition]
                .contains(&&self.query.condition)
                .then(|| initial.condition.clone())
        };
        match condition {
            Some(condition) => {
                renewed |= condition != self.query.condition;
                self.query.condition = condition;
            }
            None => {
                refused = true;
                self.query.condition = initial.condition;
            }
        }
        if refused {
            return Dropped::Refused;
        }
        let foreign = |sort: &Sort| {
            self.config.is_sort_locked(&sort.key) && !self.config.default_sort.contains(sort)
        };
        if self.query.sort != initial.sort
            && (!permissions.sort || self.query.sort.iter().any(foreign))
        {
            self.query.sort = initial.sort;
            renewed = true;
        }
        if renewed {
            Dropped::Sort
        } else {
            Dropped::Nothing
        }
    }

    /// 저장한 보기의 조건을 다 쓸 수 없으면 조회를 멈춘다. 남은 조건만으로 조회하면 보려던 것보다 넓은 결과가 나온다.
    pub(crate) fn stops_view(&mut self, dropped: Dropped) -> bool {
        let stops = dropped == Dropped::Refused || (self.strict && dropped == Dropped::Condition);
        if stops {
            self.stop_view();
        }
        stops
    }

    fn stop_view(&mut self) {
        self.held = true;
        self.fail_load(ErrorCode::QueryInvalid);
        self.selection = Selection::default();
        self.export.close();
    }

    /// 볼 수 없는 열의 순서, 조건과 그 조건의 건수를 드러내지 않고 다시 조회하게 한다.
    /// 조건을 빼면 결과가 넓어지므로 선택도 푼다.
    pub(crate) fn reload_without_hidden(&mut self) {
        self.conditions_changed();
        self.reload_queued = true;
    }

    /// 형식이 잘못돼 읽지 못한 응답.
    pub fn reject_page(&mut self, request_id: u32) -> Outcome {
        self.fail_page(request_id, ErrorCode::ResponseInvalid, None, None)
    }

    /// 조건이 바뀌었다. 앞선 조회는 버리고 다음 `begin_load`를 기다린다.
    fn query_changed(&mut self) {
        self.pending = None;
        self.reload_queued = false;
        // 멈춘 보기는 정렬이나 표시 개수를 바꿔도 이어서 조회하지 않는다. 조건을 다시 골라야 풀린다.
        (self.status, self.error) = self.waiting();
        self.clear_rows();
        self.export_page_changed();
    }

    /// 거를 권한이 없어졌으면 덧붙인 조건을 푼다. 개발자가 정한 것이 아니므로 결과가 넓어져도 멈추지 않는다.
    fn refuse_focus(&mut self) -> bool {
        let refused = self
            .focus
            .as_ref()
            .is_some_and(|focus| !self.permissions().filter || !self.may_focus(focus));
        if refused {
            self.focus = None;
        }
        refused
    }

    fn may_focus(&self, focus: &Condition) -> bool {
        !self.config.is_fixed(focus) && focus.keys().iter().all(|key| self.is_visible(key))
    }

    /// 실제로 조회할 조건. 덧붙인 조건이 있으면 사용자의 조건과 함께 만족하는 행만 찾는다.
    pub(crate) fn asked_query(&self) -> Query {
        let mut query = self.query.clone();
        query.condition = self.asked_condition(&self.focus);
        query
    }

    fn asked_condition(&self, focus: &Option<Condition>) -> Option<Condition> {
        match (&self.query.condition, focus) {
            (Some(own), Some(focus)) => Condition::All {
                all: vec![own.clone(), focus.clone()],
            }
            .normalize(),
            (own, focus) => own.clone().or_else(|| focus.clone()),
        }
    }

    /// 차트에서 고른 항목처럼 사용자의 조건과 따로 관리할 조건을 덧붙인다. 다시 조회해야 하면 `true`다.
    pub fn set_focus(&mut self, focus: Option<Condition>) -> Result<bool, Error> {
        if self.status == Status::Denied {
            return Ok(false);
        }
        let focus = focus.and_then(Condition::normalize);
        if let Some(focus) = &focus {
            focus.check(&self.config.fields())?;
            if !self.permissions().filter || !self.may_focus(focus) {
                return Err(ErrorCode::AccessDenied.into());
            }
        }
        if self.focus == focus {
            return Ok(false);
        }
        // 합친 조건이 깊이나 개수의 한도를 넘으면 서버가 거절한다.
        if let Some(asked) = self.asked_condition(&focus) {
            asked.check(&self.config.fields())?;
        }
        let held = self.held;
        self.focus = focus;
        self.conditions_changed();
        // 덧붙인 조건은 멈춘 보기의 조건을 다시 고른 것이 아니다.
        if held {
            self.stop_view();
        }
        Ok(true)
    }

    /// 다음 조회를 기다리는 상태. 멈춘 보기면 조회하지 못한다.
    pub(crate) fn waiting(&self) -> (Status, Option<ErrorCode>) {
        if self.held {
            (Status::InvalidQuery, Some(ErrorCode::QueryInvalid))
        } else {
            (Status::Idle, None)
        }
    }

    /// 결과가 달라지는 조건을 바꿨다. 1쪽으로 가고 선택을 해제한다.
    fn conditions_changed(&mut self) {
        self.held = false;
        self.query.page = 1;
        if !self.selection.is_empty() {
            self.notify(Notice::SelectionCleared);
        }
        self.selection = Selection::default();
        self.trail = Trail::default();
        self.total = None;
        self.matched = None;
        self.query_changed();
        self.export_conditions_changed();
    }

    pub fn set_search(&mut self, text: &str) -> bool {
        if self.status == Status::Denied || !self.permissions().search || self.query.search == text
        {
            return false;
        }
        text.clone_into(&mut self.query.search);
        self.conditions_changed();
        true
    }

    pub fn set_filter(&mut self, key: &str, value: Option<&str>) -> Result<bool, Error> {
        if self.status == Status::Denied || !self.permissions().filter {
            return Ok(false);
        }
        if !self.config.has_filter(key) || self.config.is_outer(key) || self.is_hidden(key) {
            return Err(ErrorCode::QueryInvalid.into());
        }
        if self.config.is_locked(key) {
            return Err(ErrorCode::AccessDenied.into());
        }
        if self.query.filters.get(key).map(String::as_str) == value {
            return Ok(false);
        }
        match value {
            Some(value) => self.query.filters.insert(key.to_owned(), value.to_owned()),
            None => self.query.filters.remove(key),
        };
        self.conditions_changed();
        Ok(true)
    }

    pub(crate) fn is_visible(&self, key: &str) -> bool {
        self.columns
            .as_ref()
            .or(self.known.as_ref())
            .is_none_or(|columns| columns.iter().any(|column| column.0 == key))
    }

    /// 표에 있지만 이 사용자는 볼 수 없는 열
    pub(crate) fn is_hidden(&self, key: &str) -> bool {
        self.config.has_column(key) && !self.is_visible(key)
    }

    /// 상세 조건을 통째로 바꾼다. 빈 묶음은 정리한다.
    pub fn set_condition(&mut self, condition: Option<Condition>) -> Result<bool, Error> {
        if self.status == Status::Denied || !self.permissions().filter {
            return Ok(false);
        }
        if let Some(condition) = &condition {
            condition.check(&self.config.fields())?;
            if condition.keys().iter().any(|key| !self.is_visible(key)) {
                return Err(ErrorCode::QueryInvalid.into());
            }
        }
        let initial = self.initial_for(&|key| self.is_visible(key)).condition;
        let condition = self
            .config
            .keep_fixed(condition.and_then(Condition::normalize), initial.as_ref())
            .ok_or(ErrorCode::AccessDenied)?;
        if let Some(condition) = &condition {
            condition.check(&self.config.fields())?;
        }
        if self.query.condition == condition {
            return Ok(false);
        }
        self.query.condition = condition;
        // 함께 쓸 수 없을 만큼 조건이 많아졌으면 방금 고친 쪽을 따른다.
        let fits = self
            .asked_condition(&self.focus)
            .is_none_or(|asked| asked.check(&self.config.fields()).is_ok());
        if !fits {
            self.focus = None;
        }
        self.conditions_changed();
        Ok(true)
    }

    /// 조건 하나를 지운다. `path`는 묶음 안의 순번을 이은 위치다.
    pub fn remove_condition(&mut self, path: &[usize]) -> Result<bool, Error> {
        let condition = self
            .query
            .condition
            .clone()
            .and_then(|condition| condition.remove(path));
        self.set_condition(condition)
    }

    /// 검색어, 필터, 조건과 정렬을 기본값으로 돌리고 선택을 해제한 뒤 1쪽으로 간다. 표시 개수는 유지한다.
    pub fn reset_query(&mut self) -> bool {
        if self.status == Status::Denied {
            return false;
        }
        let mut initial = self.initial_for(&|key| self.is_visible(key));
        initial.page_size = self.query.page_size;
        self.strict = false;
        // 멈춘 보기는 남은 조건이 처음과 같아도 다시 조회해야 한다.
        if self.query == initial
            && self.focus.is_none()
            && self.selection.is_empty()
            && self.status != Status::InvalidQuery
        {
            return false;
        }
        self.query = initial;
        self.focus = None;
        self.conditions_changed();
        true
    }

    /// 정렬 전체를 바꾼다. 앞이 우선한다.
    pub fn set_sorts(&mut self, sort: Vec<Sort>) -> Result<bool, Error> {
        if self.status == Status::Denied || !self.permissions().sort {
            return Ok(false);
        }
        if self.config.check_sort(&sort).is_err()
            || sort.iter().any(|item| !self.is_visible(&item.key))
        {
            return Err(ErrorCode::QueryInvalid.into());
        }
        let config = &self.config;
        if sort
            .iter()
            .any(|item| config.is_sort_locked(&item.key) && !config.default_sort.contains(item))
        {
            return Err(ErrorCode::AccessDenied.into());
        }
        if self.query.sort == sort {
            return Ok(false);
        }
        self.query.sort = sort;
        self.query.page = 1;
        self.query_changed();
        self.export_conditions_changed();
        Ok(true)
    }

    /// 한 열의 정렬을 바꾼다. `add`면 다른 열의 정렬을 남기고 우선순위도 유지한다.
    /// 열의 수가 한도에 찼으면 맨 뒤의 정렬을 새 열로 바꾼다.
    pub fn set_sort(
        &mut self,
        key: &str,
        direction: Option<Direction>,
        add: bool,
    ) -> Result<bool, Error> {
        if !self.config.sortable(key) || !self.is_visible(key) {
            return if self.status == Status::Denied || !self.permissions().sort {
                Ok(false)
            } else {
                Err(ErrorCode::QueryInvalid.into())
            };
        }
        if self.status != Status::Denied
            && self.permissions().sort
            && self.config.is_sort_locked(key)
        {
            return Err(ErrorCode::AccessDenied.into());
        }
        let mut sort = self.query.sort.clone();
        let at = sort.iter().position(|item| item.key == key);
        match (direction, at) {
            (Some(direction), Some(at)) if add => sort[at].direction = direction,
            (Some(direction), _) => {
                if !add {
                    sort.clear();
                }
                if let Some(max) = self.config.max_sorts {
                    sort.truncate(max.saturating_sub(1));
                }
                sort.push(Sort {
                    key: key.to_owned(),
                    direction,
                });
            }
            // 다른 열의 해제 요청은 지금 정렬을 건드리지 않는다.
            (None, Some(at)) => {
                sort.remove(at);
            }
            (None, None) => {}
        }
        self.set_sorts(sort)
    }

    pub fn set_page(&mut self, page: u32) -> Result<bool, Error> {
        if self.status == Status::Denied {
            return Ok(false);
        }
        if page == 0 {
            return Err(ErrorCode::QueryInvalid.into());
        }
        if self.query.page == page {
            return Ok(false);
        }
        self.query.page = page;
        self.query_changed();
        Ok(true)
    }

    pub fn set_page_size(&mut self, page_size: u32) -> Result<bool, Error> {
        if self.status == Status::Denied {
            return Ok(false);
        }
        if !self.config.page_sizes.contains(&page_size) {
            return Err(ErrorCode::QueryInvalid.into());
        }
        if self.query.page_size == page_size {
            return Ok(false);
        }
        self.query.page_size = page_size;
        self.query.page = 1;
        self.query_changed();
        Ok(true)
    }

    /// `state()` 형식의 복귀 상태를 첫 조회 전에 적용한다. 정렬이나 표시 개수를 처음 값으로 바꿨으면 참이다.
    ///
    /// 저장한 뒤에 열이나 표시 개수가 바뀌었을 수 있다. 쓸 수 없는 정렬과 표시 개수는 건너뛰고,
    /// 필터나 조건을 쓸 수 없으면 결과가 넓어지지 않도록 조회를 멈춘다.
    pub fn restore(&mut self, state: SavedState) -> Result<bool, Error> {
        let invalid = |path: &str| Err(Error::option(format!("initialState.{path}")));
        if state.version != 2 {
            return invalid("version");
        }
        if state.page == 0 {
            return invalid("page");
        }
        if state.selection.keys.iter().any(|key| key.0.is_empty()) {
            return invalid("selection.keys");
        }
        if self.status == Status::Denied {
            return Ok(false);
        }
        let given = (state.sort.len(), state.page_size);
        let mut query = Query {
            search: state.search,
            filters: state.filters,
            condition: None,
            sort: state.sort,
            page: state.page,
            page_size: state.page_size,
        };
        let mut usable = self.fit(&mut query, state.condition);
        if query.page_size != given.1 {
            query.page = 1;
        }
        let adjusted = (query.sort.len(), query.page_size) != given;
        let focus = state.focus.and_then(Condition::normalize);
        let seen = focus
            .as_ref()
            .is_none_or(|focus| focus.check(&self.config.fields()).is_ok());
        usable &= seen;
        self.query = query;
        self.focus = focus.filter(|_| seen);
        self.selection = Selection::restored(state.selection);
        self.total = None;
        self.matched = None;
        self.held = false;
        // 조건을 고쳐 되돌렸으면 앞선 커서로 이어지지 않는다.
        self.trail = if adjusted || !usable {
            Trail::default()
        } else {
            Trail::restored(state.cursors)
        };
        self.query_changed();
        self.export.close();
        self.strict = false;
        if !usable {
            self.stop_view();
        }
        Ok(adjusted)
    }

    /// 저장해 둔 조건을 지금의 열과 옵션에 맞춘다. 쓸 수 없는 필터나 조건을 뺐으면 거짓이다.
    fn fit(&self, query: &mut Query, condition: Option<Condition>) -> bool {
        let config = &self.config;
        let filters = query.filters.len();
        query.filters.retain(|key, _| config.has_filter(key));
        let mut usable = query.filters.len() == filters;
        if let Some(condition) = condition {
            if condition.check(&config.fields()).is_ok() {
                query.condition = condition.normalize();
            } else {
                usable = false;
            }
        }
        query
            .sort
            .retain(|sort| config.check_sort(std::slice::from_ref(sort)).is_ok());
        if let Some(max) = config.max_sorts {
            query.sort.truncate(max);
        }
        if config.check_sort(&query.sort).is_err() {
            query.sort.clear();
        }
        if !config.page_sizes.contains(&query.page_size) {
            query.page_size = self.query.page_size;
        }
        usable
    }

    /// 저장한 보기의 조건을 적용한다. 첫 쪽에서 시작하고 선택을 푼다.
    /// 없어진 열의 정렬과 쓸 수 없는 페이지 크기는 건너뛴다. 필터나 상세 조건을 쓸 수 없으면 조회를 멈춘다.
    pub fn apply_view(&mut self, mut state: SavedState) {
        if self.status == Status::Denied {
            return;
        }
        let config = &self.config;
        // 보기를 저장할 때의 상위가 아니라 지금 고른 상위의 내역을 보인다.
        state.filters.retain(|key, _| !config.is_outer(key));
        let mut query = Query {
            search: state.search,
            filters: state.filters,
            condition: None,
            sort: state.sort,
            page: 1,
            page_size: state.page_size,
        };
        let usable = self.fit(&mut query, state.condition) && !state.blocked;
        self.keep_outer(&mut query);
        self.query = query;
        self.focus = None;
        self.conditions_changed();
        self.strict = true;
        let dropped = self
            .columns
            .clone()
            .map_or(Dropped::Nothing, |visible| self.drop_hidden(&visible));
        if !usable {
            self.stop_view();
        } else {
            self.stops_view(dropped);
        }
    }
}
