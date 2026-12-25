//! 화면 없이 상태만으로 판정할 수 있는 동작.

use serde_json::{Value, json};

use super::*;
use crate::jobs::JobState;

fn config() -> Value {
    json!({
        "columns": [
            { "key": "code", "sortable": true },
            { "key": "quantity", "sortable": true },
            { "key": "contact", "sortable": true },
            { "key": "memo", "sortable": false, "exportable": false }
        ],
        "filters": [{ "key": "category" }],
        "exportConnected": true,
        "detailConnected": true,
        "approvalConnected": true
    })
}

fn grid_with(config: Value) -> Grid {
    Grid::new(serde_json::from_value(config).unwrap()).unwrap()
}

fn keys(from: u64, count: u64) -> Vec<String> {
    (from..from + count)
        .map(|n| format!("ord-{n:04}"))
        .collect()
}

/// 요청한 페이지에 맞는 정상 응답. 없는 페이지면 빈 행을 돌려준다.
fn page(request: &LoadRequest, total: u64) -> Value {
    let size = u64::from(request.query.page_size);
    let before = u64::from(request.query.page - 1) * size;
    let rows = total.saturating_sub(before).min(size);
    json!({
        "keys": keys(before + 1, rows), "total": total, "page": request.query.page,
        "pageSize": size, "resultId": "r1"
    })
}

fn response(value: Value) -> PageResponse {
    serde_json::from_value(value).unwrap()
}

fn load(grid: &mut Grid, total: u64) -> Outcome {
    let request = grid.begin_load().unwrap();
    grid.accept_page(request.request_id, response(page(&request, total)))
}

fn ready(total: u64) -> Grid {
    let mut grid = grid_with(config());
    assert_eq!(load(&mut grid, total), Outcome::Applied);
    grid
}

fn job(id: &str, status: &str) -> JobResponse {
    serde_json::from_value(json!({ "jobId": id, "status": status })).unwrap()
}

fn prepared(grid: &Grid, token: u32, count: u64) -> (u32, PrepareResponse) {
    let response = PrepareResponse {
        confirmation_id: "c1".into(),
        count,
        columns: grid.snapshot().export.columns,
        requires: None,
    };
    (token, response)
}

/// 확인까지 마친 상태.
fn confirming(total: u64) -> Grid {
    let mut grid = ready(total);
    grid.export_open().unwrap();
    let ticket = grid.export_prepare().unwrap();
    let (token, response) = prepared(&grid, ticket.token, total);
    assert_eq!(grid.export_prepared(token, response), Outcome::Applied);
    grid
}

fn starting(total: u64) -> (Grid, Ticket<StartRequest>) {
    let mut grid = confirming(total);
    let ticket = grid.export_confirm("k1", None).unwrap();
    (grid, ticket)
}

fn code<T: std::fmt::Debug>(result: Result<T, Error>) -> &'static str {
    result.unwrap_err().code.as_str()
}

#[test]
fn ac407_paging_and_boundaries() {
    // (총건수, 쪽, 쪽 수, 범위, 상태)
    let table = [
        (135, 1, 5, Some((1, 30)), Status::Ready),
        (135, 5, 5, Some((121, 135)), Status::Ready),
        (1, 1, 1, Some((1, 1)), Status::Ready),
        (0, 1, 0, None, Status::Empty),
    ];
    for (total, number, count, range, status) in table {
        let mut grid = grid_with(config());
        grid.set_page(number).unwrap();
        assert_eq!(load(&mut grid, total), Outcome::Applied);
        let snapshot = grid.snapshot();
        assert_eq!(snapshot.status, status, "{total}/{number}");
        assert_eq!(snapshot.page_count, Some(count));
        assert_eq!(snapshot.range.map(|r| (r.from, r.to)), range);
    }
}

#[test]
fn ac407_late_responses_are_stale() {
    let mut grid = grid_with(config());
    let old = grid.begin_load().unwrap();
    assert!(grid.set_search("한글"));
    // 새 조회 전이라도 바뀐 조건 앞의 응답은 버린다.
    assert_eq!(
        grid.accept_page(old.request_id, response(page(&old, 5))),
        Outcome::Stale
    );
    let new = grid.begin_load().unwrap();
    assert_eq!(new.query.search, "한글");
    assert_eq!(
        grid.accept_page(new.request_id, response(page(&new, 3))),
        Outcome::Applied
    );
    assert_eq!(
        grid.fail_page(old.request_id, ErrorCode::AccessDenied, None, None),
        Outcome::Stale
    );
    assert_eq!(grid.snapshot().total, Some(3));
    assert!(grid.set_sort("code", Some(Direction::Desc), false).unwrap());
    assert!(!grid.set_sort("code", Some(Direction::Desc), false).unwrap());
    assert!(grid.set_page_size(50).unwrap());
    assert!(grid.reset_query());
    let state = grid.state();
    assert_eq!((state.search.as_str(), state.page_size), ("", 50));
    assert_eq!(state.sort, []);
}

#[test]
fn ac407_invalid_responses() {
    let table = [
        json!({ "keys": keys(1, 31), "total": 135, "page": 1, "pageSize": 30 }),
        json!({ "keys": keys(1, 2), "total": 1, "page": 1, "pageSize": 30 }),
        json!({ "keys": keys(1, 1), "total": 0, "page": 1, "pageSize": 30 }),
        json!({ "keys": keys(1, 29), "total": 135, "page": 1, "pageSize": 30 }),
        json!({ "keys": keys(1, 25), "total": 135, "page": 1, "pageSize": 25 }),
        json!({ "keys": [], "total": 135, "page": 0, "pageSize": 30 }),
        json!({ "keys": keys(1, 30), "total": 135, "page": 6, "pageSize": 30 }),
        json!({ "keys": [], "total": u64::MAX, "page": 1, "pageSize": 30 }),
        json!({ "keys": [], "total": 135, "page": u32::MAX, "pageSize": 500 }),
    ];
    for mut value in table {
        value["resultId"] = json!("r");
        let mut grid = grid_with(config());
        let request = grid.begin_load().unwrap();
        let outcome = grid.accept_page(request.request_id, response(value.clone()));
        assert_eq!(outcome, Outcome::Applied);
        let snapshot = grid.snapshot();
        assert_eq!(snapshot.status, Status::Failed, "{value}");
        assert_eq!(snapshot.error, Some(ErrorCode::ResponseInvalid));
        assert!(!snapshot.can.copy && !snapshot.can.export);
    }
}

#[test]
fn ac408_selection_across_pages() {
    let mut grid = ready(135);
    grid.toggle_row("ord-0002").unwrap();
    grid.toggle_row("ord-0001").unwrap();
    grid.set_page(2).unwrap();
    assert_eq!(code(grid.toggle_row("ord-0031")), "ROW_KEY_INVALID");
    load(&mut grid, 135);
    grid.toggle_row("ord-0032").unwrap();
    assert_eq!(code(grid.toggle_row("ord-0001")), "ROW_KEY_INVALID");
    assert_eq!(grid.snapshot().page_selection, PageSelection::Some);
    grid.toggle_page(true).unwrap();
    grid.toggle_page(true).unwrap();
    assert_eq!(grid.snapshot().selected_count, 32);
    assert_eq!(grid.snapshot().page_selection, PageSelection::All);

    let saved = grid.state();
    let mut back = grid_with(config());
    back.restore(saved.clone()).unwrap();
    assert_eq!(back.state(), saved);
    load(&mut back, 135);

    let mut partial = grid_with(config());
    let mut two = saved.clone();
    two.selection.keys = vec![RowKey("ord-0032".into()), RowKey("ord-0099".into())];
    partial.restore(two).unwrap();
    load(&mut partial, 135);
    // 확인 전에는 내보내기를 막는다.
    assert!(!partial.snapshot().can.export);
    let verify = partial.begin_verify().unwrap();
    assert_eq!(verify.keys.len(), 2);
    partial.toggle_row("ord-0031").unwrap();
    let kept = [RowKey("ord-0032".into())];
    assert_eq!(
        partial.accept_verified(verify.request_id, &kept),
        Outcome::Applied
    );
    // 확인 중에 새로 고른 행은 남기고, 확인에서 빠진 키만 해제한다.
    let expected = [RowKey("ord-0031".into()), RowKey("ord-0032".into())];
    assert_eq!(partial.state().selection.keys, expected);
    assert_eq!(partial.take_notice(), Some(Notice::SelectionCleared));
    assert!(partial.snapshot().can.export && partial.begin_verify().is_none());

    let mut unverified = grid_with(config());
    unverified.restore(saved).unwrap();
    load(&mut unverified, 135);
    let verify = unverified.begin_verify().unwrap();
    assert_eq!(unverified.fail_verify(verify.request_id), Outcome::Applied);
    assert!(unverified.state().selection.keys.is_empty());
    assert_eq!(unverified.take_notice(), Some(Notice::SelectionUnverified));
}

#[test]
fn ac411_statuses_and_retry() {
    let mut grid = grid_with(config());
    grid.set_filter("category", Some("도서")).unwrap();
    load(&mut grid, 0);
    assert_eq!(grid.snapshot().status, Status::NoMatch);
    assert_eq!(code(grid.export_open()), "EXPORT_NO_ROWS");

    let failures = [
        (ErrorCode::NetworkError, Status::Failed),
        (ErrorCode::QueryInvalid, Status::InvalidQuery),
        (ErrorCode::AccessDenied, Status::Denied),
        (ErrorCode::SessionExpired, Status::Denied),
    ];
    for (error, status) in failures {
        let mut grid = ready(5);
        let request = grid.begin_load().unwrap();
        grid.fail_page(request.request_id, error, None, None);
        let snapshot = grid.snapshot();
        assert_eq!((snapshot.status, snapshot.error), (status, Some(error)));
        assert_eq!((snapshot.total, snapshot.page_keys.len()), (None, 0));
        let can = snapshot.can;
        assert!(!can.select && !can.detail && !can.copy && !can.export);
    }
    let mut grid = grid_with(config());
    let request = grid.begin_load().unwrap();
    grid.fail_page(request.request_id, ErrorCode::QueryInvalid, None, None);
    assert_eq!(code(grid.begin_load()), "QUERY_INVALID");
    assert!(grid.set_search("a"));
    assert!(grid.begin_load().is_ok());
}

#[test]
fn ac411_ac415_generation_failure_needs_new_key() {
    let (mut grid, ticket) = starting(5);
    let mut failed = job("j1", "failed");
    failed.code = Some("EXPORT_GENERATION_FAILED".into());
    grid.export_job(ticket.token, failed);
    let export = grid.snapshot().export;
    assert_eq!(export.retry, Some(Retry::Regenerate));
    assert_eq!(code(grid.export_retry(None)), "EXPORT_REQUEST_CONFLICT");
    assert_eq!(
        code(grid.export_retry(Some("k1"))),
        "EXPORT_REQUEST_CONFLICT"
    );
    let step = grid.export_retry(Some("k2")).unwrap();
    assert_eq!(step.action, Retry::Start);
    assert!(matches!(step.request, ExportRequest::Start(r) if r.request_key == "k2"));
    assert_eq!(
        grid.export_job(ticket.token, job("j1", "done")),
        Outcome::Stale
    );
}

#[test]
fn ac412_release_drops_old_responses() {
    let mut first = ready(5);
    let mut second = ready(5);
    let old = first.begin_load().unwrap();
    first.release();
    let new = first.begin_load().unwrap();
    assert!(new.request_id > old.request_id);
    assert_eq!(
        first.accept_page(old.request_id, response(page(&old, 5))),
        Outcome::Stale
    );
    assert_eq!(
        first.fail_page(old.request_id, ErrorCode::NetworkError, None, None),
        Outcome::Stale
    );
    assert_eq!(first.snapshot().status, Status::Loading);
    assert_eq!(second.snapshot().status, Status::Ready);
    assert!(!second.set_search(""));
}

#[test]
fn ac413_reload_once_and_selection() {
    let mut grid = ready(150);
    grid.toggle_row("ord-0001").unwrap();
    grid.set_page(5).unwrap();
    assert_eq!(load(&mut grid, 120), Outcome::Reload);
    assert_eq!(grid.state().page, 4);
    assert_eq!(load(&mut grid, 120), Outcome::Applied);
    assert_eq!(grid.snapshot().range.map(|r| r.to), Some(120));

    // 다시 조회한 페이지도 없으면 실패로 끝낸다.
    grid.set_page(9).unwrap();
    assert_eq!(load(&mut grid, 120), Outcome::Reload);
    assert_eq!(load(&mut grid, 60), Outcome::Applied);
    assert_eq!(grid.snapshot().error, Some(ErrorCode::ResponseInvalid));
    // 새 조작에서는 다시 한 번 보정할 수 있다.
    assert_eq!(load(&mut grid, 60), Outcome::Reload);

    // 0건이 된 뒤의 보정, 서버가 고쳐 준 페이지.
    let mut grid = ready(150);
    grid.set_page(3).unwrap();
    assert_eq!(load(&mut grid, 0), Outcome::Reload);
    assert_eq!(load(&mut grid, 0), Outcome::Applied);
    assert_eq!(grid.snapshot().status, Status::Empty);
    grid.set_page(9).unwrap();
    let request = grid.begin_load().unwrap();
    let fixed =
        json!({ "keys": keys(31, 5), "total": 35, "page": 2, "pageSize": 30, "resultId": "r" });
    assert_eq!(
        grid.accept_page(request.request_id, response(fixed)),
        Outcome::Applied
    );
    assert_eq!(grid.state().page, 2);

    grid.toggle_row("ord-0031").unwrap();
    grid.set_sort("code", Some(Direction::Asc), false).unwrap();
    grid.set_page_size(100).unwrap();
    assert_eq!(grid.state().selection.keys.len(), 1);
    assert!(!grid.set_filter("category", None).unwrap());
    assert!(grid.set_filter("category", Some("도서")).unwrap());
    assert!(grid.state().selection.keys.is_empty());
    assert_eq!(grid.take_notice(), Some(Notice::SelectionCleared));
    assert_eq!(grid.take_notice(), None);
}

#[test]
fn ac414_empty_requests_and_bad_keys() {
    let mut grid = ready(135);
    grid.export_open().unwrap();
    let none = |scope| ExportChoice {
        scope,
        columns: vec![],
        keys: vec![],
    };
    grid.export_choose(none(Scope::All)).unwrap();
    assert_eq!(code(grid.export_prepare()), "EXPORT_NO_COLUMNS");
    grid.export_choose(ExportChoice {
        scope: Scope::Selected,
        columns: vec![ColumnKey("code".into()), ColumnKey("memo".into())],
        keys: vec![],
    })
    .unwrap();
    assert_eq!(grid.snapshot().export.columns, [ColumnKey("code".into())]);
    assert_eq!(code(grid.export_prepare()), "EXPORT_NO_ROWS");

    for bad in [json!([null]), json!([""]), json!(["a", "a"])] {
        let mut grid = grid_with(config());
        let request = grid.begin_load().unwrap();
        let total = bad.as_array().map_or(0, Vec::len);
        let value =
            json!({ "keys": bad, "total": total, "page": 1, "pageSize": 30, "resultId": "r" });
        grid.accept_page(request.request_id, response(value));
        let snapshot = grid.snapshot();
        assert_eq!(snapshot.status, Status::InvalidKeys);
        let can = snapshot.can;
        assert!(can.copy && !can.select && !can.detail && !can.export);
        assert_eq!(code(grid.toggle_row("a")), "ROW_KEY_INVALID");
        assert_eq!(code(grid.export_open()), "ROW_KEY_INVALID");
    }
}

#[test]
fn ac414_changed_target_is_confirmed_again() {
    let mut grid = confirming(135);
    grid.set_search("x");
    assert_eq!(grid.snapshot().export.stage, Stage::Choosing);
    assert_eq!(code(grid.export_confirm("k", None)), "EXPORT_SCOPE_CHANGED");
    load(&mut grid, 135);
    let ticket = grid.export_prepare().unwrap();
    grid.set_sort("code", Some(Direction::Asc), false).unwrap();
    let (token, response) = prepared(&grid, ticket.token, 135);
    assert_eq!(grid.export_prepared(token, response), Outcome::Stale);

    load(&mut grid, 135);
    let ticket = grid.export_prepare().unwrap();
    let (token, response) = prepared(&grid, ticket.token, 134);
    grid.export_prepared(token, response);
    assert!(grid.snapshot().export.count_differs);
    let ticket = grid.export_confirm("k", None).unwrap();
    grid.export_fail(ticket.token, ErrorCode::ExportScopeChanged);
    assert_eq!(grid.snapshot().export.retry, Some(Retry::Prepare));
    load(&mut grid, 134);
    assert_eq!(grid.export_retry(None).unwrap().action, Retry::Prepare);
}

#[test]
fn ac414_rejected_prepare_response() {
    let table = [(0, true, "EXPORT_NO_ROWS"), (5, false, "RESPONSE_INVALID")];
    for (count, same_columns, error) in table {
        let mut grid = ready(5);
        grid.export_open().unwrap();
        let ticket = grid.export_prepare().unwrap();
        let (token, mut response) = prepared(&grid, ticket.token, count);
        if !same_columns {
            response.columns.pop();
        }
        grid.export_prepared(token, response);
        let export = grid.snapshot().export;
        assert_eq!(export.error.map(ErrorCode::as_str), Some(error));
        assert_eq!(export.retry, Some(Retry::Prepare));
    }
}

#[test]
fn ac415_immediate_queued_and_resume() {
    // 즉시 완료
    let (mut grid, ticket) = starting(5);
    grid.export_job(ticket.token, job("j1", "done"));
    let download = grid.export_download().unwrap();
    grid.export_fail(download.token, ErrorCode::NetworkError);
    assert_eq!(grid.export_retry(None).unwrap().action, Retry::Download);
    grid.export_close();
    assert_eq!(grid.export_downloaded(download.token), Outcome::Stale);

    // 응답 유실 → 같은 요청, 대기 → 상태 실패 → 같은 작업
    let (mut grid, ticket) = starting(5);
    grid.export_fail(ticket.token, ErrorCode::NetworkError);
    let step = grid.export_retry(Some("ignored")).unwrap();
    assert_eq!(step.request, ExportRequest::Start(ticket.request));
    grid.export_job(step.token, job("j1", "queued"));
    assert!(grid.set_search("다른 조건"));
    assert!(grid.snapshot().export.outdated);
    let poll = grid.export_poll().unwrap();
    grid.export_job(poll.token, job("j1", "running"));
    grid.export_job(poll.token, job("other", "done"));
    let export = grid.snapshot().export;
    assert_eq!(export.error, Some(ErrorCode::ResponseInvalid));
    assert_eq!(export.retry, Some(Retry::Status));
    let step = grid.export_retry(None).unwrap();
    assert!(matches!(step.request, ExportRequest::Job(ref r) if r.job_id == "j1"));
    assert!(grid.set_search(""));
    assert!(!grid.snapshot().export.outdated);
    grid.export_job(step.token, job("j1", "done"));
    let download = grid.export_download().unwrap();
    assert_eq!(grid.export_downloaded(download.token), Outcome::Applied);
    assert_eq!(grid.snapshot().export.stage, Stage::Done);

    // 만료
    let (mut grid, ticket) = starting(5);
    grid.export_job(ticket.token, job("j1", "expired"));
    let export = grid.snapshot().export;
    assert_eq!(export.error, Some(ErrorCode::ExportFileExpired));
    assert_eq!(export.retry, Some(Retry::Prepare));

    // 취소하는 중에는 계속 확인하고, 취소되면 처음부터 다시 확인하게 한다.
    let (mut grid, ticket) = starting(5);
    grid.export_job(ticket.token, job("j1", "writing"));
    assert_eq!(grid.snapshot().export.state, Some(JobState::Writing));
    let poll = grid.export_poll().unwrap();
    grid.export_job(poll.token, job("j1", "cancelling"));
    let poll = grid.export_poll().unwrap();
    grid.export_job(poll.token, job("j1", "cancelled"));
    let export = grid.snapshot().export;
    assert_eq!(export.error, Some(ErrorCode::ExportCancelled));
    assert_eq!(export.retry, Some(Retry::Prepare));
    assert!(grid.export_poll().is_err());
}

#[test]
fn ac415_done_without_start_is_invalid() {
    let mut grid = ready(5);
    grid.export_open().unwrap();
    let ticket = grid.export_prepare().unwrap();
    grid.export_job(ticket.token, job("j1", "done"));
    let export = grid.snapshot().export;
    assert_eq!(export.stage, Stage::Failed);
    assert_eq!(export.error, Some(ErrorCode::ResponseInvalid));
}

#[test]
fn ac416_approval_blocks_request() {
    for (connected, approval, allowed) in [
        (false, Some("ok"), false),
        (true, None, false),
        (true, Some(""), false),
        (true, Some("ok"), true),
    ] {
        let mut value = config();
        value["approvalConnected"] = json!(connected);
        let mut grid = grid_with(value);
        load(&mut grid, 5);
        grid.export_open().unwrap();
        let ticket = grid.export_prepare().unwrap();
        let (token, mut response) = prepared(&grid, ticket.token, 5);
        response.requires = Some(vec![Requirement::Approval]);
        grid.export_prepared(token, response);
        match grid.export_confirm("k", approval) {
            Ok(_) => assert!(allowed),
            Err(error) => {
                assert!(!allowed);
                assert_eq!(error.code, ErrorCode::ExportApprovalRequired);
                assert_eq!(grid.snapshot().export.stage, Stage::Confirming);
            }
        }
    }
}

#[test]
fn ac417_access_loss_clears_everything() {
    let paths: [fn(&mut Grid, u32); 4] = [
        |grid, _| grid.revoke(ErrorCode::SessionExpired),
        |grid, token| {
            grid.export_fail(token, ErrorCode::AccessDenied);
        },
        |grid, token| {
            let mut failed = job("j", "failed");
            failed.code = Some("SESSION_EXPIRED".into());
            grid.export_job(token, failed);
        },
        |grid, _| {
            grid.set_permissions(PermissionsUpdate {
                read: Some(false),
                ..Default::default()
            });
        },
    ];
    for lose in paths {
        let (mut grid, ticket) = starting(5);
        grid.set_search("비밀");
        load(&mut grid, 5);
        grid.toggle_row("ord-0001").unwrap();
        let pending = grid.begin_load().unwrap();
        lose(&mut grid, ticket.token);
        let snapshot = grid.snapshot();
        assert_eq!(snapshot.status, Status::Denied);
        assert_eq!(snapshot.query.search, "");
        assert_eq!(snapshot.selected_count, 0);
        assert!(snapshot.columns.is_empty() && snapshot.page_keys.is_empty());
        assert_eq!(snapshot.export.stage, Stage::Closed);
        assert_eq!(
            grid.export_job(ticket.token, job("j", "done")),
            Outcome::Stale
        );
        assert_eq!(
            grid.accept_page(pending.request_id, response(page(&pending, 5))),
            Outcome::Stale
        );
        assert_eq!(code(grid.begin_load()), "ACCESS_DENIED");
        grid.restore_access();
        assert_eq!(load(&mut grid, 5), Outcome::Applied);
    }
}

#[test]
fn ac417_export_denied_ends_only_export() {
    let (mut grid, ticket) = starting(5);
    grid.export_fail(ticket.token, ErrorCode::ExportDenied);
    let snapshot = grid.snapshot();
    assert_eq!(snapshot.status, Status::Ready);
    assert_eq!(snapshot.export.retry, None);
    assert_eq!(code(grid.export_retry(None)), "EXPORT_DENIED");
}

#[test]
fn ac417_permissions_and_hidden_columns() {
    let mut grid = ready(5);
    grid.toggle_row("ord-0001").unwrap();
    grid.set_sort("contact", Some(Direction::Asc), false)
        .unwrap();
    load(&mut grid, 5);
    let update = PermissionsUpdate {
        copy: Some(false),
        ..Default::default()
    };
    assert!(grid.set_permissions(update));
    assert_eq!(grid.snapshot().selected_count, 0);
    assert!(!grid.state().sort.is_empty());

    // 볼 수 없게 된 열로 정렬 중이면 행을 버리고 정렬 없이 다시 조회한다.
    let request = grid.begin_load().unwrap();
    let mut value = page(&request, 5);
    value["columns"] = json!(["code", "unknown"]);
    value["permissions"] = json!({ "copy": true, "detail": false });
    assert_eq!(
        grid.accept_page(request.request_id, response(value.clone())),
        Outcome::Reload
    );
    assert!(grid.snapshot().page_keys.is_empty());
    let request = grid.begin_load().unwrap();
    assert_eq!(request.query.sort, []);
    grid.accept_page(request.request_id, response(value));
    let snapshot = grid.snapshot();
    assert_eq!(snapshot.columns, [ColumnKey("code".into())]);
    assert_eq!(snapshot.export.available, [ColumnKey("code".into())]);
    assert!(!snapshot.can.copy && !snapshot.can.detail && snapshot.can.export);
    assert_eq!(
        code(grid.set_sort("contact", Some(Direction::Asc), false)),
        "QUERY_INVALID"
    );

    let request = grid.begin_load().unwrap();
    let mut value = page(&request, 5);
    value["permissions"] = json!({ "read": false });
    grid.accept_page(request.request_id, response(value));
    assert_eq!(grid.snapshot().status, Status::Denied);
}

#[test]
fn counters_never_wrap_near_u32_max() {
    let mut grid = ready(5);
    grid.requests.0 = u32::MAX - 1;
    let last = grid.begin_load().unwrap();
    assert_eq!(last.request_id, u32::MAX);
    assert_eq!(code(grid.begin_load()), "RESPONSE_INVALID");
    assert_eq!(
        grid.accept_page(last.request_id, response(page(&last, 5))),
        Outcome::Stale
    );

    let (mut grid, ticket) = starting(5);
    grid.export.tokens.0 = u32::MAX;
    grid.export_close();
    assert_eq!(
        grid.export_job(ticket.token, job("j", "done")),
        Outcome::Stale
    );
    grid.export_open().unwrap();
    assert_eq!(code(grid.export_prepare()), "RESPONSE_INVALID");
}

#[test]
fn invalid_options_report_paths() {
    let table = [
        (
            "columns",
            json!([{ "key": "a" }, { "key": "a" }]),
            "columns[1].key",
        ),
        ("pageSize", json!(31), "pageSize"),
        ("pageSizes", json!([10, 0]), "pageSizes[1]"),
        (
            "defaultSort",
            json!([{ "key": "memo", "direction": "asc" }]),
            "defaultSort[0].key",
        ),
    ];
    for (field, value, path) in table {
        let mut config = config();
        config[field] = value;
        let error = Grid::new(serde_json::from_value(config).unwrap()).unwrap_err();
        assert_eq!(error.to_string(), format!("OPTION_INVALID:{path}"));
    }
    let mut grid = grid_with(config());
    let mut state = grid.state();
    state.page = 0;
    assert_eq!(
        grid.restore(state).unwrap_err().to_string(),
        "OPTION_INVALID:initialState.page"
    );
}

#[test]
fn 열과_표시_개수가_바뀐_뒤의_복귀_상태는_쓸_수_있는_것을_남긴다() {
    let saved = |change: Value| {
        let mut state = serde_json::to_value(grid_with(config()).state()).unwrap();
        for (name, value) in change.as_object().unwrap() {
            state[name] = value.clone();
        }
        serde_json::from_value::<SavedState>(state).unwrap()
    };
    let kept = json!({ "all": false, "keys": ["k1"] });
    // 없어진 열의 정렬만 뺀다.
    let mut grid = grid_with(config());
    let sort =
        json!([{ "key": "gone", "direction": "desc" }, { "key": "code", "direction": "asc" }]);
    let state = saved(json!({ "search": "0042", "sort": sort, "page": 2, "selection": kept }));
    assert!(grid.restore(state).unwrap());
    let state = grid.state();
    assert_eq!((state.search.as_str(), state.page), ("0042", 2));
    assert_eq!(state.sort.len(), 1);
    assert_eq!(state.selection.keys.len(), 1);
    // 쓸 수 없는 표시 개수는 옵션의 값과 첫 쪽으로 바꾼다.
    let mut grid = grid_with(config());
    let size = grid.state().page_size;
    assert!(
        grid.restore(saved(json!({ "pageSize": 7, "page": 3 })))
            .unwrap()
    );
    assert_eq!((grid.state().page_size, grid.state().page), (size, 1));
    // 없는 열의 조건을 빼고 조회하면 결과가 넓어지므로 멈춘다.
    let gone = json!({ "key": "gone", "op": "equals", "value": "1" });
    for change in [
        json!({ "search": "0042", "condition": gone }),
        json!({ "search": "0042", "filters": { "gone": "1" } }),
        json!({ "search": "0042", "focus": gone }),
    ] {
        let mut grid = grid_with(config());
        grid.restore(saved(change)).unwrap();
        assert_eq!(grid.snapshot().status, Status::InvalidQuery);
        assert_eq!(grid.state().search, "0042");
        assert!(grid.begin_load().is_err());
    }
    let mut grid = grid_with(config());
    assert!(!grid.restore(saved(json!({}))).unwrap());
    assert!(grid.restore(saved(json!({ "version": 3 }))).is_err());
}

#[test]
fn 초기화는_조건이_없어도_선택을_해제하고_승인_실패는_토큰으로_남는다() {
    let mut grid = Grid::new(
        serde_json::from_value(serde_json::json!({
            "columns": [{ "key": "code", "sortable": true }],
            "exportConnected": true,
            "approvalConnected": true
        }))
        .unwrap(),
    )
    .unwrap();
    let page = |id| -> PageResponse {
        serde_json::from_value(serde_json::json!({
            "keys": ["a"], "total": 1, "page": 1, "pageSize": 30, "resultId": id
        }))
        .unwrap()
    };
    let id = grid.begin_load().unwrap().request_id;
    grid.accept_page(id, page("r1"));
    grid.toggle_row("a").unwrap();
    assert!(grid.reset_query());
    assert_eq!(grid.snapshot().selected_count, 0);
    assert!(!grid.reset_query());

    let id = grid.begin_load().unwrap().request_id;
    grid.accept_page(id, page("r1"));
    grid.export_open().unwrap();
    let token = grid.export_prepare().unwrap().token;
    grid.export_prepared(
        token,
        serde_json::from_value(serde_json::json!({
            "confirmationId": "c", "count": 1, "columns": ["code"], "requires": ["approval"]
        }))
        .unwrap(),
    );
    let token = grid.snapshot().export.token.unwrap();
    assert_eq!(
        grid.export_fail(token, ErrorCode::ExportApprovalRequired),
        Outcome::Applied
    );
    let export = grid.snapshot().export;
    assert_eq!(export.stage, Stage::Failed);
    assert_eq!(export.retry, Some(Retry::Prepare));
}

#[test]
fn ac417_release_keeps_configured_read_denial() {
    let mut value = config();
    value["permissions"] = json!({ "read": false });
    let mut grid = grid_with(value);
    grid.release();
    assert_eq!(grid.snapshot().status, Status::Denied);
    assert_eq!(code(grid.begin_load()), "ACCESS_DENIED");
}

#[test]
fn ac414_changed_scope_requires_reload_before_retry() {
    let (mut grid, ticket) = starting(135);
    grid.export_fail(ticket.token, ErrorCode::ExportScopeChanged);
    let export = grid.snapshot().export;
    assert_eq!(
        (export.retry, export.needs_reload),
        (Some(Retry::Prepare), true)
    );
    assert_eq!(code(grid.export_retry(None)), "EXPORT_SCOPE_CHANGED");

    let request = grid.begin_load().unwrap();
    let mut fresh = page(&request, 135);
    fresh["resultId"] = json!("r2");
    grid.accept_page(request.request_id, response(fresh));
    assert!(!grid.snapshot().export.needs_reload);
    match grid.export_retry(None).unwrap().request {
        ExportRequest::Prepare(request) => assert_eq!(request.result_id, "r2"),
        other => panic!("{other:?}"),
    }
}

#[test]
fn ac410_changed_access_clears_selection() {
    let mut grid = ready(60);
    grid.toggle_row("ord-0001").unwrap();
    assert_eq!(load(&mut grid, 60), Outcome::Applied);
    assert_eq!(grid.snapshot().selected_count, 1);
    let request = grid.begin_load().unwrap();
    let mut narrowed = page(&request, 60);
    narrowed["columns"] = json!(["code", "quantity"]);
    grid.accept_page(request.request_id, response(narrowed));
    assert_eq!(grid.snapshot().selected_count, 0);
    assert_eq!(grid.take_notice(), Some(Notice::SelectionCleared));
}

#[test]
fn ac415_late_poll_is_stale_and_new_result_marks_file_outdated() {
    let (mut grid, ticket) = starting(135);
    grid.export_job(ticket.token, job("j1", "queued"));
    let first = grid.export_poll().unwrap().token;
    let second = grid.export_poll().unwrap().token;
    assert_eq!(grid.export_job(first, job("j1", "failed")), Outcome::Stale);
    assert_eq!(grid.export_job(second, job("j1", "done")), Outcome::Applied);
    assert!(!grid.snapshot().export.outdated);

    let request = grid.begin_load().unwrap();
    let mut fresh = page(&request, 135);
    fresh["resultId"] = json!("r2");
    grid.accept_page(request.request_id, response(fresh));
    assert!(grid.snapshot().export.outdated);
}

#[test]
fn ac408_failed_verification_keeps_rows_selected_again() {
    let mut grid = ready(60);
    grid.toggle_row("ord-0001").unwrap();
    grid.toggle_row("ord-0002").unwrap();
    let saved = grid.state();
    let mut grid = grid_with(config());
    grid.restore(saved).unwrap();
    load(&mut grid, 60);
    let verify = grid.begin_verify().unwrap();
    grid.toggle_row("ord-0002").unwrap();
    grid.toggle_row("ord-0002").unwrap();
    grid.fail_verify(verify.request_id);
    assert_eq!(grid.state().selection.keys, vec![RowKey("ord-0002".into())]);
}

#[test]
fn ac410_hidden_column_cancels_download_in_progress() {
    let (mut grid, ticket) = starting(135);
    grid.export_job(ticket.token, job("j1", "done"));
    let token = grid.export_download().unwrap().token;
    let request = grid.begin_load().unwrap();
    let mut narrowed = page(&request, 135);
    narrowed["columns"] = json!(["code", "quantity"]);
    grid.accept_page(request.request_id, response(narrowed));
    assert_eq!(grid.export_downloaded(token), Outcome::Stale);
    let export = grid.snapshot().export;
    assert_eq!(
        (export.error, export.retry),
        (Some(ErrorCode::ExportDenied), None)
    );
}

fn sort(key: &str, direction: Direction) -> Sort {
    Sort {
        key: key.into(),
        direction,
    }
}

fn at_least(key: &str, value: f64) -> Value {
    json!({ "key": key, "op": "gte", "value": value })
}

#[test]
fn 전체를_고른_뒤_뺀_행만_기억하고_조건이_바뀌면_푼다() {
    let mut grid = ready(245);
    grid.select_all().unwrap();
    assert_eq!(grid.snapshot().selected_count, 245);
    grid.toggle_row("ord-0003").unwrap();
    assert_eq!(grid.snapshot().selected_count, 244);
    let saved = grid.state().selection;
    assert!(saved.all);
    assert_eq!(json!(saved.keys), json!(["ord-0003"]));

    grid.set_page(2).unwrap();
    load(&mut grid, 245);
    assert!(
        grid.snapshot()
            .page_selected
            .iter()
            .all(|selected| *selected)
    );
    grid.set_search("다른 검색");
    assert_eq!(grid.snapshot().selected_count, 0);
}

#[test]
fn 전체_선택의_내보내기는_뺀_행을_보낸다() {
    let mut grid = ready(245);
    grid.select_all().unwrap();
    grid.toggle_row("ord-0001").unwrap();
    grid.export_open().unwrap();
    let choice = json!({ "scope": "selected", "columns": ["code"] });
    grid.export_choose(serde_json::from_value(choice).unwrap())
        .unwrap();
    let ticket = serde_json::to_value(grid.export_prepare().unwrap()).unwrap();
    assert_eq!(ticket["request"]["excludedKeys"], json!(["ord-0001"]));
    assert_eq!(ticket["request"]["keys"], Value::Null);
}

#[test]
fn 필수_필터를_고르기_전에는_조회하지_않는다() {
    let mut config = config();
    config["filters"] = json!([{ "key": "category", "required": true }]);
    let mut grid = grid_with(config);
    assert_eq!(code(grid.begin_load()), "REQUIRED_INPUT");
    let snapshot = serde_json::to_value(grid.snapshot()).unwrap();
    assert_eq!(snapshot["status"], "needsInput");
    assert_eq!(snapshot["missing"], json!(["category"]));
    assert!(grid.set_filter("category", Some("도서")).unwrap());
    assert_eq!(load(&mut grid, 3), Outcome::Applied);
}

#[test]
fn 화면_밖에서_정한_필터는_권한과_초기화가_바꾸지_않는다() {
    let mut config = config();
    config["filters"] = json!([{ "key": "category", "outer": true }]);
    let mut grid = grid_with(config);
    let filters = |grid: &Grid| serde_json::to_value(grid.state()).unwrap()["filters"].clone();
    // 상위를 고르기 전에는 전체를 보이지 않는다.
    assert_eq!(code(grid.begin_load()), "REQUIRED_INPUT");
    assert_eq!(
        code(grid.set_filter("category", Some("도서"))),
        "QUERY_INVALID"
    );
    assert!(grid.set_outer("category", Some("도서")).unwrap());
    assert!(!grid.set_outer("category", Some("도서")).unwrap());
    assert_eq!(load(&mut grid, 3), Outcome::Applied);
    let chosen = json!({ "category": "도서" });
    grid.set_search("가");
    assert!(grid.reset_query());
    assert_eq!(filters(&grid), chosen);
    let saved = json!({
        "version": 2, "search": "", "filters": { "category": "문구" }, "sort": [],
        "page": 1, "pageSize": 30, "selection": { "all": false, "keys": [] }
    });
    grid.apply_view(serde_json::from_value(saved).unwrap());
    assert_eq!(filters(&grid), chosen);
    let denied = serde_json::from_value(json!({ "filter": false })).unwrap();
    grid.set_permissions(denied);
    assert_eq!(filters(&grid), chosen);
    assert!(grid.set_outer("category", None).unwrap());
    assert_eq!(code(grid.begin_load()), "REQUIRED_INPUT");
}

#[test]
fn 첫_판의_상태를_바꿔_읽는다() {
    let mut grid = grid_with(config());
    let old = json!({
        "version": 1, "search": "가", "filters": { "category": "도서" },
        "sort": { "key": "code", "direction": "desc" },
        "page": 2, "pageSize": 30, "selectedKeys": ["ord-0001"]
    });
    grid.restore(serde_json::from_value(old).unwrap()).unwrap();
    let state = serde_json::to_value(grid.state()).unwrap();
    assert_eq!(state["version"], 2);
    assert_eq!(
        state["sort"],
        json!([{ "key": "code", "direction": "desc" }])
    );
    assert_eq!(
        state["selection"],
        json!({ "all": false, "keys": ["ord-0001"] })
    );
    assert_eq!(state["page"], 2);
}

#[test]
fn 정렬을_더하고_바꾸고_뺀다() {
    let mut grid = ready(3);
    grid.set_sort("code", Some(Direction::Asc), false).unwrap();
    grid.set_sort("quantity", Some(Direction::Desc), true)
        .unwrap();
    assert_eq!(
        grid.state().sort,
        [
            sort("code", Direction::Asc),
            sort("quantity", Direction::Desc)
        ]
    );
    // 순서는 남기고 방향만 바꾼다.
    grid.set_sort("code", Some(Direction::Desc), true).unwrap();
    assert_eq!(grid.state().sort[0], sort("code", Direction::Desc));
    grid.set_sort("code", None, true).unwrap();
    assert_eq!(grid.state().sort, [sort("quantity", Direction::Desc)]);
    assert_eq!(
        code(grid.set_sort("memo", Some(Direction::Asc), false)),
        "QUERY_INVALID"
    );
}

#[test]
fn 함께_정렬할_열의_수를_넘지_않는다() {
    let limited = |max: u32| {
        let mut config = config();
        config["maxSorts"] = json!(max);
        let mut grid = grid_with(config);
        load(&mut grid, 3);
        grid
    };
    let (code_up, quantity, contact) = (
        sort("code", Direction::Asc),
        sort("quantity", Direction::Desc),
        sort("contact", Direction::Asc),
    );
    let mut grid = limited(2);
    for (item, expected) in [
        (&code_up, vec![code_up.clone()]),
        (&quantity, vec![code_up.clone(), quantity.clone()]),
        // 가득 찼으면 맨 뒤의 정렬을 바꾼다.
        (&contact, vec![code_up.clone(), contact.clone()]),
    ] {
        grid.set_sort(&item.key, Some(item.direction), true)
            .unwrap();
        assert_eq!(grid.state().sort, expected);
    }
    let all = vec![code_up.clone(), quantity.clone(), contact];
    assert_eq!(code(grid.set_sorts(all.clone())), "QUERY_INVALID");
    // 한도가 줄기 전에 저장한 상태는 앞에서부터 남긴다.
    let mut state = grid.state();
    state.sort = all;
    grid.apply_view(state);
    assert_eq!(grid.state().sort, [code_up.clone(), quantity.clone()]);

    let mut grid = limited(1);
    grid.set_sort("code", Some(Direction::Asc), true).unwrap();
    grid.set_sort("quantity", Some(Direction::Desc), true)
        .unwrap();
    assert_eq!(grid.state().sort, [quantity]);

    let mut config = config();
    config["maxSorts"] = json!(1);
    config["defaultSort"] =
        json!([{ "key": "code", "direction": "asc" }, { "key": "quantity", "direction": "asc" }]);
    let refused = Grid::new(serde_json::from_value(config).unwrap()).unwrap_err();
    assert_eq!(refused.path.as_deref(), Some("defaultSort[1]"));
}

#[test]
fn 조건은_정리해서_두고_초기화하면_기본_조건으로_돌아간다() {
    let mut config = config();
    let quantity = json!({ "key": "quantity", "type": "number" });
    config["columns"][1] = quantity;
    config["defaultCondition"] = at_least("quantity", 1.0);
    let mut grid = grid_with(config);
    load(&mut grid, 3);
    let nested = json!({ "all": [{ "any": [at_least("quantity", 2.0)] }, { "all": [] }] });
    grid.set_condition(Some(serde_json::from_value(nested).unwrap()))
        .unwrap();
    let condition = |grid: &Grid| serde_json::to_value(grid.state()).unwrap()["condition"].clone();
    assert_eq!(condition(&grid)["value"], 2.0);
    grid.remove_condition(&[]).unwrap();
    assert_eq!(condition(&grid), Value::Null);
    grid.reset_query();
    assert_eq!(condition(&grid)["value"], 1.0);

    let wrong = json!({ "key": "quantity", "op": "contains", "value": "1" });
    let wrong = serde_json::from_value(wrong).unwrap();
    assert_eq!(code(grid.set_condition(Some(wrong))), "QUERY_INVALID");
}

#[test]
fn 볼_수_없게_된_열의_조건과_정렬은_뺀다() {
    let mut grid = ready(3);
    let rule = json!({ "key": "contact", "op": "contains", "value": "010" });
    grid.set_condition(Some(serde_json::from_value(rule).unwrap()))
        .unwrap();
    grid.set_sort("contact", Some(Direction::Asc), false)
        .unwrap();
    let request = grid.begin_load().unwrap();
    let mut answer = page(&request, 3);
    answer["columns"] = json!(["code"]);
    // 숨긴 열로 거른 결과는 보여 주지 않고 조건 없이 다시 조회한다.
    assert_eq!(
        grid.accept_page(request.request_id, response(answer)),
        Outcome::Reload
    );
    let state = grid.state();
    assert!(state.condition.is_none());
    assert!(state.sort.is_empty());
}

fn select_everything_by_contact() -> Grid {
    let mut grid = ready(245);
    let rule = json!({ "key": "contact", "op": "contains", "value": "010" });
    grid.set_condition(Some(serde_json::from_value(rule).unwrap()))
        .unwrap();
    load(&mut grid, 3);
    grid.select_all().unwrap();
    let saved = grid.state();
    let mut back = grid_with(config());
    back.restore(saved).unwrap();
    back
}

#[test]
fn 숨긴_조건을_빼면_넓어진_결과를_고른_채로_두지_않는다() {
    let mut grid = select_everything_by_contact();
    let request = grid.begin_load().unwrap();
    let mut answer = page(&request, 3);
    answer["columns"] = json!(["code"]);
    grid.accept_page(request.request_id, response(answer));
    let snapshot = grid.snapshot();
    assert_eq!((snapshot.selected_count, snapshot.total), (0, None));

    // 서버가 오류로 거절하며 볼 수 있는 열을 알려도 같다.
    let mut grid = select_everything_by_contact();
    let request = grid.begin_load().unwrap();
    let allowed = [ColumnKey("code".into())];
    let outcome = grid.fail_page(
        request.request_id,
        ErrorCode::QueryInvalid,
        Some(&allowed),
        None,
    );
    assert_eq!(outcome, Outcome::Reload);
    assert!(grid.state().condition.is_none() && !grid.state().selection.all);
    assert_eq!(load(&mut grid, 245), Outcome::Applied);
}

#[test]
fn 결과에서_사라진_제외_행은_건수에서_다시_빼지_않는다() {
    let mut grid = ready(135);
    grid.select_all().unwrap();
    grid.toggle_row("ord-0002").unwrap();
    let request = grid.begin_load().unwrap();
    let mut answer = page(&request, 135);
    answer["resultId"] = json!("r2");
    grid.accept_page(request.request_id, response(answer));
    let check = grid.begin_verify().unwrap();
    assert_eq!(json!(check.keys), json!(["ord-0002"]));
    grid.accept_verified(check.request_id, &[]);
    assert_eq!(grid.snapshot().selected_count, 135);
    assert_eq!(json!(grid.state().selection.keys), json!(["ord-0002"]));
}

#[test]
fn 권한이_없는_동안에는_기본_조건의_값도_내보내지_않는다() {
    let mut config = config();
    config["defaultFilters"] = json!({ "category": "비공개 분류" });
    let mut grid = grid_with(config);
    grid.revoke(ErrorCode::AccessDenied);
    assert!(
        !serde_json::to_string(&grid.state())
            .unwrap()
            .contains("비공개")
    );
    grid.restore_access();
    assert_eq!(grid.state().filters["category"], "비공개 분류");
}

#[test]
fn 숨긴_열의_필터와_선택이_빠진_상태를_받지_않는다() {
    let mut config = config();
    config["filters"] = json!([{ "key": "contact", "required": true }]);
    let mut grid = grid_with(config);
    grid.set_filter("contact", Some("010")).unwrap();
    let request = grid.begin_load().unwrap();
    let mut answer = page(&request, 3);
    answer["columns"] = json!(["code"]);
    assert_eq!(
        grid.accept_page(request.request_id, response(answer)),
        Outcome::Reload
    );
    assert!(grid.state().filters.is_empty());
    assert_eq!(
        code(grid.set_filter("contact", Some("010"))),
        "QUERY_INVALID"
    );
    // 고를 수 없는 필수 필터 때문에 막히지 않는다.
    assert_eq!(load(&mut grid, 3), Outcome::Applied);

    let mut state = serde_json::to_value(grid.state()).unwrap();
    state.as_object_mut().unwrap().remove("selection");
    assert!(serde_json::from_value::<SavedState>(state).is_err());
}

#[test]
fn 제외한_행을_확인하는_동안에는_전체_선택을_풀지_않는다() {
    let mut grid = ready(4);
    grid.select_all().unwrap();
    grid.toggle_row("ord-0001").unwrap();
    grid.toggle_row("ord-0002").unwrap();
    let request = grid.begin_load().unwrap();
    let answer = json!({
        "keys": ["ord-0002", "ord-0003", "ord-0004"], "total": 3, "page": 1,
        "pageSize": 30, "resultId": "r2"
    });
    grid.accept_page(request.request_id, response(answer));
    let check = grid.begin_verify().unwrap();
    grid.toggle_row("ord-0003").unwrap();
    grid.accept_verified(check.request_id, &[RowKey("ord-0002".into())]);
    assert_eq!(grid.snapshot().selected_count, 1);
}

#[test]
fn 내보내기_열은_화면_순서를_따르고_숨긴_열은_처음에_빠진다() {
    let key = |name: &str| ColumnKey(name.into());
    let mut grid = ready(5);
    // 화면에 없는 키와 내보낼 수 없는 열이 섞여도 된다.
    grid.arrange_columns(
        ["contact", "memo", "unknown", "code", "quantity"]
            .map(key)
            .to_vec(),
        vec![key("quantity"), key("memo")],
    );
    grid.export_open().unwrap();
    let export = grid.snapshot().export;
    assert_eq!(
        export.available,
        ["contact", "code", "quantity"].map(key).to_vec()
    );
    assert_eq!(export.columns, ["contact", "code"].map(key).to_vec());
}

/// 100행씩 나눠 받는 목록.
fn blocks(total: u64) -> Grid {
    let mut config = config();
    config["blocks"] = json!(true);
    config["pageSize"] = json!(100);
    config["pageSizes"] = json!([100]);
    let mut grid = grid_with(config);
    assert_eq!(load(&mut grid, total), Outcome::Applied);
    grid
}

fn block(grid: &mut Grid, number: u32, total: u64) -> Outcome {
    let request = grid.begin_block(number).unwrap();
    grid.accept_block(request.request_id, response(page(&request, total)))
}

fn row(n: u64) -> RowKey {
    RowKey(format!("ord-{n:04}"))
}

#[test]
fn ac167_필요한_구간만_받고_늦은_응답은_버린다() {
    let mut grid = blocks(245);
    // 앞선 구간을 받지 않고 마지막 구간으로 간다.
    let late = grid.begin_block(2).unwrap();
    assert_eq!(block(&mut grid, 3, 245), Outcome::Applied);
    assert_eq!(code(grid.begin_block(4)), "QUERY_INVALID");
    assert!(grid.toggle_row("ord-0245").is_ok());
    assert!(grid.toggle_row("ord-0150").is_err());
    grid.set_search("새 검색");
    assert_eq!(load(&mut grid, 10), Outcome::Applied);
    let stale = grid.accept_block(late.request_id, response(page(&late, 245)));
    assert_eq!((stale, grid.snapshot().total), (Outcome::Stale, Some(10)));
}

#[test]
fn 구간의_앞뒤가_맞지_않으면_다시_받고_되풀이되면_멈춘다() {
    let mut grid = blocks(245);
    assert_eq!(block(&mut grid, 2, 244), Outcome::Reload);
    assert_eq!(load(&mut grid, 244), Outcome::Applied);
    // 정상으로 받으면 횟수를 처음부터 센다.
    assert_eq!(block(&mut grid, 2, 244), Outcome::Applied);
    for _ in 0..3 {
        let request = grid.begin_block(3).unwrap();
        let mut twice = page(&request, 244);
        twice["keys"][0] = json!("ord-0001");
        let outcome = grid.accept_block(request.request_id, response(twice));
        assert_eq!(outcome, Outcome::Reload);
        load(&mut grid, 244);
    }
    let request = grid.begin_block(3).unwrap();
    let mut twice = page(&request, 244);
    twice["keys"][0] = json!("ord-0001");
    grid.accept_block(request.request_id, response(twice));
    assert_eq!(grid.snapshot().error, Some(ErrorCode::ResponseInvalid));
}

#[test]
fn 구간의_오류는_그_구간에만_남고_권한_회수는_표_전체에_쓴다() {
    let mut grid = blocks(245);
    let request = grid.begin_block(2).unwrap();
    grid.fail_block(request.request_id, ErrorCode::ServerError);
    assert_eq!(grid.snapshot().status, Status::Ready);
    let request = grid.begin_block(2).unwrap();
    let mut denied = page(&request, 245);
    denied["permissions"] = json!({ "read": false });
    grid.accept_block(request.request_id, response(denied));
    assert_eq!(grid.snapshot().status, Status::Denied);
}

#[test]
fn 구간으로_받아도_선택은_결과_전체를_기준으로_한다() {
    let mut grid = blocks(245);
    assert_eq!(grid.snapshot().page_selection, PageSelection::None);
    grid.select_all().unwrap();
    assert_eq!(grid.snapshot().page_selection, PageSelection::All);
    grid.select_rows(&[row(1), row(2)], false).unwrap();
    let snapshot = grid.snapshot();
    assert_eq!(
        (snapshot.page_selection, snapshot.selected_count),
        (PageSelection::Some, 243)
    );
    assert!(!grid.is_selected(&row(2)) && grid.is_selected(&row(200)));
    // 버린 구간의 행은 고를 수 없지만 고정해서 보이면 고를 수 있다.
    grid.forget_block(1);
    assert!(grid.toggle_row("ord-0001").is_err());
    grid.set_pinned(vec![row(1)]);
    assert!(grid.toggle_row("ord-0001").is_ok());
}

#[test]
fn 구간에서_권한이_줄면_다시_받기_전에_바로_적용한다() {
    let mut grid = blocks(245);
    grid.toggle_row("ord-0001").unwrap();
    assert!(grid.snapshot().can.export);
    let request = grid.begin_block(2).unwrap();
    let mut value = page(&request, 245);
    value["permissions"] = json!({ "read": true, "select": true, "export": false });
    assert_eq!(
        grid.accept_block(request.request_id, response(value)),
        Outcome::Reload
    );
    let snapshot = grid.snapshot();
    assert!(!snapshot.can.export);
    assert_eq!(snapshot.selected_count, 0);
}

#[test]
fn 늘_같은_구간에서_어긋나면_다시_받기를_멈춘다() {
    let mut grid = blocks(1000);
    let mut reloads = 0;
    loop {
        assert_eq!(block(&mut grid, 2, 1000), Outcome::Applied);
        assert_eq!(block(&mut grid, 4, 1000), Outcome::Applied);
        let request = grid.begin_block(3).unwrap();
        let mut value = page(&request, 1000);
        value["resultId"] = json!("other");
        if grid.accept_block(request.request_id, response(value)) == Outcome::Applied {
            break;
        }
        reloads += 1;
        assert!(reloads < 10);
        assert_eq!(load(&mut grid, 1000), Outcome::Applied);
    }
    // 첫 시도에서는 앞으로 나아간 것으로 보아 한 번 더 센다.
    assert!((3..=4).contains(&reloads), "{reloads}");
    assert_eq!(grid.snapshot().status, Status::Failed);
}

/// 100행씩 커서로 이어 받는 목록.
fn trail() -> Grid {
    let mut config = config();
    config["blocks"] = json!(true);
    config["cursor"] = json!(true);
    config["pageSize"] = json!(100);
    config["pageSizes"] = json!([100]);
    grid_with(config)
}

/// `skip`행 뒤에서 이어지는 답. 커서는 앞에서 센 행의 수다.
fn step(request: &LoadRequest, skip: u64, rows: u64, next: Option<&str>) -> PageResponse {
    response(json!({
        "keys": keys(skip + 1, rows), "next": next, "page": request.query.page,
        "pageSize": request.query.page_size, "resultId": "cursor"
    }))
}

fn follow(grid: &mut Grid, block: u32, skip: u64, rows: u64, next: Option<&str>) -> Outcome {
    let request = grid.begin_block(block).unwrap();
    grid.accept_block(request.request_id, step(&request, skip, rows, next))
}

fn first(grid: &mut Grid, rows: u64, next: Option<&str>) -> Outcome {
    let request = grid.begin_load().unwrap();
    assert_eq!((request.query.page, &request.cursor), (1, &None));
    grid.accept_page(request.request_id, step(&request, 0, rows, next))
}

#[test]
fn 커서로_이어_받으면_끝에서야_건수를_안다() {
    let mut grid = trail();
    assert_eq!(first(&mut grid, 100, Some("100")), Outcome::Applied);
    let snapshot = grid.snapshot();
    assert_eq!((snapshot.total, snapshot.reach), (None, Some(200)));
    assert!(!snapshot.can.select_all);
    // 앞 구간의 커서를 모르는 구간은 요청할 수 없다.
    assert_eq!(code(grid.begin_block(3)), "QUERY_INVALID");
    assert_eq!(grid.begin_block(2).unwrap().cursor.as_deref(), Some("100"));
    assert_eq!(
        follow(&mut grid, 2, 100, 100, Some("200")),
        Outcome::Applied
    );
    assert_eq!(follow(&mut grid, 3, 200, 45, None), Outcome::Applied);
    let snapshot = grid.snapshot();
    assert_eq!((snapshot.total, snapshot.reach), (Some(245), Some(245)));
    assert!(snapshot.can.select_all);
    assert_eq!(code(grid.begin_block(4)), "QUERY_INVALID");
    // 버린 구간은 같은 커서로 다시 받고 뒤의 구간은 그대로 쓴다.
    grid.forget_block(2);
    assert_eq!(
        follow(&mut grid, 2, 100, 100, Some("200")),
        Outcome::Applied
    );
    assert!(grid.toggle_row("ord-0245").is_ok());
    grid.clear_selection();
    assert_eq!(grid.snapshot().total, Some(245));
}

#[test]
fn 앞_구간의_다음_커서가_달라지면_뒤의_구간을_끊고_잇는다() {
    let mut grid = trail();
    first(&mut grid, 100, Some("100"));
    follow(&mut grid, 2, 100, 100, Some("200"));
    follow(&mut grid, 3, 200, 10, None);
    grid.select_all().unwrap();
    let late = grid.begin_block(3).unwrap();
    grid.forget_block(1);
    // 앞에 다섯 행이 더해졌다.
    assert_eq!(
        follow(&mut grid, 1, 9000, 100, Some("95")),
        Outcome::Applied
    );
    assert!(grid.toggle_row("ord-0150").is_err() && grid.toggle_row("ord-0210").is_err());
    let snapshot = grid.snapshot();
    assert_eq!((snapshot.total, snapshot.reach), (None, Some(200)));
    // 건수를 모르게 됐으므로 전체 선택을 풀고 알린다.
    assert_eq!(snapshot.selected_count, 0);
    assert_eq!(grid.take_notice(), Some(Notice::SelectionCleared));
    let stale = grid.accept_block(late.request_id, step(&late, 200, 10, None));
    assert_eq!(stale, Outcome::Stale);
    assert_eq!(grid.begin_block(2).unwrap().cursor.as_deref(), Some("95"));
}

#[test]
fn 덜_찬_구간이나_제자리를_가리키는_커서는_받지_않는다() {
    for (rows, next) in [(99, "99"), (100, "")] {
        let mut grid = trail();
        first(&mut grid, rows, Some(next));
        assert_eq!(grid.snapshot().error, Some(ErrorCode::ResponseInvalid));
    }
    let mut grid = trail();
    first(&mut grid, 100, Some("100"));
    follow(&mut grid, 2, 100, 100, Some("100"));
    assert_eq!(grid.snapshot().error, Some(ErrorCode::ResponseInvalid));
}

#[test]
fn 커서로_받은_빈_결과와_꼭_맞게_끝난_결과를_구별한다() {
    let mut grid = trail();
    first(&mut grid, 0, None);
    assert_eq!(grid.snapshot().status, Status::Empty);
    let mut grid = trail();
    first(&mut grid, 100, Some("100"));
    assert_eq!(follow(&mut grid, 2, 100, 0, None), Outcome::Applied);
    let snapshot = grid.snapshot();
    assert_eq!(
        (snapshot.status, snapshot.total),
        (Status::Ready, Some(100))
    );
}

#[test]
fn 조건을_바꾸면_커서를_버리고_되돌리면_보던_구간에서_연다() {
    let mut grid = trail();
    first(&mut grid, 100, Some("100"));
    follow(&mut grid, 2, 100, 100, Some("200"));
    grid.set_page(3).unwrap();
    let state = serde_json::to_string(&grid.state()).unwrap();
    grid.set_search("새 검색");
    assert_eq!(grid.begin_load().unwrap().cursor, None);

    let mut back = trail();
    back.restore(serde_json::from_str(&state).unwrap()).unwrap();
    let request = back.begin_load().unwrap();
    assert_eq!(
        (request.query.page, request.cursor.as_deref()),
        (3, Some("200"))
    );
    // 서버가 오래된 커서를 거절하면 첫 구간부터 한 번만 다시 받는다.
    let refuse = |grid: &mut Grid, id| grid.fail_page(id, ErrorCode::QueryInvalid, None, None);
    assert_eq!(refuse(&mut back, request.request_id), Outcome::Reload);
    let request = back.begin_load().unwrap();
    assert_eq!((request.query.page, &request.cursor), (1, &None));
    assert_eq!(refuse(&mut back, request.request_id), Outcome::Applied);
    assert_eq!(back.snapshot().status, Status::InvalidQuery);

    // 정렬이 달라지면 앞선 커서로 이어지지 않는다.
    let mut back = trail();
    back.restore(serde_json::from_str(&state).unwrap()).unwrap();
    back.begin_load().unwrap();
    back.set_sorts(vec![sort("code", Direction::Desc)]).unwrap();
    assert_eq!(back.begin_load().unwrap().cursor, None);
}

fn view_by_contact() -> SavedState {
    let mut grid = ready(245);
    let rule = json!({ "key": "contact", "op": "contains", "value": "010" });
    grid.set_condition(Some(serde_json::from_value(rule).unwrap()))
        .unwrap();
    grid.state()
}

#[test]
fn ac183_볼_수_없는_열의_조건이_든_보기는_넓혀서_조회하지_않고_멈춘다() {
    // 볼 수 있는 열을 이미 알 때, 응답으로 알 때, 서버가 오류로 거절할 때.
    for case in 0..3 {
        let mut grid = grid_with(config());
        if case == 0 {
            let request = grid.begin_load().unwrap();
            let mut answer = page(&request, 3);
            answer["columns"] = json!(["code"]);
            grid.accept_page(request.request_id, response(answer));
        }
        grid.apply_view(view_by_contact());
        if case > 0 {
            let request = grid.begin_load().unwrap();
            let mut answer = page(&request, 3);
            answer["columns"] = json!(["code"]);
            let outcome = if case == 1 {
                grid.accept_page(request.request_id, response(answer))
            } else {
                let allowed = [ColumnKey("code".into())];
                grid.fail_page(
                    request.request_id,
                    ErrorCode::QueryInvalid,
                    Some(&allowed),
                    None,
                )
            };
            assert_eq!(outcome, Outcome::Applied);
        }
        let snapshot = grid.snapshot();
        assert_eq!(snapshot.status, Status::InvalidQuery);
        assert_eq!(snapshot.total, None);
        assert!(grid.state().condition.is_none());
        assert_eq!(code(grid.begin_load()), "QUERY_INVALID");
        // 정렬이나 표시 개수를 바꿔도 넓어진 조건으로 조회하지 않는다.
        assert!(grid.set_sorts(vec![sort("code", Direction::Desc)]).unwrap());
        assert!(grid.set_page_size(50).unwrap());
        assert_eq!(code(grid.begin_load()), "QUERY_INVALID");
        assert_eq!(grid.snapshot().status, Status::InvalidQuery);
        // 권한이 바뀌어도 풀리지 않는다.
        assert!(grid.set_permissions(serde_json::from_value(json!({ "copy": false })).unwrap()));
        assert_eq!(grid.snapshot().status, Status::InvalidQuery);
        assert_eq!(code(grid.begin_load()), "QUERY_INVALID");
        // 조건을 다시 고르거나 초기화하면 이어서 쓴다.
        assert!(grid.reset_query());
        assert_eq!(load(&mut grid, 245), Outcome::Applied);
    }
}

#[test]
fn 보기는_첫_쪽에서_시작하고_없어진_열의_정렬은_건너뛴다() {
    let mut grid = ready(245);
    assert!(grid.set_page(3).unwrap());
    load(&mut grid, 245);
    grid.select_all().unwrap();
    let mut view = view_by_contact();
    view.condition = None;
    view.page = 9;
    view.page_size = 7;
    view.sort = vec![
        sort("없는 열", Direction::Asc),
        sort("code", Direction::Desc),
    ];
    grid.apply_view(view.clone());
    let state = grid.state();
    assert_eq!((state.page, state.sort.len()), (1, 1));
    assert_ne!(state.page_size, 7);
    assert!(!state.selection.all);
    assert_eq!(load(&mut grid, 245), Outcome::Applied);
    // 없어진 필터가 든 보기는 멈춘다.
    view.filters.insert("없는 필터".into(), "값".into());
    grid.apply_view(view);
    assert_eq!(grid.snapshot().status, Status::InvalidQuery);
}

#[test]
fn 권한이_없는_검색과_정렬은_바꾸지_못하고_이미_넣은_조건은_넓혀서_조회하지_않는다() {
    let limited = json!({ "search": false, "filter": false, "sort": false });
    let mut grid = ready(245);
    assert!(grid.set_search("비밀"));
    assert!(grid.set_sorts(vec![sort("code", Direction::Desc)]).unwrap());
    let request = grid.begin_load().unwrap();
    let mut answer = page(&request, 3);
    answer["permissions"] = limited.clone();
    assert_eq!(
        grid.accept_page(request.request_id, response(answer)),
        Outcome::Applied
    );
    assert_eq!(grid.snapshot().status, Status::InvalidQuery);
    assert_eq!(grid.state().search, "");
    assert!(!grid.snapshot().can.search && !grid.snapshot().can.filter);
    assert!(!grid.set_search("다시"));
    assert!(!grid.set_sorts(vec![sort("code", Direction::Asc)]).unwrap());
    assert_eq!(code(grid.begin_load()), "QUERY_INVALID");
    assert!(grid.reset_query());
    assert_eq!(load(&mut grid, 245), Outcome::Applied);

    // 앱이 바로 막아도 같다. 정렬만 막히면 처음 정렬로 이어서 조회한다.
    let mut grid = ready(245);
    assert!(grid.set_sorts(vec![sort("code", Direction::Desc)]).unwrap());
    assert!(grid.set_permissions(serde_json::from_value(json!({ "sort": false })).unwrap()));
    assert!(grid.begin_load().unwrap().query.sort.is_empty());
    let mut grid = ready(245);
    grid.set_search("비밀");
    assert!(grid.set_permissions(serde_json::from_value(limited).unwrap()));
    assert_eq!(code(grid.begin_load()), "QUERY_INVALID");
}

#[test]
fn 조회를_거절하며_알린_권한으로_넣은_검색어를_지우고_멈춘다() {
    let refuse = |grid: &mut Grid, permissions: serde_json::Value| {
        let request = grid.begin_load().unwrap();
        let permissions = serde_json::from_value(permissions).unwrap();
        grid.fail_page(
            request.request_id,
            ErrorCode::QueryInvalid,
            None,
            Some(permissions),
        )
    };
    let mut grid = ready(5);
    grid.set_search("비밀");
    assert_eq!(
        refuse(&mut grid, json!({ "search": false })),
        Outcome::Applied
    );
    let snapshot = grid.snapshot();
    assert_eq!(snapshot.status, Status::InvalidQuery);
    assert!(snapshot.query.search.is_empty() && !snapshot.permissions.search);
    // 검색어만 뺀 넓은 조건으로 이어서 조회하지 않는다.
    assert!(grid.begin_load().is_err());
    grid.reset_query();
    assert_eq!(load(&mut grid, 5), Outcome::Applied);

    // 정렬은 결과를 넓히지 않으므로 처음 정렬로 다시 조회한다.
    let mut grid = ready(5);
    grid.set_sort("code", Some(Direction::Desc), false).unwrap();
    assert_eq!(refuse(&mut grid, json!({ "sort": false })), Outcome::Reload);
    assert_eq!(grid.begin_load().unwrap().query.sort, []);

    let mut grid = ready(5);
    refuse(&mut grid, json!({ "read": false }));
    assert_eq!(grid.snapshot().status, Status::Denied);
}

#[test]
fn 열과_기능의_권한을_함께_잃으면_숨긴_열의_처음_조건도_남지_않는다() {
    let limits = json!({ "search": false, "filter": false });
    let build = || {
        let mut settings = config();
        settings["filters"] = json!([{ "key": "contact" }]);
        settings["defaultFilters"] = json!({ "contact": "010" });
        let mut grid = grid_with(settings);
        load(&mut grid, 5);
        grid.set_search("비밀");
        grid
    };
    let visible: Vec<ColumnKey> = serde_json::from_value(json!(["code"])).unwrap();
    let mut refused = build();
    let request = refused.begin_load().unwrap();
    refused.fail_page(
        request.request_id,
        ErrorCode::QueryInvalid,
        Some(&visible),
        Some(serde_json::from_value(limits.clone()).unwrap()),
    );
    let mut answered = build();
    let request = answered.begin_load().unwrap();
    let mut answer = page(&request, 5);
    answer["columns"] = json!(["code"]);
    answer["permissions"] = limits;
    answered.accept_page(request.request_id, response(answer));
    for grid in [refused, answered] {
        assert_eq!(grid.snapshot().status, Status::InvalidQuery);
        assert_eq!(grid.snapshot().columns.len(), 1);
        let state = grid.state();
        assert!(state.search.is_empty() && state.filters.is_empty());
    }
}

#[test]
fn 열의_권한이_막은_필터는_처음_값에서_바꾸지_못한다() {
    let mut settings = config();
    settings["filters"] = json!([{ "key": "category", "locked": true }]);
    settings["defaultFilters"] = json!({ "category": "도서" });
    let mut grid = grid_with(settings);
    assert_eq!(load(&mut grid, 5), Outcome::Applied);
    assert_eq!(code(grid.set_filter("category", None)), "ACCESS_DENIED");
    assert_eq!(grid.state().filters["category"], "도서");
}

#[test]
fn 다시_확인하는_동안에도_서버가_막은_일은_막혀_있다() {
    let mut grid = ready(5);
    let request = grid.begin_load().unwrap();
    let mut answer = page(&request, 5);
    answer["permissions"] = json!({ "share": false, "search": false });
    grid.accept_page(request.request_id, response(answer));
    assert!(grid.set_permissions(serde_json::from_value(json!({})).unwrap()));
    let can = grid.snapshot().can;
    assert!(!can.share && !can.search && !grid.set_search("비밀"));
    assert_eq!(load(&mut grid, 5), Outcome::Applied);
    assert!(grid.snapshot().can.share);
}

#[test]
fn 숨긴_열로_정한_처음_조건은_다시_확인해도_멈추지_않는다() {
    let mut settings = config();
    settings["filters"] = json!([{ "key": "contact", "required": true }]);
    settings["defaultFilters"] = json!({ "contact": "010" });
    settings["defaultCondition"] = json!({ "key": "contact", "op": "contains", "value": "0" });
    settings["permissions"] = json!({ "filter": false });
    let mut grid = grid_with(settings);
    let answer = |grid: &mut Grid, columns: &serde_json::Value| {
        let request = grid.begin_load().unwrap();
        let mut answer = page(&request, 5);
        answer["columns"] = columns.clone();
        grid.accept_page(request.request_id, response(answer))
    };
    let code_only = json!(["code"]);
    assert_eq!(answer(&mut grid, &code_only), Outcome::Reload);
    assert_eq!(answer(&mut grid, &code_only), Outcome::Applied);
    assert!(grid.set_permissions(serde_json::from_value(json!({ "copy": false })).unwrap()));
    // 앞서 숨긴 열이 다시 확인하는 동안 조건에 되살아나지 않는다.
    assert!(grid.state().filters.is_empty());
    assert_eq!(answer(&mut grid, &code_only), Outcome::Applied);
    assert_eq!(grid.snapshot().status, Status::Ready);
    // 열을 다시 볼 수 있으면 처음 조건을 채워 다시 조회한다.
    assert!(grid.set_permissions(serde_json::from_value(json!({})).unwrap()));
    let both = json!(["code", "contact"]);
    assert_eq!(answer(&mut grid, &both), Outcome::Reload);
    assert_eq!(grid.state().filters["contact"], "010");
    assert!(grid.state().condition.is_some());
    assert_eq!(answer(&mut grid, &both), Outcome::Applied);
}

#[test]
fn 막힌_열의_처음_정렬과_조건은_남기고_바꾸지_못한다() {
    let fixed = json!({ "key": "code", "op": "contains", "value": "A" });
    let other = json!({ "key": "contact", "op": "contains", "value": "0" });
    let condition = |value: serde_json::Value| Some(serde_json::from_value(value).unwrap());
    let mut settings = config();
    settings["columns"][0]["sortLocked"] = json!(true);
    settings["columns"][0]["filterLocked"] = json!(true);
    settings["defaultSort"] = json!([{ "key": "code", "direction": "desc" }]);
    settings["defaultCondition"] = fixed.clone();
    let mut grid = grid_with(settings.clone());
    assert_eq!(load(&mut grid, 5), Outcome::Applied);
    let sorted = grid.state().sort;
    assert_eq!(sorted.len(), 1);
    assert_eq!(code(grid.set_sort("code", None, false)), "ACCESS_DENIED");
    assert_eq!(
        code(grid.set_condition(condition(
            json!({ "key": "code", "op": "contains", "value": "B" })
        ))),
        "ACCESS_DENIED"
    );
    // 지워도 처음 조건은 남고, 다른 열의 조건은 그 뒤에 붙는다.
    assert!(!grid.set_condition(None).unwrap());
    assert!(grid.set_condition(condition(other.clone())).unwrap());
    assert_eq!(
        grid.state().condition,
        condition(json!({ "all": [fixed, other] }))
    );
    // 저장한 상태로 다시 열어도 같다.
    let saved = serde_json::to_value(grid.state()).unwrap();
    let mut again = grid_with(settings);
    again
        .restore(serde_json::from_value(saved).unwrap())
        .unwrap();
    assert_eq!(load(&mut again, 5), Outcome::Applied);
    assert_eq!(again.state().condition, grid.state().condition);
}

#[test]
fn ac219_다섯_범위가_저마다의_행을_가리킨다() {
    let mut settings = config();
    settings["defaultFilters"] = json!({ "category": "도서" });
    let mut grid = grid_with(settings);
    load(&mut grid, 95);
    grid.set_search("연필");
    load(&mut grid, 95);
    let choose = |grid: &mut Grid, scope: &str, keys: serde_json::Value| {
        let choice = json!({ "scope": scope, "columns": ["code", "quantity"], "keys": keys });
        grid.export_choose(serde_json::from_value(choice).unwrap())
            .unwrap();
        grid.export_prepare().unwrap()
    };
    grid.export_open().unwrap();
    let all = choose(&mut grid, "all", json!([]));
    assert_eq!(
        (all.request.keys, all.request.query.search.as_str()),
        (None, "연필")
    );
    let page = choose(&mut grid, "page", json!([]));
    assert_eq!(
        page.request.keys.unwrap().len(),
        grid.snapshot().page_keys.len()
    );
    let cells = choose(&mut grid, "cells", json!(["k1", "k3"]));
    assert_eq!(cells.request.keys.unwrap().len(), 2);
    assert_eq!(grid.snapshot().export.expected_count, Some(2));
    // 사용자가 넣은 검색어만 빼고 개발자가 정한 처음 조건은 남긴다.
    let everything = choose(&mut grid, "everything", json!([]));
    assert_eq!(everything.request.query.search, "");
    assert_eq!(everything.request.query.filters["category"], "도서");
    let answer = json!({ "confirmationId": "c", "count": 300, "columns": ["code", "quantity"] });
    grid.export_prepared(everything.token, serde_json::from_value(answer).unwrap());
    let export = grid.snapshot().export;
    assert_eq!(
        (export.stage, export.count_differs),
        (Stage::Confirming, false)
    );
}

#[test]
fn 쪽을_넘기면_지금_쪽의_확인은_버린다() {
    let mut grid = ready(95);
    grid.export_open().unwrap();
    let choice = json!({ "scope": "page", "columns": ["code"] });
    grid.export_choose(serde_json::from_value(choice).unwrap())
        .unwrap();
    let ticket = grid.export_prepare().unwrap();
    grid.set_page(2).unwrap();
    assert_eq!(grid.snapshot().export.stage, Stage::Choosing);
    let answer = json!({ "confirmationId": "c", "count": 30, "columns": ["code"] });
    let outcome = grid.export_prepared(ticket.token, serde_json::from_value(answer).unwrap());
    assert_eq!(outcome, Outcome::Stale);
}

#[test]
fn ac339_펼친_하위_행은_쪽_크기로_세지_않는다() {
    let mut grid = grid_with(config());
    let mut answer = |roots: u64, matched: u64| {
        let request = grid.begin_load().unwrap();
        let mut value = page(&request, 95);
        value["keys"] = json!(keys(1, 330));
        value["roots"] = roots.into();
        value["matched"] = matched.into();
        grid.accept_page(request.request_id, response(value));
        grid.snapshot()
    };
    let snapshot = answer(30, 1045);
    assert_eq!((snapshot.status, snapshot.total), (Status::Ready, Some(95)));
    assert_eq!(snapshot.page_keys.len(), 330);
    assert_eq!(snapshot.range.map(|range| range.to), Some(30));
    assert!(snapshot.can.select_all);
    // 최상위 행이 쪽 크기와 맞지 않으면 응답이 잘못됐다.
    assert_eq!(answer(29, 1045).error, Some(ErrorCode::ResponseInvalid));
    answer(30, 1045);
    grid.select_all().unwrap();
    assert_eq!(grid.snapshot().selected_count, 1045);
    grid.clear_selection();
    // 연동 선택은 서버가 확인한, 아직 받지 않은 하위 행도 고른다.
    let away = [RowKey("k900".into()), RowKey("k901".into())];
    assert!(grid.select_rows(&away, true).is_err());
    grid.select_known(&away, true).unwrap();
    assert_eq!(grid.snapshot().selected_count, 2);
    grid.select_known(&away[..1], false).unwrap();
    assert_eq!(grid.snapshot().selected_count, 1);
}

#[test]
fn ac310_print_targets_follow_the_scope() {
    let mut grid = ready(75);
    let choice = |scope: &str, keys: &[&str]| {
        serde_json::from_value::<PrintChoice>(json!({ "scope": scope, "keys": keys })).unwrap()
    };
    let page = grid.print_request(choice("page", &[])).unwrap();
    assert_eq!(page.count, Some(page.keys.as_ref().unwrap().len() as u64));
    let all = grid.print_request(choice("all", &[])).unwrap();
    assert_eq!((all.count, all.keys), (Some(75), None));
    let everything = grid.print_request(choice("everything", &[])).unwrap();
    assert_eq!(
        (everything.count, everything.query.search),
        (None, String::new())
    );
    let cells = grid.print_request(choice("cells", &["a", "b"])).unwrap();
    assert_eq!(cells.count, Some(2));
    // 고르지 않았으면 인쇄할 행이 없다.
    assert_eq!(
        grid.print_request(choice("selected", &[]))
            .unwrap_err()
            .to_string(),
        "PRINT_NO_ROWS"
    );
    grid.set_permissions(serde_json::from_value(json!({ "print": false })).unwrap());
    assert!(!grid.snapshot().can.print);
    assert_eq!(
        grid.print_request(choice("all", &[]))
            .unwrap_err()
            .to_string(),
        "PRINT_DENIED"
    );
}

fn focus_on(code: &str) -> Option<Condition> {
    serde_json::from_value(json!({ "key": "code", "op": "in", "values": [code] })).unwrap()
}

#[test]
fn 덧붙인_조건은_사용자의_조건과_따로_관리한다() {
    let mut grid = ready(10);
    let rule = json!({ "key": "contact", "op": "contains", "value": "010" });
    grid.set_condition(serde_json::from_value(rule.clone()).unwrap())
        .unwrap();
    load(&mut grid, 10);
    assert!(grid.set_focus(focus_on("A")).unwrap());
    assert!(!grid.set_focus(focus_on("A")).unwrap());

    let request = grid.begin_load().unwrap();
    let asked = serde_json::to_value(&request.query.condition).unwrap();
    assert_eq!(asked["all"][0]["key"], "contact");
    assert_eq!(asked["all"][1]["key"], "code");
    grid.accept_page(request.request_id, response(page(&request, 3)));
    let snapshot = serde_json::to_value(grid.snapshot()).unwrap();
    assert_eq!(snapshot["query"]["condition"]["key"], "contact");
    assert_eq!(snapshot["focus"]["key"], "code");
    assert_eq!(snapshot["asked"]["condition"], asked);

    // 복귀한 화면에서도 이어지고, 풀면 사용자의 조건만 남는다.
    let mut back = grid_with(config());
    back.restore(serde_json::from_value(serde_json::to_value(grid.state()).unwrap()).unwrap())
        .unwrap();
    assert_eq!(back.snapshot().focus, focus_on("A"));
    assert!(back.set_focus(None).unwrap());
    let request = back.begin_load().unwrap();
    assert_eq!(
        request.query.condition,
        serde_json::from_value(rule).unwrap()
    );

    grid.reset_query();
    assert!(grid.snapshot().focus.is_none());
}

#[test]
fn 거를_수_없는_열은_덧붙인_조건에도_쓰지_않는다() {
    let mut grid = ready(10);
    grid.set_focus(focus_on("A")).unwrap();
    let request = grid.begin_load().unwrap();
    let mut answer = page(&request, 3);
    answer["columns"] = json!(["contact"]);
    assert_eq!(
        grid.accept_page(request.request_id, response(answer)),
        Outcome::Reload
    );
    assert!(grid.snapshot().focus.is_none());

    let mut grid = ready(10);
    grid.set_permissions(serde_json::from_value(json!({ "filter": false })).unwrap());
    load(&mut grid, 10);
    assert_eq!(code(grid.set_focus(focus_on("A"))), "ACCESS_DENIED");
}
