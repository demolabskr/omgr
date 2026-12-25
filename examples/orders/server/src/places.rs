//! 창고 › 구역 › 선반의 계층 자료. 표의 `loadPage`, `loadChildren`과 `loadLeaves`에 답한다.
//!
//! 계층의 판단은 `omgr-query`의 [`Tree`]와 [`Shape`]가 한다. 볼 수 없는 가지는 계산하기 전에 뺀다.

use std::collections::{BTreeMap, BTreeSet};

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::extract::rejection::BytesRejection;
use axum::http::HeaderMap;
use omgr_query::{
    Condition, Field, FieldType, Match, Open, Query, Scope, Shape, Sort, Stats, Table, Tree,
    TreePlan, TreeSort, Value as Cell,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::access::{ADMIN, User, identify};
use crate::error::{ApiResult, Body, Code};
use crate::state::AppState;

/// 한 번에 주는 행의 한도.
const MOST: usize = 1_000;
const FIELDS: [&str; 4] = ["name", "kind", "manager", "qty"];
const KIND: usize = 1;
const QTY: usize = 3;
/// 한 번에 옮기는 행의 한도.
const MOST_MOVES: usize = 200;

/// 행을 옮긴 사용자의 창고. 예제이므로 사용자마다 따로 두고 다른 사람의 화면은 바꾸지 않는다.
#[derive(Default)]
pub struct Places {
    moved: BTreeMap<User, Vec<Place>>,
}

impl Places {
    fn of(&self, user: User) -> Vec<Place> {
        self.moved
            .get(user)
            .cloned()
            .unwrap_or_else(|| places(user))
    }
}

#[derive(Clone)]
struct Place {
    key: String,
    parent: Option<String>,
    cells: [Cell; 4],
}

/// 창고 32곳. 첫 창고에는 구역이 120곳 있어 이어서 불러오기를 볼 수 있다. 마지막 창고는 관리자만 본다.
fn places(user: User) -> Vec<Place> {
    const MANAGERS: [&str; 5] = ["김하늘", "이바다", "박구름", "최나무", "정이슬"];
    const REGIONS: [&str; 4] = ["서울", "부산", "대전", "광주"];
    let mut rows = Vec::new();
    let mut push = |key: String, parent: Option<String>, name: String, kind: &str, qty: Cell| {
        let manager = MANAGERS[rows.len() % MANAGERS.len()];
        rows.push(Place {
            key,
            parent,
            cells: [
                Cell::Text(name),
                Cell::Text(kind.into()),
                Cell::Text(manager.into()),
                qty,
            ],
        });
    };
    for house in 1..=32_usize {
        if house == 32 && user != ADMIN {
            continue;
        }
        let key = format!("w{house:02}");
        let region = REGIONS[house % REGIONS.len()];
        push(
            key.clone(),
            None,
            format!("{region} {house}창고"),
            "창고",
            Cell::Null,
        );
        let zones = if house == 1 { 120 } else { house % 5 };
        for zone in 1..=zones {
            let zone_key = format!("{key}-z{zone:03}");
            push(
                zone_key.clone(),
                Some(key.clone()),
                format!("{house}창고 {zone}구역"),
                "구역",
                Cell::Null,
            );
            for shelf in 1..=(zone % 4) {
                push(
                    format!("{zone_key}-s{shelf}"),
                    Some(zone_key.clone()),
                    format!("{house}-{zone}-{shelf} 선반"),
                    "선반",
                    Cell::Number(((house * 7 + zone * 3 + shelf * 11) % 40) as f64),
                );
            }
        }
    }
    rows
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Asked {
    #[serde(default)]
    search: String,
    #[serde(default)]
    filters: BTreeMap<String, String>,
    condition: Option<Condition>,
    #[serde(default)]
    sort: Vec<Sort>,
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum PageBy {
    #[default]
    Roots,
    Children,
    Rows,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct TreeAsked {
    page: PageBy,
    depth: Option<u32>,
    #[serde(rename = "match")]
    matching: Match,
    sort: TreeSort,
    open: Option<Open>,
    #[serde(rename = "maxDepth")]
    max_depth: Option<u32>,
}

/// 한 요청에서 본 계층.
struct Forest {
    rows: Vec<Place>,
    table: Table,
    tree: Tree,
    shape: Shape,
}

impl Forest {
    fn new(state: &AppState, user: User, asked: &Asked, plan: &TreePlan) -> ApiResult<Self> {
        if user == "none" {
            return Err(Code::AccessDenied.into());
        }
        let rows = state.lock().places.of(user);
        let fields: Vec<Field> = FIELDS
            .iter()
            .enumerate()
            .map(|(at, key)| Field {
                key: (*key).into(),
                kind: if at == QTY {
                    FieldType::Number
                } else {
                    FieldType::Text
                },
                searchable: *key == "name",
                filterable: true,
                sortable: true,
                parents: BTreeMap::new(),
            })
            .collect();
        let columns = (0..FIELDS.len())
            .map(|at| rows.iter().map(|row| row.cells[at].clone()).collect())
            .collect();
        let keys = rows.iter().map(|row| row.key.clone()).collect();
        let table = Table::new(keys, columns).map_err(|_| Code::QueryInvalid)?;
        let tree = Tree::by_key(
            rows.iter().map(|row| &*row.key),
            rows.iter().map(|row| row.parent.as_deref()),
        );
        let query = Query {
            search: &asked.search,
            filters: &asked.filters,
            condition: asked.condition.as_ref(),
            sort: &asked.sort,
            calendar: None,
        };
        let shape =
            Shape::new(&table, &fields, &query, &tree, plan).map_err(|_| Code::QueryInvalid)?;
        Ok(Self {
            rows,
            table,
            tree,
            shape,
        })
    }

    fn find(&self, key: &str) -> Option<usize> {
        self.rows.iter().position(|row| row.key == key)
    }

    fn row(&self, at: usize) -> Value {
        let place = &self.rows[at];
        let mut row = json!({ "key": place.key });
        for (key, cell) in FIELDS.iter().zip(&place.cells) {
            row[key] = json!(cell);
        }
        row
    }

    /// 상위 행의 수량은 아래 선반의 합이다.
    fn node(&self, at: usize) -> Value {
        let shape = &self.shape;
        let mut node = json!({
            "parent": shape.parent(at).map(|parent| &*self.rows[parent].key),
            "children": shape.children(at).len(),
            "leaves": shape.leaves(at),
            "matched": shape.is_match(at),
        });
        if !self.tree.children(at).is_empty() {
            let numbers = shape.numbers(
                &self.table,
                &self.tree,
                (at, QTY),
                (Scope::Leaves, false),
                |_| true,
            );
            let sum = numbers.into_iter().collect::<Stats>().totals().sum;
            node["rollup"] = json!({ "qty": sum });
        }
        node
    }

    fn answer(&self, rows: &[usize], total: usize) -> Value {
        json!({
            "rows": rows.iter().map(|at| self.row(*at)).collect::<Vec<_>>(),
            "nodes": rows.iter().map(|at| self.node(*at)).collect::<Vec<_>>(),
            "total": total,
        })
    }

    /// 시작한 행 아래로 `depth`단계까지. 첫 단계는 시작한 행 자신이다.
    fn within(&self, starts: &[usize], depth: Option<u32>) -> Vec<usize> {
        let base = starts.first().map_or(0, |at| self.shape.depth(*at));
        let open = Open {
            depth: depth.map(|depth| base + depth.saturating_sub(1)),
            ..Open::default()
        };
        self.shape.visible(&self.table, &open, Some(starts))
    }
}

fn slice(rows: &[usize], skip: usize, take: usize) -> &[usize] {
    let from = skip.min(rows.len());
    &rows[from..from.saturating_add(take).min(rows.len())]
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageRequest {
    #[serde(flatten)]
    query: Asked,
    page: usize,
    page_size: usize,
    #[serde(default)]
    tree: TreeAsked,
}

pub async fn query(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let request: PageRequest = Body::read(&headers, bytes)?.parse()?;
    let (page, size) = (request.page, request.page_size);
    if page == 0 || size == 0 || size > MOST {
        return Err(Code::QueryInvalid.into());
    }
    let TreeAsked {
        page: by,
        depth,
        matching,
        sort,
        open,
        max_depth,
    } = request.tree;
    let plan = TreePlan {
        matching,
        sort,
        max_depth,
        group: None,
    };
    let forest = Forest::new(&state, user, &request.query, &plan)?;
    let skip = (page - 1).saturating_mul(size);
    let mut answer = if by == PageBy::Rows {
        let open = open.unwrap_or_default();
        let shown = forest.shape.visible(&forest.table, &open, None);
        let part = slice(&shown, skip, size);
        let mut answer = forest.answer(part, shown.len());
        for (at, row) in part.iter().enumerate() {
            answer["nodes"][at]["depth"] = forest.shape.depth(*row).into();
            answer["nodes"][at]["open"] =
                json!(forest.shape.can_open(*row).then(|| forest.shape.is_open(
                    &forest.table,
                    *row,
                    &open
                )));
        }
        answer
    } else {
        let roots = forest.shape.roots();
        let part = slice(roots, skip, size);
        forest.answer(&forest.within(part, depth), roots.len())
    };
    answer["matched"] = forest.shape.found().len().into();
    answer["page"] = page.into();
    answer["pageSize"] = size.into();
    answer["resultId"] = format!("places-{user}").into();
    answer["permissions"] = json!({ "read": true, "search": true, "sort": true, "filter": true });
    Ok(Json(answer))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChildrenRequest {
    parent_key: String,
    offset: usize,
    limit: usize,
    depth: Option<u32>,
    query: Asked,
    #[serde(default, rename = "match")]
    matching: Match,
    #[serde(default)]
    sort: TreeSort,
}

pub async fn children(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let request: ChildrenRequest = Body::read(&headers, bytes)?.parse()?;
    if request.limit == 0 || request.limit > MOST {
        return Err(Code::QueryInvalid.into());
    }
    let plan = TreePlan {
        matching: request.matching,
        sort: request.sort,
        max_depth: None,
        group: None,
    };
    let forest = Forest::new(&state, user, &request.query, &plan)?;
    // 없는 행과 볼 수 없는 행은 같은 답을 한다.
    let parent = forest.find(&request.parent_key).ok_or(Code::QueryInvalid)?;
    let children = forest.shape.children(parent);
    let part = slice(children, request.offset, request.limit);
    let rows = forest.within(part, request.depth);
    Ok(Json(forest.answer(&rows, children.len())))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LeavesRequest {
    query: Asked,
    parent_keys: Option<Vec<String>>,
    keys: Option<BTreeSet<String>>,
    #[serde(default, rename = "match")]
    matching: Match,
}

/// 고를 수 있는 맨 아래 행과 그 상위 행의 키. `keys`를 주면 그 행만, 둘 다 없으면 전체다.
pub async fn leaves(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let request: LeavesRequest = Body::read(&headers, bytes)?.parse()?;
    let plan = TreePlan {
        matching: request.matching,
        ..TreePlan::default()
    };
    let forest = Forest::new(&state, user, &request.query, &plan)?;
    let mut found = match (&request.keys, &request.parent_keys) {
        (None, Some(parents)) => parents
            .iter()
            .filter_map(|key| forest.find(key))
            .flat_map(|at| forest.shape.leaves_of(Some(at)))
            .collect(),
        _ => forest.shape.leaves_of(None),
    };
    if let Some(keys) = &request.keys {
        found.retain(|at| keys.contains(&forest.rows[*at].key));
    }
    let leaves: Vec<Value> = found
        .into_iter()
        .map(|at| {
            let mut parents = Vec::new();
            let mut above = forest.shape.parent(at);
            while let Some(parent) = above {
                parents.push(&*forest.rows[parent].key);
                above = forest.shape.parent(parent);
            }
            json!({ "key": forest.rows[at].key, "parents": parents })
        })
        .collect();
    Ok(Json(json!({ "leaves": leaves })))
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Spot {
    First,
    Last,
    Before,
    After,
}

#[derive(Deserialize, Serialize)]
struct Relocation {
    key: String,
    parent: Option<String>,
    place: Option<Spot>,
    near: Option<String>,
}

#[derive(Deserialize)]
struct MoveRequest {
    moves: Vec<Relocation>,
}

/// 옮기고 제자리로 돌리는 이동을 돌려준다. 하나라도 옮기지 못하면 까닭을 돌려주고 부른 쪽이 `rows`를 버린다.
/// 화면은 받지 않은 형제를 모르므로 되돌릴 자리는 서버가 정한다.
fn apply(rows: &mut Vec<Place>, moves: &[Relocation]) -> Result<Vec<Relocation>, &'static str> {
    const GONE: &str = "옮길 자리가 없어졌습니다. 새로 고친 뒤 다시 옮겨 주세요.";
    let mut back = Vec::with_capacity(moves.len());
    for Relocation {
        key,
        parent,
        place,
        near,
    } in moves
    {
        let find = |rows: &[Place], key: &str| rows.iter().position(|row| row.key == key);
        let from = find(rows, key).ok_or(GONE)?;
        let above = match parent {
            Some(parent) => {
                let at = find(rows, parent).ok_or(GONE)?;
                Some(rows[at].cells[KIND].clone())
            }
            None => None,
        };
        let expected = match &rows[from].cells[KIND] {
            Cell::Text(kind) if kind == "선반" => Some("구역"),
            Cell::Text(kind) if kind == "구역" => Some("창고"),
            _ => None,
        };
        let fits = match (&above, expected) {
            (Some(Cell::Text(above)), Some(expected)) => above == expected,
            (None, None) => true,
            _ => false,
        };
        if !fits {
            return Err(match expected {
                Some("구역") => "선반은 구역 아래에만 둘 수 있습니다.",
                Some(_) => "구역은 창고 아래에만 둘 수 있습니다.",
                None => "창고는 다른 곳의 아래에 둘 수 없습니다.",
            });
        }
        let ahead = rows[..from]
            .iter()
            .rfind(|other| other.parent == rows[from].parent);
        back.push(Relocation {
            key: key.clone(),
            parent: rows[from].parent.clone(),
            place: Some(if ahead.is_some() {
                Spot::After
            } else {
                Spot::First
            }),
            near: ahead.map(|other| other.key.clone()),
        });
        let mut row = rows.remove(from);
        row.parent.clone_from(parent);
        let beside = |rows: &[Place]| {
            near.as_deref()
                .and_then(|near| find(rows, near))
                .filter(|at| rows[*at].parent == *parent)
        };
        let to = match place {
            Some(Spot::Before) => beside(rows).ok_or(GONE)?,
            Some(Spot::After) => beside(rows).ok_or(GONE)? + 1,
            Some(Spot::First) => rows
                .iter()
                .position(|other| other.parent == *parent)
                .unwrap_or(rows.len()),
            // 자리를 정하지 않았으면 부모만 바뀐다. 있던 순서를 지킨다.
            None => from,
            Some(Spot::Last) => rows.len(),
        };
        rows.insert(to, row);
    }
    back.reverse();
    Ok(back)
}

/// 행을 옮긴다. 업무 규칙에 맞지 않으면 `refused`에 까닭을 담는다.
pub async fn relocate(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Result<Bytes, BytesRejection>,
) -> ApiResult<Json<Value>> {
    let user = identify(&headers)?;
    let request: MoveRequest = Body::read(&headers, bytes)?.parse()?;
    if user == "none" {
        return Err(Code::AccessDenied.into());
    }
    if request.moves.is_empty() || request.moves.len() > MOST_MOVES {
        return Err(Code::QueryInvalid.into());
    }
    let mut inner = state.lock();
    let mut rows = inner.places.of(user);
    Ok(Json(match apply(&mut rows, &request.moves) {
        Ok(undo) => {
            inner.places.moved.insert(user, rows);
            json!({ "undo": undo })
        }
        Err(reason) => json!({ "refused": reason }),
    }))
}
