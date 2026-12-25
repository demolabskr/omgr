//! 판매 자료. 묶은 표와 피벗의 요청에 답한다. 묶고 집계하는 일은 `omgr-query`가 한다.
//!
//! 자료는 화면의 `sales.js`와 같은 난수로 만들어 브라우저에서 계산한 결과와 견줄 수 있다.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};

use axum::Json;
use axum::body::Bytes;
use axum::extract::Query as Params;
use axum::extract::rejection::BytesRejection;
use axum::http::HeaderMap;
use omgr_query::{
    Condition, Field, FieldType, GroupAsked, GroupView, Line, PivotPlan, PivotSpot, Query, Rows,
    Sort, Table, Value as Cell, ValueRef, pivot_rows, run,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::access::{User, identify};
use crate::error::{ApiError, ApiResult, Body, Code};

const MOST: usize = 1_000;
/// 만들어 주는 자료의 크기. 아무 수나 받으면 요청 하나로 메모리를 다 쓸 수 있다.
const SIZES: [usize; 3] = [11, 1_200, 1_000_000];
const KEYS: [&str; 8] = [
    "region", "kind", "state", "manager", "ordered", "quantity", "price", "amount",
];
/// `choi`는 집계만 볼 수 있고 원본 행은 받지 못한다. `park`에게는 담당이 없다.
const SUMMARY_ONLY: &str = "choi";
const NO_MANAGER: &str = "park";

fn day(at: usize) -> String {
    const LENGTHS: [usize; 12] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let (mut year, mut left) = (2025, at);
    while left >= 365 {
        left -= 365;
        year += 1;
    }
    let mut month = 0;
    while left >= LENGTHS[month] {
        left -= LENGTHS[month];
        month += 1;
    }
    format!("{year}-{:02}-{:02}", month + 1, left + 1)
}

fn small() -> Vec<[Cell; 8]> {
    let text = |text: &str| Cell::Text(text.into());
    let spots = [
        ("서울", "도서", 3),
        ("서울", "문구", 2),
        ("부산", "도서", 1),
        ("부산", "문구", 4),
    ];
    let mut rows = Vec::new();
    for (region, kind, count) in spots {
        for _ in 0..count {
            let at = rows.len() + 1;
            rows.push([
                text(region),
                text(kind),
                text("done"),
                text("김하늘"),
                Cell::Text(format!("2026-03-{at:02}")),
                Cell::Number(at as f64),
                Cell::Number(1000.0),
                Cell::Number(1000.0 * at as f64),
            ]);
        }
    }
    rows.push([
        text("서울"),
        text("도서"),
        text("wait"),
        text("이바다"),
        text("2026-04-01"),
        Cell::Number(5.0),
        Cell::Number(1000.0),
        Cell::Number(5000.0),
    ]);
    rows
}

/// 화면과 같은 소수 계산이어야 같은 자료가 나온다.
fn many(count: usize) -> Vec<[Cell; 8]> {
    const REGIONS: [&str; 5] = ["서울", "부산", "대구", "광주", "제주"];
    const KINDS: [&str; 4] = ["도서", "문구", "생활", "전자"];
    const STATES: [&str; 3] = ["done", "sent", "wait"];
    const MANAGERS: [Option<&str>; 5] = [
        Some("김하늘"),
        Some("이바다"),
        Some("박구름"),
        Some("최나무"),
        None,
    ];
    let mut at = 20_260_101.0_f64;
    let mut roll = |size: usize| {
        at = (at * 1_103_515_245.0 + 12_345.0) % 2_147_483_648.0;
        (at / 2_147_483_648.0 * size as f64) as usize
    };
    let text = |text: &str| Cell::Text(text.into());
    (0..count)
        .map(|_| {
            let price = 1000 * (3 + roll(60));
            let quantity = 1 + roll(9);
            [
                text(REGIONS[roll(5)]),
                text(KINDS[roll(4)]),
                text(STATES[roll(3)]),
                MANAGERS[roll(5)].map_or(Cell::Null, text),
                Cell::Text(day(roll(700))),
                Cell::Number(quantity as f64),
                Cell::Number(price as f64),
                Cell::Number((price * quantity) as f64),
            ]
        })
        .collect()
}

/// 한 번 만든 자료는 다시 쓴다.
fn table(count: usize) -> ApiResult<Arc<Table>> {
    static MADE: LazyLock<Mutex<HashMap<usize, Arc<Table>>>> = LazyLock::new(Mutex::default);
    if !SIZES.contains(&count) {
        return Err(Code::QueryInvalid.into());
    }
    let mut made = MADE.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(table) = made.get(&count) {
        return Ok(Arc::clone(table));
    }
    let rows = if count == SIZES[0] {
        small()
    } else {
        many(count)
    };
    let name = |at: usize| {
        if count == SIZES[0] {
            format!("d-{}", at + 1)
        } else {
            format!("s-{:06}", at + 1)
        }
    };
    let keys = (0..rows.len()).map(name).collect();
    let mut columns: Vec<Vec<Cell>> = KEYS
        .iter()
        .map(|_| Vec::with_capacity(rows.len()))
        .collect();
    for row in rows {
        for (column, cell) in columns.iter_mut().zip(row) {
            column.push(cell);
        }
    }
    let table = Arc::new(Table::new(keys, columns).map_err(|_| Code::ResponseInvalid)?);
    made.insert(count, Arc::clone(&table));
    Ok(table)
}

/// 그 사용자가 볼 수 있는 열만 담은 자료. 볼 수 없는 열은 이름으로도 순번으로도 닿지 않는다.
struct Shown {
    table: Arc<Table>,
    fields: Vec<Field>,
    places: Vec<usize>,
}

impl Shown {
    fn new(user: User, count: usize) -> ApiResult<Self> {
        let places: Vec<usize> = (0..KEYS.len())
            .filter(|at| KEYS[*at] != "manager" || user != NO_MANAGER)
            .collect();
        let field = |at: &usize| Field {
            key: KEYS[*at].into(),
            kind: match KEYS[*at] {
                "quantity" | "price" | "amount" => FieldType::Number,
                "ordered" => FieldType::Date,
                "manager" => FieldType::Text,
                _ => FieldType::Select,
            },
            searchable: KEYS[*at] == "manager",
            filterable: true,
            sortable: true,
            parents: BTreeMap::new(),
        };
        Ok(Self {
            table: table(count)?,
            fields: places.iter().map(field).collect(),
            places,
        })
    }

    fn find(&self, query: &Query<'_>) -> ApiResult<Vec<usize>> {
        run(self, &self.fields, query).map_err(|_| self.refuse())
    }

    /// 볼 수 없는 열을 썼을 수 있으므로 지금 볼 수 있는 열을 함께 알린다.
    fn refuse(&self) -> ApiError {
        let shown = self.places.iter().map(|place| KEYS[*place]);
        ApiError::new(Code::QueryInvalid).with_columns(shown.chain(["id"]).collect())
    }

    fn row(&self, at: usize) -> Value {
        let mut row = Map::from_iter([("id".to_owned(), self.key(at).into())]);
        for (place, field) in self.fields.iter().enumerate() {
            let value = match self.value(at, place) {
                ValueRef::Null => Value::Null,
                ValueRef::Bool(value) => value.into(),
                ValueRef::Number(value) => value.into(),
                ValueRef::Text(value) => value.into(),
                ValueRef::List(values) => values.into(),
            };
            row.insert(field.key.clone(), value);
        }
        Value::Object(row)
    }

    fn columns(&self) -> Vec<&str> {
        let shown = self.fields.iter().map(|field| field.key.as_str());
        shown.chain(["id"]).collect()
    }
}

impl Rows for Shown {
    fn len(&self) -> usize {
        self.table.len()
    }

    fn key(&self, row: usize) -> &str {
        self.table.key(row)
    }

    fn value(&self, row: usize, field: usize) -> ValueRef<'_> {
        self.table.value(row, self.places[field])
    }
}

#[derive(Deserialize)]
pub struct Sized {
    #[serde(default = "Sized::usual")]
    rows: usize,
}

impl Sized {
    const fn usual() -> usize {
        1_200
    }
}

#[derive(Deserialize)]
struct Asked {
    #[serde(default)]
    search: String,
    #[serde(default)]
    filters: BTreeMap<String, String>,
    condition: Option<Condition>,
    #[serde(default)]
    sort: Vec<Sort>,
}

impl Asked {
    fn query(&self) -> Query<'_> {
        Query {
            search: &self.search,
            filters: &self.filters,
            condition: self.condition.as_ref(),
            sort: &self.sort,
            calendar: None,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageRequest {
    #[serde(flatten)]
    query: Asked,
    page: usize,
    page_size: usize,
    tree: Option<GroupAsked>,
}

/// 표의 `loadPage`. 묶었으면 보이는 줄만, 아니면 원본 행의 한 쪽을 준다.
pub async fn query(
    headers: HeaderMap,
    Params(sized): Params<Sized>,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    if user == SUMMARY_ONLY {
        return Err(Code::AccessDenied.into());
    }
    let request: PageRequest = Body::read(&headers, bytes)?.parse()?;
    let (page, size) = (request.page, request.page_size);
    if page == 0 || size == 0 || size > MOST {
        return Err(Code::QueryInvalid.into());
    }
    let shown = Shown::new(user, sized.rows)?;
    let query = request.query.query();
    let from = (page - 1).saturating_mul(size);
    let mut answer = if let Some(asked) = &request.tree {
        let view = GroupView::new(&shown, &shown.fields, &query, &asked.group)
            .map_err(|_| Code::QueryInvalid)?;
        let part = view
            .page(&shown, &shown.fields, asked, from, size)
            .map_err(|_| Code::QueryInvalid)?;
        let line = |line: &Line<'_>| match line {
            Line::Row(at) => shown.row(*at),
            Line::Heading(key) => json!({ "id": key }),
        };
        json!({
            "rows": part.lines.iter().map(line).collect::<Vec<_>>(),
            "nodes": part.nodes, "above": part.above, "total": part.total, "matched": part.matched,
        })
    } else {
        let found = shown.find(&query)?;
        let part = found.iter().skip(from).take(size);
        json!({ "rows": part.map(|at| shown.row(*at)).collect::<Vec<_>>(), "total": found.len() })
    };
    answer["page"] = page.into();
    answer["pageSize"] = size.into();
    answer["columns"] = json!(shown.columns());
    answer["resultId"] = format!("sales-{user}-{}", sized.rows).into();
    answer["permissions"] = json!({ "read": true, "search": true, "sort": true, "filter": true });
    Ok(Json(answer))
}

#[derive(Deserialize)]
struct PivotRequest {
    query: Asked,
    plan: PivotPlan,
    /// 차트가 고른 행만 세라고 할 때. 피벗은 보내지 않는다.
    selection: Option<Picked>,
}

/// 고른 행. `all`이면 조건에 맞는 전체에서 `keys`를 뺀 것이다.
#[derive(Deserialize)]
struct Picked {
    all: bool,
    keys: HashSet<String>,
}

/// 피벗의 집계. 원본 행과 그 키는 싣지 않는다.
pub async fn pivot(
    headers: HeaderMap,
    Params(sized): Params<Sized>,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let request: PivotRequest = Body::read(&headers, bytes)?.parse()?;
    let shown = Shown::new(user, sized.rows)?;
    let mut found = shown.find(&request.query.query())?;
    if let Some(picked) = &request.selection {
        // 원본을 볼 수 없는 사용자가 행을 하나씩 골라 값을 알아내지 못하게 한다.
        if user == SUMMARY_ONLY {
            return Err(Code::AccessDenied.into());
        }
        found.retain(|at| picked.keys.contains(shown.key(*at)) != picked.all);
    }
    let answer = omgr_query::pivot(&shown, &shown.fields, &found, &request.plan)
        .map_err(|_| shown.refuse())?;
    let mut answer = serde_json::to_value(answer).map_err(|_| Code::ResponseInvalid)?;
    answer["fields"] = json!(shown.columns());
    answer["detail"] = (user != SUMMARY_ONLY).into();
    Ok(Json(answer))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DetailRequest {
    query: Asked,
    plan: PivotPlan,
    spot: PivotSpot,
    #[serde(default)]
    sort: Vec<Sort>,
    page: usize,
    page_size: usize,
}

/// 피벗의 한 자리에 든 원본 행. 원본을 볼 권한을 다시 확인하고 한 쪽만 준다.
pub async fn detail(
    headers: HeaderMap,
    Params(sized): Params<Sized>,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    if user == SUMMARY_ONLY {
        return Err(Code::AccessDenied.into());
    }
    let mut request: DetailRequest = Body::read(&headers, bytes)?.parse()?;
    let (page, size) = (request.page, request.page_size);
    if page == 0 || size == 0 || size > MOST {
        return Err(Code::QueryInvalid.into());
    }
    let shown = Shown::new(user, sized.rows)?;
    request.query.sort = request.sort;
    let found = shown.find(&request.query.query())?;
    let members = pivot_rows(&shown, &shown.fields, &found, &request.plan, &request.spot)
        .map_err(|_| shown.refuse())?;
    let part = members
        .iter()
        .skip((page - 1).saturating_mul(size))
        .take(size);
    Ok(Json(json!({
        "rows": part.map(|at| shown.row(*at)).collect::<Vec<_>>(),
        "total": members.len(), "page": page, "pageSize": size, "columns": shown.columns(),
        "resultId": format!("sales-detail-{user}-{}", sized.rows),
        "permissions": { "read": true, "search": true, "sort": true, "filter": true },
    })))
}
