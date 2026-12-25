//! 가상 주문 예제 서버. 조회와 연결의 모양은 `docs/data.md`를 따른다.
//!
//! 로그는 남기지 않는다. 검색어, 행 값과 요청 키가 기록에 남을 경로를 만들지 않기 위해서다.
//! 감사 기록(`/api/audit`)에도 정한 항목만 받고 셀 값은 담지 않는다.

mod access;
mod api;
mod audit;
mod demo;
mod edit;
mod error;
mod exports;
mod files;
mod find;
mod imports;
mod jobs;
mod live;
mod locks;
mod orders;
mod places;
mod print;
mod reveal;
mod rules;
mod sales;
mod state;
mod views;

use std::path::Path;

use axum::Router;
use axum::extract::{DefaultBodyLimit, Request};
use axum::http::{HeaderValue, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use tower_http::services::ServeDir;

use crate::error::{ApiError, Code};

pub use crate::files::write_file;
pub use crate::orders::{Column, Order};
pub use crate::state::AppState;

/// 요청 본문 상한. 1,250건의 키를 모두 골라도 넉넉하다.
const BODY_LIMIT: usize = 64 * 1024;

/// API와 정적 파일을 함께 제공하는 라우터. `root`는 저장소 최상위 폴더다.
pub fn app(state: AppState, root: impl AsRef<Path>) -> Router {
    let root = root.as_ref();
    let api = Router::new()
        .route("/session", get(api::session))
        .route("/orders/query", post(api::query))
        .route("/orders/verify", post(api::verify))
        .route("/orders/find", post(find::find))
        .route("/orders/reveal", post(reveal::reveal))
        .route("/orders/verify-identity", post(reveal::verify_identity))
        .route("/orders/aggregate", post(api::aggregate))
        .route(
            "/orders/save",
            post(edit::save).layer(DefaultBodyLimit::max(edit::SAVE_BODY_LIMIT)),
        )
        .route("/orders/check-code", post(edit::check_code))
        .route("/orders/print/check", post(print::check))
        .route("/orders/print/rows", post(print::rows))
        .route("/orders/{key}", get(api::detail))
        .route("/places/query", post(places::query))
        .route("/places/children", post(places::children))
        .route("/places/leaves", post(places::leaves))
        .route("/places/move", post(places::relocate))
        .route("/sales/query", post(sales::query))
        .route("/sales/pivot", post(sales::pivot))
        .route("/sales/detail", post(sales::detail))
        .route("/exports/prepare", post(exports::prepare))
        .route("/exports", post(exports::start))
        .route("/exports/{job_id}", get(exports::status))
        .route("/exports/{job_id}/file", get(exports::file))
        .route(
            "/imports/check",
            post(imports::check).layer(DefaultBodyLimit::max(imports::CHECK_BODY_LIMIT)),
        )
        .route(
            "/imports",
            post(imports::apply).layer(DefaultBodyLimit::max(imports::IMPORT_BODY_LIMIT)),
        )
        .route("/jobs", get(jobs::list))
        .route("/jobs/status", post(jobs::status))
        .route("/jobs/{job_id}/{action}", post(jobs::act))
        .route("/jobs/{job_id}/file", get(jobs::file))
        .route("/jobs/{job_id}/errors", get(jobs::errors))
        .route("/demo/jobs", post(jobs::demo))
        .route("/demo", get(demo::read).post(demo::demo))
        .route("/demo/edit", post(edit::demo_edit))
        .route("/live/socket", get(live::socket))
        .route("/live/events", get(live::events))
        .route("/live/presence", post(live::presence))
        .route("/locks/acquire", post(locks::acquire))
        .route("/locks/renew", post(locks::renew))
        .route("/locks/release", post(locks::release))
        .route(
            "/audit",
            get(audit::read)
                .post(audit::write)
                .layer(DefaultBodyLimit::max(audit::AUDIT_BODY_LIMIT)),
        )
        .route(
            "/views",
            get(views::read)
                .post(views::save)
                .delete(views::remove)
                .layer(DefaultBodyLimit::max(views::VIEW_BODY_LIMIT)),
        )
        .fallback(unknown_route)
        .method_not_allowed_fallback(unknown_route)
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .with_state(state);
    Router::new()
        .nest("/api", api)
        .nest_service("/dist", ServeDir::new(root.join("dist")))
        // 묶지 않았으면 비어 있어 404로 답한다.
        .nest_service(
            "/frameworks",
            ServeDir::new(root.join("examples/frameworks/dist")),
        )
        .fallback_service(ServeDir::new(root.join("examples/orders/web")))
        .layer(middleware::from_fn(guard))
}

async fn unknown_route() -> ApiError {
    ApiError::new(Code::QueryInvalid).with_status(axum::http::StatusCode::NOT_FOUND)
}

/// Host를 확인하고 응답에 캐시 방식을 붙인다. CORS 헤더는 어디에도 주지 않는다.
async fn guard(request: Request, next: Next) -> Response {
    let path = request.uri().path();
    let is_api = path == "/api" || path.starts_with("/api/");
    let local = request
        .headers()
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .is_some_and(is_local_host);
    let mut response = if local {
        next.run(request).await
    } else {
        ApiError::new(Code::AccessDenied).into_response()
    };
    // 화면 파일은 쓸 때마다 바뀌었는지 묻게 한다. 새 스크립트와 옛 스타일이 섞이지 않는다.
    let cache = if is_api { "no-store" } else { "no-cache" };
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    response
}

/// DNS 재바인딩을 막기 위해 로컬 이름만 받는다.
fn is_local_host(host: &str) -> bool {
    let name = match host.rsplit_once(':') {
        Some((name, port)) if port.parse::<u16>().is_ok() => name,
        Some(_) => return false,
        None => host,
    };
    name == "127.0.0.1" || name.eq_ignore_ascii_case("localhost")
}
