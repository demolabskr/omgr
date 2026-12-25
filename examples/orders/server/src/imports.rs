//! 가져온 행의 검사와 반영. 화면이 보낸 판정은 읽지 않고 주문 코드로 다시 견준다.

use std::collections::{HashMap, HashSet, VecDeque};

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::extract::rejection::BytesRejection;
use axum::http::HeaderMap;
use omgr_file::{CellCode, Mode, State as RowState};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::access::{Access, User, identify};
use crate::audit::{self, Note, Outcome, outcome_of};
use crate::demo::{Route, with_fault};
use crate::edit::first_version;
use crate::error::{ApiResult, Body, Code};
use crate::orders::{Column, Order};
use crate::rules::{CODE_RULE, Problem, fresh, is_code, put};
use crate::state::{AppState, Inner};

/// 가져오는 두 경로만 큰 본문을 받는다. 확인은 나누지 않으므로 더 크다.
pub const IMPORT_BODY_LIMIT: usize = 8 * 1024 * 1024;
pub const CHECK_BODY_LIMIT: usize = 32 * 1024 * 1024;
const ROW_LIMIT: usize = 20_000;
/// 나눠 보내는 가져오기의 전체 행 수와 구간 수의 상한.
const TOTAL_LIMIT: usize = 100_000;
const PART_LIMIT: usize = 1000;
/// 사용자마다 기억하는 나눠 보내기의 수.
const MAX_SERIES_PER_USER: usize = 5;
const REQUEST_KEY_LIMIT: usize = 200;
/// 사용자마다 기억하는 답의 수. 잊은 요청을 다시 보내도 반영하면서 자료 버전이 올라
/// 식별자가 맞지 않으므로 두 번 반영하지 않는다.
const MAX_ANSWERS_PER_USER: usize = 20;

struct Answered {
    owner: User,
    request_key: String,
    /// 요청 내용의 지문. 값은 보관하지 않는다.
    fingerprint: String,
    answer: Value,
}

/// 같은 요청 키로 나눠 보내는 가져오기. 답을 잃은 구간을 다시 보내면 앞의 답을 돌려준다.
struct Series {
    owner: User,
    request_key: String,
    /// 구간마다 같아야 하는 내용의 지문.
    header: String,
    /// 다음 구간을 받을 때 자료가 이 버전이어야 한다. 앞 구간을 반영하면 함께 올라간다.
    token: String,
    /// 받은 구간의 지문과 답.
    answers: Vec<(String, Value)>,
    /// 한 번에 반영하려고 모아 둔 행. 반영하면 비운다.
    rows: Vec<Incoming>,
    received: usize,
    count: usize,
    /// 앞 구간에 나온 주문 코드.
    codes: HashSet<String>,
}

/// 이미 반영한 요청의 답. 오래된 것이 앞에 있다.
#[derive(Default)]
pub struct Imports {
    answers: VecDeque<Answered>,
    series: VecDeque<Series>,
}

impl Imports {
    fn remember(&mut self, answered: Answered) {
        let owned = |item: &Answered| item.owner == answered.owner;
        if self.answers.iter().filter(|item| owned(item)).count() >= MAX_ANSWERS_PER_USER
            && let Some(oldest) = self.answers.iter().position(owned)
        {
            self.answers.remove(oldest);
        }
        self.answers.push_back(answered);
    }

    fn open(&mut self, series: Series) {
        let owned = |item: &Series| item.owner == series.owner;
        // 이어서 보낼 수 있는 것은 끝난 것보다 오래 남긴다.
        let ended = |item: &Series| owned(item) && item.answers.len() == item.count;
        if self.series.iter().filter(|item| owned(item)).count() >= MAX_SERIES_PER_USER
            && let Some(oldest) =
                (self.series.iter().position(ended)).or_else(|| self.series.iter().position(owned))
        {
            self.series.remove(oldest);
        }
        self.series.push_back(series);
    }

    fn series(&mut self, user: User, request_key: &str) -> Option<&mut Series> {
        self.series
            .iter_mut()
            .find(|item| item.owner == user && item.request_key == request_key)
    }
}

/// 가져온 행. 함께 온 `state`와 `key`는 믿을 수 없으므로 읽지 않는다.
#[derive(Deserialize, Serialize)]
struct Incoming {
    index: u32,
    row: Map<String, Value>,
}

impl Incoming {
    /// 엔진은 없는 값을 빈 객체로 적는다.
    fn value(&self, column: Column) -> Option<&Value> {
        self.row
            .get(column.key())
            .filter(|value| !is_missing(value))
    }

    fn code(&self) -> Option<&str> {
        self.value(Column::Code)
            .and_then(Value::as_str)
            .filter(|code| !code.is_empty())
    }
}

fn is_missing(value: &Value) -> bool {
    value.as_object().is_some_and(Map::is_empty)
}

#[derive(Deserialize)]
struct CheckRequest {
    mode: Mode,
    rows: Vec<Incoming>,
    columns: Vec<String>,
    #[serde(default)]
    keep: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ApplyRequest {
    request_key: String,
    mode: Mode,
    rows: Vec<Incoming>,
    #[serde(default)]
    remove: Vec<String>,
    #[serde(default)]
    keep: Vec<String>,
    /// 없으면 확인하지 않은 것과 같다.
    token: Option<String>,
    columns: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    part: Option<Part>,
}

/// 나눠 보낸 구간. `atomic`이면 마지막 구간까지 모아 한 번에 반영한다.
#[derive(Clone, Copy, Deserialize, Serialize)]
struct Part {
    index: usize,
    count: usize,
    total: usize,
    atomic: bool,
}

#[derive(Serialize)]
struct Change {
    key: &'static str,
    before: Value,
    after: Value,
}

#[derive(Serialize)]
struct Judged {
    index: u32,
    state: RowState,
    changes: Vec<Change>,
    errors: Vec<Problem>,
    /// 반영한 뒤의 주문.
    #[serde(skip)]
    order: Order,
}

pub async fn check(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let body = Body::read(&headers, bytes)?;
    let request_id = body.request_id.clone();
    let mut mode = None;
    let work = || -> ApiResult<Value> {
        let request: CheckRequest = body.parse()?;
        mode = Some(request.mode);
        let inner = state.lock();
        let access = inner.access_of(user);
        let columns = validate(&access, &request.columns, &request.rows, TOTAL_LIMIT)?;
        let rows = judge(
            inner.originals(),
            request.mode,
            &request.rows,
            &columns,
            &HashSet::new(),
        );
        let missing = match request.mode {
            Mode::Replace | Mode::Compare => {
                missing(inner.originals(), &request.rows, &request.keep)
            }
            Mode::Append | Mode::Upsert | Mode::Update => Vec::new(),
        };
        Ok(json!({ "rows": rows, "missing": missing, "token": token(&inner, user, &access) }))
    };
    let answer = work();
    // 견주기만 한 것은 반영이 아니다. 거절한 시도만 남긴다.
    if let Err(error) = &answer {
        refuse(&mut state.lock(), user, error.code(), mode);
    }
    answer
        .map(Json)
        .map_err(|error| error.with_request_id(&request_id))
}

pub async fn apply(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let body = Body::read(&headers, bytes)?;
    let request_id = body.request_id.clone();
    let mut mode = None;
    let work = || -> ApiResult<Value> {
        let request: ApplyRequest = body.parse()?;
        mode = Some(request.mode);
        // 기억한 답을 찾는 일부터 반영까지 한 잠금 안에서 해 두 번 반영하지 않는다.
        with_fault(&state, Route::Import, || {
            let mut inner = state.lock();
            match request.part {
                Some(part) => receive(&mut inner, user, request, part),
                None => reflect(&mut inner, user, request),
            }
        })
    };
    let answer = work();
    if let Err(error) = &answer {
        refuse(&mut state.lock(), user, error.code(), mode);
    }
    answer
        .map(Json)
        .map_err(|error| error.with_request_id(&request_id))
}

fn refuse(inner: &mut Inner, user: User, code: Code, mode: Option<Mode>) {
    let note = Note {
        code: Some(code.name()),
        scope: mode.map(|mode| mode_name(mode).into()),
        ..Note::default()
    };
    audit::record(inner, user, audit::Action::Import, outcome_of(code), note);
}

fn mode_name(mode: Mode) -> &'static str {
    match mode {
        Mode::Append => "append",
        Mode::Replace => "replace",
        Mode::Update => "update",
        Mode::Upsert => "upsert",
        Mode::Compare => "compare",
    }
}

/// 자료 버전, 사용자와 볼 수 있는 열이 확인할 때와 같은지 보는 식별자. 내용은 알 수 없다.
fn token(inner: &Inner, user: User, access: &Access) -> String {
    let seen = (&access.hidden, &access.masked);
    format!(
        "i-{}",
        inner.digest(("import", user, inner.version, inner.empty, seen))
    )
}

/// 크기와 열의 권한을 확인하고 연결한 열을 돌려준다. 없는 열과 볼 수 없는 열은 같은 답을 한다.
fn validate(
    access: &Access,
    columns: &[String],
    rows: &[Incoming],
    limit: usize,
) -> ApiResult<HashSet<Column>> {
    let mut indexes = HashSet::with_capacity(rows.len());
    if rows.len() > limit || !rows.iter().all(|row| indexes.insert(row.index)) {
        return Err(Code::QueryInvalid.into());
    }
    let parse = |key: &str| Column::parse(key).ok_or(Code::AccessDenied);
    let linked = columns
        .iter()
        .map(|key| parse(key))
        .collect::<Result<HashSet<Column>, Code>>()?;
    // 연결하지 않은 열도 새 행의 기본값으로 올 수 있다. 빈 값은 보내지 않은 것과 같다.
    let given = rows
        .iter()
        .flat_map(|row| &row.row)
        .filter(|(_, value)| !value.is_null() && !is_missing(value))
        .map(|(key, _)| parse(key))
        .collect::<Result<HashSet<Column>, Code>>()?;
    access.require_import(linked.union(&given).copied())?;
    Ok(linked)
}

/// 파일에도 없고 사용자가 남기지도 않은 주문의 코드. 오류가 있는 행도 파일에는 있다.
fn missing(orders: &[Order], rows: &[Incoming], keep: &[String]) -> Vec<String> {
    let kept: HashSet<&str> = rows
        .iter()
        .filter_map(Incoming::code)
        .chain(keep.iter().map(String::as_str))
        .collect();
    orders
        .iter()
        .filter(|order| !kept.contains(order.code.as_str()))
        .map(|order| order.code.clone())
        .collect()
}

/// `earlier`는 앞서 반영한 구간의 주문 코드다. 같은 코드가 다시 오면 한 파일 안의 중복과 같이 다룬다.
fn judge(
    orders: &[Order],
    mode: Mode,
    rows: &[Incoming],
    linked: &HashSet<Column>,
    earlier: &HashSet<String>,
) -> Vec<Judged> {
    let known: HashMap<&str, &Order> = orders
        .iter()
        .map(|order| (order.code.as_str(), order))
        .collect();
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for code in rows.iter().filter_map(Incoming::code) {
        *counts.entry(code).or_default() += 1;
    }
    rows.iter()
        .map(|row| {
            let code = row.code();
            let found = code.and_then(|code| known.get(code)).copied();
            let twice =
                code.is_some_and(|code| counts.get(code) > Some(&1) || earlier.contains(code));
            judge_row(mode, row, found, twice, linked)
        })
        .collect()
}

fn judge_row(
    mode: Mode,
    incoming: &Incoming,
    found: Option<&Order>,
    twice: bool,
    linked: &HashSet<Column>,
) -> Judged {
    let mut errors = Vec::new();
    match (incoming.code(), incoming.value(Column::Code)) {
        (Some(code), _) if !is_code(code) => {
            errors.push(Problem::invalid(Column::Code, CODE_RULE));
        }
        (Some(_), _) => {
            let code = match (twice, mode, found) {
                (true, ..) => Some(CellCode::KeyDuplicate),
                (_, Mode::Append, Some(_)) => Some(CellCode::KeyExists),
                (_, Mode::Update, None) => Some(CellCode::KeyNotFound),
                _ => None,
            };
            errors.extend(code.map(|code| Problem::new(Column::Code, code)));
        }
        (None, Some(Value::Number(_) | Value::Bool(_))) => {
            errors.push(Problem::invalid(Column::Code, CODE_RULE));
        }
        (None, _) => errors.push(Problem::new(Column::Code, CellCode::KeyMissing)),
    }
    let mut order = found
        .cloned()
        .unwrap_or_else(|| fresh(incoming.code().unwrap_or_default()));
    let mut changes = Vec::new();
    for column in Column::ALL {
        let Some(value) = incoming.value(column) else {
            continue;
        };
        // 기존 주문에서는 연결한 열만 바꾸고, 새 주문의 빈 값은 기본값으로 둔다.
        let skipped = match found {
            Some(_) => !linked.contains(&column),
            None => value.is_null(),
        };
        if column == Column::Code || skipped {
            continue;
        }
        if let Err(problem) = put(&mut order, column, value) {
            errors.push(problem);
        } else if let Some(found) = found
            && found.cell(column) != order.cell(column)
        {
            changes.push(Change {
                key: column.key(),
                before: found.cell(column).into(),
                after: order.cell(column).into(),
            });
        }
    }
    let item = Some(Column::Item.key());
    if order.item.is_empty() && !errors.iter().any(|problem| problem.key == item) {
        errors.push(Problem::new(Column::Item, CellCode::Required));
    }
    let state = match found {
        _ if !errors.is_empty() => RowState::Error,
        None => RowState::New,
        Some(_) if changes.is_empty() => RowState::Same,
        Some(_) => RowState::Changed,
    };
    Judged {
        index: incoming.index,
        state,
        changes,
        errors,
        order,
    }
}

fn check_request(request: &ApplyRequest) -> ApiResult<()> {
    if request.mode == Mode::Compare
        || request.request_key.is_empty()
        || request.request_key.len() > REQUEST_KEY_LIMIT
        || (request.mode != Mode::Replace && !request.remove.is_empty())
    {
        return Err(Code::QueryInvalid.into());
    }
    Ok(())
}

fn reflect(inner: &mut Inner, user: User, request: ApplyRequest) -> ApiResult<Value> {
    let access = inner.access_of(user);
    let columns = validate(&access, &request.columns, &request.rows, ROW_LIMIT)?;
    check_request(&request)?;
    let content = serde_json::to_string(&request).map_err(|_| Code::QueryInvalid)?;
    let fingerprint = inner.digest(content);
    let answered = inner
        .imports
        .answers
        .iter()
        .find(|item| item.owner == user && item.request_key == request.request_key);
    if let Some(answered) = answered {
        if answered.fingerprint != fingerprint {
            return Err(Code::ImportRequestConflict.into());
        }
        return Ok(answered.answer.clone());
    }
    if request.token.as_deref() != Some(token(inner, user, &access).as_str()) {
        return Err(Code::ImportChanged.into());
    }
    let whole = request.mode == Mode::Replace;
    let request_key = request.request_key.clone();
    let answer = commit(inner, user, request, &columns, &HashSet::new(), whole)?;
    inner.imports.remember(Answered {
        owner: user,
        request_key,
        fingerprint,
        answer: answer.clone(),
    });
    Ok(answer)
}

/// 나눠 보낸 구간 하나를 받는다. 순서대로만 받고, 이미 받은 구간에는 앞의 답을 돌려준다.
fn receive(
    inner: &mut Inner,
    user: User,
    mut request: ApplyRequest,
    part: Part,
) -> ApiResult<Value> {
    let access = inner.access_of(user);
    let columns = validate(&access, &request.columns, &request.rows, ROW_LIMIT)?;
    check_request(&request)?;
    let last = part.index + 1 == part.count;
    if part.count > PART_LIMIT
        || part.index >= part.count
        || part.total > TOTAL_LIMIT
        // 지울 행은 전체 파일과 견줘야 알 수 있다.
        || (request.mode == Mode::Replace && !part.atomic)
        || (!last && !(request.remove.is_empty() && request.keep.is_empty()))
    {
        return Err(Code::QueryInvalid.into());
    }
    let common = (
        &request.token,
        &request.columns,
        mode_name(request.mode),
        (part.count, part.total, part.atomic),
    );
    let header = inner.digest(common);
    let content = serde_json::to_string(&request).map_err(|_| Code::QueryInvalid)?;
    let fingerprint = inner.digest(content);
    let now = token(inner, user, &access);
    if inner.imports.series(user, &request.request_key).is_none() {
        // 처음 구간이 아니면 서버가 앞 구간을 잊은 것이다. 다시 견주게 한다.
        if part.index > 0 || request.token.as_deref() != Some(now.as_str()) {
            return Err(Code::ImportChanged.into());
        }
        inner.imports.open(Series {
            owner: user,
            request_key: request.request_key.clone(),
            header: header.clone(),
            token: now.clone(),
            answers: Vec::new(),
            rows: Vec::new(),
            received: 0,
            count: part.count,
            codes: HashSet::new(),
        });
    }
    let series = inner
        .imports
        .series(user, &request.request_key)
        .ok_or(Code::ImportChanged)?;
    if series.header != header {
        return Err(Code::ImportRequestConflict.into());
    }
    if let Some((same, answer)) = series.answers.get(part.index) {
        if *same != fingerprint {
            return Err(Code::ImportRequestConflict.into());
        }
        return Ok(answer.clone());
    }
    let received = series.received + request.rows.len();
    if part.index != series.answers.len()
        || received > part.total
        || (last && received != part.total)
    {
        return Err(Code::QueryInvalid.into());
    }
    if series.token != now {
        return Err(Code::ImportChanged.into());
    }
    let answer = if part.atomic && !last {
        series.rows.append(&mut request.rows);
        json!({ "applied": 0, "failed": [] })
    } else {
        let mut rows = std::mem::take(&mut series.rows);
        rows.append(&mut request.rows);
        let earlier = std::mem::take(&mut series.codes);
        let request_key = request.request_key.clone();
        request.rows = rows;
        let codes: Vec<String> = request
            .rows
            .iter()
            .filter_map(Incoming::code)
            .map(str::to_owned)
            .collect();
        let answer = commit(inner, user, request, &columns, &earlier, part.atomic)?;
        let token = token(inner, user, &access);
        if let Some(series) = inner.imports.series(user, &request_key) {
            series.codes = earlier;
            series.codes.extend(codes);
            series.token = token;
            series.received = received;
            series.answers.push((fingerprint, answer.clone()));
        }
        return Ok(answer);
    };
    series.received = received;
    series.answers.push((fingerprint, answer.clone()));
    Ok(answer)
}

/// 다시 견줘 반영한다. `whole`이면 하나라도 틀릴 때 아무것도 반영하지 않는다.
fn commit(
    inner: &mut Inner,
    user: User,
    request: ApplyRequest,
    columns: &HashSet<Column>,
    earlier: &HashSet<String>,
    whole: bool,
) -> ApiResult<Value> {
    let remove: HashSet<String> = request.remove.into_iter().collect();
    if request.mode == Mode::Replace {
        let missing = missing(inner.originals(), &request.rows, &request.keep);
        if remove != missing.into_iter().collect::<HashSet<String>>() {
            return Err(Code::ImportChanged.into());
        }
    }
    let judged = judge(
        inner.originals(),
        request.mode,
        &request.rows,
        columns,
        earlier,
    );
    let failed = failures(&judged);
    let applied = if whole && !failed.is_empty() {
        0
    } else {
        store(inner, judged, &remove)
    };
    let result = match (applied, failed.len()) {
        (_, 0) => Outcome::Done,
        (0, _) => Outcome::Failed,
        _ => Outcome::Partial,
    };
    let note = Note {
        count: Some(applied),
        scope: Some(mode_name(request.mode).into()),
        ..Note::default()
    };
    audit::record(inner, user, audit::Action::Import, result, note);
    Ok(json!({ "applied": applied, "failed": failed }))
}

/// 행마다 첫 오류 하나를 알린다. 묶은 반영이 실패해도 틀린 행만 알려야 고칠 곳이 보인다.
fn failures(judged: &[Judged]) -> Vec<Value> {
    judged
        .iter()
        .filter_map(|row| {
            let mut failure = json!(row.errors.first()?);
            failure["index"] = row.index.into();
            Some(failure)
        })
        .collect()
}

/// 오류가 없는 행을 한 번에 반영하고 더하고 바꾸고 지운 수를 돌려준다. 새 주문은 목록 끝에 더한다.
fn store(inner: &mut Inner, judged: Vec<Judged>, remove: &HashSet<String>) -> usize {
    // 빈 목록을 보이는 중이면 보이지 않는 주문과 섞지 않고 빈 목록에 더한다.
    let mut orders = inner.originals().to_vec();
    let before = orders.len();
    orders.retain(|order| !remove.contains(&order.code));
    let mut applied = before - orders.len();
    let places: HashMap<String, usize> = orders
        .iter()
        .enumerate()
        .map(|(at, order)| (order.code.clone(), at))
        .collect();
    for row in judged {
        match row.state {
            RowState::New => orders.push(Order {
                version: first_version(inner),
                ..row.order
            }),
            RowState::Changed => {
                if let Some(at) = places.get(&row.order.code) {
                    let version = orders[*at].version + 1;
                    orders[*at] = Order {
                        version,
                        ..row.order
                    };
                }
            }
            RowState::Same | RowState::Error => continue,
        }
        applied += 1;
    }
    if applied > 0 {
        inner.orders = orders;
        inner.empty = false;
        inner.version += 1;
        inner.publish_reset();
    }
    applied
}
