//! 브라우저 처리에서 쓰는 자료. 검색과 정렬은 서버와 같은 `omgr-query`가 한다.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use omgr_core::{Condition, Sort};
use omgr_query::{
    Calendar, Field, FormatTest, Invalid, Mark, PivotPlan, PivotSpot, Query, Rows, Stats, Table,
    Totals, Tree, Value, ValueRef, evaluate, highlight, pivot, pivot_rows, run,
};
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

use super::formats::Judged;
use super::tree::{Branches, TreeRequest};
use super::{json, parse, throw};

const INVALID: omgr_core::ErrorCode = omgr_core::ErrorCode::QueryInvalid;

#[derive(Debug, Clone, PartialEq, Deserialize)]
struct Request {
    search: String,
    filters: BTreeMap<String, String>,
    #[serde(default)]
    condition: Option<Condition>,
    sort: Vec<Sort>,
    #[serde(default)]
    tree: Option<omgr_query::TreePlan>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Paging {
    page: u32,
    page_size: u32,
    /// 계층에서 경로로 더한 행까지 달라는 뜻이다. 직접 고른 행을 찾을 때 쓴다.
    #[serde(default)]
    whole: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Wanted {
    columns: BTreeSet<String>,
    #[serde(default)]
    keys: Option<BTreeSet<String>>,
    #[serde(default)]
    excluded_keys: BTreeSet<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    /// 받은 배열에서의 순번.
    rows: Vec<usize>,
    total: usize,
}

/// 배열 하나. 마지막 조건의 결과를 기억해 쪽만 바꿀 때는 다시 계산하지 않는다.
#[wasm_bindgen]
pub struct LocalTable {
    fields: Vec<Field>,
    table: Table,
    last: Option<(Request, Vec<usize>)>,
    /// 마지막 조건의 결과 전체에 대한 서식 판정. 열과 판정 방식으로 찾는다.
    marks: BTreeMap<(usize, String), Vec<Mark>>,
    tree: Option<Tree>,
    branches: Option<Branches>,
    /// 날짜 조건을 견줄 시간대
    calendar: Option<Calendar>,
}

impl LocalTable {
    fn create(fields: &str, rows: u32) -> Result<Self, String> {
        let fields: Vec<Field> = parse(fields, omgr_core::Error::option("columns"))?;
        let table = Table::with_capacity(fields.len(), rows as usize);
        Ok(Self {
            fields,
            table,
            last: None,
            marks: BTreeMap::new(),
            tree: None,
            branches: None,
            calendar: None,
        })
    }

    fn add(&mut self, keys: &str, columns: &str) -> Result<(), String> {
        let option = |path: &str| omgr_core::Error::option(path);
        let keys = parse(keys, option("rows"))?;
        let columns: Vec<Vec<Value>> = parse(columns, option("rows"))?;
        self.last = None;
        self.branches = None;
        self.table
            .append(keys, columns)
            .map_err(|invalid| option(&invalid.path).to_string())
    }

    fn result(&mut self, request: &str) -> Result<&[usize], String> {
        let request: Request = parse(request, INVALID.into())?;
        let known = self.last.take_if(|(last, _)| *last == request);
        if known.is_none() {
            self.marks.clear();
        }
        let rows = match known {
            Some((_, rows)) => rows,
            None => {
                let query = Query {
                    search: &request.search,
                    filters: &request.filters,
                    condition: request.condition.as_ref(),
                    sort: &request.sort,
                    calendar: self.calendar.as_ref(),
                };
                let refuse = |invalid| omgr_core::Error::from(invalid).to_string();
                self.branches = match &request.tree {
                    Some(plan) => {
                        let tree = self.tree.as_ref();
                        Branches::new(&self.table, &self.fields, &query, tree, plan)
                            .map_err(refuse)?
                    }
                    None => None,
                };
                match &self.branches {
                    Some(branches) => branches.found(),
                    None => run(&self.table, &self.fields, &query).map_err(refuse)?,
                }
            }
        };
        Ok(&self.last.insert((request, rows)).1)
    }

    /// 고를 수 있는 모든 행. 계층이 아니면 조건의 결과와 같다.
    fn whole(&mut self, request: &str) -> Result<&[usize], String> {
        self.result(request)?;
        Ok(match (&self.branches, &self.last) {
            (Some(branches), _) => branches.whole(),
            (None, Some((_, rows))) => rows,
            (None, None) => &[],
        })
    }

    fn read_page(&mut self, request: &str) -> Result<String, String> {
        let paging: Paging = parse(request, INVALID.into())?;
        let result = if paging.whole {
            self.whole(request)?
        } else {
            self.result(request)?
        };
        let size = paging.page_size as usize;
        let from = (paging.page.saturating_sub(1) as usize).saturating_mul(size);
        json(&Page {
            rows: result.iter().skip(from).take(size).copied().collect(),
            total: result.len(),
        })
    }

    /// 결과 전체를 기준으로 판정하고 요청한 쪽의 몫만 돌려준다. 다른 쪽에서는 다시 판정하지 않는다.
    fn read_marks(&mut self, request: &str, key: &str, test: &str) -> Result<String, String> {
        let invalid = || omgr_core::Error::from(INVALID).to_string();
        let paging: Paging = parse(request, INVALID.into())?;
        let field = self.fields.iter().position(|field| field.key == key);
        let field = field.ok_or_else(invalid)?;
        self.result(request)?;
        if self.branches.is_some() {
            self.branches(request)?;
        }
        let name = (field, test.to_owned());
        if !self.marks.contains_key(&name) {
            let test: FormatTest = parse(test, INVALID.into())?;
            let rows = self.last.iter().flat_map(|(_, rows)| rows);
            let values: Vec<Value> = rows
                .map(|&row| self.table.value(row, field).into())
                .collect();
            let spec = self.fields.get(field).ok_or_else(invalid)?;
            let marks = evaluate(spec, &test, &values, &values)
                .map_err(|invalid| omgr_core::Error::from(invalid).to_string())?;
            self.marks.insert(name.clone(), marks);
        }
        let size = paging.page_size as usize;
        let from = (paging.page.saturating_sub(1) as usize).saturating_mul(size);
        if let Some(branches) = &self.branches {
            // 경로로 더한 행과 접힌 행이 섞여 있어 쪽의 순번으로는 찾을 수 없다.
            let marks = self.marks.get(&name).into_iter().flatten();
            let rows = self.last.iter().flat_map(|(_, rows)| rows);
            let marks: HashMap<usize, Mark> = rows.copied().zip(marks.copied()).collect();
            let shown: Vec<_> = branches
                .shown(from, size)
                .iter()
                .map(|row| marks.get(row).map(|mark| Judged(*mark)))
                .collect();
            return json(&shown);
        }
        let marks = self.marks.get(&name).into_iter().flatten();
        json(
            &marks
                .skip(from)
                .take(size)
                .map(|mark| Judged(*mark))
                .collect::<Vec<_>>(),
        )
    }

    /// 키마다 결과에서의 순번과 받은 배열에서의 순번. 결과에 없는 키는 뺀다.
    fn find_keys(&mut self, request: &str, keys: &str) -> Result<String, String> {
        let keys: BTreeSet<String> = parse(keys, INVALID.into())?;
        self.result(request)?;
        let rows = self.last.iter().flat_map(|(_, rows)| rows);
        let found: Vec<(usize, usize)> = rows
            .enumerate()
            .filter(|(_, row)| keys.contains(self.table.key(**row)))
            .take(keys.len())
            .map(|(place, row)| (place, *row))
            .collect();
        json(&found)
    }

    /// 셀을 바꾼다. 보던 순서는 다음에 `forget`을 부를 때까지 그대로다.
    fn change(&mut self, row: usize, values: &str) -> Result<(), String> {
        let values: BTreeMap<String, Value> = parse(values, omgr_core::Error::option("rows"))?;
        for (field, spec) in self.fields.iter().enumerate() {
            if let Some(value) = values.get(&spec.key) {
                self.table
                    .set(row, field, value.clone())
                    .map_err(|invalid| omgr_core::Error::option(invalid.path).to_string())?;
            }
        }
        self.marks.clear();
        Ok(())
    }

    /// 앱의 함수로 정한 순서나 조건을 담는 숫자 열을 채운다. 앞선 결과는 버린다.
    fn refill(&mut self, key: &str, values: &[f64]) -> Result<(), String> {
        let option = || omgr_core::Error::option("columns");
        let field = self.fields.iter().position(|field| field.key == key);
        let field = field.ok_or_else(|| option().to_string())?;
        self.table
            .fill(field, values)
            .map_err(|_| option().to_string())?;
        self.last = None;
        self.branches = None;
        self.marks.clear();
        Ok(())
    }

    /// 조건의 결과를 열마다 집계한다. `keys`가 있으면 그 행만, 없으면 `excluded`를 뺀 전부다.
    fn read_totals(&mut self, request: &str, wanted: &str) -> Result<String, String> {
        let wanted: Wanted = parse(wanted, INVALID.into())?;
        let rows = if wanted.keys.is_some() {
            self.whole(request)?.to_vec()
        } else {
            self.result(request)?.to_vec()
        };
        let rows: Vec<usize> = rows
            .into_iter()
            .filter(|row| {
                let key = self.table.key(*row);
                match &wanted.keys {
                    Some(keys) => keys.contains(key),
                    None => !wanted.excluded_keys.contains(key),
                }
            })
            .collect();
        let totals: BTreeMap<&str, Totals> = self
            .fields
            .iter()
            .enumerate()
            .filter(|(_, field)| wanted.columns.contains(&field.key))
            .map(|(at, field)| {
                let numbers = rows
                    .iter()
                    .filter_map(|row| match self.table.value(*row, at) {
                        ValueRef::Number(number) => Some(number),
                        _ => None,
                    });
                (field.key.as_str(), numbers.collect::<Stats>().totals())
            })
            .collect();
        json(&totals)
    }

    fn read_pivot(&mut self, request: &str, plan: &str) -> Result<String, String> {
        let refuse = |invalid| omgr_core::Error::from(invalid).to_string();
        let plan: PivotPlan = parse(plan, INVALID.into())?;
        let found = self.result(request)?.to_vec();
        json(&pivot(&self.table, &self.fields, &found, &plan).map_err(refuse)?)
    }

    fn read_spot(&mut self, request: &str, plan: &str, spot: &str) -> Result<String, String> {
        let refuse = |invalid| omgr_core::Error::from(invalid).to_string();
        let plan: PivotPlan = parse(plan, INVALID.into())?;
        let spot: PivotSpot = parse(spot, INVALID.into())?;
        let found = self.result(request)?.to_vec();
        json(&pivot_rows(&self.table, &self.fields, &found, &plan, &spot).map_err(refuse)?)
    }

    fn plant(&mut self, given: &str) -> Result<u32, String> {
        let keys = (0..self.table.len()).map(|row| self.table.key(row));
        let tree = super::tree::read(given, keys)?;
        let broken = u32::try_from(tree.broken()).unwrap_or(u32::MAX);
        self.tree = Some(tree);
        self.last = None;
        self.branches = None;
        Ok(broken)
    }

    /// 계층을 정한 자료에서만 부른다.
    fn branches(
        &mut self,
        request: &str,
    ) -> Result<(&mut Branches, &Table, Option<&Tree>), String> {
        self.result(request)?;
        let tree = self.tree.as_ref();
        match &mut self.branches {
            Some(branches) => {
                if !branches.is_paged()
                    && let Ok(asked) = serde_json::from_str::<TreeRequest>(request)
                {
                    branches
                        .page(&self.table, &self.fields, tree, &asked)
                        .map_err(|invalid| omgr_core::Error::from(invalid).to_string())?;
                }
                Ok((branches, &self.table, tree))
            }
            _ => Err(omgr_core::Error::from(INVALID).to_string()),
        }
    }

    fn keep_keys(&mut self, request: &str, keys: &str) -> Result<String, String> {
        let keys: BTreeSet<String> = parse(keys, INVALID.into())?;
        let rows = self.whole(request)?.to_vec();
        let kept: Vec<&str> = rows
            .iter()
            .map(|row| self.table.key(*row))
            .filter(|key| keys.contains(*key))
            .collect();
        json(&kept)
    }
}

fn refused(invalid: Invalid) -> JsValue {
    throw(omgr_core::Error::from(invalid).to_string())
}

#[wasm_bindgen]
impl LocalTable {
    /// 빈 표를 만든다. `rows`는 예상 행 수다. 행은 `append`로 나눠 넣고 `finish`로 마친다.
    #[wasm_bindgen(constructor)]
    pub fn new(fields: &str, rows: u32) -> Result<LocalTable, JsValue> {
        Self::create(fields, rows).map_err(throw)
    }

    /// `columns`는 `fields`와 같은 순서로 열마다 모은 값이다.
    pub fn append(&mut self, keys: &str, columns: &str) -> Result<(), JsValue> {
        self.add(keys, columns).map_err(throw)
    }

    /// 날짜 조건을 화면과 같은 시간대로 견주게 한다. 이미 낸 결과는 버린다.
    #[wasm_bindgen(js_name = setCalendar)]
    pub fn set_calendar(&mut self, calendar: &str) -> Result<(), JsValue> {
        self.calendar = Some(parse(calendar, INVALID.into()).map_err(throw)?);
        self.last = None;
        self.branches = None;
        Ok(())
    }

    pub fn finish(&mut self) {
        self.table.finish();
    }

    pub fn page(&mut self, request: &str) -> Result<String, JsValue> {
        self.read_page(request).map_err(throw)
    }

    /// 결과 전체를 기준으로 한 서식 판정 가운데 요청한 쪽의 것.
    #[wasm_bindgen(js_name = formatMarks)]
    pub fn format_marks(
        &mut self,
        request: &str,
        key: &str,
        test: &str,
    ) -> Result<String, JsValue> {
        self.read_marks(request, key, test).map_err(throw)
    }

    /// `[[결과에서의 순번, 받은 배열에서의 순번], …]`
    pub fn find(&mut self, request: &str, keys: &str) -> Result<String, JsValue> {
        self.find_keys(request, keys).map_err(throw)
    }

    /// 받은 배열에서의 순번으로 행 하나의 값을 바꾼다. `values`는 `{ 열: 값 }`이다.
    pub fn patch(&mut self, row: u32, values: &str) -> Result<(), JsValue> {
        self.change(row as usize, values).map_err(throw)
    }

    /// 숫자 열 하나를 모두 바꾼다. `NaN`은 빈 값이다.
    pub fn fill(&mut self, key: &str, values: &[f64]) -> Result<(), JsValue> {
        self.refill(key, values).map_err(throw)
    }

    /// 부모와 자식의 관계를 정한다. 최상위에 둔 잘못된 행의 수를 돌려준다.
    #[wasm_bindgen(js_name = setTree)]
    pub fn set_tree(&mut self, given: &str) -> Result<u32, JsValue> {
        self.plant(given).map_err(throw)
    }

    /// 펼친 행까지 순서대로 편 쪽과 행마다의 계층 정보.
    #[wasm_bindgen(js_name = treePage)]
    pub fn tree_page(&mut self, request: &str) -> Result<String, JsValue> {
        let asked: TreeRequest = parse(request, INVALID.into()).map_err(throw)?;
        let fields = self.fields.clone();
        let (branches, table, tree) = self.branches(request).map_err(throw)?;
        let page = branches
            .page(table, &fields, tree, &asked)
            .map_err(refused)?;
        json(&page).map_err(throw)
    }

    /// `[[키, 보이는 순번이나 null, 받은 배열에서의 순번], …]`
    #[wasm_bindgen(js_name = treeFind)]
    pub fn tree_find(&mut self, request: &str, keys: &str) -> Result<String, JsValue> {
        let keys = parse(keys, INVALID.into()).map_err(throw)?;
        let (branches, table, _) = self.branches(request).map_err(throw)?;
        json(&branches.find(table, &keys)).map_err(throw)
    }

    /// 그 행들 아래의 맨 아래 행의 순번. `null`이면 결과 전체다.
    #[wasm_bindgen(js_name = treeLeaves)]
    pub fn tree_leaves(&mut self, request: &str, keys: &str) -> Result<String, JsValue> {
        let keys: Option<BTreeSet<String>> = parse(keys, INVALID.into()).map_err(throw)?;
        let (branches, table, _) = self.branches(request).map_err(throw)?;
        json(&branches.leaves(table, keys.as_ref())).map_err(throw)
    }

    /// 받은 배열의 순번마다의 계층 정보.
    #[wasm_bindgen(js_name = treeNodes)]
    pub fn tree_nodes(&mut self, request: &str, rows: &[u32]) -> Result<String, JsValue> {
        let asked: TreeRequest = parse(request, INVALID.into()).map_err(throw)?;
        let fields = self.fields.clone();
        let rows: Vec<usize> = rows.iter().map(|row| *row as usize).collect();
        let (branches, table, tree) = self.branches(request).map_err(throw)?;
        let nodes = branches
            .nodes(table, &fields, tree, &asked, &rows)
            .map_err(refused)?;
        json(&nodes).map_err(throw)
    }

    /// 받은 배열의 순번마다 그 아래에서 고른 맨 아래 행의 수.
    #[wasm_bindgen(js_name = treePicked)]
    pub fn tree_picked(
        &mut self,
        request: &str,
        keys: &str,
        rows: &[u32],
    ) -> Result<Vec<u32>, JsValue> {
        let keys = parse(keys, INVALID.into()).map_err(throw)?;
        let (branches, table, _) = self.branches(request).map_err(throw)?;
        Ok(branches.picked(table, &keys, rows))
    }

    /// 한도 안에서 펼칠 행. `{ keys, stopped }`
    #[wasm_bindgen(js_name = treeOpen)]
    pub fn tree_open(
        &mut self,
        request: &str,
        key: Option<String>,
        levels: Option<u32>,
        limit: Option<u32>,
    ) -> Result<String, JsValue> {
        let (branches, table, _) = self.branches(request).map_err(throw)?;
        json(&branches.open(table, key.as_deref(), levels, limit)).map_err(throw)
    }

    /// 받은 배열의 순번마다의 단계. 목록에 없는 상위 행은 건너뛴다.
    #[wasm_bindgen(js_name = treeLevels)]
    pub fn tree_levels(&self, rows: &[u32]) -> Vec<u32> {
        let rows: Vec<usize> = rows.iter().map(|row| *row as usize).collect();
        self.tree
            .as_ref()
            .map_or_else(Vec::new, |tree| tree.levels(&rows))
    }

    /// 그 행들과 그 아래의 모든 행의 순번.
    #[wasm_bindgen(js_name = treeBelow)]
    pub fn tree_below(&self, rows: &[u32]) -> Vec<u32> {
        let Some(tree) = &self.tree else {
            return rows.to_vec();
        };
        let mut found = BTreeSet::new();
        for row in rows {
            found.insert(*row);
            let below = tree.below(*row as usize);
            found.extend(below.into_iter().filter_map(|row| u32::try_from(row).ok()));
        }
        found.into_iter().collect()
    }

    /// 다음 조회에서 검색과 정렬을 다시 한다.
    pub fn forget(&mut self) {
        self.last = None;
        self.branches = None;
        self.marks.clear();
    }

    /// 조건의 결과를 피벗으로 집계한다. 원본 행은 돌려주지 않는다.
    pub fn pivot(&mut self, request: &str, plan: &str) -> Result<String, JsValue> {
        self.read_pivot(request, plan).map_err(throw)
    }

    /// 피벗의 한 자리에 든 원본 행의 순번.
    #[wasm_bindgen(js_name = pivotRows)]
    pub fn pivot_rows(&mut self, request: &str, plan: &str, spot: &str) -> Result<String, JsValue> {
        self.read_spot(request, plan, spot).map_err(throw)
    }

    /// `{ 열: { count, sum, avg, min, max } }`
    pub fn totals(&mut self, request: &str, wanted: &str) -> Result<String, JsValue> {
        self.read_totals(request, wanted).map_err(throw)
    }

    /// 지금 조건에서도 결과에 있는 키만 돌려준다.
    pub fn keep(&mut self, request: &str, keys: &str) -> Result<String, JsValue> {
        self.keep_keys(request, keys).map_err(throw)
    }
}

/// 숫자 배열의 집계. 숫자가 아닌 값은 부르는 쪽이 뺀다.
#[wasm_bindgen(js_name = totalsOf)]
pub fn totals_of(numbers: Vec<f64>) -> Result<String, JsValue> {
    json(&numbers.into_iter().collect::<Stats>().totals()).map_err(throw)
}

/// 여러 글자의 강조 위치를 한 번에 구한다. `[[시작, 끝], …]`의 배열이다.
#[wasm_bindgen(js_name = highlightAll)]
pub fn highlight_all(texts: &str, search: &str) -> Result<String, JsValue> {
    let texts: Vec<String> = parse(texts, INVALID.into()).map_err(throw)?;
    let ranges: Vec<_> = texts.iter().map(|text| highlight(text, search)).collect();
    json(&ranges).map_err(throw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_share_one_result() {
        let fields = r#"[{"key":"n","type":"number","searchable":false,"filterable":true,"sortable":true,"parents":{}}]"#;
        let keys: Vec<String> = (1..=65).map(|n| format!("k{n:02}")).collect();
        let values: Vec<Vec<u32>> = vec![(1..=65).collect()];
        let mut table = LocalTable::create(fields, 65).unwrap();
        // 두 묶음으로 나눠 넣는다.
        for (part, names) in [&values[0][..40], &values[0][40..]]
            .into_iter()
            .zip([&keys[..40], &keys[40..]])
        {
            let columns = json(&[part]).unwrap();
            table.add(&json(&names).unwrap(), &columns).unwrap();
        }
        assert_eq!(
            table.add(r#"["x"]"#, "[[]]").unwrap_err(),
            "OPTION_INVALID:columns[0]"
        );
        table.finish();
        let request = |page: u32| {
            format!(
                r#"{{"search":"","filters":{{}},"condition":null,"sort":[{{"key":"n","direction":"desc"}}],"page":{page},"pageSize":30}}"#
            )
        };
        let read = |text: String| serde_json::from_str::<serde_json::Value>(&text).unwrap();
        let first = read(table.read_page(&request(1)).unwrap());
        let last = read(table.read_page(&request(3)).unwrap());
        assert_eq!(
            (&first["total"], &first["rows"][0]),
            (&65.into(), &64.into())
        );
        assert_eq!(last["rows"], serde_json::json!([4, 3, 2, 1, 0]));
        let kept = table.keep_keys(&request(1), r#"["k03","none"]"#).unwrap();
        assert_eq!(kept, r#"["k03"]"#);
        // 채운 열로 조건과 순서를 바꾸면 앞선 결과를 쓰지 않는다.
        let mut order: Vec<f64> = (0..65).map(f64::from).collect();
        order[64] = f64::NAN;
        table.refill("n", &order).unwrap();
        let first = read(table.read_page(&request(1)).unwrap());
        assert_eq!(first["rows"][0], 63);
        assert!(table.refill("none", &order).is_err());
        let order: Vec<f64> = (1..=65).map(f64::from).collect();
        table.refill("n", &order).unwrap();
        // 서식은 쪽이 아니라 결과 전체를 기준으로 판정한다.
        let top = r#"{"top":31}"#;
        let marks = read(table.read_marks(&request(2), "n", top).unwrap());
        assert_eq!(marks.as_array().map(Vec::len), Some(30));
        assert_eq!(
            (&marks[0], &marks[1]),
            (&true.into(), &serde_json::Value::Null)
        );
        let found = table.find_keys(&request(1), r#"["k03","none"]"#).unwrap();
        assert_eq!(found, "[[62,2]]");
        assert_eq!(
            table.read_marks(&request(1), "none", top).unwrap_err(),
            "QUERY_INVALID"
        );
        assert_eq!(table.read_page("secret").unwrap_err(), "QUERY_INVALID");

        // 고친 행은 다시 조회할 때까지 보던 자리에 남고 집계에는 바로 반영한다.
        table.change(64, r#"{"n":-1}"#).unwrap();
        let page = read(table.read_page(&request(1)).unwrap());
        assert_eq!(page["rows"][0], 64);
        let wanted = r#"{"columns":["n"],"keys":["k65","k64"]}"#;
        let totals = read(table.read_totals(&request(1), wanted).unwrap());
        assert_eq!(
            (&totals["n"]["sum"], &totals["n"]["count"]),
            (&63.0.into(), &2.into())
        );
        let rest = r#"{"columns":["n"],"excludedKeys":["k65"]}"#;
        let totals = read(table.read_totals(&request(1), rest).unwrap());
        assert_eq!(totals["n"]["sum"], 2080.0);
        table.forget();
        let page = read(table.read_page(&request(1)).unwrap());
        assert_eq!(page["rows"][0], 63);
        assert!(table.change(65, r#"{"n":1}"#).is_err());
    }

    #[test]
    fn a_tree_page_counts_roots_and_keeps_formats_on_the_right_rows() {
        let fields = r#"[{"key":"n","type":"number","searchable":false,"filterable":true,"sortable":true,"parents":{}}]"#;
        let mut table = LocalTable::create(fields, 5).unwrap();
        table
            .add(r#"["a","a1","a2","b","b1"]"#, "[[1,5,9,2,7]]")
            .unwrap();
        table.finish();
        let broken = table.plant(r#"{"keys":[null,"a","a","","none"]}"#).unwrap();
        assert_eq!(broken, 1);
        table.plant(r#"{"keys":[null,"a","a",null,"b"]}"#).unwrap();
        let request = |tree: &str| {
            format!(
                r#"{{"search":"","filters":{{}},"sort":[{{"key":"n","direction":"desc"}}],"page":1,"pageSize":10,"tree":{tree}}}"#
            )
        };
        let read = |text: String| serde_json::from_str::<serde_json::Value>(&text).unwrap();
        let mut page = |tree: &str| {
            let request = request(tree);
            let asked: TreeRequest = parse(&request, INVALID.into()).unwrap();
            let fields = table.fields.clone();
            let (branches, rows, tree) = table.branches(&request).unwrap();
            let page = read(json(&branches.page(rows, &fields, tree, &asked).unwrap()).unwrap());
            let marks = read(table.read_marks(&request, "n", r#"{"top":1}"#).unwrap());
            (page, marks)
        };
        let (closed, _) = page(r#"{"rollups":[{"key":"n","scope":"descendants","own":false}]}"#);
        assert_eq!(closed["rows"], serde_json::json!([3, 0]));
        assert_eq!(
            (&closed["total"], &closed["matched"]),
            (&2.into(), &5.into())
        );
        assert_eq!(closed["nodes"][1]["rollup"]["n"]["sum"], 14.0);
        assert_eq!(closed["nodes"][1]["open"], false);
        let (open, marks) = page(r#"{"page":"rows","open":{"depth":null}}"#);
        assert_eq!(open["rows"], serde_json::json!([3, 4, 0, 2, 1]));
        assert_eq!(open["total"], 5);
        // 가장 큰 값은 9다.
        assert_eq!(marks[3], true);
        let (part, _) = page(
            r#"{"page":"children","open":{"depth":null},"childPageSize":1,"childPages":{"a":2}}"#,
        );
        assert_eq!(part["rows"], serde_json::json!([3, 4, 0, 1]));
        assert_eq!(part["nodes"][2]["page"], 2);
        assert_eq!(table.tree_levels(&[1, 2, 4]), [0, 0, 0]);
        assert_eq!(table.tree_below(&[3, 1]), [1, 3, 4]);
    }

    #[test]
    fn 묶은_쪽은_묶음의_줄과_원본_행을_함께_센다() {
        let mut table = LocalTable::create(
            r#"[{"key":"region","type":"text","searchable":true,"filterable":true,"sortable":true},
                {"key":"amount","type":"number","searchable":false,"filterable":true,"sortable":true}]"#,
            4,
        )
        .unwrap();
        table
            .add(
                r#"["a","b","c","d"]"#,
                r#"[["서울","부산","서울","대전"],[30,20,10,5]]"#,
            )
            .unwrap();
        let request = |open: serde_json::Value| {
            serde_json::json!({
                "search": "", "filters": {}, "page": 1, "pageSize": 10,
                "condition": { "key": "amount", "op": "gte", "value": 10 },
                "sort": [{ "key": "amount", "direction": "asc" }],
                "tree": { "page": "rows", "open": open, "group": { "by": [{ "key": "region" }] },
                    "measures": [{ "key": "amount", "kind": "sum" }] },
            })
            .to_string()
        };
        let mut read = |open| {
            let request = request(open);
            let asked: TreeRequest = parse(&request, INVALID.into()).unwrap();
            let fields = table.fields.clone();
            let (branches, rows, tree) = table.branches(&request).unwrap();
            let text = json(&branches.page(rows, &fields, tree, &asked).unwrap()).unwrap();
            serde_json::from_str::<serde_json::Value>(&text).unwrap()
        };
        let shut = read(serde_json::json!({ "depth": 0 }));
        assert_eq!((&shut["total"], &shut["matched"]), (&2.into(), &3.into()));
        // 묶음의 순번은 처음 나온 차례이고 보이는 차례는 값의 순서다.
        assert_eq!(shut["rows"], serde_json::json!([5, 4]));
        assert_eq!(shut["nodes"][1]["group"]["token"], "서울");
        assert_eq!(shut["nodes"][1]["rollup"]["amount"], 40.0);
        let some = read(serde_json::json!({ "depth": 0, "except": ["omgr:group:[\"서울\"]"] }));
        assert_eq!(some["rows"], serde_json::json!([5, 4, 2, 0]));
        assert_eq!(some["nodes"][2]["parent"], "omgr:group:[\"서울\"]");
        // 내보내기와 선택은 원본 행만 본다.
        let whole = request(serde_json::json!({ "depth": 0 }));
        assert_eq!(table.whole(&whole).unwrap(), [2, 1, 0]);
    }
}
