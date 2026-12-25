//! 가린 값의 원문 열람과 추가 인증. 허용과 거부를 모두 감사 기록에 남긴다.

use std::collections::HashSet;
use std::ops::RangeInclusive;
use std::time::{Duration, Instant};

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::extract::rejection::BytesRejection;
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::access::{Action, User, identify};
use crate::audit::{self, Note, Outcome, REASON_LIMIT};
use crate::error::{ApiResult, Body, Code};
use crate::orders::Column;
use crate::state::{AppState, Inner};

/// 원문을 보여 줄 수 있는 시간(초)의 범위.
pub const SECONDS: RangeInclusive<u32> = 1..=600;
const DEFAULT_SECONDS: u32 = 30;
/// 한 번에 열람하는 셀의 수.
const CELL_LIMIT: usize = 100;
/// 예제에서 본인 확인으로 인정하는 유일한 값.
const IDENTITY_CODE: &str = "demo-identity";
/// 사용자마다 보관하는 쓰지 않은 인증의 수.
const MAX_PROOFS: usize = 20;

struct Proof {
    id: String,
    owner: User,
    created: Instant,
}

pub struct Reveals {
    pub seconds: u32,
    pub needs_proof: bool,
    life: Duration,
    /// 만든 순서대로 있다.
    proofs: Vec<Proof>,
}

impl Reveals {
    pub fn new(life: Duration) -> Self {
        Self {
            seconds: DEFAULT_SECONDS,
            needs_proof: false,
            life,
            proofs: Vec::new(),
        }
    }

    pub fn clear(&mut self) {
        *self = Self::new(self.life);
    }

    fn purge(&mut self) {
        let life = self.life;
        self.proofs.retain(|proof| proof.created.elapsed() < life);
    }

    fn issue(&mut self, owner: User, id: String) {
        self.purge();
        let owned = |proof: &Proof| proof.owner == owner;
        if self.proofs.iter().filter(|proof| owned(proof)).count() >= MAX_PROOFS
            && let Some(oldest) = self.proofs.iter().position(owned)
        {
            self.proofs.remove(oldest);
        }
        self.proofs.push(Proof {
            id,
            owner,
            created: Instant::now(),
        });
    }

    /// 인증은 한 번만 쓸 수 있다. 뒤의 검사에서 거부돼도 되돌리지 않는다.
    fn spend(&mut self, owner: User, id: Option<&str>) -> bool {
        self.purge();
        let found = self
            .proofs
            .iter()
            .position(|proof| proof.owner == owner && Some(proof.id.as_str()) == id);
        found.map(|at| self.proofs.remove(at)).is_some()
    }
}

#[derive(Deserialize)]
struct CellTarget {
    key: String,
    column: String,
}

#[derive(Deserialize)]
struct RevealRequest {
    cells: Vec<CellTarget>,
    #[serde(default)]
    reason: Option<String>,
    #[serde(default)]
    proof: Option<String>,
}

pub async fn reveal(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let body = Body::read(&headers, bytes)?;
    let request_id = body.request_id.clone();
    let request: RevealRequest = body.parse()?;
    let reason = request.reason.as_deref().unwrap_or_default().trim();
    let reason_fits = !reason.is_empty() && reason.chars().count() <= REASON_LIMIT;

    let mut inner = state.lock();
    let opened = open(&mut inner, user, &request, reason_fits);
    let (result, count, code) = match &opened {
        Ok((values, asked)) if values.len() == *asked => (Outcome::Done, values.len(), None),
        Ok((values, _)) => (Outcome::Partial, values.len(), None),
        Err(error) if error.code() == Code::AccessDenied => {
            (Outcome::Denied, request.cells.len(), Some(error.code()))
        }
        Err(error) => (Outcome::Failed, request.cells.len(), Some(error.code())),
    };
    let note = Note {
        count: Some(count),
        code: code.map(Code::name),
        scope: None,
        reason: reason_fits.then(|| reason.to_owned()),
    };
    audit::record(&mut inner, user, audit::Action::Reveal, result, note);
    opened
        .map(|(values, _)| Json(json!({ "values": values, "seconds": inner.reveals.seconds })))
        .map_err(|error| error.with_request_id(&request_id))
}

/// 원문과 겹치지 않게 센 요청 셀의 수. 볼 수 없는 열이 하나라도 있으면 모두 거부하고, 없는 행이나
/// 행별 판정으로 막힌 셀은 빼고 돌려준다. 남는 셀이 없으면 거부다.
fn open(
    inner: &mut Inner,
    user: User,
    request: &RevealRequest,
    reason_fits: bool,
) -> ApiResult<(Vec<Value>, usize)> {
    let access = inner.access_of(user);
    access.require_reveal()?;
    if !reason_fits || request.cells.is_empty() || request.cells.len() > CELL_LIMIT {
        return Err(Code::QueryInvalid.into());
    }
    if inner.reveals.needs_proof && !inner.reveals.spend(user, request.proof.as_deref()) {
        return Err(Code::AccessDenied.into());
    }
    let mut asked = HashSet::new();
    let mut values = Vec::new();
    for cell in &request.cells {
        // 없는 열과 숨긴 열은 같은 답을 한다.
        let column = Column::parse(&cell.column)
            .filter(|column| access.can_see(*column))
            .ok_or(Code::AccessDenied)?;
        if !asked.insert((&cell.key, column)) {
            continue;
        }
        let order = inner
            .originals()
            .iter()
            .find(|order| order.key == cell.key)
            .filter(|order| !access.denies_cell(order, column, Action::Reveal));
        if let Some(order) = order {
            values.push(json!({
                "key": order.key, "column": column.key(), "value": Value::from(order.cell(column)),
            }));
        }
    }
    if values.is_empty() {
        return Err(Code::AccessDenied.into());
    }
    Ok((values, asked.len()))
}

#[derive(Deserialize)]
struct IdentityRequest {
    code: String,
}

/// 추가 인증을 흉내 낸다. 실제 시스템은 여기서 자기 인증 절차를 거친다.
pub async fn verify_identity(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let request: IdentityRequest = Body::read(&headers, bytes)?.parse()?;
    let mut inner = state.lock();
    inner.access_of(user).require_reveal()?;
    if request.code != IDENTITY_CODE {
        return Err(Code::AccessDenied.into());
    }
    let (_, id) = inner.next_id("p");
    inner.reveals.issue(user, id.clone());
    Ok(Json(json!({ "proof": id })))
}
