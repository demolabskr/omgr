//! 브라우저 처리의 계층. 계산은 `omgr_query::Tree`가 하고 여기서는 값을 옮긴다.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use omgr_query::{
    Field, GroupHeading, Grouped, Invalid, Lines, Measure, Measured, Open, Query, Rows, Scope,
    Shape, Stats, Table, Totals, Tree, TreePlan,
};
use serde::{Deserialize, Serialize};

use super::parse;

/// 부모를 적는 세 가지 방식.
#[derive(Deserialize)]
#[serde(untagged)]
enum Given {
    /// 받은 배열에서의 순번.
    Places {
        parents: Vec<Option<usize>>,
    },
    Keys {
        keys: Vec<Option<String>>,
    },
    Paths {
        paths: Vec<String>,
        separator: String,
    },
}

pub fn read<'a>(given: &str, keys: impl Iterator<Item = &'a str>) -> Result<Tree, String> {
    let given: Given = parse(given, omgr_core::Error::option("tree"))?;
    Ok(match given {
        Given::Places { parents } => Tree::new(parents),
        Given::Keys { keys: parents } => {
            Tree::by_key(keys, parents.iter().map(|parent| parent.as_deref()))
        }
        Given::Paths { paths, separator } => Tree::by_path(&paths, &separator),
    })
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum PageBy {
    #[default]
    Roots,
    Rows,
    Children,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeRequest {
    page: u32,
    page_size: u32,
    tree: Asked,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", default)]
#[derive(Default)]
struct Asked {
    page: PageBy,
    open: Open,
    child_page_size: usize,
    /// 부모의 키마다 보고 있는 쪽. 1부터 센다.
    child_pages: HashMap<String, usize>,
    rollups: Vec<Rollup>,
    /// 묶음마다 낼 집계
    measures: Vec<Measure>,
}

#[derive(Deserialize)]
struct Rollup {
    key: String,
    scope: Scope,
    own: bool,
    /// 앱의 함수에 넘길 숫자를 그대로 달라는 뜻이다.
    #[serde(default)]
    raw: bool,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Subtotal {
    Totals(Totals),
    Numbers(Vec<f64>),
    Measured(Measured),
}

#[derive(Serialize)]
pub struct Node<'a> {
    parent: Option<&'a str>,
    depth: u32,
    children: usize,
    leaves: u32,
    /// 펼칠 수 있으면 지금 펼쳤는지, 펼칠 수 없으면 `null`이다.
    open: Option<bool>,
    matched: bool,
    /// 형제 가운데 몇 번째인지와 형제의 수.
    at: usize,
    of: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<usize>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    rollup: BTreeMap<&'a str, Subtotal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    group: Option<GroupHeading<'a>>,
}

#[derive(Serialize)]
pub struct TreePage<'a> {
    rows: Vec<usize>,
    nodes: Vec<Node<'a>>,
    /// 이 쪽보다 앞에 줄이 있는 상위 묶음
    #[serde(skip_serializing_if = "Vec::is_empty")]
    above: Vec<(usize, Node<'a>)>,
    /// 쪽을 나누는 기준의 수.
    total: usize,
    /// 조건에 맞는 모든 행의 수.
    matched: usize,
}

#[derive(Serialize)]
pub struct Opened<'a> {
    keys: Vec<&'a str>,
    depths: Vec<u32>,
    stopped: bool,
}

/// 그 부모의 하위 행 가운데 보고 있는 쪽. 자료가 줄었으면 마지막 쪽이다.
fn page_of(shape: &Shape, table: &Lines<'_, Table>, asked: &Asked, row: usize) -> usize {
    let window = asked.child_page_size.max(1);
    let last = shape.children(row).len().div_ceil(window).max(1);
    let page = asked.child_pages.get(table.key(row)).copied().unwrap_or(1);
    page.clamp(1, last)
}

/// 한 조건의 결과와 마지막으로 보인 쪽.
pub struct Branches {
    shape: Shape,
    /// 마지막 요청에서 편 행. `whole`이면 쪽을 나누기 전의 전체다.
    visible: Vec<usize>,
    whole: bool,
    page: Vec<usize>,
    paged: bool,
    grouped: Option<Grouped>,
}

impl Branches {
    pub fn new(
        table: &Table,
        fields: &[Field],
        query: &Query<'_>,
        tree: Option<&Tree>,
        plan: &TreePlan,
    ) -> Result<Option<Self>, Invalid> {
        let (shape, grouped) = match (&plan.group, tree) {
            (Some(plan), _) => {
                let (shape, grouped) = Grouped::new(table, fields, query, plan)?;
                (shape, Some(grouped))
            }
            (None, Some(tree)) => (Shape::new(table, fields, query, tree, plan)?, None),
            (None, None) => return Ok(None),
        };
        Ok(Some(Self {
            shape,
            grouped,
            visible: Vec::new(),
            whole: false,
            paged: false,
            page: Vec::new(),
        }))
    }

    /// 쪽을 편 적이 있는지. 내보내기처럼 다른 조건을 거치면 다시 펴야 한다.
    pub fn is_paged(&self) -> bool {
        self.paged
    }

    pub fn found(&self) -> Vec<usize> {
        self.shape.found()
    }

    /// 경로로 더한 행까지 결과에 든 모든 행.
    pub fn whole(&self) -> &[usize] {
        // 묶음의 줄은 고르거나 내보낼 행이 아니다.
        match &self.grouped {
            Some(grouped) => grouped.found(),
            None => self.shape.whole(),
        }
    }

    pub fn page<'a>(
        &'a mut self,
        table: &'a Table,
        fields: &[Field],
        tree: Option<&Tree>,
        request: &'a TreeRequest,
    ) -> Result<TreePage<'a>, Invalid> {
        let asked = &request.tree;
        let lines = Lines::new(table, self.grouped.as_ref());
        let shape = &self.shape;
        let size = request.page_size as usize;
        let from = (request.page.saturating_sub(1) as usize).saturating_mul(size);
        let window = asked.child_page_size.max(1);
        let page_of = |row: usize| page_of(shape, &lines, asked, row);
        self.whole = asked.page == PageBy::Rows;
        self.paged = true;
        let total;
        if self.whole {
            self.visible = shape.visible(&lines, &asked.open, None);
            total = self.visible.len();
            self.page = self.visible.iter().skip(from).take(size).copied().collect();
        } else {
            total = shape.roots().len();
            let roots: Vec<usize> = shape
                .roots()
                .iter()
                .skip(from)
                .take(size)
                .copied()
                .collect();
            self.visible =
                shape.visible_part(&lines, &asked.open, Some(&roots), |row, children| {
                    if asked.page == PageBy::Roots {
                        return children;
                    }
                    let start = (page_of(row) - 1) * window;
                    children
                        .get(start..(start + window).min(children.len()))
                        .unwrap_or(&[])
                });
            self.page.clone_from(&self.visible);
        }
        let above = match &self.grouped {
            Some(_) => self.shape.above(&self.page),
            None => Vec::new(),
        };
        let held = self.nodes(table, fields, tree, request, &above)?;
        Ok(TreePage {
            above: above.into_iter().zip(held).collect(),
            nodes: self.nodes(table, fields, tree, request, &self.page)?,
            rows: self.page.clone(),
            total,
            matched: self.shape.found().len(),
        })
    }

    /// 행마다의 계층 정보. 소계는 지금 값으로 다시 센다.
    pub fn nodes<'a>(
        &'a self,
        table: &'a Table,
        fields: &[Field],
        tree: Option<&Tree>,
        request: &'a TreeRequest,
        rows: &[usize],
    ) -> Result<Vec<Node<'a>>, Invalid> {
        let asked = &request.tree;
        let lines = Lines::new(table, self.grouped.as_ref());
        let mut subtotals = match &self.grouped {
            Some(grouped) => grouped.subtotals(table, fields, &asked.measures, rows)?,
            None => HashMap::new(),
        };
        let shape = &self.shape;
        let window = asked.child_page_size.max(1);
        let shown: BTreeSet<usize> = if asked.rollups.iter().any(|item| item.scope == Scope::Shown)
        {
            self.visible.iter().copied().collect()
        } else {
            BTreeSet::new()
        };
        let nodes = rows.iter().map(|&row| {
            let children = shape.children(row).len();
            let (at, of) = shape.place(row);
            let rollup = asked.rollups.iter().filter_map(|item| {
                let tree = tree.filter(|tree| !tree.children(row).is_empty())?;
                let field = fields.iter().position(|field| field.key == item.key)?;
                let numbers =
                    shape.numbers(table, tree, (row, field), (item.scope, item.own), |row| {
                        shown.contains(&row)
                    });
                let subtotal = if item.raw {
                    Subtotal::Numbers(numbers)
                } else {
                    Subtotal::Totals(numbers.into_iter().collect::<Stats>().totals())
                };
                Some((item.key.as_str(), subtotal))
            });
            let mut rollup: BTreeMap<&str, Subtotal> = rollup.collect();
            rollup.extend(
                subtotals
                    .remove(&row)
                    .into_iter()
                    .flatten()
                    .map(|(key, value)| (key, Subtotal::Measured(value))),
            );
            Node {
                parent: shape.parent(row).map(|parent| lines.name(parent)),
                depth: shape.depth(row),
                children,
                leaves: shape.leaves(row),
                open: shape
                    .can_open(row)
                    .then(|| shape.is_open(&lines, row, &asked.open)),
                matched: shape.is_match(row),
                at,
                of,
                page: (asked.page == PageBy::Children && children > window)
                    .then(|| page_of(shape, &lines, asked, row)),
                rollup,
                group: self
                    .grouped
                    .as_ref()
                    .and_then(|grouped| grouped.heading(table.len(), row)),
            }
        });
        Ok(nodes.collect())
    }

    /// 화면에 있는 행. 한 목록이면 구간을 잘라 준다.
    pub fn shown(&self, from: usize, size: usize) -> Vec<usize> {
        if self.whole {
            self.visible.iter().skip(from).take(size).copied().collect()
        } else {
            self.visible.clone()
        }
    }

    pub fn find(
        &self,
        table: &Table,
        keys: &BTreeSet<String>,
    ) -> Vec<(String, Option<usize>, usize)> {
        let wanted = |row: &usize| *row < table.len() && keys.contains(table.key(*row));
        let places: HashMap<usize, usize> = self
            .visible
            .iter()
            .enumerate()
            .filter(|(_, row)| wanted(row))
            .map(|(place, row)| (*row, place))
            .collect();
        let found = self.shape.whole().iter().copied().filter(wanted);
        found
            .map(|row| (table.key(row).to_owned(), places.get(&row).copied(), row))
            .collect()
    }

    pub fn leaves(&self, table: &Table, keys: Option<&BTreeSet<String>>) -> Vec<usize> {
        let Some(keys) = keys else {
            return self.shape.leaves_of(None);
        };
        let lines = Lines::new(table, self.grouped.as_ref());
        let mut found = BTreeSet::new();
        for row in (0..lines.len()).filter(|row| keys.contains(lines.name(*row))) {
            found.extend(self.shape.leaves_of(Some(row)));
        }
        found.into_iter().collect()
    }

    /// `rows`마다 그 아래에서 고른 수.
    pub fn picked(&self, table: &Table, keys: &BTreeSet<String>, rows: &[u32]) -> Vec<u32> {
        let counts = self
            .shape
            .picked(|row| row < table.len() && keys.contains(table.key(row)));
        let count = |row: &usize| counts.get(*row).copied().unwrap_or(0);
        rows.iter().map(|row| count(&(*row as usize))).collect()
    }

    pub fn open<'a>(
        &'a self,
        table: &'a Table,
        key: Option<&str>,
        levels: Option<u32>,
        limit: Option<u32>,
    ) -> Opened<'a> {
        let lines = Lines::new(table, self.grouped.as_ref());
        let start = key.and_then(|key| (0..lines.len()).find(|row| lines.name(*row) == key));
        let limit = limit.map_or(usize::MAX, |limit| limit as usize);
        let (rows, stopped) = self.shape.open_within(start, levels, limit);
        Opened {
            depths: rows.iter().map(|row| self.shape.depth(*row)).collect(),
            keys: rows.into_iter().map(|row| lines.name(row)).collect(),
            stopped,
        }
    }
}
