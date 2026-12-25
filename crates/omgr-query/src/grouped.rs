//! 묶은 결과를 펼친 줄로 보기. 원본 행 뒤에 묶음의 줄을 이어 붙여 한 목록으로 다룬다.

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};

use crate::{
    Field, GroupPlan, Groups, Invalid, Measure, Measured, Open, Query, Rows, Shape, ValueRef, run,
};

/// 결과의 묶음과 묶음마다의 키
pub struct Grouped {
    groups: Groups,
    keys: Vec<String>,
    found: Vec<usize>,
}

/// 묶음의 줄에 적을 것. 원본 행이 아니다.
#[derive(Clone, Copy, Debug, Serialize)]
pub struct GroupHeading<'a> {
    pub key: &'a str,
    pub level: usize,
    pub token: Option<&'a str>,
}

impl Grouped {
    /// `query`의 결과를 묶는다. 함께 주는 `Shape`로 줄을 펼친다.
    pub fn new(
        rows: &impl Rows,
        fields: &[Field],
        query: &Query<'_>,
        plan: &GroupPlan,
    ) -> Result<(Shape, Self), Invalid> {
        let found = run(rows, fields, query)?;
        let groups = Groups::new(rows, fields, &found, &plan.by, &plan.calendar)
            .map_err(|invalid| Invalid::at(format!("tree.group.{}", invalid.path)))?;
        let shape = Shape::grouped(rows.len(), &found, &groups);
        let keys = (0..groups.list.len()).map(|at| groups.key(at)).collect();
        Ok((
            shape,
            Self {
                groups,
                keys,
                found,
            },
        ))
    }

    /// 조건에 맞는 원본 행. 받은 정렬의 순서다.
    pub fn found(&self) -> &[usize] {
        &self.found
    }

    /// `count`는 원본 행의 수다.
    pub fn heading(&self, count: usize, line: usize) -> Option<GroupHeading<'_>> {
        let at = line.checked_sub(count)?;
        let group = self.groups.list.get(at)?;
        Some(GroupHeading {
            key: self.keys.get(at)?,
            level: group.level,
            token: group.token.as_deref(),
        })
    }

    /// `lines` 가운데 묶음의 줄마다의 집계. 원본 값으로 다시 센다.
    pub fn subtotals<'a>(
        &self,
        rows: &impl Rows,
        fields: &[Field],
        measures: &'a [Measure],
        lines: &[usize],
    ) -> Result<HashMap<usize, BTreeMap<&'a str, Measured>>, Invalid> {
        let count = rows.len();
        let wanted: Vec<usize> = lines
            .iter()
            .filter_map(|line| line.checked_sub(count))
            .collect();
        let answers = self
            .groups
            .measure(rows, fields, &self.found, &wanted, measures)?;
        let named = |answers: Vec<Measured>| {
            let keys = measures.iter().filter_map(|measure| measure.key.as_deref());
            keys.zip(answers).collect()
        };
        Ok(wanted
            .into_iter()
            .map(|at| at + count)
            .zip(answers.into_iter().map(named))
            .collect())
    }
}

/// 원본 행과 묶음의 줄. 묶지 않았으면 원본 행뿐이다.
pub struct Lines<'a, R: Rows> {
    rows: &'a R,
    grouped: Option<&'a Grouped>,
}

impl<'a, R: Rows> Lines<'a, R> {
    pub const fn new(rows: &'a R, grouped: Option<&'a Grouped>) -> Self {
        Self { rows, grouped }
    }

    pub fn name(&self, line: usize) -> &'a str {
        let Some(at) = line.checked_sub(self.rows.len()) else {
            return self.rows.key(line);
        };
        self.grouped
            .and_then(|grouped| grouped.keys.get(at))
            .map_or("", String::as_str)
    }
}

impl<R: Rows> Rows for Lines<'_, R> {
    fn len(&self) -> usize {
        self.rows.len() + self.grouped.map_or(0, |grouped| grouped.keys.len())
    }

    fn key(&self, line: usize) -> &str {
        self.name(line)
    }

    fn value(&self, line: usize, field: usize) -> ValueRef<'_> {
        if line < self.rows.len() {
            self.rows.value(line, field)
        } else {
            ValueRef::Null
        }
    }
}

/// 서버가 받는 묶기의 조건: 요청의 `tree`
#[derive(Clone, Debug, Deserialize)]
pub struct GroupAsked {
    pub group: GroupPlan,
    #[serde(default)]
    pub open: Open,
    #[serde(default)]
    pub measures: Vec<Measure>,
}

/// 펼친 줄 하나
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Line<'a> {
    /// 원본 행의 순번
    Row(usize),
    /// 묶음의 키
    Heading(&'a str),
}

/// 줄마다의 계층 정보. 표가 받는 `nodes`의 모양이다.
#[derive(Debug, Serialize)]
pub struct GroupNode<'a> {
    pub parent: Option<&'a str>,
    pub depth: u32,
    pub children: usize,
    pub leaves: u32,
    pub open: Option<bool>,
    pub at: usize,
    pub of: usize,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub rollup: BTreeMap<&'a str, Measured>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<GroupHeading<'a>>,
}

#[derive(Debug)]
pub struct GroupPage<'a> {
    pub lines: Vec<Line<'a>>,
    pub nodes: Vec<GroupNode<'a>>,
    /// 이 쪽보다 앞에 줄이 있는 상위 묶음. 바깥의 것이 먼저다.
    pub above: Vec<GroupNode<'a>>,
    /// 펼친 모든 줄의 수
    pub total: usize,
    /// 조건에 맞는 원본 행의 수
    pub matched: usize,
}

/// 서버에서 묶은 표의 한 쪽을 만든다.
pub struct GroupView {
    shape: Shape,
    grouped: Grouped,
}

impl GroupView {
    pub fn new(
        rows: &impl Rows,
        fields: &[Field],
        query: &Query<'_>,
        plan: &GroupPlan,
    ) -> Result<Self, Invalid> {
        let (shape, grouped) = Grouped::new(rows, fields, query, plan)?;
        Ok(Self { shape, grouped })
    }

    pub fn grouped(&self) -> &Grouped {
        &self.grouped
    }

    /// `from`번째 줄부터 `size`줄. 원본 행은 그 쪽에 있는 것만 담는다.
    pub fn page<'a>(
        &'a self,
        rows: &'a impl Rows,
        fields: &[Field],
        asked: &'a GroupAsked,
        from: usize,
        size: usize,
    ) -> Result<GroupPage<'a>, Invalid> {
        let (shape, count) = (&self.shape, rows.len());
        let names = Lines::new(rows, Some(&self.grouped));
        let visible = shape.visible(&names, &asked.open, None);
        let part: Vec<usize> = visible.iter().skip(from).take(size).copied().collect();
        let above = shape.above(&part);
        let lines: Vec<usize> = above.iter().chain(&part).copied().collect();
        let mut subtotals = self
            .grouped
            .subtotals(rows, fields, &asked.measures, &lines)?;
        let mut node = |line: usize| {
            let (at, of) = shape.place(line);
            GroupNode {
                parent: shape.parent(line).map(|parent| names.name(parent)),
                depth: shape.depth(line),
                children: shape.children(line).len(),
                leaves: shape.leaves(line),
                open: shape
                    .can_open(line)
                    .then(|| shape.is_open(&names, line, &asked.open)),
                at,
                of,
                rollup: subtotals.remove(&line).unwrap_or_default(),
                group: self.grouped.heading(count, line),
            }
        };
        let above = above.into_iter().map(&mut node).collect();
        let nodes: Vec<GroupNode<'_>> = part.iter().copied().map(node).collect();
        let lines = part
            .iter()
            .map(|&line| match self.grouped.heading(count, line) {
                Some(heading) => Line::Heading(heading.key),
                None => Line::Row(line),
            });
        Ok(GroupPage {
            lines: lines.collect(),
            nodes,
            above,
            total: visible.len(),
            matched: self.grouped.found.len(),
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::{FieldType, Table, Value};

    #[test]
    fn 쪽에는_묶음의_줄과_펼친_원본만_담는다() {
        let text = |text: &str| Value::Text(text.into());
        let table = Table::new(
            ["a", "b", "c"].map(str::to_owned).to_vec(),
            vec![
                vec![text("서울"), text("부산"), text("서울")],
                vec![Value::Number(1.0), Value::Number(2.0), Value::Number(3.0)],
            ],
        )
        .unwrap();
        let field = |key: &str, kind| Field {
            key: key.into(),
            kind,
            searchable: false,
            filterable: true,
            sortable: true,
            parents: BTreeMap::new(),
        };
        let fields = [
            field("region", FieldType::Text),
            field("n", FieldType::Number),
        ];
        let asked: GroupAsked = serde_json::from_value(serde_json::json!({
            "group": { "by": [{ "key": "region" }] },
            "open": { "depth": 0, "except": ["omgr:group:[\"서울\"]"] },
            "measures": [{ "key": "n", "kind": "sum" }],
        }))
        .unwrap();
        let query = Query {
            search: "",
            filters: &BTreeMap::new(),
            condition: None,
            sort: &[],
            calendar: None,
        };
        let view = GroupView::new(&table, &fields, &query, &asked.group).unwrap();
        let page = view.page(&table, &fields, &asked, 1, 2).unwrap();
        assert_eq!(
            page.lines,
            [Line::Heading("omgr:group:[\"서울\"]"), Line::Row(0)]
        );
        assert_eq!((page.total, page.matched), (4, 3));
        assert_eq!(page.nodes[0].rollup["n"], Measured::One(Value::Number(4.0)));
        assert_eq!(page.nodes[1].parent, Some("omgr:group:[\"서울\"]"));
        assert!(page.above.is_empty());
        // 묶음의 가운데에서 시작한 쪽에는 그 묶음의 소계를 함께 준다.
        let page = view.page(&table, &fields, &asked, 3, 2).unwrap();
        assert_eq!(page.lines, [Line::Row(2)]);
        assert_eq!(page.above[0].rollup["n"], Measured::One(Value::Number(4.0)));
    }
}
