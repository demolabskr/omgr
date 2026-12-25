//! 저장한 보기. 메모리에만 두며 읽을 때와 저장할 때 지금 권한과 그룹 구성원인지 확인한다.

use std::collections::{BTreeMap, BTreeSet};

use axum::Json;
use axum::body::Bytes;
use axum::extract::rejection::{BytesRejection, QueryRejection};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::access::{ADMIN, Access, User, identify};
use crate::audit::{self, Note, Outcome, outcome_of};
use crate::error::{ApiError, Body, Code};
use crate::orders::{Column, holds_word};
use crate::state::{AppState, Inner};

/// 설정 하나의 상한(직렬화한 바이트).
const SETTINGS_LIMIT: usize = 64 * 1024;
/// 설정에 이름과 그룹을 더한 요청 본문의 상한.
pub const VIEW_BODY_LIMIT: usize = SETTINGS_LIMIT + 8 * 1024;
/// 한 사용자가 만들 수 있는 보기의 수.
const OWNED_LIMIT: usize = 100;
const NAME_LIMIT: usize = 60;
const MENU_LIMIT: usize = 64;
pub const GROUPS: [&str; 2] = ["team-a", "team-b"];

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Scope {
    Private,
    Group,
    Public,
    Common,
}

struct View {
    id: String,
    menu: String,
    owner: User,
    name: String,
    scope: Scope,
    groups: BTreeSet<String>,
    settings: Value,
    /// 고칠 때마다 올라간다. 읽은 뒤에 바뀌었는지 확인한다.
    revision: u64,
}

pub struct Views {
    items: Vec<View>,
    /// 사용자와 메뉴별 개인 기본 보기
    defaults: BTreeMap<(User, String), String>,
    /// 메뉴별 공통 기본값
    common_defaults: BTreeMap<String, String>,
    pub members: BTreeMap<User, BTreeSet<String>>,
}

impl Default for Views {
    fn default() -> Self {
        let members = [
            ("kim", "team-a"),
            ("lee", "team-a"),
            ("park", "team-b"),
            ("choi", "team-a"),
        ]
        .into_iter()
        .map(|(user, group)| (user, BTreeSet::from([group.to_owned()])))
        .collect();
        Self {
            items: Vec::new(),
            defaults: BTreeMap::new(),
            common_defaults: BTreeMap::new(),
            members,
        }
    }
}

impl Views {
    fn member(&self, user: User, group: &str) -> bool {
        self.members
            .get(user)
            .is_some_and(|groups| groups.contains(group))
    }

    /// 그룹 보기는 만든 사람도 지금 구성원이어야 한다.
    fn visible(&self, view: &View, user: User) -> bool {
        match view.scope {
            Scope::Private => view.owner == user,
            Scope::Group => view.groups.iter().any(|group| self.member(user, group)),
            Scope::Public | Scope::Common => true,
        }
    }

    /// 여럿이 쓰는 보기를 고치거나 지우면 다른 사람의 화면이 바뀌므로 `share`가 있어야 한다.
    fn editable(&self, view: &View, user: User, share: bool) -> bool {
        self.visible(view, user)
            && (share || view.scope == Scope::Private)
            && match view.scope {
                Scope::Private | Scope::Group => view.owner == user,
                Scope::Public => view.owner == user && user == ADMIN,
                Scope::Common => user == ADMIN,
            }
    }

    /// 없는 보기와 볼 수 없는 보기는 같은 답을 한다.
    fn find(&self, menu: &str, id: &str, user: User) -> Result<&View, ViewError> {
        self.items
            .iter()
            .find(|view| view.id == id && view.menu == menu && self.visible(view, user))
            .ok_or_else(|| Code::AccessDenied.into())
    }

    fn info(&self, view: &View, user: User, share: bool) -> Value {
        let mut info = json!({
            "id": view.id,
            "name": view.name,
            "scope": view.scope,
            "owner": view.owner,
            "editable": self.editable(view, user, share),
            "revision": view.revision,
        });
        if view.scope == Scope::Group {
            info["groups"] = json!(view.groups);
        }
        info
    }

    /// 지금 읽을 수 있는 개인 기본 보기, 없으면 공통 기본값.
    fn default_of(&self, user: User, menu: &str) -> Option<&String> {
        let personal = self.defaults.get(&(user, menu.to_owned()));
        [personal, self.common_defaults.get(menu)]
            .into_iter()
            .flatten()
            .find(|id| self.find(menu, id, user).is_ok())
    }

    /// 공통 보기만 공통 기본값이 된다. `None`이면 지정을 푼다.
    pub fn set_common_default(&mut self, menu: &str, id: Option<String>) -> bool {
        match id {
            None => {
                self.common_defaults.remove(menu);
                true
            }
            Some(id) => {
                let known = self
                    .items
                    .iter()
                    .any(|view| view.id == id && view.menu == menu && view.scope == Scope::Common);
                if known {
                    self.common_defaults.insert(menu.to_owned(), id);
                }
                known
            }
        }
    }
}

/// 보기에만 있는 거절. 나머지는 공통 오류 응답을 쓴다.
pub enum ViewError {
    Api(Box<ApiError>),
    Refused(StatusCode, &'static str),
}

impl From<ApiError> for ViewError {
    fn from(error: ApiError) -> Self {
        Self::Api(Box::new(error))
    }
}

impl From<Code> for ViewError {
    fn from(code: Code) -> Self {
        ApiError::new(code).into()
    }
}

impl IntoResponse for ViewError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Refused(status, code) => {
                (status, Json(json!({ "code": code, "requestId": null }))).into_response()
            }
        }
    }
}

type ViewResult = Result<Json<Value>, ViewError>;

const CONFLICT: ViewError = ViewError::Refused(StatusCode::CONFLICT, "CONFLICT");

#[derive(Deserialize)]
pub struct Target {
    menu: String,
    id: Option<String>,
}

fn check_menu(menu: &str) -> Result<(), ViewError> {
    if menu.is_empty() || menu.chars().count() > MENU_LIMIT {
        return Err(Code::QueryInvalid.into());
    }
    Ok(())
}

/// 요청자를 확인한다. 목록을 볼 수 없는 사용자는 보기도 쓸 수 없다.
fn enter(inner: &Inner, user: User) -> Result<(), ViewError> {
    inner.access_of(user).require_read()?;
    Ok(())
}

/// `id`가 있으면 보기 하나와 설정, 없으면 목록이다.
pub async fn read(
    State(state): State<AppState>,
    headers: HeaderMap,
    target: Result<Query<Target>, QueryRejection>,
) -> ViewResult {
    let user = identify(&headers)?;
    let Query(Target { menu, id }) = target.map_err(|_| Code::QueryInvalid)?;
    check_menu(&menu)?;
    let mut inner = state.lock();
    if let Some(id) = id {
        let answer = open(&inner, user, &menu, &id);
        note(&mut inner, user, audit::Action::ViewApply, &answer);
        return answer.map(Json);
    }
    enter(&inner, user)?;
    let views = &inner.views;
    let share = inner.access_of(user).permissions.share;
    let listed: Vec<Value> = views
        .items
        .iter()
        .filter(|view| view.menu == menu && views.visible(view, user))
        .map(|view| views.info(view, user, share))
        .collect();
    Ok(Json(
        json!({ "views": listed, "defaultId": views.default_of(user, &menu) }),
    ))
}

/// 보기 하나와 받는 사람이 볼 수 있는 설정.
fn open(inner: &Inner, user: User, menu: &str, id: &str) -> Result<Value, ViewError> {
    enter(inner, user)?;
    let access = inner.access_of(user);
    let views = &inner.views;
    let view = views.find(menu, id, user)?;
    let hidden: Vec<&str> = access.hidden_keys().collect();
    let mut settings = view.settings.clone();
    // 남이 만든 조건의 값은 가린 열의 원문일 수 있다. 자기가 넣은 값은 돌려준다.
    let theirs = view.owner != user;
    let masked = if theirs {
        access.masked_keys()
    } else {
        Vec::new()
    };
    let searched = theirs && searches_secret(inner, &access, &settings);
    let blocked = hide_columns(&mut settings, &hidden, &masked, searched);
    Ok(json!({
        "view": views.info(view, user, access.permissions.share), "settings": settings, "blocked": blocked,
    }))
}

/// 열을 적지 않은 검색어가 받는 사람이 볼 수 없는 값인지 본다.
fn searches_secret(inner: &Inner, access: &Access, settings: &Value) -> bool {
    let secret: Vec<Column> = Column::ALL
        .into_iter()
        .filter(|column| !access.can_see(*column) || access.masked.contains(column))
        .collect();
    settings
        .pointer("/query/search")
        .and_then(Value::as_str)
        .is_some_and(|text| holds_word(inner.originals(), &secret, text))
}

/// 보기 요청의 결과를 감사 기록에 남긴다.
fn note(inner: &mut Inner, user: User, action: audit::Action, answer: &Result<Value, ViewError>) {
    let (result, code, scope) = match answer {
        Ok(value) => {
            let scope = value.pointer("/view/scope").or_else(|| value.get("scope"));
            (
                Outcome::Done,
                None,
                scope.and_then(Value::as_str).map(str::to_owned),
            )
        }
        Err(ViewError::Api(error)) => (outcome_of(error.code()), Some(error.code().name()), None),
        Err(ViewError::Refused(_, code)) => (Outcome::Failed, Some((*code).to_owned()), None),
    };
    let note = Note {
        code,
        scope,
        ..Note::default()
    };
    audit::record(inner, user, action, result, note);
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Action {
    #[default]
    Save,
    Default,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PostRequest {
    menu: String,
    #[serde(default)]
    action: Action,
    /// 새 보기이거나 기본 보기를 풀 때는 `null`이다.
    id: Option<String>,
    name: Option<String>,
    scope: Option<Scope>,
    #[serde(default)]
    groups: BTreeSet<String>,
    settings: Option<Value>,
    revision: Option<u64>,
}

pub async fn save(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ViewResult {
    let user = identify(&headers)?;
    let request: PostRequest = Body::read(&headers, bytes)?.parse()?;
    check_menu(&request.menu)?;
    let mut inner = state.lock();
    match request.action {
        Action::Save => {
            let answer = enter(&inner, user).and_then(|()| store(&mut inner, user, request));
            note(&mut inner, user, audit::Action::ViewSave, &answer);
            answer.map(Json)
        }
        Action::Default => {
            enter(&inner, user)?;
            set_default(&mut inner.views, user, request)
        }
    }
}

fn set_default(views: &mut Views, user: User, request: PostRequest) -> ViewResult {
    let key = (user, request.menu);
    match request.id {
        Some(id) => {
            views.find(&key.1, &id, user)?;
            views.defaults.insert(key, id);
        }
        None => {
            views.defaults.remove(&key);
        }
    }
    Ok(Json(json!({})))
}

fn names_hidden(value: &Value, hidden: &[&str]) -> bool {
    match value {
        Value::Array(items) => items.iter().any(|item| names_hidden(item, hidden)),
        Value::Object(map) => {
            map.get("key")
                .and_then(Value::as_str)
                .is_some_and(|key| hidden.contains(&key))
                || map.iter().any(|(name, item)| {
                    hidden.contains(&name.as_str()) || names_hidden(item, hidden)
                })
        }
        _ => false,
    }
}

fn drop_hidden(value: &mut Value, hidden: &[&str]) {
    let named = |item: &Value| {
        item.as_str()
            .or_else(|| item.get("key").and_then(Value::as_str))
            .is_some_and(|key| hidden.contains(&key))
    };
    match value {
        Value::Array(items) => {
            items.retain(|item| !named(item));
            items.iter_mut().for_each(|item| drop_hidden(item, hidden));
        }
        Value::Object(map) => {
            // 차트의 축처럼 열 하나를 가리키는 값도 통째로 뺀다.
            map.retain(|name, item| {
                !hidden.contains(&name.as_str()) && !(item.is_object() && named(item))
            });
            map.values_mut().for_each(|item| drop_hidden(item, hidden));
        }
        _ => {}
    }
}

/// 받는 사람이 볼 수 없는 열의 이름과 조건값을 뺀다. 가린 열은 조건값만 뺀다.
/// 조건을 뺐으면 참이고, 받은 쪽은 조회를 멈춰야 한다. `searched`는 검색어가 볼 수 없는 값인지다.
fn hide_columns(settings: &mut Value, hidden: &[&str], masked: &[&str], searched: bool) -> bool {
    let blocked = searched
        || settings
            .get("query")
            .is_some_and(|query| names_hidden(query, hidden) || names_hidden(query, masked));
    if let Some(map) = settings.as_object_mut()
        && blocked
    {
        // 남은 조건도 함께 뺀다. 무엇을 뺐는지 짐작할 수 없게 한다.
        map.remove("query");
    }
    drop_hidden(settings, hidden);
    blocked
}

/// 공유하는 보기에는 고정한 행의 키를 남기지 않는다. 키에는 자료의 값이 들 수 있다.
fn strip_row_keys(settings: &mut Value) {
    if let Some(rows) = settings
        .pointer_mut("/pins/rows")
        .and_then(Value::as_object_mut)
    {
        rows.remove("top");
        rows.remove("bottom");
    }
}

fn store(inner: &mut Inner, user: User, request: PostRequest) -> Result<Value, ViewError> {
    let PostRequest {
        menu,
        id,
        name,
        scope,
        mut groups,
        settings,
        revision,
        ..
    } = request;
    let (Some(name), Some(scope), Some(mut settings)) = (name, scope, settings) else {
        return Err(Code::QueryInvalid.into());
    };
    let name = name.trim().to_owned();
    if name.is_empty() || name.chars().count() > NAME_LIMIT {
        return Err(Code::QueryInvalid.into());
    }
    if !settings.get("version").is_some_and(Value::is_u64) {
        return Err(Code::QueryInvalid.into());
    }
    if serde_json::to_vec(&settings).map_or(true, |bytes| bytes.len() > SETTINGS_LIMIT) {
        return Err(ViewError::Refused(
            StatusCode::PAYLOAD_TOO_LARGE,
            "VIEW_TOO_LARGE",
        ));
    }
    if scope != Scope::Group {
        groups.clear();
    } else if groups.is_empty() || !groups.iter().all(|group| GROUPS.contains(&group.as_str())) {
        return Err(Code::QueryInvalid.into());
    }
    let share = inner.access_of(user).permissions.share;
    if scope != Scope::Private && !share {
        return Err(Code::AccessDenied.into());
    }
    let views = &inner.views;
    // 구성원이 아닌 그룹에는 공유할 수 없고, 공개와 공통은 관리자만 게시한다.
    if !groups.iter().all(|group| views.member(user, group))
        || (matches!(scope, Scope::Public | Scope::Common) && user != ADMIN)
    {
        return Err(Code::AccessDenied.into());
    }
    let existing = match &id {
        Some(id) => {
            let view = views.find(&menu, id, user)?;
            if !views.editable(view, user, share) {
                return Err(Code::AccessDenied.into());
            }
            if revision != Some(view.revision) {
                return Err(CONFLICT);
            }
            Some((view.owner, view.revision))
        }
        None => {
            if views.items.iter().filter(|view| view.owner == user).count() >= OWNED_LIMIT {
                return Err(ViewError::Refused(StatusCode::CONFLICT, "VIEW_LIMIT"));
            }
            None
        }
    };
    let owner = existing.map_or(user, |(owner, _)| owner);
    let taken = views.items.iter().any(|view| {
        view.menu == menu
            && view.scope == scope
            && view.name == name
            && Some(&view.id) != id.as_ref()
            && match scope {
                Scope::Private => view.owner == owner,
                Scope::Group => !view.groups.is_disjoint(&groups),
                Scope::Public | Scope::Common => true,
            }
    });
    if taken {
        return Err(ViewError::Refused(StatusCode::CONFLICT, "VIEW_NAME_TAKEN"));
    }
    if scope != Scope::Private {
        strip_row_keys(&mut settings);
    }
    let view = View {
        id: id.unwrap_or_else(|| inner.next_id("v").1),
        menu,
        owner,
        name,
        scope,
        groups,
        settings,
        revision: existing.map_or(1, |(_, revision)| revision + 1),
    };
    let info = inner.views.info(&view, user, share);
    match inner
        .views
        .items
        .iter_mut()
        .find(|other| other.id == view.id)
    {
        Some(other) => *other = view,
        None => inner.views.items.push(view),
    }
    Ok(info)
}

pub async fn remove(
    State(state): State<AppState>,
    headers: HeaderMap,
    target: Result<Query<Target>, QueryRejection>,
) -> ViewResult {
    let user = identify(&headers)?;
    let Query(Target { menu, id }) = target.map_err(|_| Code::QueryInvalid)?;
    check_menu(&menu)?;
    let id = id.ok_or(Code::QueryInvalid)?;
    let mut inner = state.lock();
    let answer = delete(&mut inner, user, &menu, &id);
    note(&mut inner, user, audit::Action::ViewRemove, &answer);
    answer.map(|_| Json(json!({})))
}

/// 지운 보기의 공유 범위를 돌려준다.
fn delete(inner: &mut Inner, user: User, menu: &str, id: &str) -> Result<Value, ViewError> {
    enter(inner, user)?;
    let share = inner.access_of(user).permissions.share;
    let views = &mut inner.views;
    let view = views.find(menu, id, user)?;
    if !views.editable(view, user, share) {
        return Err(Code::AccessDenied.into());
    }
    let gone = json!({ "scope": view.scope });
    views.items.retain(|view| view.id != id);
    views.defaults.retain(|_, other| *other != id);
    views.common_defaults.retain(|_, other| *other != id);
    Ok(gone)
}
