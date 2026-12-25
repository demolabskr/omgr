//! 감사 기록. 표가 보낸 기록과 서버가 스스로 확인한 기록을 메모리에 함께 둔다.
//!
//! 정한 항목만 받는다. 셀 값, 검색어와 파일 내용을 담을 자리가 없다.

use std::collections::VecDeque;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::extract::rejection::BytesRejection;
use axum::http::HeaderMap;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::access::{ADMIN, User, identify};
use crate::error::{ApiResult, Body, Code};
use crate::state::{AppState, Inner};

pub const AUDIT_BODY_LIMIT: usize = 64 * 1024;
/// 한 번에 받는 기록의 수.
const BATCH_LIMIT: usize = 100;
/// 보관하고 돌려주는 기록의 수. 실제 시스템은 지우지 않는 저장소에 남긴다.
const KEEP: usize = 500;
const NAME_LIMIT: usize = 100;
pub const REASON_LIMIT: usize = 200;

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
pub enum Action {
    #[serde(rename = "query")]
    Query,
    #[serde(rename = "reveal")]
    Reveal,
    #[serde(rename = "conceal")]
    Conceal,
    #[serde(rename = "detail")]
    Detail,
    #[serde(rename = "copy")]
    Copy,
    #[serde(rename = "export")]
    Export,
    #[serde(rename = "print")]
    Print,
    #[serde(rename = "import")]
    Import,
    #[serde(rename = "edit.save")]
    EditSave,
    #[serde(rename = "edit.discard")]
    EditDiscard,
    #[serde(rename = "view.save")]
    ViewSave,
    #[serde(rename = "view.remove")]
    ViewRemove,
    #[serde(rename = "view.apply")]
    ViewApply,
    #[serde(rename = "job.cancel")]
    JobCancel,
    #[serde(rename = "job.retry")]
    JobRetry,
    #[serde(rename = "job.regenerate")]
    JobRegenerate,
    #[serde(rename = "command")]
    Command,
    #[serde(rename = "access")]
    Access,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Started,
    Done,
    Partial,
    Denied,
    Failed,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Source {
    User,
    Api,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Target {
    key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    column: Option<String>,
}

/// 계약의 `AuditEntry`.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    id: String,
    at: String,
    grid: String,
    action: Action,
    result: Outcome,
    source: Source,
    #[serde(skip_serializing_if = "Option::is_none")]
    count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scope: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    targets: Option<Vec<Target>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
}

fn within(text: &str, limit: usize) -> bool {
    text.chars().count() <= limit
}

impl Entry {
    /// 정한 모양이 아닌 글은 받지 않는다. 시각과 코드 자리에 다른 값을 실어 보낼 수 없다.
    fn valid(&self) -> bool {
        let names = self
            .targets
            .iter()
            .flatten()
            .flat_map(|target| [Some(&target.key), target.column.as_ref()])
            .chain([Some(&self.id), Some(&self.grid), self.scope.as_ref()])
            .flatten();
        !self.id.is_empty()
            && names.into_iter().all(|name| within(name, NAME_LIMIT))
            && within(&self.at, 40)
            && self
                .at
                .chars()
                .all(|letter| letter.is_ascii_digit() || "-+:.TZ".contains(letter))
            && self.code.as_ref().is_none_or(|code| {
                within(code, NAME_LIMIT)
                    && code
                        .bytes()
                        .all(|letter| letter == b'_' || letter.is_ascii_alphanumeric())
            })
            && self.reason.as_ref().is_none_or(|reason| {
                matches!(self.action, Action::Reveal | Action::Export)
                    && within(reason, REASON_LIMIT)
            })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum Origin {
    Client,
    Server,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    #[serde(flatten)]
    entry: Entry,
    /// 보낸 내용이 아니라 인증으로 확인한 사용자다.
    user: User,
    received_at: String,
    origin: Origin,
}

#[derive(Default)]
pub struct Audit {
    /// 최근 기록이 앞에 있다.
    records: VecDeque<Record>,
}

impl Audit {
    fn add(&mut self, record: Record) {
        self.records.push_front(record);
        self.records.truncate(KEEP);
    }
}

/// 서버가 확인한 결과에 붙이는 내용. 검색어와 값을 담을 자리가 없다.
#[derive(Default)]
pub struct Note {
    pub count: Option<usize>,
    pub code: Option<String>,
    pub scope: Option<String>,
    pub reason: Option<String>,
}

/// 권한이 없어 거절한 것과 그 밖의 실패를 나눈다.
pub fn outcome_of(code: Code) -> Outcome {
    match code {
        Code::AccessDenied | Code::DetailDenied | Code::ExportDenied => Outcome::Denied,
        _ => Outcome::Failed,
    }
}

/// 요청 하나의 결과를 남기고 그대로 돌려준다. `count`는 성공했을 때의 건수다.
pub fn track<T>(
    state: &AppState,
    user: User,
    action: Action,
    done: Outcome,
    answer: ApiResult<T>,
    count: impl FnOnce(&T) -> Option<usize>,
) -> ApiResult<T> {
    let (result, note) = match &answer {
        Ok(value) => (
            done,
            Note {
                count: count(value),
                ..Note::default()
            },
        ),
        Err(error) => (
            outcome_of(error.code()),
            Note {
                code: Some(error.code().name()),
                ..Note::default()
            },
        ),
    };
    record(&mut state.lock(), user, action, result, note);
    answer
}

/// 서버가 확인한 결과를 남긴다. 어느 셀의 어떤 값인지는 남기지 않는다.
pub fn record(inner: &mut Inner, user: User, action: Action, result: Outcome, note: Note) {
    let at = now();
    let entry = Entry {
        id: inner.next_id("a").1,
        at: at.clone(),
        grid: "orders".into(),
        action,
        result,
        source: Source::Api,
        count: note.count.and_then(|count| u64::try_from(count).ok()),
        code: note.code,
        scope: note.scope,
        targets: None,
        reason: note.reason,
    };
    inner.audit.add(Record {
        entry,
        user,
        received_at: at,
        origin: Origin::Server,
    });
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Entries {
    Many(Vec<Entry>),
    One(Box<Entry>),
}

/// 조회 권한이 없는 사용자의 거부도 기록해야 하므로 인증만 확인한다.
pub async fn write(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let entries = match Body::read(&headers, bytes)?.parse()? {
        Entries::Many(entries) => entries,
        Entries::One(entry) => vec![*entry],
    };
    // 하나라도 잘못됐으면 아무것도 남기지 않는다.
    if entries.is_empty() || entries.len() > BATCH_LIMIT || !entries.iter().all(Entry::valid) {
        return Err(Code::QueryInvalid.into());
    }
    let accepted = entries.len();
    let received_at = now();
    let mut inner = state.lock();
    for entry in entries {
        inner.audit.add(Record {
            entry,
            user,
            received_at: received_at.clone(),
            origin: Origin::Client,
        });
    }
    Ok(Json(json!({ "accepted": accepted })))
}

/// 최근 기록부터 돌려준다.
pub async fn read(State(state): State<AppState>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    if identify(&headers)? != ADMIN {
        return Err(Code::AccessDenied.into());
    }
    Ok(Json(json!({ "entries": state.lock().audit.records })))
}

pub fn now() -> String {
    stamp(SystemTime::now())
}

/// 시각을 `YYYY-MM-DDTHH:MM:SS.mmmZ`로 적는다.
pub fn stamp(at: SystemTime) -> String {
    let since = at.duration_since(UNIX_EPOCH).unwrap_or_default();
    iso(since.as_secs(), since.subsec_millis())
}

/// 1970년부터의 초를 `YYYY-MM-DDTHH:MM:SS.mmmZ`로 적는다. 3월을 한 해의 처음으로 두면 윤일이 맨 끝에 온다.
fn iso(seconds: u64, milliseconds: u32) -> String {
    let (days, rest) = (seconds / 86_400 + 719_468, seconds % 86_400);
    let (era, day) = (days / 146_097, days % 146_097);
    let year = (day - day / 1460 + day / 36_524 - day / 146_096) / 365;
    let day = day - (365 * year + year / 4 - year / 100);
    let month = (5 * day + 2) / 153;
    let date = day - (153 * month + 2) / 5 + 1;
    let (month, next) = if month < 10 {
        (month + 3, 0)
    } else {
        (month - 9, 1)
    };
    format!(
        "{:04}-{month:02}-{date:02}T{:02}:{:02}:{:02}.{milliseconds:03}Z",
        era * 400 + year + next,
        rest / 3600,
        rest / 60 % 60,
        rest % 60,
    )
}

#[cfg(test)]
mod tests {
    use super::iso;

    #[test]
    fn 시각은_달력의_날짜로_적는다() {
        for (seconds, expected) in [
            (0, "1970-01-01T00:00:00.007Z"),
            (951_782_400, "2000-02-29T00:00:00.007Z"),
            (1_000_000_000, "2001-09-09T01:46:40.007Z"),
            (1_735_689_599, "2024-12-31T23:59:59.007Z"),
        ] {
            assert_eq!(iso(seconds, 7), expected);
        }
    }
}
