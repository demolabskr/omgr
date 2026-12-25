//! 표의 찾기. 지금 조건에 맞는 모든 주문에서 화면에 보이는 글자로 찾는다.

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::extract::rejection::BytesRejection;
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::access::{User, identify};
use crate::error::{ApiResult, Body, Code};
use crate::orders::{Cell, Column, Order, Query, QueryInput};
use crate::state::{AppState, Inner};

/// 한 번에 돌려주는 셀의 수.
const FOUND_LIMIT: usize = 1000;
const TEXT_LIMIT: usize = 200;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FindRequest {
    query: QueryInput,
    find: Find,
    columns: Vec<String>,
    limit: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Find {
    text: String,
    case_sensitive: bool,
    whole: bool,
    /// 이 예제의 서버는 정규식을 받지 않는다. 화면에서도 `regex: false`로 끈다.
    regex: bool,
}

impl Find {
    fn matches(&self, shown: &str) -> bool {
        let fold = |text: &str| {
            if self.case_sensitive {
                text.to_owned()
            } else {
                text.to_lowercase()
            }
        };
        let (shown, wanted) = (fold(shown), fold(&self.text));
        if self.whole {
            shown == wanted
        } else {
            shown.contains(&wanted)
        }
    }
}

pub async fn find(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let body = Body::read(&headers, bytes)?;
    let request_id = body.request_id.clone();
    body.parse()
        .and_then(|request| search(&state.lock(), user, &request))
        .map(Json)
        .map_err(|error| error.with_request_id(&request_id))
}

fn search(inner: &Inner, user: User, request: &FindRequest) -> ApiResult<Value> {
    let access = inner.access_of(user);
    access.require_read()?;
    let text = &request.find.text;
    if request.find.regex
        || text.is_empty()
        || text.chars().count() > TEXT_LIMIT
        || !access.permissions.search
    {
        return Err(Code::QueryInvalid.into());
    }
    // 없는 열과 볼 수 없는 열은 같은 답을 한다.
    let columns = request
        .columns
        .iter()
        .map(|key| Column::parse(key).filter(|column| access.can_see(*column)))
        .collect::<Option<Vec<Column>>>()
        .ok_or(Code::QueryInvalid)?;
    let query = Query::check(request.query.clone(), &access)?;
    // 가릴 열은 이미 가린 글자다. 원문으로 찾아 값을 짐작하게 하지 않는다.
    let orders = inner.rows_for(&access);
    let visible = access.visible();
    let found: Vec<(usize, &Order, Column)> = query
        .apply(&orders, &access)?
        .into_iter()
        .enumerate()
        .flat_map(|(index, order)| columns.iter().map(move |column| (index, order, *column)))
        .filter(|(_, order, column)| request.find.matches(&shown(order, *column)))
        .collect();
    let limit = request.limit.min(FOUND_LIMIT);
    let matches: Vec<Value> = found
        .iter()
        .take(limit)
        .map(|(index, order, column)| {
            json!({ "key": order.key, "column": column.key(), "index": index, "row": order.to_json(&visible) })
        })
        .collect();
    let mut answer = json!({
        "total": found.len(),
        "matches": matches,
        "masked": access.masked_keys(),
    });
    if let Some(judged) = access.judge(found.iter().take(limit).map(|(_, order, _)| *order)) {
        answer["access"] = judged;
    }
    Ok(answer)
}

/// 화면에 보이는 글자. 금액은 세 자리마다 쉼표를 찍는다.
fn shown(order: &Order, column: Column) -> String {
    match order.cell(column) {
        Cell::Text(text) => text.to_owned(),
        Cell::Number(number) if column == Column::Amount => grouped(number),
        Cell::Number(number) => number.to_string(),
    }
}

fn grouped(number: i64) -> String {
    let digits = number.unsigned_abs().to_string();
    let mut text = String::new();
    if number < 0 {
        text.push('-');
    }
    for (at, digit) in digits.chars().enumerate() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            text.push(',');
        }
        text.push(digit);
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn amounts_are_grouped_like_the_screen() {
        assert_eq!(
            [0, 999, 1000, -1_234_567].map(grouped),
            ["0", "999", "1,000", "-1,234,567"]
        );
    }
}
