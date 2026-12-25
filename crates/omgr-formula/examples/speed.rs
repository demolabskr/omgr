//! 수식 하나의 시나리오를 재서 JSON 한 줄로 적는다. `bench/formulas.mjs`가 부른다.
//! `cargo run --release -p omgr-formula --example speed -- full 10000 decimal 5`
#![allow(clippy::unwrap_used, clippy::panic, clippy::print_stdout)]

use std::time::Instant;

use omgr_formula::{Numeric, Rounding, Sheet, StoredTarget, Value};

/// 부분 재계산에서 함께 두는 관련 없는 수식
const OTHERS: usize = 10_000;

fn number(value: f64) -> Value {
    Value::number(value)
}

fn numeric(decimal: bool) -> Numeric {
    Numeric {
        decimal,
        digits: None,
        rounding: Rounding::HalfUp,
    }
}

/// 두 방식에서 모두 정확히 나타낼 수 있는 단가
fn price(at: usize) -> f64 {
    f64::from(u32::try_from(at % 5).unwrap()) * 0.25 + 1_000.0
}

fn quantity(at: usize) -> f64 {
    f64::from(u32::try_from(at % 9).unwrap()) + 1.0
}

fn total(sheet: &Sheet, count: usize, column: &str) -> f64 {
    (0..count)
        .map(|at| match sheet.value(&format!("r{at}"), column) {
            Some(Value::Integer(value)) => value as f64,
            Some(Value::Float(value)) => value,
            Some(Value::Decimal(value)) => value.to_string().parse().unwrap(),
            other => panic!("숫자가 아니다: {other:?}"),
        })
        .sum()
}

fn full(count: usize, decimal: bool) -> (f64, f64, usize, bool) {
    let begun = Instant::now();
    let mut sheet = Sheet::default();
    for key in ["a", "b", "c"] {
        sheet.set_column(key, key, numeric(decimal));
    }
    sheet.set_column_formula("c", Some("=[a]*[b]")).unwrap();
    for at in 0..count {
        let key = format!("r{at}");
        sheet.add_row(&key);
        sheet.set_value(&key, "a", number(quantity(at)));
        sheet.set_value(&key, "b", number(price(at)));
    }
    let load = begun.elapsed().as_secs_f64() * 1_000.0;
    let begun = Instant::now();
    let done = sheet.recalculate();
    let spent = begun.elapsed().as_secs_f64() * 1_000.0;
    let wanted: f64 = (0..count).map(|at| quantity(at) * price(at)).sum();
    #[allow(clippy::float_cmp)]
    let right = total(&sheet, count, "c") == wanted && !done.stopped;
    (load, spent, done.cells.len(), right)
}

fn partial(count: usize, decimal: bool) -> (f64, f64, usize, bool) {
    let begun = Instant::now();
    let mut sheet = Sheet::default();
    for key in ["a", "b", "c", "rate", "d"] {
        sheet.set_column(key, key, numeric(decimal));
    }
    sheet.set_column_formula("c", Some("=[a]*[b]")).unwrap();
    for at in 0..OTHERS {
        let key = format!("r{at}");
        sheet.add_row(&key);
        sheet.set_value(&key, "a", number(quantity(at)));
        sheet.set_value(&key, "b", number(price(at)));
    }
    sheet.set_value("r0", "rate", number(2.0));
    let target = [StoredTarget::Cell {
        row: "r0".into(),
        column: "rate".into(),
    }];
    for at in 0..count {
        sheet
            .set_formula(&format!("r{at}"), "d", "=$D$1*[a]", Some(&target))
            .unwrap();
    }
    sheet.recalculate();
    let load = begun.elapsed().as_secs_f64() * 1_000.0;
    let begun = Instant::now();
    sheet.set_value("r0", "rate", number(3.0));
    let done = sheet.recalculate();
    let spent = begun.elapsed().as_secs_f64() * 1_000.0;
    let wanted: f64 = (0..count).map(|at| quantity(at) * 3.0).sum();
    #[allow(clippy::float_cmp)]
    let right = total(&sheet, count, "d") == wanted && done.cells.len() == count;
    (load, spent, done.cells.len(), right)
}

fn main() {
    let given: Vec<String> = std::env::args().skip(1).collect();
    let [kind, count, mode, repeat] = given.as_slice() else {
        panic!("speed <full|partial> <수식 수> <float|decimal> <반복>");
    };
    let (count, repeat): (usize, usize) = (count.parse().unwrap(), repeat.parse().unwrap());
    let run = if kind == "full" { full } else { partial };
    let runs: Vec<_> = (0..repeat).map(|_| run(count, mode == "decimal")).collect();
    let list = |pick: fn(&(f64, f64, usize, bool)) -> f64| {
        let texts: Vec<String> = runs.iter().map(|run| format!("{:.3}", pick(run))).collect();
        texts.join(",")
    };
    println!(
        r#"{{"load":[{}],"calculate":[{}],"cells":{},"right":{}}}"#,
        list(|run| run.0),
        list(|run| run.1),
        runs[0].2,
        runs.iter().all(|run| run.3 && run.2 == count),
    );
}
