//! 실시간 연결, 변경 이력과 접속자. 메시지 모양은 `docs/realtime.md`를 따른다.
//!
//! 연결에는 «새것이 있음»만 알리고 각 연결이 자기 위치부터 이력을 읽는다. 그래서 느린 연결은
//! 메시지를 쌓지 않으며, 이력에서 밀리면 `reset`을 받는다. 보낼 내용은 보낼 때의 권한으로 만든다.

use std::collections::{BTreeMap, VecDeque};
use std::convert::Infallible;
use std::time::{Duration, Instant};

use axum::Json;
use axum::body::Bytes;
use axum::extract::rejection::{BytesRejection, QueryRejection};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use futures_util::stream::{self, Stream};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tokio::sync::watch;
use tokio::time::{
    Instant as Moment, Interval, MissedTickBehavior, interval, interval_at, timeout,
};

use crate::access::{Access, User, identify, user_named};
use crate::error::{ApiError, ApiResult, Body, Code};
use crate::orders::{Column, Order};
use crate::state::{AppState, Inner};

const HISTORY_LIMIT: usize = 500;
const SESSION_LIMIT: usize = 200;
const KEY_LIMIT: usize = 200;
/// 화면은 범위가 이보다 크면 보내지 않는다.
const RANGE_LIMIT: usize = 1000;
const MESSAGE_LIMIT: usize = 64 * 1024;
/// 잠금의 만료를 알아채는 간격.
const TICK: Duration = Duration::from_millis(200);
/// 받지 않는 상대를 이보다 오래 기다리지 않는다.
const SEND_WAIT: Duration = Duration::from_secs(10);
/// 말없이 사라진 상대를 알아채려고 보내는 간격.
const PING: Duration = Duration::from_secs(15);

/// 화면에 보이는 가상 이름.
pub fn name_of(user: User) -> &'static str {
    match user {
        "kim" => "김하늘",
        "lee" => "이바다",
        "park" => "박구름",
        "choi" => "최이슬",
        _ => "가상 사용자",
    }
}

/// 누구인지 알리지 않고 접속자의 수만 보내는 사용자.
fn counts_only(viewer: User) -> bool {
    viewer == "park"
}

/// 세션을 드러내지 않는 식별자.
fn person_id(inner: &Inner, user: User, session: &str) -> String {
    inner.digest(("person", user, session))
}

/// `viewer`에게 알릴 수 있는 사람의 식별자와 이름.
pub fn person(inner: &Inner, viewer: User, user: User, session: &str) -> Option<Value> {
    (!counts_only(viewer))
        .then(|| json!({ "id": person_id(inner, user, session), "name": name_of(user) }))
}

pub fn valid_session(session: &str) -> bool {
    !session.is_empty() && session.len() <= SESSION_LIMIT
}

#[derive(Clone, Copy)]
pub enum Kind {
    Update,
    Add,
    Remove,
}

impl Kind {
    const fn name(self) -> &'static str {
        match self {
            Self::Update => "update",
            Self::Add => "add",
            Self::Remove => "remove",
        }
    }
}

/// 주문 하나의 변경.
pub struct Change {
    pub kind: Kind,
    /// 바뀐 뒤의 사본. 지웠으면 지우기 전의 것에 판만 올린다.
    pub order: Order,
    pub columns: Vec<Column>,
    pub at: String,
    pub by: String,
    /// 바꾼 세션. 메시지에는 싣지 않는다.
    #[allow(dead_code)]
    pub session: Option<String>,
}

impl Change {
    /// 이 권한으로 받는 모양. 조회할 수 없으면 아무것도 주지 않는다.
    pub fn to_json(&self, access: &Access) -> Option<Value> {
        if !access.permissions.read {
            return None;
        }
        let row = access.row(&self.order);
        let values: Map<String, Value> = self
            .columns
            .iter()
            .filter_map(|column| Some((column.key().to_owned(), row.get(column.key())?.clone())))
            .collect();
        Some(
            json!({ "type": self.kind.name(), "key": self.order.key, "values": values,
            "version": self.order.version, "at": self.at, "by": self.by }),
        )
    }
}

struct Entry {
    id: String,
    /// `None`이면 행을 알 수 없는 변경이라 다시 조회해야 한다.
    change: Option<Box<Change>>,
}

#[derive(Default, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Cell {
    key: String,
    #[serde(default)]
    column: Option<Column>,
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Range {
    rows: Vec<String>,
    columns: Vec<Column>,
}

/// 화면이 알린 상태. 나누지 않는 항목은 보내지 않는다.
#[derive(Default, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Presence {
    #[serde(default)]
    cell: Option<Cell>,
    #[serde(default)]
    editing: bool,
    #[serde(default)]
    range: Option<Range>,
}

impl Presence {
    fn fits(&self) -> bool {
        let short = |key: &String| key.len() <= KEY_LIMIT;
        self.cell.as_ref().is_none_or(|cell| short(&cell.key))
            && self.range.as_ref().is_none_or(|range| {
                range.rows.len() <= RANGE_LIMIT
                    && range.columns.len() <= Column::ALL.len()
                    && range.rows.iter().all(short)
            })
    }
}

struct Session {
    connections: usize,
    presence: Presence,
}

#[derive(Clone, Copy, Default)]
struct Revision {
    count: u64,
    /// 마지막으로 바뀐 때의 처리 위치. 그 전부터 이어 받는 연결에도 알린다.
    at: Option<u64>,
}

pub struct Live {
    /// 마지막 변경의 위치. 초기화해도 되돌리지 않는다.
    position: u64,
    history: VecDeque<Entry>,
    revisions: BTreeMap<User, Revision>,
    sessions: BTreeMap<(User, String), Session>,
    /// 올리면 그 전의 연결이 모두 끊긴다.
    generation: u64,
    /// 새 연결을 거절하는 시험용 상태.
    pub down: bool,
    closed: bool,
    news: watch::Sender<()>,
}

impl Default for Live {
    fn default() -> Self {
        Self {
            position: 0,
            history: VecDeque::new(),
            revisions: BTreeMap::new(),
            sessions: BTreeMap::new(),
            generation: 0,
            down: false,
            closed: false,
            news: watch::Sender::new(()),
        }
    }
}

impl Live {
    pub fn notify(&self) {
        self.news.send_replace(());
    }

    fn push(&mut self, id: String, change: Option<Change>) {
        self.position += 1;
        if self.history.len() >= HISTORY_LIMIT {
            self.history.pop_front();
        }
        let change = change.map(Box::new);
        self.history.push_back(Entry { id, change });
        self.notify();
    }

    /// `from` 뒤의 변경. 이어 줄 수 없으면 `None`이다.
    fn since(&self, from: u64) -> Option<impl Iterator<Item = (u64, &Entry)>> {
        let behind = usize::try_from(self.position.checked_sub(from)?).ok()?;
        let skip = self.history.len().checked_sub(behind)?;
        Some((from + 1..).zip(self.history.iter().skip(skip)))
    }

    pub fn access_changed(&mut self, user: User) {
        let revision = self.revisions.entry(user).or_default();
        revision.count += 1;
        revision.at = Some(self.position);
        self.notify();
    }

    fn revision(&self, user: User) -> Revision {
        self.revisions.get(user).copied().unwrap_or_default()
    }

    pub fn drop_connections(&mut self) {
        self.generation += 1;
        self.notify();
    }

    /// 이력을 비워 앞의 위치에서 이어 받지 못하게 한다.
    pub fn forget(&mut self) {
        self.history.clear();
        self.notify();
    }

    fn close(&mut self) {
        self.closed = true;
        self.drop_connections();
    }

    fn share(&mut self, user: User, session: &str, presence: Presence) {
        if let Some(held) = self.sessions.get_mut(&(user, session.to_owned())) {
            held.presence = presence;
            self.notify();
        }
    }
}

impl Inner {
    /// 행을 아는 변경을 이력에 남긴다.
    pub fn publish(&mut self, change: Change) {
        let (_, id) = self.next_id("c");
        self.live.push(id, Some(change));
    }

    pub fn publish_as(&mut self, id: String, change: Change) {
        self.live.push(id, Some(change));
    }

    /// 행을 알 수 없게 바뀌었음을 남긴다.
    pub fn publish_reset(&mut self) {
        let (_, id) = self.next_id("c");
        self.live.push(id, None);
    }
}

impl AppState {
    /// 다시 띄운 서버가 앞의 서버의 위치를 자기 것으로 잘못 알지 않도록 띄운 때부터 센다.
    pub fn number_live_from_now(&self) {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
        if let Some(now) = now
            .ok()
            .and_then(|time| u64::try_from(time.as_millis()).ok())
        {
            self.lock().live.position = now;
        }
    }

    /// 열린 실시간 연결을 끊고 새 연결을 받지 않는다. 서버를 끌 때 부른다.
    pub fn close_live(&self) {
        self.lock().live.close();
    }
}

fn presence_message(inner: &Inner, access: &Access, viewer: User, own: &str) -> Value {
    let count = inner.live.sessions.len();
    if counts_only(viewer) || !access.permissions.read {
        return json!({ "presence": { "count": count } });
    }
    let people: Vec<Value> = inner
        .live
        .sessions
        .iter()
        .filter(|((user, session), _)| !(*user == viewer && session == own))
        // 볼 권한을 잃은 사람은 앞서 알린 자리도 알리지 않는다.
        .filter(|((user, _), _)| inner.access_of(user).permissions.read)
        .map(|((user, session), held)| {
            let state = &held.presence;
            let cell = state
                .cell
                .as_ref()
                .filter(|cell| cell.column.is_none_or(|column| access.can_see(column)));
            let range = state.range.as_ref().and_then(|range| {
                let columns: Vec<Column> = range
                    .columns
                    .iter()
                    .copied()
                    .filter(|column| access.can_see(*column))
                    .collect();
                (!columns.is_empty()).then(|| json!({ "rows": range.rows, "columns": columns }))
            });
            json!({ "id": person_id(inner, user, session), "name": name_of(user),
                "editing": state.editing && cell.is_some(),
                "cell": cell.map(|cell| json!({ "key": cell.key, "column": cell.column })),
                "range": range })
        })
        .collect();
    json!({ "presence": { "count": count, "people": people } })
}

/// 연결 하나. 버리면 접속자에서 빠진다.
struct Feed {
    state: AppState,
    user: User,
    session: String,
    generation: u64,
    /// 처음 보내기 전에는 이어 받으려는 위치, 그 뒤에는 마지막으로 보낸 위치.
    cursor: Option<u64>,
    opened: bool,
    revision: u64,
    locks: Option<Vec<(String, Instant)>>,
    presence: Option<Value>,
    news: watch::Receiver<()>,
    tick: Interval,
}

impl Feed {
    fn open(state: AppState, params: Params) -> ApiResult<Self> {
        let user = user_named(&params.user).ok_or(Code::SessionExpired)?;
        if !valid_session(&params.session) {
            return Err(Code::QueryInvalid.into());
        }
        let mut tick = interval(TICK);
        tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut inner = state.lock();
        inner.access_of(user).require_read()?;
        if inner.live.down || inner.live.closed {
            return Err(Code::ServerBusy.into());
        }
        let news = inner.live.news.subscribe();
        let generation = inner.live.generation;
        let revision = inner.live.revision(user).count;
        inner
            .live
            .sessions
            .entry((user, params.session.clone()))
            .or_insert_with(|| Session {
                connections: 0,
                presence: Presence::default(),
            })
            .connections += 1;
        inner.live.notify();
        drop(inner);
        Ok(Self {
            state,
            user,
            session: params.session,
            generation,
            cursor: params.from,
            opened: false,
            revision,
            locks: None,
            presence: None,
            news,
            tick,
        })
    }

    /// 지금 보낼 메시지. `None`이면 연결을 끊는다.
    fn collect(&mut self) -> Option<Vec<String>> {
        let inner = self.state.lock();
        if inner.live.generation != self.generation {
            return None;
        }
        let access = inner.access_of(self.user);
        let mut out = Vec::new();
        let revision = inner.live.revision(self.user);
        let resumed_over_change = !self.opened
            && self
                .cursor
                .is_some_and(|from| revision.at.is_some_and(|at| from <= at));
        if revision.count != self.revision || resumed_over_change {
            self.revision = revision.count;
            self.locks = None;
            self.presence = None;
            out.push(json!({ "access": true }));
        }
        let position = inner.live.position;
        match self.cursor.map(|from| (from, inner.live.since(from))) {
            None => out.push(json!({ "position": position })),
            Some((_, None)) => out.push(json!({ "reset": true, "position": position })),
            Some((from, Some(entries))) => {
                if !self.opened && from == position {
                    out.push(json!({ "position": position }));
                }
                for (at, entry) in entries {
                    let Some(change) = &entry.change else {
                        out.push(json!({ "reset": true, "position": position }));
                        break;
                    };
                    let changes: Vec<Value> = change.to_json(&access).into_iter().collect();
                    out.push(json!({ "id": entry.id, "position": at, "after": at - 1,
                        "changes": changes }));
                }
            }
        }
        self.cursor = Some(position);
        self.opened = true;

        let now = Instant::now();
        let shown: Vec<_> = inner
            .locks
            .alive(now)
            .filter(|lock| {
                access.permissions.read
                    && !lock.belongs_to(self.user, &self.session)
                    && lock.visible_to(&access)
            })
            .collect();
        // 남은 시간은 늘 달라지므로 식별자와 끝나는 때로 견준다.
        let mark: Vec<_> = shown
            .iter()
            .map(|lock| (lock.id.clone(), lock.expires))
            .collect();
        if self.locks.as_ref() != Some(&mark) {
            let locks: Vec<Value> = shown
                .iter()
                .map(|lock| lock.view_for(&inner, self.user, now))
                .collect();
            out.push(json!({ "locks": locks }));
            self.locks = Some(mark);
        }
        let presence = presence_message(&inner, &access, self.user, &self.session);
        if self.presence.as_ref() != Some(&presence) {
            out.push(presence.clone());
            self.presence = Some(presence);
        }
        Some(out.iter().map(Value::to_string).collect())
    }

    /// 모아 둔 메시지를 만든 뒤에 권한이 바뀌었거나 연결을 끊기로 했는지. 그러면 남은 것을 버리고
    /// 새 권한으로 다시 조회하게 한다.
    fn outdated(&mut self) -> bool {
        let stale = {
            let live = &self.state.lock().live;
            live.generation != self.generation || live.revision(self.user).count != self.revision
        };
        if stale {
            self.cursor = Some(u64::MAX);
        }
        stale
    }

    /// 새것이 있다는 알림이나 다음 확인 때를 기다린다.
    async fn wait(&mut self) {
        tokio::select! {
            _ = self.news.changed() => {}
            _ = self.tick.tick() => {}
        }
    }

    fn share(&self, presence: Presence) {
        if presence.fits() {
            let mut inner = self.state.lock();
            inner.live.share(self.user, &self.session, presence);
        }
    }
}

impl Drop for Feed {
    fn drop(&mut self) {
        let mut inner = self.state.lock();
        let key = (self.user, std::mem::take(&mut self.session));
        if let Some(held) = inner.live.sessions.get_mut(&key) {
            held.connections -= 1;
            if held.connections == 0 {
                inner.live.sessions.remove(&key);
            }
        }
        inner.live.notify();
    }
}

/// 브라우저의 `WebSocket`과 `EventSource`는 `x-demo-user` 머리글을 붙일 수 없어 질의로 사용자를
/// 받는다. 예제에서만 쓰는 방식이며 실제 시스템은 로그인한 세션으로 식별한다.
#[derive(Deserialize)]
pub struct Params {
    user: String,
    session: String,
    from: Option<u64>,
}

/// `WebSocket`에는 CORS가 적용되지 않으므로 다른 사이트의 페이지가 여는 것을 직접 막는다.
fn same_origin(headers: &HeaderMap) -> bool {
    let text = |name| headers.get(name).and_then(|value| value.to_str().ok());
    headers.get(header::ORIGIN).is_none()
        || text(header::ORIGIN)
            .and_then(|origin| origin.split_once("://"))
            .is_some_and(|(_, host)| text(header::HOST) == Some(host))
}

pub async fn socket(
    State(state): State<AppState>,
    headers: HeaderMap,
    params: Result<Query<Params>, QueryRejection>,
    upgrade: WebSocketUpgrade,
) -> ApiResult<Response> {
    if !same_origin(&headers) {
        return Err(ApiError::new(Code::AccessDenied).with_status(StatusCode::FORBIDDEN));
    }
    let Query(params) = params.map_err(|_| Code::QueryInvalid)?;
    let feed = Feed::open(state, params)?;
    Ok(upgrade
        .max_message_size(MESSAGE_LIMIT)
        .on_upgrade(move |socket| serve(socket, feed))
        .into_response())
}

async fn deliver(socket: &mut WebSocket, message: Message) -> bool {
    matches!(timeout(SEND_WAIT, socket.send(message)).await, Ok(Ok(())))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Incoming {
    presence: Presence,
}

async fn serve(mut socket: WebSocket, mut feed: Feed) {
    let mut ping = interval_at(Moment::now() + PING, PING);
    loop {
        let Some(messages) = feed.collect() else {
            return;
        };
        for message in messages {
            if feed.outdated() {
                break;
            }
            if !deliver(&mut socket, Message::text(message)).await {
                return;
            }
        }
        tokio::select! {
            () = feed.wait() => {}
            _ = ping.tick() => {
                if !deliver(&mut socket, Message::Ping(Bytes::new())).await {
                    return;
                }
            }
            received = socket.recv() => match received {
                Some(Ok(Message::Text(text))) => {
                    // 모르는 모양은 무시한다.
                    if let Ok(incoming) = serde_json::from_str::<Incoming>(&text) {
                        feed.share(incoming.presence);
                    }
                }
                Some(Ok(Message::Close(_)) | Err(_)) | None => return,
                Some(Ok(_)) => {}
            }
        }
    }
}

fn events_of(feed: Feed) -> impl Stream<Item = Result<Event, Infallible>> {
    stream::unfold(
        (feed, VecDeque::<String>::new()),
        |(mut feed, mut queue)| async move {
            loop {
                if let Some(message) = queue.pop_front() {
                    if feed.outdated() {
                        queue.clear();
                        continue;
                    }
                    return Some((Ok(Event::default().data(message)), (feed, queue)));
                }
                queue.extend(feed.collect()?);
                if queue.is_empty() {
                    feed.wait().await;
                }
            }
        },
    )
}

pub async fn events(
    State(state): State<AppState>,
    params: Result<Query<Params>, QueryRejection>,
) -> ApiResult<Response> {
    let Query(params) = params.map_err(|_| Code::QueryInvalid)?;
    let feed = Feed::open(state, params)?;
    Ok(Sse::new(events_of(feed))
        .keep_alive(KeepAlive::new().interval(PING))
        .into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PresenceRequest {
    #[serde(rename = "requestId")]
    _request_id: Value,
    session: String,
    presence: Presence,
}

/// SSE로 받는 화면이 자기 상태를 알리는 경로.
pub async fn presence(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let body = Body::read(&headers, bytes)?;
    let request_id = body.request_id.clone();
    let work = || -> ApiResult<Value> {
        let request: PresenceRequest = body.parse()?;
        let mut inner = state.lock();
        inner.access_of(user).require_read()?;
        if !valid_session(&request.session) || !request.presence.fits() {
            return Err(Code::QueryInvalid.into());
        }
        inner.live.share(user, &request.session, request.presence);
        Ok(json!({}))
    };
    work()
        .map(Json)
        .map_err(|error| error.with_request_id(&request_id))
}
