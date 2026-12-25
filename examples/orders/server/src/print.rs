//! 인쇄할 대상의 확인과 행. 브라우저가 고른 범위를 그대로 믿지 않고 두 요청에서 모두 다시 정한다.

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::extract::rejection::BytesRejection;
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::access::{Action, User, identify};
use crate::api::result_id;
use crate::audit::{self, Note, Outcome, REASON_LIMIT, outcome_of};
use crate::error::{ApiResult, Body, Code};
use crate::exports::{Scope, Target};
use crate::orders::{Column, Order, Query, QueryInput};
use crate::state::{AppState, Inner};

/// 브라우저에 한 번에 보내는 행의 수.
const LIMIT: usize = 2000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrintRequest {
    scope: Scope,
    query: QueryInput,
    keys: Option<Vec<String>>,
    excluded_keys: Option<Vec<String>>,
    /// 화면이 본 결과. 그 뒤에 자료나 권한이 바뀌었으면 거절한다.
    result_id: Option<String>,
    columns: Vec<String>,
    #[serde(default)]
    reason: String,
}

impl PrintRequest {
    /// 셀 값 없이 범위와 사유만 남긴다.
    fn note(&self) -> Note {
        Note {
            scope: Some(self.scope.name().to_owned()),
            reason: (!self.reason.is_empty()).then(|| self.reason.clone()),
            ..Note::default()
        }
    }
}

struct Printed {
    /// 다시 물었을 때 달라졌는지 화면이 견준다.
    result_id: String,
    columns: Vec<Column>,
    rows: Vec<Order>,
    /// 인쇄를 막은 행이라 뺀 수.
    excluded: usize,
}

fn target(inner: &Inner, user: User, request: PrintRequest) -> ApiResult<Printed> {
    let access = inner.access_of(user);
    access.require_print()?;
    if request.reason.chars().count() > REASON_LIMIT {
        return Err(Code::QueryInvalid.into());
    }
    // 없는 열과 볼 수 없는 열은 같은 답을 한다.
    let columns: Vec<Column> = request
        .columns
        .iter()
        .map(|key| {
            Column::parse(key)
                .filter(|column| access.can_see(*column))
                .ok_or(Code::PrintDenied)
        })
        .collect::<Result<_, _>>()?;
    let query = Query::check(request.query, &access)?;
    let id = result_id(inner, user, &query);
    // `everything`은 화면의 결과와 조건이 다르므로 견줄 수 없다.
    if request.scope != Scope::Everything && request.result_id.as_ref() != Some(&id) {
        return Err(Code::PrintScopeChanged.into());
    }
    let target = Target::read(request.scope, request.keys, request.excluded_keys)?;
    let orders = inner.rows_for(&access);
    let mut rows = target.pick(query.apply(&orders, &access)?, &access);
    if !target.complete(rows.len()) {
        return Err(Code::PrintScopeChanged.into());
    }
    let asked = rows.len();
    rows.retain(|order| !access.denies_row(order, Action::Print));
    if rows.len() > LIMIT {
        return Err(Code::PrintLimit.into());
    }
    if columns.is_empty() || rows.is_empty() {
        return Err(Code::PrintNoRows.into());
    }
    Ok(Printed {
        result_id: id,
        columns,
        excluded: asked - rows.len(),
        rows: rows.into_iter().cloned().collect(),
    })
}

fn answer(
    state: &AppState,
    headers: &HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
    make: impl FnOnce(&mut Inner, User, Printed, Note) -> Value,
) -> ApiResult<Json<Value>> {
    let user = identify(headers)?;
    let request: PrintRequest = Body::read(headers, bytes)?.parse()?;
    let note = request.note();
    let mut inner = state.lock();
    match target(&inner, user, request) {
        Ok(target) => Ok(Json(make(&mut inner, user, target, note))),
        Err(error) => {
            let note = Note {
                code: Some(error.code().name()),
                ..note
            };
            let outcome = outcome_of(error.code());
            audit::record(&mut inner, user, audit::Action::Print, outcome, note);
            Err(error)
        }
    }
}

/// 준비할 때와 인쇄 창을 열기 직전에 화면이 부른다.
pub async fn check(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    answer(&state, &headers, bytes, |_, _, target, _| {
        let columns: Vec<&str> = target.columns.iter().map(|column| column.key()).collect();
        json!({ "resultId": target.result_id, "count": target.rows.len(), "columns": columns, "excluded": target.excluded })
    })
}

/// 인쇄할 행. 행을 넘긴 것까지가 서버가 아는 사실이라 «시작»으로 남긴다.
pub async fn rows(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    answer(&state, &headers, bytes, |inner, user, target, note| {
        let access = inner.access_of(user);
        let rows: Vec<Value> = target
            .rows
            .iter()
            .map(|order| order.to_json(&target.columns))
            .collect();
        let note = Note {
            count: Some(rows.len()),
            ..note
        };
        audit::record(inner, user, audit::Action::Print, Outcome::Started, note);
        json!({ "rows": rows, "masked": access.masked_keys() })
    })
}
