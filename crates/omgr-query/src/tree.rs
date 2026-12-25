//! 계층 자료의 해석, 검색 경로, 형제 정렬, 펼침과 소계.
//!
//! 규약은 `docs/tree.md`다. 깊은 자료에서도 멈추지 않도록 되부름을 쓰지 않는다.

use std::collections::{BTreeSet, HashMap};

use serde::{Deserialize, Serialize};

use crate::run::{Query, Rows, run};
use crate::{Calendar, Field, GroupBy, Groups, Invalid, Sort, ValueRef};

/// 행의 순번으로 적은 부모와 자식 관계.
#[derive(Clone, Debug, Default)]
pub struct Tree {
    parents: Vec<Option<usize>>,
    children: Vec<Vec<usize>>,
    broken: usize,
}

impl Tree {
    /// 서로를 부모로 가리키는 행과 없는 행을 가리키는 행은 최상위에 둔다.
    pub fn new(mut parents: Vec<Option<usize>>) -> Self {
        let count = parents.len();
        let mut broken = 0;
        for parent in &mut parents {
            if parent.is_some_and(|parent| parent >= count) {
                *parent = None;
                broken += 1;
            }
        }
        for row in circles(&parents) {
            parents[row] = None;
            broken += 1;
        }
        let mut children = vec![Vec::new(); count];
        for (row, parent) in parents.iter().enumerate() {
            if let Some(parent) = parent {
                children[*parent].push(row);
            }
        }
        Self {
            parents,
            children,
            broken,
        }
    }

    /// 부모의 키로 잇는다. 빈 글자는 부모가 없다는 뜻이다.
    pub fn by_key<'a, 'b>(
        keys: impl Iterator<Item = &'a str>,
        parents: impl Iterator<Item = Option<&'b str>>,
    ) -> Self {
        let places: HashMap<&str, usize> = keys.enumerate().map(|(row, key)| (key, row)).collect();
        Self::new(
            parents
                .map(|parent| {
                    let key = parent.filter(|key| !key.is_empty())?;
                    Some(places.get(key).copied().unwrap_or(usize::MAX))
                })
                .collect(),
        )
    }

    /// 자기까지의 경로로 잇는다. 중간 경로가 없으면 있는 것 가운데 가장 가까운 상위 행에 붙인다.
    pub fn by_path(paths: &[String], separator: &str) -> Self {
        let mut places: HashMap<&str, usize> = HashMap::new();
        for (row, path) in paths.iter().enumerate() {
            places.entry(path).or_insert(row);
        }
        let parents = paths.iter().map(|path| {
            let mut rest = path.as_str();
            while let Some((above, _)) = rest.rsplit_once(separator) {
                if let Some(row) = places.get(above) {
                    return Some(*row);
                }
                rest = above;
            }
            None
        });
        Self::new(parents.collect())
    }

    /// 부모를 찾지 못해 최상위에 둔 행의 수.
    pub fn broken(&self) -> usize {
        self.broken
    }

    pub fn parent(&self, row: usize) -> Option<usize> {
        self.parents.get(row).copied().flatten()
    }

    /// 받은 순서의 직속 하위 행.
    pub fn children(&self, row: usize) -> &[usize] {
        self.children.get(row).map_or(&[], Vec::as_slice)
    }

    /// 자기를 뺀 모든 하위 행.
    pub fn below(&self, row: usize) -> Vec<usize> {
        let mut found: Vec<usize> = self.children(row).to_vec();
        let mut at = 0;
        while let Some(next) = found.get(at) {
            found.extend_from_slice(self.children(*next));
            at += 1;
        }
        found
    }

    /// 고른 행끼리의 단계. 고르지 않은 상위 행은 건너뛴다. 최상위가 0이다.
    pub fn levels(&self, rows: &[usize]) -> Vec<u32> {
        let mut known: HashMap<usize, u32> = HashMap::with_capacity(rows.len());
        let chosen: BTreeSet<usize> = rows.iter().copied().collect();
        rows.iter()
            .map(|&row| {
                let mut chain = vec![row];
                let mut above = self.parent(row);
                let mut base = 0;
                while let Some(parent) = above {
                    if let Some(level) = known.get(&parent) {
                        base = level + 1;
                        break;
                    }
                    if chosen.contains(&parent) {
                        chain.push(parent);
                    }
                    above = self.parent(parent);
                }
                for (step, member) in chain.iter().rev().enumerate() {
                    known.insert(*member, base + u32::try_from(step).unwrap_or(u32::MAX));
                }
                known.get(&row).copied().unwrap_or(0)
            })
            .collect()
    }
}

/// 자기에게 되돌아오는 고리에 든 행.
fn circles(parents: &[Option<usize>]) -> Vec<usize> {
    // 0은 아직, 1은 지금 올라가는 길, 2는 확인한 행이다.
    let mut marks = vec![0_u8; parents.len()];
    let mut found = Vec::new();
    for start in 0..parents.len() {
        let mut path = Vec::new();
        let mut next = Some(start);
        while let Some(row) = next.filter(|row| marks[*row] == 0) {
            marks[row] = 1;
            path.push(row);
            next = parents[row];
        }
        if let Some(row) = next.filter(|row| marks[*row] == 1) {
            let from = path.iter().position(|step| *step == row).unwrap_or(0);
            found.extend_from_slice(&path[from..]);
        }
        for row in path {
            marks[row] = 2;
        }
    }
    found
}

/// 검색에 일치한 행과 함께 보일 행.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Match {
    /// 최상위까지의 경로.
    #[default]
    Path,
    /// 일치한 행만.
    Only,
    /// 경로와 모든 하위 행.
    Subtree,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TreeOrder {
    /// 같은 부모 아래에서.
    Siblings,
    /// 최상위 행만.
    Roots,
    /// 최상위 행을 뺀 나머지만.
    Children,
    /// 계층을 풀어 한 목록으로.
    Flat,
    /// 받은 순서.
    Given,
}

/// 배열이면 단계마다의 정렬이다. 조회 조건에 정렬이 있으면 그것을 형제 행에 쓴다.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(untagged)]
pub enum TreeSort {
    Named(TreeOrder),
    Levels(Vec<Vec<Sort>>),
}

impl Default for TreeSort {
    fn default() -> Self {
        Self::Named(TreeOrder::Siblings)
    }
}

/// 값으로 묶은 계층. 있으면 자료의 부모 관계를 쓰지 않는다.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct GroupPlan {
    pub by: Vec<GroupBy>,
    #[serde(default)]
    pub calendar: Calendar,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TreePlan {
    pub group: Option<GroupPlan>,
    #[serde(rename = "match")]
    pub matching: Match,
    pub sort: TreeSort,
    /// 보일 단계 수. 없으면 끝까지다.
    pub max_depth: Option<u32>,
}

/// 펼친 행. `depth`단계까지 펼치되 `except`의 행은 반대다. `depth`가 없으면 모두 펼친다.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Open {
    pub depth: Option<u32>,
    #[serde(default)]
    pub except: BTreeSet<String>,
}

impl Default for Open {
    fn default() -> Self {
        Self {
            depth: Some(0),
            except: BTreeSet::new(),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    #[default]
    Descendants,
    Children,
    Leaves,
    Shown,
    Matched,
}

/// 한 조건의 결과. 순번은 모두 자료에서의 행 순번이다.
#[derive(Clone, Debug)]
pub struct Shape {
    parents: Vec<Option<usize>>,
    children: Vec<Vec<usize>>,
    roots: Vec<usize>,
    depths: Vec<u32>,
    matched: Vec<bool>,
    leaves: Vec<u32>,
    /// 형제 가운데 몇 번째인지. 0부터 센다.
    places: Vec<usize>,
    /// 보일 수 있는 모든 행. 다 펼쳤을 때의 순서다.
    order: Vec<usize>,
    max_depth: Option<u32>,
}

impl Shape {
    pub fn new(
        rows: &impl Rows,
        fields: &[Field],
        query: &Query<'_>,
        tree: &Tree,
        plan: &TreePlan,
    ) -> Result<Self, Invalid> {
        let flat = plan.sort == TreeSort::Named(TreeOrder::Flat);
        let found = run(
            rows,
            fields,
            &Query {
                sort: if flat { query.sort } else { &[] },
                ..*query
            },
        )?;
        let count = rows.len();
        let mut matched = vec![false; count];
        for row in &found {
            matched[*row] = true;
        }
        if flat {
            return Ok(Self::finish(
                vec![None; count],
                vec![Vec::new(); count],
                found,
                matched,
                plan.max_depth,
            ));
        }
        let kept = kept(tree, &found, &matched, plan.matching);
        let mut parents = vec![None; count];
        let mut children = vec![Vec::new(); count];
        let mut roots = Vec::new();
        for row in (0..count).filter(|row| kept[*row]) {
            let mut above = tree.parent(row);
            while let Some(parent) = above.filter(|parent| !kept[*parent]) {
                above = tree.parent(parent);
            }
            parents[row] = above;
            match above {
                Some(parent) => children[parent].push(row),
                None => roots.push(row),
            }
        }
        let mut shape = Self::finish(parents, children, roots, matched, plan.max_depth);
        if shape.sort(rows, fields, query, &plan.sort)? {
            shape.order = shape.walk(|_| true);
            shape.number();
        }
        Ok(shape)
    }

    /// 원본 `count`행 뒤에 묶음을 차례로 붙인 결과. 묶음의 순번은 `count`부터다.
    pub fn grouped(count: usize, found: &[usize], groups: &Groups) -> Self {
        let line = |group: &usize| count + group;
        let size = count + groups.list.len();
        let (mut parents, mut children) = (vec![None; size], vec![Vec::new(); size]);
        for (at, group) in groups.list.iter().enumerate() {
            parents[count + at] = group.parent.map(|parent| line(&parent));
            children[count + at] = if group.children.is_empty() {
                for row in &group.members {
                    parents[*row] = Some(count + at);
                }
                group.members.clone()
            } else {
                group.children.iter().map(line).collect()
            };
        }
        let mut matched = vec![false; size];
        for row in found {
            matched[*row] = true;
        }
        let roots = if groups.list.is_empty() {
            found.to_vec()
        } else {
            groups.roots.iter().map(line).collect()
        };
        Self::finish(parents, children, roots, matched, None)
    }

    fn finish(
        parents: Vec<Option<usize>>,
        children: Vec<Vec<usize>>,
        roots: Vec<usize>,
        matched: Vec<bool>,
        max_depth: Option<u32>,
    ) -> Self {
        let count = parents.len();
        let mut shape = Self {
            parents,
            children,
            roots,
            depths: vec![0; count],
            matched,
            leaves: vec![0; count],
            places: vec![0; count],
            order: Vec::new(),
            max_depth,
        };
        shape.order = shape.walk(|_| true);
        shape.number();
        for &row in &shape.order {
            if let Some(parent) = shape.parents[row] {
                shape.depths[row] = shape.depths[parent] + 1;
            }
        }
        for &row in shape.order.iter().rev() {
            if shape.children[row].is_empty() {
                shape.leaves[row] = 1;
            }
            if let Some(parent) = shape.parents[row] {
                shape.leaves[parent] += shape.leaves[row];
            }
        }
        shape
    }

    fn number(&mut self) {
        for siblings in self.children.iter().chain([&self.roots]) {
            for (place, row) in siblings.iter().enumerate() {
                self.places[*row] = place;
            }
        }
    }

    /// 받은 순서에서 바꾼 것이 있으면 `true`다.
    fn sort(
        &mut self,
        rows: &impl Rows,
        fields: &[Field],
        query: &Query<'_>,
        sort: &TreeSort,
    ) -> Result<bool, Invalid> {
        let ranks = |sort: &[Sort]| -> Result<Option<Vec<usize>>, Invalid> {
            if sort.is_empty() {
                return Ok(None);
            }
            let everything = Query {
                search: "",
                filters: &Default::default(),
                condition: None,
                sort,
                calendar: None,
            };
            let mut ranks = vec![0; rows.len()];
            for (rank, row) in run(rows, fields, &everything)?.into_iter().enumerate() {
                ranks[row] = rank;
            }
            Ok(Some(ranks))
        };
        let asked = ranks(query.sort)?;
        // 최상위의 순서와 그 아래 단계마다의 순서. 마지막 것이 나머지 단계에 쓰인다.
        let levels: Vec<Option<Vec<usize>>> = match sort {
            TreeSort::Named(TreeOrder::Given | TreeOrder::Flat) => return Ok(false),
            TreeSort::Named(TreeOrder::Roots) => vec![asked, None],
            TreeSort::Named(TreeOrder::Children) => vec![None, asked],
            TreeSort::Levels(levels) if query.sort.is_empty() => {
                let mut levels = levels
                    .iter()
                    .map(|sort| ranks(sort))
                    .collect::<Result<Vec<_>, _>>()?;
                levels.push(None);
                levels
            }
            TreeSort::Named(TreeOrder::Siblings) | TreeSort::Levels(_) => vec![asked],
        };
        let at = |level: usize| {
            levels
                .get(level.min(levels.len() - 1))
                .and_then(Option::as_ref)
        };
        if let Some(ranks) = at(0) {
            self.roots.sort_unstable_by_key(|row| ranks[*row]);
        }
        for (row, children) in self.children.iter_mut().enumerate() {
            if let Some(ranks) = at(self.depths[row] as usize + 1) {
                children.sort_unstable_by_key(|row| ranks[*row]);
            }
        }
        Ok(levels.iter().any(Option::is_some))
    }

    /// `enter`가 참인 행의 아래로 들어가며 모은다.
    fn walk(&self, enter: impl Fn(usize) -> bool) -> Vec<usize> {
        self.walk_from(&self.roots, |row| enter(row).then(|| self.children(row)))
    }

    fn walk_from<'a>(
        &'a self,
        starts: &[usize],
        below: impl Fn(usize) -> Option<&'a [usize]>,
    ) -> Vec<usize> {
        let mut found = Vec::new();
        let mut waiting: Vec<usize> = starts.iter().rev().copied().collect();
        while let Some(row) = waiting.pop() {
            found.push(row);
            if let Some(children) = below(row) {
                waiting.extend(children.iter().rev());
            }
        }
        found
    }

    pub fn roots(&self) -> &[usize] {
        &self.roots
    }

    pub fn children(&self, row: usize) -> &[usize] {
        self.children.get(row).map_or(&[], Vec::as_slice)
    }

    /// 첫 줄의 상위 줄. 바깥의 것이 먼저다. 앞에서 이어지는 줄이므로 `lines`에는 없다.
    pub fn above(&self, lines: &[usize]) -> Vec<usize> {
        let mut found: Vec<usize> =
            std::iter::successors(lines.first().and_then(|line| self.parent(*line)), |line| {
                self.parent(*line)
            })
            .collect();
        found.reverse();
        found
    }

    pub fn parent(&self, row: usize) -> Option<usize> {
        self.parents.get(row).copied().flatten()
    }

    /// 형제 가운데 몇 번째인지와 형제의 수. 순번은 0부터 센다.
    pub fn place(&self, row: usize) -> (usize, usize) {
        let siblings = self
            .parent(row)
            .map_or(self.roots.len(), |parent| self.children(parent).len());
        (self.places.get(row).copied().unwrap_or(0), siblings)
    }

    /// 최상위가 0이다.
    pub fn depth(&self, row: usize) -> u32 {
        self.depths.get(row).copied().unwrap_or(0)
    }

    /// 경로를 보이려고 더한 행이면 `false`다.
    pub fn is_match(&self, row: usize) -> bool {
        self.matched.get(row).copied().unwrap_or(false)
    }

    /// 맨 아래 행의 수. 자기가 맨 아래면 1이다.
    pub fn leaves(&self, row: usize) -> u32 {
        self.leaves.get(row).copied().unwrap_or(0)
    }

    /// 조건에 맞는 행을 보이는 순서로 준다. 접힌 행도 들어 있고 경로로 더한 행은 없다.
    pub fn found(&self) -> Vec<usize> {
        let matched = |row: &usize| self.matched[*row];
        self.order.iter().copied().filter(matched).collect()
    }

    /// 결과에 든 모든 행. 경로로 더한 행과 접힌 행도 있다. 사용자가 직접 고른 행을 찾을 때 쓴다.
    pub fn whole(&self) -> &[usize] {
        &self.order
    }

    /// 펼칠 수 있는 행인지. 정한 단계에서는 하위 행이 있어도 펼치지 않는다.
    pub fn can_open(&self, row: usize) -> bool {
        !self.children(row).is_empty()
            && self.max_depth.is_none_or(|most| self.depth(row) + 1 < most)
    }

    pub fn is_open(&self, rows: &impl Rows, row: usize, open: &Open) -> bool {
        self.can_open(row)
            && (open.depth.is_none_or(|depth| self.depth(row) < depth)
                != (!open.except.is_empty() && open.except.contains(rows.key(row))))
    }

    /// 펼침에 따라 보이는 행. `starts`가 없으면 최상위 모두에서 시작한다.
    pub fn visible(&self, rows: &impl Rows, open: &Open, starts: Option<&[usize]>) -> Vec<usize> {
        self.visible_part(rows, open, starts, |_, children| children)
    }

    /// `part`는 부모마다 하위 행 가운데 지금 보일 구간을 고른다.
    pub fn visible_part<'a>(
        &'a self,
        rows: &impl Rows,
        open: &Open,
        starts: Option<&[usize]>,
        part: impl Fn(usize, &'a [usize]) -> &'a [usize],
    ) -> Vec<usize> {
        self.walk_from(starts.unwrap_or(&self.roots), |row| {
            self.is_open(rows, row, open)
                .then(|| part(row, self.children(row)))
        })
    }

    /// `start` 아래를 위에서부터 `levels`단계까지, 하위 행이 `limit`건을 넘기 전까지 펼친다.
    /// 펼칠 행과 한도 때문에 멈췄는지를 돌려준다.
    pub fn open_within(
        &self,
        start: Option<usize>,
        levels: Option<u32>,
        limit: usize,
    ) -> (Vec<usize>, bool) {
        let mut opened = Vec::new();
        let mut left = limit;
        let mut level: Vec<usize> = start.map_or_else(|| self.roots.clone(), |row| vec![row]);
        let mut depth = 0;
        while !level.is_empty() && levels.is_none_or(|most| depth < most) {
            let mut next = Vec::new();
            for row in level.into_iter().filter(|row| self.can_open(*row)) {
                let children = self.children(row);
                if children.len() > left {
                    return (opened, true);
                }
                left -= children.len();
                opened.push(row);
                next.extend_from_slice(children);
            }
            level = next;
            depth += 1;
        }
        (opened, false)
    }

    /// 그 아래의 맨 아래 행. `row`가 없으면 결과 전체에서 찾는다.
    pub fn leaves_of(&self, row: Option<usize>) -> Vec<usize> {
        let mut found = match &row {
            Some(row) => self.walk_from(std::slice::from_ref(row), |row| Some(self.children(row))),
            None => self.order.clone(),
        };
        found.retain(|row| self.children[*row].is_empty());
        found
    }

    /// 행마다 그 아래에서 고른 맨 아래 행의 수.
    pub fn picked(&self, is_picked: impl Fn(usize) -> bool) -> Vec<u32> {
        let mut counts = vec![0; self.parents.len()];
        for &row in self.order.iter().rev() {
            if self.children[row].is_empty() {
                counts[row] = u32::from(is_picked(row));
            }
            if let Some(parent) = self.parents[row] {
                counts[parent] += counts[row];
            }
        }
        counts
    }

    /// 소계에 넣을 숫자. 하위 행의 범위는 검색과 관계없이 자료 전체에서 정한다.
    /// `shown`은 보이는 행인지 알려 준다.
    pub fn numbers(
        &self,
        rows: &impl Rows,
        tree: &Tree,
        (row, field): (usize, usize),
        (scope, own): (Scope, bool),
        shown: impl Fn(usize) -> bool,
    ) -> Vec<f64> {
        let mut wanted = match scope {
            Scope::Children => tree.children(row).to_vec(),
            _ => tree.below(row),
        };
        wanted.retain(|row| match scope {
            Scope::Descendants | Scope::Children => true,
            Scope::Leaves => tree.children(*row).is_empty(),
            Scope::Shown => shown(*row),
            Scope::Matched => self.is_match(*row),
        });
        if own {
            wanted.push(row);
        }
        let number = |row: usize| match rows.value(row, field) {
            ValueRef::Number(number) => Some(number),
            _ => None,
        };
        wanted.into_iter().filter_map(number).collect()
    }
}

fn kept(tree: &Tree, found: &[usize], matched: &[bool], matching: Match) -> Vec<bool> {
    let mut kept = matched.to_vec();
    if matching == Match::Only {
        return kept;
    }
    if matching == Match::Subtree {
        // 일치한 행의 아래는 모두 넣는다. 이미 넣은 가지로는 다시 들어가지 않는다.
        let mut waiting = found.to_vec();
        while let Some(row) = waiting.pop() {
            for &child in tree.children(row) {
                if !kept[child] {
                    kept[child] = true;
                    waiting.push(child);
                }
            }
        }
    }
    for &row in found {
        // 이미 넣은 행에서 멈춘다. 그 위는 그 행을 넣을 때 넣었거나 그 행의 차례에 넣는다.
        let mut above = tree.parent(row);
        while let Some(parent) = above.filter(|parent| !kept[*parent]) {
            kept[parent] = true;
            above = tree.parent(parent);
        }
    }
    kept
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::{Direction, FieldType, Table, Value};

    fn field(key: &str, kind: FieldType) -> Field {
        Field {
            key: key.into(),
            kind,
            searchable: kind == FieldType::Text,
            filterable: true,
            sortable: true,
            parents: BTreeMap::new(),
        }
    }

    fn fields() -> Vec<Field> {
        vec![
            field("name", FieldType::Text),
            field("qty", FieldType::Number),
        ]
    }

    /// `(키, 이름, 수량)`
    fn table(rows: &[(&str, &str, Option<f64>)]) -> Table {
        Table::new(
            rows.iter().map(|(key, ..)| (*key).into()).collect(),
            vec![
                rows.iter()
                    .map(|(_, name, _)| Value::Text((*name).into()))
                    .collect(),
                rows.iter()
                    .map(|(.., qty)| qty.map_or(Value::Null, Value::Number))
                    .collect(),
            ],
        )
        .unwrap()
    }

    fn shape(table: &Table, tree: &Tree, search: &str, sort: &[Sort], plan: &TreePlan) -> Shape {
        let query = Query {
            search,
            filters: &BTreeMap::new(),
            condition: None,
            sort,
            calendar: None,
        };
        Shape::new(table, &fields(), &query, tree, plan).unwrap()
    }

    fn all() -> Open {
        Open {
            depth: None,
            except: BTreeSet::new(),
        }
    }

    fn names(table: &Table, rows: &[usize]) -> String {
        let keys: Vec<&str> = rows.iter().map(|row| table.key(*row)).collect();
        keys.join(" ")
    }

    #[test]
    fn ac335_circles_and_lost_parents_stay_at_the_top() {
        let keys = ["a", "b", "c", "self", "lost", "under"];
        let parents = [
            Some("c"),
            Some("a"),
            Some("b"),
            Some("self"),
            Some("none"),
            Some("a"),
        ];
        let tree = Tree::by_key(keys.into_iter(), parents.into_iter());
        assert_eq!(tree.broken(), 5);
        assert_eq!(tree.children(0), [5]);
        let rows = table(&keys.map(|key| (key, key, None)));
        let shape = shape(&rows, &tree, "", &[], &TreePlan::default());
        let shown = shape.visible(&rows, &all(), None);
        assert_eq!(names(&rows, &shown), "a under b c self lost");
    }

    #[test]
    fn ac335_deep_rows_open_unless_the_screen_limits_them() {
        let keys: Vec<String> = (0..50_000).map(|n| format!("{n:05}")).collect();
        let tree = Tree::new((0..50_000_usize).map(|n| n.checked_sub(1)).collect());
        let columns = vec![
            vec![Value::Null; keys.len()],
            vec![Value::Number(1.0); keys.len()],
        ];
        let rows = Table::new(keys, columns).unwrap();
        let deep = shape(&rows, &tree, "", &[], &TreePlan::default());
        assert_eq!(deep.visible(&rows, &all(), None).len(), 50_000);
        assert_eq!((deep.leaves(0), deep.depth(20)), (1, 20));
        let three = TreePlan {
            max_depth: Some(3),
            ..TreePlan::default()
        };
        let limited = shape(&rows, &tree, "", &[], &three);
        assert_eq!(limited.visible(&rows, &all(), None).len(), 3);
        assert!(limited.can_open(1) && !limited.can_open(2));
        assert_eq!(limited.children(2).len(), 1);
    }

    #[test]
    fn ac336_three_forms_make_the_same_tree() {
        let by_key = Tree::by_key(["1", "2"].into_iter(), [None, Some("1")].into_iter());
        let by_path = Tree::by_path(&["문구".into(), "문구/필기구".into()], "/");
        for tree in [&by_key, &by_path] {
            assert_eq!((tree.parent(0), tree.parent(1)), (None, Some(0)));
            assert_eq!(tree.broken(), 0);
        }
        // 중간 경로가 없으면 가장 가까운 상위 행에 붙인다.
        let gap = Tree::by_path(&["가/나/다/라".into(), "가".into(), "나".into()], "/");
        assert_eq!(
            [gap.parent(0), gap.parent(1), gap.parent(2)],
            [Some(1), None, None]
        );
    }

    fn stationery() -> (Table, Tree) {
        let rows = table(&[
            ("s", "문구", None),
            ("w", "필기구", None),
            ("p", "연필", None),
            ("k", "공책", None),
            ("f", "가구", None),
        ]);
        let parents = vec![None, Some(0), Some(1), Some(0), None];
        (rows, Tree::new(parents))
    }

    #[test]
    fn ac341_search_shows_the_path_only_or_the_branch() {
        let (rows, tree) = stationery();
        let cases = [
            (Match::Only, "w"),
            (Match::Path, "s w"),
            (Match::Subtree, "s w p"),
        ];
        for (matching, expected) in cases {
            let plan = TreePlan {
                matching,
                ..TreePlan::default()
            };
            let shape = shape(&rows, &tree, "필기구", &[], &plan);
            assert_eq!(names(&rows, &shape.visible(&rows, &all(), None)), expected);
            // 보이려고 더한 행은 결과로 세지 않는다.
            assert_eq!(names(&rows, &shape.found()), "w");
        }
        // 일치한 행이 다른 일치한 행의 위에 있어도 최상위까지 이어진다.
        let both = shape(&rows, &tree, "필", &[], &TreePlan::default());
        assert_eq!(names(&rows, &both.visible(&rows, &all(), None)), "s w p");
        assert_eq!(names(&rows, &both.found()), "w p");
    }

    #[test]
    fn ac342_order_never_moves_a_row_to_another_parent() {
        let rows = table(&[
            ("a", "a", Some(1.0)),
            ("a1", "a1", Some(5.0)),
            ("a2", "a2", Some(9.0)),
            ("b", "b", Some(2.0)),
            ("b1", "b1", Some(3.0)),
            ("b2", "b2", Some(7.0)),
        ]);
        let tree = Tree::new(vec![None, Some(0), Some(0), None, Some(3), Some(3)]);
        let by = |direction| {
            vec![Sort {
                key: "qty".into(),
                direction,
            }]
        };
        let desc = by(Direction::Desc);
        let named = |order| TreeSort::Named(order);
        let cases = [
            (named(TreeOrder::Siblings), &desc[..], "b b2 b1 a a2 a1"),
            (named(TreeOrder::Roots), &desc, "b b1 b2 a a1 a2"),
            (named(TreeOrder::Children), &desc, "a a2 a1 b b2 b1"),
            (named(TreeOrder::Flat), &desc, "a2 b2 a1 b1 b a"),
            (named(TreeOrder::Given), &desc, "a a1 a2 b b1 b2"),
            (
                TreeSort::Levels(vec![desc.clone(), by(Direction::Asc)]),
                &[],
                "b b1 b2 a a1 a2",
            ),
        ];
        for (sort, asked, expected) in cases {
            let plan = TreePlan {
                sort,
                ..TreePlan::default()
            };
            let shape = shape(&rows, &tree, "", asked, &plan);
            assert_eq!(
                names(&rows, &shape.visible(&rows, &all(), None)),
                expected,
                "{plan:?}"
            );
        }
        assert_eq!(tree.children(0), [1, 2]);
    }

    #[test]
    fn ac338_opening_stops_before_the_limit() {
        // 최상위 세 개에 하위 행이 20개씩 있다.
        let parents: Vec<Option<usize>> = (0..63).map(|n| (n >= 3).then(|| (n - 3) / 20)).collect();
        let keys: Vec<String> = (0..63).map(|n| format!("k{n}")).collect();
        let columns = vec![vec![Value::Null; 63], vec![Value::Null; 63]];
        let rows = Table::new(keys, columns).unwrap();
        let shape = shape(&rows, &Tree::new(parents), "", &[], &TreePlan::default());
        assert_eq!(shape.open_within(None, None, 50), (vec![0, 1], true));
        assert_eq!(shape.open_within(None, None, 60), (vec![0, 1, 2], false));
        assert_eq!(shape.open_within(Some(1), Some(1), 50), (vec![1], false));
        let open = Open {
            depth: Some(1),
            except: BTreeSet::from(["k1".into()]),
        };
        assert_eq!(shape.visible(&rows, &open, None).len(), 43);
        assert_eq!(shape.visible(&rows, &open, Some(&[1, 2])).len(), 22);
    }

    #[test]
    fn ac340_a_parent_shows_the_state_of_its_leaves() {
        let (rows, tree) = stationery();
        let shape = shape(&rows, &tree, "", &[], &TreePlan::default());
        assert_eq!(names(&rows, &shape.leaves_of(Some(0))), "p k");
        assert_eq!(names(&rows, &shape.leaves_of(None)), "p k f");
        assert_eq!(
            (shape.leaves(0), shape.leaves(1), shape.leaves(4)),
            (2, 1, 1)
        );
        let picked = shape.picked(|row| rows.key(row) == "p");
        assert_eq!(picked, [1, 1, 1, 0, 0]);
    }

    #[test]
    fn ac345_ac348_every_original_value_counts_once() {
        let rows = table(&[
            ("sum", "합", Some(2.0)),
            ("none", "빈", None),
            ("zero", "영", Some(0.0)),
            ("ten", "열", Some(10.0)),
            ("top", "위", None),
            ("mid", "가운데", Some(2.0)),
            ("low", "아래", Some(3.0)),
        ]);
        let tree = Tree::new(vec![
            None,
            Some(0),
            Some(0),
            Some(0),
            None,
            Some(4),
            Some(5),
        ]);
        let shape = shape(&rows, &tree, "아래", &[], &TreePlan::default());
        let totals = |row, scope, own, shown: &[usize]| {
            let numbers = shape.numbers(&rows, &tree, (row, 1), (scope, own), |row| {
                shown.contains(&row)
            });
            numbers.into_iter().collect::<crate::Stats>().totals()
        };
        let ten = totals(0, Scope::Descendants, false, &[]);
        assert_eq!((ten.sum, ten.avg), (10.0, Some(5.0)));
        assert_eq!(totals(0, Scope::Descendants, true, &[]).sum, 12.0);
        for (scope, sum) in [
            (Scope::Matched, 3.0),
            (Scope::Descendants, 5.0),
            (Scope::Children, 2.0),
            (Scope::Leaves, 3.0),
            (Scope::Shown, 2.0),
        ] {
            assert_eq!(totals(4, scope, false, &[4, 5]).sum, sum, "{scope:?}");
        }
    }

    #[test]
    fn levels_skip_rows_left_out_of_the_file() {
        let (_, tree) = stationery();
        assert_eq!(tree.levels(&[0, 1, 2, 3, 4]), [0, 1, 2, 1, 0]);
        // 필기구를 빼면 연필은 문구 바로 아래다.
        assert_eq!(tree.levels(&[0, 2, 3]), [0, 1, 1]);
        assert_eq!(tree.levels(&[2, 4]), [0, 0]);
        assert_eq!(tree.below(0), [1, 3, 2]);
    }
}
