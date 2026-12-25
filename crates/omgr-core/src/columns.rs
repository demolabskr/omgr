//! 열 배치 계산. 순서, 표시, 묶음 접기와 너비만 다루며 DOM과 셀 값은 모른다.
//!
//! 볼 수 없는 열은 어떤 결과에도 나오지 않지만 순서와 상태는 보존한다.
//! 옮길 수 없는 열의 제한은 지금 볼 수 있는 열을 기준으로 적용하고,
//! 권한이 바뀌면 다시 적용한다.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::Error;
use crate::pins::{PinItem, PinLimit, fit};

/// 묶음을 겹칠 수 있는 깊이. 재귀가 스택을 넘치지 않게 막는다.
const MAX_DEPTH: usize = 64;
/// `maxWidth`가 없는 열을 내용에 맞출 때의 상한.
const CONTENT_MAX: f64 = 480.0;
/// 합계가 넘치지 않도록 모든 너비에 두는 상한.
const LIMIT: f64 = 10_000_000.0;

fn yes() -> bool {
    true
}

fn is_true(value: &bool) -> bool {
    *value
}

fn is_false(value: &bool) -> bool {
    !*value
}

fn default_min() -> f64 {
    48.0
}

/// 열 하나의 설정.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnSpec {
    pub key: String,
    #[serde(default)]
    pub width: Option<f64>,
    #[serde(default)]
    pub flex: Option<f64>,
    #[serde(default = "default_min")]
    pub min_width: f64,
    #[serde(default)]
    pub max_width: Option<f64>,
    #[serde(default = "yes")]
    pub resizable: bool,
    #[serde(default = "yes")]
    pub movable: bool,
    #[serde(default = "yes")]
    pub hideable: bool,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub pin: Option<Pin>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Side {
    Left,
    Right,
}

/// 처음 설정한 고정.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Pin {
    pub side: Side,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub priority: f64,
}

/// 고정한 열. 목록의 순서가 고정한 순서다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pinned {
    pub key: String,
    pub side: Side,
}

/// 고정할 자리를 정하는 값.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinSpace {
    /// 표가 보이는 너비.
    pub total: f64,
    /// 늘 왼쪽에 남는 체크박스 열의 너비.
    pub check: f64,
    pub ratio: f64,
    pub center: f64,
    /// 고정할 수 있는 열의 수.
    #[serde(default)]
    pub columns: Option<usize>,
}

impl ColumnSpec {
    /// 사용자나 `width`가 정한 너비에 적용하는 정수 한계.
    fn limits(&self) -> (f64, f64) {
        let low = self.min_width.min(LIMIT).ceil();
        let high = self.max_width.unwrap_or(LIMIT).min(LIMIT).floor();
        (low, high.max(low))
    }

    /// 내용에 맞출 때의 정수 한계.
    fn content_limits(&self) -> (f64, f64) {
        let (low, high) = self.limits();
        if self.max_width.is_some() {
            (low, high)
        } else {
            (low, CONTENT_MAX.max(low))
        }
    }
}

/// 열 키 또는 열 묶음.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Node {
    Column(String),
    Group(Group),
}

/// 열 묶음.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub key: String,
    pub children: Vec<Node>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub representative: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub collapsed: bool,
    #[serde(default = "yes", skip_serializing_if = "is_true")]
    pub collapsible: bool,
}

/// 옮기는 대상.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Item {
    Column(String),
    Group(String),
}

/// 저장하고 복원하는 상태.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub order: Vec<Node>,
    pub hidden: Vec<String>,
    pub collapsed: Vec<String>,
    pub widths: BTreeMap<String, f64>,
    /// 앞선 판에는 없다. 없으면 처음 설정한 고정을 쓴다.
    #[serde(default)]
    pub pins: Option<Vec<Pinned>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Column,
    Group,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeaderCell {
    pub kind: Kind,
    pub key: String,
    /// 첫 열이 `visible`에서 몇 번째인지.
    pub start: usize,
    pub colspan: usize,
    pub rowspan: usize,
    pub collapsed: bool,
    pub collapsible: bool,
}

/// 설정 창의 항목 하나. 묶음의 `width`는 보이는 하위 열의 합이다.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListItem {
    pub kind: Kind,
    pub key: String,
    pub depth: usize,
    pub hidden: bool,
    pub hideable: bool,
    pub movable: bool,
    pub resizable: bool,
    pub can_up: bool,
    pub can_down: bool,
    pub width: f64,
    pub pin: Option<Side>,
    /// 사용자가 고정을 풀 수 없다.
    pub pin_required: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// 왼쪽 고정, 가운데, 오른쪽 고정 순서다.
    pub visible: Vec<String>,
    pub left: usize,
    pub right: usize,
    /// 자리가 모자라 잠시 푼 열.
    pub released: Vec<String>,
    pub header: Vec<Vec<HeaderCell>>,
    pub items: Vec<ListItem>,
}

/// 한 부모 아래의 순서. `None`은 맨 위다.
type Lists = BTreeMap<Option<String>, Vec<Item>>;

/// 열 순서, 표시, 접힘과 너비.
#[derive(Debug, Clone)]
pub struct Layout {
    columns: BTreeMap<String, ColumnSpec>,
    defaults: Vec<Node>,
    order: Vec<Node>,
    /// `None`이면 모든 열을 볼 수 있다.
    allowed: Option<BTreeSet<String>>,
    hidden: BTreeSet<String>,
    collapsed: BTreeSet<String>,
    widths: BTreeMap<String, f64>,
    natural: BTreeMap<String, f64>,
    arranged: BTreeMap<String, f64>,
    pins: Vec<Pinned>,
    released: BTreeSet<String>,
}

fn valid(value: f64) -> bool {
    value.is_finite() && value >= 0.0
}

fn item_of(node: &Node) -> Item {
    match node {
        Node::Column(key) => Item::Column(key.clone()),
        Node::Group(group) => Item::Group(group.key.clone()),
    }
}

fn leaves<'a>(node: &'a Node, into: &mut Vec<&'a str>) {
    match node {
        Node::Column(key) => into.push(key),
        Node::Group(group) => {
            for child in &group.children {
                leaves(child, into);
            }
        }
    }
}

fn collect_lists(nodes: &[Node], parent: Option<&str>, depth: usize, into: &mut Lists) {
    into.entry(parent.map(str::to_owned))
        .or_default()
        .extend(nodes.iter().map(item_of));
    if depth >= MAX_DEPTH {
        return;
    }
    for node in nodes {
        if let Node::Group(group) = node {
            collect_lists(&group.children, Some(&group.key), depth + 1, into);
        }
    }
}

fn collect_groups<'a>(nodes: &'a [Node], into: &mut Vec<&'a Group>) {
    for node in nodes {
        if let Node::Group(group) = node {
            into.push(group);
            collect_groups(&group.children, into);
        }
    }
}

/// `parent`를 포함해 `item`이 든 형제 목록을 찾는다.
fn siblings_of<'a>(nodes: &'a mut Vec<Node>, item: &Item) -> Option<&'a mut Vec<Node>> {
    if nodes.iter().any(|node| item_of(node) == *item) {
        return Some(nodes);
    }
    nodes.iter_mut().find_map(|node| match node {
        Node::Group(group) => siblings_of(&mut group.children, item),
        Node::Column(_) => None,
    })
}

fn find_siblings<'a>(nodes: &'a [Node], item: &Item) -> Option<&'a [Node]> {
    if nodes.iter().any(|node| item_of(node) == *item) {
        return Some(nodes);
    }
    nodes.iter().find_map(|node| match node {
        Node::Group(group) => find_siblings(&group.children, item),
        Node::Column(_) => None,
    })
}

/// 설정을 검사하고 묶음에 든 첫 열의 순번을 돌려준다.
fn check(
    group: &Group,
    path: &str,
    depth: usize,
    index: &BTreeMap<&str, usize>,
    used: &mut BTreeSet<String>,
    groups: &mut BTreeSet<String>,
) -> Result<usize, Error> {
    if depth > MAX_DEPTH {
        return Err(Error::option(path));
    }
    if group.key.is_empty() || !groups.insert(group.key.clone()) {
        return Err(Error::option(format!("{path}.key")));
    }
    if group.children.is_empty() {
        return Err(Error::option(format!("{path}.children")));
    }
    let mut first = usize::MAX;
    for (position, child) in group.children.iter().enumerate() {
        let path = format!("{path}.children[{position}]");
        let found = match child {
            Node::Column(key) => match index.get(key.as_str()) {
                Some(&at) if used.insert(key.clone()) => at,
                _ => return Err(Error::option(path)),
            },
            Node::Group(inner) => check(inner, &path, depth + 1, index, used, groups)?,
        };
        first = first.min(found);
    }
    if let Some(representative) = &group.representative {
        let mut inside = Vec::new();
        for child in &group.children {
            leaves(child, &mut inside);
        }
        if !inside.contains(&representative.as_str()) {
            return Err(Error::option(format!("{path}.representative")));
        }
    }
    Ok(first)
}

/// 가중치대로 `space`를 나누되 한계를 벗어난 칸은 한계로 고정하고 다시 나눈다.
/// 각 칸은 (가중치, 최소, 최대)다.
fn distribute(slots: &[(f64, f64, f64)], space: f64) -> Vec<f64> {
    let heaviest = slots.iter().fold(0.0_f64, |most, slot| most.max(slot.0));
    let mut sizes: Vec<Option<f64>> = vec![None; slots.len()];
    loop {
        let fixed: f64 = sizes.iter().flatten().sum();
        let open: f64 = slots
            .iter()
            .zip(&sizes)
            .filter(|(_, size)| size.is_none())
            .map(|(slot, _)| slot.0 / heaviest)
            .sum();
        let free = (space - fixed).max(0.0);
        let shares: Vec<Option<(f64, f64)>> = slots
            .iter()
            .zip(&sizes)
            .map(|(&(weight, low, high), size)| {
                size.is_none().then(|| {
                    let share = free * (weight / heaviest) / open;
                    (share, share.max(low).min(high))
                })
            })
            .collect();
        let violation: f64 = shares.iter().flatten().map(|(s, c)| c - s).sum();
        let mut froze = false;
        for (size, share) in sizes.iter_mut().zip(&shares) {
            let Some((share, clamped)) = *share else {
                continue;
            };
            if (violation > 1e-9 && clamped > share) || (violation < -1e-9 && clamped < share) {
                *size = Some(clamped);
                froze = true;
            }
        }
        if !froze {
            return sizes
                .iter()
                .zip(&shares)
                .map(|(size, share)| size.or(share.map(|s| s.1)).unwrap_or(0.0))
                .collect();
        }
    }
}

impl Layout {
    /// 설정을 검사해 만든다. 잘못되면 `OPTION_INVALID`와 위치를 돌려준다.
    pub fn new(columns: Vec<ColumnSpec>, groups: Vec<Group>) -> Result<Self, Error> {
        let mut index = BTreeMap::new();
        for (position, column) in columns.iter().enumerate() {
            let fail = |field: &str| Error::option(format!("columns[{position}].{field}"));
            if column.key.is_empty() || index.insert(column.key.as_str(), position).is_some() {
                return Err(fail("key"));
            }
            if column.width.is_some_and(|w| !valid(w)) {
                return Err(fail("width"));
            }
            if column.flex.is_some_and(|f| !valid(f) || f == 0.0)
                || column.flex.is_some() && column.width.is_some()
            {
                return Err(fail("flex"));
            }
            if !valid(column.min_width) {
                return Err(fail("minWidth"));
            }
            if column
                .max_width
                .is_some_and(|w| !valid(w) || w < column.min_width)
            {
                return Err(fail("maxWidth"));
            }
            if column.hidden && !column.hideable {
                return Err(fail("hidden"));
            }
            if column.pin.is_some_and(|pin| !pin.priority.is_finite()) {
                return Err(fail("pin"));
            }
        }

        let mut used = BTreeSet::new();
        let mut group_keys = BTreeSet::new();
        let mut roots = Vec::new();
        for (position, group) in groups.into_iter().enumerate() {
            let path = format!("columnGroups[{position}]");
            let first = check(&group, &path, 1, &index, &mut used, &mut group_keys)?;
            roots.push((first, Node::Group(group)));
        }
        for (position, column) in columns.iter().enumerate() {
            if !used.contains(&column.key) {
                roots.push((position, Node::Column(column.key.clone())));
            }
        }
        roots.sort_by_key(|root| root.0);
        let defaults: Vec<Node> = roots.into_iter().map(|root| root.1).collect();

        let mut layout = Self {
            columns: columns.into_iter().map(|c| (c.key.clone(), c)).collect(),
            order: defaults.clone(),
            defaults,
            allowed: None,
            hidden: BTreeSet::new(),
            collapsed: BTreeSet::new(),
            widths: BTreeMap::new(),
            natural: BTreeMap::new(),
            arranged: BTreeMap::new(),
            pins: Vec::new(),
            released: BTreeSet::new(),
        };
        layout.reset();
        Ok(layout)
    }

    /// 볼 수 있는 열을 정한다. 나머지는 어디에도 나오지 않는다.
    pub fn set_allowed(&mut self, keys: &[String]) {
        self.allowed = Some(keys.iter().cloned().collect());
        self.arranged.clear();
        let mut lists = Lists::new();
        collect_lists(&self.order, None, 0, &mut lists);
        self.order = self.ordered(&self.defaults, None, &lists);
        self.show_one();
    }

    /// 볼 수 있는 열이 있는데 모두 숨겨져 있으면 첫 열을 보인다.
    fn show_one(&mut self) {
        if !self.visible().is_empty() {
            return;
        }
        let mut all = Vec::new();
        for node in &self.order {
            leaves(node, &mut all);
        }
        if let Some(first) = all.into_iter().find(|key| self.allows(key)) {
            let first = first.to_owned();
            self.hidden.remove(&first);
        }
    }

    fn allows(&self, key: &str) -> bool {
        self.columns.contains_key(key) && self.allowed.as_ref().is_none_or(|set| set.contains(key))
    }

    /// 볼 수 있는 열이 하나라도 있는지.
    fn viewable(&self, node: &Node) -> bool {
        match node {
            Node::Column(key) => self.allows(key),
            Node::Group(group) => group.children.iter().any(|child| self.viewable(child)),
        }
    }

    fn locked(&self, node: &Node) -> bool {
        matches!(node, Node::Column(key)
            if self.allows(key) && self.columns.get(key).is_some_and(|c| !c.movable))
    }

    /// 정의한 구조에 `lists`의 순서를 입힌다. 옮길 수 없는 열을 건너간 것은 되돌린다.
    fn ordered(&self, defaults: &[Node], parent: Option<&str>, lists: &Lists) -> Vec<Node> {
        let ids: Vec<Item> = defaults.iter().map(item_of).collect();
        let known: BTreeSet<&Item> = ids.iter().collect();
        let mut seen = BTreeSet::new();
        let mut preferred: Vec<&Item> = lists
            .get(&parent.map(str::to_owned))
            .into_iter()
            .flatten()
            .filter(|id| known.contains(id) && seen.insert(*id))
            .collect();
        // 저장한 순서에 없는 새 항목은 정의에서 바로 앞이던 항목 뒤에 둔다.
        let mut after = 0;
        for id in &ids {
            match preferred.iter().position(|other| *other == id) {
                Some(at) => after = at + 1,
                None => {
                    preferred.insert(after, id);
                    after += 1;
                }
            }
        }
        let rank: BTreeMap<&Item, usize> = preferred.into_iter().zip(0..).collect();
        let mut barriers = 0_usize;
        let mut nodes: Vec<((usize, bool, usize), Node)> = defaults
            .iter()
            .zip(&ids)
            .map(|(node, id)| {
                let locked = self.locked(node);
                let sort = (barriers, locked, rank.get(id).copied().unwrap_or(0));
                barriers += usize::from(locked);
                let node = match node {
                    Node::Column(key) => Node::Column(key.clone()),
                    Node::Group(group) => Node::Group(Group {
                        children: self.ordered(&group.children, Some(&group.key), lists),
                        key: group.key.clone(),
                        representative: group.representative.clone(),
                        collapsed: group.collapsed,
                        collapsible: group.collapsible,
                    }),
                };
                (sort, node)
            })
            .collect();
        nodes.sort_by_key(|entry| entry.0);
        nodes.into_iter().map(|entry| entry.1).collect()
    }

    /// 같은 부모 안에서 옮길 수 있고 볼 수 있는 순서가 실제로 바뀌는지.
    pub fn can_move(&self, item: &Item, target: &Item, after: bool) -> bool {
        let Some(siblings) = find_siblings(&self.order, item) else {
            return false;
        };
        let shown: Vec<&Node> = siblings.iter().filter(|n| self.viewable(n)).collect();
        let at = |id: &Item| shown.iter().position(|node| item_of(node) == *id);
        let (Some(from), Some(to)) = (at(item), at(target)) else {
            return false;
        };
        if from == to {
            return false;
        }
        // 옮긴 뒤 볼 수 있는 형제 안에서의 순번.
        let landing = if from < to {
            to - usize::from(!after)
        } else {
            to + usize::from(after)
        };
        landing != from
            && !shown
                .iter()
                .skip(from.min(landing))
                .take(from.abs_diff(landing) + 1)
                .any(|node| self.locked(node))
    }

    pub fn move_to(&mut self, item: &Item, target: &Item, after: bool) -> bool {
        if !self.can_move(item, target, after) {
            return false;
        }
        let Some(siblings) = siblings_of(&mut self.order, item) else {
            return false;
        };
        let Some(from) = siblings.iter().position(|node| item_of(node) == *item) else {
            return false;
        };
        let node = siblings.remove(from);
        let to = siblings
            .iter()
            .position(|other| item_of(other) == *target)
            .map_or(from, |at| at + usize::from(after));
        siblings.insert(to.min(siblings.len()), node);
        true
    }

    /// 볼 수 있는 이웃 하나를 건너간다.
    pub fn step(&mut self, item: &Item, forward: bool) -> bool {
        let Some(siblings) = find_siblings(&self.order, item) else {
            return false;
        };
        let shown: Vec<Item> = siblings
            .iter()
            .filter(|n| self.viewable(n))
            .map(item_of)
            .collect();
        let Some(from) = shown.iter().position(|id| id == item) else {
            return false;
        };
        let to = if forward {
            from.checked_add(1)
        } else {
            from.checked_sub(1)
        };
        match to.and_then(|to| shown.get(to)) {
            Some(target) => self.move_to(item, target, forward),
            None => false,
        }
    }

    /// 사용자가 숨기지 않았고 볼 수 있는 열.
    fn shown(&self, key: &str) -> bool {
        self.allows(key) && !self.hidden.contains(key)
    }

    /// 접힘까지 적용해 `node`에서 보이는 열을 담는다.
    fn visible_in<'a>(&self, node: &'a Node, into: &mut Vec<&'a str>) {
        let group = match node {
            Node::Column(key) => {
                if self.shown(key) {
                    into.push(key);
                }
                return;
            }
            Node::Group(group) => group,
        };
        let start = into.len();
        for child in &group.children {
            self.visible_in(child, into);
        }
        if !self.collapsed.contains(&group.key) {
            return;
        }
        let representative = group
            .representative
            .as_deref()
            .filter(|key| self.shown(key))
            .or_else(|| into.get(start).copied());
        into.truncate(start);
        let mut all = Vec::new();
        leaves(node, &mut all);
        into.extend(all.into_iter().filter(|key| {
            self.shown(key)
                && (representative == Some(*key)
                    || self.columns.get(*key).is_some_and(|c| !c.hideable))
        }));
    }

    /// 고정을 뺀 원래 순서.
    fn unpinned(&self) -> Vec<&str> {
        let mut into = Vec::new();
        for node in &self.order {
            self.visible_in(node, &mut into);
        }
        into
    }

    /// 지금 고정해 보이는 쪽. 잠시 푼 열은 `None`이다.
    fn side(&self, key: &str) -> Option<Side> {
        let pin = self.pins.iter().find(|pin| pin.key == key)?;
        (!self.released.contains(key)).then_some(pin.side)
    }

    /// 고정한 열은 열 순서를 바꾸지 않고 양쪽 끝에 모은다.
    fn visible(&self) -> Vec<&str> {
        let mut keys = self.unpinned();
        // 순서를 지키는 정렬이라 같은 자리 안에서는 열 순서대로다.
        keys.sort_by_key(|key| match self.side(key) {
            Some(Side::Left) => 0,
            None => 1,
            Some(Side::Right) => 2,
        });
        keys
    }

    fn required(&self, key: &str) -> bool {
        self.columns
            .get(key)
            .and_then(|column| column.pin)
            .is_some_and(|pin| pin.required)
    }

    /// 열의 고정을 바꾼다. `None`이면 푼다. 필수 고정은 바꾸지 않는다.
    pub fn pin(&mut self, keys: &[String], side: Option<Side>) -> bool {
        let before = self.pins.clone();
        for key in keys {
            if !self.allows(key) || self.required(key) {
                continue;
            }
            match self.pins.iter_mut().find(|pin| pin.key == *key) {
                Some(pin) if side.is_some() => pin.side = side.unwrap_or(pin.side),
                Some(_) => self.pins.retain(|pin| pin.key != *key),
                None => self.pins.extend(side.map(|side| Pinned {
                    key: key.clone(),
                    side,
                })),
            }
        }
        self.released
            .retain(|key| self.pins.iter().any(|pin| pin.key == *key));
        before != self.pins
    }

    /// 보이는 고정 열의 크기와 중요도. 고정한 순서다.
    fn pin_items(&self) -> Vec<(String, PinItem)> {
        let shown = self.unpinned();
        self.pins
            .iter()
            .filter(|pin| shown.contains(&pin.key.as_str()))
            .filter_map(|pin| {
                let column = self.columns.get(&pin.key)?;
                let given = column.pin;
                let item = PinItem {
                    size: self.width_of(column),
                    required: given.is_some_and(|given| given.required),
                    priority: given.map_or(0.0, |given| given.priority),
                };
                Some((pin.key.clone(), item))
            })
            .collect()
    }

    /// 고정한 열이 한도를 넘는지.
    pub fn pins_over(&self, space: &PinSpace) -> bool {
        let items = self.pin_items();
        if space.columns.is_some_and(|most| items.len() > most) {
            return true;
        }
        let size: f64 = items.iter().map(|(_, item)| item.size).sum();
        space.total > 0.0 && !items.is_empty() && size + space.check > space.room()
    }

    /// 자리가 모자라면 중요도가 낮은 고정부터 잠시 풀고, 넓어지면 되돌린다.
    /// `collapsed`면 필수가 아닌 고정을 모두 푼다. 보이는 고정이 바뀌면 `true`다.
    pub fn fit_pins(&mut self, space: &PinSpace, collapsed: bool) -> bool {
        let items = self.pin_items();
        let sizes: Vec<PinItem> = std::iter::once(PinItem {
            size: space.check,
            required: true,
            priority: 0.0,
        })
        .chain(items.iter().map(|(_, item)| *item))
        .collect();
        let limit = PinLimit {
            ratio: space.ratio,
            center: space.center,
            // 체크박스 열은 개수에 넣지 않는다.
            most: space.columns.map(|most| most + 1),
        };
        let shown = fit(&sizes, space.total, &limit).shown;
        let released = items
            .into_iter()
            .zip(shown.into_iter().skip(1))
            .filter(|((_, item), shown)| !shown || (collapsed && !item.required))
            .map(|((key, _), _)| key)
            .collect();
        let before = std::mem::replace(&mut self.released, released);
        before != self.released
    }

    /// 마지막으로 보이는 열은 숨기지 않는다.
    pub fn set_hidden(&mut self, key: &str, hidden: bool) -> bool {
        let hideable = self.columns.get(key).is_some_and(|c| c.hideable);
        if !self.allows(key) || (hidden && !hideable) {
            return false;
        }
        if !hidden {
            return self.hidden.remove(key);
        }
        if !self.hidden.insert(key.to_owned()) {
            return false;
        }
        if self.visible().is_empty() {
            self.hidden.remove(key);
            return false;
        }
        true
    }

    pub fn set_collapsed(&mut self, group: &str, collapsed: bool) -> bool {
        let mut groups = Vec::new();
        collect_groups(&self.order, &mut groups);
        let changeable = groups.iter().any(|g| {
            g.key == group && g.collapsible && g.children.iter().any(|c| self.viewable(c))
        });
        if !changeable {
            false
        } else if collapsed {
            self.collapsed.insert(group.to_owned())
        } else {
            self.collapsed.remove(group)
        }
    }

    /// 내용의 너비를 받는다. 앞서 받은 값보다 클 때만 바꾼다.
    pub fn measure(&mut self, natural: &[(String, f64)]) {
        for (key, width) in natural {
            if self.allows(key) && valid(*width) {
                let known = self.natural.entry(key.clone()).or_insert(0.0);
                *known = known.max(width.min(LIMIT).ceil());
            }
        }
    }

    /// 나누기 전의 너비.
    fn base(&self, column: &ColumnSpec) -> f64 {
        let given = self.widths.get(&column.key).copied().or(column.width);
        let (value, (low, high)) = match given {
            Some(width) => (width, column.limits()),
            None => (
                self.natural.get(&column.key).copied().unwrap_or(0.0),
                column.content_limits(),
            ),
        };
        value.round().max(low).min(high)
    }

    /// 보이는 열의 너비를 `snapshot().visible` 순서로 돌려준다.
    pub fn arrange(&mut self, available: f64) -> Vec<f64> {
        let available = if available.is_nan() {
            0.0
        } else {
            available.clamp(0.0, LIMIT).floor()
        };
        let visible: Vec<&ColumnSpec> = self
            .visible()
            .into_iter()
            .filter_map(|key| self.columns.get(key))
            .collect();
        let user = |c: &ColumnSpec| self.widths.contains_key(&c.key);
        let flexing = visible.iter().any(|c| c.flex.is_some() && !user(c));

        let mut widths = Vec::with_capacity(visible.len());
        let mut slots = Vec::new();
        let mut places = Vec::new();
        let mut taken = 0.0;
        for (place, column) in visible.iter().enumerate() {
            let base = self.base(column);
            widths.push(base);
            let slot = match column.flex {
                Some(flex) if !user(column) => {
                    let (low, high) = column.limits();
                    Some((flex, low, high))
                }
                None if !flexing && !user(column) && column.width.is_none() => {
                    Some((base.max(1.0), base, column.content_limits().1))
                }
                _ => None,
            };
            match slot {
                Some(slot) => {
                    slots.push(slot);
                    places.push(place);
                }
                None => taken += base,
            }
        }

        let exact = distribute(&slots, available - taken);
        let mut whole: Vec<f64> = exact.iter().map(|w| (w + 1e-6).floor()).collect();
        let mut left = (exact.iter().sum::<f64>().round() - whole.iter().sum::<f64>()).max(0.0);
        // 내림으로 남은 픽셀은 뒤의 열부터 1px씩 준다.
        for (width, slot) in whole.iter_mut().zip(&slots).rev() {
            if left >= 1.0 && *width + 1.0 <= slot.2 {
                *width += 1.0;
                left -= 1.0;
            }
        }
        for (place, width) in places.into_iter().zip(whole) {
            if let Some(target) = widths.get_mut(place) {
                *target = width;
            }
        }

        self.arranged = visible
            .iter()
            .zip(&widths)
            .map(|(c, w)| (c.key.clone(), *w))
            .collect();
        widths
    }

    /// 그 열의 너비를 바꾸고 왼쪽에 보이는 열의 너비를 지금대로 굳힌다.
    pub fn resize(&mut self, key: &str, width: f64) -> bool {
        if !self.allows(key) || !width.is_finite() {
            return false;
        }
        let Some(column) = self.columns.get(key).filter(|c| c.resizable) else {
            return false;
        };
        let (low, high) = column.limits();
        let width = width.round().max(low).min(high);
        let visible = self.visible();
        let place = visible.iter().position(|other| *other == key);
        let current = match place {
            Some(_) => self.arranged.get(key),
            None => self.widths.get(key),
        };
        if current == Some(&width) {
            return false;
        }
        let frozen: Vec<(String, f64)> = visible
            .iter()
            .take(place.unwrap_or(0))
            .filter(|other| self.columns.get(**other).is_some_and(|c| c.resizable))
            .filter_map(|other| Some(((*other).to_owned(), *self.arranged.get(*other)?)))
            .collect();
        self.widths.extend(frozen);
        self.widths.insert(key.to_owned(), width);
        if place.is_some() {
            self.arranged.insert(key.to_owned(), width);
        }
        true
    }

    /// 너비를 바꿀 수 있는 열만 내용에 맞춘다.
    pub fn fit(&mut self, natural: &[(String, f64)]) -> bool {
        let mut changed = false;
        for (key, width) in natural {
            if !self.allows(key) || !valid(*width) {
                continue;
            }
            let Some(column) = self.columns.get(key).filter(|c| c.resizable) else {
                continue;
            };
            let (low, high) = column.content_limits();
            let width = width.ceil().max(low).min(high);
            changed |= self.widths.insert(key.clone(), width) != Some(width);
        }
        changed
    }

    /// 순서, 표시, 접힘과 사용자 너비를 처음으로 돌린다. 권한과 내용 너비는 남긴다.
    pub fn reset(&mut self) {
        self.order = self.defaults.clone();
        self.hidden = self
            .columns
            .values()
            .filter(|c| c.hidden)
            .map(|c| c.key.clone())
            .collect();
        let mut groups = Vec::new();
        collect_groups(&self.defaults, &mut groups);
        self.collapsed = groups
            .iter()
            .filter(|g| g.collapsed)
            .map(|g| g.key.clone())
            .collect();
        self.widths.clear();
        self.arranged.clear();
        self.released.clear();
        self.pins = self.default_pins();
        self.show_one();
    }

    /// 열 하나의 자리, 표시, 고정과 너비를 처음으로 돌린다. 바뀌었으면 `true`.
    pub fn reset_column(&mut self, key: &str) -> bool {
        let Some(column) = self.columns.get(key).filter(|_| self.allows(key)) else {
            return false;
        };
        let (hidden, pin) = (column.hidden, column.pin);
        let before = (
            self.order.clone(),
            self.hidden.clone(),
            self.widths.clone(),
            self.pins.clone(),
        );
        let item = Item::Column(key.to_owned());
        // 처음 배치에서 앞에 있던 이웃들. 가까운 것부터 찾아 그 뒤에 둔다.
        let ahead: Vec<Item> = find_siblings(&self.defaults, &item)
            .map(|nodes| {
                nodes
                    .iter()
                    .map(item_of)
                    .take_while(|id| *id != item)
                    .collect()
            })
            .unwrap_or_default();
        if let Some(siblings) = siblings_of(&mut self.order, &item)
            && let Some(from) = siblings.iter().position(|node| item_of(node) == item)
        {
            let node = siblings.remove(from);
            let to = ahead
                .iter()
                .rev()
                .find_map(|id| siblings.iter().position(|node| item_of(node) == *id))
                .map_or(0, |at| at + 1);
            siblings.insert(to, node);
        }
        self.widths.remove(key);
        if hidden {
            self.hidden.insert(key.to_owned());
        } else {
            self.hidden.remove(key);
        }
        self.released.remove(key);
        let pinned = self.pins.iter().position(|pinned| pinned.key == key);
        match (pin, pinned) {
            (Some(pin), Some(at)) => self.pins[at].side = pin.side,
            (Some(pin), None) => self.pins.push(Pinned {
                key: key.to_owned(),
                side: pin.side,
            }),
            (None, Some(at)) => {
                self.pins.remove(at);
            }
            (None, None) => {}
        }
        self.arranged.clear();
        self.show_one();
        before
            != (
                self.order.clone(),
                self.hidden.clone(),
                self.widths.clone(),
                self.pins.clone(),
            )
    }

    /// 처음 설정한 고정을 열 순서대로 모은다.
    fn default_pins(&self) -> Vec<Pinned> {
        let mut all = Vec::new();
        for node in &self.defaults {
            leaves(node, &mut all);
        }
        all.into_iter()
            .filter_map(|key| {
                let pin = self.columns.get(key)?.pin?;
                Some(Pinned {
                    key: key.to_owned(),
                    side: pin.side,
                })
            })
            .collect()
    }

    /// 저장할 상태. 권한이 돌아올 때를 위해 볼 수 없는 열의 키도 담는다.
    pub fn state(&self) -> State {
        fn bare(nodes: &[Node]) -> Vec<Node> {
            nodes
                .iter()
                .map(|node| match node {
                    Node::Column(key) => Node::Column(key.clone()),
                    Node::Group(group) => Node::Group(Group {
                        key: group.key.clone(),
                        children: bare(&group.children),
                        representative: None,
                        collapsed: false,
                        collapsible: true,
                    }),
                })
                .collect()
        }
        State {
            order: bare(&self.order),
            hidden: self.hidden.iter().cloned().collect(),
            collapsed: self.collapsed.iter().cloned().collect(),
            widths: self.widths.clone(),
            pins: Some(self.pins.clone()),
        }
    }

    /// 화면 밖으로 내보낼 상태. 볼 수 없는 열과 그런 열만 있는 묶음의 키를 뺀다.
    pub fn shareable(&self) -> State {
        fn keep(layout: &Layout, nodes: Vec<Node>) -> Vec<Node> {
            nodes
                .into_iter()
                .filter(|node| layout.viewable(node))
                .map(|node| match node {
                    Node::Group(group) => Node::Group(Group {
                        children: keep(layout, group.children),
                        ..group
                    }),
                    column => column,
                })
                .collect()
        }
        let mut state = self.state();
        state.order = keep(self, state.order);
        state.hidden.retain(|key| self.allows(key));
        state.widths.retain(|key, _| self.allows(key));
        state
            .pins
            .iter_mut()
            .for_each(|pins| pins.retain(|pin| self.allows(&pin.key)));
        let mut groups = Vec::new();
        collect_groups(&state.order, &mut groups);
        let shown: BTreeSet<String> = groups.iter().map(|group| group.key.clone()).collect();
        state.collapsed.retain(|key| shown.contains(key));
        state
    }

    /// 저장한 상태를 되살린다. 없는 키는 건너뛰고 제한을 다시 적용한다.
    /// 저장할 때 없던 열과 묶음은 처음 설정을 따른다.
    pub fn restore(&mut self, state: &State) {
        self.reset();
        let mut lists = Lists::new();
        collect_lists(&state.order, None, 0, &mut lists);
        self.order = self.ordered(&self.defaults, None, &lists);
        let saved: BTreeSet<&Item> = lists.values().flatten().collect();

        let hidden: BTreeSet<&String> = state.hidden.iter().collect();
        for column in self.columns.values() {
            if hidden.contains(&column.key) && column.hideable {
                self.hidden.insert(column.key.clone());
            } else if saved.contains(&Item::Column(column.key.clone())) {
                self.hidden.remove(&column.key);
            }
        }
        self.show_one();
        if let Some(pins) = &state.pins {
            // 필수 고정과 저장할 때 없던 열은 처음 설정을 따른다.
            let given = std::mem::take(&mut self.pins);
            self.pins = given
                .into_iter()
                .filter(|pin| {
                    self.required(&pin.key) || !saved.contains(&Item::Column(pin.key.clone()))
                })
                .collect();
            for pin in pins {
                let known = self.columns.contains_key(&pin.key);
                if known && !self.pins.iter().any(|other| other.key == pin.key) {
                    self.pins.push(pin.clone());
                }
            }
        }

        let collapsed: BTreeSet<&String> = state.collapsed.iter().collect();
        let mut groups = Vec::new();
        collect_groups(&self.defaults, &mut groups);
        for group in groups.into_iter().filter(|g| g.collapsible) {
            if collapsed.contains(&group.key) {
                self.collapsed.insert(group.key.clone());
            } else if saved.contains(&Item::Group(group.key.clone())) {
                self.collapsed.remove(&group.key);
            }
        }

        for (key, width) in &state.widths {
            if let Some(column) = self.columns.get(key).filter(|c| c.resizable)
                && valid(*width)
            {
                let (low, high) = column.limits();
                self.widths
                    .insert(key.clone(), width.round().max(low).min(high));
            }
        }
    }

    pub fn snapshot(&self) -> Snapshot {
        let visible = self.visible();
        let set: BTreeSet<&str> = visible.iter().copied().collect();
        let count = |side| {
            visible
                .iter()
                .filter(|key| self.side(key) == Some(side))
                .count()
        };
        let (left, right) = (count(Side::Left), count(Side::Right));
        let mut header = Vec::new();
        let mut start = 0;
        // 고정 때문에 갈라진 묶음은 자리마다 제목을 따로 둔다.
        for part in [
            &visible[..left],
            &visible[left..visible.len() - right],
            &visible[visible.len() - right..],
        ] {
            let part: BTreeSet<&str> = part.iter().copied().collect();
            for node in &self.order {
                self.head(node, 0, &part, &mut start, &mut header);
            }
        }
        let rows = header.len();
        for (level, row) in header.iter_mut().enumerate() {
            for cell in row.iter_mut().filter(|cell| cell.kind == Kind::Column) {
                cell.rowspan = rows - level;
            }
        }
        let mut items = Vec::new();
        self.list(&self.order, 0, &set, &mut items);
        Snapshot {
            visible: visible.into_iter().map(str::to_owned).collect(),
            left,
            right,
            released: self
                .pins
                .iter()
                .filter(|pin| self.allows(&pin.key) && self.released.contains(&pin.key))
                .map(|pin| pin.key.clone())
                .collect(),
            header,
            items,
        }
    }

    /// 머리글 칸을 담고 차지한 열 수를 돌려준다.
    fn head(
        &self,
        node: &Node,
        level: usize,
        visible: &BTreeSet<&str>,
        next: &mut usize,
        header: &mut Vec<Vec<HeaderCell>>,
    ) -> usize {
        let start = *next;
        let (kind, key, colspan, collapsible) = match node {
            Node::Column(key) if visible.contains(key.as_str()) => {
                *next += 1;
                (Kind::Column, key, 1, false)
            }
            Node::Column(_) => return 0,
            Node::Group(group) => {
                let span = group
                    .children
                    .iter()
                    .map(|child| self.head(child, level + 1, visible, next, header))
                    .sum();
                (Kind::Group, &group.key, span, group.collapsible)
            }
        };
        if colspan == 0 {
            return 0;
        }
        if header.len() <= level {
            header.resize_with(level + 1, Vec::new);
        }
        if let Some(row) = header.get_mut(level) {
            row.push(HeaderCell {
                kind,
                key: key.clone(),
                start,
                colspan,
                rowspan: 1,
                collapsed: kind == Kind::Group && self.collapsed.contains(key),
                collapsible,
            });
        }
        colspan
    }

    fn list(
        &self,
        nodes: &[Node],
        depth: usize,
        visible: &BTreeSet<&str>,
        items: &mut Vec<ListItem>,
    ) {
        let shown: Vec<&Node> = nodes.iter().filter(|n| self.viewable(n)).collect();
        let locked: Vec<bool> = shown.iter().map(|n| self.locked(n)).collect();
        let free = |at: usize| locked.get(at) == Some(&false);
        for (at, node) in shown.into_iter().enumerate() {
            let can_up = free(at) && at.checked_sub(1).is_some_and(free);
            let can_down = free(at) && free(at + 1);
            match node {
                Node::Column(key) => {
                    let Some(column) = self.columns.get(key) else {
                        continue;
                    };
                    items.push(ListItem {
                        kind: Kind::Column,
                        key: key.clone(),
                        depth,
                        hidden: self.hidden.contains(key),
                        hideable: column.hideable,
                        movable: column.movable,
                        resizable: column.resizable,
                        can_up,
                        can_down,
                        width: self.width_of(column),
                        pin: self
                            .pins
                            .iter()
                            .find(|pin| pin.key == *key)
                            .map(|pin| pin.side),
                        pin_required: self.required(key),
                    });
                }
                Node::Group(group) => {
                    let mut all = Vec::new();
                    leaves(node, &mut all);
                    items.push(ListItem {
                        kind: Kind::Group,
                        key: group.key.clone(),
                        depth,
                        hidden: !all.iter().any(|key| self.shown(key)),
                        hideable: false,
                        movable: true,
                        resizable: false,
                        can_up,
                        can_down,
                        width: all
                            .iter()
                            .filter(|key| visible.contains(*key))
                            .filter_map(|key| self.columns.get(*key))
                            .map(|column| self.width_of(column))
                            .sum(),
                        pin: None,
                        pin_required: false,
                    });
                    self.list(&group.children, depth + 1, visible, items);
                }
            }
        }
    }

    /// 마지막으로 나눈 너비. 없으면 나누기 전의 너비다.
    fn width_of(&self, column: &ColumnSpec) -> f64 {
        self.arranged
            .get(&column.key)
            .copied()
            .unwrap_or_else(|| self.base(column))
    }
}

impl PinSpace {
    fn room(&self) -> f64 {
        let limit = PinLimit {
            ratio: self.ratio,
            center: self.center,
            most: None,
        };
        limit.room(self.total)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::panic)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn build(columns: Value, groups: Value) -> Result<Layout, Error> {
        Layout::new(
            serde_json::from_value(columns).unwrap(),
            serde_json::from_value(groups).unwrap(),
        )
    }

    fn layout(columns: Value, groups: Value) -> Layout {
        build(columns, groups).unwrap()
    }

    fn plain(keys: &[&str]) -> Value {
        keys.iter().map(|key| json!({ "key": key })).collect()
    }

    fn col(key: &str) -> Item {
        Item::Column(key.into())
    }

    fn group(key: &str) -> Item {
        Item::Group(key.into())
    }

    fn keys(keys: &[&str]) -> Vec<String> {
        keys.iter().map(|key| (*key).to_owned()).collect()
    }

    fn visible(layout: &Layout) -> Vec<String> {
        layout.snapshot().visible
    }

    #[test]
    fn 비율로_남은_폭을_나누고_최대를_넘으면_다시_나눈다() {
        let mut l = layout(
            json!([{ "key": "a", "width": 180 }, { "key": "b", "flex": 1 }, { "key": "c", "flex": 2 }]),
            json!([]),
        );
        assert_eq!(l.arrange(900.0), [180.0, 240.0, 480.0]);
        let mut l = layout(
            json!([{ "key": "a", "width": 180 }, { "key": "b", "flex": 1 },
                   { "key": "c", "flex": 2, "maxWidth": 400 }]),
            json!([]),
        );
        assert_eq!(l.arrange(900.0), [180.0, 320.0, 400.0]);
    }

    #[test]
    fn 열_하나만_처음_설정으로_돌린다() {
        let mut l = layout(
            json!([{ "key": "a" }, { "key": "b", "pin": { "side": "left" } }, { "key": "c", "hidden": true }, { "key": "d" }]),
            json!([]),
        );
        assert!(!l.reset_column("a"));
        assert!(!l.reset_column("없는 열"));
        l.arrange(400.0);
        l.move_to(&col("a"), &col("d"), true);
        l.resize("a", 40.0);
        l.resize("d", 40.0);
        l.pin(&keys(&["a"]), Some(Side::Right));
        l.set_hidden("c", false);
        assert!(l.reset_column("a"));
        let state = l.state();
        let order = |state: &State| serde_json::to_value(&state.order).unwrap();
        assert_eq!(
            order(&state),
            order(&layout(plain(&["a", "b", "c", "d"]), json!([])).state())
        );
        assert!(!state.widths.contains_key("a") && state.widths.contains_key("d"));
        assert!(!state.hidden.contains(&"c".to_owned()));
        assert_eq!(state.pins.as_ref().map(Vec::len), Some(1));
        assert!(l.reset_column("c"));
        assert!(!visible(&l).contains(&"c".to_owned()));
        l.pin(&keys(&["b"]), None);
        assert!(l.reset_column("b"));
        assert_eq!(l.state().pins.map(|pins| pins[0].side), Some(Side::Left));
    }

    #[test]
    fn 최소와_최대_안에_머문다() {
        let mut l = layout(
            json!([{ "key": "a", "minWidth": 80, "maxWidth": 240 }]),
            json!([]),
        );
        l.arrange(100.0);
        assert!(l.resize("a", -500.0));
        assert_eq!(l.arrange(100.0), [80.0]);
        assert!(!l.resize("a", 10.0));
        assert!(l.resize("a", 5000.0));
        assert_eq!(l.arrange(100.0), [240.0]);
        assert!(!l.resize("a", f64::NAN));
        assert!(!l.resize("a", f64::INFINITY));
        assert!(!l.fit(&[("a".into(), -1.0), ("a".into(), f64::NAN)]));
    }

    #[test]
    fn 잠긴_열은_너비_조작에서_그대로다() {
        let mut l = layout(
            json!([{ "key": "a", "width": 100, "resizable": false }, { "key": "b" }, { "key": "c" }]),
            json!([]),
        );
        l.arrange(300.0);
        assert!(!l.resize("a", 200.0));
        assert!(!l.fit(&[("a".into(), 200.0)]));
        assert!(l.resize("c", 150.0));
        assert_eq!(
            l.state().widths,
            BTreeMap::from([("b".into(), 100.0), ("c".into(), 150.0)])
        );
        let mut state = l.state();
        state.widths.insert("a".into(), 300.0);
        l.restore(&state);
        assert_eq!(l.arrange(300.0), [100.0, 100.0, 150.0]);
    }

    #[test]
    fn 너비를_바꾸면_왼쪽을_굳히고_오른쪽이_나눈다() {
        let mut l = layout(
            json!([{ "key": "a", "flex": 1 }, { "key": "b", "flex": 1 }, { "key": "c", "flex": 1 }]),
            json!([]),
        );
        assert_eq!(l.arrange(900.0), [300.0, 300.0, 300.0]);
        assert!(l.resize("b", 400.0));
        assert_eq!(l.arrange(900.0), [300.0, 400.0, 200.0]);
        assert!(!l.resize("b", 400.0));
    }

    #[test]
    fn 내용에_맞춘_열은_비례해_넓히고_480에서_멈춘다() {
        let mut l = layout(plain(&["a", "b"]), json!([]));
        l.measure(&[("a".into(), 100.0), ("b".into(), 200.0)]);
        l.measure(&[("a".into(), 60.0), ("b".into(), f64::NAN)]);
        assert_eq!(l.arrange(600.0), [200.0, 400.0]);
        assert_eq!(l.arrange(2000.0), [480.0, 480.0]);
        // 폭이 모자라면 줄이지 않는다.
        assert_eq!(l.arrange(50.0), [100.0, 200.0]);
        assert_eq!(l.arrange(f64::NAN), [100.0, 200.0]);
        assert_eq!(l.arrange(-1.0), [100.0, 200.0]);
        assert_eq!(l.arrange(f64::INFINITY), [480.0, 480.0]);
    }

    #[test]
    fn 반올림한_합계는_폭과_같다() {
        let mut l = layout(
            json!([{ "key": "a", "flex": 1 }, { "key": "b", "flex": 1 }, { "key": "c", "flex": 1 }]),
            json!([]),
        );
        assert_eq!(l.arrange(1000.0), [333.0, 333.0, 334.0]);
        let many: Value = (0..200)
            .map(|n| json!({ "key": format!("c{n}"), "flex": 1e308, "minWidth": 0 }))
            .collect();
        let widths = layout(many, json!([])).arrange(1099.0);
        assert_eq!(widths.iter().sum::<f64>(), 1099.0);
        assert!(widths.iter().all(|w| *w == 5.0 || *w == 6.0));
    }

    fn deep() -> Layout {
        let mut columns = plain(&["city", "street", "zip", "x", "must"]);
        if let Some(must) = columns.get_mut(4) {
            *must = json!({ "key": "must", "hideable": false });
        }
        layout(
            columns,
            json!([{ "key": "g1", "representative": "city", "children": [
                { "key": "g2", "children": [{ "key": "g3", "children": [{ "key": "g4", "children": [
                    { "key": "g5", "children": [
                        { "key": "g6", "representative": "street", "children": ["city", "street", "zip"] }
                    ] }
                ] }] }] },
                "x", "must"
            ] }]),
        )
    }

    #[test]
    fn 여섯_단계에서_접었다_펴도_하위_접힘과_숨김이_남는다() {
        let mut l = deep();
        assert_eq!(l.snapshot().header.len(), 7);
        assert!(l.set_hidden("zip", true));
        assert!(l.set_collapsed("g6", true));
        assert_eq!(visible(&l), keys(&["street", "x", "must"]));
        assert!(l.set_collapsed("g1", true));
        assert_eq!(visible(&l), keys(&["city", "must"]));
        assert!(l.set_collapsed("g1", false));
        assert_eq!(visible(&l), keys(&["street", "x", "must"]));
        assert!(l.set_collapsed("g6", false));
        assert_eq!(visible(&l), keys(&["city", "street", "x", "must"]));
    }

    #[test]
    fn 대표_열의_권한을_회수하면_다음_열을_쓰고_드러나지_않는다() {
        let mut l = deep();
        assert!(l.set_collapsed("g1", true));
        l.set_allowed(&keys(&["street", "zip", "x", "must"]));
        assert_eq!(visible(&l), keys(&["street", "must"]));
        assert_eq!(l.arrange(400.0).len(), 2);
        let shown = serde_json::to_string(&l.snapshot()).unwrap();
        assert!(!shown.contains("city"));
        assert!(!l.set_hidden("city", true));
        assert!(!l.resize("city", 100.0));
        l.set_allowed(&keys(&["city", "street", "zip", "x", "must"]));
        assert_eq!(visible(&l), keys(&["city", "must"]));

        l.set_allowed(&[]);
        let empty = l.snapshot();
        assert!(empty.visible.is_empty() && empty.header.is_empty() && empty.items.is_empty());
    }

    #[test]
    fn 머리글은_줄마다_칸과_병합을_준다() {
        let l = layout(
            plain(&["a", "b", "c"]),
            json!([{ "key": "g", "children": ["c", "b"] }]),
        );
        let snapshot = l.snapshot();
        // 묶음은 첫 열(b)의 자리에 놓는다.
        assert_eq!(snapshot.visible, keys(&["a", "c", "b"]));
        let spans: Vec<Vec<(&str, usize, usize)>> = snapshot
            .header
            .iter()
            .map(|row| {
                row.iter()
                    .map(|c| (c.key.as_str(), c.colspan, c.rowspan))
                    .collect()
            })
            .collect();
        assert_eq!(
            spans,
            [
                vec![("a", 1, 2), ("g", 2, 1)],
                vec![("c", 1, 1), ("b", 1, 1)]
            ]
        );
    }

    #[test]
    fn 옮길_수_없는_열은_건너가지_못한다() {
        let mut l = layout(
            json!([{ "key": "a" }, { "key": "b", "movable": false }, { "key": "c" },
                   { "key": "d" }, { "key": "e", "movable": false }, { "key": "f" }]),
            json!([{ "key": "g", "children": ["d", "e"] }]),
        );
        assert!(!l.move_to(&col("a"), &col("c"), true));
        assert!(!l.move_to(&col("b"), &col("a"), false));
        assert!(!l.step(&col("a"), false));
        assert!(!l.step(&col("a"), true));
        assert!(!l.step(&col("c"), false));
        // 다른 부모로는 옮기지 않는다.
        assert!(!l.move_to(&col("c"), &col("d"), true));
        // 이미 그 자리면 바뀌지 않는다.
        assert!(!l.can_move(&col("c"), &group("g"), false));
        // 옮길 수 없는 열이 든 묶음은 옮길 수 있다.
        assert!(l.step(&group("g"), false));
        assert_eq!(visible(&l), keys(&["a", "b", "d", "e", "c", "f"]));
        assert!(!l.step(&col("d"), true));
        assert!(l.move_to(&col("f"), &group("g"), false));
        assert_eq!(visible(&l), keys(&["a", "b", "f", "d", "e", "c"]));
    }

    #[test]
    fn 볼_수_없는_열은_이웃에서_빠지고_권한이_돌아오면_제약을_되찾는다() {
        let mut l = layout(
            json!([{ "key": "a" }, { "key": "secret" }, { "key": "c" }]),
            json!([]),
        );
        l.set_allowed(&keys(&["a", "c"]));
        assert!(l.step(&col("a"), true));
        assert_eq!(visible(&l), keys(&["c", "a"]));
        l.set_allowed(&keys(&["a", "secret", "c"]));
        assert_eq!(visible(&l), keys(&["secret", "c", "a"]));

        let mut l = layout(
            json!([{ "key": "a" }, { "key": "lock", "movable": false }, { "key": "c" }]),
            json!([]),
        );
        l.set_allowed(&keys(&["a", "c"]));
        assert!(l.step(&col("a"), true));
        l.set_allowed(&keys(&["a", "lock", "c"]));
        assert_eq!(visible(&l), keys(&["a", "lock", "c"]));
    }

    #[test]
    fn 마지막으로_보이는_열은_숨기지_않는다() {
        let mut l = layout(
            json!([{ "key": "a" }, { "key": "b" }, { "key": "c", "hideable": false }]),
            json!([]),
        );
        assert!(!l.set_hidden("c", true));
        l.set_allowed(&keys(&["a", "b"]));
        assert!(l.set_hidden("a", true));
        assert!(!l.set_hidden("b", true));
        assert!(l.set_hidden("a", false));
    }

    #[test]
    fn 상태를_저장하고_새_열이_생겨도_복원한다() {
        let groups = json!([{ "key": "g", "children": ["c", "d"] }]);
        let mut l = layout(plain(&["a", "b", "c", "d"]), groups);
        assert!(l.step(&col("b"), false));
        assert!(l.step(&col("d"), false));
        assert!(l.set_hidden("a", true));
        assert!(l.set_collapsed("g", true));
        assert!(l.fit(&[("b".into(), 120.0)]));
        let saved = serde_json::to_string(&l.state()).unwrap();
        let state: State = serde_json::from_str(&saved).unwrap();

        let mut same = l.clone();
        same.reset();
        assert_eq!(visible(&same), keys(&["a", "b", "c", "d"]));
        same.restore(&state);
        assert_eq!(same.state(), l.state());

        // 열 b가 옮길 수 없게 되고, 새 열 n과 새 숨김 열 h가 생기고, d는 묶음에서 나왔다.
        let mut next = layout(
            json!([{ "key": "a" }, { "key": "n" }, { "key": "b", "movable": false },
                   { "key": "h", "hidden": true }, { "key": "c" }, { "key": "d" }]),
            json!([{ "key": "g2", "children": ["c"] }]),
        );
        next.restore(&state);
        let order: Vec<String> = next
            .snapshot()
            .items
            .iter()
            .map(|i| i.key.clone())
            .collect();
        assert_eq!(order, keys(&["a", "n", "b", "h", "g2", "c", "d"]));
        assert_eq!(visible(&next), keys(&["n", "b", "c", "d"]));
        assert_eq!(next.state().widths.get("b"), Some(&120.0));
        assert!(next.state().collapsed.is_empty());
    }

    #[test]
    fn 복원해도_보이는_열은_남는다() {
        let mut l = layout(plain(&["a", "b"]), json!([]));
        let mut state = l.state();
        state.hidden = keys(&["a", "b", "gone"]);
        state.widths.insert("a".into(), -3.0);
        state.widths.insert("gone".into(), 100.0);
        l.restore(&state);
        assert_eq!(visible(&l), keys(&["a"]));
        assert!(l.state().widths.is_empty());
    }

    #[test]
    fn 잘못된_설정은_위치를_알린다() {
        let path =
            |columns: Value, groups: Value| build(columns, groups).unwrap_err().path.unwrap();
        let one = |column: Value| path(json!([column]), json!([]));
        assert_eq!(
            one(json!({ "key": "a", "width": 1, "flex": 1 })),
            "columns[0].flex"
        );
        assert_eq!(one(json!({ "key": "a", "flex": 0 })), "columns[0].flex");
        assert_eq!(one(json!({ "key": "a", "width": -1 })), "columns[0].width");
        assert_eq!(
            one(json!({ "key": "a", "maxWidth": 20 })),
            "columns[0].maxWidth"
        );
        assert_eq!(
            one(json!({ "key": "a", "hidden": true, "hideable": false })),
            "columns[0].hidden"
        );
        assert_eq!(path(plain(&["a", "a"]), json!([])), "columns[1].key");
        let two = |groups: Value| path(plain(&["a", "b"]), groups);
        assert_eq!(
            two(json!([{ "key": "g", "children": ["a", "z"] }])),
            "columnGroups[0].children[1]"
        );
        assert_eq!(
            two(json!([{ "key": "g", "children": ["a"] }, { "key": "h", "children": ["a"] }])),
            "columnGroups[1].children[0]"
        );
        assert_eq!(
            two(json!([{ "key": "g", "children": [] }])),
            "columnGroups[0].children"
        );
        assert_eq!(
            two(json!([{ "key": "g", "children": ["a"], "representative": "b" }])),
            "columnGroups[0].representative"
        );
        assert_eq!(
            two(json!([{ "key": "g", "children": [{ "key": "g", "children": ["a"] }] }])),
            "columnGroups[0].children[0].key"
        );
    }

    #[test]
    fn 묶음_깊이는_64까지다() {
        let nested = |depth: usize| {
            let mut node = Node::Column("a".into());
            for level in 0..depth {
                node = Node::Group(Group {
                    key: format!("g{level}"),
                    children: vec![node],
                    representative: None,
                    collapsed: false,
                    collapsible: true,
                });
            }
            let Node::Group(group) = node else {
                panic!("묶음이 아니다");
            };
            Layout::new(serde_json::from_value(plain(&["a"])).unwrap(), vec![group])
        };
        assert_eq!(nested(64).unwrap().snapshot().header.len(), 65);
        assert!(nested(65).is_err());
    }

    #[test]
    fn 볼_수_없는_열은_내보내는_상태에서_빠지고_남은_열은_보인다() {
        let groups = json!([{ "key": "g", "children": ["c", "d"] }]);
        let mut l = layout(plain(&["a", "b", "c", "d"]), groups);
        assert!(l.set_hidden("b", true));
        assert!(l.set_collapsed("g", true));
        assert!(l.fit(&[("c".into(), 90.0), ("a".into(), 80.0)]));
        let full = l.state();
        l.set_allowed(&keys(&["a", "b"]));
        let shared = l.shareable();
        assert_eq!(shared.widths.keys().collect::<Vec<_>>(), ["a"]);
        assert!(shared.collapsed.is_empty());
        assert_eq!(
            shared.order,
            vec![Node::Column("a".into()), Node::Column("b".into())]
        );
        assert_eq!(l.state(), full);
        // 숨긴 열만 볼 수 있으면 그 열을 보인다.
        l.set_allowed(&keys(&["b"]));
        assert_eq!(visible(&l), keys(&["b"]));
    }

    fn space(total: f64) -> PinSpace {
        PinSpace {
            total,
            check: 40.0,
            ratio: 0.7,
            center: 200.0,
            columns: None,
        }
    }

    #[test]
    fn 고정한_열은_양쪽에_모이고_풀면_제자리로_간다() {
        let mut layout = layout(
            json!([{ "key": "a" }, { "key": "b" }, { "key": "c" }, { "key": "d" },
                { "key": "e", "pin": { "side": "right", "required": true } }]),
            json!([{ "key": "g", "children": ["b", "c", "d"] }]),
        );
        assert!(layout.pin(&keys(&["c", "a"]), Some(Side::Left)));
        let snapshot = layout.snapshot();
        assert_eq!(snapshot.visible, ["a", "c", "b", "d", "e"]);
        assert_eq!((snapshot.left, snapshot.right), (2, 1));
        // 갈라진 묶음은 양쪽에 제목이 있다.
        let top: Vec<(&str, usize)> = snapshot.header[0]
            .iter()
            .map(|cell| (cell.key.as_str(), cell.colspan))
            .collect();
        assert_eq!(top, [("a", 1), ("g", 1), ("g", 2), ("e", 1)]);
        let starts: Vec<usize> = snapshot.header[0].iter().map(|cell| cell.start).collect();
        assert_eq!(starts, [0, 1, 2, 4]);
        let state = layout.state();
        // 필수 고정은 사용자가 바꿀 수 없다.
        assert!(!layout.pin(&keys(&["e"]), None));
        assert!(layout.pin(&keys(&["c", "a", "e"]), None));
        assert_eq!(layout.snapshot().visible, ["a", "b", "c", "d", "e"]);
        layout.restore(&state);
        assert_eq!(layout.snapshot().visible, ["a", "c", "b", "d", "e"]);
        layout.set_allowed(&keys(&["a", "b", "e"]));
        assert_eq!(layout.snapshot().visible, ["a", "b", "e"]);
        assert!(
            !layout
                .shareable()
                .pins
                .unwrap()
                .iter()
                .any(|pin| pin.key == "c")
        );
    }

    #[test]
    fn ac353_좁아지면_잠시_풀고_넓어지면_되돌린다() {
        let mut layout = layout(
            json!([
                { "key": "a", "width": 100, "pin": { "side": "left", "priority": 2 } },
                { "key": "b", "width": 100, "pin": { "side": "left" } },
                { "key": "c", "width": 100 },
                { "key": "d", "width": 100, "pin": { "side": "right", "required": true } }
            ]),
            json!([]),
        );
        layout.arrange(400.0);
        assert!(!layout.fit_pins(&space(600.0), false));
        assert!(!layout.pins_over(&space(600.0)));
        assert!(layout.fit_pins(&space(500.0), false));
        assert_eq!(layout.snapshot().visible, ["a", "b", "c", "d"]);
        assert_eq!(layout.snapshot().released, ["b"]);
        assert!(layout.pins_over(&space(500.0)));
        layout.fit_pins(&space(100.0), false);
        assert_eq!(layout.snapshot().released, ["a", "b"]);
        assert!(layout.fit_pins(&space(600.0), false));
        assert!(layout.snapshot().released.is_empty());
        // 접으면 필수 고정만 남는다. 고정한 순서는 그대로다.
        assert!(layout.fit_pins(&space(600.0), true));
        assert_eq!(layout.snapshot().released, ["a", "b"]);
        assert!(layout.pins_over(&PinSpace {
            columns: Some(2),
            ..space(900.0)
        }));
    }
}
