//! 내보내기의 확인, 시작, 상태와 파일 전달.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use axum::Json;
use axum::body::Bytes;
use axum::extract::rejection::BytesRejection;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::response::Response;
use omgr_file::{
    CsvWrite, ErrorCode, FileError, Format, JsonWrite, OutBook, OutSheet, Overview, SplitInto,
    SplitPlan, Values, Watermark, WriteOptions, XlsxWrite,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::access::{ADMIN, Access, Action, User, identify};
use crate::api::result_id;
use crate::audit::{self, Note, Outcome, REASON_LIMIT, outcome_of, stamp};
use crate::demo::{ExportMode, Requirement, Route, with_fault};
use crate::error::{ApiResult, Body, Code};
use crate::files::{Cut, Made, attachment, book, make, sections};
use crate::jobs::{Limits, MAX_DOWNLOADS, today};
use crate::orders::{Column, Order, Query, QueryInput};
use crate::state::{AppState, Inner};

/// 흉내 낸 작업의 파일을 보관하는 시간. 실제 파일은 `AppState`가 정한 시간을 따른다.
pub const KEEP: Duration = Duration::from_secs(600);
/// 사용자마다 보관하는 확인과 작업의 상한.
const MAX_PER_USER: usize = 20;
/// 만료를 알려 줄 수 있도록 내용 없는 기록을 남겨 두는 시간.
const TOMBSTONE: Duration = Duration::from_secs(600);
const REQUEST_KEY_LIMIT: usize = 200;
/// 사용자마다 기억하는 요청 키의 상한. 파일보다 오래 남겨 같은 키로 파일을 두 번 만들지 않는다.
const MAX_REQUESTS_PER_USER: usize = 1000;
/// 예제에서 통과로 인정하는 유일한 승인 값.
const APPROVAL: &str = "demo-approved";

/// 결과 가운데 내보낼 행. 결과가 달라져도 같은 뜻으로 다시 고를 수 있게 고른 방식을 남긴다.
pub(crate) enum Target {
    /// 선택과 관계없는 결과 전체.
    All,
    Only(HashSet<String>),
    /// 고른 행이 아니라 화면에 보이는 행. 선택할 수 없는 행도 든다.
    Shown(HashSet<String>),
    /// «모두 선택»에서 뺀 키. 결과에 없는 키는 무시한다.
    Except(HashSet<String>),
}

impl Target {
    /// 범위의 뜻과 보낸 키가 맞는지 확인한다.
    pub(crate) fn read(
        scope: Scope,
        keys: Option<Vec<String>>,
        excluded_keys: Option<Vec<String>>,
    ) -> ApiResult<Self> {
        Ok(match (scope, keys, excluded_keys) {
            (Scope::All | Scope::Everything, None, None) => Self::All,
            (Scope::Selected, Some(keys), None) => Self::Only(distinct(keys)?),
            (Scope::Page | Scope::Cells, Some(keys), None) => Self::Shown(distinct(keys)?),
            (Scope::Selected, None, Some(keys)) => Self::Except(keys.into_iter().collect()),
            _ => return Err(Code::QueryInvalid.into()),
        })
    }

    /// 키로 고른 행이 모두 있는지. 일부만 빼고 진행하지 않는다.
    pub(crate) fn complete(&self, count: usize) -> bool {
        !matches!(self, Self::Only(keys) | Self::Shown(keys) if keys.len() != count)
    }

    /// 순서는 결과의 정렬을 따른다. 고를 수 없는 행은 키를 직접 보내도 선택에 들지 않는다.
    pub(crate) fn pick<'a>(&self, mut matched: Vec<&'a Order>, access: &Access) -> Vec<&'a Order> {
        let selectable = |order: &Order| !access.denies_row(order, Action::Select);
        matched.retain(|order| match self {
            Self::All => true,
            Self::Only(keys) => keys.contains(&order.key) && selectable(order),
            Self::Shown(keys) => keys.contains(&order.key),
            Self::Except(keys) => !keys.contains(&order.key) && selectable(order),
        });
        matched
    }
}

/// 만들 파일의 모양과 감사에 남길 내용.
struct Output {
    options: WriteOptions,
    values: Values,
    scope: Scope,
    reason: Option<String>,
    split: Option<SplitPlan>,
    /// 값이나 날짜마다 나누는 기준.
    cut: Option<Cut>,
    totals: bool,
    /// 보내지 않은 화면은 만들기 직전까지 대상이 같아야 한다.
    basis: Option<Basis>,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Basis {
    /// 확인을 요청한 때의 자료.
    Request,
    /// 파일을 만들기 시작한 때의 자료.
    Run,
}

impl Output {
    /// 셀 값 없이 형식, 범위와 사유만 남긴다.
    fn note(&self) -> Note {
        Note {
            scope: Some(format!(
                "{}:{}",
                self.options.format.as_str(),
                self.scope.name()
            )),
            reason: self.reason.clone(),
            ..Note::default()
        }
    }
}

struct Confirmation {
    sequence: u64,
    owner: User,
    query: Arc<Query>,
    target: Arc<Target>,
    columns: Vec<Column>,
    /// 확인 당시의 대상 행 사본. 키 목록이자 내용 지문이며 파일은 이것으로 만든다.
    rows: Arc<Vec<Order>>,
    output: Arc<Output>,
    requires: Vec<Requirement>,
    created: Instant,
    as_of: SystemTime,
}

enum JobStatus {
    Queued,
    Running,
    /// 멈추라고 했다. 하던 부분을 마치면 `Cancelled`가 된다.
    Cancelling,
    Cancelled,
    Done {
        file: Arc<Made>,
        at: Instant,
    },
    Failed(Code),
    Expired {
        at: Instant,
    },
}

/// 한 번 받은 시작 요청의 내용과 그때 만든 작업.
struct Accepted {
    owner: User,
    confirmation_id: String,
    approval: Option<String>,
    job_id: String,
    at: Instant,
}

struct Job {
    sequence: u64,
    owner: User,
    query: Arc<Query>,
    target: Arc<Target>,
    columns: Vec<Column>,
    rows: Arc<Vec<Order>>,
    output: Arc<Output>,
    status: JobStatus,
    created: SystemTime,
    /// 파일에 든 자료의 시각.
    as_of: SystemTime,
    basis_missed: bool,
    total: usize,
    done: usize,
    downloads: u32,
    attempt: u32,
    /// 자리를 얻어 만들기 시작했는지. 얻기 전에는 대기열에 있다.
    seated: bool,
    /// 관리자가 앞으로 옮긴 순번. 클수록 먼저 만든다.
    urgent: u64,
    /// 실제로 만들기 시작한 때.
    began: Option<Instant>,
    /// 관리자가 멈췄는지.
    stopped: bool,
    /// 쓴 양으로 센 날과 행 수. 만들지 못하면 그만큼 되돌린다.
    charged: Option<(u64, usize)>,
}

impl Job {
    /// 자리가 나기를 기다리는지.
    fn waiting(&self) -> bool {
        matches!(self.status, JobStatus::Queued) && !self.seated
    }

    /// 먼저 만들 것이 앞선다.
    fn turn(&self) -> (std::cmp::Reverse<u64>, u64) {
        (std::cmp::Reverse(self.urgent), self.sequence)
    }

    fn late(&self, limits: &Limits) -> bool {
        limits
            .timeout
            .is_some_and(|limit| self.began.is_some_and(|began| began.elapsed() >= limit))
    }

    fn view(&self, job_id: &str, life: Duration) -> Value {
        let mut job = json!({
            "jobId": job_id,
            "kind": "export",
            "title": "주문 목록",
            "createdAt": stamp(self.created),
            "asOf": stamp(self.as_of),
            "basisMissed": self.basis_missed,
            "total": self.total,
            "attempt": self.attempt,
        });
        if let Some(basis) = self.output.basis {
            job["basis"] = json!(basis);
        }
        let (status, progress) = match &self.status {
            JobStatus::Queued => ("queued", Some(0.0)),
            // 하나로 만드는 파일은 끝날 때까지 얼마나 했는지 알 수 없다.
            JobStatus::Running if self.done == 0 => ("running", None),
            JobStatus::Running => ("writing", Some(self.done as f64 / self.total.max(1) as f64)),
            JobStatus::Cancelling => ("cancelling", None),
            JobStatus::Cancelled => ("cancelled", None),
            JobStatus::Done { at, .. } => {
                let left = life.saturating_sub(at.elapsed());
                job["expiresAt"] = stamp(SystemTime::now() + left).into();
                job["downloads"] = json!({ "used": self.downloads, "max": MAX_DOWNLOADS });
                ("done", Some(1.0))
            }
            JobStatus::Failed(code) => {
                job["code"] = json!(code);
                ("failed", None)
            }
            JobStatus::Expired { .. } => ("expired", None),
        };
        if self.stopped {
            job["code"] = json!(Code::JobStopped);
        }
        job["status"] = status.into();
        if let Some(progress) = progress {
            job["progress"] = progress.min(1.0).into();
        }
        if self.done > 0 {
            job["done"] = self.done.into();
        }
        job
    }

    fn active(&self) -> bool {
        matches!(
            self.status,
            JobStatus::Queued | JobStatus::Running | JobStatus::Cancelling
        )
    }
}

pub struct Exports {
    confirmation_life: Duration,
    file_life: Duration,
    confirmations: HashMap<String, Confirmation>,
    jobs: HashMap<String, Job>,
    requests: HashMap<(User, String), Accepted>,
}

impl Exports {
    pub fn new(confirmation_life: Duration, file_life: Duration) -> Self {
        Self {
            confirmation_life,
            file_life,
            confirmations: HashMap::new(),
            jobs: HashMap::new(),
            requests: HashMap::new(),
        }
    }

    pub fn clear(&mut self) {
        self.confirmations.clear();
        self.jobs.clear();
        self.requests.clear();
    }

    /// 만든 파일을 모두 만료시키고 내용을 버린다.
    pub fn expire_files(&mut self) {
        for job in self.jobs.values_mut() {
            if matches!(job.status, JobStatus::Done { .. }) {
                job.status = JobStatus::Expired { at: Instant::now() };
                job.rows = Arc::default();
            }
        }
    }

    fn view(&self, job_id: &str, job: &Job) -> Value {
        let mut view = job.view(job_id, self.file_life);
        if job.waiting() {
            let ahead = self
                .jobs
                .values()
                .filter(|other| other.waiting() && other.turn() < job.turn());
            view["position"] = ahead.count().into();
        }
        view
    }

    /// 관리자에게 보일 때는 남의 작업에 이름을 붙이고 할 수 있는 일을 줄인다.
    fn view_for(&self, job_id: &str, job: &Job, user: User) -> Value {
        let mut view = self.view(job_id, job);
        let ahead = view["position"].as_u64().unwrap_or(0) > 0;
        if job.owner != user {
            view["owner"] = job.owner.into();
            view["can"] = json!({ "cancel": job.active(), "prioritize": ahead, "download": false,
                "retry": false, "regenerate": false, "errors": false });
        } else if user == ADMIN && ahead {
            view["can"] = json!({ "prioritize": true });
        }
        view
    }

    /// 자리를 차지한 작업의 수.
    pub fn seated(&self, user: Option<User>) -> usize {
        self.jobs
            .values()
            .filter(|job| job.seated && job.active() && user.is_none_or(|user| job.owner == user))
            .count()
    }

    /// 다음에 만들 작업에 자리를 준다. 한도에 걸린 사용자는 건너뛴다.
    fn seat(&mut self, limits: &Limits) -> Option<String> {
        if limits.overall.is_some_and(|max| self.seated(None) >= max) {
            return None;
        }
        let (job_id, _) = self
            .jobs
            .iter()
            .filter(|(_, job)| {
                job.waiting()
                    && limits
                        .active
                        .is_none_or(|max| self.seated(Some(job.owner)) < max)
            })
            .min_by_key(|(_, job)| job.turn())?;
        let job_id = job_id.clone();
        self.jobs.get_mut(&job_id)?.seated = true;
        Some(job_id)
    }

    /// 기다리는 작업을 맨 앞으로 옮긴다.
    pub fn hasten(&mut self, job_id: &str) -> ApiResult<()> {
        let first = self.jobs.values().map(|job| job.urgent).max().unwrap_or(0) + 1;
        let job = self
            .jobs
            .get_mut(job_id)
            .filter(|job| job.waiting())
            .ok_or(Code::JobConflict)?;
        job.urgent = first;
        Ok(())
    }

    /// 만들지 못한 작업이 오늘 쓴 것으로 센 양. 한 번만 돌려준다.
    fn refund(&mut self, job_id: &str) -> Option<(User, u64, usize)> {
        let job = self.jobs.get_mut(job_id)?;
        job.charged.take().map(|(day, rows)| (job.owner, day, rows))
    }

    /// 지금도 내보낼 수 있는 열로 만든 작업만 보인다.
    pub fn job_view(&self, job_id: &str, user: User, access: &Access) -> Option<Value> {
        let job = self.jobs.get(job_id)?;
        if job.owner != user && user != ADMIN {
            return None;
        }
        access.require_export(&job.columns).ok()?;
        Some(self.view_for(job_id, job, user))
    }

    /// `all`이면 다른 사용자의 작업도 준다.
    pub fn job_views(
        &self,
        user: User,
        access: &Access,
        all: bool,
    ) -> impl Iterator<Item = (u64, Value)> {
        self.jobs
            .iter()
            .filter(move |(_, job)| {
                (all || job.owner == user) && access.require_export(&job.columns).is_ok()
            })
            .map(move |(job_id, job)| (job.sequence, self.view_for(job_id, job, user)))
    }

    pub fn cancel(&mut self, job_id: &str, user: User) -> ApiResult<()> {
        let job = self.jobs.get_mut(job_id).ok_or(Code::JobNotFound)?;
        if !job.active() {
            return Err(Code::JobConflict.into());
        }
        job.stopped |= job.owner != user;
        job.status = JobStatus::Cancelling;
        Ok(())
    }

    /// 아직 자리를 얻지 못한 채 멈춘 작업. 기다릴 것이 없으므로 바로 끝낸다.
    fn dropped(&self) -> Vec<String> {
        self.jobs
            .iter()
            .filter(|(_, job)| matches!(job.status, JobStatus::Cancelling) && !job.seated)
            .map(|(job_id, _)| job_id.clone())
            .collect()
    }

    pub fn purge(&mut self) {
        let keep = self.confirmation_life.saturating_add(TOMBSTONE);
        self.confirmations
            .retain(|_, confirmation| confirmation.created.elapsed() < keep);
        // 확인이 살아 있는 동안에는 요청 키를 잊지 않는다.
        self.requests
            .retain(|_, accepted| accepted.at.elapsed() < keep);
        for job in self.jobs.values_mut() {
            if let JobStatus::Done { at, .. } = job.status
                && at.elapsed() >= self.file_life
            {
                job.status = JobStatus::Expired { at: Instant::now() };
                job.rows = Arc::default();
            }
        }
        self.jobs.retain(
            |_, job| !matches!(job.status, JobStatus::Expired { at } if at.elapsed() >= TOMBSTONE),
        );
    }

    fn add_confirmation(&mut self, id: String, confirmation: Confirmation) {
        let owned = || {
            self.confirmations
                .iter()
                .filter(|(_, other)| other.owner == confirmation.owner)
        };
        if owned().count() >= MAX_PER_USER
            && let Some(oldest) = owned()
                .min_by_key(|(_, other)| other.sequence)
                .map(|(id, _)| id.clone())
        {
            self.confirmations.remove(&oldest);
        }
        self.confirmations.insert(id, confirmation);
    }

    /// 작업 자리를 확보한다. 끝난 작업부터 버리고 모두 진행 중이면 거절한다.
    fn make_room(&mut self, owner: User) -> ApiResult<()> {
        if self.jobs.values().filter(|job| job.owner == owner).count() < MAX_PER_USER {
            return Ok(());
        }
        let oldest = self
            .jobs
            .iter()
            .filter(|(_, job)| job.owner == owner && !job.active())
            .min_by_key(|(_, job)| job.sequence)
            .map(|(id, _)| id.clone())
            .ok_or(Code::NetworkError)?;
        self.jobs.remove(&oldest);
        Ok(())
    }

    /// 다른 사람의 작업은 없는 작업과 똑같이 답한다.
    fn owned_job(&self, job_id: &str, owner: User) -> ApiResult<&Job> {
        self.jobs
            .get(job_id)
            .filter(|job| job.owner == owner)
            .ok_or_else(|| Code::ExportJobNotFound.into())
    }
}

/// 지금도 모든 대상 행을 볼 수 있는지 확인한다. 이 예제의 행 권한은 자료에 있는지로 정해진다.
fn rows_visible(inner: &Inner, rows: &[Order]) -> bool {
    let current: HashSet<&str> = inner.originals().iter().map(|o| o.key.as_str()).collect();
    rows.iter().all(|row| current.contains(row.key.as_str()))
}

/// 확인한 대상이 지금 조회해도 내용과 순서까지 같은지 확인한다. 조건에 쓴 열을 볼 수 없게
/// 됐으면 조회할 수 없으므로 같지 않다. 그사이 가린 열이 바뀌어도 내용이 다르다.
fn unchanged(inner: &Inner, user: User, query: &Query, target: &Target, rows: &[Order]) -> bool {
    let access = inner.access_of(user);
    query
        .apply(&inner.rows_for(&access), &access)
        .is_ok_and(|matched| target.pick(matched, &access).into_iter().eq(rows))
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Scope {
    All,
    Page,
    Selected,
    Cells,
    /// 사용자가 넣은 조건을 뺀 전체. 화면이 조건을 뺀 `query`를 보낸다.
    Everything,
}

impl Scope {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Page => "page",
            Self::Selected => "selected",
            Self::Cells => "cells",
            Self::Everything => "everything",
        }
    }
}

/// 화면이 고를 수 있는 쓰기 옵션.
#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct FileOptions {
    header: Option<bool>,
    csv: CsvWrite,
    json: JsonWrite,
    xlsx: XlsxWrite,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrepareRequest {
    scope: Scope,
    query: QueryInput,
    keys: Option<Vec<String>>,
    excluded_keys: Option<Vec<String>>,
    columns: Vec<String>,
    result_id: String,
    #[serde(default)]
    format: Format,
    #[serde(default)]
    values: Values,
    reason: Option<String>,
    options: Option<Value>,
    split: Option<SplitRequest>,
    #[serde(default)]
    totals: bool,
    basis: Option<Basis>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SplitRequest {
    #[serde(default)]
    rows: Option<usize>,
    #[serde(default)]
    into: SplitInto,
    max_bytes: Option<usize>,
    by: Option<CutRequest>,
}

#[derive(Deserialize)]
struct CutRequest {
    key: String,
    unit: Option<String>,
    /// 이 예제는 숫자의 구간으로 나누지 않는다.
    steps: Option<Value>,
}

impl CutRequest {
    fn read(self) -> ApiResult<Cut> {
        let column = Column::parse(&self.key).ok_or(Code::ExportDenied)?;
        let dated = column == Column::OrderedOn;
        let digits = match self.unit.as_deref() {
            None => 0,
            Some("year") if dated => 4,
            Some("month") if dated => 7,
            Some("day") if dated => 10,
            Some(_) => return Err(Code::QueryInvalid.into()),
        };
        if self.steps.is_some() {
            return Err(Code::QueryInvalid.into());
        }
        Ok(Cut { column, digits })
    }
}

impl PrepareRequest {
    /// 파일의 모양을 검사한다. 사유는 길이를 확인한 뒤에만 감사에 남긴다.
    fn output(&mut self, user: User) -> ApiResult<Output> {
        let reason = self.reason.take().map(|reason| reason.trim().to_owned());
        if reason
            .as_ref()
            .is_some_and(|reason| reason.chars().count() > REASON_LIMIT)
        {
            return Err(Code::QueryInvalid.into());
        }
        let options = match self.options.take() {
            Some(given) => file_options(given)?,
            None => FileOptions::default(),
        };
        let mut xlsx = options.xlsx;
        // 받은 사람을 파일에 남긴다. 화면이 보낸 워터마크는 믿지 않는다.
        xlsx.watermark = Some(Watermark {
            text: Some(user.to_owned()),
            ..Watermark::default()
        });
        let options = WriteOptions {
            format: self.format,
            header: options.header,
            csv: options.csv,
            json: options.json,
            xlsx,
            ..WriteOptions::default()
        };
        let (split, cut) = match self.split.take() {
            Some(SplitRequest {
                rows,
                into,
                max_bytes,
                by,
            }) => (
                Some(SplitPlan {
                    rows,
                    into,
                    max_bytes,
                    ..SplitPlan::default()
                }),
                by.map(CutRequest::read).transpose()?,
            ),
            None => (None, None),
        };
        // 인코딩과 구분자의 이름은 엔진만 안다. 빈 시트를 써서 잘못된 옵션을 미리 찾는다.
        let empty = OutBook {
            sheets: vec![OutSheet::default()],
        };
        let checked = make(empty, &options, split.as_ref(), "check", |_| true);
        if checked.is_err() {
            return Err(Code::QueryInvalid.into());
        }
        Ok(Output {
            options,
            values: self.values,
            scope: self.scope,
            reason: reason.filter(|reason| !reason.is_empty()),
            split,
            cut,
            totals: self.totals,
            basis: self.basis,
        })
    }
}

fn file_options(given: Value) -> ApiResult<FileOptions> {
    let options: FileOptions =
        serde_json::from_value(given.clone()).map_err(|_| Code::QueryInvalid)?;
    // 엔진은 모르는 이름을 지나친다. 읽은 옵션을 다시 적어 빠진 이름이 있으면 거절한다.
    let known = serde_json::to_value(&options).map_err(|_| Code::QueryInvalid)?;
    if !covers(&known, &given) {
        return Err(Code::QueryInvalid.into());
    }
    Ok(options)
}

/// `given`의 이름이 모두 `known`에 있는지.
fn covers(known: &Value, given: &Value) -> bool {
    given.as_object().is_none_or(|given| {
        given
            .iter()
            .all(|(name, value)| known.get(name).is_some_and(|known| covers(known, value)))
    })
}

/// 고른 키가 비었거나 겹치면 받지 않는다.
fn distinct(keys: Vec<String>) -> ApiResult<HashSet<String>> {
    if keys.is_empty() {
        return Err(Code::ExportNoRows.into());
    }
    let count = keys.len();
    let unique: HashSet<String> = keys.into_iter().collect();
    if unique.len() != count {
        return Err(Code::QueryInvalid.into());
    }
    Ok(unique)
}

pub async fn prepare(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let body = Body::read(&headers, bytes)?;
    let request_id = body.request_id.clone();
    let mut note = Note::default();
    let answer = with_fault(&state, Route::Prepare, || {
        let mut request: PrepareRequest = body.parse()?;
        let output = request.output(user)?;
        note = output.note();
        confirm(&mut state.lock(), user, request, output)
    });
    // 확인만 한 것은 반출이 아니다. 거절한 시도만 남긴다.
    if let Err(error) = &answer {
        refuse(&mut state.lock(), user, error.code(), note);
    }
    answer
        .map(Json)
        .map_err(|error| error.with_request_id(&request_id))
}

fn refuse(inner: &mut Inner, user: User, code: Code, note: Note) {
    let note = Note {
        code: Some(code.name()),
        ..note
    };
    audit::record(inner, user, audit::Action::Export, outcome_of(code), note);
}

fn output_columns(keys: &[String], access: &Access) -> ApiResult<Vec<Column>> {
    if keys.is_empty() {
        return Err(Code::ExportNoColumns.into());
    }
    let mut columns = Vec::new();
    for key in keys {
        let column = Column::parse(key).ok_or(Code::ExportDenied)?;
        if columns.contains(&column) {
            return Err(Code::QueryInvalid.into());
        }
        columns.push(column);
    }
    access.require_export(&columns)?;
    Ok(columns)
}

fn confirm(
    inner: &mut Inner,
    user: User,
    request: PrepareRequest,
    output: Output,
) -> ApiResult<Value> {
    inner.exports.purge();
    let access = inner.access_of(user);
    access.require_export(&[])?;
    let query = Query::check(request.query, &access)?;
    let columns = output_columns(&request.columns, &access)?;
    // 구간의 이름에 그 열의 값이 드러난다.
    if let Some(cut) = output.cut {
        access.require_export(&[cut.column])?;
    }
    let target = Target::read(request.scope, request.keys, request.excluded_keys)?;
    // `everything`은 화면의 결과와 조건이 다르므로 화면이 본 결과의 식별자와 견줄 수 없다.
    if output.scope != Scope::Everything && request.result_id != result_id(inner, user, &query) {
        return Err(Code::ExportScopeChanged.into());
    }
    let orders = inner.rows_for(&access);
    let matched = target.pick(query.apply(&orders, &access)?, &access);
    if !target.complete(matched.len()) {
        return Err(Code::ExportScopeChanged.into());
    }
    if matched.is_empty() {
        return Err(Code::ExportNoRows.into());
    }
    let rows: Vec<Order> = matched.into_iter().cloned().collect();
    let (sequence, id) = inner.next_id("c");
    let requires = inner.faults.requires.clone();
    let response = json!({
        "confirmationId": id,
        "count": rows.len(),
        "columns": request.columns,
        "requires": requires,
    });
    inner.exports.add_confirmation(
        id,
        Confirmation {
            sequence,
            owner: user,
            query: Arc::new(query),
            target: Arc::new(target),
            columns,
            rows: Arc::new(rows),
            output: Arc::new(output),
            requires,
            created: Instant::now(),
            as_of: SystemTime::now(),
        },
    );
    Ok(response)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct StartRequest {
    request_key: String,
    confirmation_id: String,
    approval: Option<String>,
}

pub async fn start(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let body = Body::read(&headers, bytes)?;
    let request_id = body.request_id.clone();
    let mut note = Note::default();
    let answer = with_fault(&state, Route::Start, || {
        let request: StartRequest = body.parse()?;
        note = noted(&state.lock(), user, &request.confirmation_id);
        // 기존 작업 찾기와 새 작업 등록을 한 잠금 안에서 해 작업이 하나만 생기게 한다.
        let (job_id, new) = register(&mut state.lock(), user, &request)?;
        if new {
            run(&state, job_id.clone());
        }
        let inner = state.lock();
        Ok(inner
            .exports
            .view(&job_id, inner.exports.owned_job(&job_id, user)?))
    });
    if let Err(error) = &answer {
        refuse(&mut state.lock(), user, error.code(), note);
    }
    answer
        .map(Json)
        .map_err(|error| error.with_request_id(&request_id))
}

/// 거절을 남길 때 함께 적을 확인의 내용. 남의 확인이면 비워 둔다.
fn noted(inner: &Inner, user: User, confirmation_id: &str) -> Note {
    inner
        .exports
        .confirmations
        .get(confirmation_id)
        .filter(|confirmation| confirmation.owner == user)
        .map_or_else(Note::default, |confirmation| confirmation.output.note())
}

/// 작업 식별자와 새로 만들었는지를 돌려준다.
fn register(inner: &mut Inner, user: User, request: &StartRequest) -> ApiResult<(String, bool)> {
    inner.exports.purge();
    let access = inner.access_of(user);
    access.require_export(&[])?;
    if request.request_key.is_empty() || request.request_key.len() > REQUEST_KEY_LIMIT {
        return Err(Code::QueryInvalid.into());
    }
    let request_id = (user, request.request_key.clone());
    if let Some(accepted) = inner.exports.requests.get(&request_id) {
        if accepted.confirmation_id != request.confirmation_id
            || accepted.approval != request.approval
        {
            return Err(Code::ExportRequestConflict.into());
        }
        // 작업 기록이 이미 사라졌으면 새로 만들지 않고 없다고 답한다.
        let job = inner.exports.owned_job(&accepted.job_id, user)?;
        access.require_export(&job.columns)?;
        return Ok((accepted.job_id.clone(), false));
    }
    let remembered = inner.exports.requests.values();
    if remembered.filter(|item| item.owner == user).count() >= MAX_REQUESTS_PER_USER {
        return Err(Code::NetworkError.into());
    }
    // 없는 확인과 남의 확인은 만료와 똑같이 답한다.
    let confirmation = inner
        .exports
        .confirmations
        .get(&request.confirmation_id)
        .filter(|confirmation| {
            confirmation.owner == user
                && confirmation.created.elapsed() < inner.exports.confirmation_life
        })
        .ok_or(Code::ExportConfirmationExpired)?;
    access.require_export(&confirmation.columns)?;

    // 확인 뒤에 조건의 열을 볼 수 없게 됐거나 대상이 달라졌으면 다시 확인한다.
    let same = unchanged(
        inner,
        user,
        &confirmation.query,
        &confirmation.target,
        &confirmation.rows,
    );
    if !same {
        return Err(Code::ExportScopeChanged.into());
    }

    let approval_needed = !confirmation.requires.is_empty() || !inner.faults.requires.is_empty();
    if approval_needed && request.approval.as_deref() != Some(APPROVAL) {
        return Err(Code::ExportApprovalRequired.into());
    }
    let columns = confirmation.columns.clone();
    let rows = Arc::clone(&confirmation.rows);
    let query = Arc::clone(&confirmation.query);
    let target = Arc::clone(&confirmation.target);
    let output = Arc::clone(&confirmation.output);
    let as_of = confirmation.as_of;
    // 한도를 넘은 요청 때문에 앞서 만든 파일을 버리지 않는다.
    let charged = charge(inner, user, rows.len())?;
    if let Err(error) = inner.exports.make_room(user) {
        give_back(inner, user, charged);
        return Err(error);
    }
    let (sequence, id) = inner.next_id("j");
    let note = Note {
        count: Some(rows.len()),
        ..output.note()
    };
    audit::record(inner, user, audit::Action::Export, Outcome::Started, note);
    inner.exports.jobs.insert(
        id.clone(),
        Job {
            sequence,
            owner: user,
            query,
            target,
            columns,
            total: rows.len(),
            rows,
            output,
            status: JobStatus::Queued,
            created: SystemTime::now(),
            as_of,
            basis_missed: false,
            done: 0,
            downloads: 0,
            attempt: 0,
            seated: false,
            urgent: 0,
            began: None,
            stopped: false,
            charged,
        },
    );
    inner.exports.requests.insert(
        request_id,
        Accepted {
            owner: user,
            confirmation_id: request.confirmation_id.clone(),
            approval: request.approval.clone(),
            job_id: id.clone(),
            at: Instant::now(),
        },
    );
    Ok((id, true))
}

/// 오늘 쓸 수 있는 행이 남았으면 쓴 것으로 세고 그날을 돌려준다.
fn charge(inner: &mut Inner, user: User, rows: usize) -> ApiResult<Option<(u64, usize)>> {
    let Some(max) = inner.jobs.limits.daily_rows else {
        return Ok(None);
    };
    let day = today();
    let used = inner.jobs.used(user, day);
    if used + rows > max {
        return Err(Code::JobDailyLimit.into());
    }
    inner.jobs.usage.insert(user, (day, used + rows));
    Ok(Some((day, rows)))
}

fn refund(inner: &mut Inner, job_id: &str) {
    if let Some((user, day, rows)) = inner.exports.refund(job_id) {
        give_back(inner, user, Some((day, rows)));
    }
}

fn give_back(inner: &mut Inner, user: User, charged: Option<(u64, usize)>) {
    // 날이 바뀌었으면 어제 쓴 양이라 되돌릴 것이 없다.
    if let Some((day, rows)) = charged
        && let Some((_, used)) = inner.jobs.usage.get_mut(user).filter(|(at, _)| *at == day)
    {
        *used = used.saturating_sub(rows);
    }
}

/// 실행할 때 다시 고른 행 수에 맞춰 쓴 양을 고친다. 한도를 넘으면 거절한다.
fn settle(inner: &mut Inner, job_id: &str, rows: usize) -> ApiResult<()> {
    let Some(job) = inner.exports.jobs.get(job_id) else {
        return Ok(());
    };
    let owner = job.owner;
    if job.charged.is_none_or(|(_, charged)| charged == rows) {
        return Ok(());
    }
    refund(inner, job_id);
    let charged = charge(inner, owner, rows)?;
    if let Some(job) = inner.exports.jobs.get_mut(job_id) {
        job.charged = charged;
    }
    Ok(())
}

/// 자리가 난 만큼 대기열에서 꺼내 만든다. 작업이 들어오거나 끝나거나 멈출 때마다 부른다.
pub fn pump(state: &AppState) {
    let (seated, delay) = {
        let mut inner = state.lock();
        for job_id in inner.exports.dropped() {
            stop(&mut inner, &job_id);
        }
        let limits = inner.jobs.limits.clone();
        let seated: Vec<String> = std::iter::from_fn(|| inner.exports.seat(&limits)).collect();
        (seated, inner.faults.export_delay_ms)
    };
    for job_id in seated {
        let state = state.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(delay / 2)).await;
            let limit = {
                let mut inner = state.lock();
                if let Some(job) = inner.exports.jobs.get_mut(&job_id)
                    && matches!(job.status, JobStatus::Queued)
                {
                    job.status = JobStatus::Running;
                    job.began = Some(Instant::now());
                }
                inner.jobs.limits.timeout
            };
            let rest = Duration::from_millis(delay - delay / 2);
            tokio::time::sleep(limit.map_or(rest, |limit| rest.min(limit))).await;
            generate(&state, &job_id);
            pump(&state);
        });
    }
}

/// 즉시 모드는 바로 만들고, 대기 모드는 `queued → running → done`을 거친다.
pub fn run(state: &AppState, job_id: String) {
    let mode = {
        let inner = state.lock();
        let Limits {
            active, overall, ..
        } = inner.jobs.limits;
        // 동시에 만드는 수를 정했으면 바로 만들지 않고 자리를 얻게 한다.
        if active.is_some() || overall.is_some() {
            ExportMode::Queued
        } else {
            inner.faults.export_mode
        }
    };
    match mode {
        ExportMode::Instant => generate(state, &job_id),
        ExportMode::Queued => {
            pump(state);
        }
    }
}

fn generate(state: &AppState, job_id: &str) {
    let limits = state.lock().jobs.limits.clone();
    let (columns, rows, output) = {
        let mut inner = state.lock();
        let inner = &mut *inner;
        // 초기화로 사라진 작업은 만들지 않는다.
        let Some(job) = inner.exports.jobs.get(job_id) else {
            return;
        };
        let access = inner.access_of(job.owner);
        if matches!(job.status, JobStatus::Cancelling) {
            stop(inner, job_id);
            return;
        }
        // 실행 시점을 기준으로 하거나 요청한 때의 자료를 잃었으면 지금 자료에서 다시 고른다.
        let basis = job.output.basis;
        let lost = basis == Some(Basis::Request) && std::mem::take(&mut inner.faults.lose_snapshot);
        let fresh = basis == Some(Basis::Run) || lost;
        let picked = if fresh {
            pick_now(inner, job)
        } else {
            Ok(Vec::new())
        };
        let failure =
            if access.require_export(&job.columns).is_err() || cut_denied(&access, &job.output) {
                Some(Code::ExportDenied)
            } else if let Err(error) = &picked {
                Some(error.code())
            } else if !fresh && !rows_visible(inner, &job.rows) {
                Some(Code::ExportDenied)
            } else if basis.is_none()
                && !unchanged(inner, job.owner, &job.query, &job.target, &job.rows)
            {
                Some(Code::ExportScopeChanged)
            } else if job.late(&limits) {
                Some(Code::JobTimeout)
            } else if std::mem::take(&mut inner.faults.fail_generation) {
                Some(Code::ExportGenerationFailed)
            } else {
                None
            };
        let failure = match &picked {
            Ok(rows) if failure.is_none() && fresh => settle(inner, job_id, rows.len())
                .err()
                .map(|error| error.code()),
            _ => failure,
        };
        let Some(job) = inner.exports.jobs.get_mut(job_id) else {
            return;
        };
        if let Some(code) = failure {
            job.status = JobStatus::Failed(code);
            job.rows = Arc::default();
            let (owner, note) = (job.owner, job.output.note());
            refund(inner, job_id);
            refuse(inner, owner, code, note);
            return;
        }
        if let Ok(rows) = picked
            && fresh
        {
            job.total = rows.len();
            job.rows = Arc::new(rows);
            job.as_of = SystemTime::now();
            job.basis_missed = lost;
        }
        job.status = JobStatus::Running;
        job.began = job.began.or(Some(Instant::now()));
        (
            job.columns.clone(),
            Arc::clone(&job.rows),
            Arc::clone(&job.output),
        )
    };
    // 파일 생성은 잠금 밖에서 한다.
    let mut plan = output.split.clone();
    let mut sorted = None;
    if let (Some(plan), Some(cut)) = (&mut plan, output.cut) {
        let (rows, parts) = sections(&rows, cut);
        plan.sections = parts;
        plan.overview = output.totals.then(|| Overview {
            name: "합계".into(),
            section: cut.column.title().into(),
            count: "건수".into(),
            total: "전체".into(),
        });
        sorted = Some(rows);
    }
    let rows = sorted.as_deref().unwrap_or(&rows);
    let result = make(
        book(&columns, rows, output.values, output.totals),
        &output.options,
        plan.as_ref(),
        "orders",
        |done| {
            let mut inner = state.lock();
            inner.exports.jobs.get_mut(job_id).is_some_and(|job| {
                job.done = done;
                !matches!(job.status, JobStatus::Cancelling) && !job.late(&limits)
            })
        },
    );
    let mut inner = state.lock();
    let Some(job) = inner.exports.jobs.get_mut(job_id) else {
        return;
    };
    // 마지막 부분을 만드는 사이에 멈추라고 했으면 만든 것도 버린다.
    if matches!(job.status, JobStatus::Cancelling) {
        stop(&mut inner, job_id);
        return;
    }
    let fail = match &result {
        // 마지막 조각을 쓰거나 묶는 사이에 시간이 지났을 수 있다.
        Ok(_) if job.late(&limits) => Some(Code::JobTimeout),
        Ok(Some(file)) if limits.file_bytes.is_some_and(|max| file.bytes.len() > max) => {
            Some(Code::JobFileTooLarge)
        }
        Err(error) => Some(failure_of(error)),
        Ok(_) => None,
    };
    if let Some(code) = fail {
        job.status = JobStatus::Failed(code);
        job.rows = Arc::default();
        let owner = job.owner;
        refund(&mut inner, job_id);
        refuse(&mut inner, owner, code, output.note());
        return;
    }
    match result {
        Ok(Some(file)) => {
            job.status = JobStatus::Done {
                file: Arc::new(file),
                at: Instant::now(),
            };
        }
        _ => stop(&mut inner, job_id),
    }
}

/// 구간의 이름에 드러나는 열을 이제 내보낼 수 없는지.
fn cut_denied(access: &Access, output: &Output) -> bool {
    output
        .cut
        .is_some_and(|cut| access.require_export(&[cut.column]).is_err())
}

fn stop(inner: &mut Inner, job_id: &str) {
    refund(inner, job_id);
    if let Some(job) = inner.exports.jobs.get_mut(job_id) {
        job.status = JobStatus::Cancelled;
        job.rows = Arc::default();
        job.done = 0;
    }
}

/// 지금 자료와 지금 권한으로 대상을 다시 고른다.
fn pick_now(inner: &Inner, job: &Job) -> ApiResult<Vec<Order>> {
    let access = inner.access_of(job.owner);
    let orders = inner.rows_for(&access);
    let matched = job.target.pick(job.query.apply(&orders, &access)?, &access);
    if matches!(&*job.target, Target::Only(keys) | Target::Shown(keys) if keys.len() != matched.len())
    {
        return Err(Code::ExportScopeChanged.into());
    }
    if matched.is_empty() {
        return Err(Code::ExportNoRows.into());
    }
    Ok(matched.into_iter().cloned().collect())
}

/// 끝난 작업을 지금 자료로 다시 만든다. 앞서 확인한 자료는 이미 버렸다.
pub fn again(inner: &mut Inner, user: User, job_id: &str) -> ApiResult<()> {
    let access = inner.access_of(user);
    let job = inner
        .exports
        .owned_job(job_id, user)
        .map_err(|_| Code::JobNotFound)?;
    if !matches!(
        job.status,
        JobStatus::Failed(_) | JobStatus::Cancelled | JobStatus::Expired { .. }
    ) {
        return Err(Code::JobConflict.into());
    }
    access.require_export(&job.columns)?;
    // 승인은 확인한 대상에만 쓴다. 다시 만들 때는 창에서 새로 받는다.
    if !inner.faults.requires.is_empty() {
        return Err(Code::ExportApprovalRequired.into());
    }
    let rows = pick_now(inner, job)?;
    let output = Arc::clone(&job.output);
    let charged = charge(inner, user, rows.len())?;
    let note = Note {
        count: Some(rows.len()),
        ..output.note()
    };
    audit::record(inner, user, audit::Action::Export, Outcome::Started, note);
    if let Some(job) = inner.exports.jobs.get_mut(job_id) {
        job.basis_missed = job.output.basis == Some(Basis::Request);
        job.total = rows.len();
        job.rows = Arc::new(rows);
        job.as_of = SystemTime::now();
        job.created = SystemTime::now();
        job.status = JobStatus::Queued;
        job.done = 0;
        job.downloads = 0;
        job.attempt += 1;
        job.seated = false;
        job.urgent = 0;
        job.began = None;
        job.stopped = false;
        job.charged = charged;
    }
    Ok(())
}

/// 옵션을 바꾸면 풀리는 오류만 그대로 알린다.
fn failure_of(error: &FileError) -> Code {
    match error.code {
        ErrorCode::EncodingInvalid => Code::FileEncodingInvalid,
        ErrorCode::QuoteNeeded => Code::FileQuoteNeeded,
        _ => Code::ExportGenerationFailed,
    }
}

pub async fn status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(job_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    with_fault(&state, Route::Status, || {
        let mut inner = state.lock();
        inner.exports.purge();
        let access = inner.access_of(user);
        access.require_read()?;
        let job = inner.exports.owned_job(&job_id, user)?;
        access.require_export(&job.columns)?;
        Ok(inner.exports.view(&job_id, job))
    })
    .map(Json)
}

pub async fn file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(job_id): Path<String>,
) -> ApiResult<Response> {
    let user = identify(&headers)?;
    let mut note = Note::default();
    let answer = with_fault(&state, Route::File, || {
        let mut inner = state.lock();
        inner.exports.purge();
        let access = inner.access_of(user);
        access.require_read()?;
        let job = inner.exports.owned_job(&job_id, user)?;
        note = job.output.note();
        access.require_export(&job.columns)?;
        // 나눈 기준의 값은 파일과 시트의 이름에 있다.
        if cut_denied(&access, &job.output) {
            return Err(Code::ExportDenied.into());
        }
        // 볼 수 없게 된 열로 고른 파일은 어떤 행이 조건에 맞는지 드러낸다.
        let matched = job.query.apply(&job.rows, &access);
        if matched.map_or(0, |rows| job.target.pick(rows, &access).len()) != job.rows.len() {
            return Err(Code::ExportDenied.into());
        }
        // 만든 뒤에 가린 열이 늘었으면 파일에 원문이 있거나 원문으로 고른 파일이다.
        if access.mask(&job.rows).as_ref() != job.rows.as_slice() {
            return Err(Code::ExportDenied.into());
        }
        // 만료된 작업은 행 사본을 버렸으므로 대상 확인에 걸리지 않고 만료로 답한다.
        if !rows_visible(&inner, &job.rows) {
            return Err(Code::ExportDenied.into());
        }
        let file = match &job.status {
            JobStatus::Done { .. } if job.downloads >= MAX_DOWNLOADS => {
                Err(Code::JobDownloadsUsed.into())
            }
            JobStatus::Done { file, .. } => {
                note.count = Some(job.rows.len());
                Ok(Arc::clone(file))
            }
            JobStatus::Cancelling | JobStatus::Cancelled => Err(Code::JobConflict.into()),
            JobStatus::Expired { .. } => Err(Code::ExportFileExpired.into()),
            JobStatus::Failed(code) => Err((*code).into()),
            // 아직 만드는 중이다. 같은 작업에서 다시 받을 수 있는 코드로 답한다.
            JobStatus::Queued | JobStatus::Running => Err(Code::NetworkError.into()),
        };
        // 횟수를 확인한 잠금 안에서 세야 동시에 받아도 넘지 않는다.
        if file.is_ok()
            && let Some(job) = inner.exports.jobs.get_mut(&job_id)
        {
            job.downloads += 1;
        }
        file
    });
    // 파일을 건넨 때가 반출이다.
    let mut inner = state.lock();
    match &answer {
        Ok(_) => audit::record(&mut inner, user, audit::Action::Export, Outcome::Done, note),
        Err(error) => refuse(&mut inner, user, error.code(), note),
    }
    drop(inner);
    Ok(attachment("orders", &*answer?))
}
