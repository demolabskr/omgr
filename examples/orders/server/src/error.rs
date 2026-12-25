//! 오류 코드와 `{ code, requestId }` 응답, 요청 본문 해석.

use axum::Json;
use axum::body::Bytes;
use axum::extract::rejection::BytesRejection;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// `docs/data.md`, `docs/files.md`와 `docs/editing.md`의 오류 코드. `DETAIL_DENIED`는 상세만 막혔음을,
/// `IMPORT_REQUEST_CONFLICT`는 같은 요청 키로 다른 내용을 보냈음을 알리는 예제 서버의 코드다.
/// 저장 요청에서는 `SAVE_REQUEST_CONFLICT`다.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Code {
    NetworkError,
    ServerError,
    AccessDenied,
    SessionExpired,
    DetailDenied,
    QueryInvalid,
    RowKeyInvalid,
    ResponseInvalid,
    ExportNoRows,
    ExportNoColumns,
    ExportDenied,
    ExportScopeChanged,
    ExportConfirmationExpired,
    ExportRequestConflict,
    ExportGenerationFailed,
    ExportJobNotFound,
    ExportFileExpired,
    ExportApprovalRequired,
    PrintDenied,
    PrintLimit,
    PrintNoRows,
    PrintScopeChanged,
    FeatureNotConnected,
    OptionInvalid,
    FileEncodingInvalid,
    FileQuoteNeeded,
    ImportChanged,
    ImportRequestConflict,
    SaveRequestConflict,
    ServerBusy,
    JobNotFound,
    JobConflict,
    JobDownloadsUsed,
    /// 관리자가 멈췄다.
    JobStopped,
    JobTimeout,
    JobFileTooLarge,
    JobDailyLimit,
}

impl Code {
    /// 응답과 기록에 쓰는 이름.
    pub fn name(self) -> String {
        json!(self).as_str().unwrap_or_default().to_owned()
    }

    fn status(self) -> StatusCode {
        match self {
            Self::SessionExpired => StatusCode::UNAUTHORIZED,
            Self::AccessDenied
            | Self::DetailDenied
            | Self::ExportDenied
            | Self::PrintDenied
            | Self::ExportApprovalRequired => StatusCode::FORBIDDEN,
            Self::QueryInvalid
            | Self::RowKeyInvalid
            | Self::ExportNoRows
            | Self::PrintLimit
            | Self::PrintNoRows
            | Self::ExportNoColumns
            | Self::FeatureNotConnected
            | Self::OptionInvalid
            | Self::FileEncodingInvalid
            | Self::FileQuoteNeeded => StatusCode::BAD_REQUEST,
            Self::ExportScopeChanged
            | Self::PrintScopeChanged
            | Self::ExportConfirmationExpired
            | Self::ExportRequestConflict
            | Self::ImportChanged
            | Self::ImportRequestConflict
            | Self::SaveRequestConflict
            | Self::JobStopped
            | Self::JobConflict => StatusCode::CONFLICT,
            Self::ExportJobNotFound | Self::JobNotFound => StatusCode::NOT_FOUND,
            Self::JobDailyLimit => StatusCode::TOO_MANY_REQUESTS,
            Self::JobTimeout => StatusCode::GATEWAY_TIMEOUT,
            Self::JobFileTooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            Self::ExportFileExpired | Self::JobDownloadsUsed => StatusCode::GONE,
            Self::NetworkError | Self::ServerBusy => StatusCode::SERVICE_UNAVAILABLE,
            Self::ServerError | Self::ResponseInvalid | Self::ExportGenerationFailed => {
                StatusCode::INTERNAL_SERVER_ERROR
            }
        }
    }
}

#[derive(Debug)]
pub struct ApiError {
    code: Code,
    status: StatusCode,
    request_id: Value,
    /// 조회 오류에 싣는 지금 볼 수 있는 열. 표가 권한을 잃은 열의 조건을 빼고 다시 조회한다.
    columns: Option<Vec<&'static str>>,
    /// 조회 오류에 함께 싣는 지금 권한. 표가 쓸 수 없게 된 검색어와 조건을 지우고 멈춘다.
    permissions: Option<Value>,
}

pub type ApiResult<T> = Result<T, ApiError>;

impl ApiError {
    pub fn new(code: Code) -> Self {
        Self {
            code,
            status: code.status(),
            request_id: Value::Null,
            columns: None,
            permissions: None,
        }
    }

    pub fn code(&self) -> Code {
        self.code
    }

    pub fn with_columns(mut self, columns: Vec<&'static str>) -> Self {
        self.columns = Some(columns);
        self
    }

    pub fn with_permissions(mut self, permissions: &impl Serialize) -> Self {
        self.permissions = serde_json::to_value(permissions).ok();
        self
    }

    pub fn with_status(mut self, status: StatusCode) -> Self {
        self.status = status;
        self
    }

    pub fn with_request_id(mut self, request_id: &Value) -> Self {
        self.request_id = request_id.clone();
        self
    }
}

impl From<Code> for ApiError {
    fn from(code: Code) -> Self {
        Self::new(code)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut body = json!({ "code": self.code, "requestId": self.request_id });
        // 바쁠 때는 언제 다시 하면 되는지 함께 알린다.
        if self.code == Code::ServerBusy {
            body["retryAfter"] = 1.into();
        }
        if let Some(columns) = self.columns {
            body["columns"] = json!(columns);
        }
        if let Some(permissions) = self.permissions {
            body["permissions"] = permissions;
        }
        (self.status, Json(body)).into_response()
    }
}

/// 해석하기 전의 JSON 본문. 오류에도 `requestId`를 돌려주려고 값으로 먼저 읽는다.
pub struct Body {
    pub request_id: Value,
    value: Value,
}

impl Body {
    /// `application/json`만 받는다. 다른 사이트의 페이지가 이 형식으로 보내려면 사전 요청이
    /// 필요하고, 서버는 CORS를 허용하지 않으므로 브라우저가 막는다.
    pub fn read(headers: &HeaderMap, bytes: Result<Bytes, BytesRejection>) -> ApiResult<Self> {
        let bytes = bytes.map_err(|rejection| {
            ApiError::new(Code::QueryInvalid).with_status(rejection.status())
        })?;
        let is_json = headers
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(';').next())
            .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("application/json"));
        if !is_json {
            return Err(
                ApiError::new(Code::QueryInvalid).with_status(StatusCode::UNSUPPORTED_MEDIA_TYPE)
            );
        }
        let value: Value = serde_json::from_slice(&bytes).map_err(|_| Code::QueryInvalid)?;
        Ok(Self {
            request_id: value.get("requestId").cloned().unwrap_or(Value::Null),
            value,
        })
    }

    pub fn parse<T: DeserializeOwned>(self) -> ApiResult<T> {
        serde_json::from_value(self.value)
            .map_err(|_| ApiError::new(Code::QueryInvalid).with_request_id(&self.request_id))
    }
}
