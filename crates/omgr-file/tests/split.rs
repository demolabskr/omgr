//! 분할과 ZIP.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::BTreeSet;
use std::io::{Cursor, Read as _};

use calamine::{Reader, Xlsx};
use omgr_file::{
    ErrorCode, Format, NameValues, OutBook, OutColumn, OutSheet, Overview, Section, SplitInto,
    SplitPlan, Splitter, Total, Value, ValueType, WriteOptions, bundle, part_names,
};
use zip::ZipArchive;

fn book(rows: usize) -> OutBook {
    OutBook {
        sheets: vec![OutSheet {
            name: "주문".into(),
            columns: vec![OutColumn {
                key: "code".into(),
                title: "주문 번호".into(),
                ..OutColumn::default()
            }],
            rows: (0..rows)
                .map(|at| vec![Value::text(&format!("{at:07}"))])
                .collect(),
            summary: Some(vec![Value::text("합계")]),
            ..OutSheet::default()
        }],
    }
}

fn plan(rows: Option<usize>, into: SplitInto) -> SplitPlan {
    SplitPlan {
        rows,
        into,
        ..SplitPlan::default()
    }
}

fn options(format: Format) -> WriteOptions {
    WriteOptions {
        format,
        ..WriteOptions::default()
    }
}

fn parts(book: OutBook, format: Format, plan: &SplitPlan) -> Vec<omgr_file::Part> {
    let mut splitter = Splitter::new(book, options(format), plan).unwrap();
    std::iter::from_fn(|| splitter.next_part().unwrap()).collect()
}

fn sizes(rows: usize, plan: &SplitPlan) -> Vec<usize> {
    let parts = parts(book(rows), Format::Csv, plan);
    parts.iter().map(|part| part.rows).collect()
}

#[test]
fn ac369_the_default_unit_is_a_hundred_thousand_rows() {
    let plan = SplitPlan::default();
    assert_eq!(sizes(100_000, &plan), [100_000]);
    assert_eq!(sizes(100_001, &plan), [100_000, 1]);
    assert_eq!(sizes(0, &plan), [0]);
}

#[test]
fn ac369_twelve_files_hold_every_key_once() {
    let made = parts(book(1_200_000), Format::Csv, &SplitPlan::default());
    assert_eq!(made.len(), 12);
    let names = part_names("주문", &csv_name(), &vec![String::new(); made.len()]);
    let files = names.files.iter().map(String::as_str);
    let zip = bundle(files.zip(made.iter().map(|part| part.bytes.as_slice()))).unwrap();
    let mut archive = ZipArchive::new(Cursor::new(zip)).unwrap();
    assert_eq!(archive.len(), 12);
    let mut keys = BTreeSet::new();
    for at in 0..archive.len() {
        let mut file = archive.by_index(at).unwrap();
        assert_eq!(file.name().unwrap(), format!("주문_{:03}.csv", at + 1));
        let mut text = String::new();
        file.read_to_string(&mut text).unwrap();
        let mut lines = text.trim_start_matches('\u{feff}').lines();
        assert_eq!(lines.next(), Some("주문 번호"));
        let rows: Vec<&str> = lines.collect();
        // 합계 행은 마지막 파일에만 있다.
        assert_eq!(rows.len(), if at == 11 { 100_001 } else { 100_000 });
        keys.extend(
            rows.iter()
                .filter(|key| **key != "합계")
                .map(|key| (*key).to_owned()),
        );
    }
    assert_eq!(keys.len(), 1_200_000);
}

#[test]
fn ac222_two_thousand_five_hundred_and_one_rows() {
    let plan = plan(Some(1000), SplitInto::Files);
    let made = parts(book(2501), Format::Xlsx, &plan);
    let rows: Vec<usize> = made.iter().map(|part| part.rows).collect();
    assert_eq!(rows, [1000, 1000, 501]);
    let mut last = Xlsx::new(Cursor::new(made[2].bytes.clone())).unwrap();
    // 머리글과 합계 행이 더 있다.
    assert_eq!(last.worksheet_range_at(0).unwrap().unwrap().height(), 503);
}

#[test]
fn sheets_repeat_the_header_and_stay_in_one_file() {
    let made = parts(book(120), Format::Xlsx, &plan(Some(10), SplitInto::Sheets));
    assert_eq!(made.len(), 1);
    assert_eq!(made[0].rows, 120);
    let mut file = Xlsx::new(Cursor::new(made[0].bytes.clone())).unwrap();
    let names = file.sheet_names();
    assert_eq!(names.len(), 12);
    assert_eq!(
        (names[0].as_str(), names[11].as_str()),
        ("01 주문", "12 주문")
    );
    for name in names {
        let range = file.worksheet_range(&name).unwrap();
        assert_eq!(range.get((0, 0)).unwrap().to_string(), "주문 번호");
    }
}

#[test]
fn other_sheets_go_out_once() {
    let mut both = book(25);
    both.sheets.push(OutSheet {
        name: "담당".into(),
        ..book(3).sheets.remove(0)
    });
    let made = parts(both, Format::Xlsx, &plan(Some(10), SplitInto::Files));
    let rows: Vec<usize> = made.iter().map(|part| part.rows).collect();
    assert_eq!(rows, [13, 10, 5]);
}

#[test]
fn a_large_file_is_halved_until_it_fits() {
    let max = 400;
    let small = SplitPlan {
        max_bytes: Some(max),
        ..plan(Some(100), SplitInto::Files)
    };
    let made = parts(book(100), Format::Csv, &small);
    assert!(made.len() > 1);
    assert!(made.iter().all(|part| part.bytes.len() <= max));
    assert_eq!(made.iter().map(|part| part.rows).sum::<usize>(), 100);
    let tiny = SplitPlan {
        max_bytes: Some(5),
        ..small
    };
    let mut splitter = Splitter::new(book(4), options(Format::Csv), &tiny).unwrap();
    let error = splitter.next_part().unwrap_err();
    assert_eq!(
        (error.code, error.limit.as_deref()),
        (ErrorCode::TooLarge, Some("bytes"))
    );
}

#[test]
fn wrong_plans_are_refused() {
    let refuse = |format, plan: SplitPlan| {
        let error = Splitter::new(book(1), options(format), &plan).unwrap_err();
        error.detail.unwrap()
    };
    assert_eq!(
        refuse(Format::Csv, plan(Some(0), SplitInto::Files)),
        "split.rows"
    );
    assert_eq!(
        refuse(Format::Csv, plan(None, SplitInto::Sheets)),
        "split.into"
    );
}

fn csv_name() -> NameValues {
    NameValues {
        format: Format::Csv,
        ..NameValues::default()
    }
}

#[test]
fn ac386_part_numbers_sit_where_the_template_says() {
    let names = part_names("{partNumber}-주문", &csv_name(), &vec![String::new(); 2]);
    assert_eq!(names.files, ["001-주문.csv", "002-주문.csv"]);
    assert_eq!(names.bundle, "주문.zip");
    let names = part_names("주문 1.5판", &csv_name(), &[String::new()]);
    assert_eq!(names.files, ["주문 1.5판_001.csv"]);
    assert_eq!(names.bundle, "주문 1.5판.zip");
}

#[test]
fn sheets_that_do_not_fit_in_one_file_are_spread_over_files() {
    let one = {
        let mut splitter =
            Splitter::new(book(1), options(Format::Xlsx), &SplitPlan::default()).unwrap();
        splitter.next_part().unwrap().unwrap().bytes.len()
    };
    let plan = SplitPlan {
        rows: Some(1),
        into: SplitInto::Sheets,
        max_bytes: Some(one + 60),
        ..SplitPlan::default()
    };
    let mut splitter = Splitter::new(book(2), options(Format::Xlsx), &plan).unwrap();
    let mut rows = Vec::new();
    while let Some(part) = splitter.next_part().unwrap() {
        rows.push(part.rows);
    }
    assert_eq!(rows, [1, 1]);
}

#[test]
fn rows_keep_their_order_when_a_big_file_is_divided_again() {
    let mut extra = book(3);
    extra.sheets[0].name = "뒤".into();
    let mut both = book(6);
    both.sheets.append(&mut extra.sheets);
    let whole = {
        let mut splitter =
            Splitter::new(both.clone(), options(Format::Xlsx), &SplitPlan::default()).unwrap();
        splitter.next_part().unwrap().unwrap().bytes.len()
    };
    let plan = SplitPlan {
        max_bytes: Some(whole - 1),
        ..SplitPlan::default()
    };
    let mut splitter = Splitter::new(both, options(Format::Xlsx), &plan).unwrap();
    let mut rows = Vec::new();
    while let Some(part) = splitter.next_part().unwrap() {
        rows.push(part.rows);
    }
    // 앞 시트의 앞부분, 앞 시트의 뒷부분과 뒤 시트의 순서다.
    assert_eq!(rows, [3, 6]);
}

/// 하위 행은 상위 행과 같은 파일에 남는다. 그래서 정한 행 수보다 긴 파일이 나올 수 있다.
#[test]
fn ac383_levels_follow_their_rows() {
    let mut tree = book(5);
    tree.sheets[0].levels = vec![0, 1, 2, 1, 0];
    tree.sheets[0].summary = None;
    let mut options = options(Format::Json);
    options.json.shape = omgr_file::JsonShape::Tree;
    let mut splitter = Splitter::new(tree, options, &plan(Some(3), SplitInto::Files)).unwrap();
    let texts: Vec<String> = std::iter::from_fn(|| splitter.next_part().unwrap())
        .map(|part| String::from_utf8(part.bytes).unwrap())
        .collect();
    assert_eq!(
        texts,
        [
            r#"[{"code":"0000000","children":[{"code":"0000001","children":[{"code":"0000002"}]},{"code":"0000003"}]}]"#,
            r#"[{"code":"0000004"}]"#
        ]
    );
}

/// 크기로 나눌 때도 최상위 행에서만 끊고, 최상위 행 하나가 한도를 넘으면 관계를 잃은 파일 대신 오류를 낸다.
#[test]
fn json_tree_splits_by_size_between_top_rows() {
    let tree = || {
        let mut tree = book(6);
        tree.sheets[0].levels = vec![0, 1, 1, 1, 0, 1];
        tree.sheets[0].summary = None;
        tree
    };
    let mut options = options(Format::Json);
    options.json.shape = omgr_file::JsonShape::Tree;
    let limit = |bytes: usize| SplitPlan {
        max_bytes: Some(bytes),
        ..SplitPlan::default()
    };
    let mut splitter = Splitter::new(tree(), options.clone(), &limit(110)).unwrap();
    let rows: Vec<usize> = std::iter::from_fn(|| splitter.next_part().unwrap())
        .map(|part| part.rows)
        .collect();
    assert_eq!(rows, [4, 2]);
    let mut splitter = Splitter::new(tree(), options, &limit(60)).unwrap();
    assert_eq!(splitter.next_part().unwrap_err().code, ErrorCode::TooLarge);
}

/// 엑셀의 행 묶음은 상위 행 아래의 하위 행에만 있고 계층 열만 들여쓴다.
#[test]
fn ac219_xlsx_groups_and_indents_child_rows() {
    let mut tree = book(4);
    tree.sheets[0].levels = vec![0, 1, 2, 0];
    tree.sheets[0].columns[0].indent = true;
    let parts = parts(tree, Format::Xlsx, &SplitPlan::default());
    let mut archive = ZipArchive::new(Cursor::new(&parts[0].bytes)).unwrap();
    let mut entry = |name: &str| {
        let mut text = String::new();
        archive
            .by_name(name)
            .unwrap()
            .read_to_string(&mut text)
            .unwrap();
        text
    };
    let sheet = entry("xl/worksheets/sheet1.xml");
    let level = |row: u32| {
        let start = sheet.find(&format!("<row r=\"{row}\"")).unwrap();
        let tag = &sheet[start..start + sheet[start..].find('>').unwrap()];
        tag.split_once("outlineLevel=\"")
            .map(|(_, rest)| rest[..1].to_owned())
    };
    assert_eq!(
        [2, 3, 4, 5].map(level),
        [None, Some("1".to_owned()), Some("2".to_owned()), None]
    );
    assert!(sheet.contains("summaryBelow=\"0\""));
    let styles = entry("xl/styles.xml");
    assert!(styles.contains("indent=\"1\"") && styles.contains("indent=\"2\""));
}

/// 지역마다 3, 2, 1건. 금액은 소수라 이진 실수로 더하면 어긋난다.
fn regions() -> OutBook {
    let rows: Vec<(&str, f64)> = vec![
        ("서울", 0.1),
        ("서울", 0.2),
        ("서울", 0.3),
        ("부산", 10.0),
        ("부산", 20.5),
        ("대구", 7.0),
    ];
    OutBook {
        sheets: vec![OutSheet {
            name: "주문".into(),
            columns: vec![
                OutColumn {
                    key: "region".into(),
                    title: "지역".into(),
                    ..OutColumn::default()
                },
                OutColumn {
                    key: "amount".into(),
                    title: "금액".into(),
                    kind: Some(ValueType::Number),
                    total: Some(Total::Sum),
                    ..OutColumn::default()
                },
            ],
            rows: rows
                .into_iter()
                .map(|(region, amount)| vec![Value::text(region), Value::Number(amount)])
                .collect(),
            total_label: Some("합계".into()),
            ..OutSheet::default()
        }],
    }
}

fn by_region(into: SplitInto, rows: Option<usize>) -> SplitPlan {
    let section = |name: &str, rows| Section {
        name: name.into(),
        rows,
    };
    SplitPlan {
        rows,
        into,
        sections: vec![section("서울", 3), section("부산", 2), section("대구", 1)],
        overview: Some(Overview {
            name: "합계".into(),
            section: "지역".into(),
            count: "건수".into(),
            total: "전체".into(),
        }),
        ..SplitPlan::default()
    }
}

fn text(part: &omgr_file::Part) -> String {
    let bytes = part.bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap();
    String::from_utf8(bytes.to_vec()).unwrap()
}

#[test]
fn ac375_each_file_holds_its_own_total_and_the_whole_is_counted_once() {
    // 한 묶음이 두 파일에 걸친다.
    let plan = by_region(SplitInto::Files, Some(2));
    let made = parts(regions(), Format::Csv, &plan);
    let texts: Vec<String> = made.iter().map(text).collect();
    assert_eq!(
        texts,
        [
            "지역,금액\r\n서울,0.1\r\n서울,0.2\r\n합계,0.3\r\n",
            "지역,금액\r\n서울,0.3\r\n합계,0.3\r\n",
            "지역,금액\r\n부산,10\r\n부산,20.5\r\n합계,30.5\r\n",
            "지역,금액\r\n대구,7\r\n합계,7\r\n",
            "지역,건수,금액\r\n서울,3,0.6\r\n부산,2,30.5\r\n대구,1,7\r\n전체,6,38.1\r\n",
        ]
    );
    // 진행률에 쓰는 행 수에는 계산한 행이 없다.
    assert_eq!(
        made.iter().map(|part| part.rows).collect::<Vec<_>>(),
        [2, 1, 2, 1, 0]
    );
    let sections: Vec<String> = made.into_iter().map(|part| part.section).collect();
    let names = part_names("주문", &csv_name(), &sections);
    assert_eq!(
        names.files,
        [
            "주문_서울_001.csv",
            "주문_서울_002.csv",
            "주문_부산.csv",
            "주문_대구.csv",
            "주문_합계.csv"
        ]
    );
    assert_eq!(names.bundle, "주문.zip");
    let names = part_names("{groupName}/{partNumber}", &csv_name(), &sections[2..4]);
    assert_eq!(names.files, ["부산_001.csv", "대구_001.csv"]);
}

#[test]
fn ac375_sections_become_sheets_with_an_overview() {
    let made = parts(regions(), Format::Xlsx, &by_region(SplitInto::Sheets, None));
    assert_eq!((made.len(), made[0].rows), (1, 6));
    let mut found: Xlsx<_> = Xlsx::new(Cursor::new(made[0].bytes.clone())).unwrap();
    assert_eq!(found.sheet_names(), ["서울", "부산", "대구", "합계"]);
    let whole = found.worksheet_range("합계").unwrap();
    let last: Vec<String> = whole
        .rows()
        .next_back()
        .unwrap()
        .iter()
        .map(ToString::to_string)
        .collect();
    assert_eq!(last, ["전체", "6", "38.1"]);
}

#[test]
fn subtotals_in_the_rows_are_not_added_again() {
    let mut book = regions();
    let sheet = &mut book.sheets[0];
    sheet
        .rows
        .insert(3, vec![Value::text("서울 소계"), Value::Number(0.6)]);
    sheet.marks = vec![0, 0, 0, 1];
    let made = parts(book.clone(), Format::Csv, &SplitPlan::default());
    assert_eq!(made[0].rows, 6);
    assert!(
        text(&made[0])
            .ends_with("서울 소계,0.6\r\n부산,10\r\n부산,20.5\r\n대구,7\r\n합계,38.1\r\n")
    );
    // JSON에는 계산한 행을 섞지 않는다.
    let made = parts(book.clone(), Format::Json, &SplitPlan::default());
    assert!(!String::from_utf8_lossy(&made[0].bytes).contains("소계"));
    // 구간이 자료와 맞지 않으면 행을 빠뜨리지 않고 거절한다.
    let plan = by_region(SplitInto::Files, None);
    let error = Splitter::new(book, options(Format::Csv), &plan).unwrap_err();
    assert_eq!(error.detail.as_deref(), Some("split.sections"));
}

#[test]
fn titles_and_subtotals_do_not_count_and_stay_with_their_rows() {
    let mut book = book(5);
    let sheet = &mut book.sheets[0];
    sheet.summary = None;
    // 제목, 자료 둘, 소계, 제목 둘, 자료 셋, 소계
    for (at, name) in [
        (0, "가"),
        (3, "가 소계"),
        (4, "나"),
        (5, "나 안"),
        (9, "나 소계"),
    ] {
        sheet.rows.insert(at, vec![Value::text(name)]);
    }
    sheet.marks = vec![1, 0, 0, 3, 1, 1, 0, 0, 0, 3];
    let made = parts(book, Format::Csv, &plan(Some(2), SplitInto::Files));
    let lines: Vec<String> = made
        .iter()
        .map(|part| {
            String::from_utf8_lossy(&part.bytes)
                .lines()
                .skip(1)
                .collect::<Vec<_>>()
                .join(",")
        })
        .collect();
    assert_eq!(
        lines,
        [
            "가,0000000,0000001,가 소계",
            "나,나 안,0000002,0000003",
            "0000004,나 소계"
        ]
    );
    assert_eq!(
        made.iter().map(|part| part.rows).collect::<Vec<_>>(),
        [2, 2, 1]
    );
}
