//! 조건부 서식의 판정. 규약은 `docs/columns.md`의 '조건부 서식' 절이다.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::BTreeMap;

use omgr_query::{Field, FieldType, FormatTest, Mark, Value, evaluate};
use serde_json::{Value as Json, json};

fn field(kind: FieldType) -> Field {
    Field {
        key: "k".into(),
        kind,
        searchable: false,
        filterable: false,
        sortable: false,
        parents: BTreeMap::new(),
    }
}

fn values(input: Json) -> Vec<Value> {
    serde_json::from_value(input).unwrap()
}

fn test(input: Json) -> FormatTest {
    serde_json::from_value(input).unwrap()
}

/// 기준 자료와 표시할 셀이 같다.
fn marks(kind: FieldType, rule: Json, cells: Json) -> Vec<Mark> {
    let cells = values(cells);
    evaluate(&field(kind), &test(rule), &cells, &cells).unwrap()
}

/// 맞은 셀의 순번.
fn found(kind: FieldType, rule: Json, cells: Json) -> Vec<usize> {
    marks(kind, rule, cells)
        .into_iter()
        .enumerate()
        .filter_map(|(index, mark)| (mark == Mark::Yes).then_some(index))
        .collect()
}

#[test]
fn compares_like_conditions_even_on_unfilterable_columns() {
    let number = json!({"rule": {"op": "gte", "value": 10}});
    assert_eq!(
        found(FieldType::Number, number, json!([9, 10, null, "11", 12])),
        [1, 4]
    );
    let date = json!({"rule": {"op": "onOrBefore", "value": "2026-03-01"}});
    let dates = json!(["2026-03-01T23:00:00Z", "2026-03-02", ""]);
    assert_eq!(found(FieldType::Date, date, dates), [0]);
    let text = json!({"rule": {"op": "contains", "value": "app"}});
    assert_eq!(found(FieldType::Text, text, json!(["Apple", "배"])), [0]);
    let empty = json!({"rule": {"op": "empty"}});
    assert_eq!(
        found(FieldType::Text, empty, json!(["", null, "a"])),
        [0, 1]
    );
}

#[test]
fn includes_child_departments() {
    let mut org = field(FieldType::Org);
    org.parents = BTreeMap::from([("영업1".into(), "영업".into())]);
    let rule = test(json!({"rule": {"op": "in", "values": ["영업"], "includeChildren": true}}));
    let cells = values(json!(["영업1", "지원"]));
    let marks = evaluate(&org, &rule, &[], &cells).unwrap();
    assert_eq!(marks, [Mark::Yes, Mark::No]);
}

#[test]
fn ranks_keep_ties_and_skip_empty_values() {
    let cells = json!([5, null, 9, 9, 7, "", 1]);
    let top = |count| found(FieldType::Number, json!({ "top": count }), cells.clone());
    assert_eq!(top(1), [2, 3]);
    assert_eq!(top(3), [2, 3, 4]);
    assert_eq!(top(100), [0, 2, 3, 4, 6]);
    assert_eq!(
        found(FieldType::Number, json!({"bottom": 2}), cells.clone()),
        [0, 6]
    );
    assert!(found(FieldType::Number, json!({"top": 2}), json!([null])).is_empty());
}

#[test]
fn average_uses_the_scope() {
    let side = |side: &str, cells| found(FieldType::Number, json!({ "average": side }), cells);
    assert_eq!(side("above", json!([1, 2, 6, null])), [2]);
    assert_eq!(side("below", json!([1, 2, 6, null])), [0, 1]);
    assert!(side("above", json!([0.1, 0.1, 0.1])).is_empty());
    assert!(side("below", json!([0.1, 0.1, 0.1])).is_empty());
    let marks = evaluate(
        &field(FieldType::Number),
        &test(json!({"average": "above"})),
        &values(json!([10, 20])),
        &values(json!([16, 14])),
    )
    .unwrap();
    assert_eq!(marks, [Mark::Yes, Mark::No]);
}

#[test]
fn duplicates_ignore_case_and_empty_values() {
    let cells = json!(["Apple", "apple", "배", "", "", null, null]);
    assert_eq!(
        found(FieldType::Text, json!("duplicate"), cells.clone()),
        [0, 1]
    );
    assert_eq!(found(FieldType::Text, json!("unique"), cells), [2]);
    assert_eq!(
        found(FieldType::Number, json!("duplicate"), json!([0, -0.0, 1])),
        [0, 1]
    );
}

#[test]
fn positions_between_the_smallest_and_largest() {
    use Mark::{No, Ratio, Span, Step};
    let number = FieldType::Number;
    assert_eq!(
        marks(number, json!("scale"), json!([10, 20, null, 30])),
        [Ratio(0.0), Ratio(0.5), No, Ratio(1.0)]
    );
    assert_eq!(
        marks(number, json!("scale"), json!([7, 7])),
        [Ratio(0.5), Ratio(0.5)]
    );
    assert_eq!(
        marks(number, json!("scale"), json!([-1e308, 1e308])),
        [Ratio(0.0), Ratio(1.0)]
    );
    assert_eq!(
        marks(number, json!("bar"), json!([10, 30])),
        [Span { from: 0.0, to: 0.0 }, Span { from: 0.0, to: 1.0 }]
    );
    assert_eq!(
        marks(number, json!("bar"), json!([-10, 0, 30])),
        [
            Span {
                from: 0.0,
                to: 0.25
            },
            Span {
                from: 0.25,
                to: 0.25
            },
            Span {
                from: 0.25,
                to: 1.0
            }
        ]
    );
    // 모두 음수이면 0은 오른쪽 끝이다.
    assert_eq!(
        marks(number, json!("bar"), json!([-4, -2])),
        [Span { from: 0.0, to: 1.0 }, Span { from: 0.5, to: 1.0 }]
    );
    assert_eq!(
        marks(number, json!("steps"), json!([0, 4, 5, 9])),
        [Step(0), Step(1), Step(1), Step(2)]
    );
    assert_eq!(marks(number, json!("steps"), json!([3])), [Step(1)]);
}

#[test]
fn rejects_tests_that_do_not_fit_the_column() {
    let path = |kind, rule| {
        evaluate(&field(kind), &test(rule), &[], &[])
            .unwrap_err()
            .path
    };
    for rule in [
        json!({"top": 1}),
        json!({"average": "above"}),
        json!("scale"),
        json!("bar"),
        json!("steps"),
    ] {
        assert_eq!(path(FieldType::Text, rule), "test");
    }
    assert_eq!(path(FieldType::Number, json!({"top": 0})), "test");
    assert_eq!(
        path(FieldType::Text, json!({"rule": {"op": "gt", "value": 1}})),
        "test.op"
    );
    assert_eq!(
        path(
            FieldType::Number,
            json!({"rule": {"op": "gt", "value": "a"}})
        ),
        "test.value"
    );
}

#[test]
fn a_hundred_thousand_rows() {
    let cells: Vec<Value> = (0..100_000)
        .map(|n| Value::Number(f64::from(n % 1000)))
        .collect();
    for rule in [
        json!({"top": 10}),
        json!("duplicate"),
        json!("bar"),
        json!({"average": "below"}),
    ] {
        let marks = evaluate(&field(FieldType::Number), &test(rule), &cells, &cells).unwrap();
        assert_eq!(marks.len(), cells.len());
    }
}
