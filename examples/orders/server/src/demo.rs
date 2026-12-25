//! 시험용 상태 변경(`POST /api/demo`)과 결함 주입.

use std::collections::{BTreeSet, HashMap};
use std::ops::RangeInclusive;
use std::time::Duration;

use axum::Json;
use axum::body::Bytes;
use axum::extract::rejection::{BytesRejection, QueryRejection};
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::access::{RowRule, user_named};
use crate::error::{ApiResult, Body, Code};
use crate::jobs::Limits;
use crate::orders::Column;
use crate::reveal::SECONDS;
use crate::state::{AppState, Inner};
use crate::views::GROUPS;

const MAX_DELAY_MS: u64 = 60_000;
const LOCK_SECONDS: RangeInclusive<f64> = 0.2..=600.0;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Route {
    Query,
    Prepare,
    Start,
    Status,
    File,
    Save,
    Import,
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportMode {
    #[default]
    Instant,
    Queued,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Requirement {
    Approval,
    Reason,
}

#[derive(Clone, Copy)]
struct Fault {
    code: Code,
    after_work: bool,
    times: u32,
    skip: u32,
}

pub struct Faults {
    next: HashMap<Route, Fault>,
    pub export_mode: ExportMode,
    pub export_delay_ms: u64,
    pub fail_generation: bool,
    /// 요청한 때의 자료를 버려 실행한 때의 자료를 쓰게 한다.
    pub lose_snapshot: bool,
    pub requires: Vec<Requirement>,
    pub delay_next_query: Option<u64>,
    pub delay_next_save: Option<u64>,
}

impl Default for Faults {
    fn default() -> Self {
        Self {
            next: HashMap::new(),
            export_mode: ExportMode::Instant,
            export_delay_ms: 1000,
            fail_generation: false,
            lose_snapshot: false,
            requires: Vec::new(),
            delay_next_query: None,
            delay_next_save: None,
        }
    }
}

impl Faults {
    /// 예약한 횟수만큼만 돌려준다.
    fn take(&mut self, route: Route) -> Option<Fault> {
        let fault = self.next.get_mut(&route)?;
        if fault.skip > 0 {
            fault.skip -= 1;
            return None;
        }
        let taken = *fault;
        fault.times = fault.times.saturating_sub(1);
        if fault.times == 0 {
            self.next.remove(&route);
        }
        Some(taken)
    }
}

/// 예약한 결함이 있으면 적용한다. `afterWork`는 처리를 마치고 응답만 잃는다.
pub fn with_fault<T>(
    state: &AppState,
    route: Route,
    work: impl FnOnce() -> ApiResult<T>,
) -> ApiResult<T> {
    let fault = state.lock().faults.take(route);
    match fault {
        None => work(),
        Some(fault) if fault.after_work => {
            // 처리 결과와 관계없이 응답은 통신 오류가 된다.
            let _lost = work();
            Err(Code::NetworkError.into())
        }
        Some(fault) => Err(fault.code.into()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FailNext {
    route: Route,
    code: Option<Code>,
    #[serde(default)]
    after_work: bool,
    /// 잇달아 실패할 횟수. 기본은 한 번이다.
    #[serde(default = "once")]
    times: u32,
    /// 실패하기 전에 그대로 처리할 횟수.
    #[serde(default)]
    skip: u32,
}

const fn once() -> u32 {
    1
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PermissionChange {
    user: String,
    read: Option<bool>,
    detail: Option<bool>,
    copy: Option<bool>,
    export: Option<bool>,
    search: Option<bool>,
    sort: Option<bool>,
    filter: Option<bool>,
    share: Option<bool>,
    reveal: Option<bool>,
    import: Option<bool>,
    create: Option<bool>,
    edit: Option<bool>,
    delete: Option<bool>,
    print: Option<bool>,
    hidden: Option<Vec<Column>>,
    /// 원문 대신 가린 값을 보낼 열. `contact`와 `buyer`만 된다.
    masked: Option<Vec<Column>>,
}

/// 사용자의 행별 판정을 바꾼다. 빈 목록이면 판정을 보내지 않는다.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RowAccessChange {
    user: String,
    rules: Vec<RowRule>,
}

/// 사용자가 속한 그룹을 바꾼다. 빈 목록이면 모든 그룹에서 뺀다.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GroupChange {
    user: String,
    groups: BTreeSet<String>,
}

/// 저장한 공통 보기를 메뉴의 공통 기본값으로 정한다. `id`가 `null`이면 푼다.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CommonDefault {
    menu: String,
    id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DemoRequest {
    #[serde(default)]
    reset: bool,
    #[serde(default)]
    swap: bool,
    empty: Option<bool>,
    permissions: Option<PermissionChange>,
    row_access: Option<RowAccessChange>,
    reveal_seconds: Option<u32>,
    reveal_proof: Option<bool>,
    group: Option<GroupChange>,
    common_default: Option<CommonDefault>,
    export_mode: Option<ExportMode>,
    export_delay_ms: Option<u64>,
    fail_next: Option<FailNext>,
    #[serde(default)]
    fail_generation: bool,
    lose_snapshot: Option<bool>,
    #[serde(default)]
    expire_files: bool,
    requires: Option<Vec<Requirement>>,
    delay_next_query_ms: Option<u64>,
    delay_next_save_ms: Option<u64>,
    /// 새로 주거나 연장하는 잠금의 수명.
    lock_seconds: Option<f64>,
    #[serde(default)]
    drop_live: bool,
    live_down: Option<bool>,
    #[serde(default)]
    forget_live: bool,
    limits: Option<LimitChange>,
}

/// 작업의 한도를 통째로 바꾼다. 적지 않은 한도는 푼다.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LimitChange {
    active: Option<usize>,
    overall: Option<usize>,
    timeout_ms: Option<u64>,
    file_bytes: Option<usize>,
    daily_rows: Option<usize>,
}

/// 사용자 구분 없이 받는 시험용 경로다. 본문 형식 검사로 다른 사이트의 요청을 막는다.
pub async fn demo(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let request: DemoRequest = Body::read(&headers, bytes)?.parse()?;
    apply(&mut state.lock(), request)?;
    Ok(Json(json!({})))
}

#[derive(Deserialize)]
pub struct Target {
    user: String,
}

/// 화면이 지금 설정을 그대로 보여 줄 수 있게 한 사용자의 상태를 돌려준다.
pub async fn read(
    State(state): State<AppState>,
    target: Result<Query<Target>, QueryRejection>,
) -> ApiResult<Json<Value>> {
    let Query(Target { user }) = target.map_err(|_| Code::QueryInvalid)?;
    let user = user_named(&user).ok_or(Code::QueryInvalid)?;
    let inner = state.lock();
    let access = inner.access_of(user);
    Ok(Json(json!({
        "permissions": access.permissions,
        "hidden": access.hidden,
        "masked": access.masked,
        "rowAccess": access.rows,
        "revealSeconds": inner.reveals.seconds,
        "revealProof": inner.reveals.needs_proof,
        "lockSeconds": inner.locks.life.as_secs_f64(),
        "liveDown": inner.live.down,
    })))
}

fn apply(inner: &mut Inner, request: DemoRequest) -> ApiResult<()> {
    // 일부만 적용되지 않게 먼저 검사한다.
    let user = match &request.permissions {
        Some(change) => {
            let mut masked = change.masked.iter().flatten();
            if !masked.all(|column| column.mask_rule().is_some()) {
                return Err(Code::QueryInvalid.into());
            }
            Some(user_named(&change.user).ok_or(Code::QueryInvalid)?)
        }
        None => None,
    };
    let judged = match &request.row_access {
        Some(change) => Some(user_named(&change.user).ok_or(Code::QueryInvalid)?),
        None => None,
    };
    if request
        .reveal_seconds
        .is_some_and(|seconds| !SECONDS.contains(&seconds))
    {
        return Err(Code::QueryInvalid.into());
    }
    let member = match &request.group {
        Some(change)
            if change
                .groups
                .iter()
                .all(|group| GROUPS.contains(&group.as_str())) =>
        {
            Some(user_named(&change.user).ok_or(Code::QueryInvalid)?)
        }
        Some(_) => return Err(Code::QueryInvalid.into()),
        None => None,
    };
    if request
        .lock_seconds
        .is_some_and(|seconds| !LOCK_SECONDS.contains(&seconds))
    {
        return Err(Code::QueryInvalid.into());
    }
    // 초기화를 함께 보내면 먼저 처리한다.
    if request.reset {
        inner.reset();
    }
    if let Some(change) = request.common_default
        && !inner.views.set_common_default(&change.menu, change.id)
    {
        return Err(Code::QueryInvalid.into());
    }
    if let (Some(change), Some(user)) = (request.group, member) {
        inner.views.members.insert(user, change.groups);
    }
    if request.swap {
        // 2번과 136번의 분류를 맞바꾼다.
        if let Ok([first, second]) = inner.orders.get_disjoint_mut([1, 135]) {
            std::mem::swap(&mut first.category, &mut second.category);
            first.version += 1;
            second.version += 1;
            inner.version += 1;
            inner.publish_reset();
        }
    }
    if let Some(empty) = request.empty {
        inner.empty = empty;
        inner.version += 1;
        inner.publish_reset();
    }
    if let (Some(change), Some(user)) = (request.permissions, user)
        && let Some(access) = inner.access.get_mut(user)
    {
        let permissions = &mut access.permissions;
        for (allowed, wanted) in [
            (&mut permissions.read, change.read),
            (&mut permissions.detail, change.detail),
            (&mut permissions.copy, change.copy),
            (&mut permissions.export, change.export),
            (&mut permissions.search, change.search),
            (&mut permissions.sort, change.sort),
            (&mut permissions.filter, change.filter),
            (&mut permissions.share, change.share),
            (&mut permissions.reveal, change.reveal),
            (&mut permissions.import, change.import),
            (&mut permissions.create, change.create),
            (&mut permissions.edit, change.edit),
            (&mut permissions.delete, change.delete),
            (&mut permissions.print, change.print),
        ] {
            *allowed = wanted.unwrap_or(*allowed);
        }
        if let Some(hidden) = change.hidden {
            access.hidden = BTreeSet::from_iter(hidden);
        }
        if let Some(masked) = change.masked {
            access.masked = BTreeSet::from_iter(masked);
        }
        inner.live.access_changed(user);
    }
    if let (Some(change), Some(user)) = (request.row_access, judged)
        && let Some(access) = inner.access.get_mut(user)
    {
        access.rows = change.rules;
        inner.live.access_changed(user);
    }
    if let Some(limits) = request.limits {
        inner.jobs.limits = Limits {
            active: limits.active,
            overall: limits.overall,
            timeout: limits.timeout_ms.map(Duration::from_millis),
            file_bytes: limits.file_bytes,
            daily_rows: limits.daily_rows,
        };
    }
    let reveals = &mut inner.reveals;
    reveals.seconds = request.reveal_seconds.unwrap_or(reveals.seconds);
    reveals.needs_proof = request.reveal_proof.unwrap_or(reveals.needs_proof);
    let faults = &mut inner.faults;
    if let Some(mode) = request.export_mode {
        faults.export_mode = mode;
    }
    if let Some(delay) = request.export_delay_ms {
        faults.export_delay_ms = delay.min(MAX_DELAY_MS);
    }
    if let Some(fail) = request.fail_next {
        let fault = Fault {
            code: fail.code.unwrap_or(Code::NetworkError),
            after_work: fail.after_work,
            times: fail.times,
            skip: fail.skip,
        };
        faults.next.insert(fail.route, fault);
    }
    faults.fail_generation |= request.fail_generation;
    faults.lose_snapshot = request.lose_snapshot.unwrap_or(faults.lose_snapshot);
    if let Some(requires) = request.requires {
        faults.requires = requires;
    }
    if let Some(delay) = request.delay_next_query_ms {
        faults.delay_next_query = Some(delay.min(MAX_DELAY_MS));
    }
    if let Some(delay) = request.delay_next_save_ms {
        faults.delay_next_save = Some(delay.min(MAX_DELAY_MS));
    }
    if request.expire_files {
        inner.exports.expire_files();
    }
    if let Some(seconds) = request.lock_seconds {
        inner.locks.life = Duration::from_secs_f64(seconds);
    }
    inner.live.down = request.live_down.unwrap_or(inner.live.down);
    if request.forget_live {
        inner.live.forget();
    }
    if request.drop_live {
        inner.live.drop_connections();
    }
    Ok(())
}
