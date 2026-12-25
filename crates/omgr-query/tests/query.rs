//! 규약(`docs/data.md`)의 검색, 조건, 정렬 규칙.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::BTreeMap;

use omgr_query::{
    Calendar, Condition, Direction, Field, FieldType, Invalid, Query, Rows, Rule, Sort, Table,
    Value, ValueRef, highlight, run,
};
use serde_json::{Value as Json, json};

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

/// 유형마다 열 하나씩. 조직은 `본사 > 영업 > 영업1`과 `본사 > 지원`이다.
fn fields() -> Vec<Field> {
    let mut fields = vec![
        field("name", FieldType::Text),
        field("quantity", FieldType::Number),
        field("shipped", FieldType::Date),
        field("category", FieldType::Select),
        field("dept", FieldType::Org),
        field("owner", FieldType::User),
    ];
    fields[4].parents = [("영업", "본사"), ("영업1", "영업"), ("지원", "본사")]
        .map(|(child, parent)| (child.into(), parent.into()))
        .into();
    fields
}

fn table(rows: Json) -> Table {
    let rows: Vec<Vec<Value>> = serde_json::from_value(rows).unwrap();
    let width = rows.first().map_or(0, Vec::len);
    let columns = (0..width)
        .map(|column| rows.iter().map(|row| row[column].clone()).collect())
        .collect();
    Table::new(
        (1..=rows.len()).map(|n| format!("{n:02}")).collect(),
        columns,
    )
    .unwrap()
}

/// 01~06번 주문. 06번은 모두 빈 값이다.
fn orders() -> Table {
    table(json!([
        ["Apple 상자", 3, "2026-03-01", "도서", "영업", "kim"],
        [
            "apple",
            5,
            "2026-03-02T23:59:59+09:00",
            "문구",
            "영업1",
            "lee"
        ],
        ["사과 Pineapple", 2, "2026-03-03", "도서", "지원", "kim"],
        ["배", 10, "", "문구", "본사", "park"],
        ["배 상자", 4, "2026-02-28 08:00", "식품", "외부", "Kim"],
        ["", null, null, null, null, ""],
    ]))
}

fn condition(value: Json) -> Condition {
    serde_json::from_value(value).unwrap()
}

fn sorts(list: &[(&str, Direction)]) -> Vec<Sort> {
    list.iter()
        .map(|&(key, direction)| Sort {
            key: key.into(),
            direction,
        })
        .collect()
}

fn keys(
    rows: &impl Rows,
    fields: &[Field],
    search: &str,
    condition: Option<&Condition>,
    sort: &[Sort],
) -> Vec<String> {
    let query = Query {
        search,
        filters: &BTreeMap::new(),
        condition,
        sort,
        calendar: None,
    };
    run(rows, fields, &query)
        .unwrap()
        .into_iter()
        .map(|row| rows.key(row).to_owned())
        .collect()
}

fn matching(rule: Json) -> Vec<String> {
    keys(&orders(), &fields(), "", Some(&condition(rule)), &[])
}

#[test]
fn ac138_every_type_and_operator() {
    for (rule, expected) in [
        (
            json!({ "key": "name", "op": "contains", "value": "APPLE" }),
            &["01", "02", "03"][..],
        ),
        (
            json!({ "key": "name", "op": "equals", "value": "Apple" }),
            &["02"],
        ),
        (
            json!({ "key": "name", "op": "startsWith", "value": "apple" }),
            &["01", "02"],
        ),
        (
            json!({ "key": "name", "op": "endsWith", "value": "상자" }),
            &["01", "05"],
        ),
        // 제외 조건은 빈 값을 남긴다.
        (
            json!({ "key": "name", "op": "notContains", "value": "apple" }),
            &["04", "05", "06"],
        ),
        (
            json!({ "key": "quantity", "op": "equals", "value": 5 }),
            &["02"],
        ),
        (
            json!({ "key": "quantity", "op": "gte", "value": 5 }),
            &["02", "04"],
        ),
        (
            json!({ "key": "quantity", "op": "gt", "value": 5 }),
            &["04"],
        ),
        (
            json!({ "key": "quantity", "op": "lte", "value": 3 }),
            &["01", "03"],
        ),
        (
            json!({ "key": "quantity", "op": "lt", "value": 3 }),
            &["03"],
        ),
        (
            json!({ "key": "quantity", "op": "between", "value": 3, "to": 5 }),
            &["01", "02", "05"],
        ),
        (
            json!({ "key": "shipped", "op": "equals", "value": "2026-03-02" }),
            &["02"],
        ),
        (
            json!({ "key": "shipped", "op": "between", "value": "2026-03-01", "to": "2026-03-02" }),
            &["01", "02"],
        ),
        // 이전과 이후는 기준일을 포함한다.
        (
            json!({ "key": "shipped", "op": "onOrBefore", "value": "2026-03-01" }),
            &["01", "05"],
        ),
        (
            json!({ "key": "shipped", "op": "onOrAfter", "value": "2026-03-02" }),
            &["02", "03"],
        ),
        (
            json!({ "key": "category", "op": "in", "values": ["식품", "문구"] }),
            &["02", "04", "05"],
        ),
        (
            json!({ "key": "dept", "op": "in", "values": ["영업"] }),
            &["01"],
        ),
        (
            json!({ "key": "dept", "op": "in", "values": ["영업"], "includeChildren": true }),
            &["01", "02"],
        ),
        (
            json!({ "key": "dept", "op": "in", "values": ["본사"], "includeChildren": true }),
            &["01", "02", "03", "04"],
        ),
        // `in`은 대소문자까지 같아야 한다.
        (
            json!({ "key": "owner", "op": "in", "values": ["kim"] }),
            &["01", "03"],
        ),
        (json!({ "key": "shipped", "op": "empty" }), &["04", "06"]),
        (
            json!({ "key": "shipped", "op": "notEmpty" }),
            &["01", "02", "03", "05"],
        ),
    ] {
        assert_eq!(matching(rule.clone()), expected, "{rule}");
    }
    for key in ["name", "quantity", "shipped", "category", "dept", "owner"] {
        assert!(matching(json!({ "key": key, "op": "empty" })).contains(&"06".to_owned()));
        assert!(!matching(json!({ "key": key, "op": "notEmpty" })).contains(&"06".to_owned()));
    }
}

#[test]
fn ac138_or_group_is_combined_with_and() {
    let either = json!({ "any": [
        { "key": "category", "op": "in", "values": ["도서"] },
        { "key": "category", "op": "in", "values": ["문구"] },
    ] });
    let enough = json!({ "key": "quantity", "op": "gte", "value": 3 });
    let shipped = json!({ "key": "shipped", "op": "notEmpty" });
    assert_eq!(
        matching(json!({ "all": [either, enough, shipped] })),
        ["01", "02"]
    );
    // 괄호를 옮기면 결과가 달라진다.
    assert_eq!(
        matching(json!({ "any": [
            { "key": "category", "op": "in", "values": ["도서"] },
            { "all": [{ "key": "category", "op": "in", "values": ["문구"] }, enough, shipped] },
        ] })),
        ["01", "02", "03"]
    );
}

#[test]
fn values_of_another_type_and_blank_text() {
    let rows = table(json!([[7], ["7"], [" "], [true], [null], [""]]));
    let matching = |kind, rule| keys(&rows, &[field("v", kind)], "", Some(&condition(rule)), &[]);
    let text = FieldType::Text;
    assert_eq!(
        matching(text, json!({ "key": "v", "op": "contains", "value": "7" })),
        ["02"]
    );
    assert_eq!(
        matching(
            text,
            json!({ "key": "v", "op": "notContains", "value": "7" })
        ),
        ["03", "05", "06"]
    );
    assert_eq!(
        matching(
            FieldType::Number,
            json!({ "key": "v", "op": "equals", "value": 7 })
        ),
        ["01"]
    );
    // 글자 열에서도 값을 골라 찾는다. 앞뒤의 빈칸까지 같아야 한다.
    assert_eq!(
        matching(
            text,
            json!({ "key": "v", "op": "in", "values": ["7", " "] })
        ),
        ["02", "03"]
    );
    // 참과 거짓으로 묶은 차트의 항목은 글자로 온다.
    assert_eq!(
        matching(text, json!({ "key": "v", "op": "in", "values": ["true"] })),
        ["04"]
    );
    // 공백만 있는 문자열과 자료형이 다른 값도 값이 있는 것이다.
    assert_eq!(
        matching(text, json!({ "key": "v", "op": "empty" })),
        ["05", "06"]
    );
    assert_eq!(
        matching(text, json!({ "key": "v", "op": "notEmpty" })),
        ["01", "02", "03", "04"]
    );

    let dates = table(json!([
        ["2026-02-29"],
        ["2024-02-29"],
        ["2024-02-291"],
        ["어제"],
        [20240229]
    ]));
    let rule = condition(json!({ "key": "v", "op": "onOrAfter", "value": "2000-01-01" }));
    assert_eq!(
        keys(&dates, &[field("v", FieldType::Date)], "", Some(&rule), &[]),
        ["02"]
    );
}

#[test]
fn org_cycle_ends() {
    let mut dept = field("dept", FieldType::Org);
    dept.parents = [("a", "b"), ("b", "a"), ("c", "c")]
        .map(|(child, parent)| (child.into(), parent.into()))
        .into();
    let rows = table(json!([["a"], ["b"], ["c"]]));
    let rule =
        condition(json!({ "key": "dept", "op": "in", "values": ["a"], "includeChildren": true }));
    assert_eq!(keys(&rows, &[dept], "", Some(&rule), &[]), ["01", "02"]);
}

#[test]
fn check_reports_where_the_condition_is_wrong() {
    let mut fields = fields();
    fields.push(Field {
        filterable: false,
        ..field("secret", FieldType::Text)
    });
    let ok = json!({ "key": "name", "op": "contains", "value": "가" });
    for (rule, path) in [
        (json!({ "key": "none", "op": "empty" }), ".key"),
        (json!({ "key": "secret", "op": "empty" }), ".key"),
        (json!({ "key": "name", "op": "gte", "value": 1 }), ".op"),
        (
            json!({ "key": "quantity", "op": "in", "values": ["1"] }),
            ".op",
        ),
        (
            json!({ "key": "quantity", "op": "contains", "value": "1" }),
            ".op",
        ),
        (
            json!({ "key": "shipped", "op": "gte", "value": "2026-01-01" }),
            ".op",
        ),
        (
            json!({ "key": "category", "op": "equals", "value": "a" }),
            ".op",
        ),
        (json!({ "key": "name", "op": "contains" }), ".value"),
        (
            json!({ "key": "name", "op": "contains", "value": "" }),
            ".value",
        ),
        (
            json!({ "key": "name", "op": "contains", "value": 3 }),
            ".value",
        ),
        (
            json!({ "key": "quantity", "op": "gte", "value": "3" }),
            ".value",
        ),
        (
            json!({ "key": "shipped", "op": "equals", "value": "2026-02-29" }),
            ".value",
        ),
        (
            json!({ "key": "shipped", "op": "equals", "value": "2026-3-1" }),
            ".value",
        ),
        (
            json!({ "key": "shipped", "op": "equals", "value": "2026-03-01T00:00" }),
            ".value",
        ),
        (
            json!({ "key": "quantity", "op": "between", "value": 3 }),
            ".to",
        ),
        (
            json!({ "key": "quantity", "op": "between", "value": 3, "to": 2 }),
            ".to",
        ),
        (
            json!({ "key": "shipped", "op": "between", "value": "2026-03-02", "to": "2026-03-01" }),
            ".to",
        ),
        (
            json!({ "key": "quantity", "op": "gte", "value": 3, "to": 5 }),
            ".to",
        ),
        (json!({ "key": "category", "op": "in" }), ".values"),
        (
            json!({ "key": "category", "op": "in", "values": [] }),
            ".values",
        ),
        (
            json!({ "key": "category", "op": "in", "values": ["a", ""] }),
            ".values[1]",
        ),
        (
            json!({ "key": "category", "op": "in", "values": ["a"], "includeChildren": true }),
            ".includeChildren",
        ),
        (
            json!({ "key": "name", "op": "empty", "value": "a" }),
            ".value",
        ),
    ] {
        let alone = condition(rule.clone()).check(&fields).unwrap_err();
        assert_eq!(alone.path, format!("condition{path}"), "{rule}");
        let nested = condition(json!({ "all": [ok, { "any": [rule, ok] }] }));
        assert_eq!(
            nested.check(&fields).unwrap_err().path,
            format!("condition.all[1].any[0]{path}")
        );
    }
    // Rust에서 바로 만든 조건도 유한하지 않은 숫자를 막는다.
    let Condition::Rule(rule) = condition(json!({ "key": "quantity", "op": "gte", "value": 1 }))
    else {
        panic!("조건 하나여야 한다");
    };
    let rule = Condition::Rule(Rule {
        value: Some(Value::Number(f64::NAN)),
        ..rule
    });
    assert_eq!(rule.check(&fields).unwrap_err().path, "condition.value");
}

fn nested(depth: usize) -> Json {
    (0..depth).fold(
        json!({ "key": "name", "op": "empty" }),
        |inner, _| json!({ "all": [inner] }),
    )
}

#[test]
fn depth_and_count_limits() {
    assert!(condition(nested(5)).check(&fields()).is_ok());
    let deep = condition(nested(6)).check(&fields()).unwrap_err();
    assert_eq!(deep.path, "condition.all[0].all[0].all[0].all[0].all[0]");
    let rules = |count| json!({ "any": vec![json!({ "key": "name", "op": "empty" }); count] });
    assert!(condition(rules(50)).check(&fields()).is_ok());
    assert_eq!(
        condition(rules(51)).check(&fields()).unwrap_err().path,
        "condition.any[50]"
    );

    // 정리하면 얕아지는 입력은 32단계까지 읽고, 그보다 깊으면 읽는 도중에 멈춘다.
    assert!(serde_json::from_value::<Condition>(nested(32)).is_ok());
    assert!(serde_json::from_value::<Condition>(nested(33)).is_err());
    let text = format!("{}{}", r#"{"all":["#.repeat(100_000), "]}".repeat(100_000));
    assert!(serde_json::from_str::<Condition>(&text).is_err());
}

#[test]
fn malformed_conditions_are_not_read() {
    for broken in [
        json!({}),
        json!([]),
        json!("all"),
        json!({ "key": "name" }),
        json!({ "op": "empty" }),
        json!({ "key": "name", "op": "like", "value": "a" }),
        json!({ "key": "name", "op": "empty", "extra": 1 }),
        json!({ "key": "name", "op": "contains", "value": { "all": [] } }),
        json!({ "key": "name", "op": "in", "values": [1] }),
        json!({ "all": null }),
        json!({ "all": [], "any": [] }),
        json!({ "all": [], "key": "name" }),
        json!({ "all": [], "value": 1 }),
        json!({ "all": [{ "key": "name" }] }),
    ] {
        assert!(
            serde_json::from_value::<Condition>(broken.clone()).is_err(),
            "{broken}"
        );
    }
    assert!(serde_json::from_str::<Condition>(r#"{"key":"a","key":"b","op":"empty"}"#).is_err());

    // null은 없는 값과 같고, 다시 쓰면 없는 항목은 남지 않는다.
    let read = condition(
        json!({ "op": "in", "key": "dept", "value": null, "to": null,
        "values": ["a"], "includeChildren": null }),
    );
    assert_eq!(
        serde_json::to_value(&read).unwrap(),
        json!({ "key": "dept", "op": "in", "values": ["a"] })
    );
    let full = json!({ "all": [
        { "key": "dept", "op": "in", "values": ["a"], "includeChildren": true },
        { "any": [{ "key": "quantity", "op": "between", "value": 1.5, "to": 2.5 }] },
    ] });
    assert_eq!(serde_json::to_value(condition(full.clone())).unwrap(), full);
}

#[test]
fn values_reject_nan_and_infinity() {
    use serde::Deserialize;
    use serde::de::value::{Error, F64Deserializer};
    for number in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert!(Value::deserialize(F64Deserializer::<Error>::new(number)).is_err());
        assert_eq!(
            Table::new(
                vec!["a".into(), "b".into()],
                vec![
                    vec![Value::Null, Value::Null],
                    vec![Value::Null, Value::Number(number)]
                ],
            )
            .unwrap_err()
            .path,
            "columns[1][1]"
        );
    }
    let short = Table::new(vec!["a".into()], vec![Vec::new()]).unwrap_err();
    assert_eq!(short.path, "columns[0]");
}

#[test]
fn normalize_and_remove() {
    let rule = |key: &str| json!({ "key": key, "op": "empty" });
    let (a, b, c, d) = (rule("a"), rule("b"), rule("c"), rule("d"));
    let tidy = |value: Json| {
        condition(value)
            .normalize()
            .map(|tidied| serde_json::to_value(tidied).unwrap())
    };
    assert_eq!(tidy(json!({ "all": [{ "any": [] }, { "all": [] }] })), None);
    assert_eq!(
        tidy(json!({ "any": [{ "all": [{ "any": [a] }] }, { "all": [] }] })),
        Some(a.clone())
    );
    // 하나만 남아 풀린 묶음이 바깥과 같은 종류면 다시 합친다.
    assert_eq!(
        tidy(json!({ "all": [a, { "any": [{ "all": [b, c] }] }, { "all": [d] }] })),
        Some(json!({ "all": [a, b, c, d] }))
    );
    let mixed = json!({ "all": [a, { "any": [b, c] }] });
    assert_eq!(tidy(mixed.clone()), Some(mixed.clone()));

    let remove = |value: &Json, path: &[usize]| {
        condition(value.clone())
            .remove(path)
            .map(|left| serde_json::to_value(left).unwrap())
    };
    assert_eq!(remove(&mixed, &[1, 0]), Some(json!({ "all": [a, c] })));
    assert_eq!(remove(&mixed, &[1]), Some(a.clone()));
    assert_eq!(remove(&mixed, &[0]), Some(json!({ "any": [b, c] })));
    assert_eq!(remove(&a, &[]), None);
    assert_eq!(remove(&mixed, &[]), None);
    // 없는 위치는 아무것도 지우지 않는다.
    for path in [&[2][..], &[0, 0], &[1, 5], &[1, 0, 0]] {
        assert_eq!(remove(&mixed, path), Some(mixed.clone()));
    }
    // 위치는 정리한 나무를 기준으로 한다.
    let loose = json!({ "all": [{ "all": [] }, { "all": [a, b] }, c] });
    assert_eq!(remove(&loose, &[1]), Some(json!({ "all": [a, c] })));

    let used = condition(json!({ "all": [b, { "any": [a, b] }] }));
    assert_eq!(used.keys().into_iter().collect::<Vec<_>>(), ["a", "b"]);
}

/// 빈 묶음은 정리 전에도 결과에 영향을 주지 않는다.
#[test]
fn empty_groups_do_not_change_the_result() {
    let rule = json!({ "key": "quantity", "op": "gte", "value": 5 });
    for value in [
        json!({ "any": [rule, { "all": [] }] }),
        json!({ "all": [rule, { "any": [] }] }),
    ] {
        assert_eq!(matching(value), ["02", "04"]);
    }
    assert_eq!(matching(json!({ "any": [] })).len(), 6);
}

#[test]
fn quick_search_words_initials_and_columns() {
    let rows = table(json!([
        ["김철수", "서울 창고", 100],
        ["김철호", "Busan", 200],
        ["까치", "ㄱㅅ", 100],
    ]));
    let fields = [
        field("name", FieldType::Text),
        field("place", FieldType::Text),
        Field {
            searchable: true,
            ..field("amount", FieldType::Number)
        },
    ];
    let find = |search: &str| keys(&rows, &fields, search, None, &[]);
    assert_eq!(find("  "), ["01", "02", "03"]);
    assert_eq!(find("ㄱㅊㅅ"), ["01"]);
    assert_eq!(find("김ㅊㅅ"), ["01"]);
    assert_eq!(find("ㄲ"), ["03"]);
    // 같은 글자이거나 그 초성으로 시작하는 음절이면 된다.
    assert_eq!(find("ㄱㅅ"), ["03"]);
    assert_eq!(find("ㄱ"), ["01", "02", "03"]);
    // 받침에만 쓰는 겹자음은 초성이 아니다.
    assert!(find("ㄳ").is_empty());
    // 낱말마다 다른 열에서 찾아도 되지만 모두 있어야 한다.
    assert_eq!(find("ㅊㄱ\u{3000}철수"), ["01"]);
    assert_eq!(find("BUSAN 김"), ["02"]);
    assert!(find("busan 철수").is_empty());
    assert!(find("100").is_empty());
    let hidden = [
        Field {
            searchable: false,
            ..field("name", FieldType::Text)
        },
        fields[1].clone(),
    ];
    assert!(keys(&rows, &hidden, "김철수", None, &[]).is_empty());
}

#[test]
fn highlight_uses_utf16_ranges_of_the_original() {
    for (text, search, expected) in [
        ("김철수", "ㅊㅅ", &[(1, 3)][..]),
        ("Apple apple", "APP", &[(0, 3), (6, 9)]),
        ("김철수", "", &[]),
        ("김철수", "박", &[]),
        // 겹치면 합치고, 맞닿기만 하면 나눈다.
        ("aaa", "aa", &[(0, 3)]),
        ("abcd", "abc bcd", &[(0, 4)]),
        ("가나", "가 나", &[(0, 1), (1, 2)]),
        // 보충 평면 문자는 UTF-16에서 두 자리다.
        ("😀김", "김", &[(2, 3)]),
        ("a😀b", "😀", &[(1, 3)]),
        // İ는 소문자로 바꾸면 두 글자가 되지만 원문에서는 한 자리다.
        ("İstanbul 역", "stan", &[(1, 5)]),
        ("İİ역", "역", &[(2, 3)]),
        ("aİb", "i", &[(1, 2)]),
        ("aİb", "İ", &[(1, 2)]),
        ("aİb", "\u{307}b", &[(1, 3)]),
    ] {
        assert_eq!(highlight(text, search), expected, "{text} / {search}");
    }
}

#[test]
fn sort_order_of_types_case_and_blanks() {
    let rows = table(json!([
        ["b"],
        ["Apple"],
        [""],
        [true],
        ["apple"],
        [10],
        [null],
        [-2],
        [false],
        ["가"],
    ]));
    let fields = [field("v", FieldType::Text)];
    let sorted = |direction| keys(&rows, &fields, "", None, &sorts(&[("v", direction)]));
    assert_eq!(
        sorted(Direction::Asc),
        ["08", "06", "09", "04", "02", "05", "01", "10", "03", "07"]
    );
    // 방향을 바꿔도 빈 값은 끝이고, 같은 값은 키 오름차순이다.
    assert_eq!(
        sorted(Direction::Desc),
        ["10", "01", "05", "02", "04", "09", "06", "08", "03", "07"]
    );

    let rows = table(json!([
        [1, "a"],
        [2, "b"],
        [1, "b"],
        [2, "a"],
        [null, "a"],
        [1, "b"]
    ]));
    let fields = [field("n", FieldType::Number), field("t", FieldType::Text)];
    let sort = sorts(&[("n", Direction::Desc), ("t", Direction::Asc)]);
    assert_eq!(
        keys(&rows, &fields, "", None, &sort),
        ["04", "02", "01", "03", "06", "05"]
    );
}

#[test]
fn filters_and_invalid_queries() {
    let fields = [
        field("t", FieldType::Text),
        field("n", FieldType::Number),
        Field {
            filterable: false,
            sortable: false,
            ..field("x", FieldType::Text)
        },
    ];
    let rows = table(json!([
        ["A", 3, ""],
        ["a", 3.5, ""],
        ["A", 4, ""],
        [true, 3, ""]
    ]));
    let found = |filters: &[(&str, &str)], sort: &[Sort]| {
        let filters = filters
            .iter()
            .map(|&(key, value)| (key.to_owned(), value.to_owned()))
            .collect();
        let query = Query {
            search: "",
            filters: &filters,
            condition: None,
            sort,
            calendar: None,
        };
        run(&rows, &fields, &query)
    };
    assert_eq!(found(&[("t", "A")], &[]).unwrap(), [0, 2]);
    assert_eq!(found(&[("t", "A"), ("n", "3")], &[]).unwrap(), [0]);
    assert_eq!(found(&[("n", "3.5")], &[]).unwrap(), [1]);
    assert_eq!(found(&[("t", "true")], &[]).unwrap(), [3]);
    for text in ["3.0", " 3", "NaN", ""] {
        assert!(found(&[("n", text)], &[]).unwrap().is_empty(), "{text}");
    }
    let path = |result: Result<Vec<usize>, Invalid>| result.unwrap_err().path;
    assert_eq!(path(found(&[("x", "")], &[])), "filters.x");
    assert_eq!(path(found(&[("y", "")], &[])), "filters.y");
    let asc = Direction::Asc;
    assert_eq!(path(found(&[], &sorts(&[("x", asc)]))), "sort[0].key");
    assert_eq!(
        path(found(&[], &sorts(&[("t", asc), ("t", Direction::Desc)]))),
        "sort[1].key"
    );
}

/// 서버처럼 행 단위로 보관한 자료.
struct Numbered(Vec<(String, f64)>);

impl Rows for Numbered {
    fn len(&self) -> usize {
        self.0.len()
    }

    fn key(&self, row: usize) -> &str {
        &self.0[row].0
    }

    fn value(&self, row: usize, _field: usize) -> ValueRef<'_> {
        ValueRef::Number(self.0[row].1)
    }
}

#[test]
fn ac162_columns_and_rows_give_the_same_pages() {
    let numbers: Vec<(String, f64)> = (1..=1250)
        .map(|n| (format!("ord-{n:04}"), f64::from(n)))
        .collect();
    let table = Table::new(
        numbers.iter().map(|(key, _)| key.clone()).collect(),
        vec![numbers.iter().map(|(_, n)| Value::Number(*n)).collect()],
    )
    .unwrap();
    let fields = [field("quantity", FieldType::Number)];
    let condition = condition(json!({ "key": "quantity", "op": "gte", "value": 1190 }));
    let sort = sorts(&[("quantity", Direction::Desc)]);
    let browser = keys(&table, &fields, "", Some(&condition), &sort);
    assert_eq!(browser.len(), 61);
    let sum: u32 = browser
        .iter()
        .map(|key| key[4..].parse::<u32>().unwrap())
        .sum();
    assert_eq!(sum, 74_420);
    let pages: Vec<&[String]> = browser.chunks(30).collect();
    assert_eq!(pages.len(), 3);
    assert_eq!(pages[2], ["ord-1190"]);
    assert_eq!(
        keys(&Numbered(numbers), &fields, "", Some(&condition), &sort),
        browser
    );
}

#[test]
fn dates_with_an_offset_follow_the_calendar() {
    let fields = [field("at", FieldType::Date)];
    let rows = table(json!([
        ["2026-12-31T16:00:00Z"],
        ["2026-12-31T14:59:00Z"],
        ["2027-01-01T09:30"],
        ["2027-01-01"],
        ["2027-01-01T00:30:00+14:00"],
        ["2027-01-31T15:00:00Z"],
        ["2027-01-01T99:99Z"],
        [""]
    ]));
    let seoul: Calendar = serde_json::from_value(json!({ "offsets": [[0, 540]] })).unwrap();
    let found = |rule: Json, calendar: Option<&Calendar>| {
        let condition = condition(rule);
        let query = Query {
            search: "",
            filters: &BTreeMap::new(),
            condition: Some(&condition),
            sort: &[],
            calendar,
        };
        run(&rows, &fields, &query).unwrap()
    };
    let on = |day: &str| json!({ "key": "at", "op": "equals", "value": day });
    assert_eq!(found(on("2027-01-01"), Some(&seoul)), [0, 2, 3, 6]);
    assert_eq!(found(on("2026-12-31"), Some(&seoul)), [1, 4]);
    // 달력이 없으면 저장된 글자의 날짜다.
    assert_eq!(found(on("2027-01-01"), None), [2, 3, 4, 6]);
    assert_eq!(found(on("2026-12-31"), None), [0, 1]);
    // 월말의 값은 다음 달로 넘어간다.
    let january =
        json!({ "key": "at", "op": "between", "value": "2027-01-01", "to": "2027-01-31" });
    assert_eq!(found(january.clone(), Some(&seoul)), [0, 2, 3, 6]);
    assert_eq!(found(january, None), [2, 3, 4, 5, 6]);
}

/// 여러 값을 고른 셀은 값마다 찾고, 고른 값이 없으면 빈 값이다.
#[test]
fn a_cell_with_many_values_matches_any_of_them() {
    let rows = table(json!([
        [["긴급", "Export"]],
        [["정기"]],
        [[]],
        [["Export", "긴급"]],
        ["긴급"],
    ]));
    let fields = [Field {
        searchable: true,
        ..field("tags", FieldType::Select)
    }];
    let find = |search: &str, condition: Option<Json>, sort: &[Sort]| -> Vec<usize> {
        let condition: Option<Condition> =
            condition.map(|condition| serde_json::from_value(condition).unwrap());
        let query = Query {
            search,
            filters: &BTreeMap::new(),
            condition: condition.as_ref(),
            sort,
            calendar: None,
        };
        run(&rows, &fields, &query).unwrap()
    };
    let rule = |rule: Json| find("", Some(rule), &[]);
    assert_eq!(find("export", None, &[]), [0, 3]);
    assert_eq!(
        rule(json!({"key": "tags", "op": "in", "values": ["긴급"]})),
        [0, 3, 4]
    );
    assert_eq!(rule(json!({"key": "tags", "op": "empty"})), [2]);
    // 묶음에서 고른 조합은 순서와 관계없이 같은 조합만 찾는다.
    let both = "\u{1F}Export\u{1F}긴급";
    assert_eq!(
        rule(json!({"key": "tags", "op": "in", "values": [both]})),
        [0, 3]
    );
    let sort = [Sort {
        key: "tags".into(),
        direction: Direction::Asc,
    }];
    assert_eq!(find("", None, &sort), [3, 4, 0, 1, 2]);
    let filters = BTreeMap::from([("tags".to_owned(), "정기".to_owned())]);
    let query = Query {
        search: "",
        filters: &filters,
        condition: None,
        sort: &[],
        calendar: None,
    };
    assert_eq!(run(&rows, &fields, &query).unwrap(), [1]);
}
