//! XLSX, CSV와 JSON 쓰기.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use rust_xlsxwriter::{
    Color, DocProperties, ExcelDateTime, Format as Style2, FormatAlign, FormatBorder,
    HeaderImagePosition, Image, ProtectionOptions, Url, Workbook, Worksheet, XlsxError,
};
use serde::{Deserialize, Serialize};

use crate::convert::ValueType;
use crate::decimal::{Decimal, number_text};
use crate::encoding::Charset;
use crate::error::{ErrorCode, FileError, Position, count};
use crate::inspect::Format;
use crate::read::{delimiter, fits, risky};
use crate::stamp::{Stamp, StampKind};
use crate::total::{Total, summary};
use crate::value::Value;

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct OutBook {
    pub sheets: Vec<OutSheet>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OutSheet {
    pub name: String,
    pub columns: Vec<OutColumn>,
    /// 여러 단의 제목. 비면 열의 제목을 한 줄로 쓴다. XLSX에서만 쓴다.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub heads: Vec<OutHead>,
    /// 열보다 짧은 행의 나머지는 [`Value::Missing`]이다. 열보다 긴 나머지는 `link`와 `image`가 가리키는 값이다.
    pub rows: Vec<Vec<Value>>,
    /// 마지막에 붙이는 합계 행. JSON에는 자료가 아니므로 쓰지 않는다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<Vec<Value>>,
    /// 있으면 이 이름의 합계 행을 계산해 붙인다. 나눈 파일마다 그 파일의 행만 센다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_label: Option<String>,
    /// 행의 갈래. 0은 자료, 1은 묶음의 제목, 2는 그 밖의 계산한 행, 3은 소계다. 비면 모두 자료다.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub marks: Vec<u8>,
    /// 계층 자료에서 행마다의 단계. 0부터 세고 상위 행 바로 뒤에 하위 행이 온다. 비면 계층이 아니다.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub levels: Vec<u32>,
}

impl OutSheet {
    /// 자료의 행 수. 소계와 묶음의 제목은 세지 않는다.
    pub(crate) fn count(&self) -> usize {
        self.rows.len() - self.marks.iter().filter(|mark| **mark != 0).count()
    }

    /// 앞의 `size`행만 남기고 나머지를 같은 모양의 시트로 돌려준다. 앱이 준 합계 행은 뒤로 간다.
    pub(crate) fn split_off(&mut self, size: usize) -> Self {
        fn rest<T>(list: &mut Vec<T>, size: usize) -> Vec<T> {
            list.split_off(size.min(list.len()))
        }
        Self {
            name: self.name.clone(),
            columns: self.columns.clone(),
            heads: self.heads.clone(),
            rows: rest(&mut self.rows, size),
            summary: self.summary.take(),
            total_label: self.total_label.clone(),
            marks: rest(&mut self.marks, size),
            levels: rest(&mut self.levels, size),
        }
    }
}

/// 여러 단 제목의 칸. 행과 열은 0부터 센다. 빈틈이나 겹침이 없게 부르는 쪽이 채운다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(default)]
pub struct OutHead {
    pub title: String,
    pub row: u32,
    pub column: u16,
    pub rows: u32,
    pub columns: u16,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Align {
    Start,
    Center,
    End,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OutColumn {
    pub key: String,
    pub title: String,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub kind: Option<ValueType>,
    pub identifier: bool,
    /// 계층 자료에서 단계만큼 들여쓰는 열. XLSX에서만 쓴다.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub indent: bool,
    /// 고정밀 십진수 열. JSON과 배정밀도로 담을 수 없는 XLSX 셀에 글자로 쓴다.
    pub exact: bool,
    /// 화면의 픽셀.
    pub width: Option<f64>,
    pub align: Option<Align>,
    /// 엑셀의 표시 형식.
    pub format: Option<String>,
    /// 합계 행에 넣을 값.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<Total>,
    /// 셀의 주소가 든 자리. 행에서의 순번이다. XLSX에서 링크를 남길 때만 쓴다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<usize>,
    /// 셀의 그림이 `data:` 주소로 든 자리. XLSX에서 그림을 남길 때만 쓴다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<usize>,
    pub style: Option<Style>,
    pub header_style: Option<Style>,
}

/// 색은 `#rgb`나 `#rrggbb`로 쓴다. 읽지 못하는 색은 쓰지 않는다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Style {
    pub bold: Option<bool>,
    pub color: Option<String>,
    pub background: Option<String>,
    /// `thin #d0d0d0`이나 `1px solid #d0d0d0`처럼 굵기, 모양과 색을 적는다. 색만 적으면 가는 선이다.
    pub border: Option<String>,
    pub font: Option<String>,
    pub size: Option<f64>,
    pub wrap: Option<bool>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Newline {
    #[default]
    Crlf,
    Lf,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Quote {
    #[default]
    Needed,
    All,
    None,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CsvWrite {
    /// 기본 `utf-8-bom`.
    pub encoding: Option<String>,
    pub delimiter: Option<String>,
    pub newline: Newline,
    pub quote: Quote,
    /// 수식으로 실행될 수 있는 글자 앞에 `'`를 붙이는지. 기본 `true`.
    pub guard: Option<bool>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum JsonShape {
    #[default]
    Objects,
    Arrays,
    Nested,
    /// 하위 행을 `children` 배열에 담는다. 단계가 없으면 `Objects`와 같다.
    Tree,
    /// 한 줄에 객체 하나(JSON Lines). 들여쓰기와 `path`는 쓰지 않는다.
    Lines,
    /// `{ "columns": [{ key, title, type }], "rows": [객체] }`
    Columns,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum JsonNames {
    #[default]
    Key,
    Title,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct JsonWrite {
    pub shape: JsonShape,
    /// 들여쓰기의 공백 수. 0이면 공백 없이 쓴다.
    pub indent: usize,
    /// 배열을 담을 자리. `data.rows`
    pub path: Option<String>,
    pub names: JsonNames,
}

/// 파일에 남길 서식. 기본은 너비, 표시 형식과 머리글의 굵기다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Keep {
    pub widths: Option<bool>,
    /// 글꼴, 크기와 굵기. 적지 않으면 머리글만 굵게 하고 `false`면 머리글도 굵게 하지 않는다.
    pub fonts: Option<bool>,
    pub colors: Option<bool>,
    pub borders: Option<bool>,
    pub formats: Option<bool>,
    /// 여러 단의 제목과 병합. 끄면 한 줄로 쓴다. 기본 `true`.
    pub headers: Option<bool>,
    /// 제목 줄 고정. 기본 `true`.
    pub freeze: Option<bool>,
    /// 제목 줄의 자동 필터. 기본 `false`.
    pub filter: Option<bool>,
    pub links: Option<bool>,
    pub images: Option<bool>,
    /// 셀을 고치지 못하게 한다. 누구나 풀 수 있어 자료를 숨기는 데 쓰지 않는다.
    pub protect: Option<bool>,
}

/// 엑셀의 쪽마다 깔리는 워터마크. 그림이 있으면 그림을, 없으면 글자를 쓴다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(default)]
pub struct Watermark {
    /// PNG나 JPEG의 `data:` 주소. 화면의 배경과 인쇄한 쪽에 모두 깔린다.
    pub image: Option<String>,
    /// 글꼴이 없는 서버에서 쓴다. 쪽의 머리글에 옅고 크게 쓰며 화면의 배경에는 없다.
    pub text: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct XlsxWrite {
    pub keep: Keep,
    /// 자료 행의 높이. 포인트다.
    pub row_height: Option<f64>,
    /// 옆으로 넘겨도 남길 앞의 열 수.
    pub freeze_columns: u16,
    pub watermark: Option<Watermark>,
    /// 시간대가 있는 일시를 쓸 시간대. UTC에서의 분이다. 엑셀의 날짜에는 시간대가 없으므로
    /// 정하지 않으면 시점을 잃지 않도록 ISO 글자로 쓴다.
    pub zone: Option<i16>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WriteOptions {
    pub format: Format,
    /// 기본 `true`. JSON의 배열의 배열에서는 `true`를 적었을 때만 이름 행을 넣는다.
    pub header: Option<bool>,
    /// CSV와 XLSX에서 `null`과 없는 값에 쓸 글자. JSON은 둘을 구분하므로 쓰지 않는다.
    pub null_text: String,
    pub missing_text: String,
    pub csv: CsvWrite,
    pub json: JsonWrite,
    pub xlsx: XlsxWrite,
}

/// 새 파일을 만든다.
pub fn write(book: &OutBook, options: &WriteOptions) -> Result<Vec<u8>, FileError> {
    let Some(first) = book.sheets.first() else {
        return Err(FileError::option("sheets"));
    };
    if options.format != Format::Xlsx && book.sheets.len() > 1 {
        return Err(FileError::option("sheets"));
    }
    match options.format {
        Format::Xlsx => write_xlsx(book, options),
        Format::Csv => write_csv(first, options),
        Format::Json => write_json(first, options),
    }
}

const MISSING: Value = Value::Missing;

/// 열마다의 값. 모자란 칸은 없는 값이다.
fn cells<'a>(
    sheet: &'a OutSheet,
    row: &'a [Value],
) -> impl Iterator<Item = (&'a OutColumn, &'a Value)> {
    sheet
        .columns
        .iter()
        .enumerate()
        .map(|(at, column)| (column, row.get(at).unwrap_or(&MISSING)))
}

fn write_csv(sheet: &OutSheet, options: &WriteOptions) -> Result<Vec<u8>, FileError> {
    let csv = &options.csv;
    let charset = Charset::find(csv.encoding.as_deref().unwrap_or("utf-8-bom"))
        .ok_or_else(|| FileError::option("csv.encoding"))?;
    let writer = CsvWriter {
        delimiter: csv.delimiter.as_deref().map_or(Ok(','), delimiter)?,
        newline: match csv.newline {
            Newline::Crlf => "\r\n",
            Newline::Lf => "\n",
        },
        quote: csv.quote,
        guard: csv.guard.unwrap_or(true),
        charset,
    };
    let mut output = Vec::with_capacity(sheet.rows.len().saturating_mul(sheet.columns.len() * 8));
    charset.begin(&mut output);
    let mut number = 0;
    if options.header.unwrap_or(true) {
        number += 1;
        let titles: Vec<Field> = sheet
            .columns
            .iter()
            .map(|column| Field {
                text: column.title.clone(),
                number: false,
            })
            .collect();
        writer.row(&titles, number, &mut output)?;
    }
    let mut fields = Vec::with_capacity(sheet.columns.len());
    for row in sheet.rows.iter().chain(&summary(sheet)) {
        number += 1;
        fields.clear();
        fields.extend(cells(sheet, row).map(|(column, value)| Field {
            number: match value {
                Value::Number(_) => true,
                // `-1+cmd`처럼 숫자로 시작하기만 하는 글자는 보호한다.
                Value::Text(text) => {
                    column.kind == Some(ValueType::Number)
                        && !column.identifier
                        && Decimal::parse(text).is_some()
                }
                _ => false,
            },
            text: match value {
                Value::Missing => options.missing_text.clone(),
                Value::Null => options.null_text.clone(),
                other => other.label().to_string(),
            },
        }));
        writer.row(&fields, number, &mut output)?;
    }
    Ok(output)
}

struct Field {
    text: String,
    /// 숫자이므로 음수의 `-`를 보호하지 않는다.
    number: bool,
}

struct CsvWriter {
    delimiter: char,
    newline: &'static str,
    quote: Quote,
    guard: bool,
    charset: Charset,
}

impl CsvWriter {
    fn row(&self, fields: &[Field], number: u32, output: &mut Vec<u8>) -> Result<(), FileError> {
        let mut line = String::new();
        // 빈칸 하나뿐인 행은 빈 줄과 같아 보이므로 감싼다.
        let lone = matches!(fields, [field] if field.text.is_empty());
        for (column, field) in fields.iter().enumerate() {
            if column > 0 {
                line.push(self.delimiter);
            }
            let text = &field.text;
            // `'=`로 시작하는 원래 글자와 보호한 글자를 되읽을 때 가릴 수 있게, 앞의 `'`를 뗀 글자로 판단한다.
            let guard = self.guard && !field.number && risky(text.trim_start_matches('\''));
            let text = if guard {
                Cow::Owned(format!("'{text}"))
            } else {
                Cow::Borrowed(text.as_str())
            };
            let split = text.contains([self.delimiter, '\r', '\n']);
            let needed = split
                || lone
                || text.contains('"')
                || text.starts_with(char::is_whitespace)
                || text.ends_with(char::is_whitespace);
            match self.quote {
                // 따옴표로 시작하면 다시 읽을 때 감싼 값으로 본다.
                Quote::None if split || text.starts_with('"') => {
                    return Err(
                        FileError::new(ErrorCode::QuoteNeeded).at(Position::cell(number, column))
                    );
                }
                Quote::All | Quote::Needed if self.quote == Quote::All || needed => {
                    line.push('"');
                    line.push_str(&text.replace('"', "\"\""));
                    line.push('"');
                }
                _ => line.push_str(&text),
            }
        }
        line.push_str(self.newline);
        if self.charset.encode(&line, output) {
            return Ok(());
        }
        // 실패했을 때만 어느 칸인지 찾는다.
        let column = fields
            .iter()
            .position(|field| !self.charset.encode(&field.text, &mut Vec::new()));
        Err(FileError::new(ErrorCode::EncodingInvalid).at(Position {
            row: Some(number),
            column: column.map(|column| count(column) + 1),
            ..Position::default()
        }))
    }
}

/// 문서 안의 이름 자리. 중첩 객체의 이름을 미리 나눠 둔다.
enum Node {
    Column(usize),
    Object(Vec<(String, Node)>),
}

fn write_json(sheet: &OutSheet, options: &WriteOptions) -> Result<Vec<u8>, FileError> {
    let json = &options.json;
    let mut used = HashSet::new();
    let names: Vec<String> = sheet
        .columns
        .iter()
        .map(|column| {
            let name = match json.names {
                JsonNames::Key => &column.key,
                JsonNames::Title => &column.title,
            };
            // 이름이 겹치면 읽는 쪽에서 앞의 값이 사라진다.
            let mut unique = name.clone();
            let mut number = 2;
            while !used.insert(unique.clone()) {
                unique = format!("{name} ({number})");
                number += 1;
            }
            unique
        })
        .collect();
    let mut root = Vec::new();
    for (at, name) in names.iter().enumerate() {
        let parts: Vec<&str> = match json.shape {
            JsonShape::Nested => name.split('.').collect(),
            _ => vec![name],
        };
        if parts.iter().any(|part| part.is_empty()) {
            // `a..b`처럼 이름이 빈 자리는 풀지 않고 이름 그대로 쓴다.
            root.push((name.clone(), Node::Column(at)));
        } else if !place(&mut root, &parts, at) {
            // `order`와 `order.qty`가 함께 있으면 한 자리에 값과 객체를 둘 수 없다.
            return Err(FileError::option("json.shape"));
        }
    }

    let mut writer = JsonWriter {
        output: String::new(),
        indent: if json.shape == JsonShape::Lines {
            0
        } else {
            json.indent.min(10)
        },
        depth: 0,
    };
    if json.shape == JsonShape::Lines {
        for row in data_rows(sheet) {
            writer.object(&root, sheet, row);
            writer.output.push('\n');
        }
        return Ok(writer.output.into_bytes());
    }
    let path: Vec<&str> = json
        .path
        .as_deref()
        .unwrap_or("")
        .split('.')
        .filter(|part| !part.is_empty())
        .collect();
    for part in &path {
        writer.open('{');
        writer.item(true);
        writer.name(part);
    }
    if json.shape == JsonShape::Columns {
        writer.open('{');
        writer.item(true);
        writer.name("columns");
        writer.columns(sheet, &names);
        writer.item(false);
        writer.name("rows");
    }
    writer.open('[');
    let mut first = true;
    if json.shape == JsonShape::Arrays && options.header == Some(true) {
        writer.item(std::mem::take(&mut first));
        writer.open('[');
        for (at, name) in names.iter().enumerate() {
            writer.item(at == 0);
            writer.text(name);
        }
        writer.close(']', names.is_empty());
    }
    if json.shape == JsonShape::Tree {
        let children = (1..)
            .map(|number| match number {
                1 => "children".to_owned(),
                _ => format!("children ({number})"),
            })
            .find(|name| !used.contains(name))
            .unwrap_or_default();
        writer.tree(&root, sheet, &children);
        first = sheet.rows.is_empty();
    }
    for row in data_rows(sheet).filter(|_| json.shape != JsonShape::Tree) {
        writer.item(std::mem::take(&mut first));
        if json.shape == JsonShape::Arrays {
            writer.open('[');
            for (at, (column, value)) in cells(sheet, row).enumerate() {
                writer.item(at == 0);
                writer.value(column, value);
            }
            writer.close(']', sheet.columns.is_empty());
        } else {
            writer.object(&root, sheet, row);
        }
    }
    writer.close(']', first);
    if json.shape == JsonShape::Columns {
        writer.close('}', false);
    }
    for _ in &path {
        writer.close('}', false);
    }
    Ok(writer.output.into_bytes())
}

/// 소계와 묶음의 제목을 뺀 자료의 행. JSON에는 계산한 행을 섞지 않는다.
fn data_rows(sheet: &OutSheet) -> impl Iterator<Item = &Vec<Value>> {
    let marked = |at: usize| sheet.marks.get(at).is_some_and(|mark| *mark != 0);
    sheet
        .rows
        .iter()
        .enumerate()
        .filter(move |(at, _)| !marked(*at))
        .map(|(_, row)| row)
}

/// 이름을 나눈 자리에 열을 넣는다. 이미 값이나 객체가 있는 자리면 `false`.
fn place(nodes: &mut Vec<(String, Node)>, parts: &[&str], column: usize) -> bool {
    let Some((name, rest)) = parts.split_first() else {
        return false;
    };
    let found = nodes.iter_mut().find(|(known, _)| known == name);
    if rest.is_empty() {
        if found.is_some() {
            return false;
        }
        nodes.push(((*name).to_owned(), Node::Column(column)));
        return true;
    }
    match found {
        Some((_, Node::Object(inner))) => place(inner, rest, column),
        Some(_) => false,
        None => {
            let mut inner = Vec::new();
            let placed = place(&mut inner, rest, column);
            nodes.push(((*name).to_owned(), Node::Object(inner)));
            placed
        }
    }
}

struct JsonWriter {
    output: String,
    indent: usize,
    depth: usize,
}

impl JsonWriter {
    fn open(&mut self, bracket: char) {
        self.output.push(bracket);
        self.depth += 1;
    }

    fn close(&mut self, bracket: char, empty: bool) {
        self.depth -= 1;
        if !empty {
            self.line();
        }
        self.output.push(bracket);
    }

    fn line(&mut self) {
        if self.indent > 0 {
            self.output.push('\n');
            self.output
                .extend(std::iter::repeat_n(' ', self.indent * self.depth));
        }
    }

    fn item(&mut self, first: bool) {
        if !first {
            self.output.push(',');
        }
        self.line();
    }

    fn name(&mut self, name: &str) {
        self.text(name);
        self.output.push(':');
        if self.indent > 0 {
            self.output.push(' ');
        }
    }

    fn text(&mut self, text: &str) {
        self.output.push('"');
        for letter in text.chars() {
            match letter {
                '"' => self.output.push_str("\\\""),
                '\\' => self.output.push_str("\\\\"),
                '\n' => self.output.push_str("\\n"),
                '\r' => self.output.push_str("\\r"),
                '\t' => self.output.push_str("\\t"),
                // 줄 구분자를 줄바꿈으로 보는 프로그램이 있어 함께 바꾼다.
                '\0'..='\u{1F}' | '\u{2028}' | '\u{2029}' => {
                    self.output
                        .push_str(&format!("\\u{:04x}", u32::from(letter)));
                }
                _ => self.output.push(letter),
            }
        }
        self.output.push('"');
    }

    /// 열의 정의. 다시 읽는 쪽이 열을 이름과 자료형으로 이을 수 있다.
    fn columns(&mut self, sheet: &OutSheet, names: &[String]) {
        self.open('[');
        for (at, (column, name)) in sheet.columns.iter().zip(names).enumerate() {
            self.item(at == 0);
            self.open('{');
            let kind = match column.kind {
                _ if column.identifier => "text",
                Some(ValueType::Number) => "number",
                Some(ValueType::Boolean) => "boolean",
                Some(ValueType::Date) => "date",
                Some(ValueType::Datetime) => "datetime",
                Some(ValueType::Time) => "time",
                _ => "text",
            };
            for (at, (label, text)) in [
                ("key", name.as_str()),
                ("title", &column.title),
                ("type", kind),
            ]
            .into_iter()
            .enumerate()
            {
                self.item(at == 0);
                self.name(label);
                self.text(text);
            }
            self.close('}', false);
        }
        self.close(']', sheet.columns.is_empty());
    }

    fn value(&mut self, column: &OutColumn, value: &Value) {
        match value {
            Value::Missing | Value::Null => self.output.push_str("null"),
            Value::Bool(value) => self.output.push_str(if *value { "true" } else { "false" }),
            Value::Number(value) if !value.is_finite() => self.output.push_str("null"),
            Value::Number(value) if column.exact || column.identifier => {
                self.text(&number_text(*value));
            }
            Value::Number(value) => self.output.push_str(&number_text(*value)),
            Value::Text(text) => self.text(text),
            Value::List(items) => {
                self.output.push('[');
                for (at, item) in items.iter().enumerate() {
                    if at > 0 {
                        self.output.push(',');
                    }
                    self.value(column, item);
                }
                self.output.push(']');
            }
        }
    }

    /// 상위 행의 객체를 열어 둔 채 하위 행을 이어 쓴다. 깊은 계층에서도 다시 부르지 않는다.
    fn tree(&mut self, nodes: &[(String, Node)], sheet: &OutSheet, children: &str) {
        /// 아직 닫지 않은 행
        struct Open {
            level: u32,
            empty: bool,
            parent: bool,
        }
        fn end(writer: &mut JsonWriter, row: &Open) {
            if row.parent {
                writer.close(']', false);
            }
            writer.close('}', row.empty && !row.parent);
        }
        let mut open: Vec<Open> = Vec::new();
        let mut first = true;
        for (at, row) in sheet.rows.iter().enumerate() {
            let level = sheet.levels.get(at).copied().unwrap_or(0);
            while let Some(last) = open.pop_if(|last| last.level >= level) {
                end(self, &last);
            }
            if let Some(parent) = open.last_mut() {
                if !std::mem::replace(&mut parent.parent, true) {
                    self.item(parent.empty);
                    self.name(children);
                    self.open('[');
                    self.item(true);
                } else {
                    self.item(false);
                }
            } else {
                self.item(std::mem::take(&mut first));
            }
            self.open('{');
            let empty = self.members(nodes, sheet, row);
            open.push(Open {
                level,
                empty,
                parent: false,
            });
        }
        while let Some(last) = open.pop() {
            end(self, &last);
        }
    }

    /// 없는 값은 이름도 쓰지 않는다. 안이 모두 비면 객체도 쓰지 않는다.
    fn object(&mut self, nodes: &[(String, Node)], sheet: &OutSheet, row: &[Value]) {
        self.open('{');
        let empty = self.members(nodes, sheet, row);
        self.close('}', empty);
    }

    /// 객체의 안쪽. 쓴 것이 없으면 `true`다.
    fn members(&mut self, nodes: &[(String, Node)], sheet: &OutSheet, row: &[Value]) -> bool {
        fn exists(node: &Node, row: &[Value]) -> bool {
            match node {
                Node::Column(at) => row.get(*at).is_some_and(|value| !value.is_missing()),
                Node::Object(inner) => inner.iter().any(|(_, node)| exists(node, row)),
            }
        }
        let mut first = true;
        for (name, node) in nodes.iter().filter(|(_, node)| exists(node, row)) {
            self.item(std::mem::take(&mut first));
            self.name(name);
            match node {
                Node::Column(at) => {
                    if let (Some(column), Some(value)) = (sheet.columns.get(*at), row.get(*at)) {
                        self.value(column, value);
                    }
                }
                Node::Object(inner) => self.object(inner, sheet, row),
            }
        }
        first
    }
}

/// 엑셀이 받는 행과 열의 수.
const SHEET_ROWS: usize = 1_048_576;
const SHEET_COLUMNS: usize = 16_384;

fn write_xlsx(book: &OutBook, options: &WriteOptions) -> Result<Vec<u8>, FileError> {
    let mut workbook = Workbook::new();
    // 같은 자료는 언제 만들어도 같은 파일이 되게 만든 시각을 고정한다.
    let created = ExcelDateTime::from_ymd(2000, 1, 1).map_err(xlsx_error)?;
    workbook.set_properties(&DocProperties::new().set_creation_datetime(&created));
    for (sheet, name) in book.sheets.iter().zip(sheet_names(&book.sheets)) {
        let place = |error: FileError| {
            let mut at = error.at.clone().unwrap_or_default();
            at.sheet = Some(name.clone());
            error.at(at)
        };
        let worksheet = workbook.add_worksheet();
        worksheet.set_name(&name).map_err(xlsx_error)?;
        fill_sheet(worksheet, sheet, options).map_err(place)?;
        if let Some(mark) = &options.xlsx.watermark {
            draw_watermark(worksheet, mark)?;
        }
    }
    workbook.save_to_buffer().map_err(xlsx_error)
}

/// 원래 오류의 문구에는 셀 값이나 이름이 들어 있을 수 있어 버린다.
fn xlsx_error(error: XlsxError) -> FileError {
    match error {
        XlsxError::RowColumnLimitError => FileError::limit("rows"),
        XlsxError::MaxStringLengthExceeded => FileError::limit("text"),
        _ => FileError::option("xlsx"),
    }
}

/// 열 하나를 쓰는 데 필요한 서식.
struct Look {
    body: Style2,
    /// 날짜, 일시와 시각의 서식.
    stamps: [Style2; 3],
}

fn fill_sheet(
    worksheet: &mut Worksheet,
    sheet: &OutSheet,
    options: &WriteOptions,
) -> Result<(), FileError> {
    let keep = &options.xlsx.keep;
    let header = options.header.unwrap_or(true);
    let heads = if header && keep.headers != Some(false) {
        sheet.heads.as_slice()
    } else {
        &[]
    };
    // 제목이 차지하는 행의 수.
    let first = heads
        .iter()
        .map(|head| head.row.saturating_add(head.rows))
        .max()
        .unwrap_or(u32::from(header));
    let summary = summary(sheet);
    if sheet.columns.len() > SHEET_COLUMNS {
        return Err(FileError::limit("columns"));
    }
    if sheet.rows.len() + first as usize + usize::from(summary.is_some()) > SHEET_ROWS {
        return Err(FileError::limit("rows"));
    }
    let frozen = if keep.freeze == Some(false) { 0 } else { first };
    if frozen > 0 || options.xlsx.freeze_columns > 0 {
        // 긴 목록을 내려도 열 이름이 보인다.
        worksheet
            .set_freeze_panes(frozen, options.xlsx.freeze_columns)
            .map_err(xlsx_error)?;
    }
    let mut looks = Vec::with_capacity(sheet.columns.len());
    for (at, column) in sheet.columns.iter().enumerate() {
        let index = u16::try_from(at).map_err(|_| FileError::limit("columns"))?;
        if keep.widths != Some(false)
            && let Some(width) = column
                .width
                .filter(|width| width.is_finite() && *width > 0.0)
        {
            // 엑셀의 최대 너비는 255자, 약 1,790픽셀이다.
            worksheet
                .set_column_width_pixels(index, width.min(1_790.0) as u32)
                .map_err(xlsx_error)?;
        }
        if header && heads.is_empty() {
            let mut format = styled(column.header_style.as_ref(), column.align, keep);
            let bold = column.header_style.as_ref().and_then(|style| style.bold);
            if keep.fonts != Some(false) && bold != Some(false) {
                format = format.set_bold();
            }
            if !fits(&column.title) {
                return Err(FileError::limit("text").at(Position::cell(1, at)));
            }
            worksheet
                .write_string_with_format(0, index, &column.title, &format)
                .map_err(xlsx_error)?;
        }
        let base = styled(column.style.as_ref(), column.align, keep);
        let own = column
            .format
            .as_deref()
            .filter(|format| keep.formats != Some(false) && !format.is_empty());
        let stamp = |kind: ValueType, code: &str| {
            // 일시 열에 날짜 하나만 있어도 열의 형식을 따른다. 형식이 없으면 값에 맞춘다.
            let own = own
                .filter(|_| column.kind == Some(kind) || column.kind == Some(ValueType::Datetime));
            base.clone().set_num_format(own.unwrap_or(code))
        };
        let stamps = [
            stamp(ValueType::Date, "yyyy-mm-dd"),
            stamp(ValueType::Datetime, "yyyy-mm-dd hh:mm:ss"),
            stamp(ValueType::Time, "hh:mm:ss"),
        ];
        let body = if column.identifier {
            // 엑셀에서 고쳐도 앞자리 0이 사라지지 않게 글자 형식을 준다.
            base.set_num_format("@")
        } else {
            own.map_or(base.clone(), |format| base.set_num_format(format))
        };
        looks.push(Look { body, stamps });
    }
    write_heads(worksheet, sheet, heads, keep)?;
    group_rows(worksheet, &sheet.levels, first)?;
    let summary_from = first as usize + sheet.rows.len();
    let mut links = 0;
    for (row, values) in (first..).zip(sheet.rows.iter().chain(&summary)) {
        if let Some(height) = options
            .xlsx
            .row_height
            .filter(|height| height.is_finite() && *height > 0.0)
        {
            worksheet
                .set_row_height(row, height.min(409.0))
                .map_err(xlsx_error)?;
        }
        let strong = row as usize == summary_from
            || matches!(sheet.marks.get((row - first) as usize), Some(1 | 3));
        for (at, ((column, value), look)) in cells(sheet, values).zip(&looks).enumerate() {
            let index = u16::try_from(at).map_err(|_| FileError::limit("columns"))?;
            let bold;
            let indented;
            let level = sheet.levels.get(row as usize - first as usize);
            let step = level.map_or(0, |level| u8::try_from(*level).unwrap_or(MAX_INDENT));
            let (body, stamps) = if column.indent && step > 0 {
                let base = look.body.clone().set_indent(step.min(MAX_INDENT));
                indented = if strong { base.set_bold() } else { base };
                (&indented, &look.stamps)
            } else if strong && keep.fonts != Some(false) {
                bold = (
                    look.body.clone().set_bold(),
                    look.stamps.clone().map(Style2::set_bold),
                );
                (&bold.0, &bold.1)
            } else {
                (&look.body, &look.stamps)
            };
            if keep.images == Some(true)
                && let Some(Value::Text(address)) = column.image.and_then(|at| values.get(at))
                && let Some(image) = picture(address)
            {
                worksheet
                    .insert_image_fit_to_cell(row, index, &image, true)
                    .map_err(xlsx_error)?;
                continue;
            }
            if keep.links == Some(true)
                && links < MAX_LINKS
                && let Some(Value::Text(address)) = column.link.and_then(|at| values.get(at))
                && is_web(address)
            {
                links += 1;
                let text = value.label();
                let url = Url::new(&**address);
                let url = if text.is_empty() {
                    url
                } else {
                    url.set_text(text.to_string())
                };
                worksheet
                    .write_url_with_format(row, index, url, &body.clone().set_hyperlink())
                    .map_err(xlsx_error)?;
                continue;
            }
            write_cell(
                worksheet,
                (row, index),
                column,
                value,
                (body, stamps),
                options,
            )
            .map_err(|error| error.at(Position::cell(row + 1, at)))?;
        }
    }
    let last = u16::try_from(sheet.columns.len())
        .unwrap_or(u16::MAX)
        .checked_sub(1);
    if keep.filter == Some(true)
        && first > 0
        && let Some(last) = last
    {
        // 합계 행은 빼고 건다. 걸러도 합계가 숨지 않는다.
        let end = first - 1 + count(sheet.rows.len());
        worksheet
            .autofilter(first - 1, 0, end, last)
            .map_err(xlsx_error)?;
    }
    if keep.protect == Some(true) {
        worksheet.protect_with_options(&ProtectionOptions {
            use_autofilter: true,
            sort: true,
            format_columns: true,
            format_rows: true,
            ..ProtectionOptions::default()
        });
    }
    Ok(())
}

/// 엑셀이 시트 하나에 받는 링크의 수. 넘으면 글자로만 쓴다.
const MAX_LINKS: u32 = 65_530;

/// 누르면 열리는 주소. 파일이나 스크립트를 여는 주소는 링크로 만들지 않는다.
fn is_web(address: &str) -> bool {
    ["http://", "https://", "mailto:"].iter().any(|head| {
        address
            .get(..head.len())
            .is_some_and(|start| start.eq_ignore_ascii_case(head))
    })
}

/// 여러 단의 제목. 두 칸이 넘으면 병합한다.
fn write_heads(
    worksheet: &mut Worksheet,
    sheet: &OutSheet,
    heads: &[OutHead],
    keep: &Keep,
) -> Result<(), FileError> {
    let width = sheet.columns.len();
    for head in heads {
        let end = usize::from(head.column) + usize::from(head.columns);
        if head.rows == 0 || head.columns == 0 || end > width {
            return Err(FileError::option("heads"));
        }
        let place = Position::cell(head.row + 1, usize::from(head.column));
        if !fits(&head.title) {
            return Err(FileError::limit("text").at(place));
        }
        let column = &sheet.columns[usize::from(head.column)];
        let align = if head.columns > 1 {
            Some(Align::Center)
        } else {
            column.align
        };
        let mut format = styled(column.header_style.as_ref(), align, keep)
            .set_align(FormatAlign::VerticalCenter);
        let bold = column.header_style.as_ref().and_then(|style| style.bold);
        if keep.fonts != Some(false) && bold != Some(false) {
            format = format.set_bold();
        }
        if head.rows == 1 && head.columns == 1 {
            worksheet
                .write_string_with_format(head.row, head.column, &head.title, &format)
                .map_err(xlsx_error)?;
        } else {
            worksheet
                .merge_range(
                    head.row,
                    head.column,
                    head.row + head.rows - 1,
                    head.column + head.columns - 1,
                    &head.title,
                    &format,
                )
                .map_err(xlsx_error)?;
        }
    }
    Ok(())
}

/// 엑셀의 머리글이 받는 글자 수. 서식의 자리를 남긴다.
const MAX_MARK: usize = 200;

fn draw_watermark(worksheet: &mut Worksheet, mark: &Watermark) -> Result<(), FileError> {
    let failed = || FileError::option("xlsx.watermark");
    if let Some(address) = &mark.image {
        let image = picture(address).ok_or_else(failed)?;
        worksheet.insert_background_image(&image);
        worksheet.set_header("&C&G");
        worksheet
            .set_header_image(&image, HeaderImagePosition::Center)
            .map_err(|_| failed())?;
        return Ok(());
    }
    let text = mark.text.as_deref().unwrap_or("").trim();
    if text.is_empty() {
        return Err(failed());
    }
    let text: String = text.chars().take(MAX_MARK).collect();
    // 크기 뒤에 바로 숫자가 오면 크기로 읽으므로 한 칸 띈다.
    worksheet.set_header(format!("&C&28&KC8C8C8 {}", text.replace('&', "&&")));
    Ok(())
}

/// `data:image/png;base64,…`의 그림. 엑셀이 받지 않는 형식이면 `None`이다.
fn picture(address: &str) -> Option<Image> {
    let (head, body) = address.strip_prefix("data:")?.split_once(',')?;
    let kind = head.strip_suffix(";base64")?;
    if !["image/png", "image/jpeg", "image/gif", "image/bmp"].contains(&kind) {
        return None;
    }
    Image::new_from_buffer(&base64(body)?).ok()
}

fn base64(text: &str) -> Option<Vec<u8>> {
    let text = text.trim_end_matches('=');
    let mut output = Vec::with_capacity(text.len() / 4 * 3 + 2);
    let (mut held, mut bits) = (0_u32, 0);
    for letter in text.bytes() {
        let value = match letter {
            b'A'..=b'Z' => letter - b'A',
            b'a'..=b'z' => letter - b'a' + 26,
            b'0'..=b'9' => letter - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        held = held << 6 | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            output.push((held >> bits & 0xFF) as u8);
        }
    }
    Some(output)
}

/// 엑셀이 받는 들여쓰기와 행 묶음의 단계.
const MAX_INDENT: u8 = 15;
const MAX_OUTLINE: u32 = 7;

/// 하위 행을 묶어 엑셀에서 접고 펼 수 있게 한다. 상위 행이 위에 있으므로 단추도 위에 둔다.
fn group_rows(worksheet: &mut Worksheet, levels: &[u32], first: u32) -> Result<(), FileError> {
    let deepest = levels.iter().copied().max().unwrap_or(0).min(MAX_OUTLINE);
    if deepest > 0 {
        worksheet.group_symbols_above(true);
    }
    for level in 1..=deepest {
        let mut start = None;
        for (row, inside) in (first..).zip(levels.iter().map(|own| *own >= level).chain([false])) {
            match (start, inside) {
                (None, true) => start = Some(row),
                (Some(from), false) => {
                    worksheet.group_rows(from, row - 1).map_err(xlsx_error)?;
                    start = None;
                }
                _ => {}
            }
        }
    }
    Ok(())
}

fn write_cell(
    worksheet: &mut Worksheet,
    (row, column): (u32, u16),
    rule: &OutColumn,
    value: &Value,
    (body, stamps): (&Style2, &[Style2; 3]),
    options: &WriteOptions,
) -> Result<(), FileError> {
    let joined;
    let text = match value {
        Value::Missing => options.missing_text.as_str(),
        Value::Null => options.null_text.as_str(),
        Value::Bool(value) => {
            return worksheet
                .write_boolean_with_format(row, column, *value, body)
                .map(drop)
                .map_err(xlsx_error);
        }
        Value::Number(value) if value.is_finite() && !rule.identifier => {
            return worksheet
                .write_number_with_format(row, column, *value, body)
                .map(drop)
                .map_err(xlsx_error);
        }
        Value::Number(value) => &number_text(*value),
        Value::List(_) => {
            joined = value.label();
            &joined
        }
        Value::Text(text) => {
            let number = match rule.kind {
                _ if rule.identifier => None,
                Some(ValueType::Number) => exact_number(text).map(|number| (number, body)),
                Some(ValueType::Date | ValueType::Datetime | ValueType::Time) => {
                    serial(text, options.xlsx.zone).map(|(serial, kind)| (serial, &stamps[kind]))
                }
                _ => None,
            };
            if let Some((number, format)) = number {
                return worksheet
                    .write_number_with_format(row, column, number, format)
                    .map(drop)
                    .map_err(xlsx_error);
            }
            text
        }
    };
    if text.is_empty() {
        // 서식이 없는 빈칸은 쓰지 않아도 된다. 쓰면 파일만 커진다.
        return if rule.style.is_some() {
            worksheet
                .write_blank(row, column, body)
                .map(drop)
                .map_err(xlsx_error)
        } else {
            Ok(())
        };
    }
    if !fits(text) {
        return Err(FileError::limit("text"));
    }
    // 글자 셀로 쓰므로 `=`로 시작해도 수식이 되지 않는다.
    worksheet
        .write_string_with_format(row, column, text, body)
        .map(drop)
        .map_err(xlsx_error)
}

/// 고정밀 십진수가 배정밀도로도 같은 값이면 숫자 셀로 쓴다.
pub(crate) fn exact_number(text: &str) -> Option<f64> {
    let decimal = Decimal::parse(text)?;
    let number = decimal.to_f64()?;
    Decimal::from_f64(number)?.same(&decimal).then_some(number)
}

/// 엑셀 일련번호와 서식의 순번. 엑셀의 날짜로 나타낼 수 없으면 `None`이고 글자로 쓴다.
fn serial(text: &str, zone: Option<i16>) -> Option<(f64, usize)> {
    let mut stamp = Stamp::parse(text, None).ok()?;
    if stamp.kind() == StampKind::DateTime && stamp.zone().is_some() {
        stamp = stamp.to_zone(zone?)?;
    }
    let kind = match stamp.kind() {
        StampKind::Date => 0,
        StampKind::DateTime => 1,
        StampKind::Time => 2,
    };
    Some((stamp.to_serial()?, kind))
}

fn styled(style: Option<&Style>, align: Option<Align>, keep: &Keep) -> Style2 {
    let mut format = Style2::new();
    format = match align {
        Some(Align::Start) => format.set_align(FormatAlign::Left),
        Some(Align::Center) => format.set_align(FormatAlign::Center),
        Some(Align::End) => format.set_align(FormatAlign::Right),
        None => format,
    };
    let Some(style) = style else {
        return format;
    };
    if style.wrap == Some(true) {
        format = format.set_text_wrap();
    }
    if keep.fonts == Some(true) {
        if style.bold == Some(true) {
            format = format.set_bold();
        }
        if let Some(font) = style.font.as_deref().filter(|font| !font.is_empty()) {
            // `"맑은 고딕", sans-serif`처럼 여럿이면 첫 이름을 쓴다. 엑셀의 글꼴 이름은 31자까지다.
            let name = font
                .split(',')
                .next()
                .unwrap_or(font)
                .trim()
                .trim_matches(['"', '\'']);
            format = format.set_font_name(name.chars().take(31).collect::<String>());
        }
        if let Some(size) = style.size.filter(|size| (1.0..=409.0).contains(size)) {
            format = format.set_font_size(size);
        }
    }
    if keep.colors == Some(true) {
        if let Some(color) = style.color.as_deref().and_then(color) {
            format = format.set_font_color(color);
        }
        if let Some(color) = style.background.as_deref().and_then(color) {
            format = format.set_background_color(color);
        }
    }
    if keep.borders == Some(true)
        && let Some(text) = &style.border
        && let Some((border, color)) = border(text)
    {
        format = format.set_border(border);
        if let Some(color) = color {
            format = format.set_border_color(color);
        }
    }
    format
}

fn color(text: &str) -> Option<Color> {
    let digits = text.trim().strip_prefix('#')?;
    if !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let long = match digits.len() {
        3 => digits.chars().flat_map(|digit| [digit, digit]).collect(),
        // 뒤의 두 자리는 투명도다. 엑셀에는 없다.
        6 | 8 => digits[..6].to_owned(),
        _ => return None,
    };
    u32::from_str_radix(&long, 16).ok().map(Color::RGB)
}

fn border(text: &str) -> Option<(FormatBorder, Option<Color>)> {
    let mut width = None;
    let mut shape = None;
    let mut found = None;
    for word in text.split_whitespace() {
        match word {
            "none" | "0" | "0px" => return None,
            "thin" | "1px" => width = Some(FormatBorder::Thin),
            "medium" | "2px" => width = Some(FormatBorder::Medium),
            "thick" | "3px" => width = Some(FormatBorder::Thick),
            "dashed" => shape = Some(FormatBorder::Dashed),
            "dotted" => shape = Some(FormatBorder::Dotted),
            "double" => shape = Some(FormatBorder::Double),
            "solid" => {}
            other => found = color(other),
        }
    }
    let border = shape.or(width);
    (border.is_some() || found.is_some()).then(|| (border.unwrap_or(FormatBorder::Thin), found))
}

/// 엑셀이 받는 시트 이름으로 바꾼다. 31자는 UTF-16 단위로 센다.
fn sheet_names(sheets: &[OutSheet]) -> Vec<String> {
    const MAX: usize = 31;
    fn cut(text: &str, max: usize) -> String {
        let mut left = max;
        text.chars()
            .take_while(|letter| {
                let fits = letter.len_utf16() <= left;
                left = left.saturating_sub(letter.len_utf16());
                fits
            })
            .collect()
    }
    let mut used: HashMap<String, usize> = HashMap::new();
    sheets
        .iter()
        .enumerate()
        .map(|(at, sheet)| {
            let clean: String = sheet
                .name
                .trim()
                .chars()
                .map(|letter| match letter {
                    '[' | ']' | ':' | '*' | '?' | '/' | '\\' => '_',
                    letter if letter.is_control() => '_',
                    letter => letter,
                })
                .collect();
            let mut name = cut(&clean, MAX);
            if name.starts_with('\'') {
                name.replace_range(..1, "_");
            }
            if name.ends_with('\'') {
                name.pop();
                name.push('_');
            }
            if name.is_empty() {
                name = format!("Sheet{}", at + 1);
            }
            // 엑셀이 변경 기록에 쓰는 이름이다.
            if name.eq_ignore_ascii_case("history") {
                name.push('_');
            }
            let base = name.clone();
            let mut number = 2;
            while used.contains_key(&name.to_lowercase()) {
                let suffix = format!(" ({number})");
                name = cut(&base, MAX - suffix.len()) + &suffix;
                number += 1;
            }
            used.insert(name.to_lowercase(), at);
            name
        })
        .collect()
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn makes_sheet_names_excel_accepts() {
        let names = [
            "주문/반품",
            "주문/반품",
            "",
            "'가'",
            "History",
            &"가".repeat(40),
            &"가".repeat(41),
        ];
        let sheets: Vec<OutSheet> = names
            .iter()
            .map(|name| OutSheet {
                name: (*name).to_owned(),
                ..OutSheet::default()
            })
            .collect();
        let names = sheet_names(&sheets);
        assert_eq!(
            &names[..5],
            ["주문_반품", "주문_반품 (2)", "Sheet3", "_가_", "History_"]
        );
        assert_eq!(names[5].chars().count(), 31);
        assert_eq!(names[6], format!("{} (2)", "가".repeat(27)));
    }

    #[test]
    fn reads_borders_and_colors() {
        assert_eq!(color("#fff"), Some(Color::RGB(0xFF_FFFF)));
        assert_eq!(color("red"), None);
        assert_eq!(color("#가나"), None);
        assert_eq!(
            border("1px solid #ccc"),
            Some((FormatBorder::Thin, Some(Color::RGB(0xCC_CCCC))))
        );
        assert_eq!(border("none"), None);
        assert_eq!(border("큰 선"), None);
    }
}
