//! 큰 파일의 시간. 기계마다 다르므로 평소에는 돌리지 않는다.
//!
//! `./cargo.sh test -p omgr-file --release --test speed -- --ignored --nocapture`

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use std::fmt::Write;
use std::sync::Arc;
use std::time::Instant;

use common::{from, plan};
use omgr_file::{Check, Existing, Filter, Limits, Mode, Only, Source};
use serde_json::{Value as Json, json};

const ROWS: usize = 200_000;
const COLUMNS: usize = 25;

#[test]
#[ignore = "시간을 잴 때만 돌린다"]
fn two_hundred_thousand_rows() {
    let start = Instant::now();
    let mut last = start;
    let mut lap = |name: &str| {
        println!("{name}: {:?}", last.elapsed());
        last = Instant::now();
    };
    let mut text = (0..COLUMNS)
        .map(|at| format!("열{at}"))
        .collect::<Vec<_>>()
        .join(",");
    for row in 0..ROWS {
        write!(text, "\n{row:08},같은 키").unwrap();
        for at in 2..COLUMNS {
            match at % 4 {
                0 => write!(text, ",\"{},{:03}\"", row % 900 + 1, at).unwrap(),
                1 => write!(text, ",2027-01-{:02}", row % 28 + 1).unwrap(),
                2 => write!(text, ",가상구매자 {row}").unwrap(),
                _ => write!(text, ",{}.5", row + at).unwrap(),
            }
        }
    }
    lap(&format!("만들기 {}MB", text.len() / 1024 / 1024));
    let limits: Limits = from(json!({"bytes": 200 * 1024 * 1024, "cells": 10_000_000}));
    let source = Source::open("a.csv", text.into_bytes(), limits.clone()).unwrap();
    lap("검사");
    let table = Arc::new(source.read(&from(json!({}))).unwrap().table);
    assert_eq!(table.rows.len(), ROWS);
    lap("읽기");
    let kind = |at: usize| match at % 4 {
        _ if at < 2 => "text",
        0 | 3 => "number",
        1 => "date",
        _ => "text",
    };
    let rules: Vec<Json> = (0..COLUMNS)
        .map(|at| json!({"key": format!("c{at}"), "type": kind(at)}))
        .collect();
    let mapping: Vec<Json> = (0..COLUMNS)
        .map(|at| json!({"header": at, "key": format!("c{at}")}))
        .collect();
    let mut check = Check::new();
    check.add("a.csv", None, table, from(json!(mapping)));
    let summary = check.convert(plan(
        json!({"rules": rules, "rowKey": "c0", "mode": "upsert"}),
    ));
    assert_eq!(summary.totals.counts.error, 0);
    lap("변환");
    let existing: Vec<Existing> = from(
        (0..ROWS)
            .map(|row| json!({"c0": format!("{row:08}"), "c1": "다름"}))
            .collect(),
    );
    lap("기존 자료 만들기");
    assert_eq!(
        check.compare(Some(existing), Mode::Upsert).counts.changed as usize,
        ROWS
    );
    lap("비교");
    check.rows(ROWS - 50, 50, Filter::Changed);
    lap("끝의 50행");
    let size = serde_json::to_string(&check.output(Only::Valid))
        .unwrap()
        .len();
    lap(&format!("내보낼 JSON {}MB", size / 1024 / 1024));
    let indexes: Vec<u32> = (0..ROWS as u32).collect();
    check.mark_applied(&indexes);
    assert_eq!(check.totals().counts.changed, 0);
    lap("모두 빼기");
    // 행 키를 잘못 골라 모든 행의 키가 같아도 제곱으로 느려지지 않는다.
    check.exclude(0, false).unwrap();
    let mut check = Check::new();
    let table = Arc::new(source.read(&from(json!({}))).unwrap().table);
    check.add("a.csv", None, table, from(json!(mapping)));
    lap("다시 읽기");
    let summary = check.convert(plan(
        json!({"rules": rules, "rowKey": "c1", "mode": "append"}),
    ));
    assert_eq!(summary.totals.counts.error as usize, ROWS);
    lap("모두 겹친 키로 변환");
    drop(check);

    let columns: Vec<Json> = (0..COLUMNS)
        .map(|at| json!({"key": format!("c{at}"), "title": format!("열{at}"), "type": kind(at)}))
        .collect();
    let rows: Vec<Vec<omgr_file::Value>> = (0..ROWS / 2)
        .map(|row| {
            (0..COLUMNS)
                .map(|at| match kind(at) {
                    "number" => omgr_file::Value::Number((row * at) as f64 / 4.0),
                    "date" => omgr_file::Value::text("2027-01-01"),
                    _ => omgr_file::Value::text(&format!("가상구매자 {row}")),
                })
                .collect()
        })
        .collect();
    let mut sheet: omgr_file::OutSheet = from(json!({"name": "주문", "columns": columns}));
    sheet.rows = rows;
    let book = omgr_file::OutBook {
        sheets: vec![sheet],
    };
    lap("10만 행 준비");
    let bytes = omgr_file::write(&book, &from(json!({}))).unwrap();
    lap(&format!("XLSX 쓰기 {}MB", bytes.len() / 1024 / 1024));
    let source = Source::open("a.xlsx", bytes, limits).unwrap();
    lap("XLSX 검사");
    assert_eq!(
        source.read(&from(json!({}))).unwrap().table.rows.len(),
        ROWS / 2
    );
    lap("XLSX 읽기");
}
