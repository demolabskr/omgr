//! 시험용 파일을 코드로 만든다. 자료는 모두 가상이다.

#![allow(dead_code, clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::io::{Cursor, Write};

use omgr_file::{
    Cell, ConvertPlan, FileError, Limits, OutBook, ReadOptions, Workbook, WriteOptions,
};
use serde::de::DeserializeOwned;
use serde_json::Value as Json;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

pub fn from<T: DeserializeOwned>(value: Json) -> T {
    serde_json::from_value(value).unwrap()
}

pub fn read(bytes: &[u8], options: Json) -> Result<Workbook, FileError> {
    omgr_file::read(bytes, &from::<ReadOptions>(options), &Limits::default())
}

pub fn write(book: Json, options: Json) -> Result<Vec<u8>, FileError> {
    omgr_file::write(&from::<OutBook>(book), &from::<WriteOptions>(options))
}

pub fn plan(value: Json) -> ConvertPlan {
    from(value)
}

/// 셀을 글자로 줄여 견준다. 빈칸이 아닌 특별한 셀은 `<종류>`로 적는다.
pub fn show(cell: &Cell) -> String {
    match cell {
        Cell::Missing => "<missing>".into(),
        Cell::Null => "<null>".into(),
        Cell::Text { value } => value.to_string(),
        Cell::Number { raw, .. } => format!("#{raw}"),
        Cell::Bool { value } => format!("<{value}>"),
        Cell::Date { value } => format!("@{value}"),
        Cell::Error { value } => format!("!{value}"),
        Cell::Unresolved => "<unresolved>".into(),
    }
}

/// 행마다 번호와 셀.
pub fn grid(book: &Workbook) -> Vec<(u32, Vec<String>)> {
    book.table
        .rows
        .iter()
        .map(|row| (row.number, row.cells.iter().map(show).collect()))
        .collect()
}

pub fn cells(book: &Workbook) -> Vec<Vec<String>> {
    grid(book).into_iter().map(|(_, cells)| cells).collect()
}

/// 이름과 내용으로 zip을 만든다.
pub fn archive(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, content) in parts {
        zip.start_file(*name, options).unwrap();
        zip.write_all(content).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

const TYPES: &str = r#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#;
const RELS: &str = r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;
const BOOK: &str = r#"<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="주문" sheetId="1" r:id="rId1"/></sheets></workbook>"#;
const BOOK_RELS: &str = r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#;

/// 시트 하나의 XML로 만든 가장 작은 XLSX. `rows`는 `sheetData`의 내용이고 `after`는 그 뒤에 온다.
pub fn raw_xlsx(rows: &str, after: &str) -> Vec<u8> {
    raw_parts(rows, after, &[])
}

/// `extra`의 이름이 기본 부분과 같으면 그 내용으로 바꾼다.
pub fn raw_parts(rows: &str, after: &str, extra: &[(&str, &[u8])]) -> Vec<u8> {
    let sheet = format!(
        r#"<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData>{rows}</sheetData>{after}</worksheet>"#
    );
    let mut parts: Vec<(&str, &[u8])> = vec![
        ("[Content_Types].xml", TYPES.as_bytes()),
        ("_rels/.rels", RELS.as_bytes()),
        ("xl/workbook.xml", BOOK.as_bytes()),
        ("xl/_rels/workbook.xml.rels", BOOK_RELS.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet.as_bytes()),
    ];
    for (name, content) in extra {
        match parts.iter_mut().find(|(known, _)| known == name) {
            Some(part) => part.1 = content,
            None => parts.push((name, content)),
        }
    }
    archive(&parts)
}

/// 글자 셀.
pub fn inline(place: &str, text: &str) -> String {
    format!(r#"<c r="{place}" t="inlineStr"><is><t>{text}</t></is></c>"#)
}
