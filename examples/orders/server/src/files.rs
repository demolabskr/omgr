//! 주문을 파일로 만든다. 다른 구현으로 바꿀 때는 `write_file`과 `make`만 교체한다.

use axum::http::header;
use axum::response::{IntoResponse, Response};
use omgr_file::{
    FileError, Format, JsonShape, NameValues, OutBook, OutColumn, OutSheet, Section, SplitPlan,
    Splitter, Total, Value, Values, WriteOptions, bundle, part_names,
};

use crate::orders::{Cell, Column, Order};

fn content_type(format: Format) -> &'static str {
    match format {
        Format::Xlsx => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        // 인코딩은 옵션마다 다르므로 적지 않는다.
        Format::Csv => "text/csv",
        Format::Json => "application/json",
    }
}

/// 엑셀의 너비 10, 12, 18과 30자를 픽셀로 적은 값.
fn width(column: Column) -> f64 {
    match column {
        Column::Code | Column::Category | Column::Quantity | Column::Status => 75.0,
        Column::Amount | Column::OrderedOn => 89.0,
        Column::Item | Column::Buyer | Column::Contact => 131.0,
        Column::Memo => 215.0,
    }
}

/// 만든 파일. 둘 이상으로 나눴으면 ZIP이다.
pub struct Made {
    pub bytes: Vec<u8>,
    kind: &'static str,
    extension: &'static str,
}

impl Made {
    fn one(bytes: Vec<u8>, options: &WriteOptions) -> Self {
        let lines = is_lines(options);
        Self {
            bytes,
            kind: if lines {
                "application/x-ndjson"
            } else {
                content_type(options.format)
            },
            extension: if lines {
                "jsonl"
            } else {
                options.format.as_str()
            },
        }
    }
}

/// 한 줄에 객체 하나인 JSON은 확장자가 다르다.
fn is_lines(options: &WriteOptions) -> bool {
    options.format == Format::Json && options.json.shape == JsonShape::Lines
}

/// 받을 파일로 답한다. 이름은 ASCII만 쓴다.
pub fn attachment(name: &str, made: &Made) -> Response {
    let Made {
        kind, extension, ..
    } = made;
    (
        [
            (header::CONTENT_TYPE, (*kind).to_owned()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{name}.{extension}\""),
            ),
            (header::CACHE_CONTROL, "no-store".to_owned()),
        ],
        made.bytes.clone(),
    )
        .into_response()
}

/// 파일을 하나씩 만들고 둘 이상이면 묶는다. `go_on`은 지금까지 넣은 행 수를 받고, 거짓이면 멈춘다.
pub fn make(
    book: OutBook,
    options: &WriteOptions,
    plan: Option<&SplitPlan>,
    name: &str,
    mut go_on: impl FnMut(usize) -> bool,
) -> Result<Option<Made>, FileError> {
    let Some(plan) = plan else {
        let bytes = omgr_file::write(&book, options)?;
        return Ok(Some(Made::one(bytes, options)));
    };
    let mut splitter = Splitter::new(book, options.clone(), plan)?;
    let mut parts = Vec::new();
    let mut sections = Vec::new();
    let mut done = 0;
    while let Some(part) = splitter.next_part()? {
        done += part.rows;
        parts.push(part.bytes);
        sections.push(part.section);
        if !go_on(done) {
            return Ok(None);
        }
    }
    if parts.len() == 1 {
        return Ok(parts.pop().map(|bytes| Made::one(bytes, options)));
    }
    let values = NameValues {
        format: options.format,
        extension: is_lines(options).then(|| "jsonl".to_owned()),
        ..NameValues::default()
    };
    let names = part_names(name, &values, &sections).files;
    let files = names.iter().map(String::as_str);
    let bytes = bundle(files.zip(parts.iter().map(Vec::as_slice)))?;
    Ok(Some(Made {
        bytes,
        kind: "application/zip",
        extension: "zip",
    }))
}

/// 파일을 나누는 기준. 날짜는 해나 달마다 나눌 수 있다.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Cut {
    pub column: Column,
    /// 날짜의 앞에서 남길 글자 수. 0이면 값을 그대로 쓴다.
    pub digits: usize,
}

impl Cut {
    fn name(self, order: &Order) -> String {
        match order.cell(self.column) {
            Cell::Number(number) => number.to_string(),
            Cell::Text(text) if self.digits > 0 => text.chars().take(self.digits).collect(),
            Cell::Text(text) => text.to_owned(),
        }
    }
}

/// 기준의 차례로 모은 행과 구간마다의 이름과 행 수. 구간 안에서는 보던 순서를 지킨다.
pub fn sections(rows: &[Order], cut: Cut) -> (Vec<Order>, Vec<Section>) {
    let mut sorted: Vec<(String, &Order)> = rows.iter().map(|row| (cut.name(row), row)).collect();
    sorted.sort_by(|(left, _), (right, _)| left.cmp(right));
    let mut sections: Vec<Section> = Vec::new();
    for (name, _) in &sorted {
        match sections.last_mut() {
            Some(last) if last.name == *name => last.rows += 1,
            _ => sections.push(Section {
                name: name.clone(),
                rows: 1,
            }),
        }
    }
    (
        sorted.into_iter().map(|(_, row)| row.clone()).collect(),
        sections,
    )
}

/// 첫 행은 열 제목이다. 자료형을 적지 않아 `0002`, `=1+1`과 주문일이 XLSX에서 문자열로 남는다.
pub fn write_file(
    columns: &[Column],
    rows: &[Order],
    options: &WriteOptions,
    values: Values,
) -> Result<Vec<u8>, FileError> {
    omgr_file::write(&book(columns, rows, values, false), options)
}

/// `totals`면 마지막에 수량과 금액의 합계를 넣는다. 글자로 바꾼 값은 더하지 않는다.
pub fn book(columns: &[Column], rows: &[Order], values: Values, totals: bool) -> OutBook {
    let totals = totals && values == Values::Raw;
    let sheet = OutSheet {
        name: "주문".into(),
        columns: columns
            .iter()
            .map(|&column| OutColumn {
                key: column.key().into(),
                title: column.title().into(),
                identifier: column == Column::Code,
                width: Some(width(column)),
                total: (totals && matches!(column, Column::Quantity | Column::Amount))
                    .then_some(Total::Sum),
                ..OutColumn::default()
            })
            .collect(),
        rows: rows
            .iter()
            .map(|order| {
                columns
                    .iter()
                    .map(|&column| value(order, column, values))
                    .collect()
            })
            .collect(),
        total_label: totals.then(|| "합계".to_owned()),
        ..OutSheet::default()
    };
    OutBook {
        sheets: vec![sheet],
    }
}

fn value(order: &Order, column: Column, values: Values) -> Value {
    match order.cell(column) {
        Cell::Number(number) if values == Values::Display && column == Column::Amount => {
            Value::text(&grouped(number))
        }
        // 예제 값은 배정밀도에서 정확히 표현되는 정수다. 가져올 때도 크기를 확인한다.
        Cell::Number(number) => Value::Number(number as f64),
        Cell::Text(text) => Value::text(text),
    }
}

/// 천 단위마다 쉼표를 넣는다.
fn grouped(number: i64) -> String {
    let digits = number.unsigned_abs().to_string();
    let mut text = String::from(if number < 0 { "-" } else { "" });
    for (at, digit) in digits.chars().enumerate() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            text.push(',');
        }
        text.push(digit);
    }
    text
}

#[cfg(test)]
mod tests {
    use super::grouped;

    #[test]
    fn 천_단위마다_쉼표를_넣는다() {
        for (number, expected) in [
            (0, "0"),
            (999, "999"),
            (1000, "1,000"),
            (-1_234_567, "-1,234,567"),
        ] {
            assert_eq!(grouped(number), expected);
        }
    }
}
