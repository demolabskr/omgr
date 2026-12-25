//! 수식 계산을 화면 없이 확인한다.
#![allow(clippy::unwrap_used, clippy::panic)]

use std::cell::Cell as Shared;
use std::rc::Rc;

use omgr_formula::{
    Beside, Edit, ErrorCode, Function, Limits, Link, LinkColumn, Numeric, ParseErrorKind, Reach,
    Rounding, Settings, Sheet, StoredTarget, Value,
};

fn number(value: f64) -> Value {
    Value::number(value)
}

fn error(code: ErrorCode) -> Value {
    Value::Error(code)
}

const DECIMAL: Numeric = Numeric {
    decimal: true,
    digits: None,
    rounding: Rounding::HalfUp,
};

/// 열 a, b, c, …와 행 r1, r2, …의 표. 제목은 «가», «나», «다»다.
fn sheet(settings: Settings, rows: &[&[Value]]) -> Sheet {
    let mut sheet = Sheet::new(settings);
    let count = rows.iter().map(|row| row.len()).max().unwrap_or(0);
    for (index, title) in ["가", "나", "다", "라", "마"]
        .iter()
        .enumerate()
        .take(count)
    {
        sheet.set_column(&format!("col{}", index + 1), title, Numeric::default());
    }
    for (index, row) in rows.iter().enumerate() {
        let key = format!("r{}", index + 1);
        sheet.add_row(&key);
        for (column, value) in row.iter().enumerate() {
            sheet.set_value(&key, &format!("col{}", column + 1), value.clone());
        }
    }
    sheet
}

/// 빈 칸에 수식을 넣은 결과.
fn answer(sheet: &mut Sheet, text: &str) -> Value {
    sheet.set_column("answer", "답", Numeric::default());
    sheet.set_formula("r1", "answer", text, None).unwrap();
    sheet.recalculate();
    sheet.value("r1", "answer").unwrap()
}

fn text_of(sheet: &Sheet, row: &str, column: &str) -> String {
    sheet
        .describe(sheet.cell(row, column).unwrap())
        .unwrap()
        .text
}

#[test]
fn ac_196_수량을_바꾸면_두_결과가_바뀌고_되돌리면_돌아온다() {
    let mut sheet = Sheet::default();
    for (key, title) in [
        ("quantity", "수량"),
        ("price", "단가"),
        ("amount", "금액"),
        ("ship", "배송비"),
        ("total", "예상 합계"),
    ] {
        sheet.set_column(key, title, Numeric::default());
    }
    for key in ["다른 주문", "주문"] {
        sheet.add_row(key);
        sheet.set_value(key, "price", number(2000.0));
        sheet.set_value(key, "ship", number(500.0));
    }
    sheet.set_value("주문", "quantity", number(3.0));
    sheet
        .set_column_formula("amount", Some("=quantity*[단가]"))
        .unwrap();
    sheet.set_formula("주문", "total", "=C2+D2", None).unwrap();
    sheet.recalculate();
    let read = |sheet: &Sheet| ["amount", "total"].map(|key| sheet.value("주문", key).unwrap());
    assert_eq!(read(&sheet), [number(6000.0), number(6500.0)]);
    sheet.set_value("주문", "quantity", number(4.0));
    assert_eq!(sheet.recalculate().cells.len(), 2);
    assert_eq!(read(&sheet), [number(8000.0), number(8500.0)]);
    // 열을 옮기고 행을 정렬해도 같은 주문이다. 주소만 지금 자리로 적는다.
    sheet.order_rows(["주문", "다른 주문"]);
    sheet.order_columns(["ship", "total", "amount"]);
    assert_eq!(text_of(&sheet, "주문", "total"), "=C1+A1");
    sheet.set_value("주문", "quantity", number(3.0));
    sheet.recalculate();
    assert_eq!(read(&sheet), [number(6000.0), number(6500.0)]);
}

#[test]
fn ac_198_오류_셀만_구별되고_나머지는_계산된다() {
    let mut sheet = sheet(
        Settings {
            allowed: Some(vec![Function::Sum]),
            ..Settings::default()
        },
        &[&[
            number(1.0),
            Value::Empty,
            Value::Empty,
            Value::Empty,
            Value::Empty,
        ]],
    );
    for (column, text) in [
        ("col2", "=C1"),
        ("col3", "=B1+1"),
        ("col4", "=A1/0"),
        ("col5", "=MAX(A1)"),
    ] {
        sheet.set_formula("r1", column, text, None).unwrap();
    }
    assert_eq!(answer(&mut sheet, "=SUM(A1,2)"), number(3.0));
    let read = |sheet: &Sheet, column: &str| sheet.value("r1", column).unwrap();
    assert_eq!(read(&sheet, "col2"), error(ErrorCode::Circular));
    assert_eq!(read(&sheet, "col3"), error(ErrorCode::Circular));
    assert_eq!(read(&sheet, "col4"), error(ErrorCode::DivideByZero));
    assert_eq!(read(&sheet, "col5"), error(ErrorCode::Permission));
    // 0으로 나눈 자리는 분모다.
    let described = sheet.describe(sheet.cell("r1", "col4").unwrap()).unwrap();
    assert_eq!(&described.text[described.failure.unwrap()], "0");
    // 권한을 회수하면 앞의 결과도 읽을 수 없다.
    sheet.deny(["col1"], []);
    sheet.recalculate();
    assert_eq!(read(&sheet, "answer"), error(ErrorCode::Permission));
    assert_eq!(read(&sheet, "col1"), error(ErrorCode::Permission));
    sheet.deny([], []);
    sheet.recalculate();
    assert_eq!(read(&sheet, "answer"), number(3.0));
}

#[test]
fn ac_202_네_가지_표기가_정렬과_이름_변경_뒤에도_같은_주문을_가리킨다() {
    let mut sheet = sheet(
        Settings::default(),
        &[
            &[2.into(), 100.into()],
            &[3.into(), 100.into()],
            &[5.into(), 100.into()],
        ],
    );
    for (key, text) in [
        ("p", "=A2*B2"),
        ("q", "=[가]*[나]"),
        ("r", "=col1*col2"),
        ("s", "=A2*[나]"),
    ] {
        sheet.set_column(key, key, Numeric::default());
        sheet.set_formula("r2", key, text, None).unwrap();
    }
    sheet.set_column("col1", "주문 수량", Numeric::default());
    sheet.order_rows(["r3", "r2", "r1"]);
    sheet.order_columns(["col2", "p", "col1"]);
    sheet.recalculate();
    for key in ["p", "q", "r", "s"] {
        assert_eq!(sheet.value("r2", key), Some(number(300.0)), "{key}");
    }
    sheet.order_rows(["r2"]);
    assert_eq!(text_of(&sheet, "r2", "p"), "=C1*A1");
    assert_eq!(text_of(&sheet, "r2", "q"), "=[주문 수량]*[나]");
    assert_eq!(text_of(&sheet, "r2", "r"), "=col1*col2");
}

#[test]
fn ac_206_복사하면_고정하지_않은_주소만_옮긴다() {
    let mut sheet = sheet(
        Settings::default(),
        &[&[const { Value::Integer(1) }; 5][..]; 5],
    );
    let from = sheet.cell("r2", "col3").unwrap();
    let to = sheet.cell("r3", "col4").unwrap();
    for (text, wanted) in [
        ("=A1", "=B2"),
        ("=$A$1", "=$A$1"),
        ("=$A1", "=$A2"),
        ("=A$1", "=B$1"),
        ("=SUM(A1:B$2)", "=SUM(B$2:C2)"),
        ("=SUM(A:$B)", "=SUM(B:$B)"),
        ("=col1+[나]", "=col1+[나]"),
    ] {
        sheet.set_formula("r2", "col3", text, None).unwrap();
        let copied = sheet.copied(from, to).unwrap();
        // 끝만 고정한 범위는 두 끝이 뒤집히면 위아래를 바꿔 적는다.
        if text.contains("B$2") {
            assert!(copied == "=SUM(B2:C$2)" || copied == wanted, "{copied}");
        } else {
            assert_eq!(copied, wanted);
        }
    }
    sheet.set_formula("r2", "col3", "=A1", None).unwrap();
    let outside = sheet.cell("r1", "col3").unwrap();
    assert_eq!(sheet.copied(from, outside).unwrap(), "=#REF!");
}

#[test]
fn ac_206_범위와_전체_열과_이름을_읽고_연결하지_않은_표는_오류다() {
    let rows: Vec<Vec<Value>> = (1..=4).map(|n| vec![n.into(), (n * 10).into()]).collect();
    let rows: Vec<&[Value]> = rows.iter().map(Vec::as_slice).collect();
    let mut sheet = sheet(Settings::default(), &rows);
    sheet.set_name("sales", Some("B1:B3")).unwrap();
    assert!(sheet.set_name_by_keys("col1", &["col2"], None));
    assert_eq!(answer(&mut sheet, "=SUM(A1:B2)"), number(33.0));
    assert_eq!(answer(&mut sheet, "=SUM(A:A)"), number(10.0));
    assert_eq!(answer(&mut sheet, "=SUM(col1:col2)"), number(110.0));
    assert_eq!(answer(&mut sheet, "=SUM(@sales)"), number(60.0));
    // 열의 키와 같은 이름의 범위는 서로 다른 대상이다.
    assert_eq!(answer(&mut sheet, "=SUM(col1)"), number(1.0));
    assert_eq!(answer(&mut sheet, "=SUM(@col1)"), number(100.0));
    assert_eq!(
        answer(&mut sheet, "=SUM(orders!A1:A3)+1"),
        error(ErrorCode::Reference)
    );
    assert_eq!(answer(&mut sheet, "=@없음"), error(ErrorCode::Name));
    assert_eq!(answer(&mut sheet, "=A9"), error(ErrorCode::Reference));
    // 이름의 대상을 바꾸면 쓰던 수식도 따라간다.
    answer(&mut sheet, "=SUM(@sales)");
    sheet.set_name("sales", Some("A1:A2")).unwrap();
    sheet.recalculate();
    assert_eq!(sheet.value("r1", "answer"), Some(number(3.0)));
    // 일부만 받은 표에서는 전체 열을 계산하지 않는다.
    sheet
        .set_formula("r1", "answer", "=SUM(A:A)", None)
        .unwrap();
    sheet.set_complete(false);
    sheet.recalculate();
    assert_eq!(
        sheet.value("r1", "answer"),
        Some(error(ErrorCode::NotAvailable))
    );
}

#[test]
fn ac_207_바뀐_값에_기대는_수식만_다시_계산한다() {
    let mut sheet = sheet(Settings::default(), &[&[const { Value::Integer(1) }; 5]]);
    sheet.set_formula("r1", "col2", "=A1+1", None).unwrap();
    sheet.set_formula("r1", "col3", "=B1+1", None).unwrap();
    sheet.set_formula("r1", "col5", "=D1+1", None).unwrap();
    assert_eq!(sheet.recalculate().cells.len(), 3);
    sheet.set_value("r1", "col1", 5.into());
    assert_eq!(sheet.pending(), 2);
    let keys: Vec<String> = sheet
        .recalculate()
        .cells
        .iter()
        .map(|cell| sheet.column_key(cell.column).to_owned())
        .collect();
    assert_eq!(keys, ["col2", "col3"]);
    assert_eq!(sheet.value("r1", "col3"), Some(number(7.0)));
    sheet.set_formula("r1", "col1", "=C1", None).unwrap();
    sheet.recalculate();
    for column in ["col1", "col2", "col3"] {
        assert_eq!(sheet.value("r1", column), Some(error(ErrorCode::Circular)));
    }
    assert_eq!(sheet.value("r1", "col5"), Some(number(2.0)));
    // 끊으면 다시 계산된다.
    sheet.set_value("r1", "col1", 1.into());
    sheet.recalculate();
    assert_eq!(sheet.value("r1", "col3"), Some(number(3.0)));
    // IFERROR로도 순환을 숨기지 않는다.
    sheet
        .set_formula("r1", "col1", "=IFERROR(A1,0)", None)
        .unwrap();
    sheet.recalculate();
    assert_eq!(sheet.value("r1", "col1"), Some(error(ErrorCode::Circular)));
}

#[test]
fn ac_210_십진수와_열별_반올림() {
    let mut sheet = Sheet::default();
    for (key, numeric) in [
        ("a", Numeric::default()),
        ("b", Numeric::default()),
        ("float", Numeric::default()),
        ("decimal", DECIMAL),
        (
            "half",
            Numeric {
                digits: Some(2),
                ..DECIMAL
            },
        ),
        (
            "down",
            Numeric {
                digits: Some(2),
                rounding: Rounding::Down,
                ..DECIMAL
            },
        ),
        (
            "up",
            Numeric {
                digits: Some(2),
                rounding: Rounding::Up,
                ..Numeric::default()
            },
        ),
    ] {
        sheet.set_column(key, key, numeric);
    }
    sheet.add_row("r1");
    sheet.set_value("r1", "a", number(0.1));
    sheet.set_value("r1", "b", number(0.2));
    for key in ["float", "decimal"] {
        sheet.set_column_formula(key, Some("=a+b")).unwrap();
    }
    sheet.set_column_formula("half", Some("=1.236")).unwrap();
    sheet.set_column_formula("down", Some("=1.236")).unwrap();
    sheet.set_column_formula("up", Some("=1.231")).unwrap();
    sheet.recalculate();
    let read = |key: &str| match sheet.value("r1", key).unwrap() {
        Value::Decimal(value) => value.to_string(),
        value => value.as_f64().unwrap().to_string(),
    };
    assert_eq!(read("decimal"), "0.3");
    assert_eq!(read("float"), "0.30000000000000004");
    assert_eq!(
        (read("half"), read("down"), read("up")),
        ("1.24".into(), "1.23".into(), "1.24".into())
    );
}

#[test]
fn ac_249_수량과_단가의_합계와_조건_집계() {
    let mut sheet = sheet(
        Settings::default(),
        &[
            &[2.into(), 100.into()],
            &[3.into(), 100.into()],
            &[5.into(), 100.into()],
        ],
    );
    sheet.set_column("amount", "금액", Numeric::default());
    sheet.set_column_formula("amount", Some("=A1*B1")).unwrap();
    for (text, wanted) in [
        ("=SUM(A1:A3)", 10.0),
        ("=SUM(C:C)", 1000.0),
        ("=COUNTIF(A1:A3,\">=3\")", 2.0),
        ("=SUMIF(A1:A3,\">=3\")", 8.0),
        ("=SUMIF(A1:A3,\">=3\",C1:C3)", 800.0),
        ("=AVERAGEIF(A1:A3,\">=3\")", 4.0),
        ("=MAX(A1:A3)-MIN(A1:A3)", 3.0),
        ("=ROUND(1.005,2)", 1.01),
        ("=ROUND(1250,-2)", 1300.0),
        ("=ABS(2-5)*50%", 1.5),
        ("=IF(AND(A1>1,NOT(B1<100)),1,2)", 1.0),
        ("=IFERROR(A1/0,7)", 7.0),
        ("=-2-3*(4-1)", -11.0),
    ] {
        assert_eq!(answer(&mut sheet, text), number(wanted), "{text}");
    }
    assert_eq!(answer(&mut sheet, "=ISERROR(A1/0)"), true.into());
    assert_eq!(answer(&mut sheet, "=OR(A1>9,B1=100)"), true.into());
    assert_eq!(answer(&mut sheet, "=IF(A1>9,1)"), false.into());
    assert_eq!(answer(&mut sheet, "=\"가\"\"나\""), Value::text("가\"나"));
    // 보류한 함수는 다른 계산으로 바꾸지 않는다.
    assert_eq!(answer(&mut sheet, "=MEDIAN(A1:A3)"), error(ErrorCode::Name));
    assert!(Function::find("median").is_none() && Function::find("sumif").is_some());
}

#[test]
fn ac_391_빈_셀() {
    let rows: [&[Value]; 1] = [&[Value::Empty, 10.into(), 20.into(), Value::text("")]];
    let mut plain = sheet(Settings::default(), &rows);
    for (text, wanted) in [
        ("=10+A1", number(10.0)),
        ("=10*A1", number(0.0)),
        ("=10/A1", error(ErrorCode::DivideByZero)),
        ("=SUM(A1:C1)", number(30.0)),
        ("=AVERAGE(A1:C1)", number(15.0)),
        ("=COUNT(A1:C1)", number(2.0)),
        ("=AVERAGE(A1:A1)", error(ErrorCode::DivideByZero)),
        ("=ISBLANK(A1)", true.into()),
        ("=ISBLANK(D1)", false.into()),
        ("=10+D1", error(ErrorCode::Value)),
    ] {
        assert_eq!(answer(&mut plain, text), wanted, "{text}");
    }
    plain.set_value("r1", "col1", 0.into());
    assert_eq!(answer(&mut plain, "=AVERAGE(A1:C1)"), number(10.0));
    let mut strict = sheet(
        Settings {
            strict: true,
            ..Settings::default()
        },
        &rows,
    );
    for text in ["=10+A1", "=10*A1", "=10/A1"] {
        assert_eq!(answer(&mut strict, text), error(ErrorCode::Value), "{text}");
    }
    assert_eq!(answer(&mut strict, "=AVERAGE(A1:C1)"), number(15.0));
}

#[test]
fn ac_392_숫자처럼_적은_글자() {
    let rows: [&[Value]; 1] = [&[10.into(), Value::text("20"), Value::text("스물")]];
    let mut plain = sheet(Settings::default(), &rows);
    assert_eq!(answer(&mut plain, "=A1+B1"), error(ErrorCode::Value));
    assert_eq!(answer(&mut plain, "=SUM(A1:C1)"), number(10.0));
    let mut coerce = sheet(
        Settings {
            coerce: true,
            ..Settings::default()
        },
        &rows,
    );
    assert_eq!(answer(&mut coerce, "=A1+B1"), number(30.0));
    assert_eq!(answer(&mut coerce, "=A1+C1"), error(ErrorCode::Value));
    assert_eq!(coerce.value("r1", "col2"), Some(Value::text("20")));
}

#[test]
fn ac_394_정수와_소수와_십진수() {
    let mut sheet = sheet(
        Settings::default(),
        &[&[5.into(), 2.into(), number(0.1), number(1.0 / 3.0)]],
    );
    assert_eq!(answer(&mut sheet, "=A1+B1"), Value::Integer(7));
    assert_eq!(answer(&mut sheet, "=A1/B1"), Value::Float(2.5));
    assert_eq!(answer(&mut sheet, "=6/B1"), Value::Integer(3));
    assert_eq!(
        answer(&mut sheet, "=9223372036854775000+9223372036854775000"),
        number(18_446_744_073_709_550_000.0)
    );
    sheet.set_column("exact", "정확", DECIMAL);
    let mut exact = |text: &str| {
        sheet.set_formula("r1", "exact", text, None).unwrap();
        sheet.recalculate();
        let cell = sheet.cell("r1", "exact").unwrap();
        (sheet.value_at(cell), sheet.is_approximate(cell))
    };
    let decimal = |text: &str| Value::Decimal(omgr_formula::Decimal::parse(text).unwrap());
    assert_eq!(exact("=1.234+1.234+1.234"), (decimal("3.702"), false));
    assert_eq!(exact("=C1+0.2"), (decimal("0.3"), false));
    // 계산하면서 생긴 끝자리를 십진수로 옮기면 알린다.
    assert!(exact("=D1*3").1);
    assert_eq!(exact("=1e30*1e30").0, error(ErrorCode::Number));
}

#[test]
fn ac_395_같은_제목은_고르게_하고_후보를_알린다() {
    let mut sheet = sheet(Settings::default(), &[&[1.into(), 2.into()]]);
    sheet.set_column("a1", "가", Numeric::default());
    sheet.set_column("answer", "답", Numeric::default());
    let read = |text: &str| sheet.inspect(text, Some("r1")).unwrap_err();
    let ambiguous = |keys: [&str; 2]| ParseErrorKind::Ambiguous {
        candidates: keys.map(str::to_owned).to_vec(),
    };
    let error = read("=1+[가]");
    assert_eq!((error.kind, error.span), (ambiguous(["col1", "a1"]), 3..8));
    // 키와 주소가 같은 글자면 어느 쪽인지 알 수 없다.
    assert_eq!(read("=a1").kind, ambiguous(["a1", "col1"]));
    assert!(sheet.inspect("=A1", Some("r1")).is_ok());
}

#[test]
fn ac_396_넣고_지우고_정렬할_때의_범위() {
    let rows = vec![&[Value::Integer(1)][..]; 11];
    let build = |extend| {
        let mut sheet = sheet(
            Settings {
                extend,
                ..Settings::default()
            },
            &rows,
        );
        assert_eq!(answer(&mut sheet, "=SUM(A1:A10)"), number(10.0));
        sheet
    };
    let total = |sheet: &mut Sheet| {
        sheet.recalculate();
        (
            sheet.value("r1", "answer").unwrap(),
            text_of(sheet, "r1", "answer"),
        )
    };
    let mut inside = build(false);
    inside.insert_row("새 행", Beside::After("r5"));
    inside.set_value("새 행", "col1", 5.into());
    assert_eq!(total(&mut inside), (number(15.0), "=SUM(A1:A11)".into()));
    // 취소하면 함께 돌아온다.
    inside.remove_rows(["새 행"]);
    assert_eq!(total(&mut inside), (number(10.0), "=SUM(A1:A10)".into()));
    inside.remove_rows(["r3"]);
    assert_eq!(total(&mut inside), (number(9.0), "=SUM(A1:A9)".into()));
    inside.add_row("r3");
    inside.order_rows(
        (1..=11)
            .map(|n| format!("r{n}"))
            .collect::<Vec<_>>()
            .iter()
            .map(String::as_str),
    );
    assert_eq!(total(&mut inside), (number(10.0), "=SUM(A1:A10)".into()));
    // 정렬해도 같은 열 행이다. 떨어진 자리는 나눠 적고, 그 글자를 다시 읽어도 같다.
    inside.order_rows(["r11", "r2"]);
    let (value, text) = total(&mut inside);
    assert_eq!(
        (value, text.as_str()),
        (number(10.0), "=SUM((A3:A3,A2:A2,A4:A11))")
    );
    assert_eq!(answer(&mut inside, &text), number(10.0));

    let mut after = build(false);
    after.insert_row("새 행", Beside::After("r10"));
    after.set_value("새 행", "col1", 5.into());
    assert_eq!(total(&mut after).0, number(10.0));
    let mut extended = build(true);
    extended.insert_row("새 행", Beside::After("r10"));
    extended.set_value("새 행", "col1", 5.into());
    assert_eq!(total(&mut extended), (number(15.0), "=SUM(A1:A11)".into()));

    // 하나만 가리키던 행을 지우면 참조가 사라진다.
    let mut single = build(false);
    answer(&mut single, "=A3+1");
    single.remove_rows(["r3"]);
    assert_eq!(
        total(&mut single),
        (error(ErrorCode::Reference), "=#REF!+1".into())
    );
    single.add_row("r3");
    assert_eq!(total(&mut single).0, number(2.0));
}

#[test]
fn ac_396_열_방향도_같다() {
    let mut sheet = sheet(
        Settings::default(),
        &[&[1.into(), 1.into(), 1.into(), 1.into()], &[Value::Empty]],
    );
    sheet.set_column("answer", "답", Numeric::default());
    sheet
        .set_formula("r2", "answer", "=SUM(A1:C1)", None)
        .unwrap();
    let total = |sheet: &mut Sheet| {
        sheet.recalculate();
        (
            sheet.value("r2", "answer").unwrap(),
            text_of(sheet, "r2", "answer"),
        )
    };
    sheet.insert_column("mid", "사이", Numeric::default(), Beside::After("col2"));
    sheet.set_value("r1", "mid", 5.into());
    assert_eq!(total(&mut sheet), (number(8.0), "=SUM(A1:D1)".into()));
    sheet.insert_column("end", "끝", Numeric::default(), Beside::After("col3"));
    sheet.set_value("r1", "end", 5.into());
    assert_eq!(total(&mut sheet).0, number(8.0));
    sheet.remove_column("mid");
    assert_eq!(total(&mut sheet), (number(3.0), "=SUM(A1:C1)".into()));
    sheet.order_columns(["col3", "answer", "col1", "col2"]);
    assert_eq!(
        total(&mut sheet),
        (number(3.0), "=SUM((C1:D1,A1:A1))".into())
    );
}

#[test]
fn ac_397_저장한_대상으로_자리가_바뀐_뒤에도_같은_셀을_찾는다() {
    let rows = [
        &[1.into(), 10.into()][..],
        &[2.into(), 20.into()],
        &[3.into(), 30.into()],
    ];
    let mut before = sheet(Settings::default(), &rows);
    answer(&mut before, "=B2+SUM(A1:A2)+[가]+col2");
    let kept = before
        .describe(before.cell("r1", "answer").unwrap())
        .unwrap();
    assert_eq!(kept.targets.len(), 4);
    let mut again = sheet(Settings::default(), &rows);
    again.set_column("answer", "답", Numeric::default());
    again.set_column("col1", "바뀐 제목", Numeric::default());
    again.order_rows(["r3", "r2", "r1"]);
    assert!(again.load_formula("r1", "answer", &kept.text, Some(&kept.targets)));
    again.recalculate();
    assert_eq!(
        again.value("r1", "answer"),
        Some(number(20.0 + 3.0 + 1.0 + 10.0))
    );
    // 아직 받지 않은 행은 빈 셀로 보지 않는다.
    let far = [StoredTarget::Cell {
        row: "r99".into(),
        column: "col1".into(),
    }];
    again.load_formula("r1", "answer", "=A99+1", Some(&far));
    again.recalculate();
    assert_eq!(
        again.value("r1", "answer"),
        Some(error(ErrorCode::NotAvailable))
    );
    again.add_row("r99");
    again.set_value("r99", "col1", 4.into());
    again.recalculate();
    assert_eq!(again.value("r1", "answer"), Some(number(5.0)));
}

#[test]
fn ac_399_한도의_경계와_초과를_구분한다() {
    let limits = Limits {
        length: 60,
        depth: 3,
        arguments: 4,
        cells: 6,
        operations: 40,
        ..Limits::default()
    };
    let rows = vec![&[Value::Integer(1)][..]; 7];
    let mut sheet = sheet(
        Settings {
            limits,
            ..Settings::default()
        },
        &rows,
    );
    sheet.set_column("answer", "답", Numeric::default());
    assert!(sheet.inspect(&format!("={}", "1".repeat(59)), None).is_ok());
    let kind = |text: &str| sheet.inspect(text, None).unwrap_err().kind;
    assert_eq!(kind(&"1".repeat(61)), ParseErrorKind::TooLong { limit: 60 });
    assert!(sheet.inspect("=ABS(ABS(ABS(1)))", None).is_ok());
    assert_eq!(
        kind("=ABS(ABS(ABS(ABS(1))))"),
        ParseErrorKind::TooDeep { limit: 3 }
    );
    assert!(sheet.inspect("=SUM(1,2,3,4)", None).is_ok());
    assert_eq!(
        kind("=SUM(1,2,3,4,5)"),
        ParseErrorKind::TooManyArguments { limit: 4 }
    );
    assert_eq!(answer(&mut sheet, "=SUM(A1:A6)"), number(6.0));
    assert_eq!(answer(&mut sheet, "=SUM(A1:A7)"), error(ErrorCode::Limit));
    // 한도를 넘긴 것은 다른 값으로 바꾸지 않는다.
    assert_eq!(
        answer(&mut sheet, "=IFERROR(SUM(A1:A7),0)"),
        error(ErrorCode::Limit)
    );
    assert_eq!(
        answer(&mut sheet, "=1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1+1"),
        error(ErrorCode::Limit)
    );
}

#[test]
fn ac_399_시간을_넘기면_멈춘다() {
    // 볼 때마다 10ms가 지나는 시계
    let now = Rc::new(Shared::new(0.0));
    let build = |formula_ms, total_ms| {
        let time = Rc::clone(&now);
        let mut sheet = Sheet::with_clock(
            Settings {
                limits: Limits {
                    formula_ms,
                    total_ms,
                    ..Limits::default()
                },
                ..Settings::default()
            },
            Box::new(move || time.replace(time.get() + 10.0)),
        );
        sheet.set_column("n", "수", Numeric::default());
        sheet.set_column("answer", "답", Numeric::default());
        for index in 0..20_000 {
            let id = sheet.add_row(&format!("r{index}"));
            sheet.put_value(
                omgr_formula::Cell {
                    row: id,
                    column: sheet.column("n").unwrap(),
                },
                1.into(),
            );
        }
        sheet
            .set_formula("r0", "answer", "=SUM(n:n)", None)
            .unwrap();
        sheet.set_formula("r1", "answer", "=1+1", None).unwrap();
        sheet
    };
    let mut slow = build(50.0, 30_000.0);
    assert!(!slow.recalculate().stopped);
    assert_eq!(slow.value("r0", "answer"), Some(error(ErrorCode::Timeout)));
    assert_eq!(slow.value("r1", "answer"), Some(number(2.0)));
    let mut stopped = build(1_000.0, 50.0);
    assert!(stopped.recalculate().stopped);
    assert_eq!(
        stopped.value("r1", "answer"),
        Some(error(ErrorCode::Timeout))
    );
    let mut enough = build(1_000.0, 30_000.0);
    enough.recalculate();
    assert_eq!(enough.value("r0", "answer"), Some(number(20_000.0)));
}

#[test]
fn 읽을_수_없는_수식은_자리와_까닭을_알리고_앞의_값을_둔다() {
    let mut sheet = sheet(Settings::default(), &[&[2.into(), 3.into()]]);
    for (text, kind, at) in [
        ("=SUM(A1:B1", ParseErrorKind::UnclosedParenthesis, 4..5),
        ("=1+", ParseErrorKind::MissingValue, 3..3),
        ("=(1+2))", ParseErrorKind::Unexpected, 6..7),
        ("=\"가", ParseErrorKind::UnclosedQuote, 1..5),
        ("=2^3", ParseErrorKind::UnsupportedOperator, 2..3),
        ("=", ParseErrorKind::Empty, 1..1),
        ("=1 2", ParseErrorKind::Unexpected, 3..4),
        ("=SUM(,1)", ParseErrorKind::MissingValue, 5..6),
    ] {
        let error = sheet.set_formula("r1", "col1", text, None).unwrap_err();
        assert_eq!((error.kind, error.span), (kind, at), "{text}");
    }
    assert!(matches!(
        sheet
            .set_formula("r1", "col1", "=IF(1)", None)
            .unwrap_err()
            .kind,
        ParseErrorKind::ArgumentCount {
            least: 2,
            most: Some(3),
            ..
        }
    ));
    assert_eq!(sheet.value("r1", "col1"), Some(number(2.0)));
    // 저장돼 있던 틀린 수식은 글자를 남긴 채 오류로 보인다.
    assert!(sheet.load_formula("r1", "col1", "=SUM(A1:", None));
    sheet.recalculate();
    assert_eq!(sheet.value("r1", "col1"), Some(error(ErrorCode::Name)));
    assert_eq!(text_of(&sheet, "r1", "col1"), "=SUM(A1:");
}

#[test]
fn 미리보기는_표의_값을_바꾸지_않는다() {
    let mut sheet = sheet(
        Settings::default(),
        &[
            &[2.into(), 3.into(), Value::Empty],
            &[4.into(), 5.into(), Value::Empty],
        ],
    );
    sheet.set_column_formula("col3", Some("=A1*B1")).unwrap();
    sheet.set_column("answer", "답", Numeric::default());
    sheet
        .set_formula("r1", "answer", "=SUM(C:C)", None)
        .unwrap();
    sheet.recalculate();
    let read = |sheet: &Sheet| {
        [("r1", "col3"), ("r1", "answer")].map(|(row, column)| sheet.value(row, column).unwrap())
    };
    let before = read(&sheet);
    let values = sheet
        .preview(
            &[
                Edit::Value {
                    row: "r1",
                    column: "col1",
                    value: 10.into(),
                },
                Edit::Value {
                    row: "새 행",
                    column: "col1",
                    value: 1.into(),
                },
                Edit::Formula {
                    row: "r2",
                    column: "col1",
                    text: "=B2",
                    targets: None,
                },
            ],
            Reach::All,
        )
        .unwrap()
        .values;
    let found: Vec<(String, Value)> = values
        .iter()
        .map(|(cell, value)| {
            (
                format!(
                    "{} {}",
                    sheet.row_key(cell.row),
                    sheet.column_key(cell.column)
                ),
                value.clone(),
            )
        })
        .collect();
    for (name, wanted) in [
        ("r1 col3", 30.0),
        ("r2 col1", 5.0),
        ("r2 col3", 25.0),
        ("새 행 col3", 0.0),
        ("r1 answer", 55.0),
    ] {
        assert!(
            found.contains(&(name.into(), number(wanted))),
            "{name} {found:?}"
        );
    }
    assert_eq!(read(&sheet), before);
    assert!(sheet.row("새 행").is_none() && sheet.pending() == 0);
    assert!(!sheet.has_formula(sheet.cell("r2", "col1").unwrap()));
    // 되돌린 뒤에도 관계가 그대로다.
    sheet.set_value("r2", "col2", 10.into());
    sheet.recalculate();
    assert_eq!(sheet.value("r1", "answer"), Some(number(46.0)));
    let (at, error) = sheet
        .preview(
            &[Edit::Formula {
                row: "r1",
                column: "col1",
                text: "=(",
                targets: None,
            }],
            Reach::All,
        )
        .unwrap_err();
    assert_eq!((at, error.kind), (0, ParseErrorKind::MissingValue));
    assert_eq!(sheet.value("r1", "col1"), Some(number(2.0)));
}

#[test]
fn 긴_식과_깊은_괄호에도_멈추지_않는다() {
    let mut sheet = sheet(Settings::default(), &[&[1.into()]]);
    let long = format!("={}1", "1+".repeat(4_000));
    assert_eq!(answer(&mut sheet, &long), number(4001.0));
    for text in [
        format!("={}", "(".repeat(8_000)),
        format!("={}1", "-".repeat(8_000)),
        format!("=1{}", "%".repeat(8_000)),
    ] {
        assert!(sheet.inspect(&text, None).is_err());
    }
    // 받아들이는 가장 깊은 식은 끝까지 계산한다.
    let nested = |open: &str, close: &str, deep: usize| {
        format!("={}1{}", open.repeat(deep), close.repeat(deep))
    };
    for (open, close, deep) in [("(", ")", 100), ("-", "", 100), ("ABS(", ")", 64)] {
        assert_eq!(
            answer(&mut sheet, &nested(open, close, deep)),
            number(1.0),
            "{open}"
        );
        assert!(!text_of(&sheet, "r1", "answer").is_empty());
        assert!(
            sheet.inspect(&nested(open, close, deep + 1), None).is_err(),
            "{open}"
        );
    }
}

#[test]
fn 길게_이어진_참조도_순서대로_계산한다() {
    let mut sheet = Sheet::default();
    sheet.set_column("n", "수", Numeric::default());
    let rows: Vec<String> = (0..20_000).map(|index| format!("r{index}")).collect();
    for row in &rows {
        sheet.add_row(row);
    }
    sheet.set_value("r19999", "n", 1.into());
    for (index, row) in rows.iter().take(19_999).enumerate() {
        sheet
            .set_formula(row, "n", &format!("=A{}+1", index + 2), None)
            .unwrap();
    }
    assert_eq!(sheet.recalculate().cells.len(), 19_999);
    assert_eq!(sheet.value("r0", "n"), Some(number(20_000.0)));
}

#[test]
fn 전체_합계를_읽는_계산_열도_빨리_다시_계산한다() {
    let mut sheet = Sheet::default();
    sheet.set_column("n", "수", Numeric::default());
    sheet.set_column("share", "비율", Numeric::default());
    sheet.set_column_formula("share", Some("=n/1000")).unwrap();
    for index in 0..5_000 {
        sheet.add_row(&format!("r{index}"));
        sheet.set_value(&format!("r{index}"), "n", 1.into());
    }
    sheet.recalculate();
    sheet
        .set_column_formula("share", Some("=n/@total"))
        .unwrap();
    assert!(sheet.set_name_by_keys("total", &["n"], None));
    sheet.recalculate();
    assert_eq!(sheet.value("r7", "share"), Some(error(ErrorCode::Value)));
    // 계산 열에 값을 넣어도 수식이 정한다.
    sheet.set_value("r7", "share", 9.into());
    sheet.set_column_formula("share", Some("=n*2")).unwrap();
    sheet.set_formula("r7", "share", "=n*3", None).unwrap();
    sheet.recalculate();
    assert_eq!(sheet.value("r7", "share"), Some(number(3.0)));
    sheet.set_value("r7", "share", 9.into());
    assert_eq!(sheet.recalculate().cells.len(), 1);
    assert_eq!(sheet.value("r7", "share"), Some(number(2.0)));
}

#[test]
fn 미리보기가_받지_않은_행의_상태를_바꾸지_않는다() {
    let mut sheet = sheet(Settings::default(), &[&[1.into(), Value::Empty]]);
    let far = [StoredTarget::Cell {
        row: "먼 행".into(),
        column: "col1".into(),
    }];
    sheet.set_formula("r1", "col2", "=A9", Some(&far)).unwrap();
    sheet.recalculate();
    sheet
        .preview(
            &[Edit::Value {
                row: "먼 행",
                column: "col1",
                value: 3.into(),
            }],
            Reach::All,
        )
        .unwrap();
    sheet.invalidate();
    sheet.recalculate();
    assert_eq!(
        sheet.value("r1", "col2"),
        Some(error(ErrorCode::NotAvailable))
    );
}

#[test]
fn 앞의_쪽을_받지_않아도_화면의_행_번호로_읽고_적는다() {
    let rows = vec![&[Value::Integer(1), Value::Integer(2)][..]; 4];
    let mut sheet = sheet(Settings::default(), &rows);
    sheet.set_complete(false);
    // 31, 32, 33과 41행이다. 사이의 행은 받지 않았다.
    sheet.number_rows([("r1", 30), ("r2", 31), ("r3", 32), ("r4", 40)]);
    assert_eq!(answer(&mut sheet, "=SUM(A31:B33)+A41"), number(10.0));
    assert_eq!(text_of(&sheet, "r1", "answer"), "=SUM(A31:B33)+A41");
    assert_eq!(
        answer(&mut sheet, "=SUM(A31:A41)"),
        error(ErrorCode::NotAvailable)
    );
    assert_eq!(answer(&mut sheet, "=A1"), error(ErrorCode::NotAvailable));
    let from = sheet.cell("r1", "col1").unwrap();
    sheet.set_formula("r1", "col1", "=B32", None).unwrap();
    assert_eq!(
        sheet
            .copied(from, sheet.cell("r2", "col1").unwrap())
            .unwrap(),
        "=B33"
    );
    sheet
        .preview(
            &[Edit::Row {
                row: "새 행",
                beside: Some(Beside::First),
            }],
            Reach::All,
        )
        .unwrap();
    assert_eq!(text_of(&sheet, "r1", "col1"), "=B32");
}

#[test]
fn 넣어_본_새_행도_범위에_들고_되돌린다() {
    let rows = vec![&[Value::Integer(1)][..]; 3];
    let mut sheet = sheet(Settings::default(), &rows);
    sheet.set_name("all", Some("A1:A3")).unwrap();
    sheet.set_column("total", "합계", Numeric::default());
    sheet
        .set_column_formula("total", Some("=SUM(A$1:A$3)"))
        .unwrap();
    assert_eq!(answer(&mut sheet, "=SUM(@all)"), number(3.0));
    let edits = [
        Edit::Row {
            row: "새 행",
            beside: Some(Beside::Before("r3")),
        },
        Edit::Value {
            row: "새 행",
            column: "col1",
            value: 5.into(),
        },
        Edit::Formula {
            row: "r2",
            column: "col1",
            text: "=A1+1",
            targets: None,
        },
    ];
    let seen = |sheet: &Sheet, values: &[(omgr_formula::Cell, Value)], column: &str| {
        let cell = sheet.cell("r1", column).unwrap();
        values
            .iter()
            .find(|(other, _)| *other == cell)
            .map(|(_, value)| value.clone())
    };
    let done = sheet.preview(&edits, Reach::All).unwrap();
    assert_eq!(seen(&sheet, &done.values, "answer"), Some(number(9.0)));
    assert_eq!(seen(&sheet, &done.values, "total"), Some(number(9.0)));
    // 수동 계산이면 새로 적은 수식만 계산하고 나머지는 알리기만 한다.
    let own = sheet.preview(&edits, Reach::Own).unwrap();
    assert_eq!(own.values.len(), 1);
    assert!(own.pending.contains(&sheet.cell("r1", "answer").unwrap()));
    sheet.invalidate();
    sheet.recalculate();
    assert_eq!(sheet.value("r1", "answer"), Some(number(3.0)));
    assert_eq!(sheet.value("r3", "total"), Some(number(3.0)));
    let (_, grown) = sheet.insert_row("새 행", Beside::After("r1"));
    assert!(grown.is_empty());
    sheet.recalculate();
    assert_eq!(text_of(&sheet, "r1", "total"), "=SUM(A$1:A$4)");
}

/// 브라우저 시험(`tests/e2e/formulas.spec.mjs`)도 같은 파일을 읽어 웹의 결과와 견준다.
#[test]
fn 네이티브와_웹이_함께_보는_예시() {
    let blank = || Value::Empty;
    let rows = [
        [number(2.0), number(3.0), blank()],
        [number(3.0), number(20.0), Value::Text("글자".into())],
        [number(5.0), number(30.0), blank()],
    ];
    let rows: Vec<&[Value]> = rows.iter().map(<[Value; 3]>::as_slice).collect();
    for line in include_str!("examples.tsv").lines() {
        let (text, expected) = line.split_once('\t').unwrap();
        let expected = expected
            .parse()
            .map_or_else(|_| error(ErrorCode::parse(expected)), number);
        assert_eq!(
            answer(&mut sheet(Settings::default(), &rows), text),
            expected,
            "{text}"
        );
    }
}

/// 빈 열 하나를 더한 뒤 그 첫 행에 수식을 둔다.
fn put(sheet: &mut Sheet, row: &str, text: &str) {
    if sheet.column("answer").is_none() {
        sheet.set_column("answer", "답", Numeric::default());
    }
    sheet.set_formula(row, "answer", text, None).unwrap();
    sheet.recalculate();
}

fn ones(count: usize) -> Sheet {
    let row = [number(1.0)];
    let rows: Vec<&[Value]> = std::iter::repeat_n(row.as_slice(), count).collect();
    sheet(Settings::default(), &rows)
}

#[test]
fn 지운_행이_있던_범위에_행을_끼우고_복사한다() {
    let mut sheet = ones(4);
    put(&mut sheet, "r1", "=SUM(A1:A3)");
    sheet.remove_rows(["r2"]);
    sheet.recalculate();
    let answer_cell = sheet.cell("r1", "answer").unwrap();
    let below = sheet.cell("r3", "answer").unwrap();
    assert_eq!(sheet.copied(answer_cell, below).unwrap(), "=SUM(A2:A3)");
    sheet.insert_row("fresh", Beside::After("r1"));
    sheet.set_value("fresh", "col1", number(5.0));
    sheet.recalculate();
    assert_eq!(sheet.value("r1", "answer"), Some(number(7.0)));
}

#[test]
fn 되살린_행의_식도_다시_계산한다() {
    let mut sheet = sheet(Settings::default(), &[&[number(10.0)], &[Value::Empty]]);
    put(&mut sheet, "r2", "=A1*2");
    sheet.remove_rows(["r2"]);
    sheet.set_value("r1", "col1", number(20.0));
    sheet.recalculate();
    sheet.add_row("r2");
    sheet.recalculate();
    assert_eq!(sheet.value("r2", "answer"), Some(number(40.0)));
}

#[test]
fn 자료보다_먼저_정한_식의_주소는_행을_받으면_잇는다() {
    let mut sheet = Sheet::default();
    for (key, title) in [("a", "가"), ("b", "나"), ("c", "다"), ("d", "라")] {
        sheet.set_column(key, title, Numeric::default());
    }
    sheet.set_column_formula("b", Some("=$A$1*2")).unwrap();
    sheet
        .set_column_formula("c", Some("=SUM(A$1:A$2)+A1"))
        .unwrap();
    sheet.set_complete(false);
    for (key, value) in [("r1", 3.0), ("r2", 4.0)] {
        sheet.add_row(key);
        sheet.set_value(key, "a", number(value));
    }
    sheet.load_formula("r1", "d", "=A3", None);
    sheet.recalculate();
    assert_eq!(sheet.value("r2", "b"), Some(number(6.0)));
    assert_eq!(sheet.value("r2", "c"), Some(number(11.0)));
    assert_eq!(sheet.value("r1", "d"), Some(error(ErrorCode::NotAvailable)));
    sheet.add_row("r3");
    sheet.set_value("r3", "a", number(9.0));
    sheet.recalculate();
    assert_eq!(sheet.value("r1", "d"), Some(number(9.0)));
    // 모두 받은 뒤에도 없는 행은 없는 셀이다.
    sheet.load_formula("r2", "d", "=A9", None);
    sheet.set_complete(true);
    sheet.recalculate();
    assert_eq!(sheet.value("r2", "d"), Some(error(ErrorCode::Reference)));
}

#[test]
fn 거꾸로_적은_범위는_고정한_끝도_함께_바꾼다() {
    let mut sheet = ones(4);
    put(&mut sheet, "r1", "=SUM(A$3:A1)");
    let (from, to) = (
        sheet.cell("r1", "answer").unwrap(),
        sheet.cell("r2", "answer").unwrap(),
    );
    assert_eq!(sheet.copied(from, to).unwrap(), "=SUM(A2:A$3)");
}

#[test]
fn 떨어진_전체_열은_사이의_열을_넣지_않는다() {
    let row = [number(1.0), number(10.0), number(100.0)];
    let mut sheet = sheet(Settings::default(), &[&row, &row]);
    for (text, moved) in [
        ("=SUM(A:B)", "=SUM((A:A,C:C))"),
        ("=SUM([가]:[나])", "=SUM(([가]:[가],[나]:[나]))"),
    ] {
        sheet.order_columns(["col1", "col2", "col3"]);
        put(&mut sheet, "r1", text);
        sheet.order_columns(["col1", "col3", "col2"]);
        assert_eq!(text_of(&sheet, "r1", "answer"), moved);
        put(&mut sheet, "r2", moved);
        assert_eq!(sheet.value("r2", "answer"), Some(number(22.0)));
    }
}

#[test]
fn 조건을_본_행과_더할_행의_짝은_정렬해도_같다() {
    let rows: [&[Value]; 2] = [&[number(1.0), number(10.0)], &[number(0.0), number(20.0)]];
    let mut sheet = sheet(Settings::default(), &rows);
    put(&mut sheet, "r1", "=SUMIF(A1:A2,1,B:B)");
    sheet.order_rows(["r2", "r1"]);
    sheet.set_value("r2", "col2", number(30.0));
    sheet.recalculate();
    assert_eq!(sheet.value("r1", "answer"), Some(number(10.0)));
}

#[test]
fn 고른_셀만_계산해도_순환을_찾는다() {
    let mut sheet = sheet(Settings::default(), &[&[number(1.0), Value::Empty]]);
    sheet.set_formula("r1", "col2", "=A1+1", None).unwrap();
    sheet.recalculate();
    let edit = Edit::Formula {
        row: "r1",
        column: "col1",
        text: "=B1+1",
        targets: None,
    };
    let seen = sheet.preview(&[edit], Reach::Own).unwrap();
    assert_eq!(seen.values[0].1, error(ErrorCode::Circular));
    sheet.set_formula("r1", "col1", "=B1+1", None).unwrap();
    let own = sheet.cell("r1", "col1").unwrap();
    sheet.recalculate_only(&[own]);
    assert_eq!(sheet.value("r1", "col1"), Some(error(ErrorCode::Circular)));
}

#[test]
fn 큰_정수와_긴_십진수의_끝자리를_지킨다() {
    let mut plain = ones(1);
    assert_eq!(
        answer(&mut plain, "=9007199254740993-9007199254740992"),
        Value::Integer(1)
    );
    let long = "0.1234567890123456789";
    let mut sheet = Sheet::default();
    sheet.set_column("a", "가", DECIMAL);
    sheet.set_column("b", "나", DECIMAL);
    sheet.add_row("r1");
    sheet.set_value("r1", "a", Value::text(long));
    assert_eq!(
        answer(&mut sheet, &format!("=COUNTIF(A1:A1,\"{long}\")")),
        Value::Integer(1)
    );
    sheet.set_formula("r1", "b", "=1e38/1.1e38", None).unwrap();
    sheet.recalculate();
    let Some(Value::Decimal(found)) = sheet.value("r1", "b") else {
        panic!("십진수가 아니다")
    };
    assert!(found.to_string().starts_with("0.90909090909090909"));
}

#[test]
fn 아주_작은_수도_방향대로_맞춘다() {
    for (rounding, text, wanted) in [
        (Rounding::Up, "=ROUND(1e-30,2)", 0.01),
        (Rounding::Up, "=ROUND(-1e-30,2)", -0.01),
        (Rounding::Floor, "=ROUND(-1e-30,2)", -0.01),
        (Rounding::Ceiling, "=ROUND(1e-30,2)", 0.01),
        (Rounding::Floor, "=ROUND(1e-30,2)", 0.0),
        (Rounding::HalfUp, "=ROUND(1e-30,2)", 0.0),
    ] {
        let settings = Settings {
            round_function: rounding,
            ..Settings::default()
        };
        let mut sheet = sheet(settings, &[&[number(1.0)]]);
        assert_eq!(answer(&mut sheet, text), number(wanted), "{rounding:?}");
    }
}

#[test]
fn 조건_집계도_숫자처럼_적은_글자를_바꾸고_집계의_정밀도를_알린다() {
    let settings = Settings {
        coerce: true,
        ..Settings::default()
    };
    let mut texts = sheet(settings, &[&[Value::text("서울"), Value::text("20")]]);
    assert_eq!(
        answer(&mut texts, "=SUMIF(A1:A1,\"서울\",B1:B1)"),
        number(20.0)
    );
    let mut sheet = ones(1);
    sheet.set_formula("r1", "col1", "=1/3", None).unwrap();
    sheet.set_column("sum", "합", DECIMAL);
    sheet.recalculate();
    let edit = Edit::Formula {
        row: "r1",
        column: "sum",
        text: "=SUM(A1,0.1)",
        targets: None,
    };
    let cell = sheet.cell("r1", "sum").unwrap();
    let seen = sheet.preview(&[edit], Reach::All).unwrap();
    assert!(seen.approximate.contains(&cell));
    assert!(!sheet.is_approximate(cell));
    sheet
        .set_formula("r1", "sum", "=SUM(A1,0.1)", None)
        .unwrap();
    sheet.recalculate();
    assert!(sheet.is_approximate(cell));
}

#[test]
fn 끝까지_계산하지_못한_셀은_세지_않고_알린다() {
    let settings = Settings {
        limits: Limits {
            cells: 2,
            ..Limits::default()
        },
        ..Settings::default()
    };
    let row = [number(1.0), Value::Empty];
    let mut sheet = sheet(settings, &[&row, &row, &row]);
    sheet
        .set_formula("r1", "col2", "=SUM(A1:A3)", None)
        .unwrap();
    for text in [
        "=COUNT(B1:B1)",
        "=COUNTIF(B1:B1,\">0\")",
        "=SUMIF(B1:B1,1,A1:A1)",
    ] {
        assert_eq!(answer(&mut sheet, text), error(ErrorCode::Limit), "{text}");
    }
}

#[test]
fn reads_whole_columns_of_a_linked_table() {
    let mut sheet = Sheet::default();
    for (key, title) in [("kind", "분류"), ("total", "합계")] {
        sheet.set_column(key, title, Numeric::default());
    }
    for (row, kind) in [("a", "도서"), ("b", "문구")] {
        sheet.add_row(row);
        sheet.set_value(row, "kind", Value::text(kind));
    }
    let column = |key: &str, title: &str, values: Vec<Value>| LinkColumn {
        key: key.into(),
        title: title.into(),
        values: Some(values),
    };
    let link = |price: i64| {
        Link::Ready(vec![
            column(
                "kind",
                "분류",
                ["도서", "문구", "도서"].map(Value::text).to_vec(),
            ),
            column(
                "price",
                "단가",
                [price, 20, 30].map(Value::Integer).to_vec(),
            ),
        ])
    };
    let text = "=SUMIF(단가표![분류],[분류],단가표![단가]:[단가])";
    sheet.set_column_formula("total", Some(text)).unwrap();
    sheet.recalculate();
    // 잇기 전에는 가리킬 표가 없다.
    assert_eq!(sheet.value("a", "total"), Some(ErrorCode::Reference.into()));
    assert_eq!(sheet.linked_names().len(), 1);
    sheet.set_link("단가표", Some(link(10)));
    assert_eq!(sheet.recalculate().cells.len(), 2);
    assert_eq!(sheet.value("a", "total"), Some(Value::Integer(40)));
    assert_eq!(sheet.value("b", "total"), Some(Value::Integer(20)));
    sheet.set_link("다른 표", Some(link(0)));
    sheet.set_link("단가표", Some(link(11)));
    sheet.recalculate();
    assert_eq!(sheet.value("a", "total"), Some(Value::Integer(41)));
    // 권한이 없는 열과 다 받지 않은 표는 까닭이 다르다.
    let mut hidden = link(10);
    if let Link::Ready(columns) = &mut hidden {
        columns[1].values = None;
    }
    for (given, code) in [
        (Some(hidden), ErrorCode::Permission),
        (
            Some(Link::Refused(ErrorCode::NotAvailable)),
            ErrorCode::NotAvailable,
        ),
        (
            Some(Link::Refused(ErrorCode::Circular)),
            ErrorCode::Circular,
        ),
        (None, ErrorCode::Reference),
    ] {
        sheet.set_link("단가표", given);
        sheet.recalculate();
        assert_eq!(sheet.value("a", "total"), Some(code.into()));
    }
    // 주소는 그 표를 정렬하면 다른 행이 되므로 받지 않는다.
    sheet.set_link("단가표", Some(link(10)));
    sheet
        .set_column_formula("total", Some("=SUM(단가표!B1:B3)"))
        .unwrap();
    sheet.recalculate();
    assert_eq!(sheet.value("a", "total"), Some(ErrorCode::Reference.into()));
}

#[test]
fn shares_a_whole_column_without_changing_the_answer() {
    let build = |limits: Limits| {
        let mut sheet = Sheet::new(Settings {
            limits,
            ..Settings::default()
        });
        for key in ["a", "b", "share", "top", "own"] {
            sheet.set_column(key, key, Numeric::default());
        }
        sheet.set_column_formula("b", Some("=[a]*2")).unwrap();
        let share = "=[b]/SUM([b]:[b],[a]:[a])";
        sheet.set_column_formula("share", Some(share)).unwrap();
        let top = "=MAX([b]:[b])-MIN([b]:[b])+COUNT([share]:[share])";
        sheet.set_column_formula("top", Some(top)).unwrap();
        for at in 0..2_000_i64 {
            let key = format!("r{at}");
            sheet.add_row(&key);
            sheet.set_value(&key, "a", Value::Integer(at % 10));
        }
        sheet.recalculate();
        sheet
    };
    let mut sheet = build(Limits::default());
    let share = |sheet: &Sheet, row| sheet.value(row, "share").unwrap();
    assert_eq!(share(&sheet, "r9"), number(18.0 / 27_000.0));
    assert_eq!(sheet.value("r0", "top"), Some(Value::Integer(18 + 2_000)));
    // 다음 계산에는 앞의 합계를 쓰지 않는다.
    sheet.set_value("r0", "a", Value::Integer(1_000));
    sheet.recalculate();
    assert_eq!(share(&sheet, "r9"), number(18.0 / 30_000.0));
    // 열에 오류가 하나 있으면 그 열을 읽는 모든 셀이 같은 오류다.
    sheet.set_value("r1", "a", Value::text("글자"));
    sheet.recalculate();
    for row in ["r0", "r1", "r1999"] {
        assert_eq!(share(&sheet, row), error(ErrorCode::Value));
    }
    // 합계가 자기 열을 읽으면 순환이고 그 열을 읽지 않는 셀은 계산한다.
    let mut sheet = build(Limits::default());
    sheet
        .set_formula("r0", "own", "=SUM([own]:[own])", None)
        .unwrap();
    sheet.set_formula("r1", "own", "=1+1", None).unwrap();
    sheet.recalculate();
    assert_eq!(sheet.value("r0", "own"), Some(error(ErrorCode::Circular)));
    assert_eq!(sheet.value("r1", "own"), Some(Value::Integer(2)));
    // 먼저 계산한 수식의 것을 나눠 쓴 수식도 한도는 똑같이 따른다.
    let sheet = build(Limits {
        cells: 3_000,
        ..Limits::default()
    });
    for row in ["r0", "r1", "r1999"] {
        assert_eq!(share(&sheet, row), error(ErrorCode::Limit));
    }
}

#[test]
fn 수동_계산의_새_식은_기대는_셀까지_계산한다() {
    let mut sheet = sheet(
        Settings::default(),
        &[&[1.into(), Value::Empty, Value::Empty, Value::Empty]],
    );
    sheet.set_formula("r1", "col2", "=A1*2", None).unwrap();
    sheet.set_formula("r1", "col4", "=B1*10", None).unwrap();
    sheet.recalculate();
    let added = [
        Edit::Value {
            row: "r1",
            column: "col1",
            value: 3.into(),
        },
        Edit::Formula {
            row: "r1",
            column: "col3",
            text: "=B1+1",
            targets: None,
        },
    ];
    let preview = sheet.preview(&added, Reach::Own).unwrap();
    let mut seen: Vec<_> = preview
        .values
        .iter()
        .map(|(cell, value)| (sheet.column_key(cell.column).to_owned(), value.clone()))
        .collect();
    seen.sort_by(|one, other| one.0.cmp(&other.0));
    assert_eq!(
        seen,
        [
            ("col2".to_owned(), number(6.0)),
            ("col3".to_owned(), number(7.0))
        ]
    );
    assert_eq!(preview.pending, [sheet.cell("r1", "col4").unwrap()]);

    sheet.set_value("r1", "col1", 3.into());
    sheet.set_formula("r1", "col3", "=B1+1", None).unwrap();
    let own = [sheet.cell("r1", "col3").unwrap()];
    sheet.recalculate_only(&own);
    assert_eq!(sheet.value("r1", "col3"), Some(number(7.0)));
    assert_eq!(sheet.value("r1", "col2"), Some(number(6.0)));
    // 새 식이 읽지 않는 셀은 미룬 채 남는다.
    assert_eq!(sheet.value("r1", "col4"), Some(number(20.0)));
    assert_eq!(sheet.pending(), 1);
    sheet.recalculate();
    assert_eq!(sheet.value("r1", "col4"), Some(number(60.0)));
}

#[test]
fn 없앤_열을_되살리면_참조도_돌아온다() {
    let mut sheet = sheet(Settings::default(), &[&[10.into(), Value::Empty]]);
    sheet.set_formula("r1", "col2", "=A1+1", None).unwrap();
    sheet.recalculate();
    sheet.remove_column("col1");
    sheet.recalculate();
    assert_eq!(sheet.value("r1", "col2"), Some(error(ErrorCode::Reference)));
    sheet.set_column("col1", "가", Numeric::default());
    sheet.set_value("r1", "col1", 10.into());
    sheet.recalculate();
    assert_eq!(sheet.value("r1", "col2"), Some(number(11.0)));
    // 제목만 바꾸면 다시 계산하지 않는다.
    sheet.set_column("col1", "새 이름", Numeric::default());
    assert_eq!(sheet.pending(), 0);
}

#[test]
fn 큰_십진수도_식에서_정확히_견준다() {
    let mut sheet = sheet(Settings::default(), &[&[1.into()]]);
    sheet.set_column("exact", "정확", DECIMAL);
    sheet
        .set_formula(
            "r1",
            "exact",
            "=IF(17014118346046923173168730371588410573>17014118346046923173168730371588410572.7,1,0)",
            None,
        )
        .unwrap();
    sheet.recalculate();
    let Some(Value::Decimal(found)) = sheet.value("r1", "exact") else {
        panic!("십진수 결과여야 한다");
    };
    assert_eq!(found.to_string(), "1");
}

#[test]
fn 미리보기를_되돌리면_오류가_난_자리와_정밀도_표시도_돌아온다() {
    let mut sheet = ones(1);
    sheet.set_column("bad", "오류", Numeric::default());
    sheet.set_column("sum", "합", DECIMAL);
    sheet.set_formula("r1", "bad", "=1/0", None).unwrap();
    sheet
        .set_formula("r1", "col1", "=SUM(0.1,0.2)/3", None)
        .unwrap();
    sheet
        .set_formula("r1", "sum", "=SUM(A1,0.1)", None)
        .unwrap();
    sheet.recalculate();
    let look = |sheet: &Sheet| {
        ["bad", "sum"].map(|column| {
            let cell = sheet.cell("r1", column).unwrap();
            (
                sheet.value("r1", column),
                sheet.describe(cell).unwrap(),
                sheet.is_approximate(cell),
                sheet.is_pending(cell),
            )
        })
    };
    let before = look(&sheet);
    assert!(before[0].1.failure.is_some());
    assert!(before[1].2);
    let edits = ["bad", "sum"].map(|column| Edit::Value {
        row: "r1",
        column,
        value: number(1.0),
    });
    sheet.preview(&edits, Reach::All).unwrap();
    assert_eq!(look(&sheet), before);
    // 앞의 변경을 넣은 뒤에 읽을 수 없는 식을 만나도 같다.
    let [first, second] = edits;
    let broken = Edit::Formula {
        row: "r1",
        column: "sum",
        text: "=SUM(",
        targets: None,
    };
    assert!(
        sheet
            .preview(&[first, second, broken], Reach::Own)
            .is_err_and(|(at, _)| at == 2)
    );
    assert_eq!(look(&sheet), before);
}

#[test]
fn 한_셀이_기대는_수식을_따라가다가도_시간이_다_되면_멈춘다() {
    let time = Rc::new(Shared::new(0.0));
    let clock = Rc::clone(&time);
    let mut sheet = Sheet::with_clock(
        Settings {
            limits: Limits {
                total_ms: 50.0,
                ..Limits::default()
            },
            ..Settings::default()
        },
        Box::new(move || clock.replace(clock.get() + 10.0)),
    );
    sheet.set_column("n", "수", Numeric::default());
    let last = 30_000;
    for index in 0..=last {
        sheet.add_row(&format!("r{index}"));
    }
    // 앞의 행이 다음 행에 기대므로 첫 셀에서 시작하면 끝까지 따라간다.
    for index in 0..last {
        let text = format!("=A{}+1", index + 2);
        sheet
            .set_formula(&format!("r{index}"), "n", &text, None)
            .unwrap();
    }
    time.set(0.0);
    let done = sheet.recalculate();
    assert!(done.stopped);
    // 계산을 시작하기 전에 그만뒀으므로 시계를 몇 번 보지 않았다.
    assert!(time.get() < 300.0, "{}", time.get());
    assert_eq!(done.cells.len(), last);
    for row in ["r0", "r15000", "r29999"] {
        assert_eq!(sheet.value(row, "n"), Some(error(ErrorCode::Timeout)));
    }
}

/// 부를 때마다 `step`만큼 가는 시계로 50ms 안에 끝내야 하는 표
fn hurried(last: usize) -> (Sheet, Rc<Shared<f64>>, Rc<Shared<f64>>) {
    let time = Rc::new(Shared::new(0.0));
    let step = Rc::new(Shared::new(10.0));
    let (clock, pace) = (Rc::clone(&time), Rc::clone(&step));
    let mut sheet = Sheet::with_clock(
        Settings {
            limits: Limits {
                total_ms: 50.0,
                ..Limits::default()
            },
            ..Settings::default()
        },
        Box::new(move || clock.replace(clock.get() + pace.get())),
    );
    for (column, title) in [("a", "가"), ("b", "나"), ("c", "다")] {
        sheet.set_column(column, title, Numeric::default());
    }
    for index in 0..last {
        sheet.add_row(&format!("r{index}"));
    }
    (sheet, time, step)
}

/// 시계를 몇 번만 보고 멈췄고, 끝내지 못한 셀에 낡은 값이 남지 않았는지 본다.
fn gave_up(sheet: &mut Sheet, time: &Shared<f64>, looks: f64, cells: &[(&str, &str)]) {
    time.set(0.0);
    let done = sheet.recalculate();
    assert!(done.stopped);
    assert!(time.get() < looks * 10.0, "{}", time.get());
    for (row, column) in cells {
        assert_eq!(
            sheet.value(row, column),
            Some(error(ErrorCode::Timeout)),
            "{row} {column}"
        );
    }
}

#[test]
fn 넓은_범위를_읽는_수식_하나를_펼치다가도_시간이_다_되면_멈춘다() {
    let last = 20_000;
    let (mut sheet, time, _) = hurried(last);
    for index in 0..last {
        sheet
            .set_formula(&format!("r{index}"), "a", "=1+1", None)
            .unwrap();
    }
    let text = format!("=SUM(A1:A{last})");
    sheet.set_formula("r0", "b", &text, None).unwrap();
    gave_up(
        &mut sheet,
        &time,
        30.0,
        &[("r0", "b"), ("r0", "a"), ("r19999", "a")],
    );
}

#[test]
fn 짧은_의존이_아주_많아도_나눠_세지_않고_멈춘다() {
    let last = 20_000;
    let (mut sheet, time, _) = hurried(last);
    for index in 0..last {
        let row = format!("r{index}");
        sheet
            .set_formula(&row, "b", &format!("=A{}*2", index + 1), None)
            .unwrap();
        sheet
            .set_formula(&row, "c", &format!("=B{}+1", index + 1), None)
            .unwrap();
    }
    gave_up(&mut sheet, &time, 30.0, &[("r0", "b"), ("r19999", "c")]);
}

#[test]
fn 어디까지_번지는지_다_모으지_못하면_낡은_값을_남기지_않는다() {
    let last = 20_000;
    let (mut sheet, time, step) = hurried(last);
    for index in 0..last {
        let text = format!("=A{}*2", index + 1);
        sheet
            .set_formula(&format!("r{index}"), "b", &text, None)
            .unwrap();
    }
    sheet.set_formula("r0", "c", "=1+1", None).unwrap();
    step.set(0.0);
    assert!(!sheet.recalculate().stopped);
    for index in 0..last {
        sheet.set_value(&format!("r{index}"), "a", number(3.0));
    }
    // 바뀐 값에 기대지 않는 식도 확인하지 못했으므로 맞는 값처럼 두지 않는다.
    step.set(10.0);
    gave_up(
        &mut sheet,
        &time,
        30.0,
        &[("r0", "b"), ("r19999", "b"), ("r0", "c")],
    );
    step.set(0.0);
    sheet.invalidate();
    assert!(!sheet.recalculate().stopped);
    assert_eq!(sheet.value("r19999", "b"), Some(number(6.0)));
    assert_eq!(sheet.value("r0", "c"), Some(number(2.0)));
}
