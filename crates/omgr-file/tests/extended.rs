//! 여러 단의 제목, 필터, 링크, 그림, 보호와 넓힌 JSON.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use std::io::{Cursor, Read as _};

use common::{cells, read, write};
use omgr_file::{ErrorCode, Limits, Source, XlsxRead};
use serde_json::{Value as Json, json};
use zip::ZipArchive;

/// 1×1 PNG
const DOT: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

fn part(bytes: &[u8], name: &str) -> String {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut text = String::new();
    zip.by_name(name)
        .unwrap()
        .read_to_string(&mut text)
        .unwrap();
    text
}

fn names(bytes: &[u8]) -> Vec<String> {
    let zip = ZipArchive::new(Cursor::new(bytes)).unwrap();
    zip.file_names()
        .map(|name| name.unwrap().to_string())
        .collect()
}

fn orders() -> Json {
    json!({"sheets": [{
        "name": "주문",
        "columns": [
            {"key": "code", "title": "주문 번호", "identifier": true},
            {"key": "qty", "title": "수량", "type": "number"},
        ],
        "rows": [["0012", 3], ["0013", null], ["0014"]],
    }]})
}

#[test]
fn ac389_json_lines_are_read_one_by_one() {
    let bytes = write(
        orders(),
        json!({"format": "json", "json": {"shape": "lines", "indent": 2}}),
    )
    .unwrap();
    assert_eq!(
        String::from_utf8(bytes.clone()).unwrap(),
        "{\"code\":\"0012\",\"qty\":3}\n{\"code\":\"0013\",\"qty\":null}\n{\"code\":\"0014\"}\n"
    );
    let source = Source::open("주문.jsonl", bytes.clone(), Limits::default()).unwrap();
    assert!(source.inspection().lines);
    let book = source.read(&Default::default()).unwrap();
    assert_eq!(book.table.headers, ["code", "qty"]);
    assert_eq!(
        cells(&book),
        [vec!["0012", "#3"], vec!["0013", "<null>"], vec!["0014"]]
    );
    // 이름이 없어도 내용으로 알아본다.
    assert_eq!(read(&bytes, json!({})).unwrap().table.rows.len(), 3);
    // 틀린 줄의 번호를 알린다.
    let error = Source::open(
        "a.ndjson",
        b"{\"a\":1}\n\n{\"a\":}\n".to_vec(),
        Limits::default(),
    )
    .unwrap()
    .read(&Default::default())
    .unwrap_err();
    assert_eq!(error.code, ErrorCode::JsonInvalid);
    assert_eq!(error.at.unwrap().row, Some(3));
    // 한 줄에 값 둘을 이어 적은 것은 한 행이 아니다.
    let error = Source::open(
        "a.jsonl",
        b"{\"a\":1},{\"a\":2}\n".to_vec(),
        Limits::default(),
    )
    .unwrap()
    .read(&Default::default())
    .unwrap_err();
    assert_eq!(error.at.unwrap().row, Some(1));
}

#[test]
fn ac389_the_document_with_columns_reads_back() {
    let bytes = write(
        orders(),
        json!({"format": "json", "json": {"shape": "columns"}}),
    )
    .unwrap();
    let found: Json = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        found,
        json!({
            "columns": [
                {"key": "code", "title": "주문 번호", "type": "text"},
                {"key": "qty", "title": "수량", "type": "number"},
            ],
            "rows": [{"code": "0012", "qty": 3}, {"code": "0013", "qty": null}, {"code": "0014"}],
        })
    );
    let source = Source::open("주문.json", bytes.clone(), Limits::default()).unwrap();
    assert_eq!(source.inspection().paths, ["rows", "columns"]);
    let book = read(&bytes, json!({"json": {"path": "rows"}})).unwrap();
    assert_eq!(book.table.rows.len(), 3);
}

/// 세 단으로 병합한 제목. 세로로 병합한 칸과 두 번 나뉜 칸이 있다.
fn tall() -> Json {
    json!({"sheets": [{
        "name": "주문",
        "columns": [
            {"key": "code", "title": "주문 번호", "identifier": true},
            {"key": "name", "title": "고객명"},
            {"key": "phone", "title": "연락처"},
            {"key": "qty", "title": "수량", "type": "number", "total": "sum"},
        ],
        "heads": [
            {"title": "주문 번호", "row": 0, "column": 0, "rows": 3, "columns": 1},
            {"title": "거래", "row": 0, "column": 1, "rows": 1, "columns": 3},
            {"title": "고객", "row": 1, "column": 1, "rows": 1, "columns": 2},
            {"title": "수량", "row": 1, "column": 3, "rows": 2, "columns": 1},
            {"title": "고객명", "row": 2, "column": 1, "rows": 1, "columns": 1},
            {"title": "연락처", "row": 2, "column": 2, "rows": 1, "columns": 1},
        ],
        "rows": [["0012", "가상 고객", "010", 3], ["0013", "나", "011", 4]],
        "totalLabel": "합계",
    }]})
}

#[test]
fn ac390_merged_headers_lead_to_the_right_columns() {
    let bytes = write(tall(), json!({"xlsx": {"keep": {"filter": true}}})).unwrap();
    let book = read(&bytes, json!({"header": {"row": 1, "rows": 3}})).unwrap();
    assert_eq!(
        book.table.headers,
        [
            "주문 번호",
            "거래 / 고객 / 고객명",
            "거래 / 고객 / 연락처",
            "거래 / 수량"
        ]
    );
    assert_eq!(cells(&book)[0], ["0012", "가상 고객", "010", "#3"]);
    assert_eq!(cells(&book)[2][3], "#7");
    let merged: Vec<_> = book
        .notes
        .merged_list
        .iter()
        .map(|range| (range.row, range.column, range.rows, range.columns))
        .collect();
    assert_eq!(merged.len(), 4);
    assert!(merged.contains(&(1, 1, 3, 1)) && merged.contains(&(1, 2, 1, 3)));
    // 필터는 마지막 제목 줄에 걸고 합계 행은 뺀다. 제목은 모두 고정한다.
    let sheet = part(&bytes, "xl/worksheets/sheet1.xml");
    assert!(sheet.contains(r#"<autoFilter ref="A3:D5"/>"#), "{sheet}");
    assert!(sheet.contains(r#"ySplit="3""#));
    // 끄면 한 줄로 쓴다.
    let bytes = write(
        tall(),
        json!({"xlsx": {"keep": {"headers": false, "freeze": false}}}),
    )
    .unwrap();
    let book = read(&bytes, json!({})).unwrap();
    assert_eq!(
        book.table.headers,
        ["주문 번호", "고객명", "연락처", "수량"]
    );
    assert!(!part(&bytes, "xl/worksheets/sheet1.xml").contains("pane"));
}

/// 링크와 그림은 열 뒤의 자리에 둔다.
fn rich() -> Json {
    let image = format!("data:image/png;base64,{DOT}");
    json!({"sheets": [{
        "name": "상품",
        "columns": [
            {"key": "code", "title": "상품"},
            {"key": "page", "title": "안내", "link": 3},
            {"key": "photo", "title": "사진", "image": 4},
        ],
        "rows": [
            ["가", "열기", "a.png", "https://example.test/1?a=1&b=2", image],
            ["나", "열기", "b.png", "javascript:alert(1)", "data:image/svg+xml;base64,AAAA"],
        ],
    }]})
}

#[test]
fn ac390_pictures_know_their_sheet_and_place() {
    let bytes = write(rich(), json!({"xlsx": {"keep": {"images": true}}})).unwrap();
    let source = Source::open("상품.xlsx", bytes, Limits::default()).unwrap();
    let found = source.pictures(&XlsxRead::default()).unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(
        (
            found[0].sheet.as_str(),
            found[0].row,
            found[0].column,
            found[0].kind.as_str()
        ),
        ("상품", 2, 3, "image/png")
    );
    let content = source.picture(&found[0].id).unwrap();
    assert_eq!(content.len() as u64, found[0].bytes);
    assert!(content.starts_with(b"\x89PNG"));
    // 그림이 아닌 부분은 꺼내지 못한다.
    for id in [
        "xl/workbook.xml",
        "xl/media/../workbook.xml",
        "xl/media/none.png",
    ] {
        assert!(source.picture(id).is_err(), "{id}");
    }
    // 받지 못하는 그림은 글자로 남는다.
    let book = source.read(&Default::default()).unwrap();
    assert_eq!(cells(&book)[1][2], "b.png");
}

#[test]
fn ac220_links_and_protection_are_kept_only_when_asked() {
    let bytes = write(
        rich(),
        json!({"xlsx": {"keep": {"links": true, "protect": true}, "freezeColumns": 1}}),
    )
    .unwrap();
    let book = read(&bytes, json!({})).unwrap();
    // 스크립트 주소는 링크가 되지 않는다.
    assert_eq!(book.notes.links, 1);
    assert_eq!(
        book.notes.link_list[0].address,
        "https://example.test/1?a=1&b=2"
    );
    assert_eq!(cells(&book)[0][1], "열기");
    let sheet = part(&bytes, "xl/worksheets/sheet1.xml");
    assert!(sheet.contains("<sheetProtection") && sheet.contains(r#"xSplit="1""#));
    let plain = write(rich(), json!({})).unwrap();
    let sheet = part(&plain, "xl/worksheets/sheet1.xml");
    assert!(!sheet.contains("<sheetProtection") && !sheet.contains("<hyperlink"));
    assert!(!names(&plain).iter().any(|name| name.contains("media")));
    // 다른 형식에는 주소와 그림이 새어 나가지 않는다.
    let csv = write(rich(), json!({"format": "csv"})).unwrap();
    assert!(!String::from_utf8(csv).unwrap().contains("example.test"));
}

#[test]
fn ac307_the_watermark_lies_behind_every_sheet() {
    let image = format!("data:image/png;base64,{DOT}");
    let bytes = write(orders(), json!({"xlsx": {"watermark": {"image": image}}})).unwrap();
    let sheet = part(&bytes, "xl/worksheets/sheet1.xml");
    assert!(sheet.contains("<picture ") && sheet.contains("&amp;C&amp;G"));
    assert_eq!(cells(&read(&bytes, json!({})).unwrap()).len(), 3);
    let bytes = write(
        orders(),
        json!({"xlsx": {"watermark": {"text": "가상 R&D"}}}),
    )
    .unwrap();
    assert!(part(&bytes, "xl/worksheets/sheet1.xml").contains("가상 R&amp;&amp;D"));
    // 넣지 못하면 빠뜨리지 않고 거절한다.
    for mark in [
        json!({}),
        json!({"text": " "}),
        json!({"image": "https://example.test/a.png"}),
    ] {
        let error = write(orders(), json!({"xlsx": {"watermark": mark}})).unwrap_err();
        assert_eq!(error.detail.as_deref(), Some("xlsx.watermark"));
    }
}
