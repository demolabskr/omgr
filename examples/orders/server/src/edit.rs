//! 셀 저장, 주문 코드 확인과 다른 사용자의 수정 흉내(`POST /api/demo/edit`).
//!
//! 화면이 보낸 판정은 믿지 않는다. 권한, 판과 업무 규칙을 요청마다 다시 확인한다.

use std::collections::{HashSet, VecDeque};
use std::time::Duration;

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::extract::rejection::BytesRejection;
use axum::http::HeaderMap;
use omgr_file::CellCode;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::access::{Access, Action, User, identify};
use crate::audit::{self, Note, Outcome, outcome_of};
use crate::demo::{Route, with_fault};
use crate::error::{ApiResult, Body, Code};
use crate::live::{self, Kind as LiveKind, name_of};
use crate::locks::Holder;
use crate::orders::{Column, Order};
use crate::rules::{CODE_RULE, CODE_TAKEN, Problem, fresh, is_code, put};
use crate::state::{AppState, Inner};

pub const SAVE_BODY_LIMIT: usize = 1024 * 1024;
const CHANGE_LIMIT: usize = 1000;
const REQUEST_ID_LIMIT: usize = 200;
/// 사용자마다 기억하는 답의 수. 화면이 답을 잃은 요청을 다시 보낼 수 있는 동안은 잊지 않아야 한다.
/// 잊으면 그사이 지운 새 주문이 되살아난다. 실제 시스템은 기간을 정해 저장소에 남긴다.
const MAX_ANSWERS_PER_USER: usize = 1_000;
/// 이 금액을 넘게 바꾸면 반영하지 않고 승인 대기로 답한다.
const APPROVAL_AMOUNT: i64 = 10_000_000;
const NAME_LIMIT: usize = 100;

struct Answered {
    owner: User,
    request_id: String,
    /// 요청 내용의 지문. 값은 보관하지 않는다.
    fingerprint: String,
    results: Vec<Saved>,
}

/// 이미 처리한 저장의 답. 오래된 것이 앞에 있다.
#[derive(Default)]
pub struct Saves {
    answers: VecDeque<Answered>,
}

impl Saves {
    fn remember(&mut self, answered: Answered) {
        let owned = |item: &Answered| item.owner == answered.owner;
        if self.answers.iter().filter(|item| owned(item)).count() >= MAX_ANSWERS_PER_USER
            && let Some(oldest) = self.answers.iter().position(owned)
        {
            self.answers.remove(oldest);
        }
        self.answers.push_back(answered);
    }
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    New,
    Changed,
    Deleted,
}

#[derive(Deserialize, Serialize)]
struct Change {
    key: String,
    kind: Kind,
    version: Option<Value>,
    #[serde(default)]
    values: Map<String, Value>,
    /// 지문에만 쓴다. 충돌은 판으로 판정한다.
    #[serde(default)]
    before: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveRequest {
    request_id: String,
    changes: Vec<Change>,
    /// 잠금을 견줄 때만 쓴다. `locks`와 함께 지문에는 넣지 않는다.
    #[serde(default)]
    session: Option<String>,
    #[serde(default)]
    locks: Vec<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Saved,
    Failed,
    Conflict,
    Waiting,
}

/// 한 행의 결과. 행은 값이 아니라 주문으로 두고 답할 때의 권한으로 적는다.
struct Saved {
    key: String,
    status: Status,
    new_key: Option<String>,
    /// 저장했으면 저장한 뒤의 주문, 충돌이면 지금의 주문.
    order: Option<Order>,
    errors: Vec<Problem>,
    code: Option<&'static str>,
}

impl Saved {
    fn new(key: &str, status: Status) -> Self {
        Self {
            key: key.to_owned(),
            status,
            new_key: None,
            order: None,
            errors: Vec::new(),
            code: None,
        }
    }

    fn refused(key: &str, code: &'static str) -> Self {
        Self {
            code: Some(code),
            ..Self::new(key, Status::Failed)
        }
    }

    fn denied(key: &str) -> Self {
        Self::refused(key, "ACCESS_DENIED")
    }

    fn invalid(key: &str, errors: Vec<Problem>) -> Self {
        Self {
            errors,
            ..Self::new(key, Status::Failed)
        }
    }

    fn stored(key: &str, order: Order) -> Self {
        Self {
            order: Some(order),
            ..Self::new(key, Status::Saved)
        }
    }

    fn to_json(&self, access: &Access) -> Value {
        let mut result = json!({ "key": self.key, "status": self.status });
        let row = self.order.as_ref().map(|order| access.row(order));
        if self.status == Status::Conflict {
            // 지워진 행은 `null`이다.
            result["current"] = row.into();
        } else if let Some(row) = row {
            result["row"] = row;
        }
        if let Some(key) = &self.new_key {
            result["newKey"] = key.as_str().into();
        }
        if let Some(code) = self.code {
            result["code"] = code.into();
        }
        if !self.errors.is_empty() {
            result["errors"] = self
                .errors
                .iter()
                .map(|problem| {
                    json!({ "column": problem.key, "code": problem.code.as_str(),
                            "message": problem.sentence() })
                })
                .collect();
        }
        result
    }
}

fn answer_of(results: &[Saved], access: &Access) -> Value {
    let results: Vec<Value> = results.iter().map(|saved| saved.to_json(access)).collect();
    json!({ "results": results })
}

pub async fn save(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let body = Body::read(&headers, bytes)?;
    let request_id = body.request_id.clone();
    let delay = state.lock().faults.delay_next_save.take();
    if let Some(milliseconds) = delay {
        // 권한과 판은 지연이 끝난 뒤의 것으로 판정한다.
        tokio::time::sleep(Duration::from_millis(milliseconds)).await;
    }
    let answer = with_fault(&state, Route::Save, || {
        // 기억한 답을 찾는 일부터 반영까지 한 잠금 안에서 해 두 번 반영하지 않는다.
        let answer = body
            .parse()
            .and_then(|request| reflect(&mut state.lock(), user, request));
        if let Err(error) = &answer {
            let code = error.code();
            let note = Note {
                code: Some(code.name()),
                ..Note::default()
            };
            let action = audit::Action::EditSave;
            audit::record(&mut state.lock(), user, action, outcome_of(code), note);
        }
        answer
    });
    answer
        .map(Json)
        .map_err(|error| error.with_request_id(&request_id))
}

fn reflect(inner: &mut Inner, user: User, request: SaveRequest) -> ApiResult<Value> {
    let access = inner.access_of(user);
    access.require_save()?;
    let mut keys = HashSet::new();
    if request.request_id.is_empty()
        || request.request_id.len() > REQUEST_ID_LIMIT
        || request.changes.len() > CHANGE_LIMIT
        || !request
            .changes
            .iter()
            .all(|change| keys.insert(change.key.as_str()))
    {
        return Err(Code::QueryInvalid.into());
    }
    let content = serde_json::to_string(&request.changes).map_err(|_| Code::QueryInvalid)?;
    let fingerprint = inner.digest(content);
    let answered = inner
        .saves
        .answers
        .iter()
        .find(|item| item.owner == user && item.request_id == request.request_id);
    if let Some(answered) = answered {
        if answered.fingerprint != fingerprint {
            return Err(Code::SaveRequestConflict.into());
        }
        return Ok(answer_of(&answered.results, &access));
    }
    let holder = Holder {
        user,
        session: request.session,
        ids: request.locks,
    };
    let mut changed = Vec::new();
    let results: Vec<Saved> = request
        .changes
        .iter()
        .map(|change| {
            let (saved, delta) = match change.kind {
                Kind::New => add(inner, &access, &holder, change),
                Kind::Changed | Kind::Deleted => alter(inner, &access, &holder, change),
            };
            changed.extend(delta);
            saved
        })
        .collect();
    if !changed.is_empty() {
        inner.version += 1;
        let at = audit::now();
        for delta in changed {
            inner.publish(live::Change {
                kind: delta.kind,
                order: delta.order,
                columns: delta.columns,
                at: at.clone(),
                by: name_of(user).into(),
                session: holder.session.clone(),
            });
        }
    }
    record(inner, user, &results);
    let answer = answer_of(&results, &access);
    inner.saves.remember(Answered {
        owner: user,
        request_id: request.request_id,
        fingerprint,
        results,
    });
    Ok(answer)
}

/// 건수만 남긴다. 어느 행의 어떤 값인지는 남기지 않는다.
fn record(inner: &mut Inner, user: User, results: &[Saved]) {
    let count = |wanted: Status| results.iter().filter(|item| item.status == wanted).count();
    let saved = count(Status::Saved);
    let refused = results.len() - saved - count(Status::Waiting);
    let outcome = if refused == 0 {
        Outcome::Done
    } else if refused < results.len() {
        Outcome::Partial
    } else if results
        .iter()
        .all(|item| item.code == Some("ACCESS_DENIED"))
    {
        Outcome::Denied
    } else {
        Outcome::Failed
    };
    let note = Note {
        count: Some(saved),
        ..Note::default()
    };
    audit::record(inner, user, audit::Action::EditSave, outcome, note);
}

/// 값에 적힌 열. 없는 열, 숨긴 열과 가린 열이 하나라도 있으면 `None`이다.
fn changeable<'a>(
    access: &Access,
    values: impl Iterator<Item = (&'a String, &'a Value)>,
) -> Option<Vec<(Column, &'a Value)>> {
    values
        .map(|(key, value)| {
            Column::parse(key)
                .filter(|column| access.can_change(*column))
                .map(|column| (column, value))
        })
        .collect()
}

/// 저장으로 바뀐 주문. 이력에 남긴다.
struct Delta {
    kind: LiveKind,
    order: Order,
    columns: Vec<Column>,
}

/// 새 주문을 더한다. 두 번째 값은 바꾼 자료다.
fn add(
    inner: &mut Inner,
    access: &Access,
    holder: &Holder,
    change: &Change,
) -> (Saved, Option<Delta>) {
    let key = change.key.as_str();
    // 빈 값은 보내지 않은 것과 같아 기본값으로 둔다.
    let values = changeable(access, change.values.iter().filter(|(_, v)| !v.is_null()));
    let Some(values) = values else {
        return (Saved::denied(key), None);
    };
    if !access.permissions.create || !access.can_change(Column::Code) {
        return (Saved::denied(key), None);
    }
    let mut errors = Vec::new();
    let code = match change.values.get(Column::Code.key()) {
        Some(Value::String(code)) if is_code(code) => {
            if inner.originals().iter().any(|order| order.code == *code) {
                errors.push(Problem::new(Column::Code, CellCode::KeyExists));
            }
            code.as_str()
        }
        None | Some(Value::Null) => {
            errors.push(Problem::new(Column::Code, CellCode::Required));
            ""
        }
        Some(Value::String(code)) if code.is_empty() => {
            errors.push(Problem::new(Column::Code, CellCode::Required));
            ""
        }
        Some(_) => {
            errors.push(Problem::invalid(Column::Code, CODE_RULE));
            ""
        }
    };
    let mut order = fresh(code);
    for (column, value) in values {
        if let Err(problem) = put(&mut order, column, value) {
            errors.push(problem);
        }
    }
    let item = Some(Column::Item.key());
    if order.item.is_empty() && !errors.iter().any(|problem| problem.key == item) {
        errors.push(Problem::new(Column::Item, CellCode::Required));
    }
    if !errors.is_empty() {
        return (Saved::invalid(key, errors), None);
    }
    if order.amount > APPROVAL_AMOUNT {
        // 승인되면 생길 키를 알려 주면 화면이 그 행을 받을 때 대기 표시를 지운다.
        let saved = Saved {
            new_key: Some(order.key),
            ..Saved::new(key, Status::Waiting)
        };
        return (saved, None);
    }
    // 새 행은 표 전체의 잠금에만 걸린다.
    if inner.locks.blocks(holder, &order.key, &[None]) {
        return (Saved::refused(key, "LOCKED"), None);
    }
    // 빈 목록을 보이는 중이면 보이지 않는 주문과 섞지 않는다.
    if inner.empty {
        inner.orders.clear();
        inner.empty = false;
    }
    order.version = first_version(inner);
    inner.orders.push(order.clone());
    let delta = Delta {
        kind: LiveKind::Add,
        order: order.clone(),
        columns: Column::ALL.to_vec(),
    };
    let saved = Saved {
        new_key: Some(order.key.clone()),
        ..Saved::stored(key, order)
    };
    (saved, Some(delta))
}

/// 지운 주문과 같은 코드로 다시 만들어도 판이 겹치지 않게 한다. 주문 하나의 판은 저장마다 하나씩
/// 늘고 전체의 판도 그때마다 늘므로, 전체의 판에 하나를 더하면 지운 주문의 어느 판보다 크다.
pub const fn first_version(inner: &Inner) -> u64 {
    inner.version + 1
}

/// 있는 주문을 바꾸거나 지운다. 모두 맞을 때만 반영한다.
fn alter(
    inner: &mut Inner,
    access: &Access,
    holder: &Holder,
    change: &Change,
) -> (Saved, Option<Delta>) {
    let key = change.key.as_str();
    let deleted = change.kind == Kind::Deleted;
    let (allowed, action) = if deleted {
        (access.permissions.delete, Action::Delete)
    } else {
        (access.permissions.edit, Action::Edit)
    };
    // 지울 때의 값은 쓰지 않는다.
    let values = changeable(access, change.values.iter().filter(|_| !deleted));
    let Some(values) = values.filter(|_| allowed) else {
        return (Saved::denied(key), None);
    };
    let Some(version) = change.version.as_ref() else {
        return (Saved::refused(key, "VERSION_REQUIRED"), None);
    };
    let at = inner.originals().iter().position(|order| order.key == key);
    let Some((at, current)) = at.and_then(|at| Some((at, inner.orders.get(at)?.clone()))) else {
        return (Saved::new(key, Status::Conflict), None);
    };
    // 행 규칙은 바꾸기 전의 상태로 판정한다.
    if access.denies_row(&current, action)
        || values
            .iter()
            .any(|(column, _)| access.denies_cell(&current, *column, action))
    {
        return (Saved::denied(key), None);
    }
    let touched: Vec<Option<Column>> = if deleted {
        vec![None]
    } else {
        values.iter().map(|(column, _)| Some(*column)).collect()
    };
    if inner.locks.blocks(holder, key, &touched) {
        return (Saved::refused(key, "LOCKED"), None);
    }
    if version.as_u64() != Some(current.version) {
        let saved = Saved {
            order: Some(current),
            ..Saved::new(key, Status::Conflict)
        };
        return (saved, None);
    }
    if deleted {
        inner.orders.remove(at);
        let mut order = current;
        order.version += 1;
        let delta = Delta {
            kind: LiveKind::Remove,
            order,
            columns: Vec::new(),
        };
        return (Saved::new(key, Status::Saved), Some(delta));
    }
    let mut order = current.clone();
    let mut errors = Vec::new();
    for (column, value) in values {
        if column == Column::Code {
            if value.as_str() != Some(current.code.as_str()) {
                errors.push(Problem::invalid(column, "주문 코드는 바꿀 수 없습니다."));
            }
        } else if let Err(problem) = put(&mut order, column, value) {
            errors.push(problem);
        }
    }
    if current.status == "완료" {
        for (column, message) in [
            (Column::Quantity, "완료한 주문의 수량은 고칠 수 없습니다."),
            (Column::Amount, "완료한 주문의 금액은 고칠 수 없습니다."),
        ] {
            if order.cell(column) != current.cell(column) {
                errors.push(Problem::invalid(column, message));
            }
        }
    }
    if !errors.is_empty() {
        return (Saved::invalid(key, errors), None);
    }
    if order.amount != current.amount && order.amount > APPROVAL_AMOUNT {
        return (Saved::new(key, Status::Waiting), None);
    }
    if order == current {
        return (Saved::stored(key, current), None);
    }
    order.version += 1;
    if let Some(slot) = inner.orders.get_mut(at) {
        *slot = order.clone();
    }
    let columns = Column::ALL
        .into_iter()
        .filter(|column| order.cell(*column) != current.cell(*column))
        .collect();
    let delta = Delta {
        kind: LiveKind::Update,
        order: order.clone(),
        columns,
    };
    (Saved::stored(key, order), Some(delta))
}

#[derive(Deserialize)]
struct CodeRequest {
    code: String,
    /// 지금 고치는 행. 새 행이면 아직 없는 키다.
    #[serde(default)]
    key: Option<String>,
}

pub async fn check_code(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let body = Body::read(&headers, bytes)?;
    let request_id = body.request_id.clone();
    let work = || -> ApiResult<Value> {
        let request: CodeRequest = body.parse()?;
        let inner = state.lock();
        let access = inner.access_of(user);
        access.require_read()?;
        if !access.can_see(Column::Code) {
            return Err(Code::AccessDenied.into());
        }
        let taken = inner.originals().iter().any(|order| {
            order.code == request.code && request.key.as_deref() != Some(order.key.as_str())
        });
        Ok(json!({ "message": taken.then_some(CODE_TAKEN) }))
    };
    work()
        .map(Json)
        .map_err(|error| error.with_request_id(&request_id))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DemoEdit {
    key: String,
    #[serde(default)]
    values: Map<String, Value>,
    #[serde(default)]
    remove: bool,
    #[serde(default)]
    add: bool,
    by: Option<String>,
}

/// 다른 사용자가 고친 것처럼 자료를 바꾸고, 요청한 사용자가 받을 수 있는 변경을 돌려준다.
pub async fn demo_edit(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let request: DemoEdit = Body::read(&headers, bytes)?.parse()?;
    let answer = pretend(&mut state.lock(), user, request)?;
    Ok(Json(answer))
}

fn pretend(inner: &mut Inner, user: User, request: DemoEdit) -> ApiResult<Value> {
    let by = request.by.unwrap_or_else(|| "가상 사용자 2".into());
    if (request.add && request.remove) || by.chars().count() > NAME_LIMIT {
        return Err(Code::QueryInvalid.into());
    }
    let at = inner
        .originals()
        .iter()
        .position(|order| order.key == request.key);
    let current = at.and_then(|at| inner.orders.get(at)).cloned();
    // 더하는 주문의 코드는 행 키에서 정한다.
    let mut order = match (&current, request.add) {
        (Some(current), false) => current.clone(),
        (None, true) => {
            let code = request
                .key
                .strip_prefix("ord-")
                .filter(|code| is_code(code));
            let mut order = fresh(code.ok_or(Code::QueryInvalid)?);
            order.item = "가상 품목".into();
            order
        }
        _ => return Err(Code::QueryInvalid.into()),
    };
    let mut given = Vec::new();
    for (key, value) in request.values.iter().filter(|_| !request.remove) {
        let column = Column::parse(key).ok_or(Code::QueryInvalid)?;
        if column == Column::Code {
            if value.as_str() != Some(order.code.as_str()) {
                return Err(Code::QueryInvalid.into());
            }
        } else {
            put(&mut order, column, value).map_err(|_| Code::QueryInvalid)?;
        }
        given.push(column);
    }
    let kind = match (&current, at) {
        (Some(_), Some(at)) if request.remove => {
            inner.orders.remove(at);
            order.version += 1;
            Some(LiveKind::Remove)
        }
        (Some(current), Some(at)) => {
            given.retain(|column| current.cell(*column) != order.cell(*column));
            if given.is_empty() {
                None
            } else {
                order.version += 1;
                if let Some(slot) = inner.orders.get_mut(at) {
                    *slot = order.clone();
                }
                Some(LiveKind::Update)
            }
        }
        _ => {
            if inner.empty {
                inner.orders.clear();
                inner.empty = false;
            }
            order.version = first_version(inner);
            inner.orders.push(order.clone());
            given = Column::ALL.to_vec();
            Some(LiveKind::Add)
        }
    };
    let (_, id) = inner.next_id("c");
    let mut changes = Vec::new();
    if let Some(kind) = kind {
        inner.version += 1;
        let change = live::Change {
            kind,
            order,
            columns: given,
            at: audit::now(),
            by,
            session: None,
        };
        changes.extend(change.to_json(&inner.access_of(user)));
        inner.publish_as(id.clone(), change);
    }
    Ok(json!({ "id": id, "changes": changes }))
}
