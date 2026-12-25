//! 행 묶기와 통계. 묶은 표와 피벗, 브라우저와 서버가 함께 쓴다.
//!
//! 규약은 `docs/grouping.md`다. 묶음의 표기(`token`)는 자료의 값이나 달력 표기이고
//! 화면의 언어로 바꾸는 일은 부르는 쪽이 한다.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::calendar::{Calendar, Unit};
use crate::run::SortKey;
use crate::{Field, FieldType, Invalid, Rows, Stats, Value, ValueRef, list_token};

/// 묶는 단계의 수
pub const MAX_LEVELS: usize = 8;
/// 자동으로 나눌 구간의 수
const PARTS: u32 = 5;
const MAX_PARTS: u32 = 100;

/// 숫자 구간. 시작값은 넣고 끝값은 뺀다.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Steps {
    /// 자료의 범위에서 읽기 쉬운 간격을 정한다. 구간의 수는 `Auto`에 가깝게 맞춘다.
    Auto(u32),
    Every {
        size: f64,
        #[serde(default)]
        from: f64,
    },
    /// 구간을 나누는 값. 작은 것부터 적는다.
    Edges(Vec<f64>),
    /// 건수가 비슷하게 나누는 수. 4면 사분위다.
    Percentile(u32),
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct GroupBy {
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<Unit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steps: Option<Steps>,
    #[serde(default)]
    pub descending: bool,
    /// 값의 순서. 여기에 없는 값은 뒤에 값의 순서로 온다.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub order: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Aggregate {
    Sum,
    Avg,
    Min,
    Max,
    /// 빈 값을 뺀 건수.
    Count,
    /// 원본 행의 수.
    Rows,
    Median,
    /// 표본 표준편차와 분산.
    Stdev,
    Variance,
    /// 모집단 표준편차와 분산.
    StdevAll,
    VarianceAll,
    Distinct,
    /// 첫 출현을 뺀 중복.
    Duplicates,
    /// 전체와 직계 상위 묶음에서 차지하는 합계의 비율.
    Share,
    ShareParent,
    First,
    Last,
    /// 앱의 함수에 넘길 값을 그대로 준다.
    Values,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Measure {
    /// `Rows`는 열이 없어도 된다.
    #[serde(default)]
    pub key: Option<String>,
    pub kind: Aggregate,
}

/// 집계한 값. 계산할 수 없으면 `Null`이다.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Measured {
    One(Value),
    Many(Vec<Value>),
}

const NOTHING: Measured = Measured::One(Value::Null);

#[derive(Clone, Debug)]
pub struct Group {
    pub parent: Option<usize>,
    pub level: usize,
    /// 묶은 값의 표기. 빈 값이거나 읽을 수 없는 값이면 없다.
    pub token: Option<String>,
    /// 원본 행. 받은 순서다.
    pub members: Vec<usize>,
    pub children: Vec<usize>,
}

/// 한 결과를 묶은 것. 상위 묶음이 하위 묶음보다 앞에 있다.
#[derive(Clone, Debug, Default)]
pub struct Groups {
    pub list: Vec<Group>,
    pub roots: Vec<usize>,
}

/// 한 단계에서 행마다 든 묶음
struct Parts {
    of: Vec<u32>,
    tokens: Vec<Option<String>>,
    /// 묶음마다의 차례
    ranks: Vec<usize>,
}

impl Groups {
    /// `found`는 조건에 맞는 행을 정렬한 것이다.
    pub fn new(
        rows: &impl Rows,
        fields: &[Field],
        found: &[usize],
        by: &[GroupBy],
        calendar: &Calendar,
    ) -> Result<Self, Invalid> {
        if by.len() > MAX_LEVELS {
            return Err(Invalid::at("by"));
        }
        if !calendar.is_valid() {
            return Err(Invalid::at("calendar"));
        }
        let mut groups = Self::default();
        let mut above: Vec<Option<usize>> = vec![None; found.len()];
        for (level, by) in by.iter().enumerate() {
            let parts = parts(rows, fields, found, by, calendar)
                .map_err(|path| Invalid::at(format!("by[{level}]{path}")))?;
            let mut known: HashMap<(Option<usize>, u32), usize> = HashMap::new();
            let mut order: Vec<(Option<usize>, usize)> = Vec::new();
            for (at, above) in above.iter_mut().enumerate() {
                let part = parts.of[at];
                let group = *known.entry((*above, part)).or_insert_with(|| {
                    groups.list.push(Group {
                        parent: *above,
                        level,
                        token: parts.tokens[part as usize].clone(),
                        members: Vec::new(),
                        children: Vec::new(),
                    });
                    order.push((*above, parts.ranks[part as usize]));
                    groups.list.len() - 1
                });
                groups.list[group].members.push(found[at]);
                *above = Some(group);
            }
            let first = groups.list.len() - order.len();
            let mut made: Vec<usize> = (0..order.len()).collect();
            made.sort_unstable_by_key(|at| order[*at].1);
            for at in made {
                match order[at].0 {
                    Some(parent) => groups.list[parent].children.push(first + at),
                    None => groups.roots.push(first + at),
                }
            }
        }
        Ok(groups)
    }

    /// 맨 위부터 그 묶음까지의 표기
    pub fn path(&self, group: usize) -> Vec<Option<&str>> {
        let mut path = Vec::new();
        let mut at = Some(group);
        while let Some(group) = at.and_then(|at| self.list.get(at)) {
            path.push(group.token.as_deref());
            at = group.parent;
        }
        path.reverse();
        path
    }

    /// 표기의 경로로 만든 키. 원본 행의 키와 겹치지 않는다.
    pub fn key(&self, group: usize) -> String {
        let path = serde_json::to_string(&self.path(group)).unwrap_or_default();
        format!("omgr:group:{path}")
    }

    /// 묶음마다 `measures`의 차례로 집계한다. `whole`은 전체 대비 비율의 분모가 되는 행이다.
    pub fn measure(
        &self,
        rows: &impl Rows,
        fields: &[Field],
        whole: &[usize],
        wanted: &[usize],
        measures: &[Measure],
    ) -> Result<Vec<Vec<Measured>>, Invalid> {
        let columns = columns(fields, measures)?;
        let mut sums: HashMap<(Option<usize>, usize), f64> = HashMap::new();
        let mut answers = Vec::with_capacity(wanted.len());
        for &at in wanted {
            let group = &self.list[at];
            let mut row = Vec::with_capacity(measures.len());
            for (measure, field) in measures.iter().zip(&columns) {
                let of = match measure.kind {
                    Aggregate::Share => Some(None),
                    Aggregate::ShareParent => Some(group.parent),
                    _ => None,
                };
                let base = of.zip(*field).map(|(of, field)| {
                    *sums.entry((of, field)).or_insert_with(|| {
                        let members = of.map_or(whole, |of| self.list[of].members.as_slice());
                        numbers(rows, field, members)
                            .collect::<Stats>()
                            .totals()
                            .sum
                    })
                });
                row.push(aggregate(rows, *field, &group.members, measure.kind, base));
            }
            answers.push(row);
        }
        Ok(answers)
    }
}

/// 집계할 열의 순번. 숫자만 받는 집계에 다른 열을 주면 거절한다.
pub(crate) fn columns(
    fields: &[Field],
    measures: &[Measure],
) -> Result<Vec<Option<usize>>, Invalid> {
    let read = |(at, measure): (usize, &Measure)| {
        let bad = |name: &str| Invalid::at(format!("measures[{at}].{name}"));
        let Some(key) = &measure.key else {
            return if measure.kind == Aggregate::Rows {
                Ok(None)
            } else {
                Err(bad("key"))
            };
        };
        let field = fields
            .iter()
            .position(|field| field.key == *key)
            .ok_or_else(|| bad("key"))?;
        let kind = fields[field].kind;
        let fits = match measure.kind {
            Aggregate::Sum
            | Aggregate::Avg
            | Aggregate::Median
            | Aggregate::Stdev
            | Aggregate::Variance
            | Aggregate::StdevAll
            | Aggregate::VarianceAll
            | Aggregate::Share
            | Aggregate::ShareParent => kind == FieldType::Number,
            Aggregate::Min | Aggregate::Max => {
                matches!(kind, FieldType::Number | FieldType::Date)
            }
            _ => true,
        };
        fits.then_some(Some(field)).ok_or_else(|| bad("kind"))
    };
    measures.iter().enumerate().map(read).collect()
}

fn numbers<'a>(
    rows: &'a impl Rows,
    field: usize,
    members: &'a [usize],
) -> impl Iterator<Item = f64> + 'a {
    members
        .iter()
        .filter_map(move |row| match rows.value(*row, field) {
            ValueRef::Number(number) if number.is_finite() => Some(number),
            _ => None,
        })
}

/// 같은 값인지 견줄 표기. 숫자 1과 글자 "1"을 가른다.
fn same(value: ValueRef<'_>) -> (u8, String) {
    match value {
        ValueRef::Null => (0, String::new()),
        ValueRef::Bool(value) => (1, value.to_string()),
        // -0과 0은 같은 값이다.
        ValueRef::Number(value) => (2, (value + 0.0).to_string()),
        ValueRef::Text(value) => (3, value.to_owned()),
        ValueRef::List(items) => (4, list_token(items)),
    }
}

/// `base`는 비율의 분모다.
pub(crate) fn aggregate(
    rows: &impl Rows,
    field: Option<usize>,
    members: &[usize],
    kind: Aggregate,
    base: Option<f64>,
) -> Measured {
    let number = |value: f64| {
        if value.is_finite() {
            Measured::One(Value::Number(value))
        } else {
            NOTHING
        }
    };
    let count = |count: usize| Measured::One(Value::Number(count as f64));
    let Some(field) = field else {
        return count(members.len());
    };
    let filled = || {
        members
            .iter()
            .map(|row| rows.value(*row, field))
            .filter(|value| !value.is_empty())
    };
    match kind {
        Aggregate::Rows => count(members.len()),
        Aggregate::Count => count(filled().count()),
        Aggregate::Distinct | Aggregate::Duplicates => {
            let all = filled().count();
            let distinct = filled().map(same).collect::<HashSet<_>>().len();
            count(if kind == Aggregate::Distinct {
                distinct
            } else {
                all - distinct
            })
        }
        Aggregate::First => filled()
            .next()
            .map_or(NOTHING, |value| Measured::One(value.into())),
        Aggregate::Last => filled()
            .next_back()
            .map_or(NOTHING, |value| Measured::One(value.into())),
        Aggregate::Values => Measured::Many(filled().map(Value::from).collect()),
        Aggregate::Min | Aggregate::Max => {
            // 날짜는 적힌 차례가 시각의 차례다.
            let better = |best: Option<ValueRef<'_>>, value: ValueRef<'_>| {
                let ahead = match (best, value) {
                    (Some(ValueRef::Number(best)), ValueRef::Number(value)) => value < best,
                    (Some(ValueRef::Text(best)), ValueRef::Text(value)) => value < best,
                    (None, _) => return true,
                    _ => return false,
                };
                ahead == (kind == Aggregate::Min)
            };
            let mut best = None;
            for value in filled() {
                if better(best, value) {
                    best = Some(value);
                }
            }
            best.map_or(NOTHING, |value| Measured::One(value.into()))
        }
        Aggregate::Sum | Aggregate::Avg | Aggregate::Share | Aggregate::ShareParent => {
            let totals = numbers(rows, field, members).collect::<Stats>().totals();
            match kind {
                // 숫자가 하나도 없으면 0이 아니라 없는 것이다.
                _ if totals.count == 0 => NOTHING,
                Aggregate::Sum => number(totals.sum),
                Aggregate::Avg => totals.avg.map_or(NOTHING, number),
                _ => base
                    .filter(|base| *base != 0.0)
                    .map_or(NOTHING, |base| number(totals.sum / base)),
            }
        }
        Aggregate::Median => {
            let mut sorted: Vec<f64> = numbers(rows, field, members).collect();
            sorted.sort_unstable_by(f64::total_cmp);
            let middle = sorted.len() / 2;
            match (sorted.len() % 2, sorted.get(middle)) {
                (_, None) => NOTHING,
                (1, Some(value)) => number(*value),
                (_, Some(value)) => number(
                    [sorted[middle - 1], *value]
                        .into_iter()
                        .collect::<Stats>()
                        .totals()
                        .sum
                        / 2.0,
                ),
            }
        }
        Aggregate::Stdev | Aggregate::Variance | Aggregate::StdevAll | Aggregate::VarianceAll => {
            let (mut seen, mut mean, mut spread) = (0.0, 0.0, 0.0);
            for value in numbers(rows, field, members) {
                seen += 1.0;
                let off = value - mean;
                mean += off / seen;
                spread += off * (value - mean);
            }
            let sample = matches!(kind, Aggregate::Stdev | Aggregate::Variance);
            let by = if sample { seen - 1.0 } else { seen };
            if by < 1.0 {
                return NOTHING;
            }
            let variance = spread / by;
            number(if matches!(kind, Aggregate::Stdev | Aggregate::StdevAll) {
                variance.sqrt()
            } else {
                variance
            })
        }
    }
}

fn parts(
    rows: &impl Rows,
    fields: &[Field],
    found: &[usize],
    by: &GroupBy,
    calendar: &Calendar,
) -> Result<Parts, &'static str> {
    let field = fields
        .iter()
        .position(|field| field.key == by.key)
        .ok_or(".key")?;
    let kind = fields[field].kind;
    if by.unit.is_some() && (kind != FieldType::Date || by.steps.is_some()) {
        return Err(".unit");
    }
    let edges = match &by.steps {
        None => None,
        Some(_) if kind != FieldType::Number => return Err(".steps"),
        Some(steps) => Some(Edges::new(steps, numbers(rows, field, found)).ok_or(".steps")?),
    };
    // 값마다 표기를 만들지 않도록 앞서 본 값의 묶음을 기억한다.
    let mut texts: HashMap<&str, u32> = HashMap::new();
    let mut bits: HashMap<u64, u32> = HashMap::new();
    let mut known: HashMap<(u8, String), u32> = HashMap::new();
    let mut tokens: Vec<Option<String>> = Vec::new();
    // 달력과 구간은 저마다의 차례가 있고 나머지는 값의 차례다.
    let mut places: Vec<Option<f64>> = Vec::new();
    let mut samples: Vec<usize> = Vec::new();
    let mut of = Vec::with_capacity(found.len());
    for &row in found {
        let value = rows.value(row, field);
        let seen = match value {
            ValueRef::Text(text) => texts.get(text),
            ValueRef::Number(number) if edges.is_none() => bits.get(&number.to_bits()),
            _ => None,
        };
        if let Some(part) = seen {
            of.push(*part);
            continue;
        }
        let (name, token, place) = match (by.unit, &edges, value) {
            _ if value.is_empty() => ((0, String::new()), None, None),
            (Some(unit), _, ValueRef::Text(text)) => match calendar.part(text, unit) {
                Some((token, place)) => ((1, token.clone()), Some(token), Some(place as f64)),
                None => ((0, String::new()), None, None),
            },
            (None, Some(edges), ValueRef::Number(number)) => {
                let (place, from, to) = edges.at(number);
                let write =
                    |edge: Option<f64>| edge.map_or_else(String::new, |edge| edge.to_string());
                let token = format!("{}..{}", write(from), write(to));
                ((1, token.clone()), Some(token), Some(place))
            }
            (None, None, value) => {
                let name = same(value);
                let token = name.1.clone();
                (name, Some(token), None)
            }
            _ => ((0, String::new()), None, None),
        };
        let next = u32::try_from(tokens.len()).unwrap_or(u32::MAX);
        let part = *known.entry(name).or_insert_with(|| {
            tokens.push(token);
            places.push(place);
            samples.push(row);
            next
        });
        match value {
            ValueRef::Text(text) => {
                texts.insert(text, part);
            }
            ValueRef::Number(number) if edges.is_none() => {
                bits.insert(number.to_bits(), part);
            }
            _ => {}
        }
        of.push(part);
    }
    let given: HashMap<&str, usize> = by
        .order
        .iter()
        .enumerate()
        .map(|(place, value)| (value.as_str(), place))
        .collect();
    let keys: Vec<Option<SortKey<'_>>> = samples
        .iter()
        .map(|row| SortKey::new(rows.value(*row, field)))
        .collect();
    let mut order: Vec<usize> = (0..tokens.len()).collect();
    order.sort_by(|&one, &other| {
        // 빈 값은 거꾸로 놓아도 끝에 둔다.
        tokens[one]
            .is_none()
            .cmp(&tokens[other].is_none())
            .then_with(|| {
                let place = |part: usize| {
                    tokens[part]
                        .as_deref()
                        .and_then(|token| given.get(token).copied())
                        .unwrap_or(usize::MAX)
                };
                let natural = place(one)
                    .cmp(&place(other))
                    .then_with(|| {
                        places[one]
                            .partial_cmp(&places[other])
                            .unwrap_or(std::cmp::Ordering::Equal)
                    })
                    .then_with(|| {
                        if places[one].is_some() {
                            return std::cmp::Ordering::Equal;
                        }
                        keys[one]
                            .partial_cmp(&keys[other])
                            .unwrap_or(std::cmp::Ordering::Equal)
                    });
                if by.descending {
                    natural.reverse()
                } else {
                    natural
                }
            })
    });
    let mut ranks = vec![0; tokens.len()];
    for (rank, part) in order.into_iter().enumerate() {
        ranks[part] = rank;
    }
    Ok(Parts { of, tokens, ranks })
}

/// 숫자 구간의 경계
enum Edges {
    Every { size: f64, from: f64 },
    At(Vec<f64>),
}

impl Edges {
    fn new(steps: &Steps, values: impl Iterator<Item = f64>) -> Option<Self> {
        match steps {
            Steps::Every { size, from } => (size.is_finite() && *size > 0.0 && from.is_finite())
                .then_some(Self::Every {
                    size: *size,
                    from: *from,
                }),
            Steps::Edges(edges) => (!edges.is_empty()
                && edges.iter().all(|edge| edge.is_finite())
                && edges.windows(2).all(|pair| pair[0] < pair[1]))
            .then(|| Self::At(edges.clone())),
            Steps::Auto(parts) => {
                let parts = if *parts == 0 { PARTS } else { *parts };
                if parts > MAX_PARTS {
                    return None;
                }
                let (low, high) = values
                    .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), value| {
                        (low.min(value), high.max(value))
                    });
                let wide = (high - low) / f64::from(parts);
                Some(Self::Every {
                    size: if wide.is_finite() && wide > 0.0 {
                        round_step(wide)
                    } else {
                        1.0
                    },
                    from: 0.0,
                })
            }
            Steps::Percentile(parts) => {
                let parts = if *parts == 0 { 4 } else { *parts };
                if !(2..=MAX_PARTS).contains(&parts) {
                    return None;
                }
                let mut sorted: Vec<f64> = values.collect();
                sorted.sort_unstable_by(f64::total_cmp);
                let count = sorted.len();
                // 앞의 묶음에 몫만큼 넣고 다음 값에서 나눈다. 같은 값은 갈라지지 않는다.
                let mut edges: Vec<f64> = (1..parts as usize)
                    .filter_map(|part| sorted.get((part * count).div_ceil(parts as usize)).copied())
                    .filter(|edge| Some(edge) != sorted.first())
                    .collect();
                edges.dedup();
                Some(Self::At(edges))
            }
        }
    }

    /// 그 숫자가 든 구간의 차례와 두 끝
    fn at(&self, number: f64) -> (f64, Option<f64>, Option<f64>) {
        match self {
            Self::Every { size, from } => {
                let edge = |place: f64| tidy(from + place * size, *size);
                let mut place = ((number - from) / size).floor();
                // 0.3처럼 정확히 담지 못하는 간격에서는 나눈 몫이 하나 어긋날 수 있다.
                if number < edge(place) {
                    place -= 1.0;
                } else if number >= edge(place + 1.0) {
                    place += 1.0;
                }
                (place, Some(edge(place)), Some(edge(place + 1.0)))
            }
            Self::At(edges) => {
                let place = edges.partition_point(|edge| *edge <= number);
                let before = place.checked_sub(1).map(|at| edges[at]);
                (place as f64, before, edges.get(place).copied())
            }
        }
    }
}

/// 간격보다 훨씬 작은 오차를 지운다. 0.1을 세 번 더한 경계를 0.3으로 적기 위해서다.
fn tidy(edge: f64, size: f64) -> f64 {
    let digits = (9.0 - size.log10().floor()).clamp(0.0, 17.0) as usize;
    let near: f64 = format!("{edge:.digits$}").parse().unwrap_or(edge);
    near + 0.0
}

/// 1, 2, 2.5, 5와 10의 배수 가운데 `wide` 이상인 가장 작은 간격
fn round_step(wide: f64) -> f64 {
    let power = wide.log10().floor() as i32;
    let unit = |step: f64| {
        let text = format!("{step}e{power}");
        text.parse::<f64>().unwrap_or(wide)
    };
    [1.0, 2.0, 2.5, 5.0]
        .into_iter()
        .map(unit)
        .find(|step| *step >= wide)
        .unwrap_or_else(|| unit(10.0))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::Table;

    fn field(key: &str, kind: FieldType) -> Field {
        Field {
            key: key.into(),
            kind,
            searchable: true,
            filterable: true,
            sortable: true,
            parents: BTreeMap::new(),
        }
    }

    fn by(key: &str) -> GroupBy {
        GroupBy {
            key: key.into(),
            unit: None,
            steps: None,
            descending: false,
            order: Vec::new(),
        }
    }

    fn numbers(values: &[f64]) -> (Table, Vec<Field>) {
        let keys = (0..values.len()).map(|at| format!("r{at}")).collect();
        let cells = values.iter().map(|value| Value::Number(*value)).collect();
        let table = Table::new(keys, vec![cells]).unwrap();
        (table, vec![field("n", FieldType::Number)])
    }

    fn measured(values: &[f64], kind: Aggregate) -> Measured {
        let (table, _) = numbers(values);
        let all: Vec<usize> = (0..values.len()).collect();
        aggregate(&table, Some(0), &all, kind, Some(200.0))
    }

    fn one(value: f64) -> Measured {
        Measured::One(Value::Number(value))
    }

    #[test]
    fn ac_227_통계의_예시() {
        let given = [10.0, 20.0, 30.0, 40.0];
        for (kind, wanted) in [
            (Aggregate::Sum, 100.0),
            (Aggregate::Avg, 25.0),
            (Aggregate::Median, 25.0),
            (Aggregate::VarianceAll, 125.0),
            (Aggregate::Variance, 500.0 / 3.0),
            (Aggregate::StdevAll, 125.0_f64.sqrt()),
            (Aggregate::Min, 10.0),
            (Aggregate::Max, 40.0),
            (Aggregate::First, 10.0),
            (Aggregate::Last, 40.0),
            (Aggregate::Share, 0.5),
            (Aggregate::Rows, 4.0),
        ] {
            assert_eq!(measured(&given, kind), one(wanted), "{kind:?}");
        }
        // 값이 모자라면 0으로 적지 않는다.
        assert_eq!(measured(&[5.0], Aggregate::Stdev), NOTHING);
        assert_eq!(measured(&[5.0], Aggregate::StdevAll), one(0.0));
        assert_eq!(measured(&[], Aggregate::Sum), NOTHING);
    }

    #[test]
    fn ac_227_중복과_빈_값() {
        let text = |text: &str| Value::Text(text.into());
        let cells = vec![
            text("A"),
            text("A"),
            Value::Null,
            text("A"),
            text("B"),
            text(""),
        ];
        let keys = (0..6).map(|at| at.to_string()).collect();
        let table = Table::new(keys, vec![cells]).unwrap();
        let all: Vec<usize> = (0..6).collect();
        let read = |kind| aggregate(&table, Some(0), &all, kind, None);
        assert_eq!(read(Aggregate::Distinct), one(2.0));
        assert_eq!(read(Aggregate::Duplicates), one(2.0));
        assert_eq!(read(Aggregate::Count), one(4.0));
        assert_eq!(read(Aggregate::Rows), one(6.0));
    }

    fn sales() -> (Table, Vec<Field>) {
        let rows = [
            ("서울", "도서", 10.0),
            ("부산", "문구", 20.0),
            ("서울", "문구", 30.0),
            ("서울", "도서", 40.0),
        ];
        let text = |text: &str| Value::Text(text.into());
        let table = Table::new(
            (0..4).map(|at| format!("o{at}")).collect(),
            vec![
                rows.iter().map(|row| text(row.0)).collect(),
                rows.iter().map(|row| text(row.1)).collect(),
                rows.iter().map(|row| Value::Number(row.2)).collect(),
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

    fn drawn(groups: &Groups) -> Vec<String> {
        let mut lines = Vec::new();
        let mut waiting: Vec<usize> = groups.roots.iter().rev().copied().collect();
        while let Some(at) = waiting.pop() {
            let group = &groups.list[at];
            let path: Vec<&str> = groups
                .path(at)
                .iter()
                .map(|token| token.unwrap_or("-"))
                .collect();
            lines.push(format!("{} {:?}", path.join(">"), group.members));
            waiting.extend(group.children.iter().rev());
        }
        lines
    }

    #[test]
    fn ac_225_두_기준의_순서를_바꾼다() {
        let (table, fields) = sales();
        let found = [3, 2, 1, 0];
        let make = |by: &[GroupBy]| {
            Groups::new(&table, &fields, &found, by, &Calendar::default()).unwrap()
        };
        assert_eq!(
            drawn(&make(&[by("region"), by("kind")])),
            [
                "부산 [1]",
                "부산>문구 [1]",
                "서울 [3, 2, 0]",
                "서울>도서 [3, 0]",
                "서울>문구 [2]"
            ]
        );
        let turned = GroupBy {
            descending: true,
            ..by("kind")
        };
        assert_eq!(
            drawn(&make(&[turned, by("region")])),
            [
                "문구 [2, 1]",
                "문구>부산 [1]",
                "문구>서울 [2]",
                "도서 [3, 0]",
                "도서>서울 [3, 0]"
            ]
        );
        let ordered = GroupBy {
            order: vec!["서울".into()],
            ..by("region")
        };
        assert_eq!(make(&[ordered]).key(1), r#"omgr:group:["부산"]"#);
    }

    #[test]
    fn 상위_평균은_원본으로_내고_비율의_분모를_가른다() {
        let (table, fields) = sales();
        let found = [0, 1, 2, 3];
        let groups = Groups::new(
            &table,
            &fields,
            &found,
            &[by("region"), by("kind")],
            &Calendar::default(),
        )
        .unwrap();
        let measure = |kind| Measure {
            key: Some("amount".into()),
            kind,
        };
        let measures = [Aggregate::Avg, Aggregate::Share, Aggregate::ShareParent].map(measure);
        let seoul = groups.roots[1];
        let books = groups.list[seoul].children[0];
        let answers = groups
            .measure(&table, &fields, &found, &[seoul, books], &measures)
            .unwrap();
        assert_eq!(answers[0], [one(80.0 / 3.0), one(0.8), one(0.8)]);
        assert_eq!(answers[1], [one(25.0), one(0.5), one(50.0 / 80.0)]);
        let wrong = [Measure {
            key: Some("region".into()),
            kind: Aggregate::Sum,
        }];
        assert!(
            groups
                .measure(&table, &fields, &found, &[seoul], &wrong)
                .is_err()
        );
    }

    fn cut(values: &[f64], steps: Steps) -> Vec<(String, usize)> {
        let (table, fields) = numbers(values);
        let found: Vec<usize> = (0..values.len()).collect();
        let by = GroupBy {
            steps: Some(steps),
            ..by("n")
        };
        let groups = Groups::new(&table, &fields, &found, &[by], &Calendar::default()).unwrap();
        groups
            .roots
            .iter()
            .map(|at| &groups.list[*at])
            .map(|group| (group.token.clone().unwrap(), group.members.len()))
            .collect()
    }

    #[test]
    fn ac_233_네_가지_구간() {
        let named = |list: &[(&str, usize)]| -> Vec<(String, usize)> {
            list.iter()
                .map(|(name, count)| ((*name).to_owned(), *count))
                .collect()
        };
        let given = [19.9, 20.0, 29.0, 30.0, 45.0];
        assert_eq!(
            cut(&given, Steps::Edges(vec![20.0, 30.0])),
            named(&[("..20", 1), ("20..30", 2), ("30..", 2)])
        );
        assert_eq!(
            cut(
                &given,
                Steps::Every {
                    size: 10.0,
                    from: 0.0
                }
            ),
            named(&[("10..20", 1), ("20..30", 2), ("30..40", 1), ("40..50", 1)])
        );
        assert_eq!(
            cut(
                &[0.1, 0.2, 0.3, 0.7],
                Steps::Every {
                    size: 0.1,
                    from: 0.0
                }
            ),
            named(&[
                ("0.1..0.2", 1),
                ("0.2..0.3", 1),
                ("0.3..0.4", 1),
                ("0.7..0.8", 1)
            ])
        );
        assert_eq!(
            cut(&[-5.0, 12.0, 98.0], Steps::Auto(5)),
            named(&[("-25..0", 1), ("0..25", 1), ("75..100", 1)])
        );
        // 같은 값이 경계에 몰리면 한 묶음에 둔다.
        assert_eq!(
            cut(
                &[1.0, 5.0, 5.0, 5.0, 5.0, 5.0, 8.0, 9.0],
                Steps::Percentile(4)
            ),
            named(&[("..5", 1), ("5..8", 5), ("8..", 2)])
        );
        assert_eq!(cut(&[7.0; 5], Steps::Percentile(4)), named(&[("..", 5)]));
        let (table, fields) = numbers(&given);
        let bad = GroupBy {
            steps: Some(Steps::Edges(vec![30.0, 20.0])),
            ..by("n")
        };
        let refused = Groups::new(&table, &fields, &[0], &[bad], &Calendar::default());
        assert_eq!(refused.unwrap_err().path, "by[0].steps");
    }
}
