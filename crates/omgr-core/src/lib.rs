//! omgr 목록의 상태를 관리한다.
//!
//! 조회 조건, 요청 순서, 페이지, 선택, 권한, 내보내기와 저장하지 않은 변경의 상태를 다룬다.
//! DOM, 네트워크, 시간, 난수를 쓰지 않는다. 행의 값은 고친 셀([`edits`])에서만 받고 해석하지 않는다.

mod blocks;
pub mod cells;
pub mod columns;
pub mod edits;
mod export;
pub mod history;
pub mod jobs;
pub mod pins;
mod print;
mod query;
mod selection;
pub mod series;
#[cfg(test)]
mod tests;
mod trail;
pub mod viewport;

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fmt;

use omgr_query::{Field, FieldType};
use serde::{Deserialize, Serialize};

pub use omgr_query::{Condition, Direction, Sort};

pub use export::{
    ExportChoice, ExportQuery, ExportRequest, ExportSnapshot, JobRequest, JobResponse,
    PrepareRequest, PrepareResponse, Requirement, Retry, RetryStep, Scope, Stage, StartRequest,
    Ticket,
};
pub use print::{PrintChoice, PrintRequest};
pub use query::{LoadRequest, PageResponse, Query, SavedState, Status};
pub use selection::{PageSelection, SavedSelection, VerifyRequest};

use blocks::Blocks;
use export::Export;
use query::Pending;
use selection::Selection;
use trail::Trail;

/// 행의 고유 키.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct RowKey(pub String);

/// 열 키.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ColumnKey(pub String);

macro_rules! error_codes {
    ($($name:ident => $code:literal),+ $(,)?) => {
        /// 화면과 연결 함수가 주고받는 오류 코드.
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum ErrorCode { $($name),+ }

        impl ErrorCode {
            /// 코드 문자열.
            pub fn as_str(self) -> &'static str {
                match self { $(Self::$name => $code),+ }
            }

            /// 모르는 코드는 `ServerError`다. 받은 문자열은 보관하지 않는다.
            pub fn from_code(code: &str) -> Self {
                match code { $($code => Self::$name,)+ _ => Self::ServerError }
            }
        }
    };
}

error_codes! {
    NetworkError => "NETWORK_ERROR",
    ServerError => "SERVER_ERROR",
    RequiredInput => "REQUIRED_INPUT",
    AccessDenied => "ACCESS_DENIED",
    SessionExpired => "SESSION_EXPIRED",
    QueryInvalid => "QUERY_INVALID",
    RowKeyInvalid => "ROW_KEY_INVALID",
    ResponseInvalid => "RESPONSE_INVALID",
    ExportNoRows => "EXPORT_NO_ROWS",
    ExportNoColumns => "EXPORT_NO_COLUMNS",
    ExportDenied => "EXPORT_DENIED",
    ExportScopeChanged => "EXPORT_SCOPE_CHANGED",
    ExportConfirmationExpired => "EXPORT_CONFIRMATION_EXPIRED",
    ExportRequestConflict => "EXPORT_REQUEST_CONFLICT",
    ExportGenerationFailed => "EXPORT_GENERATION_FAILED",
    ExportJobNotFound => "EXPORT_JOB_NOT_FOUND",
    ExportFileExpired => "EXPORT_FILE_EXPIRED",
    ExportApprovalRequired => "EXPORT_APPROVAL_REQUIRED",
    ExportLimit => "EXPORT_LIMIT",
    ExportFileInvalid => "EXPORT_FILE_INVALID",
    ExportCancelled => "EXPORT_CANCELLED",
    PrintDenied => "PRINT_DENIED",
    PrintNoRows => "PRINT_NO_ROWS",
    PrintScopeChanged => "PRINT_SCOPE_CHANGED",
    ServerBusy => "SERVER_BUSY",
    FeatureNotConnected => "FEATURE_NOT_CONNECTED",
    OptionInvalid => "OPTION_INVALID",
}

impl ErrorCode {
    /// 전체 정리를 해야 하는 권한 오류인지 알려 준다.
    pub fn is_access_loss(self) -> bool {
        matches!(self, Self::AccessDenied | Self::SessionExpired)
    }
}

impl Serialize for ErrorCode {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

/// 오류 코드와, 옵션 오류라면 문제의 위치. 입력 값은 담지 않는다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error {
    pub code: ErrorCode,
    pub path: Option<String>,
}

impl Error {
    pub fn option(path: impl Into<String>) -> Self {
        Self {
            code: ErrorCode::OptionInvalid,
            path: Some(path.into()),
        }
    }
}

impl From<omgr_query::Invalid> for Error {
    fn from(invalid: omgr_query::Invalid) -> Self {
        Self {
            code: ErrorCode::QueryInvalid,
            path: Some(invalid.path),
        }
    }
}

impl From<ErrorCode> for Error {
    fn from(code: ErrorCode) -> Self {
        Self { code, path: None }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.path {
            Some(path) => write!(f, "{}:{path}", self.code.as_str()),
            None => f.write_str(self.code.as_str()),
        }
    }
}

impl std::error::Error for Error {}

/// 응답을 반영했는지, 버렸는지, 다시 조회해야 하는지.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Applied,
    Stale,
    Reload,
}

impl Outcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Applied => "applied",
            Self::Stale => "stale",
            Self::Reload => "reload",
        }
    }
}

/// 화면에 한 번 알릴 내용.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Notice {
    SelectionCleared,
    SelectionUnverified,
}

impl Notice {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SelectionCleared => "SELECTION_CLEARED",
            Self::SelectionUnverified => "SELECTION_UNVERIFIED",
        }
    }
}

/// 되감지 않는 번호. 다 쓰면 `None`이다.
#[derive(Debug, Default)]
pub(crate) struct Counter(pub(crate) u32);

impl Counter {
    pub(crate) fn advance(&mut self) -> Option<u32> {
        self.0 = self.0.checked_add(1)?;
        Some(self.0)
    }
}

macro_rules! permissions {
    ($($(#[$doc:meta])* $name:ident),* $(,)?) => {
        /// 기능별 권한. 빠진 값은 허용이다.
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
        #[serde(default)]
        #[allow(clippy::struct_excessive_bools)]
        pub struct Permissions {
            $($(#[$doc])* pub $name: bool,)*
        }

        impl Default for Permissions {
            fn default() -> Self {
                Self { $($name: true,)* }
            }
        }

        impl Permissions {
            fn and(self, other: Self) -> Self {
                Self { $($name: self.$name && other.$name,)* }
            }

            fn update(&mut self, update: PermissionsUpdate) {
                $(self.$name = update.$name.unwrap_or(self.$name);)*
            }
        }

        /// `setPermissions`의 입력. 빠진 값은 지금 값을 유지해 권한이 뜻하지 않게 넓어지지 않게 한다.
        #[derive(Debug, Clone, Copy, Default, Deserialize)]
        #[serde(default)]
        pub struct PermissionsUpdate {
            $(pub $name: Option<bool>,)*
        }
    };
}

permissions! {
    read,
    detail,
    copy,
    export,
    /// 빠른 검색을 바꿀 수 있다.
    search,
    /// 정렬을 바꿀 수 있다.
    sort,
    /// 필터와 상세 조건을 바꿀 수 있다.
    filter,
    /// 보기를 다른 사람과 함께 쓸 수 있다.
    share,
    /// 가린 값의 원문을 요청할 수 있다.
    reveal,
    /// 파일로 행을 더하거나 바꿀 수 있다.
    import,
    /// 새 행을 더할 수 있다.
    create,
    /// 셀의 값을 고칠 수 있다.
    edit,
    /// 행을 지울 수 있다.
    delete,
    /// 인쇄할 수 있다.
    print,
}

fn yes() -> bool {
    true
}

fn default_page_size() -> u32 {
    30
}

fn default_page_sizes() -> Vec<u32> {
    vec![10, 20, 30, 50, 100, 200, 500]
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnConfig {
    pub key: ColumnKey,
    #[serde(default, rename = "type")]
    pub kind: FieldType,
    #[serde(default = "yes")]
    pub sortable: bool,
    #[serde(default = "yes")]
    pub filterable: bool,
    #[serde(default = "yes")]
    pub exportable: bool,
    /// 열의 권한이 막은 정렬과 조건. 개발자가 정한 처음 것만 쓴다.
    #[serde(default)]
    pub sort_locked: bool,
    #[serde(default)]
    pub filter_locked: bool,
}

/// 도구 모음의 필터. `required`면 값을 고를 때까지 조회하지 않는다.
#[derive(Debug, Clone, Deserialize)]
pub struct FilterConfig {
    pub key: String,
    #[serde(default)]
    pub required: bool,
    /// 열의 권한이 막은 필터. 처음 값에서 바꿀 수 없다.
    #[serde(default)]
    pub locked: bool,
    /// 상위 표처럼 화면 밖에서 정하는 필터. 권한, 초기화와 저장한 보기가 바꾸지 않고, 값이 없으면 조회하지 않는다.
    #[serde(default)]
    pub outer: bool,
}

/// 표를 만들 때 정하는 값.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub columns: Vec<ColumnConfig>,
    #[serde(default)]
    pub filters: Vec<FilterConfig>,
    #[serde(default = "default_page_size")]
    pub page_size: u32,
    #[serde(default = "default_page_sizes")]
    pub page_sizes: Vec<u32>,
    /// 초기화하면 돌아갈 정렬, 필터와 조건.
    #[serde(default)]
    pub default_sort: Vec<Sort>,
    #[serde(default)]
    pub default_filters: BTreeMap<String, String>,
    #[serde(default)]
    pub default_condition: Option<Condition>,
    /// 함께 정렬할 수 있는 열의 수. 없으면 제한하지 않는다.
    #[serde(default)]
    pub max_sorts: Option<usize>,
    /// 쪽을 넘기지 않고 `page_size`행씩 구간으로 나눠 받아 한 목록으로 보인다.
    #[serde(default)]
    pub blocks: bool,
    /// 구간의 번호가 아니라 앞 구간이 준 커서로 다음 구간을 받는다. `blocks`와 함께 쓴다.
    #[serde(default)]
    pub cursor: bool,
    #[serde(default)]
    pub permissions: Permissions,
    #[serde(default)]
    pub export_connected: bool,
    #[serde(default)]
    pub detail_connected: bool,
    #[serde(default)]
    pub approval_connected: bool,
}

impl Config {
    fn validate(&self) -> Result<(), Error> {
        let mut columns = BTreeSet::new();
        for (index, column) in self.columns.iter().enumerate() {
            if column.key.0.is_empty() || !columns.insert(&column.key) {
                return Err(Error::option(format!("columns[{index}].key")));
            }
        }
        let mut filters = BTreeSet::new();
        for (index, FilterConfig { key, .. }) in self.filters.iter().enumerate() {
            if key.is_empty() || !filters.insert(key) {
                return Err(Error::option(format!("filters[{index}].key")));
            }
        }
        if self.page_sizes.is_empty() {
            return Err(Error::option("pageSizes"));
        }
        if let Some(index) = self.page_sizes.iter().position(|size| *size == 0) {
            return Err(Error::option(format!("pageSizes[{index}]")));
        }
        if !self.page_sizes.contains(&self.page_size) {
            return Err(Error::option("pageSize"));
        }
        if self.cursor && !self.blocks {
            return Err(Error::option("paging"));
        }
        self.check_sort(&self.default_sort)
            .map_err(|path| Error::option(format!("defaultSort{path}")))?;
        if let Some(key) = self
            .default_filters
            .keys()
            .find(|key| !self.has_filter(key))
        {
            return Err(Error::option(format!("defaultFilters.{key}")));
        }
        if let Some(condition) = &self.default_condition {
            condition.check(&self.fields()).map_err(|invalid| {
                Error::option(invalid.path.replacen("condition", "defaultCondition", 1))
            })?;
        }
        Ok(())
    }

    pub(crate) fn has_filter(&self, key: &str) -> bool {
        self.filters.iter().any(|filter| filter.key == key)
    }

    pub(crate) fn is_outer(&self, key: &str) -> bool {
        self.filters
            .iter()
            .any(|filter| filter.outer && filter.key == key)
    }

    pub(crate) fn is_locked(&self, key: &str) -> bool {
        self.filters
            .iter()
            .any(|filter| filter.locked && filter.key == key)
    }

    pub(crate) fn is_sort_locked(&self, key: &str) -> bool {
        self.columns
            .iter()
            .any(|column| column.sort_locked && column.key.0 == key)
    }

    /// 사용자가 바꿀 수 없는 열이 든 조건인지
    fn is_fixed(&self, condition: &Condition) -> bool {
        condition.keys().iter().any(|key| {
            self.columns
                .iter()
                .any(|column| column.filter_locked && column.key.0 == **key)
        })
    }

    /// 막힌 열을 쓰는 처음 조건을 맨 앞에 붙인다. 사용자는 나머지만 바꾼다.
    /// 처음에 없던 조건이 막힌 열을 쓰면 `None`이다.
    pub(crate) fn keep_fixed(
        &self,
        condition: Option<Condition>,
        initial: Option<&Condition>,
    ) -> Option<Option<Condition>> {
        if !self.columns.iter().any(|column| column.filter_locked) {
            return Some(condition);
        }
        let items = |condition: Option<Condition>| match condition {
            Some(Condition::All { all }) => all,
            other => other.into_iter().collect(),
        };
        let mut kept = items(initial.cloned());
        kept.retain(|item| self.is_fixed(item));
        let mut rest = items(condition);
        rest.retain(|item| !kept.contains(item));
        if rest.iter().any(|item| self.is_fixed(item)) {
            return None;
        }
        kept.append(&mut rest);
        Some(Condition::All { all: kept }.normalize())
    }

    pub(crate) fn has_column(&self, key: &str) -> bool {
        self.columns.iter().any(|column| column.key.0 == key)
    }

    pub(crate) fn sortable(&self, key: &str) -> bool {
        self.columns
            .iter()
            .any(|column| column.sortable && column.key.0 == key)
    }

    /// 정렬 목록에서 잘못된 곳을 `[1].key`처럼 알려 준다.
    pub(crate) fn check_sort(&self, sort: &[Sort]) -> Result<(), String> {
        let mut seen = BTreeSet::new();
        for (index, item) in sort.iter().enumerate() {
            if !self.sortable(&item.key) || !seen.insert(&item.key) {
                return Err(format!("[{index}].key"));
            }
        }
        match self.max_sorts {
            Some(max) if sort.len() > max => Err(format!("[{max}]")),
            _ => Ok(()),
        }
    }

    /// 조건을 검사할 때 쓰는 열 정의. 핵심 로직은 값을 모르므로 조직의 상위 관계는 비운다.
    pub(crate) fn fields(&self) -> Vec<Field> {
        self.columns
            .iter()
            .map(|column| Field {
                key: column.key.0.clone(),
                kind: column.kind,
                searchable: false,
                filterable: column.filterable,
                sortable: column.sortable,
                parents: BTreeMap::new(),
            })
            .collect()
    }

    /// 권한이 없는 동안의 조건. 기본 조건의 값도 남기지 않는다.
    fn blank_query(&self) -> Query {
        Query {
            search: String::new(),
            filters: BTreeMap::new(),
            condition: None,
            sort: Vec::new(),
            page: 1,
            page_size: self.page_size,
        }
    }

    fn initial_query(&self) -> Query {
        let condition = self
            .default_condition
            .clone()
            .and_then(Condition::normalize);
        Query {
            search: String::new(),
            filters: self.default_filters.clone(),
            condition: self
                .keep_fixed(condition.clone(), condition.as_ref())
                .flatten(),
            sort: self.default_sort.clone(),
            page: 1,
            page_size: self.page_size,
        }
    }
}

/// 지금 할 수 있는 동작.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Can {
    pub select: bool,
    /// 보이지 않는 쪽까지 검색 결과를 모두 고를 수 있다.
    #[serde(rename = "selectAll")]
    pub select_all: bool,
    pub detail: bool,
    pub copy: bool,
    pub export: bool,
    pub search: bool,
    pub sort: bool,
    pub filter: bool,
    pub share: bool,
    pub reveal: bool,
    pub print: bool,
}

/// 첫 행과 끝 행의 번호(1부터).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Range {
    pub from: u64,
    pub to: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub status: Status,
    pub error: Option<ErrorCode>,
    pub query: Query,
    /// 차트에서 고른 항목처럼 사용자의 조건과 따로 덧붙인 조건
    pub focus: Option<Condition>,
    /// `focus`까지 합쳐 실제로 조회한 조건. `focus`가 없으면 `None`이다.
    pub asked: Option<Query>,
    pub total: Option<u64>,
    /// 커서로 이어 받는 표에서 자리를 둘 행 수. 끝까지 받으면 `total`과 같다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reach: Option<u64>,
    /// 조건에 맞는 모든 행의 수. 계층이 아니면 `total`과 같다.
    pub matched: Option<u64>,
    pub page_count: Option<u64>,
    pub range: Option<Range>,
    pub columns: Vec<ColumnKey>,
    pub selected_count: u64,
    /// 검색 결과를 모두 골랐다. 이후 해제한 행은 빠진다.
    pub all_selected: bool,
    /// 값을 골라야 조회할 수 있는 필터.
    pub missing: Vec<String>,
    pub page_keys: Vec<RowKey>,
    pub page_selected: Vec<bool>,
    pub page_selection: PageSelection,
    pub can: Can,
    /// 옵션과 마지막 응답의 권한을 합친 값. `can`과 달리 조회 상태를 따지지 않는다.
    pub permissions: Permissions,
    pub export: ExportSnapshot,
}

/// 표 하나의 상태.
#[derive(Debug)]
pub struct Grid {
    config: Config,
    /// 옵션 권한에 `set_permissions`를 반영한 값.
    base_permissions: Permissions,
    /// 마지막으로 받은 응답의 권한.
    server_permissions: Permissions,
    query: Query,
    /// 사용자의 조건과 따로 덧붙인 조건
    focus: Option<Condition>,
    status: Status,
    error: Option<ErrorCode>,
    requests: Counter,
    pending: Option<Pending>,
    reload_queued: bool,
    /// 저장한 보기의 조건으로 조회한다. 조건을 다 쓸 수 없으면 넓혀서 조회하지 않고 멈춘다.
    strict: bool,
    /// 저장한 보기의 조건을 다 쓸 수 없어 멈췄다. 조건을 다시 고를 때까지 조회하지 않는다.
    held: bool,
    /// 이 사용자가 볼 수 있는 열. 응답을 받기 전에는 `None`이다.
    columns: Option<Vec<ColumnKey>>,
    /// 권한을 다시 확인하는 동안 견줄, 마지막으로 받은 볼 수 있는 열
    known: Option<Vec<ColumnKey>>,
    /// 화면에 놓은 열의 순서와 숨긴 열. 파일에만 쓴다.
    arranged: Vec<ColumnKey>,
    concealed: Vec<ColumnKey>,
    total: Option<u64>,
    page_keys: Vec<RowKey>,
    row_count: u64,
    /// `total`이 최상위나 펼친 행만 셀 때 조건에 맞는 모든 행의 수.
    matched: Option<u64>,
    blocks: Blocks,
    trail: Trail,
    /// 고정해서 지금 화면에 보이는 행. 다른 쪽의 행일 수 있다.
    pinned: BTreeSet<RowKey>,
    result_id: Option<String>,
    selection: Selection,
    export: Export,
    notices: VecDeque<Notice>,
}

impl Grid {
    pub fn new(config: Config) -> Result<Self, Error> {
        config.validate()?;
        let status = if config.permissions.read {
            Status::Idle
        } else {
            Status::Denied
        };
        Ok(Self {
            base_permissions: config.permissions,
            server_permissions: Permissions::default(),
            query: if config.permissions.read {
                config.initial_query()
            } else {
                config.blank_query()
            },
            error: (!config.permissions.read).then_some(ErrorCode::AccessDenied),
            status,
            requests: Counter::default(),
            pending: None,
            reload_queued: false,
            strict: false,
            held: false,
            columns: None,
            known: None,
            arranged: Vec::new(),
            concealed: Vec::new(),
            total: None,
            page_keys: Vec::new(),
            row_count: 0,
            matched: None,
            blocks: Blocks::default(),
            trail: Trail::default(),
            pinned: BTreeSet::new(),
            result_id: None,
            selection: Selection::default(),
            export: Export::default(),
            notices: VecDeque::new(),
            focus: None,
            config,
        })
    }

    fn permissions(&self) -> Permissions {
        self.base_permissions.and(self.server_permissions)
    }

    fn notify(&mut self, notice: Notice) {
        if !self.notices.contains(&notice) {
            self.notices.push_back(notice);
        }
    }

    pub fn take_notice(&mut self) -> Option<Notice> {
        self.notices.pop_front()
    }

    /// 행, 응답 권한, 열 목록, 선택, 내보내기를 비우고 앞선 응답을 무효로 만든다.
    fn clear_data(&mut self) {
        // 번호를 더 올릴 수 없어도 pending을 비우므로 앞선 응답은 모두 버려진다.
        let _ = self.requests.advance();
        self.pending = None;
        self.reload_queued = false;
        self.columns = None;
        self.known = None;
        self.server_permissions = Permissions::default();
        self.clear_rows();
        self.trail = Trail::default();
        self.total = None;
        self.matched = None;
        self.selection = Selection::default();
        self.export.close();
        self.notices.clear();
    }

    fn clear_rows(&mut self) {
        self.page_keys.clear();
        self.row_count = 0;
        self.blocks.clear();
        self.pinned.clear();
        self.result_id = None;
    }

    /// 권한을 잃었다. 조건까지 모두 지운다.
    pub fn revoke(&mut self, code: ErrorCode) {
        self.clear_data();
        self.export.forget_keys();
        self.focus = None;
        self.query = self.config.blank_query();
        self.held = false;
        self.status = Status::Denied;
        self.error = Some(if code.is_access_loss() {
            code
        } else {
            ErrorCode::AccessDenied
        });
    }

    /// 권한 없음 상태를 풀고 처음 조건으로 돌아간다. 다른 상태에서는 아무것도 하지 않는다.
    pub fn restore_access(&mut self) {
        if self.status != Status::Denied {
            return;
        }
        self.clear_data();
        self.base_permissions.read = true;
        self.focus = None;
        self.query = self.config.initial_query();
        self.status = Status::Idle;
        self.error = None;
    }

    /// 모든 상태를 처음으로 비운다.
    pub fn release(&mut self) {
        self.clear_data();
        self.export.forget_keys();
        self.held = false;
        self.base_permissions = self.config.permissions;
        let denied = !self.base_permissions.read;
        self.focus = None;
        self.query = if denied {
            self.config.blank_query()
        } else {
            self.config.initial_query()
        };
        self.status = if denied { Status::Denied } else { Status::Idle };
        self.error = denied.then_some(ErrorCode::AccessDenied);
    }

    /// 다시 조회해야 하면 `true`.
    pub fn set_permissions(&mut self, update: PermissionsUpdate) -> bool {
        self.base_permissions.update(update);
        if !self.base_permissions.read {
            self.revoke(ErrorCode::AccessDenied);
            return false;
        }
        if self.status == Status::Denied {
            return false;
        }
        let had_selection = !self.selection.is_empty();
        // 새 답을 받을 때까지 서버가 막은 일이 잠시 풀리지 않게 한다.
        let server = self.server_permissions;
        let known = self.columns.take().or(self.known.take());
        self.clear_data();
        self.server_permissions = server;
        self.known = known;
        if had_selection {
            self.notify(Notice::SelectionCleared);
        }
        // 쓸 수 없는 조건 때문에 멈춘 보기는 권한이 바뀌어도 조건을 다시 골라야 풀린다.
        (self.status, self.error) = self.waiting();
        true
    }

    fn visible_columns(&self) -> Vec<ColumnKey> {
        self.columns.clone().unwrap_or_default()
    }

    /// 파일의 열을 화면과 같은 순서로 놓고 숨긴 열은 처음에 뺀다.
    pub fn arrange_columns(&mut self, order: Vec<ColumnKey>, hidden: Vec<ColumnKey>) {
        self.arranged = order;
        self.concealed = hidden;
    }

    fn exportable_columns(&self) -> Vec<ColumnKey> {
        let Some(visible) = &self.columns else {
            return Vec::new();
        };
        let mut columns: Vec<ColumnKey> = self
            .config
            .columns
            .iter()
            .filter(|column| column.exportable && visible.contains(&column.key))
            .map(|column| column.key.clone())
            .collect();
        let place = |key: &ColumnKey| self.arranged.iter().position(|item| item == key);
        columns.sort_by_key(|key| place(key).unwrap_or(usize::MAX));
        columns
    }

    fn can(&self) -> Can {
        let permissions = self.permissions();
        let ready = self.status == Status::Ready;
        // 행 키 오류는 복사만 허용한다.
        let shown = ready || self.status == Status::InvalidKeys;
        let open = self.status != Status::Denied;
        Can {
            search: open && permissions.search,
            sort: open && permissions.sort,
            filter: open && permissions.filter,
            share: open && permissions.share,
            reveal: ready && permissions.reveal,
            print: ready && permissions.print && self.selection.is_verified(),
            select: ready,
            select_all: ready
                && !self.selection.is_all()
                && self
                    .whole_count()
                    .is_some_and(|total| total > self.row_count.max(self.page_keys.len() as u64)),
            detail: ready && permissions.detail && self.config.detail_connected,
            copy: shown && permissions.copy,
            export: ready
                && permissions.export
                && self.config.export_connected
                && self.selection.is_verified(),
        }
    }

    pub fn snapshot(&self) -> Snapshot {
        let page_count = self
            .total
            .map(|total| total.div_ceil(u64::from(self.query.page_size)));
        let shown = matches!(self.status, Status::Ready | Status::InvalidKeys);
        let range = (shown && self.row_count > 0).then(|| {
            let before = u64::from(self.query.page.saturating_sub(1))
                .saturating_mul(u64::from(self.query.page_size));
            Range {
                from: before.saturating_add(1),
                to: before.saturating_add(self.row_count),
            }
        });
        let page_selected: Vec<bool> = self
            .page_keys
            .iter()
            .map(|key| self.selection.contains(key))
            .collect();
        Snapshot {
            status: self.status,
            error: self.error,
            query: self.query.clone(),
            focus: self.focus.clone(),
            asked: self.focus.is_some().then(|| self.asked_query()),
            total: self.total,
            reach: self.reach(),
            matched: self.whole_count(),
            page_count,
            range,
            columns: self.visible_columns(),
            selected_count: self.selected_count(),
            all_selected: self.selection.is_all(),
            missing: self.missing_filters(),
            page_keys: self.page_keys.clone(),
            page_selection: if self.config.blocks {
                self.selection.whole()
            } else {
                PageSelection::of(&page_selected)
            },
            page_selected,
            can: self.can(),
            permissions: self.permissions(),
            export: self.export_snapshot(),
        }
    }

    pub fn state(&self) -> SavedState {
        SavedState {
            version: 2,
            search: self.query.search.clone(),
            filters: self.query.filters.clone(),
            condition: self.query.condition.clone(),
            sort: self.query.sort.clone(),
            page: self.query.page,
            page_size: self.query.page_size,
            selection: self.selection.saved(),
            cursors: self.trail.starts(),
            focus: self.focus.clone(),
            blocked: false,
        }
    }
}
