//! 작업 목록. 실제로 만드는 내보내기와, 오래 걸리는 작업을 흉내 낸 것을 함께 보인다.
//!
//! 별도의 작업 서버가 없으므로 흉내 낸 작업은 시작한 뒤 흐른 시간으로 상태를 정한다.

use std::collections::{BTreeMap, HashMap};
use std::time::{Duration, Instant, SystemTime};

use axum::Json;
use axum::body::Bytes;
use axum::extract::rejection::{BytesRejection, QueryRejection};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, header};
use axum::response::{IntoResponse, Response};
use omgr_file::{Format, OutBook, OutColumn, OutSheet, SplitPlan, Value as Cell, WriteOptions};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::access::{ADMIN, Access, User, identify};
use crate::audit::stamp;
use crate::error::{ApiResult, Body, Code};
use crate::exports;
use crate::files::{Made, attachment, make};
use crate::state::{AppState, Inner};

const MAX_PER_USER: usize = 30;
const PAGE_LIMIT: usize = 50;
const REQUEST_KEY_LIMIT: usize = 200;
const MAX_KEYS_PER_USER: usize = 500;
pub const MAX_DOWNLOADS: u32 = 10;
/// 흉내 낸 내보내기의 행 수와 한 파일에 넣는 행 수.
const EXPORT_ROWS: usize = 12_000;
const EXPORT_SPLIT: usize = 5_000;
const IMPORT_ROWS: usize = 1_000;
const REFUSED_ROWS: usize = 3;

/// 흉내 낼 작업의 끝.
#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Script {
    /// 파일 세 개를 ZIP으로 묶는다.
    Export,
    /// 1,000행 가운데 3행을 뺀다.
    Import,
    /// 처음에는 실패하고 다시 하면 된다.
    Fail,
    /// 만든 파일을 바로 만료시킨다.
    Expire,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Prioritize,
    Cancel,
    Retry,
    Regenerate,
}

struct Simulated {
    sequence: u64,
    owner: User,
    script: Script,
    began: Instant,
    created: SystemTime,
    duration: Duration,
    /// 시작하고 나서 취소를 청할 때까지의 시간.
    stopped: Option<Duration>,
    attempt: u32,
    downloads: u32,
}

/// 서버가 지키는 한도. 정하지 않은 것은 막지 않는다. 흉내 낸 작업은 세지 않는다.
#[derive(Clone, Default)]
pub struct Limits {
    /// 한 사용자가 동시에 만드는 수.
    pub active: Option<usize>,
    /// 모든 사용자가 동시에 만드는 수.
    pub overall: Option<usize>,
    pub timeout: Option<Duration>,
    pub file_bytes: Option<usize>,
    pub daily_rows: Option<usize>,
}

/// 한국 시각으로 센 날.
pub fn today() -> u64 {
    let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH);
    now.map_or(0, |now| (now.as_secs() + 9 * 3600) / 86_400)
}

/// 지금 상태와 처리한 건수.
struct Now {
    status: &'static str,
    done: Option<usize>,
    progress: Option<f64>,
}

impl Now {
    const fn only(status: &'static str) -> Self {
        Self {
            status,
            done: None,
            progress: None,
        }
    }
}

impl Simulated {
    const fn is_export(&self) -> bool {
        !matches!(self.script, Script::Import)
    }

    const fn total(&self) -> usize {
        match (self.script, self.attempt) {
            (Script::Import, 0) => IMPORT_ROWS,
            // 다시 하면 뺀 행만 처리한다.
            (Script::Import, _) => REFUSED_ROWS,
            _ => EXPORT_ROWS,
        }
    }

    fn now(&self) -> Now {
        let elapsed = self.began.elapsed();
        if let Some(stopped) = self.stopped {
            // 하던 부분을 마쳐야 멈춘다.
            return Now::only(if elapsed < stopped + self.duration / 10 {
                "cancelling"
            } else {
                "cancelled"
            });
        }
        let part = elapsed.as_secs_f64() / self.duration.as_secs_f64().max(f64::MIN_POSITIVE);
        if part >= 1.0 {
            let over = elapsed > self.duration + exports::KEEP;
            return Now::only(match (self.script, self.attempt) {
                (Script::Import, 0) => "partial",
                (Script::Fail, 0) => "failed",
                (Script::Expire, 0) => "expired",
                _ if over && self.is_export() => "expired",
                _ => "done",
            });
        }
        if part < 0.1 {
            return Now::only("queued");
        }
        if part < 0.2 {
            return Now::only("preparing");
        }
        if part < 0.8 {
            let progress = (part - 0.2) / 0.6;
            return Now {
                status: "running",
                // 100건씩 처리한 것으로 센다.
                done: Some((self.total() as f64 * progress / 100.0) as usize * 100),
                progress: Some(progress),
            };
        }
        // 묶는 동안은 얼마나 했는지 알 수 없다.
        Now::only(match (self.is_export(), part < 0.9) {
            (true, true) => "writing",
            (true, false) => "zipping",
            (false, _) => "running",
        })
    }

    fn active(&self) -> bool {
        matches!(
            self.now().status,
            "queued" | "preparing" | "running" | "writing" | "zipping" | "cancelling"
        )
    }

    fn view(&self, job_id: &str) -> Value {
        let Now {
            status,
            done,
            progress,
        } = self.now();
        let mut job = json!({
            "jobId": job_id,
            "kind": if self.is_export() { "export" } else { "import" },
            "title": match self.script {
                Script::Export => "월말 주문 전체",
                Script::Import => "거래처 주문 묶음",
                Script::Fail => "분기 주문 대장",
                Script::Expire => "지난달 주문",
            },
            "status": status,
            "createdAt": stamp(self.created),
            "total": self.total(),
            "attempt": self.attempt,
        });
        if let Some(done) = done {
            job["done"] = done.into();
        }
        if let Some(progress) = progress {
            job["progress"] = progress.into();
            let left = self.duration.saturating_sub(self.began.elapsed());
            job["remaining"] = left.as_secs().into();
        }
        match status {
            "queued" => job["position"] = 1.into(),
            "partial" => {
                job["applied"] = (IMPORT_ROWS - REFUSED_ROWS).into();
                job["excluded"] = REFUSED_ROWS.into();
            }
            "failed" => job["code"] = json!(Code::ExportGenerationFailed),
            "done" if !self.is_export() => job["applied"] = self.total().into(),
            "done" => {
                job["expiresAt"] = stamp(self.created + self.duration + exports::KEEP).into();
                job["downloads"] = json!({ "used": self.downloads, "max": MAX_DOWNLOADS });
            }
            _ => {}
        }
        job
    }
}

/// 흉내 낸 작업과 이미 처리한 요청 키.
#[derive(Default)]
pub struct Jobs {
    simulated: BTreeMap<String, Simulated>,
    /// 처리한 순서와 함께 둔다. 많아지면 오래된 것부터 잊는다.
    keys: HashMap<(User, String), (u64, Action, String)>,
    pub limits: Limits,
    /// 사용자마다 마지막으로 만든 날과 그날 쓴 행 수.
    pub usage: HashMap<User, (u64, usize)>,
}

impl Jobs {
    pub fn used(&self, user: User, day: u64) -> usize {
        self.usage
            .get(user)
            .filter(|(at, _)| *at == day)
            .map_or(0, |(_, rows)| *rows)
    }

    fn owned(&self, job_id: &str, user: User) -> Option<&Simulated> {
        self.simulated.get(job_id).filter(|job| job.owner == user)
    }

    fn remember(&mut self, sequence: u64, user: User, key: String, action: Action, job_id: String) {
        let owned = || self.keys.iter().filter(|((owner, _), _)| *owner == user);
        if owned().count() >= MAX_KEYS_PER_USER
            && let Some(oldest) = owned()
                .min_by_key(|(_, (sequence, ..))| *sequence)
                .map(|(key, _)| key.clone())
        {
            self.keys.remove(&oldest);
        }
        self.keys.insert((user, key), (sequence, action, job_id));
    }
}

/// 볼 수 있는 작업인지. 권한이 없는 작업은 목록에서 빼고 없는 작업과 똑같이 답한다.
fn visible(access: &Access, job: &Simulated) -> bool {
    if job.is_export() {
        access.require_export(&[]).is_ok()
    } else {
        access.require_import([]).is_ok()
    }
}

fn view(inner: &Inner, user: User, access: &Access, job_id: &str) -> Option<Value> {
    match inner.jobs.owned(job_id, user) {
        Some(job) => visible(access, job).then(|| job.view(job_id)),
        None => inner.exports.job_view(job_id, user, access),
    }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Whose {
    #[default]
    Mine,
    All,
}

/// `states`와 `kinds`는 쉼표로 잇는다.
#[derive(Deserialize)]
pub struct Page {
    cursor: Option<u64>,
    limit: Option<usize>,
    #[serde(default)]
    search: String,
    states: Option<String>,
    kinds: Option<String>,
    #[serde(default)]
    scope: Whose,
}

impl Page {
    fn fits(&self, job: &Value) -> bool {
        let among = |wanted: &Option<String>, name: &str| {
            wanted.as_deref().is_none_or(|wanted| {
                let value = job[name].as_str().unwrap_or_default();
                wanted.split(',').any(|one| one == value)
            })
        };
        among(&self.states, "status")
            && among(&self.kinds, "kind")
            && ["title", "owner"].into_iter().any(|name| {
                let text = job[name].as_str().unwrap_or_default().to_lowercase();
                text.contains(&self.search.trim().to_lowercase())
            })
    }
}

/// 정한 한도와 쓴 양. 정하지 않은 것은 넣지 않는다.
fn limits(inner: &Inner, user: User) -> Value {
    let Limits {
        active, daily_rows, ..
    } = inner.jobs.limits;
    let mut limits = json!({});
    if let Some(max) = active {
        limits["active"] = json!({ "used": inner.exports.seated(Some(user)), "max": max });
    }
    if let Some(max) = daily_rows {
        limits["rows"] = json!({ "used": inner.jobs.used(user, today()), "max": max });
    }
    limits
}

/// 새것부터 준다. `cursor`는 앞 쪽에서 마지막으로 준 작업의 순번이다.
pub async fn list(
    State(state): State<AppState>,
    headers: HeaderMap,
    page: Result<Query<Page>, QueryRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let Query(page) = page.map_err(|_| Code::QueryInvalid)?;
    let all = matches!(page.scope, Whose::All);
    if all && user != ADMIN {
        return Err(Code::AccessDenied.into());
    }
    let limit = page.limit.unwrap_or(20).clamp(1, PAGE_LIMIT);
    let mut inner = state.lock();
    inner.exports.purge();
    let access = inner.access_of(user);
    access.require_read()?;
    let mut jobs: Vec<(u64, Value)> = inner
        .jobs
        .simulated
        .iter()
        .filter(|(_, job)| job.owner == user && visible(&access, job))
        .map(|(job_id, job)| (job.sequence, job.view(job_id)))
        .chain(inner.exports.job_views(user, &access, all))
        .filter(|(sequence, job)| {
            page.cursor.is_none_or(|cursor| *sequence < cursor) && page.fits(job)
        })
        .collect();
    jobs.sort_by_key(|(sequence, _)| std::cmp::Reverse(*sequence));
    let more = jobs.len() > limit;
    jobs.truncate(limit);
    let next = jobs.last().filter(|_| more).map(|(at, _)| at.to_string());
    let jobs: Vec<Value> = jobs.into_iter().map(|(_, job)| job).collect();
    Ok(Json(
        json!({ "jobs": jobs, "next": next, "limits": limits(&inner, user) }),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StatusRequest {
    job_ids: Vec<String>,
}

/// 물은 작업 가운데 볼 수 있는 것만 답한다.
pub async fn status(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let request: StatusRequest = Body::read(&headers, bytes)?.parse()?;
    if request.job_ids.len() > MAX_PER_USER * 2 {
        return Err(Code::QueryInvalid.into());
    }
    let mut inner = state.lock();
    inner.exports.purge();
    let access = inner.access_of(user);
    access.require_read()?;
    let jobs: Vec<Value> = request
        .job_ids
        .iter()
        .filter_map(|job_id| view(&inner, user, &access, job_id))
        .collect();
    Ok(Json(json!({ "jobs": jobs })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActionRequest {
    request_key: String,
}

pub async fn act(
    State(state): State<AppState>,
    headers: HeaderMap,
    path: Path<(String, Action)>,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let Path((job_id, action)) = path;
    let user = identify(&headers)?;
    let request: ActionRequest = Body::read(&headers, bytes)?.parse()?;
    let key = request.request_key;
    if key.is_empty() || key.len() > REQUEST_KEY_LIMIT {
        return Err(Code::QueryInvalid.into());
    }
    let started = {
        let mut inner = state.lock();
        inner.exports.purge();
        let access = inner.access_of(user);
        access.require_read()?;
        if view(&inner, user, &access, &job_id).is_none() {
            return Err(Code::JobNotFound.into());
        }
        match inner.jobs.keys.get(&(user, key.clone())) {
            // 답을 잃고 다시 보낸 요청이다. 두 번 하지 않고 지금 상태를 돌려준다.
            Some((_, done, same)) if *done == action && *same == job_id => false,
            Some(_) => return Err(Code::JobConflict.into()),
            None => {
                let started = perform(&mut inner, user, &job_id, action)?;
                let (sequence, _) = inner.next_id("k");
                inner
                    .jobs
                    .remember(sequence, user, key, action, job_id.clone());
                started
            }
        }
    };
    if started {
        exports::run(&state, job_id.clone());
    } else if action == Action::Cancel {
        // 기다리던 작업이면 바로 끝난다.
        exports::pump(&state);
    }
    let inner = state.lock();
    view(&inner, user, &inner.access_of(user), &job_id)
        .map(Json)
        .ok_or_else(|| Code::JobNotFound.into())
}

/// 실제 내보내기를 다시 시작해야 하면 참이다.
fn perform(inner: &mut Inner, user: User, job_id: &str, action: Action) -> ApiResult<bool> {
    let Some(job) = inner.jobs.simulated.get_mut(job_id) else {
        return match action {
            Action::Cancel => inner.exports.cancel(job_id, user).map(|()| false),
            Action::Prioritize if user == ADMIN => inner.exports.hasten(job_id).map(|()| false),
            Action::Prioritize => Err(Code::AccessDenied.into()),
            Action::Retry | Action::Regenerate => {
                exports::again(inner, user, job_id).map(|()| true)
            }
        };
    };
    let status = job.now().status;
    match action {
        Action::Cancel if job.active() => {
            job.stopped = job.stopped.or(Some(job.began.elapsed()));
        }
        Action::Retry if matches!(status, "failed" | "partial") => job.restart(),
        Action::Regenerate if job.is_export() && matches!(status, "expired" | "cancelled") => {
            job.restart();
        }
        _ => return Err(Code::JobConflict.into()),
    }
    Ok(false)
}

impl Simulated {
    fn restart(&mut self) {
        self.began = Instant::now();
        self.created = SystemTime::now();
        self.stopped = None;
        self.downloads = 0;
        self.attempt += 1;
    }
}

pub async fn file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(job_id): Path<String>,
) -> ApiResult<Response> {
    let user = identify(&headers)?;
    let simulated = state.lock().jobs.owned(&job_id, user).is_some();
    if !simulated {
        return exports::file(State(state), headers, Path(job_id)).await;
    }
    {
        let mut inner = state.lock();
        let access = inner.access_of(user);
        access.require_read()?;
        access.require_export(&[])?;
        let job = inner
            .jobs
            .simulated
            .get_mut(&job_id)
            .ok_or(Code::JobNotFound)?;
        match job.now().status {
            "done" if job.is_export() => {}
            "expired" => return Err(Code::ExportFileExpired.into()),
            _ => return Err(Code::JobConflict.into()),
        }
        if job.downloads >= MAX_DOWNLOADS {
            return Err(Code::JobDownloadsUsed.into());
        }
        job.downloads += 1;
    }
    let made = virtual_file()?;
    Ok(attachment("month", &made))
}

fn column(key: &str, title: &str, identifier: bool) -> OutColumn {
    OutColumn {
        key: key.into(),
        title: title.into(),
        identifier,
        ..OutColumn::default()
    }
}

fn virtual_file() -> ApiResult<Made> {
    let rows = (1..=EXPORT_ROWS)
        .map(|at| {
            vec![
                Cell::text(&format!("M{at:05}")),
                Cell::Number((at % 9 + 1) as f64),
            ]
        })
        .collect();
    let sheet = OutSheet {
        name: "주문".into(),
        columns: vec![
            column("code", "주문 코드", true),
            column("quantity", "수량", false),
        ],
        rows,
        ..OutSheet::default()
    };
    let options = WriteOptions {
        format: Format::Csv,
        ..WriteOptions::default()
    };
    let plan = SplitPlan {
        rows: Some(EXPORT_SPLIT),
        ..SplitPlan::default()
    };
    let book = OutBook {
        sheets: vec![sheet],
    };
    make(book, &options, Some(&plan), "month", |_| true)
        .ok()
        .flatten()
        .ok_or_else(|| Code::ExportGenerationFailed.into())
}

/// 뺀 행의 번호와 까닭. 셀 값은 없다.
pub async fn errors(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(job_id): Path<String>,
) -> ApiResult<Response> {
    let user = identify(&headers)?;
    let inner = state.lock();
    let access = inner.access_of(user);
    access.require_read()?;
    let job = inner
        .jobs
        .owned(&job_id, user)
        .filter(|job| visible(&access, job))
        .ok_or(Code::JobNotFound)?;
    if job.now().status != "partial" {
        return Err(Code::JobConflict.into());
    }
    let text = "\u{feff}행,까닭\r\n12,수량이 숫자가 아닙니다.\r\n340,주문 코드가 없습니다.\r\n871,주문일이 날짜가 아닙니다.\r\n";
    Ok((
        [
            (header::CONTENT_TYPE, "text/csv"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"errors.csv\"",
            ),
        ],
        text,
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DemoJobs {
    scripts: Vec<Script>,
    duration_ms: u64,
}

/// 오래 걸리는 작업을 흉내 낸다. 시험과 예제 화면에서만 쓴다.
pub async fn demo(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let request: DemoJobs = Body::read(&headers, bytes)?.parse()?;
    if request.scripts.len() > 10 || request.duration_ms > 600_000 {
        return Err(Code::QueryInvalid.into());
    }
    let mut inner = state.lock();
    let access = inner.access_of(user);
    access.require_read()?;
    let mut jobs = Vec::new();
    for script in request.scripts {
        let owned = || {
            inner
                .jobs
                .simulated
                .iter()
                .filter(|(_, job)| job.owner == user)
        };
        if owned().count() >= MAX_PER_USER
            && let Some(oldest) = owned()
                .min_by_key(|(_, job)| job.sequence)
                .map(|(job_id, _)| job_id.clone())
        {
            inner.jobs.simulated.remove(&oldest);
        }
        let (sequence, job_id) = inner.next_id("s");
        let job = Simulated {
            sequence,
            owner: user,
            script,
            began: Instant::now(),
            created: SystemTime::now(),
            duration: Duration::from_millis(request.duration_ms),
            stopped: None,
            attempt: 0,
            downloads: 0,
        };
        if !visible(&access, &job) {
            return Err(Code::AccessDenied.into());
        }
        jobs.push(job.view(&job_id));
        inner.jobs.simulated.insert(job_id, job);
    }
    Ok(Json(json!({ "jobs": jobs })))
}
