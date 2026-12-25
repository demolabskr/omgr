//! 검토에서 찾은 문제의 재현. 하나씩 되살아나지 않게 한다.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use std::sync::Arc;

use common::{cells, from, inline, plan, raw_parts, raw_xlsx, read, show, write};
use omgr_file::{
    Cell, Check, ErrorCode, Existing, Filter, Limits, Mode, Only, Row, Source, State, Table,
    compare, convert, inspect,
};
use serde_json::{Value as Json, json};

fn view(value: impl serde::Serialize) -> Json {
    serde_json::to_value(value).unwrap()
}

fn orders(text: &str, mode: &str) -> Check {
    let table = read(text.as_bytes(), json!({"header": {"row": 1}}))
        .unwrap()
        .table;
    let mut check = Check::new();
    let mapping = json!([{"header": 0, "key": "code"}, {"header": 1, "key": "qty"}]);
    check.add("주문.csv", None, Arc::new(table), from(mapping));
    check.convert(order_plan(mode));
    check
}

fn order_plan(mode: &str) -> omgr_file::ConvertPlan {
    plan(json!({
        "rules": [{"key": "code", "identifier": true}, {"key": "qty", "type": "number"}],
        "rowKey": "code", "mode": mode,
    }))
}

/// 셀 하나를 규칙 하나로 바꾼 결과의 JSON.
fn one(cell: Cell, mut rule: Json, detect: &str) -> Json {
    rule["key"] = "a".into();
    let table = Table {
        headers: vec!["a".into()],
        rows: vec![Row {
            number: 2,
            cells: vec![cell],
        }],
        date1904: false,
    };
    let plan =
        plan(json!({"mapping": [{"header": 0, "key": "a"}], "rules": [rule], "detect": detect}));
    view(&convert(&table, &plan).rows[0].cells[0])
}

/// 1. 반영한 행은 되돌리기로 살아나지 않고, 뺀 행으로 세지 않는다.
#[test]
fn applied_rows_stay_out() {
    let mut check = orders("코드,수량\nA,1\nB,2\nC,3", "replace");
    check.exclude(1, true).unwrap();
    check.mark_applied(&[0, 99]);
    let settled = |check: &Check| {
        assert_eq!(
            view(check.totals()),
            json!({"total": 3, "new": 1, "changed": 0, "same": 0, "error": 0, "missing": 0, "excluded": 1})
        );
        let excluded: Vec<_> = check
            .rows(0, 9, Filter::Excluded)
            .iter()
            .map(|row| row.index)
            .collect();
        assert_eq!(excluded, [Some(1)]);
        assert_eq!(check.rows(0, 9, Filter::New).len(), 1);
        assert_eq!(view(check.output(Only::All)).as_array().unwrap().len(), 1);
    };
    settled(&check);
    for on in [false, true, false] {
        let affected = view(check.exclude(0, on).unwrap());
        assert_eq!(affected["rows"][0]["applied"], true);
        settled(&check);
    }
    check.convert(order_plan("replace"));
    settled(&check);
    check.exclude(0, false).unwrap();
    settled(&check);
    // 반영한 행의 키는 파일에 있으므로 지울 행이 아니다.
    let totals = check.compare(
        Some(from(json!([{"code": "A"}, {"code": "Z"}]))),
        Mode::Replace,
    );
    assert_eq!(totals.counts.missing, 1);
}

/// 2. 기존 자료에 같은 키가 둘이면 어느 행을 고칠지 알 수 없다.
#[test]
fn repeated_existing_keys_are_ambiguous() {
    let existing: Vec<Existing> = from(json!([
        {"code": "A", "qty": 1}, {"code": "A", "qty": 9}, {"code": "B", "qty": 2},
    ]));
    let table = read(
        "코드,수량\nA,9\nB,3".as_bytes(),
        json!({"header": {"row": 1}}),
    )
    .unwrap()
    .table;
    for mode in [
        Mode::Append,
        Mode::Update,
        Mode::Upsert,
        Mode::Replace,
        Mode::Compare,
    ] {
        let mut plan = order_plan("append");
        plan.mapping = from(json!([{"header": 0, "key": "code"}, {"header": 1, "key": "qty"}]));
        plan.mode = mode;
        let row = &compare(&convert(&table, &plan), &existing, mode).rows[0];
        assert_eq!(row.state, State::Error);
        assert!(row.changes.is_empty());
        assert_eq!(
            view(&row.errors),
            json!([{"key": "code", "code": "KEY_AMBIGUOUS"}])
        );
    }
    let mut check = orders("코드,수량\nA,9\nB,3", "upsert");
    let totals = check.compare(Some(existing), Mode::Upsert);
    assert_eq!((totals.counts.error, totals.counts.changed), (1, 1));
}

/// 3. 값과 객체가 같은 자리에 올 수 없다.
#[test]
fn nested_paths_must_not_collide() {
    for keys in [
        ["order", "order.qty"],
        ["order.qty", "order"],
        ["a.b.c", "a.b"],
    ] {
        let columns: Vec<Json> = keys
            .iter()
            .map(|key| json!({"key": key, "title": key}))
            .collect();
        let book = json!({"sheets": [{"columns": columns, "rows": [["1", "2"]]}]});
        let error = write(
            book.clone(),
            json!({"format": "json", "json": {"shape": "nested"}}),
        )
        .unwrap_err();
        assert_eq!(
            (error.code, error.detail.as_deref()),
            (ErrorCode::Option, Some("json.shape")),
            "{keys:?}"
        );
        assert!(write(book, json!({"format": "json"})).is_ok());
    }
}

/// 4. 점이 든 키와 중첩한 키는 다른 열이다.
#[test]
fn dotted_keys_do_not_overwrite_nested_ones() {
    let text = r#"[{"order.qty":1,"order":{"qty":2}},{"order":{"qty":4},"order.qty":3},{"order":{"qty":5}}]"#;
    let book = read(text.as_bytes(), json!({})).unwrap();
    assert_eq!(book.table.headers, ["order.qty", "order.qty (2)"]);
    assert_eq!(
        cells(&book),
        [["#1", "#2"], ["#3", "#4"], ["<missing>", "#5"]]
    );
    assert_eq!(book.notes.duplicates, ["order.qty"]);
    let book = read(r#"[{"":{"a":1},"a":2}]"#.as_bytes(), json!({})).unwrap();
    assert_eq!(cells(&book), [["#1", "#2"]]);
}

/// 5. 고른 배열 뒤가 깨진 문서도 거절한다.
#[test]
fn the_rest_of_the_document_is_checked() {
    let path = json!({"format": "json", "json": {"path": "data.rows"}});
    let good = r#"{"a":1,"data":{"rows":[{"q":1}],"next":[{}]},"b":null} "#;
    assert_eq!(
        cells(&read(good.as_bytes(), path.clone()).unwrap()),
        [["#1"]]
    );
    for tail in ["", "}", ",}}", ",\"x\":}}", "}}}", "} \"b\":1}", "}} x"] {
        let text = format!(r#"{{"data":{{"rows":[{{"q":1}}]{tail}"#);
        let error = read(text.as_bytes(), path.clone()).unwrap_err();
        assert_eq!(error.code, ErrorCode::JsonInvalid, "{tail}");
    }
}

/// 6. 값마다 추측할 때도 배정밀도로 담지 못하는 숫자는 원본을 지킨다.
#[test]
fn guessing_keeps_long_json_numbers() {
    let book = read(
        br#"[{"a":0.1234567890123456789},{"a":12345678901234567890},{"a":0.5}]"#,
        json!({}),
    )
    .unwrap();
    let found: Vec<Json> = book
        .table
        .rows
        .iter()
        .map(|row| one(row.cells[0].clone(), json!({}), "auto"))
        .collect();
    assert_eq!(
        found,
        [
            json!({"value": "0.1234567890123456789", "note": "inexact"}),
            json!({"value": "12345678901234567890", "note": "inexact"}),
            json!({"value": 0.5}),
        ]
    );
}

/// 7. 짧은 지수 표기도 값이 달라지면 알린다.
#[test]
fn short_exponents_can_be_inexact() {
    let number = |cell: Cell| one(cell, json!({"type": "number"}), "column");
    let book = read(
        br#"[{"a":1e-324},{"a":3E-324},{"a":1e-999},{"a":0e-999},{"a":1.5e-7}]"#,
        json!({}),
    )
    .unwrap();
    let found: Vec<Json> = book
        .table
        .rows
        .iter()
        .map(|row| number(row.cells[0].clone()))
        .collect();
    assert_eq!(found[0], json!({"value": 0, "note": "inexact"}));
    assert_eq!(found[1]["note"], "inexact");
    assert_eq!(found[2], json!({"value": 0, "note": "inexact"}));
    assert_eq!(found[3], json!({"value": 0}));
    assert_eq!(found[4], json!({"value": 1.5e-7}));
    for text in ["1e-324", "1e-999"] {
        assert_eq!(
            number(Cell::text(text)),
            json!({"value": 0, "note": "inexact"})
        );
    }
    assert_eq!(number(Cell::text("1e999"))["code"], "NUMBER_INVALID");
}

/// 8. 숨긴 열에만 값이 있는 행은 빈 행이다.
#[test]
fn hidden_columns_do_not_keep_rows() {
    let row = |number: u32, cells: &str| format!("<row r=\"{number}\">{cells}</row>");
    let number = |place: &str| format!("<c r=\"{place}\"><v>1</v></c>");
    let rows = [
        row(1, &(inline("A1", "코드") + &inline("B1", "비밀"))),
        row(2, &(number("A2") + &number("B2"))),
        row(3, &number("B3")),
        row(4, &number("A4")),
        row(5, &number("B5")),
    ]
    .concat();
    let sheet = format!(
        "<worksheet><cols><col min=\"2\" max=\"2\" hidden=\"1\"/></cols><sheetData>{rows}</sheetData></worksheet>"
    );
    let bytes = raw_parts("", "", &[("xl/worksheets/sheet1.xml", sheet.as_bytes())]);
    let kept = read(&bytes, json!({})).unwrap();
    assert_eq!(cells(&kept), [vec!["#1"], vec![], vec!["#1"]]);
    let dropped = read(&bytes, json!({"emptyRows": "drop"})).unwrap();
    assert_eq!(cells(&dropped), [["#1"], ["#1"]]);
    let all = read(&bytes, json!({"xlsx": {"hiddenColumns": true}})).unwrap();
    assert_eq!(all.table.rows.len(), 4);
}

/// 9. 결과 자리가 비어 있으면 계산하지 않은 수식이다. 빈 글자를 돌려준 수식은 아니다.
#[test]
fn blank_formula_results_are_unresolved() {
    let rows = format!(
        "<row r=\"1\">{}</row>{}",
        inline("A1", "값"),
        [
            "<c r=\"A2\"><f>1+1</f><v/></c>",
            "<c r=\"A3\"><f>1+1</f><v></v></c>",
            "<c r=\"A4\" t=\"b\"><f>1=1</f><v> </v></c>",
            "<c r=\"A5\" t=\"e\"><f>1/0</f><v/></c>",
            "<c r=\"A6\" t=\"str\"><f>\"\"</f><v/></c>",
            "<c r=\"A7\" t=\"str\"><f>\"\"</f><v></v></c>",
            "<c r=\"A8\"><f>1+1</f><v>2</v></c>",
        ]
        .iter()
        .enumerate()
        .map(|(at, cell)| format!("<row r=\"{}\">{cell}</row>", at + 2))
        .collect::<String>()
    );
    let book = read(&raw_xlsx(&rows, ""), json!({})).unwrap();
    let found: Vec<String> = book
        .table
        .rows
        .iter()
        .map(|row| row.cells.first().map_or_else(|| "없음".into(), show))
        .collect();
    let lost = "<unresolved>";
    assert_eq!(found, [lost, lost, lost, lost, "", "", "#2"]);
    assert_eq!(book.notes.unresolved, 4);
}

fn csv(text: &str, options: Json) -> Result<String, omgr_file::FileError> {
    let mut options = options;
    options["encoding"] = "utf-8".into();
    options["newline"] = "lf".into();
    let book = json!({"sheets": [{"columns": [{"title": "가"}, {"title": "나"}], "rows": [["값", text]]}]});
    write(
        book,
        json!({"format": "csv", "header": false, "csv": options}),
    )
    .map(|bytes| String::from_utf8(bytes).unwrap())
}

/// 10. 감싸지 않은 큰따옴표로 시작하는 값은 다시 읽을 때 감싼 값이 된다.
#[test]
fn unquoted_values_cannot_start_with_a_quote() {
    let error = csv("\"인용\" 뒤", json!({"quote": "none"})).unwrap_err();
    assert_eq!(error.code, ErrorCode::QuoteNeeded);
    assert_eq!(view(&error)["at"], json!({"row": 1, "column": 2}));
    assert_eq!(
        csv("3\" 관", json!({"quote": "none"})).unwrap(),
        "값,3\" 관\n"
    );
}

/// 11. 보호 문자를 붙인 글자로 감쌀지 정한다.
#[test]
fn quoting_looks_at_the_guarded_text() {
    // 보호 문자가 구분자와 같으면 감싸지 않은 칸이 둘로 나뉜다.
    let text = csv("=1+1", json!({"delimiter": "'"})).unwrap();
    assert_eq!(text, "값'\"'=1+1\"\n");
    let options = json!({"header": null, "csv": {"delimiter": "'"}});
    assert_eq!(
        cells(&read(text.as_bytes(), options).unwrap()),
        [["값", "=1+1"]]
    );
    assert_eq!(
        csv("=1+1", json!({"delimiter": "'", "quote": "none"}))
            .unwrap_err()
            .code,
        ErrorCode::QuoteNeeded
    );
    assert_eq!(csv("\t탭", json!({})).unwrap(), "값,'\t탭\n");
}

/// 12. 값만 든 배열로도 읽히는 CSV를 거절하지 않는다.
#[test]
fn csv_that_looks_like_an_array_of_values() {
    let limits = Limits::default();
    for text in ["[1]", "[1,2]", "[\"가\",null]", "[]"] {
        assert_eq!(
            inspect("a.csv", text.as_bytes(), &limits)
                .unwrap()
                .format
                .as_str(),
            "csv",
            "{text}"
        );
    }
    for text in ["{\"a\":1}", "{}", "[{\"a\":1}]", "[1,[2]]"] {
        let error = inspect("a.csv", text.as_bytes(), &limits).unwrap_err();
        assert_eq!(
            (error.code, error.detail.as_deref()),
            (ErrorCode::TypeMismatch, Some("json")),
            "{text}"
        );
    }
    let source = Source::open("a.csv", b"[1,2]".to_vec(), limits).unwrap();
    assert_eq!(
        cells(&source.read(&from(json!({"header": null}))).unwrap()),
        [["[1", "2]"]]
    );
}

/// 13. 1970년보다 앞선 타임스탬프.
#[test]
fn signed_unix_timestamps() {
    let read = |text: &str, unix: &str| {
        one(
            Cell::text(text),
            json!({"type": "datetime", "date": {"unix": unix}}),
            "column",
        )
    };
    assert_eq!(
        read("-86400", "seconds"),
        json!({"value": "1969-12-31T00:00:00Z"})
    );
    assert_eq!(
        read("+86400000", "milliseconds"),
        json!({"value": "1970-01-02T00:00:00Z"})
    );
    for text in ["-", "--1", "+-1"] {
        assert_eq!(read(text, "seconds")["code"], "DATE_INVALID", "{text}");
    }
    let serial = one(Cell::text("-46388"), json!({"type": "date"}), "column");
    assert_eq!(serial["code"], "DATE_INVALID");
}

/// 14. 49.7일을 넘는 경과 시간.
#[test]
fn long_durations_are_not_cut() {
    let styles = r#"<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="46"/></cellXfs></styleSheet>"#;
    let rows = format!(
        "<row r=\"1\">{}</row><row r=\"2\"><c r=\"A2\" s=\"1\"><v>49.5</v></c></row><row r=\"3\"><c r=\"A3\" s=\"1\"><v>60.5</v></c></row><row r=\"4\"><c r=\"A4\" s=\"1\"><v>1500.25</v></c></row>",
        inline("A1", "경과")
    );
    let bytes = raw_parts(&rows, "", &[("xl/styles.xml", styles.as_bytes())]);
    let book = read(&bytes, json!({})).unwrap();
    assert_eq!(
        cells(&book),
        [["@1188:00:00"], ["@1452:00:00"], ["@36006:00:00"]]
    );
    let shown = read(&bytes, json!({"xlsx": {"values": "display"}})).unwrap();
    assert_eq!(
        cells(&shown),
        [["1188:00:00"], ["1452:00:00"], ["36006:00:00"]]
    );
}

/// 100행짜리 파일 10개 가운데 하나에 오류가 3행 있다.
#[test]
fn ac370_three_ways_to_apply_ten_files() {
    let mut check = Check::new();
    for file in 0..10 {
        let mut text = String::from("코드,수량");
        for row in 0..100 {
            let bad = file == 4 && row < 3;
            text += &format!("\nF{file}-{row},{}", if bad { "많음" } else { "1" });
        }
        let table = read(text.as_bytes(), json!({"header": {"row": 1}}))
            .unwrap()
            .table;
        let mapping = json!([{"header": 0, "key": "code"}, {"header": 1, "key": "qty"}]);
        check.add(&format!("{file}.csv"), None, Arc::new(table), from(mapping));
    }
    check.convert(order_plan("append"));
    check.compare(Some(Vec::new()), Mode::Append);
    let sent = |check: &Check, only| view(check.output(only)).as_array().unwrap().len();
    let totals = check.totals();
    assert_eq!((totals.total, totals.counts.error), (1000, 3));
    assert_eq!(totals.clean.unwrap().new, 900);
    assert_eq!(sent(&check, Only::Clean), 900);
    assert_eq!(sent(&check, Only::Valid), 997);
    // 정상 파일만 반영한 뒤 오류를 고치면 남은 파일만 한 번 더 보낸다.
    check.mark_applied(&(0..1000).filter(|at| at / 100 != 4).collect::<Vec<u32>>());
    for row in 400..403 {
        check.edit(row, "qty", "5").unwrap();
    }
    assert_eq!(sent(&check, Only::Clean), 100);
}
