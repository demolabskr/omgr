//! 잠금표. 부여, 연장, 해제와 만료는 서버가 정한다. 만료는 따로 지우지 않고 읽을 때 거른다.

use std::collections::BTreeSet;
use std::time::{Duration, Instant};

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::extract::rejection::BytesRejection;
use axum::http::HeaderMap;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::access::{Access, Action, User, identify};
use crate::error::{ApiResult, Body, Code};
use crate::live::{person, valid_session};
use crate::orders::Column;
use crate::rules::STATUSES;
use crate::state::{AppState, Inner};

const DEFAULT_LIFE: Duration = Duration::from_secs(30);
const TARGET_LIMIT: usize = 1000;
/// 살아 있는 잠금 전체의 한도.
const LOCK_LIMIT: usize = 10_000;

pub struct Lock {
    pub id: String,
    owner: User,
    session: String,
    key: Option<String>,
    column: Option<Column>,
    /// 앱이 정한 범위의 이름.
    name: Option<String>,
    /// 덮는 행. `None`이면 모든 행이다.
    rows: Option<BTreeSet<String>>,
    pub expires: Instant,
}

impl Lock {
    pub fn belongs_to(&self, user: User, session: &str) -> bool {
        self.owner == user && self.session == session
    }

    fn covers(&self, key: &str, column: Option<Column>) -> bool {
        self.rows.as_ref().is_none_or(|rows| rows.contains(key))
            && columns_meet(self.column, column)
    }

    fn overlaps(&self, rows: Option<&BTreeSet<String>>, column: Option<Column>) -> bool {
        let rows_meet = match (&self.rows, rows) {
            (None, None) => true,
            (Some(set), None) => !set.is_empty(),
            (None, Some(set)) => !set.is_empty(),
            (Some(held), Some(wanted)) => !held.is_disjoint(wanted),
        };
        rows_meet && columns_meet(self.column, column)
    }

    /// 이 잠금을 청한 대상.
    fn target(&self) -> Target {
        Target {
            key: self.key.clone(),
            column: self.column.map(|column| column.key().to_owned()),
            name: self.name.clone(),
        }
    }

    fn view(&self, now: Instant) -> Value {
        let left = self.expires.saturating_duration_since(now).as_millis();
        let mut lock =
            json!({ "id": self.id, "ttl": u64::try_from(left).unwrap_or(u64::MAX).max(1) });
        match (&self.rows, &self.name) {
            (Some(rows), Some(name)) => {
                lock["name"] = json!(name);
                lock["keys"] = json!(rows);
            }
            _ => {
                lock["key"] = json!(self.key);
                lock["column"] = json!(self.column);
            }
        }
        lock
    }

    /// 다른 사람에게 보내는 모양.
    pub fn view_for(&self, inner: &Inner, viewer: User, now: Instant) -> Value {
        let mut lock = self.view(now);
        if let Some(by) = holder_of(inner, viewer, self) {
            lock["by"] = by;
        }
        lock
    }

    /// 받는 사람이 볼 수 없는 열의 잠금은 알리지 않는다.
    pub fn visible_to(&self, access: &Access) -> bool {
        self.column.is_none_or(|column| access.can_see(column))
    }
}

/// 접속자의 수만 받는 사용자에게는 누구인지 알리지 않는다.
fn holder_of(inner: &Inner, viewer: User, lock: &Lock) -> Option<Value> {
    person(inner, viewer, lock.owner, &lock.session)
}

fn columns_meet(one: Option<Column>, other: Option<Column>) -> bool {
    one.is_none() || other.is_none() || one == other
}

/// 저장을 보낸 쪽. 세션을 보내지 않았으면 함께 보낸 식별자의 잠금만 자기 것이다.
pub struct Holder {
    pub user: User,
    pub session: Option<String>,
    pub ids: Vec<String>,
}

pub struct Locks {
    held: Vec<Lock>,
    pub life: Duration,
}

impl Default for Locks {
    fn default() -> Self {
        Self {
            held: Vec::new(),
            life: DEFAULT_LIFE,
        }
    }
}

impl Locks {
    pub fn alive(&self, now: Instant) -> impl Iterator<Item = &Lock> {
        self.held.iter().filter(move |lock| lock.expires > now)
    }

    /// 다른 사람의 잠금이 이 행의 열 가운데 하나라도 덮는지. 열이 `None`이면 행 전체다.
    pub fn blocks(&self, holder: &Holder, key: &str, columns: &[Option<Column>]) -> bool {
        self.alive(Instant::now())
            .filter(|lock| match &holder.session {
                Some(session) => !lock.belongs_to(holder.user, session),
                None => lock.owner != holder.user || !holder.ids.contains(&lock.id),
            })
            .any(|lock| columns.iter().any(|column| lock.covers(key, *column)))
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Target {
    #[serde(default)]
    key: Option<String>,
    #[serde(default)]
    column: Option<String>,
    #[serde(default)]
    name: Option<String>,
}

/// 확인을 마친 대상.
struct Wanted {
    target: Target,
    column: Option<Column>,
    rows: Option<BTreeSet<String>>,
}

fn require_lock(access: &Access) -> ApiResult<()> {
    access.require_read()?;
    if access.permissions.edit || access.permissions.delete {
        Ok(())
    } else {
        Err(Code::AccessDenied.into())
    }
}

/// 볼 수 없는 것과 없는 것은 똑같이 `ACCESS_DENIED`로 답해 있는지 드러내지 않는다.
fn resolve(inner: &Inner, access: &Access, target: Target) -> ApiResult<Wanted> {
    if let Some(name) = &target.name {
        let status = name
            .strip_prefix("status:")
            .filter(|status| STATUSES.contains(status))
            .ok_or(Code::QueryInvalid)?;
        if !access.can_change(Column::Status) {
            return Err(Code::AccessDenied.into());
        }
        let rows = inner
            .originals()
            .iter()
            // 고칠 수 없는 행까지 잠가 남을 막지 않는다.
            .filter(|order| order.status == status && !access.denies_row(order, Action::Edit))
            .map(|order| order.key.clone())
            .collect();
        return Ok(Wanted {
            target,
            column: None,
            rows: Some(rows),
        });
    }
    let column = match &target.column {
        Some(key) => Some(
            Column::parse(key)
                .filter(|column| access.can_change(*column))
                .ok_or(Code::AccessDenied)?,
        ),
        None => None,
    };
    let Some(key) = &target.key else {
        // 열 전체의 잠금은 없다.
        if column.is_some() {
            return Err(Code::QueryInvalid.into());
        }
        return Ok(Wanted {
            target,
            column,
            rows: None,
        });
    };
    let order = inner
        .originals()
        .iter()
        .find(|order| order.key == *key)
        .ok_or(Code::AccessDenied)?;
    let editable = access.permissions.edit
        && match column {
            Some(column) => !access.denies_cell(order, column, Action::Edit),
            None => !access.denies_row(order, Action::Edit),
        };
    // 지울 때는 행 전체를 잠근다.
    let deletable =
        column.is_none() && access.permissions.delete && !access.denies_row(order, Action::Delete);
    if !editable && !deletable {
        return Err(Code::AccessDenied.into());
    }
    let rows = Some(BTreeSet::from([key.clone()]));
    Ok(Wanted {
        target,
        column,
        rows,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AcquireRequest {
    #[serde(rename = "requestId")]
    _request_id: Value,
    session: String,
    targets: Vec<Target>,
}

fn acquire_in(inner: &mut Inner, user: User, request: AcquireRequest) -> ApiResult<Value> {
    let access = inner.access_of(user);
    require_lock(&access)?;
    let session = request.session;
    if !valid_session(&session) || request.targets.len() > TARGET_LIMIT {
        return Err(Code::QueryInvalid.into());
    }
    // 일부만 잠기지 않게 모두 확인한 뒤에 잠근다.
    let wanted = request
        .targets
        .into_iter()
        .map(|target| resolve(inner, &access, target))
        .collect::<ApiResult<Vec<_>>>()?;
    let now = Instant::now();
    inner.locks.held.retain(|lock| lock.expires > now);
    if inner.locks.held.len() + wanted.len() > LOCK_LIMIT {
        return Err(Code::ServerBusy.into());
    }
    let expires = now + inner.locks.life;
    let mut locks = Vec::new();
    let mut refused = Vec::new();
    for Wanted {
        target,
        column,
        rows,
    } in wanted
    {
        let other =
            inner.locks.held.iter().find(|lock| {
                !lock.belongs_to(user, &session) && lock.overlaps(rows.as_ref(), column)
            });
        if let Some(other) = other {
            let mut entry = json!({ "target": target });
            if let Some(by) = holder_of(inner, user, other) {
                entry["by"] = by;
            }
            refused.push(entry);
            continue;
        }
        let (_, renamed) = inner.next_id("l");
        let same = inner.locks.held.iter_mut().find(|lock| {
            lock.belongs_to(user, &session)
                && lock.name == target.name
                && (target.name.is_some() || (lock.key == target.key && lock.column == column))
        });
        if let Some(lock) = same {
            // 앞의 청을 놓는 요청이 늦게 와도 새로 준 것까지 놓이지 않게 식별자를 바꾼다.
            lock.id = renamed;
            lock.expires = expires;
            lock.rows = rows;
            locks.push(lock.view(now));
            continue;
        }
        let id = renamed;
        let named = target.name.is_some();
        let lock = Lock {
            id,
            owner: user,
            session: session.clone(),
            key: target.key.filter(|_| !named),
            column,
            name: target.name,
            rows,
            expires,
        };
        locks.push(lock.view(now));
        inner.locks.held.push(lock);
    }
    inner.live.notify();
    Ok(json!({ "locks": locks, "refused": refused }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HeldRequest {
    #[serde(rename = "requestId")]
    _request_id: Value,
    session: String,
    ids: Vec<String>,
}

/// 지금도 가진 것만 연장한다.
fn renew_in(inner: &mut Inner, user: User, request: HeldRequest) -> ApiResult<Value> {
    require_lock(&inner.access_of(user))?;
    let now = Instant::now();
    let ids: BTreeSet<&String> = request.ids.iter().collect();
    let expires = now + inner.locks.life;
    // 그 사이에 고칠 권한을 잃은 잠금은 이어 가지 않고 놓는다.
    let access = inner.access_of(user);
    let lost: BTreeSet<String> = inner
        .locks
        .alive(now)
        .filter(|lock| lock.belongs_to(user, &request.session) && ids.contains(&lock.id))
        .filter(|lock| resolve(inner, &access, lock.target()).is_err())
        .map(|lock| lock.id.clone())
        .collect();
    inner.locks.held.retain(|lock| !lost.contains(&lock.id));
    let locks: Vec<Value> = inner
        .locks
        .held
        .iter_mut()
        .filter(|lock| {
            lock.expires > now && lock.belongs_to(user, &request.session) && ids.contains(&lock.id)
        })
        .map(|lock| {
            lock.expires = expires;
            lock.view(now)
        })
        .collect();
    inner.live.notify();
    Ok(json!({ "locks": locks }))
}

/// 편집 권한을 잃은 뒤에도 자기 잠금은 놓을 수 있다.
fn release_in(inner: &mut Inner, user: User, request: HeldRequest) -> ApiResult<Value> {
    let ids: BTreeSet<String> = request.ids.into_iter().collect();
    inner
        .locks
        .held
        .retain(|lock| !(lock.belongs_to(user, &request.session) && ids.contains(&lock.id)));
    inner.live.notify();
    Ok(json!({}))
}

fn handle<T: serde::de::DeserializeOwned>(
    state: &AppState,
    headers: &HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
    work: fn(&mut Inner, User, T) -> ApiResult<Value>,
) -> ApiResult<Json<Value>> {
    let user = identify(headers)?;
    let body = Body::read(headers, bytes)?;
    let request_id = body.request_id.clone();
    body.parse()
        .and_then(|request| work(&mut state.lock(), user, request))
        .map(Json)
        .map_err(|error| error.with_request_id(&request_id))
}

pub async fn acquire(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    handle(&state, &headers, bytes, acquire_in)
}

pub async fn renew(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    handle(&state, &headers, bytes, renew_in)
}

pub async fn release(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    handle(&state, &headers, bytes, release_in)
}
