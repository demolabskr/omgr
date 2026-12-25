//! 내보내기 확인, 작업과 받기.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::jobs::JobState;
use crate::{ColumnKey, Condition, Counter, Error, ErrorCode, Grid, Outcome, RowKey, Sort, Status};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    #[default]
    Closed,
    Choosing,
    Checking,
    Confirming,
    Starting,
    Waiting,
    Ready,
    Downloading,
    Done,
    Failed,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    #[default]
    All,
    /// 지금 쪽. 한 목록에서는 쓰지 않는다.
    Page,
    Selected,
    /// 고른 셀 범위의 행과 열
    Cells,
    /// 사용자가 넣은 조건을 뺀 전체. 개발자가 정한 처음 조건은 남는다.
    Everything,
}

/// 실패한 뒤 이어서 할 수 있는 동작.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Retry {
    Prepare,
    Start,
    Status,
    Download,
    Regenerate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Requirement {
    Approval,
    Reason,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ExportChoice {
    pub scope: Scope,
    pub columns: Vec<ColumnKey>,
    /// 고른 셀 범위에 든 행. `Cells`에만 쓴다.
    #[serde(default)]
    pub keys: Vec<RowKey>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ExportQuery {
    pub search: String,
    pub filters: BTreeMap<String, String>,
    pub condition: Option<Condition>,
    pub sort: Vec<Sort>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareRequest {
    pub scope: Scope,
    pub query: ExportQuery,
    pub keys: Option<Vec<RowKey>>,
    /// 검색 결과를 모두 골랐을 때 제외한 행. `keys`와 함께 있지 않다.
    pub excluded_keys: Option<Vec<RowKey>>,
    pub columns: Vec<ColumnKey>,
    pub result_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareResponse {
    pub confirmation_id: String,
    pub count: u64,
    pub columns: Vec<ColumnKey>,
    #[serde(default)]
    pub requires: Option<Vec<Requirement>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRequest {
    pub request_key: String,
    pub confirmation_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approval: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobRequest {
    pub job_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobResponse {
    pub job_id: String,
    pub status: JobState,
    #[serde(default)]
    pub progress: Option<f64>,
    #[serde(default)]
    pub code: Option<String>,
}

/// 연결 함수에 넘길 요청과, 응답에 함께 돌려줄 토큰.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Ticket<T> {
    pub token: u32,
    pub request: T,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum ExportRequest {
    Prepare(Box<PrepareRequest>),
    Start(StartRequest),
    Job(JobRequest),
}

/// `exportRetry`의 결과.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RetryStep {
    pub action: Retry,
    pub token: u32,
    pub request: ExportRequest,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSnapshot {
    pub stage: Stage,
    /// 지금 유효한 토큰. 승인 절차처럼 요청 전에 실패한 일을 `export_fail`로 알릴 때 쓴다.
    pub token: Option<u32>,
    pub scope: Scope,
    pub columns: Vec<ColumnKey>,
    pub available: Vec<ColumnKey>,
    pub expected_count: Option<u64>,
    pub count: Option<u64>,
    pub count_differs: bool,
    pub requires: Vec<Requirement>,
    pub progress: Option<f64>,
    pub job_id: Option<String>,
    /// 기다리는 작업의 상태.
    pub state: Option<JobState>,
    pub error: Option<ErrorCode>,
    pub retry: Option<Retry>,
    /// 다시 확인하기 전에 목록을 새로 조회해야 한다.
    pub needs_reload: bool,
    pub outdated: bool,
}

/// 한 번 연 내보내기의 내용. 닫으면 통째로 버린다.
#[derive(Debug, Default)]
struct Session {
    stage: Stage,
    scope: Scope,
    columns: Vec<ColumnKey>,
    /// 고른 셀 범위의 행
    keys: Vec<RowKey>,
    /// 확인을 요청할 때 화면에 있던 예상 건수.
    expected: Option<u64>,
    count: Option<u64>,
    requires: Vec<Requirement>,
    confirmation_id: Option<String>,
    /// 확인을 요청한 조건과 그때의 결과 식별자.
    query: ExportQuery,
    result_id: String,
    start: Option<StartRequest>,
    job_id: Option<String>,
    state: Option<JobState>,
    progress: Option<f64>,
    error: Option<ErrorCode>,
    retry: Option<Retry>,
}

#[derive(Debug, Default)]
pub(crate) struct Export {
    session: Session,
    pub(crate) tokens: Counter,
    /// 지금 유효한 토큰.
    live: Option<u32>,
    used_keys: BTreeSet<String>,
}

impl Export {
    fn enter(&mut self, stage: Stage) -> Option<u32> {
        self.session.stage = stage;
        self.session.error = None;
        self.session.retry = None;
        self.live = self.tokens.advance();
        self.live
    }

    fn ticket<T>(&mut self, stage: Stage, request: T) -> Result<Ticket<T>, Error> {
        let token = self.enter(stage).ok_or(ErrorCode::ResponseInvalid)?;
        Ok(Ticket { token, request })
    }

    fn fail(&mut self, code: ErrorCode, retry: Option<Retry>) {
        self.enter(Stage::Failed);
        self.session.error = Some(code);
        self.session.retry = retry;
    }

    pub(crate) fn close(&mut self) {
        self.enter(Stage::Closed);
        self.session = Session::default();
    }

    pub(crate) fn forget_keys(&mut self) {
        self.used_keys.clear();
    }

    fn accepts(&self, token: u32) -> bool {
        self.live == Some(token)
    }

    fn job(&self) -> Result<JobRequest, Error> {
        let job_id = self
            .session
            .job_id
            .clone()
            .ok_or(ErrorCode::ExportJobNotFound)?;
        Ok(JobRequest { job_id })
    }

    /// 새 요청 키로 시작 요청을 만든다.
    fn begin_start(
        &mut self,
        request_key: &str,
        approval: Option<&str>,
    ) -> Result<Ticket<StartRequest>, Error> {
        if request_key.is_empty() || self.used_keys.contains(request_key) {
            return Err(ErrorCode::ExportRequestConflict.into());
        }
        let confirmation_id = self
            .session
            .confirmation_id
            .clone()
            .ok_or(ErrorCode::ExportConfirmationExpired)?;
        let request = StartRequest {
            request_key: request_key.to_owned(),
            confirmation_id,
            approval: approval.map(str::to_owned),
        };
        let ticket = self.ticket(Stage::Starting, request.clone())?;
        self.used_keys.insert(request_key.to_owned());
        self.session.start = Some(request);
        self.session.job_id = None;
        self.session.state = None;
        self.session.progress = None;
        Ok(ticket)
    }
}

impl Grid {
    pub(crate) fn export_query(&self) -> ExportQuery {
        let crate::Query {
            search,
            filters,
            condition,
            sort,
            ..
        } = self.asked_query();
        ExportQuery {
            search,
            filters,
            condition,
            sort,
        }
    }

    /// 사용자가 넣은 조건을 뺀 것. 정렬은 보던 대로 둔다.
    pub(crate) fn everything_query(&self) -> ExportQuery {
        let initial = self.initial_for(&|key| self.is_visible(key));
        ExportQuery {
            search: String::new(),
            filters: initial.filters,
            condition: initial.condition,
            sort: self.query.sort.clone(),
        }
    }

    /// 조건이나 선택이 바뀌었다. 시작 전이면 처음 단계로 돌아간다.
    pub(crate) fn export_conditions_changed(&mut self) {
        if matches!(
            self.export.session.stage,
            Stage::Checking | Stage::Confirming | Stage::Choosing
        ) {
            self.export.enter(Stage::Choosing);
            let session = &mut self.export.session;
            session.expected = None;
            session.count = None;
            session.requires.clear();
            session.confirmation_id = None;
        }
    }

    /// 쪽을 넘겼다. 지금 쪽을 확인하던 중이면 다른 행이 된다.
    pub(crate) fn export_page_changed(&mut self) {
        if self.export.session.scope == Scope::Page {
            self.export_conditions_changed();
        }
    }

    /// 응답으로 권한이나 열이 줄었을 때 내보내기를 맞춘다.
    pub(crate) fn apply_permission_changes(&mut self) {
        if self.export.session.stage == Stage::Closed {
            return;
        }
        if !self.permissions().export {
            self.export.fail(ErrorCode::ExportDenied, None);
            return;
        }
        let available = self.exportable_columns();
        let before = self.export.session.columns.len();
        self.export
            .session
            .columns
            .retain(|key| available.contains(key));
        if self.export.session.columns.len() == before {
            return;
        }
        if self.export.session.start.is_some() {
            // 이미 요청한 파일에 볼 수 없게 된 열이 들어 있다. 늦게 온 파일도 받지 않는다.
            self.export.fail(ErrorCode::ExportDenied, None);
        } else {
            self.export_conditions_changed();
        }
    }

    /// 새 확인이나 시작을 할 수 없으면 그 이유를 돌려준다.
    fn ensure_exportable(&self) -> Result<(), Error> {
        let code = if self.status == Status::Denied {
            ErrorCode::AccessDenied
        } else if !self.config.export_connected {
            ErrorCode::FeatureNotConnected
        } else if !self.permissions().export {
            ErrorCode::ExportDenied
        } else {
            match self.status {
                Status::Ready if self.selection.is_verified() => return Ok(()),
                Status::Empty | Status::NoMatch => ErrorCode::ExportNoRows,
                Status::InvalidKeys => ErrorCode::RowKeyInvalid,
                _ => ErrorCode::ExportScopeChanged,
            }
        };
        Err(code.into())
    }

    fn require_stage(&self, allowed: &[Stage]) -> Result<(), Error> {
        if allowed.contains(&self.export.session.stage) {
            Ok(())
        } else {
            Err(ErrorCode::ExportScopeChanged.into())
        }
    }

    pub(crate) fn expected_count(&self, scope: Scope) -> Option<u64> {
        match scope {
            Scope::All => self.whole_count(),
            Scope::Page => Some(self.page_keys.len() as u64),
            Scope::Selected => Some(self.selected_count()),
            Scope::Cells => Some(self.export.session.keys.len() as u64),
            // 조건을 뺀 건수는 물어보기 전에는 모른다.
            Scope::Everything => None,
        }
    }

    pub fn export_open(&mut self) -> Result<(), Error> {
        self.ensure_exportable()?;
        if self.export.session.stage != Stage::Closed {
            return Ok(());
        }
        let available = self.exportable_columns();
        let shown: Vec<ColumnKey> = available
            .iter()
            .filter(|key| !self.concealed.contains(key))
            .cloned()
            .collect();
        self.export.enter(Stage::Choosing);
        self.export.session.columns = shown;
        self.export.session.scope = if self.selection.is_empty() {
            Scope::All
        } else {
            Scope::Selected
        };
        Ok(())
    }

    pub fn export_close(&mut self) {
        self.export.close();
    }

    pub fn export_choose(&mut self, choice: ExportChoice) -> Result<(), Error> {
        if choice.scope == Scope::Page && self.config.blocks {
            return Err(ErrorCode::ExportScopeChanged.into());
        }
        let session = &self.export.session;
        let restartable =
            session.stage == Stage::Failed && matches!(session.retry, None | Some(Retry::Prepare));
        if !restartable {
            self.require_stage(&[
                Stage::Choosing,
                Stage::Checking,
                Stage::Confirming,
                Stage::Done,
            ])?;
        }
        let columns: Vec<ColumnKey> = self
            .exportable_columns()
            .into_iter()
            .filter(|key| choice.columns.contains(key))
            .collect();
        self.export.close();
        self.export.enter(Stage::Choosing);
        self.export.session.scope = choice.scope;
        self.export.session.columns = columns;
        if choice.scope == Scope::Cells {
            self.export.session.keys = choice.keys;
        }
        Ok(())
    }

    fn check(&mut self) -> Result<Ticket<PrepareRequest>, Error> {
        self.ensure_exportable()?;
        let scope = self.export.session.scope;
        // 창을 연 뒤에 열을 옮겼어도 지금 화면의 순서를 따른다.
        let mut columns = self.exportable_columns();
        columns.retain(|key| self.export.session.columns.contains(key));
        self.export.session.columns.clone_from(&columns);
        if columns.is_empty() {
            return Err(ErrorCode::ExportNoColumns.into());
        }
        let expected = self.expected_count(scope);
        if expected.map_or(scope != Scope::Everything, |count| count == 0) {
            return Err(ErrorCode::ExportNoRows.into());
        }
        let (keys, excluded_keys) = match scope {
            Scope::All | Scope::Everything => (None, None),
            Scope::Page => (Some(self.page_keys.clone()), None),
            Scope::Selected => self.selection.targets(),
            Scope::Cells => (Some(self.export.session.keys.clone()), None),
        };
        let request = PrepareRequest {
            scope,
            query: if scope == Scope::Everything {
                self.everything_query()
            } else {
                self.export_query()
            },
            keys,
            excluded_keys,
            columns: columns.clone(),
            result_id: self
                .result_id
                .clone()
                .ok_or(ErrorCode::ExportScopeChanged)?,
        };
        let query = self.export_query();
        let kept = std::mem::take(&mut self.export.session.keys);
        let result_id = request.result_id.clone();
        let ticket = self.export.ticket(Stage::Checking, request)?;
        self.export.session = Session {
            stage: Stage::Checking,
            scope,
            columns,
            keys: kept,
            expected,
            query,
            result_id,
            ..Session::default()
        };
        Ok(ticket)
    }

    pub fn export_prepare(&mut self) -> Result<Ticket<PrepareRequest>, Error> {
        self.require_stage(&[Stage::Choosing, Stage::Checking, Stage::Confirming])?;
        self.check()
    }

    pub fn export_prepared(&mut self, token: u32, response: PrepareResponse) -> Outcome {
        if !self.export.accepts(token) || self.export.session.stage != Stage::Checking {
            return Outcome::Stale;
        }
        if response.count == 0 {
            self.export
                .fail(ErrorCode::ExportNoRows, Some(Retry::Prepare));
        } else if response.columns != self.export.session.columns
            || response.confirmation_id.is_empty()
        {
            self.export
                .fail(ErrorCode::ResponseInvalid, Some(Retry::Prepare));
        } else {
            self.export.enter(Stage::Confirming);
            let session = &mut self.export.session;
            session.count = Some(response.count);
            session.requires = response.requires.unwrap_or_default();
            session.confirmation_id = Some(response.confirmation_id);
        }
        Outcome::Applied
    }

    pub fn export_confirm(
        &mut self,
        request_key: &str,
        approval: Option<&str>,
    ) -> Result<Ticket<StartRequest>, Error> {
        self.require_stage(&[Stage::Confirming])?;
        self.ensure_exportable()?;
        let approval = approval.filter(|value| !value.is_empty());
        if !self.export.session.requires.is_empty()
            && (!self.config.approval_connected || approval.is_none())
        {
            return Err(ErrorCode::ExportApprovalRequired.into());
        }
        self.export.begin_start(request_key, approval)
    }

    /// `startExport`와 `getExportStatus`의 응답.
    pub fn export_job(&mut self, token: u32, job: JobResponse) -> Outcome {
        if !self.export.accepts(token) {
            return Outcome::Stale;
        }
        let code = job.code.as_deref().map(ErrorCode::from_code);
        if let Some(code) = code.filter(|code| code.is_access_loss()) {
            self.revoke(code);
            return Outcome::Applied;
        }
        let stage = self.export.session.stage;
        let known = self.export.session.job_id.as_ref();
        let valid = matches!(stage, Stage::Starting | Stage::Waiting)
            && !job.job_id.is_empty()
            && known.is_none_or(|id| *id == job.job_id);
        if !valid {
            return self.export_fail(token, ErrorCode::ResponseInvalid);
        }
        self.export.session.job_id = Some(job.job_id);
        // 늦게 온 답이 취소를 청한 작업을 다시 진행 중으로 되돌리지 않게 한다.
        let before = self.export.session.state;
        if before.is_none_or(|state| state.may_become(job.status)) {
            self.export.session.state = Some(job.status);
        }
        match job.status {
            JobState::Queued
            | JobState::Preparing
            | JobState::Running
            | JobState::Writing
            | JobState::Zipping
            | JobState::Cancelling => {
                if stage != Stage::Waiting {
                    self.export.enter(Stage::Waiting);
                }
                self.export.session.progress = job
                    .progress
                    .filter(|progress| (0.0..=1.0).contains(progress));
            }
            JobState::Done | JobState::Partial => {
                self.export.enter(Stage::Ready);
                self.export.session.progress = None;
            }
            JobState::Cancelled => {
                self.export
                    .fail(ErrorCode::ExportCancelled, Some(Retry::Prepare));
            }
            JobState::Failed => {
                // 작업이 실패로 끝났으므로 상태를 다시 묻는 재시도는 뜻이 없다.
                let code = match code {
                    None
                    | Some(
                        ErrorCode::NetworkError
                        | ErrorCode::ServerError
                        | ErrorCode::ResponseInvalid,
                    ) => ErrorCode::ExportGenerationFailed,
                    Some(code) => code,
                };
                self.fail_export(code, Stage::Waiting);
            }
            JobState::Expired => {
                self.export
                    .fail(ErrorCode::ExportFileExpired, Some(Retry::Prepare));
            }
        }
        Outcome::Applied
    }

    pub fn export_poll(&mut self) -> Result<Ticket<JobRequest>, Error> {
        self.require_stage(&[Stage::Waiting])?;
        let request = self.export.job()?;
        // 물을 때마다 토큰을 새로 받아 늦게 온 앞선 상태가 최신 상태를 덮지 못하게 한다.
        self.export.ticket(Stage::Waiting, request)
    }

    pub fn export_download(&mut self) -> Result<Ticket<JobRequest>, Error> {
        self.require_stage(&[Stage::Ready, Stage::Done])?;
        if !self.permissions().export {
            return Err(ErrorCode::ExportDenied.into());
        }
        let request = self.export.job()?;
        self.export.ticket(Stage::Downloading, request)
    }

    pub fn export_downloaded(&mut self, token: u32) -> Outcome {
        if !self.export.accepts(token) || self.export.session.stage != Stage::Downloading {
            return Outcome::Stale;
        }
        self.export.enter(Stage::Done);
        Outcome::Applied
    }

    pub fn export_fail(&mut self, token: u32, code: ErrorCode) -> Outcome {
        let stage = self.export.session.stage;
        if !self.export.accepts(token)
            || matches!(stage, Stage::Closed | Stage::Choosing | Stage::Failed)
        {
            return Outcome::Stale;
        }
        if code.is_access_loss() {
            self.revoke(code);
        } else {
            self.fail_export(code, stage);
        }
        Outcome::Applied
    }

    fn fail_export(&mut self, code: ErrorCode, stage: Stage) {
        self.export.fail(code, retry_for(code, stage));
        if code == ErrorCode::ExportScopeChanged {
            // 같은 식별자로 다시 확인하면 같은 오류가 반복된다. 새 조회와 선택 확인을 거치게 한다.
            self.result_id = None;
            self.selection.distrust();
        }
    }

    pub fn export_retry(&mut self, request_key: Option<&str>) -> Result<RetryStep, Error> {
        self.require_stage(&[Stage::Failed])?;
        let retry = self.export.session.retry.ok_or_else(|| {
            Error::from(match self.export.session.error {
                Some(ErrorCode::ExportDenied) => ErrorCode::ExportDenied,
                _ => ErrorCode::ExportScopeChanged,
            })
        })?;
        if retry != Retry::Prepare && !self.permissions().export {
            return Err(ErrorCode::ExportDenied.into());
        }
        let (action, token, request) = match retry {
            Retry::Prepare => {
                let ticket = self.check()?;
                (
                    retry,
                    ticket.token,
                    ExportRequest::Prepare(Box::new(ticket.request)),
                )
            }
            Retry::Start => {
                let request = self
                    .export
                    .session
                    .start
                    .clone()
                    .ok_or(ErrorCode::ExportConfirmationExpired)?;
                let ticket = self.export.ticket(Stage::Starting, request)?;
                (retry, ticket.token, ExportRequest::Start(ticket.request))
            }
            Retry::Status | Retry::Download => {
                let stage = if retry == Retry::Status {
                    Stage::Waiting
                } else {
                    Stage::Downloading
                };
                let request = self.export.job()?;
                let ticket = self.export.ticket(stage, request)?;
                (retry, ticket.token, ExportRequest::Job(ticket.request))
            }
            Retry::Regenerate => {
                let approval = self
                    .export
                    .session
                    .start
                    .as_ref()
                    .and_then(|start| start.approval.clone());
                let ticket = self
                    .export
                    .begin_start(request_key.unwrap_or_default(), approval.as_deref())?;
                (
                    Retry::Start,
                    ticket.token,
                    ExportRequest::Start(ticket.request),
                )
            }
        };
        Ok(RetryStep {
            action,
            token,
            request,
        })
    }

    pub(crate) fn export_snapshot(&self) -> ExportSnapshot {
        let session = &self.export.session;
        let scope = match session.stage {
            Stage::Closed if !self.selection.is_empty() => Scope::Selected,
            _ => session.scope,
        };
        let expected_count = session.expected.or_else(|| self.expected_count(scope));
        ExportSnapshot {
            stage: session.stage,
            token: self.export.live,
            scope,
            columns: session.columns.clone(),
            available: self.exportable_columns(),
            expected_count,
            count: session.count,
            count_differs: session.count.is_some()
                && session.expected.is_some()
                && session.count != session.expected,
            requires: session.requires.clone(),
            state: session.state,
            progress: session.progress,
            job_id: session.job_id.clone(),
            error: session.error,
            retry: session.retry,
            needs_reload: session.retry == Some(Retry::Prepare) && self.result_id.is_none(),
            outdated: session.start.is_some()
                && (session.query != self.export_query()
                    || self
                        .result_id
                        .as_ref()
                        .is_some_and(|id| *id != session.result_id)),
        }
    }
}

/// 실패한 단계와 코드로 이어서 할 동작을 정한다.
fn retry_for(code: ErrorCode, stage: Stage) -> Option<Retry> {
    use ErrorCode as Code;
    let before_start = matches!(stage, Stage::Checking | Stage::Confirming);
    match code {
        Code::ExportDenied => None,
        Code::ExportGenerationFailed if !before_start => Some(Retry::Regenerate),
        Code::NetworkError | Code::ServerBusy | Code::ServerError | Code::ResponseInvalid => {
            Some(match stage {
                Stage::Starting => Retry::Start,
                Stage::Waiting => Retry::Status,
                Stage::Ready | Stage::Downloading | Stage::Done => Retry::Download,
                _ => Retry::Prepare,
            })
        }
        _ => Some(Retry::Prepare),
    }
}
