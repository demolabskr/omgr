//! 신뢰하지 않는 파일과 파일명.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::{archive, cells, from, inline, raw_parts, raw_xlsx, read, write};
use omgr_file::{ErrorCode, FileError, Limits, file_name, inspect};
use serde_json::{Value as Json, json};

fn refused(name: &str, bytes: &[u8]) -> (ErrorCode, Option<String>) {
    let error = inspect(name, bytes, &Limits::default()).unwrap_err();
    (error.code, error.detail.or(error.limit))
}

fn order(rows: &str) -> Vec<u8> {
    raw_xlsx(
        &format!("<row r=\"1\">{}</row>{rows}", inline("A1", "코드")),
        "",
    )
}

/// 형식, 확장자, 손상과 암호화를 가린다.
#[test]
fn ac385_tells_formats_apart() {
    use ErrorCode::{Damaged, Empty, Encrypted, TypeMismatch, TypeUnsupported};
    let xlsx = order("<row r=\"2\"><c r=\"A2\"><v>1</v></c></row>");
    assert!(inspect("주문.XLSX", &xlsx, &Limits::default()).is_ok());
    assert!(inspect("이름 없음", &xlsx, &Limits::default()).is_ok());
    assert_eq!(refused("a.csv", &xlsx), (TypeMismatch, Some("xlsx".into())));
    assert_eq!(
        refused("a.xlsx", b"a,b\n1,2"),
        (TypeMismatch, Some("csv".into()))
    );
    assert_eq!(
        refused("a.json", b"a,b\n1,2"),
        (TypeMismatch, Some("csv".into()))
    );
    assert_eq!(
        refused("a.csv", b"[{\"a\":1}]"),
        (TypeMismatch, Some("json".into()))
    );
    assert!(inspect("a.csv", b"[a],b\n1,2", &Limits::default()).is_ok());
    assert_eq!(refused("a.xlsx", &xlsx[..xlsx.len() / 2]), (Damaged, None));
    assert_eq!(refused("a.xlsx", b"\x01\x02\x03\0\0"), (Damaged, None));
    assert_eq!(
        refused("a.bin", b"\x01\x02\x03\0\0"),
        (TypeUnsupported, None)
    );
    assert_eq!(refused("a.csv", b""), (Empty, None));
    assert_eq!(refused("a.csv", b" \r\n"), (Empty, None));
    assert_eq!(
        refused("a.pdf", b"%PDF-1.7"),
        (TypeUnsupported, Some("pdf".into()))
    );
    assert_eq!(
        refused("a.xls", b"<html><table>"),
        (TypeUnsupported, Some("html".into()))
    );
    assert_eq!(
        refused("a.tsv", b"a\tb\n1\t2"),
        (TypeUnsupported, Some("tsv".into()))
    );
    assert_eq!(
        refused("a.zip", &archive(&[("a.txt", b"a")])),
        (TypeUnsupported, Some("zip".into()))
    );

    let wide = |text: &str| {
        text.encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<u8>>()
    };
    let compound = |name: &str| {
        [
            b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1".to_vec(),
            vec![0; 504],
            wide(name),
        ]
        .concat()
    };
    assert_eq!(
        refused("a.xlsx", &compound("EncryptedPackage")),
        (Encrypted, None)
    );
    assert_eq!(
        refused("a.xls", &compound("Workbook")),
        (TypeUnsupported, Some("xls".into()))
    );

    let macros = r#"<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>"#;
    let bytes = raw_parts("", "", &[("[Content_Types].xml", macros.as_bytes())]);
    assert_eq!(
        refused("a.xlsm", &bytes),
        (TypeUnsupported, Some("xlsm".into()))
    );

    // 압축된 바이트가 바뀌면 검사값이 다르다.
    let mut broken = xlsx.clone();
    let at = broken
        .windows(24)
        .position(|part| part == b"xl/worksheets/sheet1.xml")
        .unwrap()
        + 40;
    broken[at] ^= 0xFF;
    assert_eq!(refused("a.xlsx", &broken), (Damaged, None));
}

fn limited(bytes: &[u8], limits: Json) -> FileError {
    let limits: Limits = from(limits);
    omgr_file::read(bytes, &Default::default(), &limits).unwrap_err()
}

/// 한도마다 넘은 항목의 이름을 알린다.
#[test]
fn ac385_names_the_exceeded_limit() {
    let csv = "가,나\n1,2\n3,4\n5,6";
    let json_text = br#"[{"a":1,"b":2},{"a":3},{"a":5}]"#;
    let rows: String = (2..5)
        .map(|row| format!("<row r=\"{row}\"><c r=\"B{row}\"><v>1</v></c></row>"))
        .collect();
    let xlsx = order(&rows);
    for bytes in [csv.as_bytes(), json_text, &xlsx] {
        for name in ["bytes", "rows", "columns", "cells"] {
            let error = limited(bytes, json!({name: 1}));
            assert_eq!(
                (error.code, error.limit.as_deref()),
                (ErrorCode::TooLarge, Some(name))
            );
        }
        assert!(
            omgr_file::read(
                bytes,
                &Default::default(),
                &from(json!({"rows": 3, "columns": 2}))
            )
            .is_ok()
        );
    }
    assert_eq!(
        limited(&xlsx, json!({"sheets": 0})).limit.as_deref(),
        Some("sheets")
    );
    assert_eq!(
        limited(&xlsx, json!({"unpacked": 100})).limit.as_deref(),
        Some("unpacked")
    );
    let long = "가나다라마바사";
    let long_xlsx = raw_xlsx(&format!("<row r=\"1\">{}</row>", inline("A1", long)), "");
    let long_json = format!("[{{\"a\":\"{long}\"}}]");
    for bytes in [
        format!("가\n{long}").as_bytes(),
        long_json.as_bytes(),
        &long_xlsx,
    ] {
        let error = limited(bytes, json!({"text": 5}));
        assert_eq!(error.limit.as_deref(), Some("text"));
        assert!(!serde_json::to_string(&error).unwrap().contains(long));
        assert!(!error.to_string().contains(long));
    }
}

/// 압축 폭탄과 크기를 속인 파일은 풀기 전에 거절한다.
#[test]
fn ac385_refuses_bombs() {
    let zeros = vec![b' '; 20 * 1024 * 1024];
    let bomb = raw_parts("", "", &[("xl/styles.xml", &zeros)]);
    assert!(bomb.len() < 100_000);
    assert_eq!(
        refused("a.xlsx", &bomb),
        (ErrorCode::TooLarge, Some("ratio".into()))
    );

    // 목록과 머리에 적힌 크기를 줄이면 실제로 푼 크기와 다르다.
    let mut liar = bomb.clone();
    let size = (zeros.len() as u32).to_le_bytes();
    let places: Vec<usize> = (0..liar.len() - 4)
        .filter(|at| liar[*at..*at + 4] == size)
        .collect();
    assert_eq!(places.len(), 2);
    for at in places {
        liar[at..at + 4].copy_from_slice(&1000_u32.to_le_bytes());
    }
    assert_eq!(refused("a.xlsx", &liar), (ErrorCode::Damaged, None));

    // 서식마다 복사되는 긴 글꼴 이름
    let styles = format!(
        "<styleSheet><fonts><font><name val=\"{}\"/></font></fonts></styleSheet>",
        "a".repeat(5_000)
    );
    let bytes = raw_parts("", "", &[("xl/styles.xml", styles.as_bytes())]);
    assert_eq!(refused("a.xlsx", &bytes), (ErrorCode::Damaged, None));
}

/// 거대한 행 번호와 잘못된 참조.
#[test]
fn ac385_survives_odd_references() {
    // 마지막 행의 셀 하나뿐인 시트는 머리글만 있는 것과 같다.
    let last = raw_xlsx(
        "<row r=\"1048576\"><c r=\"A1048576\"><v>1</v></c></row>",
        "",
    );
    assert_eq!(
        cells(&read(&last, json!({"header": null, "emptyRows": "drop"})).unwrap()),
        [["#1"]]
    );
    let gap = order("<row r=\"1048576\"><c r=\"A1048576\"><v>1</v></c></row>");
    let error = read(&gap, json!({})).unwrap_err();
    assert_eq!(error.limit.as_deref(), Some("rows"));
    assert_eq!(
        read(&gap, json!({"emptyRows": "drop"})).unwrap().table.rows[0].number,
        1_048_576
    );
    let wide = order("<row r=\"2\"><c r=\"XFD2\"><v>1</v></c></row>");
    assert_eq!(
        read(&wide, json!({})).unwrap_err().limit.as_deref(),
        Some("columns")
    );
    for place in [
        "A0",
        "XFE1",
        "A1048577",
        "1A",
        "",
        "가1",
        "A99999999999",
        "AAAAAAAAAAAA1",
    ] {
        let bytes = order(&format!("<row r=\"2\"><c r=\"{place}\"><v>1</v></c></row>"));
        assert_eq!(
            read(&bytes, json!({})).unwrap_err().code,
            ErrorCode::Damaged,
            "{place}"
        );
    }
    for row in ["0", "-1", "x", "99999999999"] {
        let bytes = order(&format!("<row r=\"{row}\"><c><v>1</v></c></row>"));
        assert_eq!(
            read(&bytes, json!({})).unwrap_err().code,
            ErrorCode::Damaged,
            "{row}"
        );
    }
    // 없는 공유 문자열
    let bytes = order("<row r=\"2\"><c r=\"A2\" t=\"s\"><v>99</v></c></row>");
    assert_eq!(
        read(&bytes, json!({})).unwrap_err().code,
        ErrorCode::Damaged
    );
    // 시트 전체를 병합하고 되풀이해도 자료의 끝까지만 채운다.
    let merged = |range: &str, times: usize| {
        let rows = format!(
            "<row r=\"1\">{}</row><row r=\"2\"><c r=\"A2\"><v>7</v></c></row><row r=\"3\"><c r=\"B3\"><v>1</v></c></row>",
            inline("A1", "코드")
        );
        raw_xlsx(
            &rows,
            &format!(
                "<mergeCells>{}</mergeCells>",
                format!("<mergeCell ref=\"{range}\"/>").repeat(times)
            ),
        )
    };
    let repeat = json!({"header": {"row": 1}, "xlsx": {"merged": "repeat"}});
    let book = read(&merged("A2:XFD1048576", 1), repeat.clone()).unwrap();
    assert_eq!((book.table.rows.len(), book.table.headers.len()), (2, 500));
    let error = read(&merged("A2:XFD1048576", 60_000), repeat.clone()).unwrap_err();
    assert_eq!(error.limit.as_deref(), Some("cells"));
    assert!(read(&merged("B2:A1", 1), repeat.clone()).is_ok());
    assert!(read(&merged("엉뚱한 범위", 1), repeat).is_ok());
}

/// 깊은 중첩은 스택을 쓰지 않고 거절한다.
#[test]
fn ac385_refuses_deep_json() {
    let deep = format!("{}{}", "[".repeat(1_000_000), "]".repeat(1_000_000));
    assert_eq!(
        read(b"[[[", json!({"format": "json"})).unwrap_err().code,
        ErrorCode::JsonInvalid
    );
    let error = read(deep.as_bytes(), json!({"format": "json"})).unwrap_err();
    assert_eq!(
        (error.code, error.detail.as_deref()),
        (ErrorCode::JsonInvalid, Some("depth"))
    );
}

/// 수식 모양의 글자는 글자로, 음수는 숫자로 남는다.
#[test]
fn ac385_guards_formula_text() {
    let risky = [
        "=1+1",
        "+82-10-0000-0001",
        "-1+cmd|' /C calc'!A0",
        "@SUM(A1)",
        "\t탭",
        "'=1",
        "''+1",
        "'보통",
        "-3",
    ];
    let rows: Vec<Json> = risky.iter().map(|text| json!([text, -5])).collect();
    let book = json!({"sheets": [{"name": "a", "columns": [{"key": "t", "title": "=머리"}, {"key": "n", "title": "수", "type": "number"}], "rows": rows}]});
    let bytes = write(
        book.clone(),
        json!({"format": "csv", "csv": {"encoding": "utf-8", "newline": "lf"}}),
    )
    .unwrap();
    let text = String::from_utf8(bytes.clone()).unwrap();
    assert!(
        text.starts_with("'=머리,수\n'=1+1,-5\n'+82-10-0000-0001,-5\n"),
        "{text}"
    );
    for line in text.lines() {
        assert!(
            !line
                .trim_start_matches('"')
                .starts_with(['=', '+', '-', '@', '\t']),
            "{line}"
        );
    }
    let header = json!({"row": 1});
    let back = read(&bytes, json!({"header": header})).unwrap();
    assert_eq!(back.table.headers[0], "=머리");
    let found: Vec<String> = cells(&back).into_iter().map(|row| row[0].clone()).collect();
    assert_eq!(found, risky);
    let kept = read(&bytes, json!({"header": header, "unguard": false})).unwrap();
    assert_eq!(cells(&kept)[0], ["'=1+1", "-5"]);
    let bare = write(
        book.clone(),
        json!({"format": "csv", "header": false, "csv": {"guard": false, "encoding": "utf-8"}}),
    )
    .unwrap();
    assert!(bare.starts_with(b"=1+1,"));
    // 숫자 열이어도 숫자가 아닌 글자는 보호한다.
    let odd = json!({"sheets": [{"columns": [{"title": "n", "type": "number"}], "rows": [["-1+cmd"], ["-1.50"]]}]});
    let text = write(
        odd,
        json!({"format": "csv", "header": false, "csv": {"encoding": "utf-8", "newline": "lf"}}),
    )
    .unwrap();
    assert_eq!(text, b"'-1+cmd\n-1.50\n");

    let book = read(&write(book, json!({})).unwrap(), json!({"header": header})).unwrap();
    assert_eq!(cells(&book)[0], ["=1+1", "#-5"]);
    assert_eq!(book.notes.unresolved, 0);
}

/// 앞에서부터 잘리거나 바이트가 바뀐 파일로 멈추거나 패닉하지 않는다.
#[test]
fn damaged_files_never_panic() {
    let rows = (2..40).map(|row| format!("<row r=\"{row}\"><c r=\"A{row}\" t=\"n\"><v>{row}.5</v></c><c r=\"B{row}\" t=\"b\"><v>1</v></c></row>")).collect::<String>();
    let xml = format!("<row r=\"1\">{}</row>{rows}", inline("A1", "코드"));
    // 압축하지 않은 XML을 바로 바꿔야 파서까지 닿는다. 검사값이 맞도록 매번 새로 묶는다.
    let mut seed = 0x2027_0101_u32;
    let mut next = || {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        seed as usize
    };
    let letters = b"<>/=\"' &;0123456789+-.eErstnbAZa\xEA\0";
    for _ in 0..3_000 {
        let mut changed = xml.clone().into_bytes();
        for _ in 0..1 + next() % 4 {
            let at = next() % changed.len();
            match next() % 3 {
                0 => changed[at] = letters[next() % letters.len()],
                1 => drop(changed.drain(at..(at + next() % 20).min(changed.len()))),
                _ => changed.insert(at, letters[next() % letters.len()]),
            }
        }
        let sheet = [
            b"<worksheet><sheetData>".as_slice(),
            &changed,
            b"</sheetData></worksheet>",
        ]
        .concat();
        let bytes = raw_parts("", "", &[("xl/worksheets/sheet1.xml", &sheet)]);
        let _ = read(
            &bytes,
            json!({"xlsx": {"values": "display", "merged": "repeat"}}),
        );
    }
    let texts: [&[u8]; 3] = [
        "코드,\"수\"\"량\"\r\n0012,\"1,200\"\r\n".as_bytes(),
        "[{\"a\":\"\\ud83d\\ude00\",\"b\":{\"c\":[1,-2.5e3]}},{\"a\":null}]".as_bytes(),
        &order("<row r=\"2\"><c r=\"A2\"><v>1</v></c></row>"),
    ];
    for text in texts {
        for _ in 0..3_000 {
            let mut changed = text.to_vec();
            for _ in 0..1 + next() % 3 {
                let at = next() % changed.len();
                changed[at] = (next() % 256) as u8;
            }
            changed.truncate(1 + next() % (changed.len() * 2));
            let _ = read(&changed, json!({}));
        }
    }
}

/// 파일명 템플릿.
#[test]
fn ac386_file_names() {
    let base = json!({"format": "xlsx", "now": "2027-01-01T15:30:00", "gridName": "주문목록", "title": "지역별매출", "userName": "사용자A", "groupName": "서울", "partNumber": 1});
    let name = |template: &str, extra: Json| {
        let mut values = base.clone();
        for (key, value) in extra.as_object().unwrap() {
            values[key] = value.clone();
        }
        file_name(template, &from(values))
    };
    let none = json!({});
    assert_eq!(
        name("{gridName}_{date}_{time}", none.clone()),
        "주문목록_20270101_153000.xlsx"
    );
    assert_eq!(
        name("{title}_{year}_{month}", none.clone()),
        "지역별매출_2027_01.xlsx"
    );
    assert_eq!(
        name("{title}_{userName}_{datetime}", none.clone()),
        "지역별매출_사용자A_20270101_153000.xlsx"
    );
    assert_eq!(
        name("{title}_{groupName}_{partNumber}", none.clone()),
        "지역별매출_서울_001.xlsx"
    );
    assert_eq!(
        name(
            "{title}-{branch}-{partNumber}",
            json!({"branch": "가지점", "partNumber": 1234, "format": "csv"})
        ),
        "지역별매출-가지점-1234.csv"
    );
    // 사용자 이름을 쓸 수 없으면 구분자까지 사라진다.
    assert_eq!(
        name("{title}_{userName}_{date}", json!({"userName": null})),
        "지역별매출_20270101.xlsx"
    );
    assert_eq!(
        name("{userName}_{title}", json!({"userName": null})),
        "지역별매출.xlsx"
    );
    assert_eq!(
        name("{title} ({userName})", json!({"userName": null})),
        "지역별매출.xlsx"
    );
    assert_eq!(
        name("{title}_{a}-{b}_{day}", none.clone()),
        "지역별매출_01.xlsx"
    );
    assert_eq!(name("{userName}", json!({"userName": ""})), "omgr.xlsx");
    // 금지 문자, 예약된 이름과 길이
    assert_eq!(
        name("{title}", json!({"title": "../a:b*c?\"<>|\n\u{202E}"})),
        "_a_b_c_______.xlsx"
    );
    assert_eq!(name("{title}", json!({"title": "con"})), "_con.xlsx");
    assert_eq!(
        name("{title}", json!({"title": "Com1.보고"})),
        "_Com1.보고.xlsx"
    );
    assert_eq!(
        name("{title}", json!({"title": "a".repeat(300)})).len(),
        125
    );
    // 한글은 글자 수가 적어도 파일 시스템의 바이트 한도를 먼저 넘는다.
    assert!(name("{title}", json!({"title": "가".repeat(300)})).len() <= 235);
    assert_eq!(
        name("{title}", json!({"title": "{userName}"})),
        "{userName}.xlsx"
    );
    assert_eq!(name("{title", none), "{title.xlsx");
    let taken = json!({"title": "주문", "taken": ["주문.xlsx", "주문 (2).XLSX"]});
    assert_eq!(name("{title}", taken), "주문 (3).xlsx");
}

/// 시트 밖의 부분(서식, 문자열, 관계, 통합 문서)이 망가져도 패닉하지 않는다.
#[test]
fn damaged_parts_never_panic() {
    use std::io::Read;

    let book = json!({"sheets": [
        {"name": "가", "columns": [{"key": "a", "title": "이름"}, {"key": "b", "title": "날짜", "type": "date", "format": "yyyy-mm-dd"}],
         "rows": [["가상구매자", "2027-01-01"], ["나", "2027-01-02"]]},
        {"name": "나", "columns": [{"key": "a", "title": "이름"}], "rows": [["다"]]},
    ]});
    let bytes = write(
        book,
        json!({"xlsx": {"keep": {"fonts": true, "colors": true}}}),
    )
    .unwrap();
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(&bytes)).unwrap();
    let mut parts: Vec<(String, Vec<u8>)> = Vec::new();
    for at in 0..zip.len() {
        let mut file = zip.by_index(at).unwrap();
        let mut content = Vec::new();
        file.read_to_end(&mut content).unwrap();
        parts.push((file.name().unwrap().into_owned(), content));
    }
    let mut seed = 0x1357_2468_u32;
    let mut next = || {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        seed as usize
    };
    let letters = b"<>/=\"' &;0123456789-.#[]yhm\0";
    for round in 0..4_000 {
        let target = round % parts.len();
        let mut changed = parts[target].1.clone();
        for _ in 0..1 + next() % 3 {
            let at = next() % changed.len();
            match next() % 3 {
                0 => changed[at] = letters[next() % letters.len()],
                1 => drop(changed.drain(at..(at + next() % 40).min(changed.len()))),
                _ => changed.insert(at, letters[next() % letters.len()]),
            }
        }
        let list: Vec<(&str, &[u8])> = parts
            .iter()
            .enumerate()
            .map(|(at, (name, content))| {
                (
                    name.as_str(),
                    if at == target {
                        changed.as_slice()
                    } else {
                        content.as_slice()
                    },
                )
            })
            .collect();
        let bytes = archive(&list);
        for values in ["raw", "display"] {
            let _ = read(
                &bytes,
                json!({"xlsx": {"values": values, "hiddenSheets": true}}),
            );
        }
    }
}
