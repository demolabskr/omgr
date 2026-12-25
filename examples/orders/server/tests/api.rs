//! 조회, 편집, 파일과 권한의 서버 쪽 판정.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::io::Cursor;
use std::path::PathBuf;
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{HeaderMap, Request, StatusCode, header};
use calamine::{Data, Reader, Xlsx};
use omgr_example_orders::{AppState, app};
use serde_json::{Value, json};
use tower::ServiceExt;

const COLUMNS: [&str; 5] = ["code", "item", "quantity", "amount", "memo"];

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn server() -> Router {
    app(AppState::new(), root())
}

async fn send(app: &Router, request: Request<Body>) -> (StatusCode, HeaderMap, Vec<u8>) {
    let response = app.clone().oneshot(request).await.unwrap();
    let (parts, body) = response.into_parts();
    let bytes = to_bytes(body, usize::MAX).await.unwrap().to_vec();
    (parts.status, parts.headers, bytes)
}

async fn call(app: &Router, user: &str, method: &str, path: &str, body: Value) -> (u16, Value) {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, "127.0.0.1:4173")
        .header(header::CONTENT_TYPE, "application/json");
    if !user.is_empty() {
        request = request.header("x-demo-user", user);
    }
    let body = if body.is_null() {
        Body::empty()
    } else {
        Body::from(body.to_string())
    };
    let (status, headers, bytes) = send(app, request.body(body).unwrap()).await;
    assert_eq!(headers[header::CACHE_CONTROL], "no-store", "{path}");
    assert!(!headers.contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));
    let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status.as_u16(), value)
}

async fn demo(app: &Router, body: Value) {
    let (status, value) = call(app, "", "POST", "/api/demo", body).await;
    assert_eq!(status, 200, "{value}");
}

fn page(search: &str, filters: Value, sort: Value, page: u64, size: u64) -> Value {
    json!({ "requestId": 7, "search": search, "filters": filters, "condition": null, "sort": sort,
            "page": page, "pageSize": size })
}

fn books() -> Value {
    json!({ "search": "", "filters": { "category": "도서" },
            "condition": null, "sort": [{ "key": "code", "direction": "asc" }] })
}

async fn load(app: &Router, user: &str, query: &Value, number: u64, size: u64) -> (u16, Value) {
    let mut body = query.clone();
    body["requestId"] = json!(1);
    body["page"] = json!(number);
    body["pageSize"] = json!(size);
    call(app, user, "POST", "/api/orders/query", body).await
}

/// 현재 `resultId`를 받아 확인 요청을 만든다.
async fn prepare_body(app: &Router, user: &str, keys: Value, columns: &[&str]) -> Value {
    let (status, result) = load(app, user, &books(), 1, 30).await;
    assert_eq!(status, 200, "{result}");
    let scope = if keys.is_null() { "all" } else { "selected" };
    json!({ "scope": scope, "query": books(), "keys": keys, "columns": columns,
            "resultId": result["resultId"] })
}

async fn prepare(app: &Router, user: &str, keys: Value) -> String {
    let body = prepare_body(app, user, keys, &COLUMNS).await;
    let (status, value) = call(app, user, "POST", "/api/exports/prepare", body).await;
    assert_eq!(status, 200, "{value}");
    value["confirmationId"].as_str().unwrap().to_owned()
}

async fn start(app: &Router, user: &str, key: &str, confirmation: &str) -> (u16, Value) {
    let body = json!({ "requestKey": key, "confirmationId": confirmation });
    call(app, user, "POST", "/api/exports", body).await
}

async fn download(app: &Router, user: &str, job: &Value) -> (StatusCode, HeaderMap, Vec<u8>) {
    let path = format!("/api/exports/{}/file", job["jobId"].as_str().unwrap());
    let request = Request::builder()
        .uri(path)
        .header(header::HOST, "localhost")
        .header("x-demo-user", user)
        .body(Body::empty())
        .unwrap();
    send(app, request).await
}

async fn download_code(app: &Router, user: &str, job: &Value) -> (u16, String) {
    let (status, headers, bytes) = download(app, user, job).await;
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    let value: Value = serde_json::from_slice(&bytes).unwrap();
    (status.as_u16(), value["code"].as_str().unwrap().to_owned())
}

async fn status_of(app: &Router, user: &str, job: &Value) -> (u16, Value) {
    let path = format!("/api/exports/{}", job["jobId"].as_str().unwrap());
    call(app, user, "GET", &path, Value::Null).await
}

fn sheet(bytes: Vec<u8>) -> Vec<Vec<Data>> {
    let mut workbook: Xlsx<_> = Xlsx::new(Cursor::new(bytes)).unwrap();
    let formulas = workbook.worksheet_formula("주문").unwrap();
    assert!(
        formulas
            .used_cells()
            .all(|(_, _, formula)| formula.is_empty())
    );
    let range = workbook.worksheet_range("주문").unwrap();
    range.rows().map(<[Data]>::to_vec).collect()
}

fn text(value: &str) -> Data {
    Data::String(value.to_owned())
}

async fn file_rows(app: &Router, user: &str, keys: Value) -> Vec<Vec<Data>> {
    let confirmation = prepare(app, user, keys).await;
    let (status, job) = start(app, user, &confirmation, &confirmation).await;
    assert_eq!(
        (status, job["status"].as_str()),
        (200, Some("done")),
        "{job}"
    );
    let (status, headers, bytes) = download(app, user, &job).await;
    assert_eq!(status, 200);
    assert_eq!(
        headers[header::CONTENT_TYPE],
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    assert!(
        headers[header::CONTENT_DISPOSITION]
            .to_str()
            .unwrap()
            .starts_with("attachment")
    );
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    sheet(bytes)
}

#[tokio::test]
async fn ac407_pages_search_and_invalid_queries() {
    let app = server();
    let (_, first) = load(&app, "kim", &books(), 1, 30).await;
    assert_eq!(first["total"], 135);
    assert_eq!(first["rows"].as_array().unwrap().len(), 30);
    let (_, last) = load(&app, "kim", &books(), 5, 30).await;
    assert_eq!(last["rows"].as_array().unwrap().len(), 15);
    for number in [6, u64::MAX] {
        let (status, beyond) = load(&app, "kim", &books(), number, 500).await;
        assert_eq!(status, 200);
        assert_eq!(beyond["rows"], json!([]));
        assert_eq!(
            (&beyond["total"], &beyond["page"]),
            (&json!(135), &json!(number))
        );
    }
    let body = page("  sample atlas ", json!({}), json!([]), 1, 10);
    let (_, found) = call(&app, "kim", "POST", "/api/orders/query", body).await;
    assert_eq!(found["total"], 27);
    let body = page("가상 소설", json!({}), json!([]), 1, 10);
    let (_, korean) = call(&app, "kim", "POST", "/api/orders/query", body).await;
    assert_eq!(korean["total"], 27);
    assert_ne!(korean["resultId"], found["resultId"]);
    assert!(!korean["resultId"].as_str().unwrap().contains("소설"));
    let (_, again) = load(&app, "kim", &books(), 2, 10).await;
    assert_eq!(again["resultId"], first["resultId"]);
    let (_, other) = load(&app, "lee", &books(), 1, 30).await;
    assert_ne!(other["resultId"], first["resultId"]);

    let none = json!({});
    for body in [
        page("", none.clone(), json!([]), 0, 30),
        page("", none.clone(), json!([]), 1, 31),
        page("", json!({ "nope": "x" }), json!([]), 1, 30),
        page("", none.clone(), Value::Null, 1, 30),
        page(
            "",
            none.clone(),
            json!([{ "key": "nope", "direction": "asc" }]),
            1,
            30,
        ),
        json!({ "requestId": 7, "page": "1" }),
    ] {
        let (status, value) = call(&app, "kim", "POST", "/api/orders/query", body).await;
        assert_eq!(
            (status, &value["code"], &value["requestId"]),
            (400, &json!("QUERY_INVALID"), &json!(7))
        );
    }
}

#[tokio::test]
async fn ac410_permissions_and_hidden_columns() {
    let app = server();
    let (status, value) = call(&app, "", "GET", "/api/session", Value::Null).await;
    assert_eq!((status, &value["code"]), (401, &json!("SESSION_EXPIRED")));
    assert_eq!(value["requestId"], Value::Null);
    let (status, _) = call(&app, "who", "GET", "/api/session", Value::Null).await;
    assert_eq!(status, 401);
    let (status, value) = load(&app, "none", &books(), 1, 30).await;
    assert_eq!((status, &value["code"]), (403, &json!("ACCESS_DENIED")));

    let (_, result) = load(&app, "park", &books(), 1, 500).await;
    let rows = result["rows"].as_array().unwrap();
    assert!(rows.iter().all(|row| row.get("contact").is_none()));
    assert!(
        !result["columns"]
            .as_array()
            .unwrap()
            .contains(&json!("contact"))
    );
    let (_, one) = call(&app, "park", "GET", "/api/orders/ord-0002", Value::Null).await;
    assert!(one.get("contact").is_none() && one["code"] == "0002");
    let body = page("010-0000", json!({}), json!([]), 1, 30);
    let (_, hidden) = call(&app, "park", "POST", "/api/orders/query", body).await;
    assert_eq!(hidden["total"], 0);
    let body = page(
        "",
        json!({}),
        json!([{ "key": "contact", "direction": "asc" }]),
        1,
        30,
    );
    let (status, _) = call(&app, "park", "POST", "/api/orders/query", body).await;
    assert_eq!(status, 400);
    let body = prepare_body(&app, "park", Value::Null, &["contact"]).await;
    let (status, value) = call(&app, "park", "POST", "/api/exports/prepare", body).await;
    assert_eq!((status, &value["code"]), (403, &json!("EXPORT_DENIED")));

    let (status, value) = call(&app, "choi", "GET", "/api/orders/ord-0001", Value::Null).await;
    assert_eq!((status, &value["code"]), (403, &json!("DETAIL_DENIED")));
    let body = prepare_body(&app, "choi", Value::Null, &COLUMNS).await;
    let (status, value) = call(&app, "choi", "POST", "/api/exports/prepare", body).await;
    assert_eq!((status, &value["code"]), (403, &json!("EXPORT_DENIED")));

    // 파일을 만든 뒤 권한을 회수한다.
    let confirmation = prepare(&app, "kim", Value::Null).await;
    let (_, job) = start(&app, "kim", "k1", &confirmation).await;
    for (change, code) in [
        (json!({ "user": "kim", "export": false }), "EXPORT_DENIED"),
        (
            json!({ "user": "kim", "export": true, "hidden": ["memo"] }),
            "EXPORT_DENIED",
        ),
        (json!({ "user": "kim", "read": false }), "ACCESS_DENIED"),
    ] {
        demo(&app, json!({ "permissions": change })).await;
        assert_eq!(
            download_code(&app, "kim", &job).await,
            (403, code.to_owned())
        );
        let (status, _) = start(&app, "kim", "k1", &confirmation).await;
        assert_eq!(status, 403);
    }
    demo(&app, json!({ "reset": true })).await;
    let (status, _) = status_of(&app, "kim", &job).await;
    assert_eq!(status, 404);
}

/// 파일에 없는 열이라도 그 열로 골랐다면 어떤 행이 맞는지 드러난다.
#[tokio::test]
async fn ac410_losing_a_condition_column_blocks_the_file() {
    let app = server();
    let mut body = prepare_body(&app, "kim", Value::Null, &["code"]).await;
    body["query"]["condition"] = json!({ "key": "contact", "op": "endsWith", "value": "0001" });
    let (_, shown) = load(&app, "kim", &body["query"], 1, 30).await;
    body["resultId"] = shown["resultId"].clone();
    let (status, prepared) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
    assert_eq!((status, &prepared["count"]), (200, &json!(1)));
    let confirmation = prepared["confirmationId"].as_str().unwrap();
    let (_, job) = start(&app, "kim", "hidden", confirmation).await;
    let change = json!({ "permissions": { "user": "kim", "hidden": ["contact"] } });
    // 빠른 검색으로 찾은 파일도 같다.
    let mut body = prepare_body(&app, "kim", Value::Null, &["code"]).await;
    body["query"]["search"] = json!("010-0000-0001");
    let (_, shown) = load(&app, "kim", &body["query"], 1, 30).await;
    body["resultId"] = shown["resultId"].clone();
    let (_, prepared) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
    let confirmation = prepared["confirmationId"].as_str().unwrap();
    let (_, searched) = start(&app, "kim", "searched", confirmation).await;
    demo(&app, change).await;
    for job in [job, searched] {
        assert_eq!(
            download_code(&app, "kim", &job).await,
            (403, "EXPORT_DENIED".into())
        );
    }
}

#[tokio::test]
async fn 커서로_끝까지_받으면_쪽으로_받은_것과_같다() {
    let app = server();
    let sort = json!([{ "key": "quantity", "direction": "desc" }]);
    let mut seen = Vec::new();
    let mut cursor = Value::Null;
    for number in 1..=20 {
        let mut body = page("", json!({}), sort.clone(), number, 100);
        body["cursor"] = cursor;
        let (status, answer) = call(&app, "kim", "POST", "/api/orders/query", body).await;
        assert_eq!(status, 200);
        assert!(answer.get("total").is_none());
        seen.extend(answer["rows"].as_array().unwrap().clone());
        cursor = answer["next"].clone();
        if cursor.is_null() {
            break;
        }
    }
    let mut paged = Vec::new();
    for number in 1..=13 {
        let body = page("", json!({}), sort.clone(), number, 100);
        let (_, answer) = call(&app, "kim", "POST", "/api/orders/query", body).await;
        paged.extend(answer["rows"].as_array().unwrap().clone());
    }
    assert_eq!((seen.len(), seen == paged), (1250, true));
    let mut body = page("", json!({}), sort, 2, 100);
    body["cursor"] = json!("없는 행");
    let (status, _) = call(&app, "kim", "POST", "/api/orders/query", body).await;
    assert_eq!(status, 400);
}

#[tokio::test]
async fn ac413_ties_are_ordered_by_key_across_pages() {
    let app = server();
    for direction in ["asc", "desc"] {
        let mut seen = Vec::new();
        for number in 1..=5 {
            let query = json!({ "search": "", "filters": { "category": "도서" },
                "sort": [{ "key": "status", "direction": direction }] });
            let (_, result) = load(&app, "kim", &query, number, 30).await;
            for row in result["rows"].as_array().unwrap() {
                seen.push((
                    row["status"].as_str().unwrap().to_owned(),
                    row["key"].as_str().unwrap().to_owned(),
                ));
            }
        }
        assert!(seen.windows(2).all(|pair| {
            let (a, b) = (&pair[0], &pair[1]);
            if a.0 == b.0 {
                a.1 < b.1
            } else {
                (a.0 < b.0) == (direction == "asc")
            }
        }));
        let mut keys: Vec<_> = seen.into_iter().map(|row| row.1).collect();
        keys.sort();
        keys.dedup();
        assert_eq!(keys.len(), 135);
    }
    let body = json!({ "keys": ["ord-0002", "ord-0200", "ord-0002", "없음"], "query": books() });
    let (_, verified) = call(&app, "kim", "POST", "/api/orders/verify", body).await;
    assert_eq!(verified, json!({ "keys": ["ord-0002"] }));
}

#[tokio::test]
async fn ac409_ac416_files_keep_rows_columns_and_cell_types() {
    let app = server();
    let all = file_rows(&app, "kim", Value::Null).await;
    assert_eq!(all.len(), 136);
    let titles: Vec<Data> = ["주문 코드", "품목", "수량", "금액", "메모"]
        .map(text)
        .to_vec();
    assert_eq!(all[0], titles);
    assert_eq!(all[2][0], text("0002"));
    assert_eq!(all[2][4], text("=1+1"));
    assert_eq!(all[32][2], Data::Float(-2.0));
    assert!(matches!(all[1][3], Data::Float(_)));
    assert_eq!(all[3][4], text("+추가 포장"));
    assert_eq!(all[6][4], text("첫 줄 메모\n둘째 줄 메모"));

    let selected = file_rows(&app, "kim", json!(["ord-0060", "ord-0002", "ord-0032"])).await;
    assert_eq!(selected.len(), 4);
    assert_eq!(selected[0], titles);
    let codes: Vec<&Data> = selected[1..].iter().map(|row| &row[0]).collect();
    assert_eq!(codes, [&text("0002"), &text("0032"), &text("0060")]);
}

#[tokio::test]
async fn ac411_ac414_invalid_scope_and_changed_targets() {
    let app = server();
    let cases = [
        (json!([]), &COLUMNS[..], 400, "EXPORT_NO_ROWS"),
        (Value::Null, &[][..], 400, "EXPORT_NO_COLUMNS"),
        (Value::Null, &["nope"][..], 403, "EXPORT_DENIED"),
        (
            json!(["ord-0001", "ord-0001"]),
            &COLUMNS[..],
            400,
            "QUERY_INVALID",
        ),
        (
            json!(["ord-0001", "ord-0200"]),
            &COLUMNS[..],
            409,
            "EXPORT_SCOPE_CHANGED",
        ),
    ];
    for (keys, columns, status, code) in cases {
        let body = prepare_body(&app, "kim", keys, columns).await;
        let (got, value) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
        assert_eq!((got, value["code"].as_str()), (status, Some(code)));
    }

    // 2번과 136번을 바꾸면 건수가 같아도 확인을 다시 해야 한다.
    for keys in [Value::Null, json!(["ord-0002"])] {
        demo(&app, json!({ "reset": true })).await;
        let stale = prepare_body(&app, "kim", keys.clone(), &COLUMNS).await;
        let confirmation = prepare(&app, "kim", keys).await;
        demo(&app, json!({ "swap": true })).await;
        let (_, result) = load(&app, "kim", &books(), 1, 30).await;
        assert_eq!(result["total"], 135);
        let (status, value) = start(&app, "kim", "swap", &confirmation).await;
        assert_eq!(
            (status, &value["code"]),
            (409, &json!("EXPORT_SCOPE_CHANGED"))
        );
        let (status, value) = call(&app, "kim", "POST", "/api/exports/prepare", stale).await;
        assert_eq!(
            (status, &value["code"]),
            (409, &json!("EXPORT_SCOPE_CHANGED"))
        );
    }

    // 최초 빈 목록과 일치 없음, 서버 오류를 구분할 수 있다.
    demo(&app, json!({ "reset": true, "empty": true })).await;
    let (status, empty) = load(&app, "kim", &books(), 1, 30).await;
    assert_eq!((status, &empty["total"]), (200, &json!(0)));
    demo(
        &app,
        json!({ "empty": false, "failNext": { "route": "query", "code": "NETWORK_ERROR" } }),
    )
    .await;
    let (status, value) = load(&app, "kim", &books(), 1, 30).await;
    assert_eq!((status, &value["code"]), (503, &json!("NETWORK_ERROR")));
    assert_eq!(load(&app, "kim", &books(), 1, 30).await.0, 200);
}

#[tokio::test]
async fn ac411_failed_generation_can_be_regenerated() {
    let app = server();
    let confirmation = prepare(&app, "kim", Value::Null).await;
    demo(&app, json!({ "failGeneration": true })).await;
    let (_, failed) = start(&app, "kim", "a", &confirmation).await;
    assert_eq!(failed["status"], "failed");
    assert_eq!(failed["code"], "EXPORT_GENERATION_FAILED");
    assert_eq!(
        download_code(&app, "kim", &failed).await.1,
        "EXPORT_GENERATION_FAILED"
    );
    let (_, retried) = start(&app, "kim", "b", &confirmation).await;
    assert_eq!(retried["status"], "done");
    assert_ne!(retried["jobId"], failed["jobId"]);
}

#[tokio::test]
async fn ac415_idempotent_requests_and_lost_responses() {
    let app = server();
    let confirmation = prepare(&app, "kim", Value::Null).await;
    demo(
        &app,
        json!({ "failNext": { "route": "start", "code": "NETWORK_ERROR", "afterWork": true } }),
    )
    .await;
    let (status, value) = start(&app, "kim", "same", &confirmation).await;
    assert_eq!((status, &value["code"]), (503, &json!("NETWORK_ERROR")));
    // 자료가 바뀐 뒤에도 기존 작업을 찾는다.
    demo(&app, json!({ "swap": true })).await;
    let (status, job) = start(&app, "kim", "same", &confirmation).await;
    assert_eq!((status, &job["status"]), (200, &json!("done")));
    let (_, again) = start(&app, "kim", "same", &confirmation).await;
    assert_eq!(again["jobId"], job["jobId"]);
    let (status, value) = start(&app, "kim", "same", "c-other").await;
    assert_eq!(
        (status, &value["code"]),
        (409, &json!("EXPORT_REQUEST_CONFLICT"))
    );
    // 만든 파일은 확인 당시의 내용이다.
    let (status, _, bytes) = download(&app, "kim", &job).await;
    assert_eq!(status, 200);
    assert_eq!(sheet(bytes)[2][0], text("0002"));
    demo(
        &app,
        json!({ "failNext": { "route": "status", "code": "NETWORK_ERROR" } }),
    )
    .await;
    assert_eq!(status_of(&app, "kim", &job).await.0, 503);
    assert_eq!(status_of(&app, "kim", &job).await.1["status"], "done");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac415_concurrent_requests_create_one_queued_job() {
    let app = server();
    demo(
        &app,
        json!({ "exportMode": "queued", "exportDelayMs": 200 }),
    )
    .await;
    let confirmation = prepare(&app, "kim", Value::Null).await;
    let tasks: Vec<_> = (0..8)
        .map(|_| {
            let (app, confirmation) = (app.clone(), confirmation.clone());
            tokio::spawn(async move { start(&app, "kim", "once", &confirmation).await })
        })
        .collect();
    let mut jobs = Vec::new();
    for task in tasks {
        jobs.push(task.await.unwrap().1);
    }
    assert!(jobs.iter().all(|job| job["jobId"] == jobs[0]["jobId"]));
    assert_eq!(
        download_code(&app, "kim", &jobs[0]).await.1,
        "NETWORK_ERROR"
    );
    let mut states = Vec::new();
    loop {
        let (_, job) = status_of(&app, "kim", &jobs[0]).await;
        let state = job["status"].as_str().unwrap().to_owned();
        if states.last() != Some(&state) {
            states.push(state.clone());
        }
        if state == "done" {
            break;
        }
        assert!(states.len() <= 3);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(states, ["queued", "running", "done"]);
}

#[tokio::test]
async fn ac415_ac416_expiry_owner_and_approval() {
    let app = server();
    let confirmation = prepare(&app, "kim", Value::Null).await;
    let (_, job) = start(&app, "kim", "a", &confirmation).await;
    // 다른 사용자는 작업도 확인도 쓸 수 없다.
    assert_eq!(status_of(&app, "lee", &job).await.0, 404);
    assert_eq!(
        download_code(&app, "lee", &job).await,
        (404, "EXPORT_JOB_NOT_FOUND".to_owned())
    );
    let (_, value) = start(&app, "lee", "a", &confirmation).await;
    assert_eq!(value["code"], "EXPORT_CONFIRMATION_EXPIRED");

    demo(&app, json!({ "expireFiles": true })).await;
    assert_eq!(status_of(&app, "kim", &job).await.1["status"], "expired");
    assert_eq!(
        download_code(&app, "kim", &job).await,
        (410, "EXPORT_FILE_EXPIRED".to_owned())
    );

    demo(&app, json!({ "requires": ["approval"] })).await;
    let body = prepare_body(&app, "kim", Value::Null, &COLUMNS).await;
    let (_, prepared) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
    assert_eq!(prepared["requires"], json!(["approval"]));
    let id = &prepared["confirmationId"];
    for approval in [Value::Null, json!("wrong")] {
        let body = json!({ "requestKey": "b", "confirmationId": id, "approval": approval });
        let (status, value) = call(&app, "kim", "POST", "/api/exports", body).await;
        assert_eq!(
            (status, &value["code"]),
            (403, &json!("EXPORT_APPROVAL_REQUIRED"))
        );
    }
    let body = json!({ "requestKey": "b", "confirmationId": id, "approval": "demo-approved" });
    assert_eq!(
        call(&app, "kim", "POST", "/api/exports", body).await.1["status"],
        "done"
    );
}

#[tokio::test]
async fn ac415_lifetimes_expire_confirmations_and_files() {
    let short = app(
        AppState::with_lifetimes(Duration::ZERO, Duration::from_secs(60)),
        root(),
    );
    let confirmation = prepare(&short, "kim", Value::Null).await;
    let (status, value) = start(&short, "kim", "a", &confirmation).await;
    assert_eq!(
        (status, &value["code"]),
        (409, &json!("EXPORT_CONFIRMATION_EXPIRED"))
    );

    let short = app(
        AppState::with_lifetimes(Duration::from_secs(60), Duration::ZERO),
        root(),
    );
    let confirmation = prepare(&short, "kim", Value::Null).await;
    let (_, job) = start(&short, "kim", "a", &confirmation).await;
    assert_eq!(download_code(&short, "kim", &job).await.0, 410);
}

#[tokio::test]
async fn host_body_and_static_rules() {
    let app = server();
    for host in ["evil.example", "127.0.0.1.evil.example:80", "localhost:x"] {
        let request = Request::builder()
            .uri("/api/session")
            .header(header::HOST, host)
            .header("x-demo-user", "kim")
            .body(Body::empty())
            .unwrap();
        assert_eq!(send(&app, request).await.0, 403, "{host}");
    }
    // 사전 요청 없이 보낼 수 있는 본문 형식은 받지 않는다.
    let request = Request::post("/api/demo")
        .header(header::HOST, "localhost:4173")
        .header(header::CONTENT_TYPE, "text/plain")
        .body(Body::from(r#"{"reset":true}"#))
        .unwrap();
    assert_eq!(send(&app, request).await.0, 415);
    let request = Request::post("/api/demo")
        .header(header::HOST, "localhost")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(vec![b' '; 70_000]))
        .unwrap();
    let (status, _, bytes) = send(&app, request).await;
    assert_eq!(status, 413);
    assert!(serde_json::from_slice::<Value>(&bytes).unwrap()["code"].is_string());
    let (status, value) = call(&app, "kim", "GET", "/api/nothing", Value::Null).await;
    assert_eq!((status, &value["code"]), (404, &json!("QUERY_INVALID")));

    let temp = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join("static-root");
    std::fs::create_dir_all(temp.join("dist")).unwrap();
    std::fs::create_dir_all(temp.join("examples/orders/web")).unwrap();
    std::fs::write(temp.join("dist/a.wasm"), b"\0asm").unwrap();
    std::fs::write(temp.join("examples/orders/web/index.html"), "<p>").unwrap();
    let files = omgr_example_orders::app(AppState::new(), &temp);
    for (path, mime) in [("/dist/a.wasm", "application/wasm"), ("/", "text/html")] {
        let request = Request::get(path)
            .header(header::HOST, "127.0.0.1")
            .body(Body::empty())
            .unwrap();
        let (status, headers, _) = send(&files, request).await;
        assert_eq!(status, 200, "{path}");
        assert_eq!(headers[header::CONTENT_TYPE], mime);
    }
}

/// 대기 중에 대상이 바뀌면 건수가 같아도 파일을 만들지 않는다.
#[tokio::test]
async fn ac414_target_changed_while_queued() {
    let app = server();
    demo(&app, json!({ "exportMode": "queued", "exportDelayMs": 40 })).await;
    let confirmation = prepare(&app, "kim", Value::Null).await;
    let (_, job) = start(&app, "kim", "k1", &confirmation).await;
    demo(&app, json!({ "swap": true })).await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    let (_, state) = status_of(&app, "kim", &job).await;
    assert_eq!(state["status"], "failed");
    assert_eq!(state["code"], "EXPORT_SCOPE_CHANGED");
}

/// 오래된 작업 기록을 버려도 같은 요청 키로 두 번째 파일을 만들지 않는다.
#[tokio::test]
async fn ac415_evicted_job_is_not_recreated() {
    let app = server();
    let first = prepare(&app, "kim", json!(["ord-0002"])).await;
    let (status, _) = start(&app, "kim", "k-first", &first).await;
    assert_eq!(status, 200);
    let second = prepare(&app, "kim", json!(["ord-0003"])).await;
    for number in 0..20 {
        let (status, _) = start(&app, "kim", &format!("k{number}"), &second).await;
        assert_eq!(status, 200);
    }
    let (status, value) = start(&app, "kim", "k-first", &first).await;
    assert_eq!(
        (status, value["code"].as_str()),
        (404, Some("EXPORT_JOB_NOT_FOUND"))
    );
    let (status, value) = start(&app, "kim", "k-first", &second).await;
    assert_eq!(
        (status, value["code"].as_str()),
        (409, Some("EXPORT_REQUEST_CONFLICT"))
    );
}

#[tokio::test]
async fn ac416_same_key_with_other_approval_conflicts() {
    let app = server();
    demo(&app, json!({ "requires": ["approval"] })).await;
    let confirmation = prepare(&app, "kim", Value::Null).await;
    let body = |approval: &str| json!({ "requestKey": "k1", "confirmationId": confirmation, "approval": approval });
    let (status, _) = call(&app, "kim", "POST", "/api/exports", body("demo-approved")).await;
    assert_eq!(status, 200);
    let (status, value) = call(&app, "kim", "POST", "/api/exports", body("wrong")).await;
    assert_eq!(
        (status, value["code"].as_str()),
        (409, Some("EXPORT_REQUEST_CONFLICT"))
    );
}

async fn search(app: &Router, user: &str, change: Value) -> (u16, Value) {
    let mut query = json!({ "search": "", "filters": {}, "sort": [] });
    for (name, value) in change.as_object().unwrap() {
        query[name] = value.clone();
    }
    load(app, user, &query, 1, 500).await
}

#[tokio::test]
async fn ac138_conditions_and_sorts() {
    let app = server();
    // (분류가 도서 OR 분류가 문구) AND 수량 5 이상 AND 주문일 2026-01-01~2026-01-10
    let condition = json!({ "all": [
        { "any": [
            { "key": "category", "op": "in", "values": ["도서"] },
            { "key": "category", "op": "in", "values": ["문구"] },
        ] },
        { "key": "quantity", "op": "gte", "value": 5 },
        { "key": "orderedOn", "op": "between", "value": "2026-01-01", "to": "2026-01-10" },
        { "key": "memo", "op": "notEmpty" },
    ] });
    let sort = json!([
        { "key": "category", "direction": "desc" },
        { "key": "amount", "direction": "asc" },
    ]);
    let change = json!({ "condition": condition, "sort": sort });
    let (status, result) = search(&app, "kim", change.clone()).await;
    assert_eq!(status, 200, "{result}");
    let mut expected: Vec<(bool, u64, String)> = (1..=1250_u64)
        .filter(|n| n % 5 == 4 && n % 12 == 0 && n % 28 < 10)
        .map(|n| (n <= 135, n * 7 % 20 + 1, format!("ord-{n:04}")))
        .collect();
    expected.sort();
    assert!(expected.len() > 5 && expected[0].0 != expected[expected.len() - 1].0);
    let keys = |result: &Value| -> Vec<String> {
        let rows = result["rows"].as_array().unwrap();
        rows.iter()
            .map(|row| row["key"].as_str().unwrap().to_owned())
            .collect()
    };
    let wanted: Vec<String> = expected.into_iter().map(|row| row.2).collect();
    assert_eq!(keys(&result), wanted);

    // 정리하면 같은 조건은 같은 결과로 본다.
    let mut wrapped = change.clone();
    wrapped["condition"] = json!({ "any": [{ "all": [] }, condition] });
    let (_, same) = search(&app, "kim", wrapped).await;
    assert_eq!(same["resultId"], result["resultId"]);
    let (_, all) = search(&app, "kim", json!({})).await;
    assert_eq!(all["total"], 1250);
    assert_ne!(all["resultId"], result["resultId"]);

    let mut query = change;
    query["search"] = json!("");
    query["filters"] = json!({});
    let body = json!({ "keys": [wanted[1], "ord-0001", wanted[0]], "query": query });
    let (_, verified) = call(&app, "kim", "POST", "/api/orders/verify", body).await;
    assert_eq!(verified, json!({ "keys": [wanted[1], wanted[0]] }));

    // 초성과 낱말 여러 개. 메모와 품목에서 따로 찾는다.
    let (_, found) = search(&app, "kim", json!({ "search": "ㄱㅅ소설  메모" })).await;
    assert_eq!(found["total"], 0);
    let (_, found) = search(&app, "kim", json!({ "search": "소ㅅ ㅁㅁ" })).await;
    // 소설 27건 가운데 메모를 따로 정한 5번만 빠진다.
    assert_eq!(found["total"], 26);
}

#[tokio::test]
async fn invalid_conditions_are_query_invalid() {
    let app = server();
    let deep = (0..6).fold(
        json!({ "key": "memo", "op": "empty" }),
        |inner, _| json!({ "all": [inner] }),
    );
    let twice = json!([
        { "key": "code", "direction": "asc" },
        { "key": "code", "direction": "desc" },
    ]);
    for change in [
        json!({ "condition": { "key": "nope", "op": "empty" } }),
        json!({ "condition": { "key": "memo", "op": "like", "value": "a" } }),
        json!({ "condition": { "key": "memo" } }),
        json!({ "condition": { "key": "quantity", "op": "contains", "value": "1" } }),
        json!({ "condition": { "key": "quantity", "op": "gte", "value": "1" } }),
        json!({ "condition": { "key": "status", "op": "in", "values": [] } }),
        json!({ "condition": { "key": "amount", "op": "between", "value": 2, "to": 1 } }),
        json!({ "condition": deep }),
        json!({ "condition": [] }),
        json!({ "sort": twice }),
        json!({ "sort": { "key": "code", "direction": "asc" } }),
        json!({ "search": "가".repeat(201) }),
    ] {
        let (status, value) = search(&app, "kim", change.clone()).await;
        assert_eq!(
            (status, &value["code"], &value["requestId"]),
            (400, &json!("QUERY_INVALID"), &json!(1)),
            "{change}"
        );
    }
}

/// 숨긴 열의 값을 조건, 필터, 정렬, 빠른 검색의 결과로 알아낼 수 없다.
#[tokio::test]
async fn ac410_hidden_columns_cannot_be_guessed() {
    let app = server();
    let guess = json!({ "key": "contact", "op": "startsWith", "value": "010-0000-000" });
    let nested = json!({ "any": [{ "key": "code", "op": "equals", "value": "0001" }, guess] });
    let guesses = [
        json!({ "condition": guess }),
        json!({ "condition": nested }),
        json!({ "condition": { "key": "contact", "op": "notEmpty" } }),
        json!({ "filters": { "contact": "010-0000-0001" } }),
        json!({ "sort": [
            { "key": "code", "direction": "asc" },
            { "key": "contact", "direction": "asc" },
        ] }),
    ];
    for change in &guesses {
        let (status, value) = search(&app, "park", change.clone()).await;
        assert_eq!((status, &value["code"]), (400, &json!("QUERY_INVALID")));
        assert!(value.get("total").is_none());
        // 없는 열을 쓴 것과 답이 같다.
        let unknown: Value =
            serde_json::from_str(&change.to_string().replace("contact", "nope")).unwrap();
        assert_eq!(search(&app, "park", unknown).await, (status, value));
        assert_eq!(search(&app, "kim", change.clone()).await.0, 200, "{change}");

        let mut query = json!({ "search": "", "filters": {}, "sort": [] });
        for (name, value) in change.as_object().unwrap() {
            query[name] = value.clone();
        }
        let body = json!({ "keys": ["ord-0001"], "query": query });
        let (status, _) = call(&app, "park", "POST", "/api/orders/verify", body).await;
        assert_eq!(status, 400);
        let body = json!({ "scope": "all", "query": query, "keys": null, "excludedKeys": null,
            "columns": ["code"], "resultId": "r-0" });
        let (status, value) = call(&app, "park", "POST", "/api/exports/prepare", body).await;
        assert_eq!((status, &value["code"]), (400, &json!("QUERY_INVALID")));
    }
    let by_contact = json!({ "search": "010-0000-0001" });
    let (_, found) = search(&app, "kim", by_contact.clone()).await;
    assert_eq!(found["total"], 1);
    let (_, found) = search(&app, "park", by_contact).await;
    assert_eq!(found["total"], 0);
}

/// 결과 전체에서 일부를 뺀 내보내기 요청을 만든다.
async fn excluding(app: &Router, excluded: Value) -> Value {
    let mut body = prepare_body(app, "kim", Value::Null, &COLUMNS).await;
    body["scope"] = json!("selected");
    body["excludedKeys"] = excluded;
    body
}

#[tokio::test]
async fn excluded_keys_export_the_rest_of_the_result() {
    let app = server();
    // 결과에 없는 200번은 무시한다.
    let body = excluding(&app, json!(["ord-0002", "ord-0135", "ord-0200"])).await;
    let (status, prepared) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
    assert_eq!((status, &prepared["count"]), (200, &json!(133)));
    let confirmation = prepared["confirmationId"].as_str().unwrap();
    let (_, job) = start(&app, "kim", "rest", confirmation).await;
    assert_eq!(job["status"], "done", "{job}");
    let rows = sheet(download(&app, "kim", &job).await.2);
    assert_eq!(rows.len(), 1 + 133);
    let codes: Vec<&Data> = rows[1..].iter().map(|row| &row[0]).collect();
    assert_eq!(codes[..2], [&text("0001"), &text("0003")]);
    assert_eq!(codes[132], &text("0134"));

    let body = excluding(&app, json!([])).await;
    let (_, prepared) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
    assert_eq!(prepared["count"], 135);

    let every: Vec<String> = (1..=135).map(|n| format!("ord-{n:04}")).collect();
    let body = excluding(&app, json!(every)).await;
    let (status, value) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
    assert_eq!((status, &value["code"]), (400, &json!("EXPORT_NO_ROWS")));

    let one = json!(["ord-0001"]);
    for (scope, keys, excluded) in [
        ("selected", one.clone(), one.clone()),
        ("selected", Value::Null, Value::Null),
        ("all", Value::Null, one.clone()),
        ("all", one.clone(), Value::Null),
    ] {
        let mut body = excluding(&app, excluded).await;
        body["scope"] = json!(scope);
        body["keys"] = keys;
        let (status, value) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
        assert_eq!((status, &value["code"]), (400, &json!("QUERY_INVALID")));
    }
}

/// 제외한 2번이 결과에서 빠지고 136번이 들어오면, 확인한 행이 모두 남아 있어도 대상이 달라졌다.
#[tokio::test]
async fn excluded_keys_detect_rows_that_joined_the_result() {
    let app = server();
    let body = excluding(&app, json!(["ord-0002"])).await;
    let (_, prepared) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
    assert_eq!(prepared["count"], 134);
    demo(&app, json!({ "swap": true })).await;
    let confirmation = prepared["confirmationId"].as_str().unwrap();
    let (status, value) = start(&app, "kim", "rest", confirmation).await;
    assert_eq!(
        (status, &value["code"]),
        (409, &json!("EXPORT_SCOPE_CHANGED"))
    );
}

/// 확인하거나 시작한 뒤에 조건의 열을 숨기면 파일을 만들지 않는다.
#[tokio::test]
async fn ac410_condition_columns_are_checked_again() {
    let app = server();
    let query = json!({ "search": "", "filters": {}, "sort": [],
        "condition": { "key": "contact", "op": "endsWith", "value": "0001" } });
    let confirm = async || {
        let (_, result) = load(&app, "kim", &query, 1, 30).await;
        assert_eq!(result["total"], 1);
        let body = json!({ "scope": "all", "query": query, "keys": null, "excludedKeys": null,
            "columns": ["code"], "resultId": result["resultId"] });
        let (status, value) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
        assert_eq!(status, 200, "{value}");
        value["confirmationId"].as_str().unwrap().to_owned()
    };
    let hide = json!({ "permissions": { "user": "kim", "hidden": ["contact"] } });

    let confirmation = confirm().await;
    demo(&app, hide.clone()).await;
    let (status, value) = start(&app, "kim", "a", &confirmation).await;
    assert_eq!(
        (status, &value["code"]),
        (409, &json!("EXPORT_SCOPE_CHANGED"))
    );

    demo(
        &app,
        json!({ "reset": true, "exportMode": "queued", "exportDelayMs": 40 }),
    )
    .await;
    let confirmation = confirm().await;
    let (_, job) = start(&app, "kim", "b", &confirmation).await;
    assert_eq!(job["status"], "queued");
    demo(&app, hide).await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    let (_, state) = status_of(&app, "kim", &job).await;
    assert_eq!(
        (&state["status"], &state["code"]),
        (&json!("failed"), &json!("EXPORT_SCOPE_CHANGED"))
    );
}

#[tokio::test]
async fn ac351_고정한_행과_합계는_지금_볼_수_있는_것만_돌려준다() {
    let app = server();
    let mut query = books();
    query["pinnedKeys"] = json!(["ord-0132", "ord-0500", "없는 키"]);
    let (status, first) = load(&app, "kim", &query, 1, 30).await;
    assert_eq!(status, 200, "{first}");
    // 도서가 아닌 주문과 없는 키는 빠지고, 다른 쪽의 행은 순번과 함께 온다.
    assert_eq!(first["pinned"].as_array().unwrap().len(), 1);
    assert_eq!(first["pinned"][0]["key"], "ord-0132");
    assert_eq!(first["pinnedAt"], json!([131]));
    let quantity: i64 = {
        let (_, all) = load(&app, "kim", &books(), 1, 200).await;
        let rows = all["rows"].as_array().unwrap();
        rows.iter()
            .map(|row| row["quantity"].as_i64().unwrap())
            .sum()
    };
    assert_eq!(first["summary"]["sum"]["quantity"], json!(quantity));

    query["pinnedKeys"] = json!(vec!["ord-0001"; 101]);
    let (status, refused) = load(&app, "kim", &query, 1, 30).await;
    assert_eq!((status, &refused["code"]), (400, &json!("QUERY_INVALID")));
}

// ── 저장한 보기 ──────────────────────────────────────────────

async fn save_view(app: &Router, user: &str, mut body: Value) -> (u16, Value) {
    body["menu"] = json!("orders");
    call(app, user, "POST", "/api/views", body).await
}

fn view(name: &str, scope: &str, groups: &[&str]) -> Value {
    json!({ "id": null, "name": name, "scope": scope, "groups": groups,
            "settings": { "version": 1, "query": { "search": "", "filters": {}, "condition": null },
                          "pins": { "rows": { "top": ["o-1"], "bottom": [], "collapsed": false } } } })
}

async fn saved_view(app: &Router, user: &str, body: Value) -> Value {
    let (status, value) = save_view(app, user, body).await;
    assert_eq!(status, 200, "{value}");
    value
}

async fn views_of(app: &Router, user: &str) -> (Vec<String>, Value) {
    let (status, value) = call(app, user, "GET", "/api/views?menu=orders", Value::Null).await;
    assert_eq!(status, 200, "{value}");
    let names = value["views"]
        .as_array()
        .unwrap()
        .iter()
        .map(|view| view["name"].as_str().unwrap().to_owned())
        .collect();
    (names, value["defaultId"].clone())
}

async fn read_view(app: &Router, user: &str, saved: &Value) -> (u16, Value) {
    let path = format!(
        "/api/views?menu=orders&id={}",
        saved["id"].as_str().unwrap()
    );
    call(app, user, "GET", &path, Value::Null).await
}

async fn remove_view(app: &Router, user: &str, saved: &Value) -> u16 {
    let path = format!(
        "/api/views?menu=orders&id={}",
        saved["id"].as_str().unwrap()
    );
    call(app, user, "DELETE", &path, Value::Null).await.0
}

/// 범위별로 볼 수 있는 사람이 다르고 그룹에서 빠지면 같은 주소로도 읽지 못한다.
#[tokio::test]
async fn view_scopes_follow_current_membership() {
    let app = server();
    let private = saved_view(&app, "kim", view("개인", "private", &[])).await;
    let group = saved_view(&app, "kim", view("1팀", "group", &["team-a"])).await;
    saved_view(&app, "kim", view("공개", "public", &[])).await;
    saved_view(&app, "kim", view("공통", "common", &[])).await;

    assert_eq!(
        views_of(&app, "kim").await.0,
        ["개인", "1팀", "공개", "공통"]
    );
    assert_eq!(views_of(&app, "lee").await.0, ["1팀", "공개", "공통"]);
    assert_eq!(views_of(&app, "park").await.0, ["공개", "공통"]);
    assert_eq!(read_view(&app, "lee", &private).await.0, 403);
    assert_eq!(read_view(&app, "park", &group).await.0, 403);
    let (status, value) = read_view(&app, "lee", &group).await;
    assert_eq!(status, 200, "{value}");
    assert_eq!(value["view"]["editable"], false);
    // 공유하는 보기에는 고정한 행의 키가 없다. 개인 보기에는 남는다.
    assert_eq!(
        value["settings"]["pins"]["rows"],
        json!({ "collapsed": false })
    );
    let own = read_view(&app, "kim", &private).await.1;
    assert_eq!(own["settings"]["pins"]["rows"]["top"], json!(["o-1"]));

    let (status, _) = call(
        &app,
        "lee",
        "POST",
        "/api/views",
        json!({ "menu": "orders", "action": "default", "id": group["id"] }),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(views_of(&app, "lee").await.1, group["id"]);
    demo(&app, json!({ "group": { "user": "lee", "groups": [] } })).await;
    assert_eq!(
        views_of(&app, "lee").await,
        (vec!["공개".to_owned(), "공통".to_owned()], Value::Null)
    );
    assert_eq!(read_view(&app, "lee", &group).await.0, 403);
    let (status, value) = save_view(&app, "lee", view("내 팀", "group", &["team-a"])).await;
    assert_eq!((status, &value["code"]), (403, &json!("ACCESS_DENIED")));

    // 조회 권한을 잃으면 보기도 읽지 못한다.
    demo(
        &app,
        json!({ "permissions": { "user": "park", "read": false } }),
    )
    .await;
    let (status, _) = call(&app, "park", "GET", "/api/views?menu=orders", Value::Null).await;
    assert_eq!(status, 403);
}

/// 남의 보기는 고치거나 지울 수 없고 공개와 공통은 관리자만 게시한다.
#[tokio::test]
async fn views_are_changed_only_by_their_managers() {
    let app = server();
    let group = saved_view(&app, "kim", view("1팀", "group", &["team-a"])).await;
    let mut change = view("가로채기", "group", &["team-a"]);
    change["id"] = group["id"].clone();
    change["revision"] = group["revision"].clone();
    assert_eq!(save_view(&app, "lee", change).await.0, 403);
    assert_eq!(remove_view(&app, "lee", &group).await, 403);
    for scope in ["public", "common"] {
        assert_eq!(
            save_view(&app, "lee", view("공개", scope, &[])).await.0,
            403
        );
    }
    let common = saved_view(&app, "kim", view("공통", "common", &[])).await;
    demo(
        &app,
        json!({ "commonDefault": { "menu": "orders", "id": common["id"] } }),
    )
    .await;
    assert_eq!(views_of(&app, "park").await.1, common["id"]);
    assert_eq!(remove_view(&app, "kim", &common).await, 200);
    assert_eq!(views_of(&app, "park").await.1, Value::Null);
}

/// 공유 보기에 든 제한된 열의 이름과 조건값은 받는 사람에게 보내지 않고 조회를 멈추게 한다.
#[tokio::test]
async fn shared_view_hides_restricted_columns() {
    let app = server();
    let mut body = view("연락처 조건", "public", &[]);
    body["settings"]["query"]["condition"] = json!({ "all": [
        { "key": "contact", "op": "contains", "value": "010-9" },
        { "key": "code", "op": "contains", "value": "00" }
    ] });
    body["settings"]["columns"] = json!(["code", "contact"]);
    body["settings"]["chart"] = json!({ "type": "bar", "x": { "key": "contact" }, "values": [{ "key": "contact", "kind": "count" }] });
    body["settings"]["widths"] = json!({ "order": ["code", { "key": "customer", "children": ["contact"] }], "widths": { "contact": 90 } });
    let shared = saved_view(&app, "kim", body).await;
    demo(
        &app,
        json!({ "permissions": { "user": "park", "hidden": ["contact"] } }),
    )
    .await;
    let (status, value) = read_view(&app, "park", &shared).await;
    assert_eq!(status, 200, "{value}");
    assert_eq!(value["blocked"], true);
    let text = value.to_string();
    assert!(
        !text.contains("contact") && !text.contains("010-9"),
        "{text}"
    );
    assert_eq!(value["settings"]["columns"], json!(["code"]));
    assert_eq!(
        value["settings"]["chart"],
        json!({ "type": "bar", "values": [] })
    );
    let own = read_view(&app, "kim", &shared).await.1;
    assert_eq!(own["blocked"], false);
    assert!(own.to_string().contains("010-9"));
}

/// 같은 계정은 다시 읽을 수 있고, 원본이 바뀌었거나 이름이 겹치면 저장하지 않는다.
#[tokio::test]
async fn view_save_reports_conflicts_and_limits() {
    let app = server();
    let first = saved_view(&app, "lee", view(" 배송 대기 ", "private", &[])).await;
    assert_eq!(first["name"], "배송 대기");
    let (status, value) = save_view(&app, "lee", view("배송 대기", "private", &[])).await;
    assert_eq!((status, &value["code"]), (409, &json!("VIEW_NAME_TAKEN")));
    // 다른 사람의 개인 보기와는 겹치지 않는다.
    saved_view(&app, "park", view("배송 대기", "private", &[])).await;

    let mut change = view("배송 완료", "private", &[]);
    change["id"] = first["id"].clone();
    change["revision"] = first["revision"].clone();
    let second = saved_view(&app, "lee", change.clone()).await;
    assert_eq!(second["revision"], 2);
    let (status, value) = save_view(&app, "lee", change).await;
    assert_eq!((status, &value["code"]), (409, &json!("CONFLICT")));
    assert_eq!(
        read_view(&app, "lee", &first).await.1["view"]["name"],
        "배송 완료"
    );

    for name in ["", "  ", &"가".repeat(61)] {
        assert_eq!(
            save_view(&app, "lee", view(name, "private", &[])).await.0,
            400
        );
    }
    let mut large = view("큰 설정", "private", &[]);
    large["settings"]["query"]["search"] = json!("x".repeat(64 * 1024));
    let (status, value) = save_view(&app, "lee", large).await;
    assert_eq!((status, &value["code"]), (413, &json!("VIEW_TOO_LARGE")));
    for number in 1..100 {
        saved_view(&app, "lee", view(&format!("보기 {number}"), "private", &[])).await;
    }
    let (status, value) = save_view(&app, "lee", view("넘침", "private", &[])).await;
    assert_eq!((status, &value["code"]), (409, &json!("VIEW_LIMIT")));
}

// ── 가리기와 원문 열람 ──────────────────────────────────────

async fn mask_contact(app: &Router, user: &str) {
    demo(
        app,
        json!({ "permissions": { "user": user, "masked": ["contact"] } }),
    )
    .await;
}

/// 가상 연락처의 원문 모양이 어디에도 없는지 본다.
fn assert_no_contact(text: &str) {
    assert!(!text.contains("010-0000"), "{text}");
}

fn contact_cells(keys: &[&str]) -> Value {
    keys.iter()
        .map(|key| json!({ "key": key, "column": "contact" }))
        .collect()
}

async fn reveal(app: &Router, user: &str, body: Value) -> (u16, Value) {
    call(app, user, "POST", "/api/orders/reveal", body).await
}

async fn audit_log(app: &Router) -> Vec<Value> {
    let (status, value) = call(app, "kim", "GET", "/api/audit", Value::Null).await;
    assert_eq!(status, 200, "{value}");
    value["entries"].as_array().unwrap().clone()
}

/// 조회, 고정한 행, 상세, 파일과 오류 응답 어디에도 원문이 없다.
#[tokio::test]
async fn ac301_가린_열의_원문은_어디에도_나가지_않는다() {
    let app = server();
    let (_, plain) = load(&app, "kim", &books(), 1, 30).await;
    assert_eq!(plain["masked"], json!([]));
    assert_eq!(plain["rows"][0]["contact"], "010-0000-0001");
    demo(
        &app,
        json!({ "permissions": { "user": "kim", "masked": ["contact", "buyer"] } }),
    )
    .await;

    let mut query = books();
    query["pinnedKeys"] = json!(["ord-0132"]);
    let (status, shown) = load(&app, "kim", &query, 1, 30).await;
    assert_eq!(status, 200, "{shown}");
    assert_eq!(shown["masked"], json!(["buyer", "contact"]));
    assert_eq!(shown["rows"][0]["contact"], "010-****-0001");
    assert_eq!(shown["rows"][0]["buyer"], "가*2");
    assert_eq!(shown["pinned"][0]["contact"], "010-****-0132");
    assert_no_contact(&shown.to_string());
    assert!(!shown.to_string().contains("가상구매자"));
    let (_, one) = call(&app, "kim", "GET", "/api/orders/ord-0002", Value::Null).await;
    assert_eq!(one["contact"], "010-****-0002");
    // 다른 사용자의 화면은 그대로다.
    let (_, other) = load(&app, "lee", &books(), 1, 30).await;
    assert_eq!(other["rows"][0]["contact"], "010-0000-0001");

    let columns = ["code", "buyer", "contact"];
    let body = prepare_body(&app, "kim", Value::Null, &columns).await;
    let (_, prepared) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
    let confirmation = prepared["confirmationId"].as_str().unwrap();
    let (_, job) = start(&app, "kim", "masked", confirmation).await;
    assert_eq!(job["status"], "done", "{job}");
    let rows = sheet(download(&app, "kim", &job).await.2);
    assert_eq!(rows.len(), 136);
    assert_eq!(rows[2], ["0002", "가*3", "010-****-0002"].map(text));
    for cell in rows.iter().flatten() {
        assert_no_contact(&cell.to_string());
        assert!(!cell.to_string().contains("가상구매자"));
    }

    // 숨긴 열은 가린 열의 목록에도 이름이 없다.
    mask_contact(&app, "park").await;
    let (_, hidden) = load(&app, "park", &books(), 1, 30).await;
    assert_eq!(hidden["masked"], json!([]));
    let wrong = json!({ "permissions": { "user": "kim", "masked": ["amount"] } });
    assert_eq!(call(&app, "", "POST", "/api/demo", wrong).await.0, 400);
}

/// 원문으로 찾으면 건수와 순서로 가린 값을 알아낼 수 있다.
#[tokio::test]
async fn ac301_가린_열은_가린_값으로만_찾고_정렬한다() {
    let app = server();
    let by = |op: &str, value: &str| json!({ "condition": { "key": "contact", "op": op, "value": value } });
    let guesses = [
        json!({ "search": "010-0000-0001" }),
        json!({ "search": "0000-0001" }),
        json!({ "filters": { "contact": "010-0000-0001" } }),
        by("equals", "010-0000-0001"),
        by("contains", "0000"),
        by("startsWith", "010-0"),
    ];
    for change in &guesses {
        assert_ne!(
            search(&app, "kim", change.clone()).await.1["total"],
            0,
            "{change}"
        );
    }
    mask_contact(&app, "kim").await;
    for change in &guesses {
        let (status, found) = search(&app, "kim", change.clone()).await;
        assert_eq!((status, &found["total"]), (200, &json!(0)), "{change}");
        let mut query = json!({ "search": "", "filters": {}, "sort": [] });
        for (name, value) in change.as_object().unwrap() {
            query[name] = value.clone();
        }
        let body = json!({ "keys": ["ord-0001"], "query": query });
        let (_, verified) = call(&app, "kim", "POST", "/api/orders/verify", body).await;
        assert_eq!(verified, json!({ "keys": [] }));
        let body = json!({ "scope": "all", "query": query, "columns": ["code"],
            "resultId": found["resultId"] });
        let (status, value) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
        assert_eq!((status, &value["code"]), (400, &json!("EXPORT_NO_ROWS")));
    }
    let (_, found) = search(&app, "kim", by("endsWith", "****-0001")).await;
    assert_eq!(found["total"], 1);

    // 구매자는 `가*0`부터 `가*9`까지로만 정렬하고 같은 값은 행 키를 따른다.
    demo(
        &app,
        json!({ "permissions": { "user": "kim", "masked": ["buyer"] } }),
    )
    .await;
    let sort = json!([{ "key": "buyer", "direction": "asc" }]);
    let (_, sorted) = search(&app, "kim", json!({ "sort": sort })).await;
    let order: Vec<(&str, &str)> = sorted["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| (row["buyer"].as_str().unwrap(), row["key"].as_str().unwrap()))
        .collect();
    assert!(order.is_sorted());
    assert!(order.iter().any(|(buyer, _)| *buyer == "가*1"));
}

/// 파일을 확인하거나 만든 뒤에 가리면 원문이 든 파일을 내주지 않는다.
#[tokio::test]
async fn ac301_가리기_전에_만든_파일은_받을_수_없다() {
    let app = server();
    let confirmation = prepare(&app, "kim", Value::Null).await;
    let (_, job) = start(&app, "kim", "raw", &confirmation).await;
    assert_eq!(download(&app, "kim", &job).await.0, 200);
    mask_contact(&app, "kim").await;
    assert_eq!(
        download_code(&app, "kim", &job).await,
        (403, "EXPORT_DENIED".into())
    );
    let (status, value) = start(&app, "kim", "again", &confirmation).await;
    assert_eq!(
        (status, &value["code"]),
        (409, &json!("EXPORT_SCOPE_CHANGED"))
    );

    demo(
        &app,
        json!({ "reset": true, "exportMode": "queued", "exportDelayMs": 40 }),
    )
    .await;
    let confirmation = prepare(&app, "kim", Value::Null).await;
    let (_, job) = start(&app, "kim", "queued", &confirmation).await;
    mask_contact(&app, "kim").await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    let (_, state) = status_of(&app, "kim", &job).await;
    assert_eq!(
        (&state["status"], &state["code"]),
        (&json!("failed"), &json!("EXPORT_SCOPE_CHANGED"))
    );
}

/// 남의 공유 보기에 든 조건값은 가린 열의 원문일 수 있다.
#[tokio::test]
async fn ac301_공유_보기의_조건으로_원문을_보내지_않는다() {
    let app = server();
    let mut body = view("연락처 조건", "public", &[]);
    body["settings"]["query"]["condition"] =
        json!({ "key": "contact", "op": "equals", "value": "010-0000-0001" });
    body["settings"]["columns"] = json!(["code", "contact"]);
    let shared = saved_view(&app, "kim", body).await;
    mask_contact(&app, "lee").await;
    let (_, read) = read_view(&app, "lee", &shared).await;
    assert_eq!(read["blocked"], true);
    assert_no_contact(&read.to_string());
    // 열은 볼 수 있으므로 배치는 남긴다.
    assert_eq!(read["settings"]["columns"], json!(["code", "contact"]));
}

/// 사유와 권한을 확인한 셀만 열고, 허용과 거부를 값 없이 남긴다.
#[tokio::test]
async fn ac302_원문은_사유와_권한이_있을_때만_연다() {
    let app = server();
    mask_contact(&app, "kim").await;
    demo(&app, json!({ "revealSeconds": 12 })).await;
    let ask =
        |keys: &[&str], reason: Value| json!({ "cells": contact_cells(keys), "reason": reason });
    let (status, opened) = reveal(&app, "kim", ask(&["ord-0007"], json!(" 배송 문의 "))).await;
    assert_eq!(status, 200, "{opened}");
    assert_eq!(
        opened,
        json!({ "values": [{ "key": "ord-0007", "column": "contact", "value": "010-0000-0007" }],
                "seconds": 12 })
    );
    // 연 뒤에도 조회에는 가린 값만 온다.
    assert_no_contact(&load(&app, "kim", &books(), 1, 30).await.1.to_string());

    let many: Vec<String> = (1..=101).map(|n| format!("ord-{n:04}")).collect();
    let many: Vec<&str> = many.iter().map(String::as_str).collect();
    assert_eq!(
        reveal(&app, "kim", ask(&many[..100], json!("확인")))
            .await
            .0,
        200
    );
    let long = "가".repeat(200);
    assert_eq!(
        reveal(&app, "kim", ask(&["ord-0001"], json!(long))).await.0,
        200
    );
    for body in [
        ask(&["ord-0001"], json!("")),
        ask(&["ord-0001"], json!(" \n ")),
        ask(&["ord-0001"], Value::Null),
        ask(&["ord-0001"], json!("가".repeat(201))),
        ask(&many, json!("확인")),
        ask(&[], json!("확인")),
        json!({ "reason": "확인" }),
    ] {
        let (status, value) = reveal(&app, "kim", body).await;
        assert_eq!((status, &value["code"]), (400, &json!("QUERY_INVALID")));
        assert_no_contact(&value.to_string());
    }
    // 없는 행은 빼고 연다.
    let (status, part) = reveal(&app, "kim", ask(&["ord-0001", "없음"], json!("확인"))).await;
    assert_eq!((status, part["values"].as_array().unwrap().len()), (200, 1));

    // 숨긴 열과 없는 열, 권한이 없는 사용자는 같은 답을 받는다.
    let mut unknown = ask(&["ord-0001"], json!("확인"));
    unknown["cells"][0]["column"] = json!("nope");
    let refused = reveal(&app, "park", unknown).await;
    assert_eq!(
        (refused.0, &refused.1["code"]),
        (403, &json!("ACCESS_DENIED"))
    );
    assert_eq!(
        reveal(&app, "park", ask(&["ord-0001"], json!("확인"))).await,
        refused
    );
    demo(
        &app,
        json!({ "permissions": { "user": "kim", "reveal": false } }),
    )
    .await;
    assert_eq!(
        reveal(&app, "kim", ask(&["ord-0001"], json!("몰래"))).await,
        refused
    );

    let log = audit_log(&app).await;
    let first = &log[0];
    assert_eq!(first["origin"], "server");
    assert_eq!(first["user"], "kim");
    assert_eq!(first["action"], "reveal");
    assert_eq!(first["result"], "denied");
    assert_eq!(first["count"], 1);
    assert_eq!(first["code"], "ACCESS_DENIED");
    assert_eq!(first["reason"], "몰래");
    let done = &log[log.len() - 1];
    assert_eq!(
        (&done["result"], &done["count"], &done["reason"]),
        (&json!("done"), &json!(1), &json!("배송 문의"))
    );
    assert!(log.iter().any(|entry| entry["result"] == "partial"));
    assert!(log.iter().any(|entry| entry["result"] == "failed"));
    assert_no_contact(&json!(log).to_string());
    assert!(!json!(log).to_string().contains("ord-0007"));
}

/// 추가 인증은 한 번만, 정한 시간 안에, 받은 사람만 쓴다.
#[tokio::test]
async fn ac302_추가_인증은_한_번만_쓴다() {
    let prove = async |app: &Router, user: &str| {
        let path = "/api/orders/verify-identity";
        let (status, value) =
            call(app, user, "POST", path, json!({ "code": "demo-identity" })).await;
        assert_eq!(status, 200, "{value}");
        value["proof"].clone()
    };
    let ask = |proof: Value| json!({ "cells": contact_cells(&["ord-0001"]), "reason": "확인", "proof": proof });
    let app = server();
    demo(&app, json!({ "revealProof": true })).await;
    for proof in [Value::Null, json!(""), json!("p-0")] {
        let (status, value) = reveal(&app, "kim", ask(proof)).await;
        assert_eq!((status, &value["code"]), (403, &json!("ACCESS_DENIED")));
    }
    let proof = prove(&app, "kim").await;
    assert_eq!(reveal(&app, "lee", ask(proof.clone())).await.0, 403);
    assert_eq!(reveal(&app, "kim", ask(proof.clone())).await.0, 200);
    assert_eq!(reveal(&app, "kim", ask(proof)).await.0, 403);

    let path = "/api/orders/verify-identity";
    let wrong = json!({ "code": "1234" });
    assert_eq!(call(&app, "kim", "POST", path, wrong).await.0, 403);
    demo(
        &app,
        json!({ "permissions": { "user": "kim", "reveal": false } }),
    )
    .await;
    let right = json!({ "code": "demo-identity" });
    assert_eq!(call(&app, "kim", "POST", path, right).await.0, 403);

    let short = app_with_expired_proofs();
    demo(&short, json!({ "revealProof": true })).await;
    let proof = prove(&short, "kim").await;
    assert_eq!(reveal(&short, "kim", ask(proof)).await.0, 403);
}

fn app_with_expired_proofs() -> Router {
    app(AppState::new().with_proof_lifetime(Duration::ZERO), root())
}

/// 행별 판정은 목록에 실리고 직접 요청해도 지킨다.
#[tokio::test]
async fn ac299_행별_판정을_직접_요청에도_적용한다() {
    let app = server();
    let (_, before) = load(&app, "kim", &books(), 1, 30).await;
    assert!(before.get("access").is_none());
    demo(
        &app,
        json!({ "rowAccess": { "user": "kim", "rules": [
            { "status": "완료", "deny": ["detail"], "cells": { "amount": ["copy"], "contact": ["reveal"] } },
        ] } }),
    )
    .await;
    let mut query = books();
    query["pinnedKeys"] = json!(["ord-0131"]);
    let (_, shown) = load(&app, "kim", &query, 1, 10).await;
    let verdict =
        json!({ "deny": ["detail"], "cells": { "amount": ["copy"], "contact": ["reveal"] } });
    // 3, 7번과 고정한 131번이 완료다.
    assert_eq!(
        shown["access"],
        json!({ "ord-0003": verdict, "ord-0007": verdict, "ord-0131": verdict })
    );
    let (status, value) = call(&app, "kim", "GET", "/api/orders/ord-0003", Value::Null).await;
    assert_eq!((status, &value["code"]), (403, &json!("DETAIL_DENIED")));
    assert_eq!(value.as_object().unwrap().len(), 2);
    let (status, _) = call(&app, "kim", "GET", "/api/orders/ord-0002", Value::Null).await;
    assert_eq!(status, 200);
    let ask = |keys: &[&str]| json!({ "cells": contact_cells(keys), "reason": "확인" });
    assert_eq!(reveal(&app, "kim", ask(&["ord-0003"])).await.0, 403);
    let (_, part) = reveal(&app, "kim", ask(&["ord-0002", "ord-0003"])).await;
    assert_eq!(part["values"].as_array().unwrap().len(), 1);

    // 숨긴 열의 판정은 이름도 보내지 않고, 다른 사용자에게는 영향이 없다.
    demo(
        &app,
        json!({ "permissions": { "user": "kim", "hidden": ["contact"] } }),
    )
    .await;
    let (_, hidden) = load(&app, "kim", &books(), 1, 30).await;
    assert!(!hidden.to_string().contains("contact"));
    assert_eq!(
        call(&app, "lee", "GET", "/api/orders/ord-0003", Value::Null)
            .await
            .0,
        200
    );
    demo(&app, json!({ "rowAccess": { "user": "kim", "rules": [] } })).await;
    let (_, after) = load(&app, "kim", &books(), 1, 30).await;
    assert!(after.get("access").is_none());
}

/// 기능 권한이 없으면 화면을 거치지 않은 요청도 거절한다. 빈 값은 조건이 아니다.
#[tokio::test]
async fn ac300_검색_정렬_조건과_공유를_따로_막는다() {
    let app = server();
    let uses = [
        ("search", json!({ "search": "소설" })),
        (
            "sort",
            json!({ "sort": [{ "key": "code", "direction": "asc" }] }),
        ),
        ("filter", json!({ "filters": { "category": "도서" } })),
        (
            "filter",
            json!({ "condition": { "key": "memo", "op": "notEmpty" } }),
        ),
    ];
    for name in ["search", "sort", "filter"] {
        demo(
            &app,
            json!({ "reset": true, "permissions": { "user": "kim", name: false } }),
        )
        .await;
        for (needs, change) in &uses {
            let (status, value) = search(&app, "kim", change.clone()).await;
            if *needs == name {
                assert_eq!((status, &value["code"]), (400, &json!("QUERY_INVALID")));
            } else {
                assert_eq!(status, 200, "{name} {change}");
            }
        }
        let blank = json!({ "search": "  ", "condition": { "all": [] } });
        let (status, value) = search(&app, "kim", blank).await;
        assert_eq!(status, 200);
        assert_eq!(value["permissions"][name], false);
    }

    demo(
        &app,
        json!({ "reset": true, "permissions": { "user": "kim", "share": false } }),
    )
    .await;
    saved_view(&app, "kim", view("개인", "private", &[])).await;
    for (scope, groups) in [
        ("group", &["team-a"][..]),
        ("public", &[][..]),
        ("common", &[][..]),
    ] {
        let (status, value) = save_view(&app, "kim", view("공유", scope, groups)).await;
        assert_eq!((status, &value["code"]), (403, &json!("ACCESS_DENIED")));
    }
    let (_, session) = call(&app, "none", "GET", "/api/demo?user=none", Value::Null).await;
    assert_eq!(session["permissions"]["reveal"], false);
}

/// 정한 항목만 받고 사용자와 시각은 서버가 붙인다.
#[tokio::test]
async fn ac304_감사_기록은_정한_항목만_받는다() {
    let app = server();
    let entry = json!({ "id": "1", "at": "2026-01-02T03:04:05.000Z", "grid": "orders",
        "action": "copy", "result": "done", "source": "user", "count": 3 });
    let post = async |user: &str, body: Value| call(&app, user, "POST", "/api/audit", body).await;
    assert_eq!(post("", entry.clone()).await.0, 401);
    assert_eq!(
        post("none", entry.clone()).await,
        (200, json!({ "accepted": 1 }))
    );
    let mut full = entry.clone();
    full["action"] = json!("reveal");
    full["code"] = json!("ACCESS_DENIED");
    full["scope"] = json!("team-a");
    full["targets"] = json!([{ "key": "ord-0001", "column": "contact" }, { "key": "ord-0002" }]);
    full["reason"] = json!("배송 문의");
    let (status, _) = post("lee", json!([entry, full])).await;
    assert_eq!(status, 200);

    for (name, value) in [
        ("user", json!("kim")),
        ("value", json!("010-0000-0001")),
        ("origin", json!("server")),
        ("action", json!("010-0000-0001")),
        ("result", json!("ok")),
        ("code", json!("010-0000-0001")),
        ("at", json!("가상구매자 01")),
        ("reason", json!("복사에는 사유가 없다")),
        ("targets", json!([{ "key": "ord-0001", "value": "x" }])),
        ("grid", json!("가".repeat(101))),
        ("id", json!("")),
        ("count", json!(-1)),
    ] {
        let mut wrong = entry.clone();
        wrong[name] = value;
        // 하나가 잘못되면 함께 온 기록도 남기지 않는다.
        let (status, value) = post("lee", json!([entry, wrong])).await;
        assert_eq!(
            (status, &value["code"]),
            (400, &json!("QUERY_INVALID")),
            "{name}"
        );
        assert_no_contact(&value.to_string());
    }
    assert_eq!(post("lee", json!([])).await.0, 400);
    assert_eq!(post("lee", json!(vec![entry.clone(); 101])).await.0, 400);
    let mut large = entry.clone();
    large["scope"] = json!("x".repeat(70_000));
    assert_eq!(post("lee", large).await.0, 413);

    let log = audit_log(&app).await;
    assert_eq!(log.len(), 3);
    assert_eq!(log[0]["user"], "lee");
    assert_eq!(log[0]["origin"], "client");
    assert_eq!(log[0]["targets"], full["targets"]);
    assert_eq!(log[2]["user"], "none");
    let received = log[0]["receivedAt"].as_str().unwrap();
    assert!(
        received.len() == 24 && received.ends_with('Z') && received != "2026-01-02T03:04:05.000Z"
    );

    let (status, value) = call(&app, "lee", "GET", "/api/audit", Value::Null).await;
    assert_eq!((status, &value["code"]), (403, &json!("ACCESS_DENIED")));
    for _ in 0..5 {
        assert_eq!(post("lee", json!(vec![entry.clone(); 100])).await.0, 200);
    }
    let log = audit_log(&app).await;
    assert_eq!(log.len(), 500);
    assert!(log.iter().all(|entry| entry["action"] == "copy"));
}

/// 보관한 결과는 자료, 권한과 가림이 모두 같을 때만 다시 쓰게 한다.
#[tokio::test]
async fn ac306_보관한_결과는_권한과_가림까지_같아야_쓴다() {
    let app = server();
    let changes = [
        json!({ "swap": true }),
        json!({ "permissions": { "user": "kim", "copy": false } }),
        json!({ "permissions": { "user": "kim", "reveal": false } }),
        json!({ "permissions": { "user": "kim", "masked": ["contact"] } }),
        json!({ "permissions": { "user": "kim", "hidden": ["memo"] } }),
        json!({ "rowAccess": { "user": "kim", "rules": [{ "status": "완료", "deny": ["detail"] }] } }),
    ];
    for change in changes {
        let (_, first) = load(&app, "kim", &books(), 1, 30).await;
        let mut query = books();
        query["cached"] = json!({ "resultId": first["resultId"] });
        let (status, same) = load(&app, "kim", &query, 1, 30).await;
        assert_eq!((status, &same["unchanged"]), (200, &json!(true)));
        for name in ["resultId", "columns", "permissions", "masked", "access"] {
            assert_eq!(same.get(name), first.get(name), "{name}");
        }
        assert!(same.get("rows").is_none() && same.get("total").is_none());
        // 조건이 다르거나 다른 사용자면 보관한 것과 다르다.
        let mut other = query.clone();
        other["search"] = json!("소설");
        assert!(load(&app, "kim", &other, 1, 30).await.1["rows"].is_array());
        assert!(load(&app, "lee", &query, 1, 30).await.1["rows"].is_array());

        demo(&app, change.clone()).await;
        let (_, fresh) = load(&app, "kim", &query, 1, 30).await;
        assert!(fresh.get("unchanged").is_none(), "{change}");
        assert_eq!(fresh["rows"].as_array().unwrap().len(), 30);
    }
    demo(
        &app,
        json!({ "permissions": { "user": "kim", "read": false } }),
    )
    .await;
    let mut query = books();
    query["cached"] = json!({ "resultId": "r-0" });
    assert_eq!(load(&app, "kim", &query, 1, 30).await.0, 403);
}

/// 화면이 지금 설정을 읽어 보여 준다. 시험용 변경은 잘못된 값이 있으면 아무것도 바꾸지 않는다.
#[tokio::test]
async fn 시험용_설정을_읽고_잘못된_변경은_거절한다() {
    let app = server();
    let state = async || {
        call(&app, "", "GET", "/api/demo?user=kim", Value::Null)
            .await
            .1
    };
    let first = state().await;
    assert_eq!(first["masked"], json!([]));
    assert_eq!(first["rowAccess"], json!([]));
    assert_eq!(first["revealSeconds"], 30);
    assert_eq!(first["revealProof"], false);
    assert_eq!(first["permissions"]["share"], true);
    let good = json!({ "user": "kim", "read": false });
    for wrong in [
        json!({ "permissions": good, "revealSeconds": 0 }),
        json!({ "permissions": good, "revealSeconds": 601 }),
        json!({ "permissions": good, "rowAccess": { "user": "who", "rules": [] } }),
        json!({ "permissions": good, "rowAccess": { "user": "kim", "rules": [{ "status": "완료", "deny": ["nope"] }] } }),
    ] {
        let (status, _) = call(&app, "", "POST", "/api/demo", wrong.clone()).await;
        assert_eq!(status, 400, "{wrong}");
        assert_eq!(state().await, first);
    }
    let rules = json!([{ "status": "완료", "deny": ["detail"], "cells": { "amount": ["copy"] } }]);
    demo(
        &app,
        json!({ "revealSeconds": 5, "revealProof": true, "rowAccess": { "user": "kim", "rules": rules } }),
    )
    .await;
    let changed = state().await;
    assert_eq!(changed["rowAccess"], rules);
    assert_eq!(changed["revealProof"], true);
    demo(&app, json!({ "reset": true })).await;
    assert_eq!(state().await, first);
    let (status, _) = call(&app, "", "GET", "/api/demo?user=who", Value::Null).await;
    assert_eq!(status, 400);
}

/// 화면이 보내지 않아도 서버가 처리한 결과를 스스로 남긴다.
#[tokio::test]
async fn ac304_서버가_처리한_결과를_스스로_기록한다() {
    let app = server();
    load(&app, "kim", &books(), 1, 30).await;
    call(&app, "kim", "GET", "/api/orders/ord-0001", Value::Null).await;
    call(&app, "choi", "GET", "/api/orders/ord-0001", Value::Null).await;
    let confirmation = prepare(&app, "kim", Value::Null).await;
    let (_, job) = start(&app, "kim", "k1", &confirmation).await;
    download(&app, "kim", &job).await;
    let body = prepare_body(&app, "choi", Value::Null, &COLUMNS).await;
    call(&app, "choi", "POST", "/api/exports/prepare", body).await;
    let saved = saved_view(&app, "kim", view("함께", "public", &[])).await;
    read_view(&app, "lee", &saved).await;
    assert_eq!(remove_view(&app, "lee", &saved).await, 403);
    let log = audit_log(&app).await;
    let has = |user: &str, action: &str, result: &str| {
        log.iter().any(|entry| {
            entry["origin"] == "server"
                && entry["user"] == user
                && entry["action"] == action
                && entry["result"] == result
        })
    };
    for (user, action, result) in [
        ("kim", "query", "done"),
        ("kim", "detail", "done"),
        ("choi", "detail", "denied"),
        ("kim", "export", "started"),
        ("kim", "export", "done"),
        ("choi", "export", "denied"),
        ("kim", "view.save", "done"),
        ("lee", "view.apply", "done"),
        ("lee", "view.remove", "denied"),
    ] {
        assert!(has(user, action, result), "{user} {action} {result}");
    }
}

/// 확인을 마친 뒤에 선택이나 검색 권한을 잃으면 그 조건으로 만든 파일도 받을 수 없다.
#[tokio::test]
async fn ac300_확인한_뒤에_잃은_선택과_검색_권한도_파일에서_확인한다() {
    let app = server();
    // ord-0003은 완료 주문이다.
    let deny = |deny: Value| json!({ "rowAccess": { "user": "kim", "rules": [{ "status": "완료", "deny": deny }] } });
    let confirmation = prepare(&app, "kim", json!(["ord-0003"])).await;
    let (_, job) = start(&app, "kim", "picked", &confirmation).await;
    assert_eq!(download(&app, "kim", &job).await.0, 200);
    demo(&app, deny(json!(["select"]))).await;
    assert_eq!(
        download_code(&app, "kim", &job).await,
        (403, "EXPORT_DENIED".into())
    );
    let body = prepare_body(&app, "kim", json!(["ord-0003"]), &["code"]).await;
    let (status, value) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
    assert_eq!(
        (status, &value["code"]),
        (409, &json!("EXPORT_SCOPE_CHANGED"))
    );
    // 선택과 관계없이 결과 전체를 내보내는 일은 그대로 된다.
    prepare(&app, "kim", Value::Null).await;

    demo(&app, deny(json!([]))).await;
    let mut body = prepare_body(&app, "kim", Value::Null, &["code"]).await;
    body["query"]["search"] = json!("0001");
    let (_, shown) = load(&app, "kim", &body["query"], 1, 30).await;
    body["resultId"] = shown["resultId"].clone();
    let (_, prepared) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
    let confirmation = prepared["confirmationId"].as_str().unwrap();
    let (_, job) = start(&app, "kim", "searched", confirmation).await;
    demo(
        &app,
        json!({ "permissions": { "user": "kim", "search": false } }),
    )
    .await;
    assert_eq!(start(&app, "kim", "again", confirmation).await.0, 409);
    assert_eq!(
        download_code(&app, "kim", &job).await,
        (403, "EXPORT_DENIED".into())
    );
}

/// 열을 적지 않은 검색어도 받는 사람이 볼 수 없는 값이면 보내지 않고, 공유 권한을 잃으면 지울 수 없다.
#[tokio::test]
async fn ac301_공유_보기의_검색어와_삭제도_지금_권한을_따른다() {
    let app = server();
    let share = async |name: &str, word: &str| {
        let mut body = view(name, "public", &[]);
        body["settings"]["query"] =
            json!({ "search": word, "filters": {}, "condition": null, "sort": [] });
        saved_view(&app, "kim", body).await
    };
    let secret = share("번호", "01000000001").await;
    let plain = share("품목", "여행기").await;
    mask_contact(&app, "lee").await;
    // park은 연락처 열을 볼 수 없고 lee는 가린 값만 본다.
    for user in ["lee", "park"] {
        let (_, value) = read_view(&app, user, &secret).await;
        assert_eq!(value["blocked"], true, "{user}");
        assert!(!value.to_string().contains("01000000001"));
        let (_, value) = read_view(&app, user, &plain).await;
        assert_eq!(value["blocked"], false, "{user}");
        assert_eq!(value["settings"]["query"]["search"], "여행기");
    }
    demo(
        &app,
        json!({ "permissions": { "user": "kim", "share": false } }),
    )
    .await;
    let (_, value) = read_view(&app, "kim", &plain).await;
    assert_eq!(value["view"]["editable"], false);
    assert_eq!(remove_view(&app, "kim", &plain).await, 403);
}

/// 파일의 모양을 더한 확인 요청으로 만들고 받는다.
async fn export_as(app: &Router, user: &str, extra: Value) -> (HeaderMap, Vec<u8>) {
    let mut body = prepare_body(app, user, Value::Null, &COLUMNS).await;
    for (name, value) in extra.as_object().unwrap() {
        body[name] = value.clone();
    }
    let (status, prepared) = call(app, user, "POST", "/api/exports/prepare", body).await;
    assert_eq!(status, 200, "{prepared}");
    let confirmation = prepared["confirmationId"].as_str().unwrap();
    let (_, job) = start(app, user, confirmation, confirmation).await;
    assert_eq!(job["status"], "done", "{job}");
    let (status, headers, bytes) = download(app, user, &job).await;
    assert_eq!(status, 200);
    (headers, bytes)
}

fn name_and_type(headers: &HeaderMap) -> (&str, &str) {
    (
        headers[header::CONTENT_DISPOSITION].to_str().unwrap(),
        headers[header::CONTENT_TYPE].to_str().unwrap(),
    )
}

#[tokio::test]
async fn 세_형식의_파일을_만든다() {
    let app = server();
    let (headers, bytes) = export_as(&app, "kim", json!({ "format": "csv" })).await;
    assert_eq!(
        name_and_type(&headers),
        ("attachment; filename=\"orders.csv\"", "text/csv")
    );
    let csv = String::from_utf8(bytes).unwrap();
    assert!(csv.starts_with("\u{feff}주문 코드,품목,수량,금액,메모\r\n"));
    // 실행될 수 있는 글자만 보호하고 음수는 그대로 둔다.
    assert!(csv.contains("0002,가상 여행기,3,15000,'=1+1\r\n"), "{csv}");
    assert!(csv.contains("0032,가상 여행기,-2,"), "{csv}");

    let (_, bytes) = export_as(
        &app,
        "kim",
        json!({ "format": "csv", "values": "display",
            "options": { "header": false, "csv": { "encoding": "cp949", "delimiter": ";", "newline": "lf" } } }),
    )
    .await;
    assert!(String::from_utf8(bytes.clone()).is_err());
    let row = b";3;15,000;'=1+1\n";
    assert!(bytes.windows(row.len()).any(|part| part == row));

    let (headers, bytes) = export_as(&app, "kim", json!({ "format": "json" })).await;
    assert_eq!(
        name_and_type(&headers),
        ("attachment; filename=\"orders.json\"", "application/json")
    );
    let rows: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 135);
    assert_eq!(
        rows[1],
        json!({ "code": "0002", "item": "가상 여행기", "quantity": 3, "amount": 15000, "memo": "=1+1" })
    );

    let (headers, bytes) = export_as(&app, "kim", json!({ "values": "display" })).await;
    assert!(name_and_type(&headers).0.contains("orders.xlsx"));
    assert_eq!(sheet(bytes)[2][3], text("15,000"));
}

#[tokio::test]
async fn 모르는_파일_옵션은_거절한다() {
    let app = server();
    let base = prepare_body(&app, "kim", Value::Null, &COLUMNS).await;
    for (name, value) in [
        ("format", json!("pdf")),
        ("values", json!("shown")),
        ("scope", json!("some")),
        ("reason", json!("가".repeat(201))),
        ("options", json!({ "nullText": "-" })),
        ("options", json!({ "csv": { "encodings": "utf-8" } })),
        ("options", json!({ "csv": { "quote": "some" } })),
        ("options", json!({ "xlsx": { "keep": { "width": true } } })),
    ] {
        let mut body = base.clone();
        body[name] = value;
        let (status, value) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
        assert_eq!(
            (status, &value["code"]),
            (400, &json!("QUERY_INVALID")),
            "{name}"
        );
    }
    for csv in [
        json!({ "encoding": "nope" }),
        json!({ "delimiter": "ab" }),
        json!({ "delimiter": "\"" }),
    ] {
        let mut body = base.clone();
        body["format"] = json!("csv");
        body["options"] = json!({ "csv": csv });
        let (status, _) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
        assert_eq!(status, 400, "{csv}");
    }
}

#[tokio::test]
async fn 파일로_쓸_수_없는_글자는_까닭을_알린다() {
    let app = server();
    let rows =
        json!([{ "index": 0, "row": { "code": "2001", "item": "가상 🎁", "category": "도서" } }]);
    let (status, _) = import(&app, "kim", "append", rows, &["code", "item", "category"]).await;
    assert_eq!(status, 200);
    for (csv, code) in [
        (json!({ "encoding": "cp949" }), "FILE_ENCODING_INVALID"),
        (json!({ "quote": "none" }), "FILE_QUOTE_NEEDED"),
    ] {
        let mut body = prepare_body(&app, "kim", Value::Null, &COLUMNS).await;
        body["format"] = json!("csv");
        body["options"] = json!({ "csv": csv });
        let (_, prepared) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
        let confirmation = prepared["confirmationId"].as_str().unwrap();
        let (_, job) = start(&app, "kim", code, confirmation).await;
        assert_eq!(
            (&job["status"], &job["code"]),
            (&json!("failed"), &json!(code))
        );
        assert_eq!(download_code(&app, "kim", &job).await, (400, code.into()));
        let log = audit_log(&app).await;
        assert!(log.iter().any(|entry| entry["code"] == code
            && entry["result"] == "failed"
            && entry["scope"] == "csv:all"));
    }
}

/// 보이는 행은 선택 권한과 관계없고, 조건을 뺀 전체는 화면의 결과와 견주지 않는다.
#[tokio::test]
async fn 늘어난_범위의_행을_확인한다() {
    let app = server();
    let deny = json!({ "rowAccess": { "user": "kim", "rules": [{ "status": "완료", "deny": ["select"] }] } });
    demo(&app, deny).await;
    let ask = async |scope: &str, change: Value| {
        // 0003은 완료 주문이라 고를 수 없다.
        let mut body = prepare_body(&app, "kim", json!(["ord-0003", "ord-0001"]), &["code"]).await;
        body["scope"] = json!(scope);
        for (name, value) in change.as_object().unwrap() {
            body[name] = value.clone();
        }
        call(&app, "kim", "POST", "/api/exports/prepare", body).await
    };
    assert_eq!(ask("selected", json!({})).await.0, 409);
    for scope in ["page", "cells"] {
        let (status, prepared) = ask(scope, json!({})).await;
        assert_eq!((status, &prepared["count"]), (200, &json!(2)));
        let confirmation = prepared["confirmationId"].as_str().unwrap();
        let (_, job) = start(&app, "kim", scope, confirmation).await;
        let rows = sheet(download(&app, "kim", &job).await.2);
        assert_eq!(rows[1..], [vec![text("0001")], vec![text("0003")]]);
        for (change, status, code) in [
            (json!({ "keys": null }), 400, "QUERY_INVALID"),
            (
                json!({ "keys": null, "excludedKeys": [] }),
                400,
                "QUERY_INVALID",
            ),
            (json!({ "keys": [] }), 400, "EXPORT_NO_ROWS"),
            (
                json!({ "keys": ["ord-0001", "ord-0001"] }),
                400,
                "QUERY_INVALID",
            ),
            (
                json!({ "keys": ["ord-0001", "ord-0200"] }),
                409,
                "EXPORT_SCOPE_CHANGED",
            ),
            (json!({ "resultId": "r-0" }), 409, "EXPORT_SCOPE_CHANGED"),
        ] {
            let (got, value) = ask(scope, change).await;
            assert_eq!((got, value["code"].as_str()), (status, Some(code)));
        }
    }
    let every = json!({ "search": "", "filters": {}, "condition": null, "sort": [] });
    let (_, prepared) = ask("everything", json!({ "keys": null, "query": every })).await;
    assert_eq!(prepared["count"], 1250);
    assert_eq!(ask("everything", json!({})).await.0, 400);
}

#[tokio::test]
async fn 내보낸_형식과_범위와_사유를_기록한다() {
    let app = server();
    let given =
        json!({ "format": "csv", "scope": "page", "keys": ["ord-0001"], "reason": " 배송 점검 " });
    export_as(&app, "kim", given.clone()).await;
    // 거절한 시도에도 남긴다.
    let mut body = prepare_body(&app, "choi", Value::Null, &COLUMNS).await;
    for (name, value) in given.as_object().unwrap() {
        body[name] = value.clone();
    }
    call(&app, "choi", "POST", "/api/exports/prepare", body).await;
    let log = audit_log(&app).await;
    let found: Vec<(&Value, &Value)> = log
        .iter()
        .filter(|entry| entry["action"] == "export")
        .inspect(|entry| {
            assert_eq!(entry["scope"], "csv:page");
            assert_eq!(entry["reason"], "배송 점검");
        })
        .map(|entry| (&entry["result"], &entry["count"]))
        .collect();
    let one = json!(1);
    assert_eq!(
        found,
        [
            (&json!("denied"), &Value::Null),
            (&json!("done"), &one),
            (&json!("started"), &one)
        ]
    );
    // 화면이 보내는 내보내기 기록의 사유와 가져오기 기록도 받는다.
    for (action, status) in [("export", 200), ("import", 400)] {
        let entry = json!({ "id": "1", "at": "2027-01-02T03:04:05.000Z", "grid": "orders",
            "action": action, "result": "done", "source": "user", "scope": "append", "reason": "점검" });
        let (got, _) = call(&app, "kim", "POST", "/api/audit", entry.clone()).await;
        assert_eq!(got, status);
        let mut plain = entry;
        plain.as_object_mut().unwrap().remove("reason");
        assert_eq!(call(&app, "kim", "POST", "/api/audit", plain).await.0, 200);
    }
}

const LINKED: [&str; 4] = ["code", "item", "quantity", "memo"];

async fn check(
    app: &Router,
    user: &str,
    mode: &str,
    rows: Value,
    columns: &[&str],
    keep: Value,
) -> (u16, Value) {
    let body = json!({ "mode": mode, "rows": rows, "columns": columns, "keep": keep,
        "scope": { "search": "" } });
    call(app, user, "POST", "/api/imports/check", body).await
}

/// 확인하고 받은 식별자로 바로 반영한다.
async fn import(
    app: &Router,
    user: &str,
    mode: &str,
    rows: Value,
    columns: &[&str],
) -> (u16, Value) {
    let (status, checked) = check(app, user, mode, rows.clone(), columns, json!([])).await;
    assert_eq!(status, 200, "{checked}");
    let remove = if mode == "replace" {
        checked["missing"].clone()
    } else {
        json!([])
    };
    let body = json!({ "requestKey": format!("{mode}-{}", checked["token"]), "mode": mode,
        "rows": rows, "remove": remove, "keep": [], "token": checked["token"], "columns": columns });
    call(app, user, "POST", "/api/imports", body).await
}

async fn total(app: &Router) -> Value {
    let query = json!({ "search": "", "filters": {}, "condition": null, "sort": [] });
    load(app, "kim", &query, 1, 10).await.1["total"].clone()
}

async fn order(app: &Router, code: &str) -> Value {
    let path = format!("/api/orders/ord-{code}");
    call(app, "kim", "GET", &path, Value::Null).await.1
}

#[tokio::test]
async fn 가져온_행을_주문_코드로_다시_판정한다() {
    let app = server();
    // 화면이 보낸 state와 key는 모두 거짓이다.
    let rows = json!([
        { "index": 0, "state": "same", "key": "0001", "row": { "code": "2001", "item": "새 품목", "quantity": null, "memo": {} } },
        { "index": 1, "state": "new", "key": "9999", "row": { "code": "0001", "item": "바꾼 품목", "quantity": 2, "memo": null } },
        { "index": 2, "state": "changed", "key": null, "row": { "code": "0002", "quantity": 3 } },
        { "index": 3, "state": "new", "row": { "code": "0003", "status": "완료", "quantity": 4 } },
        { "index": 4, "state": "new", "row": { "code": "2002" } }
    ]);
    let (status, value) = check(&app, "kim", "upsert", rows, &LINKED, json!([])).await;
    assert_eq!(status, 200, "{value}");
    assert_eq!(value["missing"], json!([]));
    assert!(!value["token"].as_str().unwrap().contains("kim"));
    assert_eq!(
        value["rows"],
        json!([
            { "index": 0, "state": "new", "changes": [], "errors": [] },
            { "index": 1, "state": "changed", "changes": [
                { "key": "item", "before": "가상 시집", "after": "바꾼 품목" },
                { "key": "memo", "before": "가상 메모 1", "after": "" }
            ], "errors": [] },
            { "index": 2, "state": "same", "changes": [], "errors": [] },
            { "index": 3, "state": "same", "changes": [], "errors": [] },
            { "index": 4, "state": "error", "changes": [], "errors": [{ "key": "item", "code": "REQUIRED" }] }
        ])
    );
}

#[tokio::test]
async fn 가져온_값의_규칙을_확인한다() {
    let app = server();
    let columns = [
        "code",
        "category",
        "item",
        "quantity",
        "amount",
        "status",
        "orderedOn",
        "buyer",
        "contact",
        "memo",
    ];
    for (name, value, code) in [
        ("code", json!("12a4"), Some("INVALID")),
        ("code", json!("１２３４"), Some("INVALID")),
        ("code", json!(2001), Some("INVALID")),
        ("code", json!(""), Some("KEY_MISSING")),
        ("code", json!({}), Some("KEY_MISSING")),
        ("code", json!("0001"), Some("KEY_EXISTS")),
        ("category", json!("음반"), Some("OPTION_UNKNOWN")),
        ("status", json!(1), Some("OPTION_UNKNOWN")),
        ("item", json!(" "), Some("REQUIRED")),
        ("item", json!("가".repeat(100)), None),
        ("item", json!("가".repeat(101)), Some("TEXT_TOO_LONG")),
        ("quantity", json!(-3), None),
        ("quantity", json!("12"), None),
        ("quantity", json!(0), Some("INVALID")),
        ("quantity", json!(1.5), Some("INVALID")),
        ("quantity", json!("많이"), Some("NUMBER_INVALID")),
        ("quantity", json!(1e300), Some("INVALID")),
        ("amount", json!(0), None),
        ("amount", json!(-1), Some("INVALID")),
        ("orderedOn", json!("2027-02-29"), Some("DATE_INVALID")),
        ("orderedOn", json!(20270101), Some("DATE_INVALID")),
        ("memo", json!("가".repeat(1001)), Some("TEXT_TOO_LONG")),
    ] {
        let mut row = json!({ "code": "2001", "item": "새 품목" });
        row[name] = value.clone();
        let rows = json!([{ "index": 7, "state": "new", "row": row }]);
        let (_, answer) = check(&app, "kim", "append", rows, &columns, json!([])).await;
        let judged = &answer["rows"][0];
        match code {
            None => assert_eq!(judged["state"], "new", "{name} {value}"),
            Some(code) => {
                assert_eq!(judged["state"], "error", "{name} {value}");
                assert_eq!(judged["errors"].as_array().unwrap().len(), 1);
                let error = &judged["errors"][0];
                assert_eq!(
                    (&error["key"], &error["code"]),
                    (&json!(name), &json!(code))
                );
                assert_eq!(error["message"].is_string(), code == "INVALID");
            }
        }
    }
    let twice = json!([
        { "index": 0, "row": { "code": "2001", "item": "하나" } },
        { "index": 1, "row": { "code": "2001", "item": "둘" } }
    ]);
    let (_, answer) = check(&app, "kim", "append", twice, &LINKED, json!([])).await;
    for row in answer["rows"].as_array().unwrap() {
        assert_eq!(row["errors"][0]["code"], "KEY_DUPLICATE");
    }
    let absent = json!([{ "index": 0, "row": { "code": "2001", "item": "하나" } }]);
    let (_, answer) = check(&app, "kim", "update", absent, &LINKED, json!([])).await;
    assert_eq!(answer["rows"][0]["errors"][0]["code"], "KEY_NOT_FOUND");
    // 기존 주문의 필수값은 비울 수 없다.
    let blank = json!([{ "index": 0, "row": { "code": "0001", "item": null, "quantity": null } }]);
    let (_, answer) = check(&app, "kim", "update", blank, &LINKED, json!([])).await;
    let codes: Vec<&Value> = answer["rows"][0]["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|error| &error["code"])
        .collect();
    assert_eq!(codes, ["REQUIRED", "REQUIRED"]);
}

#[tokio::test]
async fn 맞는_행만_반영하고_같은_요청은_두_번_반영하지_않는다() {
    let app = server();
    // 이미 있는 주문을 새 행이라고 속여도 더하지 않는다.
    let rows = json!([
        { "index": 0, "state": "new", "row": { "code": "2001", "item": "새 품목", "category": null } },
        { "index": 1, "state": "new", "row": { "code": "0001", "item": "가짜" } },
        { "index": 2, "state": "new", "row": { "code": "2002", "item": "새 품목", "quantity": 0 } }
    ]);
    let (_, checked) = check(&app, "kim", "append", rows.clone(), &LINKED, json!([])).await;
    let body = json!({ "requestKey": "k", "mode": "append", "rows": rows, "token": checked["token"], "columns": LINKED });
    let send = async |user: &str, body: &Value| {
        call(&app, user, "POST", "/api/imports", body.clone()).await
    };
    let first = send("kim", &body).await;
    assert_eq!(
        first,
        (
            200,
            json!({ "applied": 1, "failed": [
                { "index": 1, "key": "code", "code": "KEY_EXISTS" },
                { "index": 2, "key": "quantity", "code": "INVALID", "message": "수량은 0일 수 없습니다." }
            ] })
        )
    );
    assert_eq!(total(&app).await, 1251);
    assert_eq!(send("kim", &body).await, first);
    assert_eq!(total(&app).await, 1251);
    assert_eq!(
        order(&app, "2001").await,
        json!({ "key": "ord-2001", "version": 2, "code": "2001", "category": "문구", "item": "새 품목", "quantity": 1,
            "amount": 0, "status": "접수", "orderedOn": "2027-01-01", "buyer": "", "contact": "", "memo": "" })
    );
    assert_eq!(order(&app, "0001").await["item"], "가상 시집");
    let query = json!({ "search": "", "filters": {}, "condition": null, "sort": [] });
    let (_, last) = load(&app, "kim", &query, 126, 10).await;
    assert_eq!(last["rows"][0]["key"], "ord-2001");

    let mut other = body.clone();
    other["rows"][0]["row"]["item"] = json!("다른 품목");
    let (status, value) = send("kim", &other).await;
    assert_eq!(
        (status, &value["code"]),
        (409, &json!("IMPORT_REQUEST_CONFLICT"))
    );
    // 자료가 바뀌었으므로 새 키로는 다시 확인해야 한다. 요청 키는 사용자마다 따로다.
    other["requestKey"] = json!("k2");
    let (status, value) = send("kim", &other).await;
    assert_eq!((status, &value["code"]), (409, &json!("IMPORT_CHANGED")));
    let (status, value) = send("park", &body).await;
    assert_eq!((status, &value["code"]), (409, &json!("IMPORT_CHANGED")));

    let log = audit_log(&app).await;
    let done: Vec<&Value> = log
        .iter()
        .filter(|entry| entry["action"] == "import" && entry["code"].is_null())
        .collect();
    assert_eq!(done.len(), 1);
    assert_eq!(
        (&done[0]["result"], &done[0]["count"], &done[0]["scope"]),
        (&json!("partial"), &json!(1), &json!("append"))
    );
    assert!(!json!(log).to_string().contains("품목"));

    // 초기화하면 자료와 요청 키를 함께 되돌린다.
    demo(&app, json!({ "reset": true })).await;
    assert_eq!(total(&app).await, 1250);
    assert_eq!(send("kim", &body).await.1["code"], "IMPORT_CHANGED");
}

#[tokio::test]
async fn 확인한_뒤에_달라졌으면_다시_확인한다() {
    let app = server();
    let rows = json!([{ "index": 0, "row": { "code": "0001", "item": "바꿈" } }]);
    for change in [
        json!({ "swap": true }),
        json!({ "empty": true }),
        json!({ "permissions": { "user": "kim", "hidden": ["memo"] } }),
        json!({ "permissions": { "user": "kim", "masked": ["buyer"] } }),
    ] {
        demo(&app, json!({ "reset": true })).await;
        let columns = ["code", "item"];
        let (_, checked) = check(&app, "kim", "update", rows.clone(), &columns, json!([])).await;
        demo(&app, change).await;
        let mut body = json!({ "requestKey": "k", "mode": "update", "rows": rows,
            "token": checked["token"], "columns": columns });
        for _ in 0..2 {
            let (status, value) = call(&app, "kim", "POST", "/api/imports", body.clone()).await;
            assert_eq!((status, &value["code"]), (409, &json!("IMPORT_CHANGED")));
            body.as_object_mut().unwrap().remove("token");
        }
        demo(&app, json!({ "empty": false })).await;
        assert_eq!(order(&app, "0001").await["item"], "가상 시집");
    }
}

#[tokio::test]
async fn 전체_교체는_모두_맞을_때만_반영한다() {
    let app = server();
    let rows = json!([
        { "index": 4, "row": { "code": "0001", "item": "바꾼 품목" } },
        { "index": 5, "row": { "code": "0002" } },
        { "index": 6, "row": { "code": "2001", "item": "새 품목" } }
    ]);
    let columns = ["code", "item"];
    let (_, checked) = check(
        &app,
        "kim",
        "replace",
        rows.clone(),
        &columns,
        json!(["0003"]),
    )
    .await;
    let missing = checked["missing"].as_array().unwrap();
    assert_eq!((missing.len(), &missing[0]), (1247, &json!("0004")));
    let base = json!({ "mode": "replace", "rows": rows, "remove": missing, "keep": ["0003"],
        "token": checked["token"], "columns": columns });
    let send = async |key: &str, change: Value| {
        let mut body = base.clone();
        body["requestKey"] = json!(key);
        for (name, value) in change.as_object().unwrap() {
            body[name] = value.clone();
        }
        call(&app, "kim", "POST", "/api/imports", body).await
    };
    // 지울 주문이 확인한 것과 다르면 멈춘다.
    for change in [
        json!({ "remove": [] }),
        json!({ "keep": [] }),
        json!({ "remove": missing[1..] }),
    ] {
        let (status, value) = send("a", change).await;
        assert_eq!((status, &value["code"]), (409, &json!("IMPORT_CHANGED")));
    }
    let mut wrong = rows.clone();
    wrong[2]["row"]["item"] = json!("");
    let (status, value) = send("b", json!({ "rows": wrong })).await;
    assert_eq!((status, &value["applied"]), (200, &json!(0)));
    let failed = value["failed"].as_array().unwrap();
    let indexes: Vec<&Value> = failed.iter().map(|item| &item["index"]).collect();
    assert_eq!(indexes, [6]);
    assert_eq!(
        failed[0],
        json!({ "index": 6, "key": "item", "code": "REQUIRED" })
    );
    assert_eq!(total(&app).await, 1250);

    // 순서가 달라도 같은 주문이면 된다.
    let reversed: Vec<&Value> = missing.iter().rev().collect();
    let (_, value) = send("c", json!({ "remove": reversed })).await;
    assert_eq!(value, json!({ "applied": 1249, "failed": [] }));
    assert_eq!(total(&app).await, 4);
    assert_eq!(order(&app, "0001").await["item"], "바꾼 품목");
    assert_eq!(order(&app, "0003").await["code"], "0003");
    let log = audit_log(&app).await;
    let results: Vec<&Value> = log
        .iter()
        .filter(|entry| entry["action"] == "import" && entry["code"].is_null())
        .map(|entry| &entry["result"])
        .collect();
    assert_eq!(results, ["done", "failed"]);

    let compared = check(&app, "kim", "compare", json!([]), &["code"], json!([])).await;
    assert_eq!(compared.1["missing"].as_array().unwrap().len(), 4);
    for change in [json!({ "mode": "compare" }), json!({ "mode": "upsert" })] {
        assert_eq!(send("d", change).await.0, 400);
    }
}

#[tokio::test]
async fn 가져오기_권한과_열을_확인한다() {
    let app = server();
    let (_, session) = call(&app, "kim", "GET", "/api/session", Value::Null).await;
    assert_eq!(session["permissions"]["import"], true);
    let (_, shown) = load(&app, "lee", &books(), 1, 10).await;
    assert_eq!(shown["permissions"]["import"], false);

    let row = |extra: Value| {
        let mut row = json!({ "code": "2001", "item": "새 품목" });
        for (name, value) in extra.as_object().unwrap() {
            row[name] = value.clone();
        }
        json!([{ "index": 0, "row": row }])
    };
    let basic = ["code", "item"];
    let more = ["code", "item", "contact"];
    for (user, rows, columns, status) in [
        ("kim", row(json!({})), &basic[..], 200),
        ("park", row(json!({})), &basic[..], 200),
        ("park", row(json!({ "contact": null })), &basic[..], 200),
        ("park", row(json!({})), &more[..], 403),
        ("park", row(json!({ "contact": "010" })), &basic[..], 403),
        ("kim", row(json!({ "nope": 1 })), &basic[..], 403),
        ("lee", row(json!({})), &basic[..], 403),
        ("choi", row(json!({})), &basic[..], 403),
        ("none", row(json!({})), &basic[..], 403),
        ("", row(json!({})), &basic[..], 401),
    ] {
        let (got, value) = check(&app, user, "append", rows.clone(), columns, json!([])).await;
        assert_eq!(got, status, "{user} {value}");
        if status == 403 {
            assert_eq!(value["code"], "ACCESS_DENIED");
            let body =
                json!({ "requestKey": "k", "mode": "append", "rows": rows, "columns": columns });
            assert_eq!(call(&app, user, "POST", "/api/imports", body).await.0, 403);
        }
    }
    for change in [
        json!({ "masked": ["contact"] }),
        json!({ "masked": [], "import": false }),
        json!({ "import": true, "hidden": ["code"] }),
    ] {
        let mut change = change;
        change["user"] = json!("kim");
        demo(&app, json!({ "permissions": change })).await;
        let (status, _) = check(&app, "kim", "replace", json!([]), &["contact"], json!([])).await;
        assert_eq!(status, 403, "{change}");
    }
    let log = audit_log(&app).await;
    assert!(log.iter().any(|entry| entry["user"] == "lee"
        && entry["action"] == "import"
        && entry["result"] == "denied"
        && entry["scope"] == "append"));
}

#[tokio::test]
async fn 가져오기의_크기와_모양을_제한한다() {
    let app = server();
    let rows = |count: usize| -> Value {
        (0..count)
            .map(|index| json!({ "index": index, "row": { "code": format!("{:04}", index % 10_000), "item": "가상" } }))
            .collect()
    };
    // 다른 경로의 본문 상한보다 크다.
    let (status, value) = check(&app, "kim", "compare", rows(20_000), &LINKED, json!([])).await;
    assert_eq!(status, 200);
    assert_eq!(value["rows"].as_array().unwrap().len(), 20_000);
    let (status, _) = check(&app, "kim", "compare", rows(100_001), &LINKED, json!([])).await;
    assert_eq!(status, 400);
    let large =
        json!([{ "index": 0, "row": { "code": "2001", "memo": "x".repeat(32 * 1024 * 1024) } }]);
    let (status, _) = check(&app, "kim", "append", large, &LINKED, json!([])).await;
    assert_eq!(status, 413);
    let same = json!([{ "index": 0, "row": {} }, { "index": 0, "row": {} }]);
    assert_eq!(
        check(&app, "kim", "append", same, &LINKED, json!([]))
            .await
            .0,
        400
    );
    assert_eq!(
        check(&app, "kim", "merge", json!([]), &LINKED, json!([]))
            .await
            .0,
        400
    );
}

/// 빈 목록을 보이는 중에 가져오면 보이지 않던 주문과 섞이지 않는다.
#[tokio::test]
async fn 빈_목록에_가져온다() {
    let app = server();
    demo(&app, json!({ "empty": true })).await;
    let rows = json!([{ "index": 0, "row": { "code": "0001", "item": "새 품목" } }]);
    let (_, value) = import(&app, "kim", "append", rows, &LINKED).await;
    assert_eq!(value["applied"], 1);
    assert_eq!(total(&app).await, 1);
}

// ── 저장, 충돌, 집계와 자료 갱신 ─────────────────────────────

fn changed(key: &str, version: u64, values: Value) -> Value {
    json!({ "key": key, "kind": "changed", "version": version, "values": values, "before": {} })
}

fn added(key: &str, values: Value) -> Value {
    json!({ "key": key, "kind": "new", "values": values, "before": {} })
}

fn removed(key: &str, version: u64) -> Value {
    json!({ "key": key, "kind": "deleted", "version": version, "values": {}, "before": {} })
}

async fn save(app: &Router, user: &str, id: &str, changes: Value) -> (u16, Value) {
    let body = json!({ "requestId": id, "changes": changes });
    call(app, user, "POST", "/api/orders/save", body).await
}

/// 저장에 성공하고 받은 행별 결과.
async fn results(app: &Router, user: &str, id: &str, changes: Value) -> Vec<Value> {
    let (status, value) = save(app, user, id, changes).await;
    assert_eq!(status, 200, "{value}");
    value["results"].as_array().unwrap().clone()
}

async fn demo_edit(app: &Router, user: &str, body: Value) -> (u16, Value) {
    call(app, user, "POST", "/api/demo/edit", body).await
}

fn denied(key: &str) -> Value {
    json!({ "key": key, "status": "failed", "code": "ACCESS_DENIED" })
}

fn saves_in(log: &[Value]) -> Vec<(String, Value)> {
    // 최근 기록이 앞에 있으므로 일어난 순서로 뒤집는다.
    log.iter()
        .rev()
        .filter(|entry| entry["action"] == "edit.save")
        .map(|entry| {
            (
                entry["result"].as_str().unwrap().to_owned(),
                entry["count"].clone(),
            )
        })
        .collect()
}

#[tokio::test]
async fn 저장하면_판이_오르고_조회에_싣는다() {
    let app = server();
    let (_, before) = load(&app, "kim", &books(), 1, 30).await;
    assert_eq!(before["rows"][0]["version"], 1);

    let found = results(
        &app,
        "kim",
        "s1",
        json!([changed(
            "ord-0001",
            1,
            json!({ "item": "고친 품목", "quantity": "7" })
        )]),
    )
    .await;
    assert_eq!(found[0]["status"], "saved");
    assert_eq!(
        (&found[0]["row"]["version"], &found[0]["row"]["quantity"]),
        (&json!(2), &json!(7))
    );
    assert_eq!(order(&app, "0001").await, found[0]["row"]);
    let (_, after) = load(&app, "kim", &books(), 1, 30).await;
    assert_ne!(after["resultId"], before["resultId"]);
    assert_eq!(after["rows"][0]["version"], 2);

    // 값이 그대로면 판이 오르지 않는다.
    let same = results(
        &app,
        "kim",
        "s2",
        json!([changed("ord-0001", 2, json!({ "item": "고친 품목" }))]),
    )
    .await;
    assert_eq!(same[0]["row"]["version"], 2);

    // 분류 맞바꾸기와 가져오기도 판을 올린다.
    demo(&app, json!({ "swap": true })).await;
    assert_eq!(order(&app, "0002").await["version"], 2);
    let rows = json!([{ "index": 0, "row": { "code": "0001", "item": "가져온 품목" } }]);
    let (status, value) = import(&app, "kim", "update", rows, &["code", "item"]).await;
    assert_eq!((status, &value["applied"]), (200, &json!(1)), "{value}");
    assert_eq!(order(&app, "0001").await["version"], 3);
}

#[tokio::test]
async fn 판이_다르면_지금의_행을_돌려주고_반영하지_않는다() {
    let app = server();
    let (status, _) = demo_edit(
        &app,
        "kim",
        json!({ "key": "ord-0001", "values": { "item": "남이 고친 품목" } }),
    )
    .await;
    assert_eq!(status, 200);
    let now = order(&app, "0001").await;
    let found = results(
        &app,
        "kim",
        "s1",
        json!([
            changed("ord-0001", 1, json!({ "item": "내 품목" })),
            removed("ord-0002", 9),
            { "key": "ord-0003", "kind": "changed", "values": { "item": "판 없음" }, "before": {} },
            { "key": "ord-0004", "kind": "deleted", "values": {}, "before": {} },
        ]),
    )
    .await;
    assert_eq!(
        found[0],
        json!({ "key": "ord-0001", "status": "conflict", "current": now })
    );
    assert_eq!(
        (&found[1]["status"], &found[1]["current"]["version"]),
        (&json!("conflict"), &json!(1))
    );
    for at in [2, 3] {
        assert_eq!(
            (&found[at]["status"], &found[at]["code"]),
            (&json!("failed"), &json!("VERSION_REQUIRED"))
        );
    }
    assert_eq!(order(&app, "0001").await["item"], "남이 고친 품목");
    assert_eq!(order(&app, "0003").await["version"], 1);
    assert_eq!(total(&app).await, 1250);

    demo_edit(&app, "kim", json!({ "key": "ord-0001", "remove": true })).await;
    let gone = results(
        &app,
        "kim",
        "s2",
        json!([changed("ord-0001", 2, json!({ "item": "다시" }))]),
    )
    .await;
    assert_eq!(
        gone[0],
        json!({ "key": "ord-0001", "status": "conflict", "current": null })
    );
    assert!(gone[0].as_object().unwrap().contains_key("current"));
    assert_eq!(total(&app).await, 1249);
}

#[tokio::test]
async fn 같은_저장_요청은_두_번_반영하지_않는다() {
    let app = server();
    let changes = json!([
        changed("ord-0001", 1, json!({ "item": "한 번" })),
        added("new-1", json!({ "code": "2001", "item": "새 품목" })),
    ]);
    let first = save(&app, "kim", "same", changes.clone()).await;
    assert_eq!(first.0, 200, "{}", first.1);
    assert_eq!(save(&app, "kim", "same", changes.clone()).await, first);
    assert_eq!(total(&app).await, 1251);
    assert_eq!(order(&app, "0001").await["version"], 2);

    let other = json!([changed("ord-0001", 2, json!({ "item": "다른 내용" }))]);
    let (status, value) = save(&app, "kim", "same", other).await;
    assert_eq!(
        (status, &value["code"], &value["requestId"]),
        (409, &json!("SAVE_REQUEST_CONFLICT"), &json!("same"))
    );
    assert_eq!(order(&app, "0001").await["item"], "한 번");
    // 요청 식별자는 사용자마다 따로다. 판과 코드가 달라 반영되지 않는다.
    let theirs = results(&app, "park", "same", changes.clone()).await;
    assert_eq!(theirs[0]["status"], "conflict");
    assert_eq!(theirs[1]["errors"][0]["code"], "KEY_EXISTS");

    // 다시 보낼 때도 지금 권한으로 판정하고 가린 값은 원문으로 내지 않는다.
    mask_contact(&app, "kim").await;
    let again = save(&app, "kim", "same", changes.clone()).await;
    assert_eq!(again.0, 200);
    assert_eq!(again.1["results"][0]["row"]["contact"], "010-****-0001");
    assert_no_contact(&again.1.to_string());
    demo(
        &app,
        json!({ "permissions": { "user": "kim", "hidden": ["item"] } }),
    )
    .await;
    let hidden = save(&app, "kim", "same", changes.clone()).await.1;
    assert!(hidden["results"][0]["row"].get("item").is_none());
    demo(
        &app,
        json!({ "permissions": { "user": "kim", "read": false } }),
    )
    .await;
    let (status, value) = save(&app, "kim", "same", changes).await;
    assert_eq!((status, &value["code"]), (403, &json!("ACCESS_DENIED")));
}

#[tokio::test]
async fn 답을_잃은_저장을_다시_보내도_한_번만_반영한다() {
    let app = server();
    let changes = json!([
        changed("ord-0001", 1, json!({ "item": "잃은 답" })),
        added("new-1", json!({ "code": "2001", "item": "새 품목" })),
    ]);
    demo(
        &app,
        json!({ "failNext": { "route": "save", "afterWork": true } }),
    )
    .await;
    let (status, value) = save(&app, "kim", "lost", changes.clone()).await;
    assert_eq!((status, &value["code"]), (503, &json!("NETWORK_ERROR")));
    assert_eq!(total(&app).await, 1251);
    let found = results(&app, "kim", "lost", changes).await;
    assert_eq!(found[0]["status"], "saved");
    assert_eq!(found[1]["newKey"], "ord-2001");
    assert_eq!(total(&app).await, 1251);
    assert_eq!(order(&app, "0001").await["version"], 2);

    // 처리 전에 실패하면 반영하지 않는다.
    demo(&app, json!({ "failNext": { "route": "save" } })).await;
    let next = json!([changed("ord-0002", 1, json!({ "item": "실패" }))]);
    assert_eq!(save(&app, "kim", "n", next.clone()).await.0, 503);
    assert_eq!(order(&app, "0002").await["version"], 1);

    demo(&app, json!({ "delayNextSaveMs": 30 })).await;
    let started = std::time::Instant::now();
    assert_eq!(results(&app, "kim", "n", next).await[0]["status"], "saved");
    assert!(started.elapsed() >= Duration::from_millis(30));
}

#[tokio::test]
async fn 서버_오류로_실패하게_한_저장은_다시_보내면_된다() {
    let app = server();
    demo(
        &app,
        json!({ "failNext": { "route": "save", "code": "SERVER_ERROR" } }),
    )
    .await;
    let next = json!([changed("ord-0002", 1, json!({ "item": "다시" }))]);
    let (status, value) = save(&app, "kim", "n", next.clone()).await;
    assert_eq!((status, &value["code"]), (500, &json!("SERVER_ERROR")));
    assert_eq!(results(&app, "kim", "n", next).await[0]["status"], "saved");
}

#[tokio::test]
async fn 지운_뒤_같은_코드로_가져온_주문에_앞선_편집을_넣지_않는다() {
    let app = server();
    let rows = |item: &str| json!([incoming(0, "9001", item)]);
    let (status, _) = import(&app, "kim", "append", rows("처음 품목"), &["code", "item"]).await;
    assert_eq!(status, 200);
    let first = order(&app, "9001").await["version"].as_u64().unwrap();
    let gone = results(&app, "kim", "d", json!([removed("ord-9001", first)])).await;
    assert_eq!(gone[0]["status"], "saved");
    let (status, _) = import(&app, "kim", "append", rows("다른 품목"), &["code", "item"]).await;
    assert_eq!(status, 200);
    let late = json!([changed("ord-9001", first, json!({ "quantity": 7 }))]);
    assert_eq!(
        results(&app, "kim", "late", late).await[0]["status"],
        "conflict"
    );
    assert_eq!(order(&app, "9001").await["quantity"], 1);
}

#[tokio::test]
async fn 저장_권한은_요청마다_전체_행_열로_확인한다() {
    let app = server();
    let one = json!([changed("ord-0001", 1, json!({ "item": "x" }))]);
    for user in ["choi", "none"] {
        let (status, value) = save(&app, user, "a", one.clone()).await;
        assert_eq!((status, &value["code"]), (403, &json!("ACCESS_DENIED")));
    }
    let (_, session) = call(&app, "lee", "GET", "/api/session", Value::Null).await;
    let allowed = &session["permissions"];
    assert_eq!(
        (&allowed["create"], &allowed["edit"], &allowed["delete"]),
        (&json!(false), &json!(true), &json!(false))
    );
    let found = results(
        &app,
        "lee",
        "b",
        json!([
            added("new-1", json!({ "code": "2001", "item": "새 품목" })),
            removed("ord-0002", 1),
            changed("ord-0003", 1, json!({ "item": "lee가 고침" })),
        ]),
    )
    .await;
    assert_eq!(found[0], denied("new-1"));
    assert_eq!(found[1], denied("ord-0002"));
    assert_eq!(found[2]["status"], "saved");
    assert_eq!(total(&app).await, 1250);

    // park는 연락처를 볼 수 없다. 없는 열과 같은 답이고 그 행은 아무것도 바뀌지 않는다.
    let found = results(
        &app,
        "park",
        "c",
        json!([
            changed("ord-0001", 1, json!({ "item": "x", "contact": "010" })),
            changed("ord-0004", 1, json!({ "item": "x", "nope": "010" })),
        ]),
    )
    .await;
    assert_eq!(found, [denied("ord-0001"), denied("ord-0004")]);
    assert_eq!(order(&app, "0001").await["version"], 1);

    mask_contact(&app, "kim").await;
    let found = results(
        &app,
        "kim",
        "d",
        json!([changed("ord-0001", 1, json!({ "contact": "010" }))]),
    )
    .await;
    assert_eq!(found, [denied("ord-0001")]);

    // ord-0003은 «완료», ord-0001은 «준비»다.
    demo(
        &app,
        json!({ "rowAccess": { "user": "kim", "rules": [
            { "status": "완료", "deny": ["edit", "delete"] },
            { "status": "준비", "cells": { "item": ["edit"] } }
        ] } }),
    )
    .await;
    let found = results(
        &app,
        "kim",
        "e",
        json!([
            changed("ord-0003", 2, json!({ "memo": "x" })),
            removed("ord-0007", 1),
            changed("ord-0001", 1, json!({ "item": "x", "memo": "x" })),
            changed("ord-0005", 1, json!({ "memo": "반영" })),
        ]),
    )
    .await;
    assert_eq!(
        found[..3],
        [denied("ord-0003"), denied("ord-0007"), denied("ord-0001")]
    );
    assert_eq!(found[3]["status"], "saved");
    assert_eq!(order(&app, "0001").await["memo"], "가상 메모 1");
    let (_, judged) = load(&app, "kim", &books(), 1, 10).await;
    assert_eq!(
        judged["access"]["ord-0003"]["deny"],
        json!(["edit", "delete"])
    );

    demo(
        &app,
        json!({ "permissions": { "user": "kim", "create": false, "edit": false, "delete": false } }),
    )
    .await;
    let (status, value) = save(&app, "kim", "f", one).await;
    assert_eq!((status, &value["code"]), (403, &json!("ACCESS_DENIED")));
    assert_eq!(
        saves_in(&audit_log(&app).await),
        [
            ("denied".to_owned(), Value::Null),
            ("denied".to_owned(), Value::Null),
            ("partial".to_owned(), json!(1)),
            ("denied".to_owned(), json!(0)),
            ("denied".to_owned(), json!(0)),
            ("partial".to_owned(), json!(1)),
            ("denied".to_owned(), Value::Null),
        ]
    );
}

#[tokio::test]
async fn 충돌한_지금의_행에_가린_원문과_숨긴_열을_싣지_않는다() {
    let app = server();
    mask_contact(&app, "kim").await;
    let found = results(
        &app,
        "kim",
        "a",
        json!([changed("ord-0001", 9, json!({ "item": "x" }))]),
    )
    .await;
    assert_eq!(found[0]["current"]["contact"], "010-****-0001");
    assert_no_contact(&found[0].to_string());
    let found = results(
        &app,
        "park",
        "a",
        json!([changed("ord-0001", 9, json!({ "item": "x" }))]),
    )
    .await;
    assert!(found[0]["current"].get("contact").is_none());
    assert!(!json!(audit_log(&app).await).to_string().contains("품목"));
}

#[tokio::test]
async fn 업무_규칙에_어긋난_행은_일부도_반영하지_않는다() {
    let app = server();
    let found = results(
        &app,
        "kim",
        "a",
        json!([
            // ord-0003은 «완료»다. 메모가 맞아도 함께 버린다.
            changed(
                "ord-0003",
                1,
                json!({ "memo": "바뀜", "quantity": 9, "amount": 1 })
            ),
            changed(
                "ord-0001",
                1,
                json!({ "memo": "바뀜", "quantity": 0, "status": "없음" })
            ),
            changed(
                "ord-0002",
                1,
                json!({ "item": "", "code": "9999", "orderedOn": "2027-02-30" })
            ),
            changed("ord-0005", 1, json!({ "memo": "남는다" })),
            added("n1", json!({ "item": "코드 없음" })),
            added("n2", json!({ "code": "12", "item": "x" })),
            added("n3", json!({ "code": "0001", "item": "x" })),
            added("n4", json!({ "code": "2001" })),
        ]),
    )
    .await;
    let errors = |at: usize| -> Vec<(&str, &str)> {
        assert_eq!(found[at]["status"], "failed", "{}", found[at]);
        found[at]["errors"]
            .as_array()
            .unwrap()
            .iter()
            .map(|error| {
                assert!(error["message"].as_str().unwrap().ends_with('.'));
                (
                    error["column"].as_str().unwrap(),
                    error["code"].as_str().unwrap(),
                )
            })
            .collect()
    };
    assert_eq!(errors(0), [("quantity", "INVALID"), ("amount", "INVALID")]);
    assert_eq!(
        errors(1),
        [("quantity", "INVALID"), ("status", "OPTION_UNKNOWN")]
    );
    let mut third = errors(2);
    third.sort_unstable();
    assert_eq!(
        third,
        [
            ("code", "INVALID"),
            ("item", "REQUIRED"),
            ("orderedOn", "DATE_INVALID")
        ]
    );
    assert_eq!(found[3]["status"], "saved");
    assert_eq!(errors(4), [("code", "REQUIRED")]);
    assert_eq!(errors(5), [("code", "INVALID")]);
    assert_eq!(errors(6), [("code", "KEY_EXISTS")]);
    assert_eq!(errors(7), [("item", "REQUIRED")]);
    for code in ["0001", "0002", "0003"] {
        assert_eq!(order(&app, code).await["version"], 1, "{code}");
    }
    assert_eq!(order(&app, "0003").await["memo"], "+추가 포장");
    assert_eq!(total(&app).await, 1250);
}

#[tokio::test]
async fn 큰_금액은_승인_대기로_답하고_반영하지_않는다() {
    let app = server();
    let found = results(
        &app,
        "kim",
        "a",
        json!([
            changed("ord-0001", 1, json!({ "amount": 10_000_001, "memo": "x" })),
            added(
                "n1",
                json!({ "code": "2001", "item": "x", "amount": 10_000_001 })
            ),
            changed("ord-0002", 1, json!({ "amount": 10_000_000 })),
        ]),
    )
    .await;
    assert_eq!(found[0], json!({ "key": "ord-0001", "status": "waiting" }));
    assert_eq!(
        found[1],
        json!({ "key": "n1", "status": "waiting", "newKey": "ord-2001" })
    );
    assert_eq!(found[2]["status"], "saved");
    assert_eq!(order(&app, "0001").await["version"], 1);
    assert_eq!(total(&app).await, 1250);
    assert_eq!(
        saves_in(&audit_log(&app).await),
        [("done".to_owned(), json!(1))]
    );
}

#[tokio::test]
async fn 더하고_지우며_코드를_확인한다() {
    let app = server();
    let found = results(
        &app,
        "kim",
        "a",
        json!([
            added(
                "n1",
                json!({ "code": "2001", "item": "새 품목", "memo": null })
            ),
            added("n2", json!({ "code": "2001", "item": "겹침" })),
            removed("ord-0002", 1),
        ]),
    )
    .await;
    assert_eq!(
        found[0],
        json!({ "key": "n1", "status": "saved", "newKey": "ord-2001", "row": order(&app, "2001").await })
    );
    // 지운 주문의 코드로 다시 만들어도 옛 판과 겹치지 않는다.
    assert_eq!(found[0]["row"]["version"], 2);
    assert_eq!(found[1]["errors"][0]["code"], "KEY_EXISTS");
    assert_eq!(found[2], json!({ "key": "ord-0002", "status": "saved" }));
    assert_eq!(total(&app).await, 1250);

    let check = async |user: &str, code: &str, key: &str| {
        let body = json!({ "code": code, "key": key });
        call(&app, user, "POST", "/api/orders/check-code", body).await
    };
    let taken = json!({ "message": "이미 쓰는 주문 코드입니다." });
    let free = json!({ "message": null });
    assert_eq!(check("kim", "0001", "n3").await, (200, taken));
    assert_eq!(check("kim", "0001", "ord-0001").await, (200, free.clone()));
    assert_eq!(check("kim", "0002", "n3").await, (200, free));
    assert_eq!(check("none", "0001", "n3").await.0, 403);
    demo(
        &app,
        json!({ "permissions": { "user": "kim", "hidden": ["code"] } }),
    )
    .await;
    assert_eq!(check("kim", "0001", "n3").await.0, 403);

    for changes in [
        json!([removed("ord-0001", 1), removed("ord-0001", 1)]),
        json!(vec![removed("ord-0001", 1); 1001]),
    ] {
        let (status, value) = save(&app, "kim", "bad", changes).await;
        assert_eq!((status, &value["code"]), (400, &json!("QUERY_INVALID")));
    }
    let large = json!([changed(
        "ord-0001",
        1,
        json!({ "memo": "x".repeat(1024 * 1024) })
    )]);
    assert_eq!(save(&app, "kim", "big", large).await.0, 413);
    // 64KB를 넘어도 저장 경로는 받는다.
    let middle = json!([changed(
        "ord-0001",
        1,
        json!({ "memo": "x".repeat(100_000) })
    )]);
    assert_eq!(save(&app, "kim", "mid", middle).await.0, 200);
}

#[tokio::test]
async fn 집계는_검색_결과_전체이고_볼_수_없는_열은_뺀다() {
    let app = server();
    let (_, all) = load(&app, "kim", &books(), 1, 200).await;
    let amounts: Vec<f64> = all["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["amount"].as_f64().unwrap())
        .collect();
    let sum: f64 = amounts.iter().sum();
    let (_, first) = load(&app, "kim", &books(), 1, 10).await;
    let amount = &first["aggregates"]["amount"];
    assert_eq!(
        (amount["count"].as_u64(), amount["sum"].as_f64()),
        (Some(135), Some(sum))
    );
    assert_eq!(amount["avg"].as_f64(), Some(sum / 135.0));
    assert_eq!(first["aggregates"]["quantity"]["min"], json!(-2.0));
    let mut cached = books();
    cached["cached"] = json!({ "resultId": first["resultId"] });
    let (_, same) = load(&app, "kim", &cached, 1, 10).await;
    assert_eq!(same["unchanged"], true);
    assert_eq!(same["aggregates"], first["aggregates"]);

    let ask = async |user: &str, extra: Value| {
        let mut body = json!({ "query": books(), "columns": ["amount"] });
        for (name, value) in extra.as_object().unwrap() {
            body[name] = value.clone();
        }
        call(&app, user, "POST", "/api/orders/aggregate", body).await
    };
    let (status, whole) = ask("kim", json!({})).await;
    assert_eq!(status, 200, "{whole}");
    assert_eq!(whole, json!({ "amount": amount }));
    let (_, rest) = ask("kim", json!({ "excludedKeys": ["ord-0001", "없는 키"] })).await;
    assert_eq!(rest["amount"]["sum"].as_f64(), Some(sum - amounts[0]));
    // 고른 행은 조건 밖이어도 더하고 없는 키는 뺀다.
    let keys = json!({ "keys": ["ord-0001", "ord-0500", "없는 키"] });
    let (_, picked) = ask("kim", keys).await;
    let other = order(&app, "0500").await["amount"].as_f64().unwrap();
    assert_eq!(picked["amount"]["count"], 2);
    assert_eq!(picked["amount"]["sum"].as_f64(), Some(amounts[0] + other));

    demo(
        &app,
        json!({ "permissions": { "user": "kim", "hidden": ["amount"] } }),
    )
    .await;
    let (_, hidden) = load(&app, "kim", &books(), 1, 10).await;
    assert!(hidden["aggregates"].get("amount").is_none());
    assert!(hidden["aggregates"].get("quantity").is_some());
    for columns in [json!(["amount"]), json!(["memo"]), json!(["nope"])] {
        let (status, value) = ask("kim", json!({ "columns": columns })).await;
        assert_eq!((status, &value["code"]), (400, &json!("QUERY_INVALID")));
    }
    assert_eq!(ask("none", json!({})).await.0, 403);
}

#[tokio::test]
async fn 다른_사용자의_수정은_권한에_맞춰_돌려준다() {
    let app = server();
    mask_contact(&app, "kim").await;
    let edit = json!({ "key": "ord-0001",
        "values": { "contact": "010-9999-8888", "item": "남의 수정" } });
    let (status, value) = demo_edit(&app, "kim", edit).await;
    assert_eq!(status, 200, "{value}");
    assert!(value["id"].is_string());
    let change = &value["changes"][0];
    assert_eq!(
        (
            &change["type"],
            &change["key"],
            &change["version"],
            &change["by"]
        ),
        (
            &json!("update"),
            &json!("ord-0001"),
            &json!(2),
            &json!("가상 사용자 2")
        )
    );
    assert_eq!(
        change["values"],
        json!({ "contact": "010-****-8888", "item": "남의 수정" })
    );
    let at = change["at"].as_str().unwrap();
    assert!(
        at.len() == 24 && at.ends_with('Z') && at.contains('T'),
        "{at}"
    );

    // park는 연락처를 볼 수 없다.
    let edit = json!({ "key": "ord-0001", "values": { "contact": "010-1" }, "by": "가상 담당" });
    let (_, value) = demo_edit(&app, "park", edit).await;
    assert_eq!(value["changes"][0]["values"], json!({}));
    assert_eq!(value["changes"][0]["by"], "가상 담당");
    assert!(!value.to_string().contains("010-1"));

    let (_, value) = demo_edit(&app, "park", json!({ "key": "ord-2001", "add": true })).await;
    assert_eq!(value["changes"][0]["type"], "add");
    assert_eq!(value["changes"][0]["values"]["code"], "2001");
    assert!(value["changes"][0]["values"].get("contact").is_none());
    assert_eq!(total(&app).await, 1251);

    let (_, value) = demo_edit(&app, "none", json!({ "key": "ord-2001", "remove": true })).await;
    assert_eq!(value["changes"], json!([]));
    assert_eq!(total(&app).await, 1250);
    let (_, value) = demo_edit(&app, "kim", json!({ "key": "ord-0002", "remove": true })).await;
    assert_eq!(value["changes"][0]["type"], "remove");
    assert_eq!(value["changes"][0]["version"], 2);

    for body in [
        json!({ "key": "ord-0002", "remove": true }),
        json!({ "key": "ord-0001", "add": true }),
        json!({ "key": "ord-0001", "values": { "nope": 1 } }),
        json!({ "key": "ord-0001", "values": { "status": "없음" } }),
        json!({ "key": "ord-0001", "values": { "code": "9999" } }),
    ] {
        assert_eq!(demo_edit(&app, "kim", body.clone()).await.0, 400, "{body}");
    }
    assert_eq!(
        demo_edit(&app, "", json!({ "key": "ord-0001" })).await.0,
        401
    );
}

#[tokio::test]
async fn 화면이_보낸_편집_감사를_받는다() {
    let app = server();
    for action in ["edit.save", "edit.discard"] {
        let entry = json!({ "id": action, "at": "2027-01-01T00:00:00Z", "grid": "orders",
            "action": action, "result": "done", "source": "user", "count": 1 });
        let (status, value) = call(&app, "kim", "POST", "/api/audit", entry).await;
        assert_eq!(status, 200, "{value}");
    }
}

// ── 작업 목록, 기준 시점과 나눠 가져오기 ─────────────────────

async fn pretend(app: &Router, user: &str, script: &str, milliseconds: u64) -> String {
    let body = json!({ "scripts": [script], "durationMs": milliseconds });
    let (status, value) = call(app, user, "POST", "/api/demo/jobs", body).await;
    assert_eq!(status, 200, "{value}");
    value["jobs"][0]["jobId"].as_str().unwrap().to_owned()
}

async fn jobs_of(app: &Router, user: &str) -> Vec<Value> {
    let (status, value) = call(app, user, "GET", "/api/jobs?limit=50", Value::Null).await;
    assert_eq!(status, 200, "{value}");
    value["jobs"].as_array().unwrap().clone()
}

async fn act(app: &Router, user: &str, job: &str, action: &str, key: &str) -> (u16, Value) {
    let path = format!("/api/jobs/{job}/{action}");
    call(app, user, "POST", &path, json!({ "requestKey": key })).await
}

async fn job_file(app: &Router, user: &str, job: &str) -> (u16, String, Vec<u8>) {
    let request = Request::builder()
        .uri(format!("/api/jobs/{job}/file"))
        .header(header::HOST, "localhost")
        .header("x-demo-user", user)
        .body(Body::empty())
        .unwrap();
    let (status, headers, bytes) = send(app, request).await;
    let kind = headers[header::CONTENT_TYPE].to_str().unwrap().to_owned();
    (status.as_u16(), kind, bytes)
}

fn code_of(value: &Value) -> &str {
    value["code"].as_str().unwrap()
}

#[tokio::test]
async fn ac374_작업은_본인에게만_보이고_같은_요청은_한_번만_한다() {
    let app = server();
    let job = pretend(&app, "kim", "export", 60_000).await;
    assert_eq!(jobs_of(&app, "kim").await[0]["status"], "queued");
    assert!(jobs_of(&app, "lee").await.is_empty());
    let (status, value) = act(&app, "lee", &job, "cancel", "a").await;
    assert_eq!((status, code_of(&value)), (404, "JOB_NOT_FOUND"));
    assert_eq!(act(&app, "kim", &job, "retry", "a").await.0, 409);
    let (status, value) = act(&app, "kim", &job, "cancel", "b").await;
    assert_eq!((status, &value["status"]), (200, &json!("cancelling")));
    // 답을 잃고 다시 보내도 거절하지 않는다. 같은 키로 다른 일을 할 수는 없다.
    assert_eq!(act(&app, "kim", &job, "cancel", "b").await.0, 200);
    assert_eq!(act(&app, "kim", &job, "regenerate", "b").await.0, 409);
    demo(
        &app,
        json!({ "permissions": { "user": "kim", "export": false } }),
    )
    .await;
    assert!(jobs_of(&app, "kim").await.is_empty());
}

#[tokio::test]
async fn ac368_만료한_작업은_다시_만들고_받은_횟수를_센다() {
    let app = server();
    let job = pretend(&app, "kim", "expire", 0).await;
    let (status, _, bytes) = job_file(&app, "kim", &job).await;
    assert_eq!(status, 410);
    assert!(
        String::from_utf8(bytes)
            .unwrap()
            .contains("EXPORT_FILE_EXPIRED")
    );
    let (status, value) = act(&app, "kim", &job, "regenerate", "again").await;
    assert_eq!((status, &value["attempt"]), (200, &json!(1)));
    for used in 0..10 {
        let (status, kind, bytes) = job_file(&app, "kim", &job).await;
        assert_eq!((status, kind.as_str()), (200, "application/zip"), "{used}");
        assert!(bytes.starts_with(b"PK"));
    }
    let (status, _, bytes) = job_file(&app, "kim", &job).await;
    assert_eq!(status, 410);
    assert!(
        String::from_utf8(bytes)
            .unwrap()
            .contains("JOB_DOWNLOADS_USED")
    );
}

async fn export_with(app: &Router, change: Value) -> Value {
    let mut body = prepare_body(app, "kim", Value::Null, &COLUMNS).await;
    for (key, value) in change.as_object().unwrap() {
        body[key] = value.clone();
    }
    let (status, value) = call(app, "kim", "POST", "/api/exports/prepare", body).await;
    assert_eq!(status, 200, "{value}");
    let confirmation = value["confirmationId"].as_str().unwrap().to_owned();
    let (status, job) = start(app, "kim", &confirmation, &confirmation).await;
    assert_eq!(status, 200, "{job}");
    job
}

async fn finished(app: &Router, job: &Value) -> Value {
    for _ in 0..200 {
        let (_, value) = status_of(app, "kim", job).await;
        if !matches!(
            value["status"].as_str(),
            Some("queued" | "running" | "writing" | "cancelling")
        ) {
            return value;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("작업이 끝나지 않았습니다.");
}

#[tokio::test]
async fn ac364_요청한_때와_실행한_때의_자료를_구분한다() {
    let app = server();
    demo(
        &app,
        json!({ "exportMode": "queued", "exportDelayMs": 300 }),
    )
    .await;
    // 기다리는 사이에 2번 주문의 분류가 바뀌어 도서에서 빠진다.
    let asked = export_with(&app, json!({ "basis": "request" })).await;
    let ran = export_with(&app, json!({ "basis": "run" })).await;
    demo(&app, json!({ "swap": true })).await;
    let asked = finished(&app, &asked).await;
    let ran = finished(&app, &ran).await;
    assert_eq!(
        (&asked["status"], &ran["status"]),
        (&json!("done"), &json!("done"))
    );
    assert!(asked["asOf"].as_str() < ran["asOf"].as_str());
    let codes = async |job: &Value| {
        let rows = sheet(download(&app, "kim", job).await.2);
        rows.into_iter()
            .map(|row| row[0].to_string())
            .collect::<Vec<_>>()
    };
    let (asked, ran) = (codes(&asked).await, codes(&ran).await);
    assert!(asked.contains(&"0002".into()) && !asked.contains(&"0136".into()));
    assert!(!ran.contains(&"0002".into()) && ran.contains(&"0136".into()));

    // 요청한 때의 자료를 잃으면 조용히 바꾸지 않고 알린다.
    demo(&app, json!({ "loseSnapshot": true })).await;
    let job = export_with(&app, json!({ "basis": "request" })).await;
    assert_eq!(finished(&app, &job).await["basisMissed"], true);
}

#[tokio::test]
async fn ac369_나눈_파일은_하나로_묶고_취소하면_남기지_않는다() {
    let app = server();
    let split = json!({ "split": { "rows": 50 }, "basis": "request" });
    let job = export_with(&app, split.clone()).await;
    let done = finished(&app, &job).await;
    assert_eq!(
        (&done["status"], &done["total"]),
        (&json!("done"), &json!(135))
    );
    let (_, headers, bytes) = download(&app, "kim", &job).await;
    assert_eq!(headers[header::CONTENT_TYPE], "application/zip");
    let names = String::from_utf8_lossy(&bytes);
    assert!(names.contains("orders_001.xlsx") && names.contains("orders_003.xlsx"));

    demo(
        &app,
        json!({ "exportMode": "queued", "exportDelayMs": 200 }),
    )
    .await;
    let job = export_with(&app, split).await;
    let id = job["jobId"].as_str().unwrap();
    assert_eq!(act(&app, "kim", id, "cancel", "stop").await.0, 200);
    assert_eq!(finished(&app, &job).await["status"], "cancelled");
    assert_eq!(download_code(&app, "kim", &job).await.1, "JOB_CONFLICT");
    // 다시 만들면 지금 자료로 처음부터 만든다.
    let (status, value) = act(&app, "kim", id, "regenerate", "again").await;
    assert_eq!((status, &value["basisMissed"]), (200, &json!(true)));
    assert_eq!(finished(&app, &job).await["status"], "done");
}

/// 확인한 뒤 나눠 보낼 요청을 만든다.
async fn parts(
    app: &Router,
    mode: &str,
    key: &str,
    chunks: &[Vec<Value>],
    atomic: bool,
) -> Vec<Value> {
    let rows: Vec<Value> = chunks.concat();
    let (status, checked) =
        check(app, "kim", mode, json!(rows), &["code", "item"], json!([])).await;
    assert_eq!(status, 200, "{checked}");
    chunks
        .iter()
        .enumerate()
        .map(|(index, rows)| {
            json!({ "requestKey": key, "mode": mode, "rows": rows, "remove": [], "keep": [],
                    "token": checked["token"], "columns": ["code", "item"],
                    "part": { "index": index, "count": chunks.len(), "total": chunks.concat().len(), "atomic": atomic } })
        })
        .collect()
}

fn incoming(index: usize, code: &str, item: &str) -> Value {
    json!({ "index": index, "row": { "code": code, "item": item } })
}

async fn send_part(app: &Router, body: &Value) -> (u16, Value) {
    call(app, "kim", "POST", "/api/imports", body.clone()).await
}

async fn order_count(app: &Router) -> u64 {
    let query = json!({ "search": "", "filters": {}, "condition": null, "sort": [] });
    load(app, "kim", &query, 1, 10).await.1["total"]
        .as_u64()
        .unwrap()
}

#[tokio::test]
async fn ac376_나눠_보낸_구간은_잃은_답을_다시_물어도_한_번만_반영한다() {
    let app = server();
    let chunks = [
        vec![incoming(0, "9001", "가"), incoming(1, "9002", "나")],
        vec![incoming(2, "9003", "다"), incoming(3, "9001", "겹침")],
    ];
    let requests = parts(&app, "upsert", "p1", &chunks, false).await;
    // 처음 구간을 건너뛰면 받지 않는다.
    assert_eq!(send_part(&app, &requests[1]).await.0, 409);
    demo(
        &app,
        json!({ "failNext": { "route": "import", "afterWork": true } }),
    )
    .await;
    assert_eq!(send_part(&app, &requests[0]).await.0, 503);
    let (status, value) = send_part(&app, &requests[0]).await;
    assert_eq!((status, &value["applied"]), (200, &json!(2)));
    assert_eq!(order_count(&app).await, 1252);
    let mut other = requests[0].clone();
    other["rows"][0]["row"]["item"] = json!("바뀜");
    assert_eq!(send_part(&app, &other).await.0, 409);
    // 앞 구간에 나온 코드가 다시 오면 덮어쓰지 않는다.
    let (status, value) = send_part(&app, &requests[1]).await;
    assert_eq!(status, 200, "{value}");
    assert_eq!(value["applied"], 1);
    assert_eq!(value["failed"][0]["code"], "KEY_DUPLICATE");
    assert_eq!(order_count(&app).await, 1253);
}

#[tokio::test]
async fn ac370_묶은_반영은_하나라도_틀리면_모두_되돌린다() {
    let app = server();
    let bad = [
        vec![incoming(0, "9001", "가")],
        vec![incoming(1, "틀림", "나")],
    ];
    let requests = parts(&app, "upsert", "a1", &bad, true).await;
    let (_, first) = send_part(&app, &requests[0]).await;
    assert_eq!(
        (&first["applied"], order_count(&app).await),
        (&json!(0), 1250)
    );
    let (_, last) = send_part(&app, &requests[1]).await;
    assert_eq!(
        (&last["applied"], order_count(&app).await),
        (&json!(0), 1250)
    );
    // 틀린 행만 알린다. 나머지는 고칠 것이 없다.
    assert_eq!(last["failed"].as_array().unwrap().len(), 1);

    let good = [
        vec![incoming(0, "9001", "가")],
        vec![incoming(1, "9002", "나")],
    ];
    let requests = parts(&app, "upsert", "a2", &good, true).await;
    send_part(&app, &requests[0]).await;
    // 사이에 자료가 바뀌면 반영하지 않는다.
    demo(&app, json!({ "swap": true })).await;
    assert_eq!(
        code_of(&send_part(&app, &requests[1]).await.1),
        "IMPORT_CHANGED"
    );
    let requests = parts(&app, "upsert", "a3", &good, true).await;
    send_part(&app, &requests[0]).await;
    assert_eq!(send_part(&app, &requests[1]).await.1["applied"], 2);
    assert_eq!(order_count(&app).await, 1252);
}

#[tokio::test]
async fn ac210_열_권한을_잃은_작업은_상태도_볼_수_없다() {
    let app = server();
    let job = export_with(&app, json!({ "basis": "request" })).await;
    assert_eq!(finished(&app, &job).await["status"], "done");
    demo(
        &app,
        json!({ "permissions": { "user": "kim", "hidden": ["memo"] } }),
    )
    .await;
    assert!(jobs_of(&app, "kim").await.is_empty());
    assert_eq!(status_of(&app, "kim", &job).await.0, 403);
}

/// 최상위 행만 주고, 펼친 부모의 구간만 따로 준다. 볼 수 없는 가지는 건수, 소계와 선택에도 없다.
#[tokio::test]
async fn ac145_places_answer_by_branch() {
    let app = server();
    let ask = |tree: Value| {
        json!({ "requestId": 1, "search": "", "filters": {}, "condition": null, "sort": [],
                "page": 1, "pageSize": 100, "tree": tree })
    };
    let (status, all) = call(
        &app,
        "kim",
        "POST",
        "/api/places/query",
        ask(json!({ "page": "roots", "depth": 1 })),
    )
    .await;
    assert_eq!(status, 200, "{all}");
    assert_eq!(
        (all["total"].as_u64(), all["rows"].as_array().unwrap().len()),
        (Some(32), 32)
    );
    assert_eq!(all["nodes"][0]["children"], 120);
    let (_, less) = call(
        &app,
        "lee",
        "POST",
        "/api/places/query",
        ask(json!({ "page": "roots", "depth": 1 })),
    )
    .await;
    assert_eq!(less["total"], 31);
    assert!(less["matched"].as_u64() < all["matched"].as_u64());

    let children = |key: &str, offset: usize| {
        json!({ "parentKey": key, "offset": offset, "limit": 50, "depth": 1, "match": "path", "sort": "siblings",
                "query": { "search": "", "filters": {}, "condition": null, "sort": [] } })
    };
    let (_, part) = call(
        &app,
        "lee",
        "POST",
        "/api/places/children",
        children("w01", 100),
    )
    .await;
    assert_eq!(
        (
            part["total"].as_u64(),
            part["rows"].as_array().unwrap().len()
        ),
        (Some(120), 20)
    );
    assert_eq!(part["nodes"][0]["parent"], "w01");
    // 볼 수 없는 부모와 없는 부모는 같은 답을 한다.
    let hidden = call(
        &app,
        "lee",
        "POST",
        "/api/places/children",
        children("w32", 0),
    )
    .await;
    let missing = call(
        &app,
        "lee",
        "POST",
        "/api/places/children",
        children("w99", 0),
    )
    .await;
    assert_eq!(
        (hidden.0, &hidden.1["code"]),
        (missing.0, &missing.1["code"])
    );
    assert_eq!(hidden.0, 400);

    let leaves = |user: &'static str| {
        let body = json!({ "parentKeys": ["w32", "w02"], "query": { "search": "", "filters": {}, "condition": null, "sort": [] } });
        let app = app.clone();
        async move {
            call(&app, user, "POST", "/api/places/leaves", body).await.1["leaves"]
                .as_array()
                .unwrap()
                .clone()
        }
    };
    let (mine, theirs) = (leaves("kim").await, leaves("lee").await);
    assert!(mine.len() > theirs.len());
    assert!(
        theirs
            .iter()
            .all(|leaf| leaf["parents"].as_array().unwrap().last() == Some(&json!("w02")))
    );
    assert_eq!(
        call(&app, "none", "POST", "/api/places/query", ask(json!({})))
            .await
            .0,
        403
    );

    // 보이는 행을 서버가 펴 준다.
    let (_, rows) = call(
        &app,
        "kim",
        "POST",
        "/api/places/query",
        ask(json!({ "page": "rows", "open": { "depth": 0, "except": ["w02"] } })),
    )
    .await;
    assert_eq!(rows["total"], 34);
    assert_eq!(
        (&rows["nodes"][1]["open"], &rows["nodes"][2]["depth"]),
        (&json!(true), &json!(1))
    );
}

// ── 찾기 ────────────────────────────────────────────────────

async fn find(
    app: &Router,
    user: &str,
    text: &str,
    columns: &[&str],
    change: Value,
) -> (u16, Value) {
    let mut body = json!({
        "query": books(), "columns": columns, "limit": 1000,
        "find": { "text": text, "caseSensitive": false, "whole": false, "regex": false },
    });
    for (name, value) in change.as_object().into_iter().flatten() {
        body[name] = value.clone();
    }
    call(app, user, "POST", "/api/orders/find", body).await
}

/// 지금 조건에 맞는 모든 주문을 화면에 보이는 글자로 찾는다.
#[tokio::test]
async fn ac257_화면의_글자로_전체에서_찾는다() {
    let app = server();
    let (_, listed) = load(&app, "kim", &books(), 1, 30).await;
    let (status, all) = find(&app, "kim", "ord-", &["code"], json!({})).await;
    assert_eq!(status, 200, "{all}");
    assert_eq!(all["total"], 0, "보이지 않는 키로는 찾지 않는다");

    let (_, found) = find(
        &app,
        "kim",
        "가상",
        &["buyer", "code"],
        json!({ "limit": 3 }),
    )
    .await;
    assert_eq!(found["total"], listed["total"]);
    let matches = found["matches"].as_array().unwrap();
    assert_eq!(matches.len(), 3);
    for (index, one) in matches.iter().enumerate() {
        assert_eq!(
            (&one["index"], &one["column"]),
            (&json!(index), &json!("buyer"))
        );
        assert_eq!(one["row"], listed["rows"][index]);
    }

    // 금액은 쉼표를 찍은 글자로 견준다.
    let amount = listed["rows"][0]["amount"].as_i64().unwrap();
    assert!(amount >= 1000);
    let shown = format!("{},{:03}", amount / 1000, amount % 1000);
    let whole =
        json!({ "find": { "text": shown, "caseSensitive": false, "whole": true, "regex": false } });
    let (_, found) = find(&app, "kim", "", &["amount"], whole).await;
    assert_eq!(found["matches"][0]["key"], listed["rows"][0]["key"]);
    let (_, found) = find(&app, "kim", &amount.to_string(), &["amount"], json!({})).await;
    assert_eq!(found["total"], 0);
}

/// 가린 원문, 볼 수 없는 열과 행으로는 찾을 수 없다.
#[tokio::test]
async fn 찾기는_가린_값과_볼_수_없는_열을_알려_주지_않는다() {
    let app = server();
    mask_contact(&app, "kim").await;
    let (status, hidden) = find(&app, "kim", "010-0000-0001", &["contact"], json!({})).await;
    assert_eq!((status, &hidden["total"]), (200, &json!(0)));
    let (_, shown) = find(&app, "kim", "****-0001", &["contact"], json!({})).await;
    assert_eq!(shown["total"], 1);
    assert_eq!(shown["masked"], json!(["contact"]));
    assert_no_contact(&shown.to_string());

    // park은 연락처를 볼 수 없다. 없는 열과 같은 답을 한다.
    let (_, one) = find(&app, "park", "1", &["contact"], json!({})).await;
    let (_, other) = find(&app, "park", "1", &["nothing"], json!({})).await;
    assert_eq!(
        (&one["code"], &other["code"]),
        (&json!("QUERY_INVALID"), &json!("QUERY_INVALID"))
    );
    // 볼 수 없는 주문은 건수에도 없다.
    let (_, listed) = load(&app, "park", &books(), 1, 30).await;
    let (_, found) = find(&app, "park", "가상", &["buyer"], json!({})).await;
    assert_eq!(found["total"], listed["total"]);

    for change in [
        json!({ "find": { "text": "", "caseSensitive": false, "whole": false, "regex": false } }),
        json!({ "find": { "text": "a", "caseSensitive": false, "whole": false, "regex": true } }),
        json!({ "find": { "text": "가".repeat(201), "caseSensitive": false, "whole": false, "regex": false } }),
    ] {
        assert_eq!(find(&app, "kim", "a", &["item"], change).await.0, 400);
    }
    demo(
        &app,
        json!({ "permissions": { "user": "kim", "read": false } }),
    )
    .await;
    assert_eq!(find(&app, "kim", "가상", &["item"], json!({})).await.0, 403);
}

fn everything() -> Value {
    json!({ "search": "", "filters": {}, "condition": null, "sort": [] })
}

fn sum_plan(row: &str) -> Value {
    json!({ "rows": [{ "key": row }], "columns": [], "values": [{ "kind": "rows" }, { "key": "amount", "kind": "sum" }] })
}

#[tokio::test]
async fn ac229_묶은_표의_쪽은_펼친_묶음의_줄만_담는다() {
    let app = server();
    let ask = |except: Value| {
        json!({ "requestId": 1, "search": "", "filters": {}, "condition": null, "sort": [], "page": 1, "pageSize": 20,
                "tree": { "group": { "by": [{ "key": "region" }, { "key": "kind" }] }, "open": { "depth": 0, "except": except },
                          "measures": [{ "key": "quantity", "kind": "sum" }] } })
    };
    let path = "/api/sales/query?rows=11";
    let (status, shut) = call(&app, "kim", "POST", path, ask(json!([]))).await;
    assert_eq!(
        (status, &shut["total"], &shut["matched"]),
        (200, &json!(2), &json!(11)),
        "{shut}"
    );
    let first = shut["rows"][0]["id"].as_str().unwrap().to_owned();
    let (_, open) = call(&app, "kim", "POST", path, ask(json!([first]))).await;
    assert_eq!(open["total"], 4, "{open}");
    // 접힌 묶음의 원본 행은 싣지 않는다.
    assert!(!open.to_string().contains("d-1"));
}

#[tokio::test]
async fn ac234_피벗은_볼_수_있는_열만_세고_원본은_따로_허용한다() {
    let app = server();
    let ask = |plan: Value| json!({ "query": everything(), "plan": plan });
    let path = "/api/sales/pivot?rows=11";
    let (status, answer) = call(&app, "kim", "POST", path, ask(sum_plan("region"))).await;
    assert_eq!(
        (status, &answer["total"], &answer["detail"]),
        (200, &json!(11), &json!(true)),
        "{answer}"
    );
    assert!(!answer.to_string().contains("d-1"), "원본 행의 키가 실렸다");

    // 볼 수 없는 열로는 묶지도 거르지도 못하고, 지금 볼 수 있는 열을 알려 준다.
    let (status, refused) = call(&app, "park", "POST", path, ask(sum_plan("manager"))).await;
    assert_eq!(
        (status, &refused["code"]),
        (400, &json!("QUERY_INVALID")),
        "{refused}"
    );
    assert!(
        !refused["columns"]
            .as_array()
            .unwrap()
            .contains(&json!("manager"))
    );
    let mut narrowed = ask(sum_plan("region"));
    narrowed["query"]["condition"] =
        json!({ "all": [{ "key": "manager", "op": "in", "values": ["김하늘"] }] });
    let (status, _) = call(&app, "park", "POST", path, narrowed.clone()).await;
    assert_eq!(status, 400);
    let (status, answer) = call(&app, "kim", "POST", path, narrowed).await;
    assert_eq!((status, &answer["total"]), (200, &json!(10)), "{answer}");

    // 집계만 볼 수 있는 사용자는 원본을 요청해도 받지 못한다.
    let spot = json!({ "query": everything(), "plan": sum_plan("region"), "spot": { "row": ["서울"], "column": [] }, "page": 1, "pageSize": 20 });
    let detail = "/api/sales/detail?rows=11";
    let (status, answer) = call(&app, "kim", "POST", detail, spot.clone()).await;
    assert_eq!((status, &answer["total"]), (200, &json!(6)), "{answer}");
    assert!(answer["rows"][0].get("manager").is_some());
    let (_, answer) = call(&app, "park", "POST", detail, spot.clone()).await;
    assert!(answer["rows"][0].get("manager").is_none(), "{answer}");
    let (status, answer) = call(&app, "choi", "POST", path, ask(sum_plan("region"))).await;
    assert_eq!((status, &answer["detail"]), (200, &json!(false)));
    for (path, body) in [
        (detail, spot),
        (
            "/api/sales/query?rows=11",
            page("", json!({}), json!([]), 1, 20),
        ),
    ] {
        let (status, answer) = call(&app, "choi", "POST", path, body).await;
        assert_eq!(
            (status, &answer["code"]),
            (403, &json!("ACCESS_DENIED")),
            "{path}"
        );
        assert!(answer.get("rows").is_none());
    }
    let (status, _) = call(
        &app,
        "kim",
        "POST",
        "/api/sales/pivot?rows=12",
        ask(sum_plan("region")),
    )
    .await;
    assert_eq!(status, 400, "정한 크기만 만든다");
}

#[tokio::test]
async fn ac318_인쇄는_권한과_건수를_서버가_다시_확인한다() {
    let app = server();
    let ask = |scope: &str, keys: Value| json!({ "scope": scope, "query": everything(), "keys": keys, "excludedKeys": null, "resultId": null, "columns": ["code", "amount"] });
    let (check, rows) = ("/api/orders/print/check", "/api/orders/print/rows");
    let (status, answer) = call(&app, "kim", "POST", check, ask("everything", Value::Null)).await;
    assert_eq!((status, &answer["count"]), (200, &json!(1250)), "{answer}");
    let mut picked = ask("selected", json!(["ord-0001", "ord-0002"]));
    // 화면이 본 결과를 밝히지 않으면 고른 뒤에 자료가 바뀌었는지 알 수 없다.
    let (status, refused) = call(&app, "kim", "POST", rows, picked.clone()).await;
    assert_eq!(
        (status, &refused["code"]),
        (409, &json!("PRINT_SCOPE_CHANGED"))
    );
    picked["resultId"] = answer["resultId"].clone();
    let (status, answer) = call(&app, "kim", "POST", rows, picked.clone()).await;
    let listed = answer["rows"].as_array().unwrap();
    assert_eq!((status, listed.len()), (200, 2), "{answer}");
    // 청한 열만 보낸다.
    assert!(
        listed.iter().all(|row| row.get("buyer").is_none()),
        "{answer}"
    );

    // 범위와 키가 맞지 않거나 없는 행이 섞이면 받지 않는다.
    picked["scope"] = json!("all");
    let (status, _) = call(&app, "kim", "POST", rows, picked.clone()).await;
    assert_eq!(status, 400);
    picked["scope"] = json!("page");
    picked["keys"] = json!(["ord-0001", "ord-9999"]);
    let (status, _) = call(&app, "kim", "POST", rows, picked).await;
    assert_eq!(status, 409);

    // 화면을 거치지 않고 불러도 권한이 없으면 받지 못한다.
    for path in [check, rows] {
        let (status, refused) = call(&app, "choi", "POST", path, ask("all", Value::Null)).await;
        assert_eq!((status, &refused["code"]), (403, &json!("PRINT_DENIED")));
    }
    let mut hidden = ask("all", Value::Null);
    hidden["columns"] = json!(["contact"]);
    let (status, _) = call(&app, "park", "POST", rows, hidden).await;
    assert_eq!(status, 403);

    // 인쇄를 막은 행은 빼고 몇 건인지 알린다.
    let rule = json!({ "rowAccess": { "user": "kim", "rules": [{ "status": "완료", "deny": ["print"] }] } });
    call(&app, "kim", "POST", "/api/demo", rule).await;
    let (_, answer) = call(&app, "kim", "POST", check, ask("everything", Value::Null)).await;
    let excluded = answer["excluded"].as_u64().unwrap();
    assert!(excluded > 0);
    assert_eq!(answer["count"].as_u64().unwrap() + excluded, 1250);
}

#[tokio::test]
async fn ac343_places_move_within_the_rules() {
    let app = server();
    let children = async |user: &str, key: &str| {
        let body = json!({ "parentKey": key, "offset": 0, "limit": 50, "depth": 1, "query": { "search": "", "filters": {}, "condition": null, "sort": [] } });
        call(&app, user, "POST", "/api/places/children", body)
            .await
            .1["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["key"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    let relocate = async |user: &str, moves: Value| {
        call(
            &app,
            user,
            "POST",
            "/api/places/move",
            json!({ "moves": moves }),
        )
        .await
    };
    assert_eq!(children("kim", "w02").await, ["w02-z001", "w02-z002"]);
    let after =
        json!([{ "key": "w03-z001", "parent": "w02", "place": "after", "near": "w02-z001" }]);
    let undo = json!([{ "key": "w03-z001", "parent": "w03", "place": "first", "near": null }]);
    assert_eq!(relocate("kim", after).await, (200, json!({ "undo": undo })));
    assert_eq!(
        children("kim", "w02").await,
        ["w02-z001", "w03-z001", "w02-z002"]
    );
    assert_eq!(children("kim", "w03-z001").await, ["w03-z001-s1"]);
    // 다른 사용자의 창고는 그대로다.
    assert_eq!(children("lee", "w02").await, ["w02-z001", "w02-z002"]);
    // 하나라도 규칙에 어긋나면 모두 옮기지 않는다.
    let mixed = json!([
        { "key": "w02-z002", "parent": "w02", "place": "first", "near": null },
        { "key": "w02-z001-s1", "parent": "w02", "place": "last", "near": null },
    ]);
    let (status, answer) = relocate("kim", mixed).await;
    assert_eq!(status, 200);
    assert!(answer["refused"].as_str().unwrap().contains("선반은 구역"));
    assert_eq!(children("kim", "w02").await[0], "w02-z001");
    // 볼 수 없는 창고로는 옮기지 못한다.
    let hidden = json!([{ "key": "w02-z001", "parent": "w32", "place": "last", "near": null }]);
    assert!(relocate("lee", hidden).await.1["refused"].is_string());
    assert_eq!(relocate("none", json!([])).await.0, 403);
}

/// 값마다 나눈 ZIP의 파일 이름과 내용.
fn unpacked(bytes: &[u8]) -> Vec<(String, String)> {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
    (0..zip.len())
        .map(|at| {
            let mut file = zip.by_index(at).unwrap();
            let mut text = String::new();
            std::io::Read::read_to_string(&mut file, &mut text).unwrap();
            (file.name().unwrap().to_string(), text)
        })
        .collect()
}

#[tokio::test]
async fn 값이나_달마다_나누고_합계를_넣는다() {
    let app = server();
    let split = json!({ "format": "csv", "totals": true, "split": { "into": "files", "by": { "key": "orderedOn", "unit": "month", "steps": null } } });
    let (headers, bytes) = export_as(&app, "kim", split).await;
    assert_eq!(headers[header::CONTENT_TYPE], "application/zip");
    let files = unpacked(&bytes);
    assert!(files.len() > 1);
    let (name, overview) = files.last().unwrap();
    assert_eq!(name, "orders_합계.csv");
    assert!(overview.contains("주문일,건수"), "{overview}");
    let count = |text: &str| text.trim().lines().count();
    // 구간의 파일마다 머리글과 합계 행이 있고 모으면 전체와 같다.
    let total: usize = files[..files.len() - 1]
        .iter()
        .map(|(_, text)| count(text) - 2)
        .sum();
    let (_, whole) = export_as(&app, "kim", json!({ "format": "csv" })).await;
    assert_eq!(total, count(&String::from_utf8(whole).unwrap()) - 1);
    let months: Vec<&str> = files[..files.len() - 1]
        .iter()
        .map(|(name, _)| name.as_str())
        .collect();
    assert!(months.is_sorted(), "{months:?}");
}

#[tokio::test]
async fn 볼_수_없는_열로는_나누지_못한다() {
    let app = server();
    for (user, by, expected) in [
        ("park", json!({ "key": "contact" }), 403),
        ("kim", json!({ "key": "none" }), 403),
        ("kim", json!({ "key": "category", "unit": "month" }), 400),
        (
            "kim",
            json!({ "key": "amount", "steps": { "size": 10 } }),
            400,
        ),
    ] {
        let mut body = prepare_body(&app, user, Value::Null, &["code"]).await;
        body["split"] = json!({ "by": by });
        let (status, value) = call(&app, user, "POST", "/api/exports/prepare", body).await;
        assert_eq!(status, expected, "{user} {value}");
    }
}

#[tokio::test]
async fn 엑셀에는_받은_사람을_남기고_화면이_보낸_워터마크는_쓰지_않는다() {
    let app = server();
    let mark = json!({ "format": "xlsx", "options": { "xlsx": { "watermark": { "text": "다른 사람" } } } });
    let (_, bytes) = export_as(&app, "kim", mark).await;
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(&bytes)).unwrap();
    let mut sheet = String::new();
    std::io::Read::read_to_string(
        &mut zip.by_name("xl/worksheets/sheet1.xml").unwrap(),
        &mut sheet,
    )
    .unwrap();
    assert!(sheet.contains("kim") && !sheet.contains("다른 사람"));
}

#[tokio::test]
async fn 한_줄에_객체_하나인_파일을_만든다() {
    let app = server();
    let lines = json!({ "format": "json", "options": { "json": { "shape": "lines" } } });
    let (headers, bytes) = export_as(&app, "kim", lines).await;
    assert_eq!(
        name_and_type(&headers),
        (
            "attachment; filename=\"orders.jsonl\"",
            "application/x-ndjson"
        )
    );
    let text = String::from_utf8(bytes).unwrap();
    assert!(
        text.lines()
            .all(|line| serde_json::from_str::<Value>(line).unwrap()["code"].is_string())
    );
}

async fn try_export(app: &Router, user: &str) -> (u16, Value) {
    let body = prepare_body(app, user, Value::Null, &["code", "item"]).await;
    let (status, value) = call(app, user, "POST", "/api/exports/prepare", body).await;
    assert_eq!(status, 200, "{value}");
    let confirmation = value["confirmationId"].as_str().unwrap().to_owned();
    start(app, user, &confirmation, &confirmation).await
}

async fn queue_as(app: &Router, user: &str) -> Value {
    let (status, job) = try_export(app, user).await;
    assert_eq!(status, 200, "{job}");
    job
}

async fn listed(app: &Router, user: &str, query: &str) -> Value {
    let (status, value) = call(app, user, "GET", &format!("/api/jobs{query}"), Value::Null).await;
    assert_eq!(status, 200, "{value}");
    value
}

async fn job_of(app: &Router, user: &str, job: &Value) -> Value {
    listed(app, user, "").await["jobs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|one| one["jobId"] == job["jobId"])
        .cloned()
        .unwrap()
}

/// 작업이 끝날 때까지 기다린다.
async fn settled(app: &Router, user: &str, job: &Value) -> Value {
    for _ in 0..400 {
        let now = job_of(app, user, job).await;
        if !["queued", "running", "writing", "cancelling"]
            .contains(&now["status"].as_str().unwrap())
        {
            return now;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("작업이 끝나지 않았다");
}

#[tokio::test]
async fn ac373_동시에_만드는_수를_넘으면_기다리고_관리자가_먼저_처리하거나_멈춘다() {
    let app = server();
    demo(
        &app,
        json!({ "exportMode": "queued", "exportDelayMs": 300, "limits": { "active": 1, "overall": 1 } }),
    )
    .await;
    let first = queue_as(&app, "kim").await;
    let second = queue_as(&app, "kim").await;
    let third = queue_as(&app, "lee").await;
    assert_eq!(job_of(&app, "kim", &second).await["position"], 0);
    assert_eq!(job_of(&app, "lee", &third).await["position"], 1);
    let mine = listed(&app, "kim", "").await;
    assert_eq!(mine["limits"], json!({ "active": { "used": 1, "max": 1 } }));
    assert_eq!(mine["jobs"].as_array().unwrap().len(), 2);

    // 다른 사용자의 작업은 관리자만 본다.
    let all = listed(
        &app,
        "kim",
        "?scope=all&search=LEE&states=queued,running&kinds=export",
    )
    .await;
    let other = &all["jobs"][0];
    assert_eq!(all["jobs"].as_array().unwrap().len(), 1);
    assert_eq!(
        (
            &other["owner"],
            &other["can"]["prioritize"],
            &other["can"]["download"]
        ),
        (&json!("lee"), &json!(true), &json!(false))
    );
    let (status, _) = call(&app, "lee", "GET", "/api/jobs?scope=all", Value::Null).await;
    assert_eq!(status, 403);
    let id = third["jobId"].as_str().unwrap();
    assert_eq!(act(&app, "choi", id, "cancel", "x").await.0, 404);
    assert_eq!(act(&app, "lee", id, "prioritize", "x").await.0, 403);

    assert_eq!(
        act(&app, "kim", id, "prioritize", "p").await.1["position"],
        0
    );
    assert_eq!(job_of(&app, "kim", &second).await["position"], 1);
    assert_eq!(settled(&app, "kim", &first).await["status"], "done");
    // 기다리던 것이 아니라 앞으로 옮긴 것이 자리를 얻는다.
    assert_eq!(job_of(&app, "kim", &second).await["position"], 0);
    act(&app, "kim", id, "cancel", "c").await;
    let stopped = settled(&app, "lee", &third).await;
    assert_eq!(
        (&stopped["status"], &stopped["code"]),
        (&json!("cancelled"), &json!("JOB_STOPPED"))
    );
    assert_eq!(settled(&app, "kim", &second).await["status"], "done");
    // 관리자도 남의 파일은 받지 못한다.
    assert_eq!(download_code(&app, "kim", &third).await.0, 404);
}

#[tokio::test]
async fn ac373_시간과_크기와_하루_양을_넘은_작업은_까닭을_남긴다() {
    let app = server();
    for (limits, code) in [
        (json!({ "timeoutMs": 20 }), "JOB_TIMEOUT"),
        (json!({ "fileBytes": 100 }), "JOB_FILE_TOO_LARGE"),
    ] {
        demo(
            &app,
            json!({ "exportMode": "queued", "exportDelayMs": 100, "limits": limits }),
        )
        .await;
        let job = queue_as(&app, "kim").await;
        let failed = settled(&app, "kim", &job).await;
        assert_eq!(
            (&failed["status"], &failed["code"]),
            (&json!("failed"), &json!(code))
        );
    }
    // 135행을 한 번 쓰면 200행 가운데 65행이 남는다. 만들지 못한 것은 세지 않는다.
    demo(
        &app,
        json!({ "exportMode": "instant", "limits": { "dailyRows": 200, "fileBytes": 100 } }),
    )
    .await;
    queue_as(&app, "kim").await;
    assert_eq!(listed(&app, "kim", "").await["limits"]["rows"]["used"], 0);
    demo(&app, json!({ "limits": { "dailyRows": 200 } })).await;
    queue_as(&app, "kim").await;
    assert_eq!(
        listed(&app, "kim", "").await["limits"]["rows"],
        json!({ "used": 135, "max": 200 })
    );
    let (status, value) = try_export(&app, "kim").await;
    assert_eq!((status, &value["code"]), (429, &json!("JOB_DAILY_LIMIT")));
    queue_as(&app, "lee").await;
}

#[tokio::test]
async fn ac373_실제로_만든_행만_세고_나눈_기준의_권한을_잃으면_받지_못한다() {
    let app = server();
    demo(
        &app,
        json!({ "exportMode": "queued", "exportDelayMs": 400, "limits": { "dailyRows": 1000, "active": 1 } }),
    )
    .await;
    let cut = json!({ "split": { "by": { "key": "category", "unit": null } }, "basis": "run" });
    let mut body = prepare_body(&app, "kim", Value::Null, &["code", "item"]).await;
    for (key, value) in cut.as_object().unwrap() {
        body[key] = value.clone();
    }
    let (status, value) = call(&app, "kim", "POST", "/api/exports/prepare", body).await;
    assert_eq!(status, 200, "{value}");
    let confirmation = value["confirmationId"].as_str().unwrap().to_owned();
    let (_, job) = start(&app, "kim", &confirmation, &confirmation).await;
    assert_eq!(listed(&app, "kim", "").await["limits"]["rows"]["used"], 135);
    // 기다리는 사이에 한 주문의 분류가 바뀌면 실제로 만든 만큼만 센다.
    let (status, value) = demo_edit(
        &app,
        "lee",
        json!({ "key": "ord-0001", "values": { "category": "문구" } }),
    )
    .await;
    assert_eq!(status, 200, "{value}");
    let done = settled(&app, "kim", &job).await;
    let made = done["total"].as_u64().unwrap();
    assert_eq!(done["status"], "done");
    assert_eq!(made, 134);
    assert_eq!(
        listed(&app, "kim", "").await["limits"]["rows"]["used"],
        made
    );
    demo(
        &app,
        json!({ "permissions": { "user": "kim", "hidden": ["category"] } }),
    )
    .await;
    assert_eq!(download_code(&app, "kim", &job).await.1, "EXPORT_DENIED");
}
