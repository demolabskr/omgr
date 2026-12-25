//! 값 변환.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::{from, plan, read, write};
use omgr_file::{Cell, Existing, Mode, Note, Row, State, Table, Value, compare, convert};
use serde_json::{Value as Json, json};

/// 셀 하나를 규칙 하나로 바꾼 결과의 JSON.
fn one(cell: Cell, rule: Json) -> Json {
    with(cell, rule, json!({}))
}

fn with(cell: Cell, mut rule: Json, mut options: Json) -> Json {
    rule["key"] = "a".into();
    options["rules"] = json!([rule]);
    options["mapping"] = json!([{"header": 0, "key": "a"}]);
    let table = Table {
        headers: vec!["a".into()],
        rows: vec![Row {
            number: 2,
            cells: vec![cell],
        }],
        date1904: false,
    };
    let converted = convert(&table, &plan(options));
    serde_json::to_value(&converted.rows[0].cells[0]).unwrap()
}

fn text(text: &str) -> Cell {
    Cell::text(text)
}

/// 세 방식 모두 식별자의 앞자리와 끝자리를 지킨다.
#[test]
fn ac379_identifiers_stay_text() {
    for detect in ["column", "auto", "text"] {
        for id in ["000123", "01012345678", "01234", "12345678901234567890"] {
            let found = with(
                text(id),
                json!({"identifier": true, "type": "number"}),
                json!({"detect": detect}),
            );
            assert_eq!(found, json!({"value": id}), "{detect}");
            // 규칙을 정하지 않은 열도 추측하면서 앞자리를 잃지 않는다.
            assert_eq!(
                with(text(id), json!({}), json!({"detect": detect})),
                json!({"value": id}),
                "{detect}"
            );
        }
    }
    let qty = |detect: &str| {
        with(
            text("1,200"),
            json!({"type": "number"}),
            json!({"detect": detect}),
        )
    };
    assert_eq!(qty("column"), json!({"value": 1200}));
    assert_eq!(qty("auto"), json!({"value": 1200}));
    assert_eq!(qty("text"), json!({"value": "1,200"}));
    let auto =
        |value: &str| with(text(value), json!({}), json!({"detect": "auto"}))["value"].clone();
    assert_eq!(auto("TRUE"), json!(true));
    assert_eq!(auto("2027. 1. 1."), json!("2027-01-01"));
    assert_eq!(auto("03/04/2027"), json!("03/04/2027"));
    assert_eq!(auto("12.5%"), json!("12.5%"));
    // 엑셀이 숫자로 저장한 긴 번호는 이미 끝자리를 잃었다고 알린다.
    let lost = one(
        Cell::number(1.234_567_890_123_456_7e19),
        json!({"identifier": true}),
    );
    assert_eq!(
        lost,
        json!({"value": "12345678901234567000", "note": "inexact"})
    );
}

/// 날짜 표기, 사용자 형식, 일련번호와 타임스탬프.
#[test]
fn ac380_dates() {
    let day = |cell: Cell, date: Json| one(cell, json!({"type": "date", "date": date}));
    for value in [
        "2027-01-01",
        "2027.01.01",
        "2027/01/01",
        "2027년 1월 1일",
        "20270101",
        "46388",
    ] {
        assert_eq!(
            day(text(value), json!({})),
            json!({"value": "2027-01-01"}),
            "{value}"
        );
    }
    assert_eq!(
        day(text("01-27-01"), json!({"formats": ["DD-YY-MM"]})),
        json!({"value": "2027-01-01"})
    );
    assert_eq!(
        day(Cell::number(46_388.0), json!({})),
        json!({"value": "2027-01-01"})
    );
    assert_eq!(
        day(text("03/04/2027"), json!({})),
        json!({"code": "DATE_AMBIGUOUS", "raw": "03/04/2027", "candidates": ["2027-03-04", "2027-04-03"]})
    );
    assert_eq!(
        day(text("03/04/2027"), json!({"order": "dmy"})),
        json!({"value": "2027-04-03"})
    );
    assert_eq!(
        day(text("2027-02-30"), json!({})),
        json!({"code": "DATE_INVALID", "raw": "2027-02-30"})
    );
    // 날짜만 있는 값은 시간대를 바꾸지 않는다.
    assert_eq!(
        day(text("2027-01-01"), json!({"zone": 0, "to": 540})),
        json!({"value": "2027-01-01"})
    );
    assert_eq!(
        day(text("2027-01-01T20:00:00Z"), json!({"to": 540})),
        json!({"value": "2027-01-02", "note": "zone"})
    );

    let moment = |cell: Cell, date: Json| one(cell, json!({"type": "datetime", "date": date}));
    let instant = json!({"value": "2027-01-01T00:30:00Z"});
    assert_eq!(moment(text("2027-01-01T00:30:00Z"), json!({})), instant);
    assert_eq!(
        moment(Cell::number(1_798_763_400.0), json!({"unix": "seconds"})),
        instant
    );
    assert_eq!(
        moment(text("1798763400000"), json!({"unix": "milliseconds"})),
        instant
    );
    assert_eq!(
        moment(text("2027-01-01 09:30"), json!({"zone": 540, "to": 0})),
        json!({"value": "2027-01-01T00:30:00Z", "note": "zone"})
    );
    assert_eq!(
        moment(text("2027-01-01 09:30"), json!({})),
        json!({"value": "2027-01-01T09:30:00"})
    );
    assert_eq!(
        moment(text("2027-01-01"), json!({"to": 540})),
        json!({"value": "2027-01-01T00:00:00+09:00"})
    );
}

/// 날짜와 시간을 나눴다가 합쳐도 시점이 같다.
#[test]
fn ac380_splits_and_joins() {
    let table = |rows: &[&[&str]]| Table {
        headers: vec!["가".into(), "나".into()],
        rows: rows
            .iter()
            .map(|cells| Row {
                number: 2,
                cells: cells.iter().map(|cell| text(cell)).collect(),
            })
            .collect(),
        date1904: false,
    };
    let split = convert(
        &table(&[&["2027-01-01T23:30:15+09:00"]]),
        &plan(json!({
            "mapping": [{"header": 0, "key": "day"}, {"header": 0, "key": "clock"}],
            "rules": [{"key": "day", "type": "date"}, {"key": "clock", "type": "time"}],
        })),
    );
    let parts: Vec<String> = split.rows[0]
        .cells
        .iter()
        .map(|cell| match &cell.value {
            Value::Text(text) => text.to_string(),
            other => panic!("{other:?}"),
        })
        .collect();
    assert_eq!(parts, ["2027-01-01", "23:30:15"]);
    let joined = convert(
        &table(&[
            &[&parts[0], &parts[1]],
            &[&parts[1], &parts[0]],
            &["2027-01-01", "2027-01-02"],
        ]),
        &plan(json!({
            "mapping": [{"header": 0, "key": "at"}, {"header": 1, "key": "at"}],
            "rules": [{"key": "at", "type": "datetime", "date": {"zone": 540}}],
        })),
    );
    assert_eq!(
        joined.rows[0].cells[0].value,
        Value::text("2027-01-01T23:30:15+09:00")
    );
    assert_eq!(joined.rows[1].cells[0].value, joined.rows[0].cells[0].value);
    assert_eq!(
        joined.rows[2].cells[0]
            .error
            .as_ref()
            .unwrap()
            .code
            .as_str(),
        "DATE_INVALID"
    );
}

/// 숫자 표기와 십진수 반올림.
#[test]
fn ac381_numbers() {
    let number =
        |value: &str, rule: Json| one(text(value), json!({"type": "number", "number": rule}));
    assert_eq!(number("0.125", json!({})), json!({"value": 0.125}));
    assert_eq!(number("12.5%", json!({})), json!({"value": 0.125}));
    assert_eq!(
        number("12.5%", json!({"percent": "number"})),
        json!({"value": 12.5})
    );
    assert_eq!(
        number("1.200,5", json!({"decimal": ","})),
        json!({"value": 1200.5})
    );
    assert_eq!(
        number("1 200", json!({"group": " "})),
        json!({"value": 1200})
    );
    assert_eq!(
        number("1'200", json!({"group": "'"})),
        json!({"value": 1200})
    );
    assert_eq!(
        number("1,200", json!({"group": ""}))["code"],
        "NUMBER_INVALID"
    );
    assert_eq!(
        number("USD 1,200", json!({"currency": ["USD"]})),
        json!({"value": 1200})
    );
    assert_eq!(
        number("₩1,200", json!({"currency": ["USD"]}))["code"],
        "NUMBER_INVALID"
    );
    assert_eq!(number("(300)", json!({})), json!({"value": -300}));
    assert_eq!(number("1.2e3", json!({})), json!({"value": 1200}));
    assert_eq!(
        number(" 7 ", json!({})),
        json!({"value": 7, "note": "trimmed"})
    );
    for (round, wanted) in [("half", 1.01), ("up", 1.01), ("down", 1.0)] {
        assert_eq!(
            number("1.005", json!({"digits": 2, "round": round})),
            json!({"value": wanted, "note": "rounded"})
                .as_object()
                .map(|cell| if round == "down" {
                    json!({"value": 1, "note": cell["note"]})
                } else {
                    json!(cell)
                })
                .unwrap()
        );
    }
    let long = "-12345678901234567890.123456789";
    for (round, wanted) in [
        ("half", "-12345678901234567890.1235"),
        ("up", "-12345678901234567890.1235"),
        ("down", "-12345678901234567890.1234"),
    ] {
        assert_eq!(
            number(long, json!({"exact": true, "digits": 4, "round": round}))["value"],
            json!(wanted)
        );
    }
    assert_eq!(number(long, json!({"exact": true})), json!({"value": long}));
}

/// 배정밀도에서 달라지는 숫자가 있으면 `exact`를 권한다.
#[test]
fn ac381_recommends_exact() {
    let table = |value: &str| Table {
        headers: vec!["a".into()],
        rows: vec![Row {
            number: 2,
            cells: vec![text(value)],
        }],
        date1904: false,
    };
    let plan = plan(
        json!({"mapping": [{"header": 0, "key": "a"}], "rules": [{"key": "a", "type": "number"}]}),
    );
    let converted = convert(&table("0.1234567890123456789"), &plan);
    assert_eq!(converted.rows[0].cells[0].note, Some(Note::Inexact));
    assert_eq!(
        serde_json::to_value(&converted.advice).unwrap(),
        json!([{"key": "a", "code": "exact"}])
    );
    assert!(convert(&table("0.1"), &plan).advice.is_empty());
}

/// 같은 셀의 저장된 값과 표시값.
#[test]
fn ac381_raw_and_display() {
    let bytes = write(
        json!({"sheets": [{"name": "a", "columns": [{"key": "r", "title": "비율", "type": "number", "format": "0.0%"}], "rows": [[0.125]]}]}),
        json!({}),
    )
    .unwrap();
    for (values, wanted) in [("raw", json!(0.125)), ("display", json!("12.5%"))] {
        let book = read(&bytes, json!({"xlsx": {"values": values}})).unwrap();
        assert_eq!(
            serde_json::to_value(&book.table.rows[0].cells[0]).unwrap()["value"],
            wanted
        );
    }
}

/// 여섯 입력을 구분한다.
#[test]
fn ac382_empty_values_are_distinct() {
    let book = read(
        br#"[{"a":null},{"a":""},{"a":" "},{"a":0},{"a":false},{"b":1}]"#,
        json!({}),
    )
    .unwrap();
    let found: Vec<String> = book
        .table
        .rows
        .iter()
        .map(|row| row.cells.first().map_or("<missing>".into(), common::show))
        .collect();
    assert_eq!(found, ["<null>", "", " ", "#0", "<false>", "<missing>"]);
    // CSV와 XLSX로 쓸 때는 대신할 글자를 정한다.
    let rows = json!([[null, 1], [{}, 1], ["", 1], [" ", 1], [0, 1], [false, 1]]);
    let book = json!({"sheets": [{"columns": [{"title": "a"}, {"title": "b"}], "rows": rows}]});
    let options = json!({"format": "csv", "header": false, "nullText": "NULL", "missingText": "-없음-", "csv": {"encoding": "utf-8", "newline": "lf"}});
    let text = String::from_utf8(write(book, options).unwrap()).unwrap();
    assert_eq!(text, "NULL,1\n'-없음-,1\n,1\n\" \",1\n0,1\nfalse,1\n");
}

/// 기존 값이 '서울'일 때 빈 셀의 다섯 방식.
#[test]
fn ac382_five_ways_for_blank_cells() {
    let run = |empty: &str, cell: Cell| {
        let table = Table {
            headers: vec!["키".into(), "지역".into()],
            rows: vec![Row {
                number: 2,
                cells: vec![text("A"), cell],
            }],
            date1904: false,
        };
        let converted = convert(
            &table,
            &plan(json!({
                "mapping": [{"header": 0, "key": "id"}, {"header": 1, "key": "area"}],
                "rules": [{"key": "id"}, {"key": "area", "empty": empty, "default": "부산", "nullText": ["NULL"]}],
                "rowKey": "id", "mode": "update",
            })),
        );
        let existing: Vec<Existing> = from(json!([{"id": "A", "area": "서울"}]));
        let mut found = compare(&converted, &existing, Mode::Update);
        found.rows.remove(0)
    };
    assert_eq!(run("keep", text("")).state, State::Same);
    let after = |empty: &str, cell: Cell| {
        let row = run(empty, cell);
        assert_eq!(row.changes[0].before, Value::text("서울"));
        row.changes[0].after.clone()
    };
    assert_eq!(after("null", text("")), Value::Null);
    assert_eq!(after("blank", text("")), Value::text(""));
    assert_eq!(after("default", text("")), Value::text("부산"));
    let error = run("error", text(""));
    assert_eq!(
        (error.state, error.errors[0].error.code.as_str()),
        (State::Error, "EMPTY_NOT_ALLOWED")
    );
    // 없는 항목은 어느 방식에서도 기존 값을 두고, 0과 거짓과 대체 문자열은 빈 셀이 아니다.
    for empty in ["keep", "null", "blank", "default", "error"] {
        assert_eq!(run(empty, Cell::Missing).state, State::Same, "{empty}");
        assert_eq!(after(empty, Cell::number(0.0)), Value::text("0"));
        assert_eq!(
            after(empty, Cell::Bool { value: false }),
            Value::text("false")
        );
        assert_eq!(after(empty, text("NULL")), Value::Null);
        assert_eq!(after(empty, text(" ")), Value::text(" "));
    }
}

/// 필수값, `null`과 새 행의 기본값.
#[test]
fn required_and_nullable() {
    assert_eq!(
        one(text(""), json!({"required": true})),
        json!({"code": "REQUIRED"})
    );
    assert_eq!(
        one(Cell::Null, json!({"nullable": false})),
        json!({"code": "NULL_NOT_ALLOWED"})
    );
    assert_eq!(
        one(Cell::Missing, json!({"default": 3, "type": "number"})),
        json!({"value": 3})
    );
    assert_eq!(one(text(""), json!({})), json!({"value": null}));
    assert_eq!(
        one(Cell::Unresolved, json!({})),
        json!({"code": "FORMULA_WITHOUT_RESULT"})
    );
    let error = Cell::Error {
        value: "#N/A".into(),
    };
    assert_eq!(
        one(error, json!({})),
        json!({"code": "CELL_ERROR", "raw": "#N/A"})
    );
    assert_eq!(
        one(text("가나다"), json!({"maxLength": 2}))["code"],
        "TEXT_TOO_LONG"
    );
    assert_eq!(
        one(text(&"가".repeat(32_768)), json!({}))["code"],
        "TEXT_TOO_LONG"
    );
    assert_eq!(
        one(text("예"), json!({"type": "boolean"})),
        json!({"value": true})
    );
    assert_eq!(
        one(text("글쎄"), json!({"type": "boolean"}))["code"],
        "BOOLEAN_INVALID"
    );
    // 필수인데 연결하지 않은 열도 새 행에서는 오류다.
    let table = Table {
        headers: vec!["a".into()],
        rows: vec![Row {
            number: 2,
            cells: vec![text("1")],
        }],
        date1904: false,
    };
    let plan = plan(
        json!({"mapping": [{"header": 0, "key": "a"}], "rules": [{"key": "a"}, {"key": "b", "required": true}, {"key": "c"}]}),
    );
    let converted = convert(&table, &plan);
    assert_eq!(converted.columns.len(), 2);
    assert_eq!(
        converted.rows[0].cells[1]
            .error
            .as_ref()
            .unwrap()
            .code
            .as_str(),
        "REQUIRED"
    );
}

/// 이름을 저장할 값으로 바꾼다.
#[test]
fn options_turn_labels_into_values() {
    let rule = json!({"options": [{"value": "10", "label": "대기"}, {"value": "20", "label": "완료"}, {"value": "30", "label": "완료"}]});
    assert_eq!(one(text("대기"), rule.clone()), json!({"value": "10"}));
    assert_eq!(
        one(Cell::number(20.0), rule.clone()),
        json!({"value": "20"})
    );
    assert_eq!(
        one(text(" 대기"), rule.clone()),
        json!({"value": "10", "note": "trimmed"})
    );
    // 이름이 겹치면 고를 수 없다.
    assert_eq!(one(text("완료"), rule.clone())["code"], "OPTION_UNKNOWN");
    assert_eq!(
        one(text("취소"), rule),
        json!({"code": "OPTION_UNKNOWN", "raw": "취소"})
    );
}

/// 붙여 넣기(`edit-values.test.js`)와 같은 입력이다. 통화 이름이 아닌 글자는 숫자가 아니다.
#[test]
fn codes_are_not_amounts() {
    let number = |value: &str| one(text(value), json!({"type": "number"}));
    for code in ["SKU007", "ABC123", "123BOX"] {
        assert_eq!(number(code)["code"], "NUMBER_INVALID", "{code}");
    }
    for amount in ["₩1,200", "1,200원", "KRW 1200"] {
        assert_eq!(number(amount), json!({"value": 1200}), "{amount}");
    }
}
