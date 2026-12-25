//! 세션, 목록, 상세와 선택 확인.

use std::collections::HashSet;
use std::time::Duration;

use axum::Json;
use axum::body::Bytes;
use axum::extract::rejection::BytesRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use omgr_query::Stats;
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value, json};

use crate::access::{Action, User, identify};
use crate::audit::{self, Outcome, track};
use crate::demo::{Route, with_fault};
use crate::error::{ApiError, ApiResult, Body, Code};
use crate::orders::{Cell, Column, Order, PAGE_SIZES, Query, QueryInput};
use crate::state::{AppState, Inner};

fn keys_of(columns: &[Column]) -> Vec<&'static str> {
    columns.iter().map(|column| column.key()).collect()
}

/// 사용자, 권한과 가림, 조건과 자료 버전이 같으면 같은 값이다.
pub fn result_id(inner: &Inner, user: User, query: &Query) -> String {
    let access = inner.access_of(user);
    format!(
        "r-{}",
        inner.digest((user, access, &query.identity, inner.version, inner.empty))
    )
}

pub async fn session(State(state): State<AppState>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let access = state.lock().access_of(user);
    access.require_read()?;
    Ok(Json(json!({
        "user": user,
        "permissions": access.effective(),
        "columns": keys_of(&access.visible()),
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageRequest {
    #[serde(flatten)]
    query: QueryInput,
    page: u64,
    page_size: u64,
    /// 있으면 쪽 번호 대신 커서로 답한다. 첫 구간은 `null`이다.
    #[serde(default, deserialize_with = "present")]
    cursor: Option<Option<String>>,
    /// 표가 고정해 둔 행. 지금 조건과 권한에서 볼 수 있는 것만 돌려준다.
    #[serde(default)]
    pinned_keys: Vec<String>,
    /// 표가 보관해 둔 같은 조건의 결과. 지금도 같으면 행을 다시 보내지 않는다.
    cached: Option<Cached>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Cached {
    result_id: String,
}

/// 속성이 없는 것과 `null`을 구별한다.
fn present<'de, D: Deserializer<'de>>(input: D) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(input).map(Some)
}

/// 한 번에 확인하는 고정 행의 수.
const PINNED_LIMIT: usize = 100;

pub async fn query(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let body = Body::read(&headers, bytes)?;
    let request_id = body.request_id.clone();
    let delay = state.lock().faults.delay_next_query.take();
    if let Some(milliseconds) = delay {
        // 권한과 자료는 지연이 끝난 뒤의 것으로 판정한다.
        tokio::time::sleep(Duration::from_millis(milliseconds)).await;
    }
    let answer = with_fault(&state, Route::Query, || {
        let request: PageRequest = body.parse()?;
        load_page(&state.lock(), user, request)
    });
    let sent = |answer: &Value| Some(answer["rows"].as_array().map_or(0, Vec::len));
    track(
        &state,
        user,
        audit::Action::Query,
        Outcome::Done,
        answer,
        sent,
    )
    .map(Json)
    .map_err(|error| error.with_request_id(&request_id))
}

fn load_page(inner: &Inner, user: User, request: PageRequest) -> ApiResult<Value> {
    let access = inner.access_of(user);
    access.require_read()?;
    if request.page == 0
        || !PAGE_SIZES.contains(&request.page_size)
        || request.pinned_keys.len() > PINNED_LIMIT
    {
        return Err(Code::QueryInvalid.into());
    }
    // 없는 열과 숨긴 열은 같은 답을 한다. 지금 볼 수 있는 열만 함께 알린다.
    let query = Query::check(request.query, &access).map_err(|error| {
        error
            .with_columns(keys_of(&access.visible()))
            .with_permissions(&access.effective())
    })?;
    let orders = inner.rows_for(&access);
    let matched = query.apply(&orders, &access)?;
    let skip = match &request.cursor {
        // 커서는 앞 구간의 마지막 행이다. 그사이 앞에 행이 더해져도 이어지는 자리는 같다.
        Some(Some(last)) => {
            matched
                .iter()
                .position(|order| order.key == *last)
                .ok_or(Code::QueryInvalid)?
                + 1
        }
        Some(None) => 0,
        // 범위를 넘는 큰 페이지 번호는 곱셈이 넘치지 않고 빈 결과가 된다.
        None => (request.page - 1)
            .checked_mul(request.page_size)
            .and_then(|skip| usize::try_from(skip).ok())
            .unwrap_or(usize::MAX),
    };
    let take = usize::try_from(request.page_size).map_err(|_| Code::QueryInvalid)?;
    let columns = access.visible();
    let rows: Vec<&Order> = matched.iter().copied().skip(skip).take(take).collect();
    let pinned_keys: HashSet<&str> = request.pinned_keys.iter().map(String::as_str).collect();
    let (pinned_at, pinned): (Vec<usize>, Vec<&Order>) = matched
        .iter()
        .copied()
        .enumerate()
        .filter(|(_, order)| pinned_keys.contains(order.key.as_str()))
        .unzip();
    let id = result_id(inner, user, &query);
    let same = request.cached.is_some_and(|cached| cached.result_id == id);
    let mut answer = json!({
        "resultId": id,
        "columns": keys_of(&columns),
        "permissions": access.effective(),
        // 가린 열이 없어도 보낸다. 빠지면 표가 `mask`를 준 열을 모두 가린다.
        "masked": access.masked_keys(),
    });
    if let Some(judged) = access.judge(rows.iter().chain(&pinned).copied()) {
        answer["access"] = judged;
    }
    answer["aggregates"] = totals(&matched, &columns).into();
    if same {
        answer["unchanged"] = true.into();
        return Ok(answer);
    }
    let to_json = |orders: &[&Order]| -> Value {
        orders.iter().map(|order| order.to_json(&columns)).collect()
    };
    answer["rows"] = to_json(&rows);
    answer["pinned"] = to_json(&pinned);
    answer["pinnedAt"] = pinned_at.into();
    answer["summary"] = json!({ "sum": sums(&matched, &columns) });
    if request.cursor.is_some() {
        // 커서로 받는 화면에는 전체 건수를 세어 주지 않는다.
        let more = skip + rows.len() < matched.len();
        answer["next"] = rows
            .last()
            .filter(|_| more)
            .map_or(Value::Null, |order| order.key.clone().into());
    } else {
        answer["total"] = matched.len().into();
    }
    answer["page"] = request.page.into();
    answer["pageSize"] = request.page_size.into();
    Ok(answer)
}

/// 검색 결과 전체의 합계. 볼 수 없는 열은 합계도 알리지 않는다.
fn sums(orders: &[&Order], columns: &[Column]) -> Map<String, Value> {
    [Column::Quantity, Column::Amount]
        .into_iter()
        .filter(|column| columns.contains(column))
        .map(|column| {
            let sum: i64 = orders
                .iter()
                .map(|order| match order.cell(column) {
                    Cell::Number(number) => number,
                    Cell::Text(_) => 0,
                })
                .sum();
            (column.key().to_owned(), sum.into())
        })
        .collect()
}

/// 볼 수 있는 숫자 열의 집계. 볼 수 없는 열은 속성 자체가 없다.
fn totals(orders: &[&Order], columns: &[Column]) -> Map<String, Value> {
    [Column::Quantity, Column::Amount]
        .into_iter()
        .filter(|column| columns.contains(column))
        .map(|column| {
            let stats: Stats = orders
                .iter()
                .filter_map(|order| match order.cell(column) {
                    // 예제 값은 배정밀도에서 정확히 표현되는 정수다.
                    Cell::Number(number) => Some(number as f64),
                    Cell::Text(_) => None,
                })
                .collect();
            (column.key().to_owned(), json!(stats.totals()))
        })
        .collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AggregateRequest {
    query: QueryInput,
    /// 고른 행. 없으면 조건의 결과 전부에서 `excluded_keys`를 뺀다.
    keys: Option<Vec<String>>,
    #[serde(default)]
    excluded_keys: Vec<String>,
    columns: Vec<String>,
}

/// 고른 행의 집계. 고를 수 없는 행은 넣지 않는다.
pub async fn aggregate(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let body = Body::read(&headers, bytes)?;
    let request_id = body.request_id.clone();
    let work = || -> ApiResult<Value> {
        let request: AggregateRequest = body.parse()?;
        let inner = state.lock();
        let access = inner.access_of(user);
        access.require_read()?;
        let visible = access.visible();
        // 없는 열, 볼 수 없는 열과 숫자가 아닌 열은 같은 답을 한다.
        let columns = request
            .columns
            .iter()
            .map(|key| {
                Column::parse(key)
                    .filter(|column| {
                        matches!(column, Column::Quantity | Column::Amount)
                            && visible.contains(column)
                    })
                    .ok_or(Code::QueryInvalid)
            })
            .collect::<Result<Vec<Column>, Code>>()?;
        let query = Query::check(request.query, &access)?;
        let orders = inner.rows_for(&access);
        let mut chosen: Vec<&Order> = match &request.keys {
            Some(keys) => {
                let keys: HashSet<&str> = keys.iter().map(String::as_str).collect();
                orders
                    .iter()
                    .filter(|order| keys.contains(order.key.as_str()))
                    .collect()
            }
            None => {
                let excluded: HashSet<&str> =
                    request.excluded_keys.iter().map(String::as_str).collect();
                let mut matched = query.apply(&orders, &access)?;
                matched.retain(|order| !excluded.contains(order.key.as_str()));
                matched
            }
        };
        chosen.retain(|order| !access.denies_row(order, Action::Select));
        Ok(totals(&chosen, &columns).into())
    };
    work()
        .map(Json)
        .map_err(|error| error.with_request_id(&request_id))
}

pub async fn detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(key): Path<String>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let answer = find_detail(&state.lock(), user, &key);
    track(
        &state,
        user,
        audit::Action::Detail,
        Outcome::Done,
        answer,
        |_| Some(1),
    )
    .map(Json)
}

fn find_detail(inner: &Inner, user: User, key: &str) -> ApiResult<Value> {
    let access = inner.access_of(user);
    access.require_detail()?;
    let orders = inner.rows_for(&access);
    let order = orders
        .iter()
        .find(|order| order.key == key)
        // 없는 주문도 상세만의 거부로 알린다. 표 전체의 권한은 그대로다.
        .ok_or_else(|| ApiError::new(Code::DetailDenied).with_status(StatusCode::NOT_FOUND))?;
    // 목록에서 단추를 막아도 주소로 직접 요청할 수 있다.
    if access.denies_row(order, Action::Detail) {
        return Err(Code::DetailDenied.into());
    }
    Ok(order.to_json(&access.visible()))
}

#[derive(Deserialize)]
struct VerifyRequest {
    keys: Vec<String>,
    query: QueryInput,
}

pub async fn verify(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let body = Body::read(&headers, bytes)?;
    let request_id = body.request_id.clone();
    let check = || -> ApiResult<Value> {
        let request: VerifyRequest = body.parse()?;
        let inner = state.lock();
        let access = inner.access_of(user);
        access.require_read()?;
        let query = Query::check(request.query, &access)?;
        let orders = inner.rows_for(&access);
        let matched: HashSet<&str> = query
            .apply(&orders, &access)?
            .iter()
            .filter(|order| !access.denies_row(order, Action::Select))
            .map(|order| order.key.as_str())
            .collect();
        let mut seen = HashSet::new();
        let keys: Vec<&String> = request
            .keys
            .iter()
            .filter(|key| matched.contains(key.as_str()) && seen.insert(key.as_str()))
            .collect();
        Ok(json!({ "keys": keys }))
    };
    check()
        .map(Json)
        .map_err(|error| error.with_request_id(&request_id))
}
