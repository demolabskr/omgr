//! 형식별 읽기와 쓰기.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use calamine::{Data, Reader, Xlsx};
use common::{cells, from, grid, inline, raw_parts, raw_xlsx, read, write};
use omgr_file::{Cell, ErrorCode, Limits, Match, Value, convert, inspect, suggest};
use rust_xlsxwriter::{ExcelDateTime, Format, Formula, Workbook};
use serde_json::{Value as Json, json};

fn orders() -> Json {
    json!({"sheets": [{
        "name": "주문",
        "columns": [
            {"key": "code", "title": "주문 번호", "identifier": true, "width": 120},
            {"key": "buyer", "title": "구매자"},
            {"key": "phone", "title": "전화번호", "identifier": true},
            {"key": "qty", "title": "수량", "type": "number", "format": "#,##0"},
            {"key": "day", "title": "주문일", "type": "date"},
            {"key": "paid", "title": "결제", "type": "boolean"},
        ],
        "rows": [
            ["000123", "가상구매자", "010-0000-0001", 1200, "2027-01-01", true],
            ["12345678901234567890", "쉼표, \"따옴표\"\n줄바꿈", "01000000002", -5, null, false],
            ["0012", " 앞뒤 공백 ", "010-0000-0003", 0.125, "2027-12-31", null],
        ],
    }]})
}

fn rules() -> Json {
    json!([
        {"key": "code", "identifier": true, "required": true},
        {"key": "buyer"},
        {"key": "phone", "identifier": true},
        {"key": "qty", "type": "number"},
        {"key": "day", "type": "date", "empty": "null"},
        {"key": "paid", "type": "boolean", "empty": "null"},
    ])
}

/// 세 형식으로 내보내고 다시 읽어도 앞자리 0, 수량과 한글이 같다.
#[test]
fn ac250_three_formats_round_trip() {
    let source = orders();
    for format in ["xlsx", "csv", "json"] {
        let bytes = write(
            source.clone(),
            json!({"format": format, "json": {"names": "title"}}),
        )
        .unwrap();
        let name = format!("주문.{format}");
        assert_eq!(
            inspect(&name, &bytes, &Limits::default())
                .unwrap()
                .format
                .as_str(),
            format
        );
        let book = read(&bytes, json!({})).unwrap();
        let targets: Vec<omgr_file::Target> = from(source["sheets"][0]["columns"].clone());
        let mapping: Vec<Json> = suggest(&book.table.headers, &targets)
            .into_iter()
            .map(|found| {
                assert_eq!(found.kind, Match::Exact, "{format}");
                json!({"header": found.index, "key": found.target})
            })
            .collect();
        assert_eq!(mapping.len(), 6, "{format}");
        let plan = from(json!({"mapping": mapping, "rules": rules(), "rowKey": "code"}));
        let converted = convert(&book.table, &plan);
        let rows: Vec<Json> = converted
            .rows
            .iter()
            .map(|row| {
                row.cells
                    .iter()
                    .map(|cell| {
                        assert_eq!(cell.error, None, "{format}");
                        serde_json::to_value(&cell.value).unwrap()
                    })
                    .collect()
            })
            .collect();
        assert_eq!(Json::Array(rows), source["sheets"][0]["rows"], "{format}");
    }
}

/// 두 시트의 이름, 순서, 서식과 합계.
#[test]
fn ac251_writes_two_sheets_as_values() {
    let bytes = write(
        json!({"sheets": [
            {
                "name": "주문",
                "columns": [
                    {"key": "code", "title": "주문 번호", "identifier": true},
                    {"key": "sum", "title": "금액", "type": "number", "format": "#,##0", "width": 140,
                     "style": {"background": "#ffeecc"}},
                    {"key": "at", "title": "일시", "type": "datetime"},
                ],
                "rows": [["0012", 1200, "2027-01-01T09:30:00"], ["0013", 800, "2027-01-02T00:00:00Z"]],
                "summary": ["합계", 2000],
            },
            {"name": "반품/교환", "columns": [{"key": "code", "title": "반품 번호"}], "rows": [["=1+1"]]},
        ]}),
        json!({"format": "xlsx", "xlsx": {"keep": {"colors": true}}}),
    )
    .unwrap();
    let mut book: Xlsx<_> = Xlsx::new(std::io::Cursor::new(&bytes)).unwrap();
    assert_eq!(book.sheet_names(), ["주문", "반품_교환"]);
    let sheet = book.worksheet_range("주문").unwrap();
    assert_eq!(sheet.get_value((1, 0)), Some(&Data::String("0012".into())));
    assert_eq!(sheet.get_value((3, 1)), Some(&Data::Float(2000.0)));
    assert!(
        matches!(sheet.get_value((1, 2)), Some(Data::DateTime(at)) if (at.as_f64() - 46_388.395_833).abs() < 1e-5)
    );
    // 시간대가 있는 일시는 정한 시간대가 없으면 시점을 잃지 않게 글자로 쓴다.
    assert_eq!(
        sheet.get_value((2, 2)),
        Some(&Data::String("2027-01-02T00:00:00Z".into()))
    );
    assert!(book.worksheet_formula("반품_교환").unwrap().is_empty());
    let sheet = book.worksheet_range("반품_교환").unwrap();
    assert_eq!(sheet.get_value((1, 0)), Some(&Data::String("=1+1".into())));
    let styles = book.worksheet_style("주문").unwrap();
    let style = styles.get((1, 1)).unwrap();
    assert_eq!(style.number_format.as_ref().unwrap().format_code, "#,##0");
    assert!(style.fill.as_ref().unwrap().is_visible());
    assert!(styles.get((0, 0)).unwrap().font.as_ref().unwrap().is_bold());

    // 정한 시간대가 있으면 날짜 셀이다.
    let zoned = write(
        json!({"sheets": [{"name": "a", "columns": [{"key": "at", "title": "일시", "type": "datetime"}],
            "rows": [["2027-01-01T15:00:00Z"]]}]}),
        json!({"xlsx": {"zone": 540}}),
    )
    .unwrap();
    assert_eq!(
        cells(&read(&zoned, json!({})).unwrap()),
        [["@2027-01-02T00:00:00"]]
    );

    // 시트가 둘이면 다른 형식으로 쓰지 않는다.
    let two = json!({"sheets": [{"name": "a"}, {"name": "b"}]});
    let error = write(two, json!({"format": "csv"})).unwrap_err();
    assert_eq!(
        (error.code, error.detail.as_deref()),
        (ErrorCode::Option, Some("sheets"))
    );
}

/// 같은 자료는 언제 만들어도 같은 파일이다. 만든 시각을 읽어 쓰지 않는다.
#[test]
fn files_do_not_depend_on_the_clock() {
    let first = write(orders(), json!({})).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(1_100));
    assert!(first == write(orders(), json!({})).unwrap());
}

/// 인코딩마다 한글을 읽고 쓴다.
#[test]
fn ac377_encodings() {
    let default = write(orders(), json!({"format": "csv"})).unwrap();
    assert!(default.starts_with(b"\xEF\xBB\xBF"));
    let wanted = cells(&read(&default, json!({})).unwrap());
    assert_eq!(wanted[0][1], "가상구매자");
    for encoding in [
        "utf-8",
        "utf-8-bom",
        "euc-kr",
        "cp949",
        "utf-16le",
        "utf-16be",
        "ks_c_5601-1987",
    ] {
        let bytes = write(
            orders(),
            json!({"format": "csv", "csv": {"encoding": encoding}}),
        )
        .unwrap();
        let found = read(&bytes, json!({})).unwrap();
        assert_eq!(cells(&found), wanted, "{encoding} 감지");
        assert!(found.encoding.unwrap().sure, "{encoding}");
        let chosen = read(&bytes, json!({"csv": {"encoding": encoding}})).unwrap();
        assert_eq!(cells(&chosen), wanted, "{encoding} 지정");
    }
}

/// 불확실하면 후보를 모두 알리고, 고른 인코딩이 맞지 않으면 자리를 알린다.
#[test]
fn ac377_unsure_encodings_are_left_to_the_user() {
    let bytes = b"nom,ville\r\ncr\xE9me,Orl\xE9ans\r\n";
    let found = inspect("a.csv", bytes, &Limits::default()).unwrap();
    assert!(found.encodings.len() > 1 && found.encodings.iter().all(|guess| !guess.sure));
    assert!(!read(bytes, json!({})).unwrap().encoding.unwrap().sure);
    let chosen = read(bytes, json!({"csv": {"encoding": "windows-1252"}})).unwrap();
    assert_eq!(cells(&chosen), [["créme", "Orléans"]]);
    let error = read(bytes, json!({"csv": {"encoding": "utf-8"}})).unwrap_err();
    assert_eq!(error.code, ErrorCode::EncodingInvalid);
    assert_eq!(error.at.unwrap().offset, Some(13));
    let error = read(bytes, json!({"csv": {"encoding": "없는 이름"}})).unwrap_err();
    assert_eq!(error.detail.as_deref(), Some("csv.encoding"));
    // 쓸 수 없는 글자의 자리를 알린다. 값은 담지 않는다.
    let book = json!({"sheets": [{"columns": [{"title": "가"}, {"title": "나"}], "rows": [["a", "b"], ["c", "😀"]]}]});
    let error = write(book, json!({"format": "csv", "csv": {"encoding": "cp949"}})).unwrap_err();
    assert_eq!(error.code, ErrorCode::EncodingInvalid);
    assert_eq!(
        serde_json::to_value(&error).unwrap()["at"],
        json!({"row": 3, "column": 2})
    );
}

/// 기본 옵션의 왕복과 선택지마다의 결과.
#[test]
fn ac378_csv_options() {
    let book = |rows: Json| json!({"sheets": [{"columns": [{"key": "a", "title": "이름"}, {"key": "b", "title": "메모"}], "rows": rows}]});
    let tricky = json!([
        ["a,b", "\"q\""],
        ["", ""],
        [" 앞", "줄\r\n바꿈"],
        ["\t탭", ";|"]
    ]);
    for delimiter in [",", "\t", ";", "|", "^"] {
        for newline in ["crlf", "lf"] {
            for quote in ["needed", "all"] {
                let options = json!({"format": "csv", "csv": {"delimiter": delimiter, "newline": newline, "quote": quote}});
                let bytes = write(book(tricky.clone()), options).unwrap();
                let chosen = read(&bytes, json!({"csv": {"delimiter": delimiter}})).unwrap();
                assert_eq!(
                    json!(cells(&chosen)),
                    tricky,
                    "{delimiter:?} {newline} {quote}"
                );
            }
        }
    }
    let text = |options: Json| {
        String::from_utf8(write(book(json!([["a", "b c"], ["1", "2"]])), options).unwrap()).unwrap()
    };
    assert_eq!(
        text(json!({"format": "csv"})),
        "\u{FEFF}이름,메모\r\na,b c\r\n1,2\r\n"
    );
    assert_eq!(
        text(
            json!({"format": "csv", "header": false, "csv": {"encoding": "utf-8", "newline": "lf", "delimiter": ";", "quote": "all"}})
        ),
        "\"a\";\"b c\"\n\"1\";\"2\"\n"
    );
    let error = write(
        book(json!([["a", "b"], ["c", "d,e"]])),
        json!({"format": "csv", "csv": {"quote": "none"}}),
    )
    .unwrap_err();
    assert_eq!(error.code, ErrorCode::QuoteNeeded);
    assert_eq!(
        serde_json::to_value(&error).unwrap()["at"],
        json!({"row": 3, "column": 2})
    );
}

/// 구분자 감지, 빈 행, 공백과 머리글.
#[test]
fn ac378_reading_csv() {
    for (delimiter, text) in [
        (";", "이름;값\n가;1,5\n나;2,5"),
        ("\t", "이름\t값\n가\t1"),
        ("|", "이름|값\n가|1"),
    ] {
        let book = read(text.as_bytes(), json!({})).unwrap();
        assert_eq!(book.delimiter.as_deref(), Some(delimiter));
        assert_eq!(book.table.headers, ["이름", "값"]);
    }
    let text = "이름,값\n가,1\n\n 나 ,2\n\n\n";
    let kept = read(text.as_bytes(), json!({})).unwrap();
    assert_eq!(
        grid(&kept),
        [
            (2, vec!["가".into(), "1".into()]),
            (3, vec![]),
            (4, vec![" 나 ".into(), "2".into()])
        ]
    );
    let dropped = read(text.as_bytes(), json!({"emptyRows": "drop", "trim": true})).unwrap();
    assert_eq!(grid(&dropped)[1], (4, vec!["나".into(), "2".into()]));
    let bare = read(b"1,2\n3,4", json!({"header": null})).unwrap();
    assert_eq!(bare.table.headers, ["열 1", "열 2"]);
    assert_eq!(bare.table.rows.len(), 2);
    assert_eq!(bare.header, None);
    // 칸이 모자라면 없는 값이고 남으면 열이 는다.
    let uneven = read(
        "가,나,\n1\n1,2,3,4".as_bytes(),
        json!({"header": {"row": 1}}),
    )
    .unwrap();
    assert_eq!(uneven.table.headers, ["가", "나", "열 3", "열 4"]);
    assert_eq!(uneven.table.rows[0].cells.len(), 1);
    // 감싸기를 끄면 따옴표도 글자다.
    let plain = read(b"a,b\n\"1,2\"", json!({"csv": {"quote": false}})).unwrap();
    assert_eq!(cells(&plain), [["\"1", "2\""]]);
    let error = read(b"a,b\n1,\"2\n3,4", json!({})).unwrap_err();
    assert_eq!(
        (error.code, error.detail.as_deref()),
        (ErrorCode::Damaged, Some("quote"))
    );
    assert_eq!(
        read("이름,값\n".as_bytes(), json!({})).unwrap_err().code,
        ErrorCode::Empty
    );
}

/// JSON 구조, 경로, 들여쓰기와 이름.
#[test]
fn ac383_json_shapes() {
    let objects = read(
        br#"[{"code":"0012","order":{"qty":3}},{"code":"0013","items":[1,2]}]"#,
        json!({}),
    )
    .unwrap();
    assert_eq!(objects.table.headers, ["code", "order.qty", "items"]);
    assert_eq!(
        cells(&objects),
        [vec!["0012", "#3"], vec!["0013", "<missing>", "[1,2]"]]
    );
    assert_eq!(objects.notes.nested, 1);
    let nested = read(
        br#"{"data":{"rows":[{"qty":3}]}}"#,
        json!({"json": {"path": "data.rows"}}),
    )
    .unwrap();
    assert_eq!(cells(&nested), [["#3"]]);
    let arrays = read(
        br#"[["0012",3],["0013",null]]"#,
        json!({"json": {"keys": ["code", "qty"]}}),
    )
    .unwrap();
    assert_eq!(arrays.table.headers, ["code", "qty"]);
    assert_eq!(cells(&arrays), [["0012", "#3"], ["0013", "<null>"]]);
    let headed = read(r#"[["코드","수량"],["0012",3]]"#.as_bytes(), json!({})).unwrap();
    assert_eq!(headed.table.headers, ["코드", "수량"]);

    let book = json!({"sheets": [{
        "columns": [{"key": "code", "title": "코드"}, {"key": "order.qty", "title": "수량", "type": "number"},
                    {"key": "order.price", "title": "단가", "type": "number", "exact": true}],
        "rows": [["0012", 3, "12345678901234567890.10"], ["0013", null], ["0014", {}, 5]],
    }]});
    let text = |options: Json| {
        let bytes = write(book.clone(), json!({"format": "json", "json": options})).unwrap();
        String::from_utf8(bytes).unwrap()
    };
    let flat = text(json!({}));
    assert_eq!(
        flat,
        r#"[{"code":"0012","order.qty":3,"order.price":"12345678901234567890.10"},{"code":"0013","order.qty":null},{"code":"0014","order.price":"5"}]"#
    );
    assert_eq!(
        text(json!({"shape": "nested", "path": "data.rows"})),
        r#"{"data":{"rows":[{"code":"0012","order":{"qty":3,"price":"12345678901234567890.10"}},{"code":"0013","order":{"qty":null}},{"code":"0014","order":{"price":"5"}}]}}"#
    );
    assert_eq!(
        text(json!({"shape": "arrays"})),
        r#"[["0012",3,"12345678901234567890.10"],["0013",null,null],["0014",null,"5"]]"#
    );
    let spaced = text(json!({"indent": 2, "names": "title"}));
    assert!(
        spaced.starts_with("[\n  {\n    \"코드\": \"0012\","),
        "{spaced}"
    );
    let compact: Json = serde_json::from_str(&text(json!({"names": "title"}))).unwrap();
    assert_eq!(serde_json::from_str::<Json>(&spaced).unwrap(), compact);
}

fn sample() -> Vec<u8> {
    let mut book = Workbook::new();
    let day = Format::new().set_num_format("yyyy-mm-dd");
    let percent = Format::new().set_num_format("0.0%");
    let plain = Format::new();
    let sheet = book.add_worksheet().set_name("주문").unwrap();
    sheet.merge_range(0, 0, 1, 0, "코드", &plain).unwrap();
    sheet.merge_range(0, 1, 0, 3, "주문", &plain).unwrap();
    for (column, name) in [(1, "수량"), (2, "비율"), (3, "일자")] {
        sheet.write(1, column, name).unwrap();
    }
    sheet.write(1, 4, "메모").unwrap();
    sheet.write(1, 5, "합계").unwrap();
    sheet.write(2, 0, "0012").unwrap();
    sheet.write(2, 1, 3).unwrap();
    sheet.write_with_format(2, 2, 0.125, &percent).unwrap();
    let date = ExcelDateTime::from_ymd(2027, 1, 1).unwrap();
    sheet.write_with_format(2, 3, &date, &day).unwrap();
    sheet.write(2, 4, "첫 줄\n둘째 줄").unwrap();
    sheet
        .write_formula(2, 5, Formula::new("=B3*2").set_result("6"))
        .unwrap();
    sheet.write(3, 0, "숨긴 행").unwrap();
    sheet.set_row_hidden(3).unwrap();
    sheet.merge_range(4, 0, 5, 0, "0013", &plain).unwrap();
    sheet.write(4, 1, 1).unwrap();
    sheet.write(5, 1, 2).unwrap();
    sheet
        .write_formula(5, 5, Formula::new("=1/0").set_result("#DIV/0!"))
        .unwrap();
    sheet
        .write_url_with_text(4, 4, "https://example.com/a", "안내")
        .unwrap();
    sheet.set_column_hidden(2).unwrap();
    let hidden = book.add_worksheet().set_name("숨김").unwrap();
    hidden.write(0, 0, "비밀").unwrap();
    hidden.write(1, 0, "값").unwrap();
    hidden.set_hidden(true);
    book.save_to_buffer().unwrap()
}

/// 여러 줄 머리글, 병합, 숨김, 링크, 수식 결과와 오류값.
#[test]
fn ac384_reads_xlsx_structures() {
    let bytes = sample();
    let header = json!({"row": 1, "rows": 2});
    let book = read(&bytes, json!({"header": header})).unwrap();
    assert_eq!(book.sheet.as_deref(), Some("주문"));
    assert_eq!(
        book.table.headers,
        ["코드", "주문 / 수량", "주문 / 일자", "메모", "합계"]
    );
    assert_eq!(
        grid(&book),
        [
            (
                3,
                ["0012", "#3", "@2027-01-01", "첫 줄\n둘째 줄", "#6"]
                    .map(String::from)
                    .to_vec()
            ),
            (5, ["0013", "#1", "", "안내", ""].map(String::from).to_vec()),
            (6, ["", "#2", "", "", "!#DIV/0!"].map(String::from).to_vec()),
        ]
    );
    let notes = &book.notes;
    assert_eq!(
        (notes.hidden_rows, notes.hidden_columns, notes.hidden_sheets),
        (1, 1, 1)
    );
    assert_eq!((notes.merged, notes.links), (3, 1));
    assert_eq!(notes.link_list[0].address, "https://example.com/a");
    assert_eq!((notes.link_list[0].row, notes.link_list[0].column), (5, 5));

    let all = json!({"header": header, "xlsx": {"values": "display", "merged": "repeat", "hiddenRows": true, "hiddenColumns": true, "hiddenSheets": true}});
    let book = read(&bytes, all).unwrap();
    assert_eq!(book.table.headers[2], "주문 / 비율");
    assert_eq!(
        cells(&book)[0],
        ["0012", "3", "12.5%", "2027-01-01", "첫 줄\n둘째 줄", "6"]
    );
    assert_eq!(book.table.rows.len(), 4);
    assert_eq!(cells(&book)[3][0], "0013");
    assert_eq!(book.notes.hidden_sheets, 0);

    // 숨긴 시트는 이름을 적어도 켜야 읽는다.
    let error = read(&bytes, json!({"sheet": "숨김"})).unwrap_err();
    assert_eq!(error.detail.as_deref(), Some("sheet"));
    let hidden = read(
        &bytes,
        json!({"sheet": "숨김", "xlsx": {"hiddenSheets": true}}),
    )
    .unwrap();
    assert_eq!(cells(&hidden), [["값"]]);
}

/// 결과가 없는 수식과 1904 기준의 날짜.
#[test]
fn ac384_unresolved_formulas_and_the_1904_base() {
    let rows = [
        format!("<row r=\"1\">{}{}{}</row>", inline("A1", "코드"), inline("B1", "합계"), inline("C1", "빈 글자")),
        r#"<row r="2"><c r="A2"><v>1</v></c><c r="B2"><f>A2*2</f></c><c r="C2" t="str"><f>""</f><v></v></c></row>"#.into(),
    ]
    .concat();
    let book = read(&raw_xlsx(&rows, ""), json!({})).unwrap();
    assert_eq!(cells(&book), [["#1", "<unresolved>", ""]]);
    assert_eq!(book.notes.unresolved, 1);
    assert_eq!(
        (
            book.notes.unresolved_at[0].row,
            book.notes.unresolved_at[0].column
        ),
        (2, 2)
    );

    let workbook = r#"<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="1"/><sheets><sheet name="a" sheetId="1" r:id="rId1"/></sheets></workbook>"#;
    let styles = r#"<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="22"/><xf numFmtId="46"/></cellXfs></styleSheet>"#;
    let rows = format!(
        r#"<row r="1">{}{}{}{}</row><row r="2"><c r="A2" s="1"><v>44926</v></c><c r="B2" s="2"><v>44926</v></c><c r="C2" s="3"><v>1.5</v></c><c r="D2"><v>44926</v></c></row>"#,
        inline("A1", "날짜"),
        inline("B1", "일시"),
        inline("C1", "시간"),
        inline("D1", "일련번호"),
    );
    let bytes = raw_parts(
        &rows,
        "",
        &[
            ("xl/workbook.xml", workbook.as_bytes()),
            ("xl/styles.xml", styles.as_bytes()),
        ],
    );
    let book = read(&bytes, json!({})).unwrap();
    assert_eq!(
        cells(&book),
        [["@2027-01-01", "@2027-01-01T00:00:00", "@36:00:00", "#44926"]]
    );
    let plan = from(
        json!({"mapping": [{"header": 3, "key": "d"}], "rules": [{"key": "d", "type": "date"}]}),
    );
    assert_eq!(
        convert(&book.table, &plan).rows[0].cells[0].value,
        Value::text("2027-01-01")
    );
}

/// 두 번째 시트의 3행을 머리글로 정한다.
#[test]
fn ac216_header_on_the_third_row_of_the_second_sheet() {
    let mut book = Workbook::new();
    book.add_worksheet()
        .set_name("안내")
        .unwrap()
        .write(0, 0, "설명")
        .unwrap();
    let sheet = book.add_worksheet().set_name("주문").unwrap();
    sheet.write(0, 0, "가상 주문").unwrap();
    for (row, line) in [["코드", "수량"], ["0012", "3"], ["0013", "세 개"]]
        .iter()
        .enumerate()
    {
        for (column, text) in line.iter().enumerate() {
            sheet.write(row as u32 + 2, column as u16, *text).unwrap();
        }
    }
    let bytes = book.save_to_buffer().unwrap();
    let options = json!({"sheet": "주문", "header": {"row": 3}});
    let book = read(&bytes, options).unwrap();
    assert_eq!(book.table.headers, ["코드", "수량"]);
    // 정하지 않아도 같은 자리를 추측한다.
    let guessed = read(&bytes, json!({"sheet": "주문"})).unwrap();
    assert_eq!(
        (guessed.table.headers, guessed.header_sure),
        (book.table.headers.clone(), true)
    );
    let plan = from(json!({
        "mapping": [{"header": 0, "key": "code"}, {"header": 1, "key": "qty"}],
        "rules": [{"key": "code", "identifier": true}, {"key": "qty", "type": "number"}],
    }));
    let converted = convert(&book.table, &plan);
    assert_eq!(converted.rows[1].number, 5);
    let error = converted.rows[1].cells[1].error.as_ref().unwrap();
    assert_eq!(error.code.as_str(), "NUMBER_INVALID");
}

/// 겹치거나 빈 머리글.
#[test]
fn repeated_and_blank_headers_get_names() {
    let book = read(
        "이름,이름,,이름\n1,2,3,4".as_bytes(),
        json!({"header": {"row": 1}}),
    )
    .unwrap();
    assert_eq!(book.table.headers, ["이름", "이름 (2)", "열 3", "이름 (3)"]);
    assert_eq!(book.notes.duplicates, ["이름"]);
}

/// 자리를 적지 않은 셀과 순서가 뒤섞인 행도 읽는다.
#[test]
fn reads_sheets_without_references() {
    let rows = r#"<row><c t="inlineStr"><is><t>가</t></is></c><c t="inlineStr"><is><t>나</t></is></c></row><row r="3"><c r="B3"><v>3</v></c></row><row r="2"><c><v>1</v></c><c><v>2</v></c></row>"#;
    let book = read(&raw_xlsx(rows, ""), json!({})).unwrap();
    assert_eq!(cells(&book), [["#1", "#2"], ["", "#3"]]);
    assert!(matches!(book.table.rows[0].cells[0], Cell::Number { value, .. } if value == 1.0));
}

/// 여러 값을 고르는 열은 JSON에 배열로, 나머지 형식에 쉼표로 이은 글자로 담는다.
#[test]
fn a_list_stays_a_list_in_json_and_is_joined_elsewhere() {
    let source = json!({"sheets": [{
        "columns": [{"key": "code", "title": "번호"}, {"key": "tags", "title": "꼬리표"}],
        "rows": [["a", ["v1", "v2"]], ["b", []]],
    }]});
    let bytes = write(source.clone(), json!({"format": "json"})).unwrap();
    let made: Json = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        made,
        json!([{"code": "a", "tags": ["v1", "v2"]}, {"code": "b", "tags": []}])
    );
    let bytes = write(source.clone(), json!({"format": "csv"})).unwrap();
    let text = String::from_utf8(bytes).unwrap();
    assert!(text.contains("a,\"v1, v2\"\r\nb,"), "{text}");
    let bytes = write(source, json!({"format": "xlsx"})).unwrap();
    assert_eq!(cells(&read(&bytes, json!({})).unwrap())[0], ["a", "v1, v2"]);
}
