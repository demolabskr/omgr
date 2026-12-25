//! 행과 열을 엇갈려 집계하는 피벗. 원본 행은 돌려주지 않는다.

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};

use crate::group::{Measured, aggregate, columns};
use crate::{
    Aggregate, Calendar, Computed, Expr, Field, GroupBy, Groups, Invalid, Measure, Rows, Value,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PivotLimits {
    /// 결과의 줄과 열. 합계는 세지 않는다.
    pub rows: usize,
    pub columns: usize,
}

impl Default for PivotLimits {
    fn default() -> Self {
        Self {
            rows: 10_000,
            columns: 200,
        }
    }
}

/// 원본 행마다 계산하는 숫자 열
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Calculated {
    pub key: String,
    /// `[열 키]`로 숫자 열을 가리킨다.
    pub expr: String,
}

/// 피벗의 한 자리. 묶음의 표기를 맨 위부터 적고 비어 있으면 그 축의 전체다.
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct PivotSpot {
    pub row: Vec<Option<String>>,
    pub column: Vec<Option<String>>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PivotPlan {
    #[serde(default)]
    pub rows: Vec<GroupBy>,
    #[serde(default)]
    pub columns: Vec<GroupBy>,
    pub values: Vec<Measure>,
    /// 행마다 계산해 축과 값에 쓰는 열
    #[serde(default)]
    pub calculated: Vec<Calculated>,
    /// 집계한 뒤에 계산하는 값. `[0]`은 `values`의 첫째다. 셀에서는 `values` 뒤에 놓는다.
    #[serde(default)]
    pub after: Vec<String>,
    #[serde(default)]
    pub calendar: Calendar,
    #[serde(default)]
    pub limits: PivotLimits,
}

/// 한 축의 묶음. 빈 경로는 전체다.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Heading {
    pub path: Vec<Option<String>>,
    /// 더 작은 묶음이 없는지
    pub leaf: bool,
}

/// 결과가 한도보다 크면 셀 없이 크기만 알린다.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PivotResult {
    /// 상위 묶음, 그 하위 묶음의 차례이고 마지막은 전체다.
    pub rows: Vec<Heading>,
    pub columns: Vec<Heading>,
    /// `cells[행][열][값]`. 그 자리에 원본 행이 없으면 빈 배열이다.
    pub cells: Vec<Vec<Vec<Measured>>>,
    /// 원본 행의 수
    pub total: usize,
    /// 한도를 넘긴 축과 그 크기
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exceeded: Option<BTreeMap<&'static str, usize>>,
}

/// 한 자리의 원본 행: 행 축의 묶음과 열 축의 묶음. `None`은 전체다.
type Spot = (Option<usize>, Option<usize>);

pub struct Pivot {
    rows: Groups,
    columns: Groups,
    members: HashMap<Spot, Vec<usize>>,
}

/// 맨 위의 묶음부터 하위 묶음을 이어 적은 차례
fn lines(groups: &Groups) -> Vec<usize> {
    let mut order = Vec::with_capacity(groups.list.len());
    let mut waiting: Vec<usize> = groups.roots.iter().rev().copied().collect();
    while let Some(at) = waiting.pop() {
        order.push(at);
        waiting.extend(groups.list[at].children.iter().rev());
    }
    order
}

/// 원본 행마다 든 묶음. 전체부터 가장 작은 묶음까지다.
fn chains(groups: &Groups, count: usize) -> Vec<Vec<Option<usize>>> {
    let mut chains = vec![vec![None]; count];
    // 상위 묶음이 하위 묶음보다 앞에 있다.
    for (at, group) in groups.list.iter().enumerate() {
        for row in &group.members {
            chains[*row].push(Some(at));
        }
    }
    chains
}

impl Pivot {
    pub fn new(
        rows: &impl Rows,
        fields: &[Field],
        found: &[usize],
        plan: &PivotPlan,
    ) -> Result<Self, Invalid> {
        let axis = |name: &str, by: &[GroupBy]| {
            Groups::new(rows, fields, found, by, &plan.calendar)
                .map_err(|invalid| Invalid::at(invalid.path.replacen("by", name, 1)))
        };
        let mut twice = std::collections::HashSet::new();
        for (name, list) in [("rows", &plan.rows), ("columns", &plan.columns)] {
            for (at, by) in list.iter().enumerate() {
                // 연도와 월처럼 단위가 다르면 같은 열을 두 번 쓸 수 있다.
                if !twice.insert((by.key.as_str(), by.unit.map(|unit| unit as u8))) {
                    return Err(Invalid::at(format!("{name}[{at}].key")));
                }
            }
        }
        Ok(Self {
            rows: axis("rows", &plan.rows)?,
            columns: axis("columns", &plan.columns)?,
            members: HashMap::new(),
        })
    }

    fn fill(&mut self, rows: &impl Rows, found: &[usize]) {
        if !self.members.is_empty() {
            return;
        }
        let down = chains(&self.rows, rows.len());
        let across = chains(&self.columns, rows.len());
        for &row in found {
            for one in &down[row] {
                for other in &across[row] {
                    self.members.entry((*one, *other)).or_default().push(row);
                }
            }
        }
    }

    pub fn result(
        &mut self,
        rows: &impl Rows,
        fields: &[Field],
        found: &[usize],
        plan: &PivotPlan,
    ) -> Result<PivotResult, Invalid> {
        let measured = columns(fields, &plan.values)
            .map_err(|invalid| Invalid::at(invalid.path.replacen("measures", "values", 1)))?;
        let after = plan.after.iter().enumerate().map(|(at, expr)| {
            let find = |name: &str| {
                let place: usize = name.parse().ok()?;
                (place < plan.values.len()).then_some(place)
            };
            Expr::new(expr, find).ok_or_else(|| Invalid::at(format!("after[{at}]")))
        });
        let after = after.collect::<Result<Vec<Expr>, Invalid>>()?;
        let headings = |groups: &Groups| {
            let mut spots: Vec<Option<usize>> = lines(groups).into_iter().map(Some).collect();
            spots.push(None);
            spots
        };
        let (down, across) = (headings(&self.rows), headings(&self.columns));
        let exceeded: BTreeMap<&'static str, usize> = [
            ("rows", down.len() - 1, plan.limits.rows),
            ("columns", across.len() - 1, plan.limits.columns),
        ]
        .into_iter()
        .filter(|(_, size, most)| size > most)
        .map(|(name, size, _)| (name, size))
        .collect();
        if !exceeded.is_empty() {
            return Ok(PivotResult {
                rows: Vec::new(),
                columns: Vec::new(),
                cells: Vec::new(),
                total: found.len(),
                exceeded: Some(exceeded),
            });
        }
        self.fill(rows, found);
        let mut sums: HashMap<(Spot, usize), f64> = HashMap::new();
        let mut sum = |spot: Spot, field: usize| {
            *sums.entry((spot, field)).or_insert_with(|| {
                let members = self.members.get(&spot).map_or(&[][..], Vec::as_slice);
                match aggregate(rows, Some(field), members, Aggregate::Sum, None) {
                    Measured::One(crate::Value::Number(sum)) => sum,
                    _ => 0.0,
                }
            })
        };
        let mut cells = Vec::with_capacity(down.len());
        for one in &down {
            let mut line = Vec::with_capacity(across.len());
            for other in &across {
                let Some(members) = self.members.get(&(*one, *other)) else {
                    line.push(Vec::new());
                    continue;
                };
                let values = plan.values.iter().zip(&measured).map(|(measure, field)| {
                    let base = match measure.kind {
                        Aggregate::Share => Some((None, None)),
                        // 상위 묶음은 행 축에서 찾고 열의 묶음은 그대로 둔다.
                        Aggregate::ShareParent => {
                            Some((one.and_then(|at| self.rows.list[at].parent), *other))
                        }
                        _ => None,
                    };
                    let base = base.zip(*field).map(|(spot, field)| sum(spot, field));
                    aggregate(rows, *field, members, measure.kind, base)
                });
                let mut values: Vec<Measured> = values.collect();
                for expr in &after {
                    let number = |at: usize| match values.get(at) {
                        Some(Measured::One(Value::Number(number))) => Some(*number),
                        _ => None,
                    };
                    let value = expr.value(number).map_or(Value::Null, Value::Number);
                    values.push(Measured::One(value));
                }
                line.push(values);
            }
            cells.push(line);
        }
        let named = |groups: &Groups, spots: Vec<Option<usize>>| {
            let heading = |spot: Option<usize>| Heading {
                path: spot.map_or_else(Vec::new, |at| {
                    let path = groups.path(at).into_iter();
                    path.map(|token| token.map(str::to_owned)).collect()
                }),
                leaf: spot.is_some_and(|at| groups.list[at].children.is_empty()),
            };
            spots.into_iter().map(heading).collect()
        };
        Ok(PivotResult {
            rows: named(&self.rows, down),
            columns: named(&self.columns, across),
            cells,
            total: found.len(),
            exceeded: None,
        })
    }

    /// 그 자리의 원본 행. 빈 경로는 그 축의 전체다. 없는 자리면 비어 있다.
    pub fn members(
        &self,
        down: &[Option<String>],
        across: &[Option<String>],
        found: &[usize],
    ) -> Vec<usize> {
        let locate = |groups: &Groups, path: &[Option<String>]| -> Option<Option<usize>> {
            let mut at: Option<usize> = None;
            for token in path {
                let level = at.map_or(&groups.roots, |at| &groups.list[at].children);
                at = Some(
                    *level
                        .iter()
                        .find(|group| groups.list[**group].token == *token)?,
                );
            }
            Some(at)
        };
        let (Some(one), Some(other)) = (locate(&self.rows, down), locate(&self.columns, across))
        else {
            return Vec::new();
        };
        let set =
            |groups: &Groups, at: Option<usize>| -> Option<std::collections::HashSet<usize>> {
                at.map(|at| groups.list[at].members.iter().copied().collect())
            };
        let (one, other) = (set(&self.rows, one), set(&self.columns, other));
        let inside = |row: &usize| {
            one.as_ref().is_none_or(|rows| rows.contains(row))
                && other.as_ref().is_none_or(|rows| rows.contains(row))
        };
        found.iter().copied().filter(inside).collect()
    }
}

/// `found`는 조회 조건에 맞는 원본 행이다.
pub fn pivot(
    rows: &impl Rows,
    fields: &[Field],
    found: &[usize],
    plan: &PivotPlan,
) -> Result<PivotResult, Invalid> {
    let (rows, fields) = with_calculated(rows, fields, plan)?;
    Pivot::new(&rows, &fields, found, plan)?.result(&rows, &fields, found, plan)
}

/// 피벗의 한 자리에 든 원본 행
pub fn pivot_rows(
    rows: &impl Rows,
    fields: &[Field],
    found: &[usize],
    plan: &PivotPlan,
    spot: &PivotSpot,
) -> Result<Vec<usize>, Invalid> {
    let (rows, fields) = with_calculated(rows, fields, plan)?;
    Ok(Pivot::new(&rows, &fields, found, plan)?.members(&spot.row, &spot.column, found))
}

fn with_calculated<'a, R: Rows>(
    rows: &'a R,
    fields: &[Field],
    plan: &PivotPlan,
) -> Result<(Computed<'a, R>, Vec<Field>), Invalid> {
    let list = plan.calculated.iter();
    Computed::new(
        rows,
        fields,
        list.map(|item| (item.key.as_str(), item.expr.as_str())),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{FieldType, Table, Value};

    fn by(key: &str) -> GroupBy {
        serde_json::from_value(serde_json::json!({ "key": key })).unwrap()
    }

    fn field(key: &str, kind: FieldType) -> Field {
        Field {
            key: key.into(),
            kind,
            searchable: false,
            filterable: true,
            sortable: true,
            parents: BTreeMap::new(),
        }
    }

    /// 배송이 끝난 주문 10건: 서울 도서 3, 서울 문구 2, 부산 도서 1, 부산 문구 4
    fn orders() -> (Table, Vec<Field>) {
        let spots = [
            ("서울", "도서", 3),
            ("서울", "문구", 2),
            ("부산", "도서", 1),
            ("부산", "문구", 4),
        ];
        let rows: Vec<(&str, &str)> = spots
            .iter()
            .flat_map(|(region, kind, count)| vec![(*region, *kind); *count])
            .collect();
        let text = |text: &str| Value::Text(text.into());
        let table = Table::new(
            (0..rows.len()).map(|at| format!("o{at}")).collect(),
            vec![
                rows.iter().map(|row| text(row.0)).collect(),
                rows.iter().map(|row| text(row.1)).collect(),
                (1..=rows.len())
                    .map(|at| Value::Number(at as f64))
                    .collect(),
            ],
        )
        .unwrap();
        let fields = vec![
            field("region", FieldType::Text),
            field("kind", FieldType::Text),
            field("amount", FieldType::Number),
        ];
        (table, fields)
    }

    fn plan(rows: &[&str], columns: &[&str], values: &[(Option<&str>, Aggregate)]) -> PivotPlan {
        PivotPlan {
            rows: rows.iter().map(|key| by(key)).collect(),
            columns: columns.iter().map(|key| by(key)).collect(),
            values: values
                .iter()
                .map(|(key, kind)| Measure {
                    key: key.map(str::to_owned),
                    kind: *kind,
                })
                .collect(),
            calculated: Vec::new(),
            after: Vec::new(),
            calendar: Calendar::default(),
            limits: PivotLimits::default(),
        }
    }

    fn table_of(plan: &PivotPlan) -> Vec<Vec<f64>> {
        let (table, fields) = orders();
        let found: Vec<usize> = (0..10).collect();
        let mut pivot = Pivot::new(&table, &fields, &found, plan).unwrap();
        let result = pivot.result(&table, &fields, &found, plan).unwrap();
        let number = |cell: &Vec<Measured>| match cell.first() {
            Some(Measured::One(Value::Number(number))) => *number,
            _ => f64::NAN,
        };
        result
            .cells
            .iter()
            .map(|line| line.iter().map(number).collect())
            .collect()
    }

    #[test]
    fn ac_229_주문_예시의_네_셀과_합계() {
        let rows = (None, Aggregate::Rows);
        // 묶음은 값의 차례다: 도서, 문구, 합계와 부산, 서울, 합계
        assert_eq!(
            table_of(&plan(&["region"], &["kind"], &[rows])),
            [[1.0, 4.0, 5.0], [3.0, 2.0, 5.0], [4.0, 6.0, 10.0]]
        );
        assert_eq!(
            table_of(&plan(&["kind"], &["region"], &[rows])),
            [[1.0, 3.0, 4.0], [4.0, 2.0, 6.0], [5.0, 5.0, 10.0]]
        );
        assert_eq!(table_of(&plan(&[], &[], &[rows])), [[10.0]]);
    }

    #[test]
    fn ac_231_자리마다의_원본_행() {
        let (table, fields) = orders();
        let found: Vec<usize> = (0..10).collect();
        let plan = plan(&["region"], &["kind"], &[(None, Aggregate::Rows)]);
        let pivot = Pivot::new(&table, &fields, &found, &plan).unwrap();
        let path = |name: &str| vec![Some(name.to_owned())];
        let count = |down: &[Option<String>], across: &[Option<String>]| {
            pivot.members(down, across, &found).len()
        };
        assert_eq!(count(&path("서울"), &path("도서")), 3);
        assert_eq!(count(&path("서울"), &[]), 5);
        assert_eq!(count(&[], &path("도서")), 4);
        assert_eq!(count(&[], &[]), 10);
        assert_eq!(count(&path("대구"), &[]), 0);
    }

    #[test]
    fn 비율의_분모는_전체와_상위_묶음이다() {
        let plan = plan(
            &["region", "kind"],
            &[],
            &[(Some("amount"), Aggregate::ShareParent)],
        );
        let cells = table_of(&plan);
        // 부산(6~10)의 합은 40, 그 가운데 도서는 6이다.
        assert_eq!(cells[1], [6.0 / 40.0]);
        assert_eq!(cells[0], [40.0 / 55.0]);
        assert_eq!(cells.last().unwrap(), &[1.0]);
    }

    #[test]
    fn 큰_결과는_크기만_알리고_잘못된_구성은_자리를_알린다() {
        let (table, fields) = orders();
        let found: Vec<usize> = (0..10).collect();
        let mut wide = plan(&["region"], &["amount"], &[(None, Aggregate::Rows)]);
        wide.limits.columns = 5;
        let mut pivot = Pivot::new(&table, &fields, &found, &wide).unwrap();
        let result = pivot.result(&table, &fields, &found, &wide).unwrap();
        assert_eq!(result.exceeded, Some(BTreeMap::from([("columns", 10)])));
        assert!(result.cells.is_empty());
        let twice = plan(&["region"], &["region"], &[]);
        let refused = Pivot::new(&table, &fields, &found, &twice).err().unwrap();
        assert_eq!(refused.path, "columns[0].key");
        let wrong = plan(&["region"], &[], &[(Some("kind"), Aggregate::Sum)]);
        let mut pivot = Pivot::new(&table, &fields, &found, &wrong).unwrap();
        let refused = pivot.result(&table, &fields, &found, &wrong).unwrap_err();
        assert_eq!(refused.path, "values[0].kind");
    }

    #[test]
    fn 계산_필드는_행마다_또는_집계한_뒤에_센다() {
        let text = |text: &str| Value::Text(text.into());
        let table = crate::Table::new(
            ["1", "2", "3"].map(str::to_owned).to_vec(),
            vec![
                vec![text("가"), text("가"), text("나")],
                vec![
                    Value::Number(100.0),
                    Value::Number(300.0),
                    Value::Number(50.0),
                ],
                vec![Value::Number(1.0), Value::Number(3.0), Value::Number(0.0)],
            ],
        )
        .unwrap();
        let fields = [
            ("g", FieldType::Text),
            ("price", FieldType::Number),
            ("count", FieldType::Number),
        ]
        .map(|(key, kind)| Field {
            key: key.into(),
            kind,
            searchable: false,
            filterable: true,
            sortable: true,
            parents: BTreeMap::new(),
        });
        let plan: PivotPlan = serde_json::from_value(serde_json::json!({
            "rows": [{ "key": "g" }],
            "calculated": [{ "key": "total", "expr": "[price] * [count]" }],
            "values": [{ "key": "total", "kind": "sum" }, { "key": "count", "kind": "sum" }],
            "after": ["[0] / [1]"],
        }))
        .unwrap();
        let answer = pivot(&table, &fields, &[0, 1, 2], &plan).unwrap();
        let one = |number: f64| Measured::One(Value::Number(number));
        // 평균의 평균이 아니라 합계끼리 나눈다. 0으로 나눈 자리는 비운다.
        assert_eq!(answer.cells[0][0], [one(1000.0), one(4.0), one(250.0)]);
        assert_eq!(
            answer.cells[1][0],
            [one(0.0), one(0.0), Measured::One(Value::Null)]
        );
        assert_eq!(answer.cells[2][0], [one(1000.0), one(4.0), one(250.0)]);
        for (name, wrong) in [
            (
                "calculated",
                serde_json::json!([{ "key": "x", "expr": "[g] + 1" }]),
            ),
            (
                "calculated",
                serde_json::json!([{ "key": "price", "expr": "1" }]),
            ),
            ("after", serde_json::json!(["[2]"])),
        ] {
            let mut plan = serde_json::to_value(&plan).unwrap();
            plan[name] = wrong;
            let plan = serde_json::from_value(plan).unwrap();
            assert!(
                pivot(&table, &fields, &[0], &plan)
                    .unwrap_err()
                    .path
                    .starts_with(name)
            );
        }
    }
}
