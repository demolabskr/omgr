//! 열 연결, 반영 방식과 오류 수정.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use std::sync::Arc;

use common::{from, plan, read};
use omgr_file::{
    Check, Existing, Filter, Match, Mode, Only, State, Table, compare, convert, suggest,
};
use serde_json::{Value as Json, json};

fn table(text: &str) -> Arc<Table> {
    Arc::new(
        read(text.as_bytes(), json!({"header": {"row": 1}}))
            .unwrap()
            .table,
    )
}

fn view(value: impl serde::Serialize) -> Json {
    serde_json::to_value(value).unwrap()
}

/// 정확한 이름, 별칭, 비슷한 이름과 겹친 머리글.
#[test]
fn ac215_connects_only_certain_names() {
    let targets: Vec<omgr_file::Target> = from(json!([
        {"key": "code", "title": "주문 번호", "aliases": ["No."]},
        {"key": "buyer", "title": "구매자", "aliases": ["고객명"]},
        {"key": "qty", "title": "수량"},
        {"key": "price", "title": "단가"},
        {"key": "amount", "title": "금액"},
    ]));
    let names = |list: &[&str]| {
        list.iter()
            .map(|name| (*name).to_owned())
            .collect::<Vec<_>>()
    };
    let headers = names(&[" 주문 번호 ", "고객명", "수 량", "단가", "단가 (2)", "비고"]);
    let found: Vec<_> = suggest(&headers, &targets)
        .into_iter()
        .map(|found| {
            (
                found.index,
                found.target.clone(),
                found.kind,
                found.is_certain(),
            )
        })
        .collect();
    assert_eq!(
        found,
        [
            (0, "code".into(), Match::Exact, true),
            (1, "buyer".into(), Match::Alias, true),
            (2, "qty".into(), Match::Similar, false),
            (3, "price".into(), Match::Ambiguous, false),
            (4, "price".into(), Match::Ambiguous, false),
        ]
    );
    // 대소문자와 전각의 차이는 같은 이름이다.
    assert_eq!(
        suggest(&names(&["ＣＯＤＥ"]), &targets)[0].kind,
        Match::Exact
    );
    // 제목이 같은 머리글이 있으면 별칭 쪽만 확인을 받는다.
    let both: Vec<_> = suggest(&names(&["No.", "주문 번호"]), &targets)
        .iter()
        .map(|found| found.kind)
        .collect();
    assert_eq!(both, [Match::Ambiguous, Match::Exact]);
    // 별칭 하나가 두 열에 맞는다.
    let shared: Vec<omgr_file::Target> = from(json!([
        {"key": "a", "title": "가", "aliases": ["합계"]}, {"key": "b", "title": "나", "aliases": ["합계"]},
    ]));
    let found = suggest(&names(&["합계"]), &shared);
    assert!(found.len() == 2 && found.iter().all(|found| found.kind == Match::Ambiguous));
}

/// A, B가 있고 파일에 바뀐 B와 새 C가 있을 때 다섯 방식.
#[test]
fn ac217_five_modes() {
    let table = table("코드,수량\nB,5\nC,1");
    let existing: Vec<Existing> = from(json!([{"code": "A", "qty": 1}, {"code": "B", "qty": 2}]));
    let run = |mode: Mode| {
        let mut plan = plan(json!({
            "mapping": [{"header": 0, "key": "code"}, {"header": 1, "key": "qty"}],
            "rules": [{"key": "code", "identifier": true}, {"key": "qty", "type": "number"}],
            "rowKey": "code",
        }));
        plan.mode = mode;
        let found = compare(&convert(&table, &plan), &existing, mode);
        let states: Vec<State> = found.rows.iter().map(|row| row.state).collect();
        let codes: Vec<String> = found
            .rows
            .iter()
            .flat_map(|row| {
                row.errors
                    .iter()
                    .map(|error| error.error.code.as_str().to_owned())
            })
            .collect();
        (
            states,
            codes,
            found
                .missing
                .iter()
                .map(|key| key.to_string())
                .collect::<Vec<_>>(),
            found,
        )
    };
    let (states, codes, missing, _) = run(Mode::Append);
    assert_eq!(
        (states, codes),
        (
            vec![State::Error, State::New],
            vec!["KEY_EXISTS".to_owned()]
        )
    );
    assert!(missing.is_empty());
    let (states, codes, ..) = run(Mode::Update);
    assert_eq!(
        (states, codes),
        (
            vec![State::Changed, State::Error],
            vec!["KEY_NOT_FOUND".to_owned()]
        )
    );
    let (states, codes, missing, found) = run(Mode::Upsert);
    assert_eq!(states, [State::Changed, State::New]);
    assert!(codes.is_empty() && missing.is_empty());
    assert_eq!(
        view(&found.rows[0].changes),
        json!([{"key": "qty", "before": 2, "after": 5}])
    );
    assert_eq!(
        view(found.counts),
        json!({"new": 1, "changed": 1, "same": 0, "error": 0, "missing": 0})
    );
    for mode in [Mode::Replace, Mode::Compare] {
        let (states, _, missing, found) = run(mode);
        assert_eq!(states, [State::Changed, State::New]);
        assert_eq!((missing, found.counts.missing), (vec!["A".to_owned()], 1));
    }
}

/// 표현만 다른 값은 바뀐 것이 아니다.
#[test]
fn ac211_compares_values_not_notation() {
    let table =
        table("코드,금액,일시,메모\n1,1.20,2027-01-01T09:00:00+09:00,12\n2,3,2027-01-01 09:00,");
    let converted = convert(
        &table,
        &plan(json!({
            "mapping": [{"header": 0, "key": "id"}, {"header": 1, "key": "sum"}, {"header": 2, "key": "at"}, {"header": 3, "key": "memo"}],
            "rules": [{"key": "id", "type": "number"}, {"key": "sum", "type": "number", "number": {"exact": true}}, {"key": "at", "type": "datetime"}, {"key": "memo"}],
            "rowKey": "id", "mode": "upsert",
        })),
    );
    let existing: Vec<Existing> = from(json!([
        {"id": 1, "sum": 1.2, "at": "2027-01-01T00:00:00Z", "memo": 12},
        {"id": 2, "sum": "3.0", "at": "2027-01-01T09:00:00Z", "memo": "그대로"},
    ]));
    let found = compare(&converted, &existing, Mode::Upsert);
    assert_eq!(found.rows[0].state, State::Same);
    // 시간대를 모르는 값과 아는 값은 같다고 할 수 없다. 빈 메모는 기존 값을 둔다.
    let keys: Vec<&str> = found.rows[1]
        .changes
        .iter()
        .map(|change| change.key.as_str())
        .collect();
    assert_eq!(keys, ["at"]);
}

fn order_plan(mode: &str) -> Json {
    json!({
        "rules": [{"key": "code", "identifier": true, "required": true}, {"key": "qty", "type": "number", "required": true}],
        "rowKey": "code", "mode": mode,
    })
}

fn mapping() -> Vec<omgr_file::Mapping> {
    from(json!([{"header": 0, "key": "code"}, {"header": 1, "key": "qty"}]))
}

/// 파일별 건수와 파일 사이에 겹친 키.
#[test]
fn ac214_checks_files_together() {
    let mut check = Check::new();
    check.add("주문.csv", None, table("코드,수량\nA,1\nB,2"), mapping());
    // 둘째 파일은 열의 순서가 다르다.
    let other: Vec<omgr_file::Mapping> =
        from(json!([{"header": 1, "key": "code"}, {"header": 0, "key": "qty"}]));
    check.add(
        "주문.csv",
        Some("추가"),
        table("개수,번호\n3,B\n가,C"),
        other,
    );
    let found = view(check.convert(plan(order_plan("append"))));
    assert_eq!(
        (&found["total"], &found["new"], &found["error"]),
        (&json!(4), &json!(1), &json!(3))
    );
    assert_eq!(
        found["files"],
        json!([{"file": "주문.csv", "sheet": null, "total": 2, "error": 1}, {"file": "주문.csv", "sheet": "추가", "total": 2, "error": 2}])
    );
    assert_eq!(
        found["errors"],
        json!([{"code": "KEY_DUPLICATE", "key": "code", "count": 2}, {"code": "NUMBER_INVALID", "key": "qty", "count": 1}])
    );
    let rows = view(check.rows(0, 10, Filter::Error));
    assert_eq!(
        rows[0]["cells"]["code"]["places"],
        json!([{"index": 2, "source": 1, "number": 2}])
    );
    assert_eq!(
        (&rows[1]["source"], &rows[1]["sheet"], &rows[1]["number"]),
        (&json!(1), &json!("추가"), &json!(2))
    );
    // 겹친 행 하나를 빼면 다른 하나를 반영할 수 있다.
    let affected = view(check.exclude(2, true).unwrap());
    assert_eq!(affected["counts"]["new"], 2);
    assert_eq!(
        (&affected["rows"][1]["index"], &affected["rows"][1]["state"]),
        (&json!(1), &json!("new"))
    );
    assert_eq!(view(check.exclude(2, false).unwrap())["counts"]["error"], 3);
    // 키를 고치면 겹쳤던 두 행이 모두 풀린다.
    let affected = view(check.edit(2, "code", "D").unwrap());
    assert_eq!(affected["rows"].as_array().unwrap().len(), 2);
    assert_eq!(
        (&affected["counts"]["new"], &affected["counts"]["error"]),
        (&json!(3), &json!(1))
    );
    // 다시 겹치게 고치면 두 행이 모두 오류다.
    assert_eq!(
        view(check.edit(2, "code", "A").unwrap())["counts"]["error"],
        3
    );
}

/// 100행 중 3행의 오류를 고쳐 100행을 반영한다.
#[test]
fn ac218_fixes_three_of_a_hundred() {
    let mut text = "코드,수량\n".to_owned();
    for number in 1..=100 {
        let qty = if number % 40 == 0 || number == 7 {
            "가상값".to_owned()
        } else {
            number.to_string()
        };
        text.push_str(&format!("{number:04},{qty}\n"));
    }
    let mut check = Check::new();
    check.add("주문.csv", None, table(&text), mapping());
    check.convert(plan(order_plan("append")));
    let counts = check.compare(Some(Vec::new()), Mode::Append).counts;
    assert_eq!((counts.new, counts.error), (97, 3));
    assert_eq!(
        view(check.output(Only::Valid)).as_array().unwrap().len(),
        97
    );
    assert_eq!(view(check.output(Only::All)).as_array().unwrap().len(), 100);

    let titles = from(json!({"NUMBER_INVALID": "숫자가 아닙니다", "COLUMN:qty": "주문 수량"}));
    let csv = String::from_utf8(check.errors_csv(&titles).unwrap()).unwrap();
    assert_eq!(
        csv,
        "\u{FEFF}파일,시트,행,열,까닭\r\n주문.csv,,8,주문 수량,숫자가 아닙니다\r\n주문.csv,,41,주문 수량,숫자가 아닙니다\r\n주문.csv,,81,주문 수량,숫자가 아닙니다\r\n"
    );
    assert!(!csv.contains("가상값"));

    for index in [6, 39, 79] {
        assert_eq!(
            view(check.rows(0, 1, Filter::Error))[0]["index"],
            json!(index)
        );
        // 고친 값이 또 틀리면 고친 글자를 보인다.
        let affected = view(check.edit(index, "qty", "셋").unwrap());
        let cell = &affected["rows"][0]["cells"]["qty"];
        assert_eq!(
            (&cell["value"], &cell["raw"], &cell["edited"]),
            (&json!("셋"), &json!("가상값"), &json!(true))
        );
        check.edit(index, "qty", "3").unwrap();
    }
    let output = view(check.output(Only::Valid));
    let rows = output.as_array().unwrap();
    assert_eq!(rows.len(), 100);
    assert_eq!(
        rows[6],
        json!({"index": 6, "state": "new", "key": "0007", "row": {"code": "0007", "qty": 3}})
    );
    // 방식을 바꿔 다시 바꿔도 고친 값이 남는다.
    assert_eq!(
        check
            .convert(plan(order_plan("upsert")))
            .totals
            .counts
            .error,
        0
    );
}

/// 기존 자료를 아는 표에서 보이는 앞뒤 값, 그대로 두는 값과 지울 행.
#[test]
fn shows_before_and_after() {
    let mut check = Check::new();
    let mapping = from(
        json!([{"header": 0, "key": "code"}, {"header": 1, "key": "qty"}, {"header": 2, "key": "memo"}]),
    );
    check.add(
        "a.csv",
        None,
        table("코드,수량,메모\nB,\"1,200\",\nC,2,\nD,4,"),
        mapping,
    );
    let mut order = order_plan("replace");
    order["rules"]
        .as_array_mut()
        .unwrap()
        .push(json!({"key": "memo", "default": "없음"}));
    check.convert(plan(order));
    let existing = from(json!([
        {"code": "A", "qty": 1}, {"code": "B", "qty": 3, "memo": "기존"}, {"code": "D", "qty": 4, "memo": "같음"},
    ]));
    let totals = check.compare(Some(existing), Mode::Replace);
    assert_eq!(
        view(totals),
        json!({"total": 3, "new": 1, "changed": 1, "same": 1, "error": 0, "missing": 1, "excluded": 0})
    );
    let row = view(check.rows(0, 1, Filter::Changed));
    assert_eq!(
        row[0]["cells"],
        json!({
            "code": {"value": "B"},
            "qty": {"value": 1200, "raw": "1,200", "before": 3},
            "memo": {"value": "기존", "raw": "", "kept": true},
        })
    );
    let missing = view(check.rows(0, 10, Filter::Missing));
    assert_eq!(
        (&missing[0]["key"], &missing[0]["cells"]["qty"]["value"]),
        (&json!("A"), &json!(1))
    );
    // 교체에서는 그대로인 행도 보내고, 그대로 두는 열은 보내지 않으며, 새 행은 기본값을 채운다.
    assert_eq!(
        view(check.output(Only::Valid)),
        json!([
            {"index": 0, "state": "changed", "key": "B", "row": {"code": "B", "qty": 1200}},
            {"index": 1, "state": "new", "key": "C", "row": {"code": "C", "qty": 2, "memo": "없음"}},
            {"index": 2, "state": "same", "key": "D", "row": {"code": "D", "qty": 4}},
        ])
    );
    // 뺀 행의 기존 자료는 지울 행이 되지 않는다.
    let totals = check.exclude(0, true).unwrap().counts;
    assert_eq!(
        (
            totals.counts.missing,
            totals.excluded,
            totals.counts.changed
        ),
        (1, 1, 0)
    );
    assert_eq!(check.rows(0, 10, Filter::Excluded).len(), 1);
}

/// 서버 처리 표: 기존 자료를 모르면 판단을 미루고 서버의 결과를 붙인다.
#[test]
fn takes_the_judgement_of_a_server() {
    let mut check = Check::new();
    check.add("a.csv", None, table("코드,수량\nA,1\nB,\nC,3"), mapping());
    check.convert(plan(order_plan("replace")));
    let totals = check.compare(None, Mode::Replace);
    assert_eq!((totals.counts.error, totals.counts.missing), (0, 0));
    // 빈 필수값은 기존 행일 수 있으므로 보내지 않고 서버가 정한다.
    assert_eq!(
        view(check.output(Only::All))[1]["row"],
        json!({"code": "B"})
    );
    let totals = check.mark(from(json!({
        "rows": [
            {"index": 0, "state": "changed", "changes": [{"key": "qty", "before": 9, "after": 1}]},
            {"index": 1, "state": "error", "errors": [{"key": "qty", "code": "REQUIRED"}]},
            {"index": 2, "state": "same"}, {"index": 99, "state": "new"},
        ],
        "missing": ["Z"], "missingCount": 12,
    })));
    assert_eq!(
        view(totals),
        json!({"total": 3, "new": 0, "changed": 1, "same": 1, "error": 1, "missing": 12, "excluded": 0})
    );
    assert_eq!(
        view(check.rows(0, 1, Filter::Changed))[0]["cells"]["qty"]["before"],
        9
    );
    assert_eq!(
        check.rows(0, 5, Filter::Missing)[0].key.as_deref(),
        Some("Z")
    );
    // 고치면 그 행에 알린 결과를 버린다.
    let affected = view(check.edit(1, "qty", "2").unwrap());
    assert_eq!(
        (&affected["counts"]["error"], &affected["counts"]["missing"]),
        (&json!(0), &json!(12))
    );
    check
        .fail(1, "qty", "LIMIT_OVER", "재고보다 많습니다")
        .unwrap();
    check.fail(2, "", "LOCKED", "").unwrap();
    let rows = view(check.rows(0, 5, Filter::Error));
    assert_eq!(rows[0]["cells"]["qty"]["message"], "재고보다 많습니다");
    assert_eq!(rows[1]["errors"], json!([{"code": "LOCKED"}]));
    assert!(check.fail(99, "", "LOCKED", "").is_err());
    assert!(check.edit(99, "qty", "1").is_err());
    assert!(check.edit(0, "none", "1").is_err());
}

/// 순번으로 고른 행과 반영한 행. 반영할 목록은 하나씩 뺀 것과 같다.
#[test]
fn picks_and_drops_by_index() {
    let build = || {
        let mut check = Check::new();
        check.add(
            "a.csv",
            None,
            table("코드,수량\nA,1\nB,2\nB,3\nC,4"),
            mapping(),
        );
        check.convert(plan(order_plan("replace")));
        check.compare(
            Some(from(
                json!([{"code": "A", "qty": 1}, {"code": "Z", "qty": 1}]),
            )),
            Mode::Replace,
        );
        check
    };
    let mut once = build();
    let picked: Vec<_> = once.some(&[3, 99, 0]).iter().map(|row| row.index).collect();
    assert_eq!(picked, [Some(3), Some(0)]);
    assert_eq!(once.some(&[2]), once.rows(2, 1, Filter::All));
    once.mark_applied(&[0, 1, 99]);
    let mut each = build();
    each.exclude(0, true).unwrap();
    each.exclude(1, true).unwrap();
    assert_eq!(once.totals().counts, each.totals().counts);
    assert_eq!(view(once.output(Only::All)), view(each.output(Only::All)));
    // 겹친 짝을 뺐으므로 남은 B는 새 행이다. 뺀 A는 지울 행이 아니다.
    assert_eq!(
        view(once.totals()),
        json!({"total": 4, "new": 2, "changed": 0, "same": 0, "error": 0, "missing": 1, "excluded": 0})
    );
    assert_eq!(
        once.rows(0, 9, Filter::Missing)[0].key.as_deref(),
        Some("Z")
    );
}

/// 다시 바꾸거나 서버의 새 판정을 받을 때 남는 것과 버리는 것.
#[test]
fn keeps_edits_and_replaces_judgements() {
    let mut check = Check::new();
    check.add("a.csv", None, table("코드,수량\nA,가\nB,2\nC,3"), mapping());
    check.convert(plan(order_plan("replace")));
    check.edit(0, "qty", "7").unwrap();
    check.exclude(1, true).unwrap();
    check.fail(2, "", "LOCKED", "").unwrap();
    check.mark(from(
        json!({"rows": [{"index": 0, "state": "error", "errors": [{"code": "OLD"}]}]}),
    ));
    assert_eq!(check.rows(0, 9, Filter::Error)[0].index, Some(0));
    assert!(check.some(&[2])[0].errors.is_empty());
    // 서버에 다시 물으면 앞선 오류가 남지 않는다. 뺀 B를 서버가 없는 행으로 알려도 지우지 않는다.
    let totals = check.mark(from(
        json!({"rows": [{"index": 2, "state": "same"}], "missing": ["B", "Z"], "missingCount": 5}),
    ));
    assert_eq!(
        (
            totals.counts.error,
            totals.counts.same,
            totals.counts.missing
        ),
        (0, 1, 4)
    );
    assert_eq!(check.rows(0, 9, Filter::Missing).len(), 1);

    check.fail(2, "", "LOCKED", "").unwrap();
    let totals = check.convert(plan(order_plan("append"))).totals;
    assert_eq!(
        (totals.counts.new, totals.counts.error, totals.excluded),
        (2, 0, 1)
    );
    assert_eq!(
        view(check.output(Only::Valid))[0]["row"],
        json!({"code": "A", "qty": 7})
    );
}

/// 내보낸 합계 행은 뺀 행으로 시작하고, 되돌리면 다시 빼지 않는다.
#[test]
fn a_totals_row_at_the_end_starts_left_out() {
    let mut order = order_plan("append");
    order["totalLabels"] = json!(["합계", "Total"]);
    let load = |text: &str| {
        let mut check = Check::new();
        check.add("재고.csv", None, table(text), mapping());
        let found = view(check.convert(plan(order.clone())));
        (check, found)
    };
    let (mut check, found) = load("코드,수량\nA,900\n합계,900");
    assert_eq!(
        (&found["total"], &found["excluded"], &found["derived"]),
        (&json!(2), &json!(1), &json!(1))
    );
    check.exclude(1, false).unwrap();
    let again = view(check.convert(plan(order.clone())));
    assert_eq!(
        (&again["excluded"], &again["derived"]),
        (&json!(0), &json!(0))
    );
    for (text, out) in [
        ("코드,수량\nA,900\n 합계 ,\"₩1,900\"", 1),
        ("코드,수량\nA,900\nTotal,", 1),
        // 숫자가 아닌 글자가 있거나, 마지막이 아니거나, 행이 하나뿐이면 자료다.
        ("코드,수량\nA,900\n합계,연필", 0),
        ("코드,수량\nA,1\n합계,900\nB,2", 0),
        ("코드,수량\n합계,900", 0),
        ("코드,수량\nA,1\n합계표,900", 0),
    ] {
        assert_eq!(load(text).1["derived"], json!(out), "{text}");
    }
}

/// 묶은 모습으로 내보낸 파일은 제목, 소계와 합계를 빼고 자료만 남긴다.
#[test]
fn headings_and_subtotals_start_left_out() {
    let mut order = order_plan("append");
    order["totalLabels"] = json!(["합계"]);
    order["headingMarks"] = json!([["(", "건)"], ["(", " rows)"]]);
    order["subtotalMarks"] = json!([["", " 소계"], ["", " subtotal"]]);
    let left = |text: &str| -> Vec<u32> {
        let mut check = Check::new();
        check.add("재고.csv", None, table(text), mapping());
        check.convert(plan(order.clone()));
        let rows = check.rows(0, 100, Filter::Excluded);
        rows.iter().filter_map(|row| row.index).collect()
    };
    for (text, out) in [
        (
            "코드,수량\n지역 대구 (2건),3\n등급 A (2건),3\nA,1\nB,2\nA 소계,3\n대구 소계,3\n지역 (서울) (1건),4\nC,4\n(서울) 소계,4\n합계,7",
            vec![0, 1, 4, 5, 6, 8, 9],
        ),
        // 소계를 넣지 않았거나 이름이 붙은 결과여도 제목을 알아본다.
        ("코드,수량\n지역 대구 (1건),\nA,1", vec![0]),
        (
            "코드,수량\nRegion A (1 rows),평균 3.2\nA,1\nA subtotal,평균 3.2",
            vec![0, 2],
        ),
        // 제목으로 시작하지 않으면 보통 표다.
        ("코드,수량\nA,1\n상자 (3건),2\nA 소계,3", vec![]),
        // 이름이 맞는 묶음이 없는 소계와 다른 글자가 든 행은 자료다.
        (
            "코드,수량\n지역 대구 (1건),1\nA,1\n월 소계,3\n대구 소계,연필",
            vec![0],
        ),
    ] {
        assert_eq!(left(text), out, "{text}");
    }
}
