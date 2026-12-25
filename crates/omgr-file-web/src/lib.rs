//! omgr-file을 브라우저와 잇는다.
//!
//! 입력과 출력은 JSON 문자열이고 실패는 omgr-web과 같이 문자열로 던진다. 모양은 `코드`나 `코드:나머지`다.
//! `OPTION_INVALID`의 나머지는 옵션의 위치이고, 파일 오류의 나머지는 `{ detail, limit, at }`의 JSON이다.
//! 해석에 실패한 입력의 내용과 셀 값은 오류에 담지 않는다.
//!
//! 파일과 표는 이쪽에 두고 화면에는 보일 행만 보낸다.

use std::collections::HashMap;
use std::sync::Arc;

use omgr_file::{
    Check, ConvertPlan, EncodingGuess, ErrorCode, Existing, FileError, Filter, Format, Header,
    Limits, Mapping, Marks, Mode, NameValues, Notes, Only, OutBook, ReadOptions, Row, SheetInfo,
    Source, SplitPlan, Splitter, Table, Target, WriteOptions, XlsxRead,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

/// 읽을 때 화면에 보내는 앞의 행.
const PREVIEW: usize = 20;

/// 고른 파일 하나. 옵션을 바꿔 다시 읽어도 바이트를 다시 받지 않는다.
#[wasm_bindgen]
pub struct ImportFile {
    source: Source,
    read: Option<(Option<String>, Arc<Table>)>,
}

#[wasm_bindgen]
impl ImportFile {
    #[wasm_bindgen(constructor)]
    pub fn new(name: &str, bytes: Vec<u8>, limits: &str) -> Result<ImportFile, JsValue> {
        open(name, bytes, limits).map_err(throw)
    }

    pub fn inspection(&self) -> Result<String, JsValue> {
        json(self.source.inspection()).map_err(throw)
    }

    pub fn read(&mut self, options: &str) -> Result<String, JsValue> {
        read(self, options).map_err(throw)
    }

    /// 시트에 붙인 그림의 자리와 형식. `options`는 읽기 옵션의 `xlsx`다.
    pub fn pictures(&self, options: &str) -> Result<String, JsValue> {
        pictures(self, options).map_err(throw)
    }

    /// 그림의 내용. `id`는 `pictures()`가 준 것이다.
    pub fn picture(&self, id: &str) -> Result<Vec<u8>, JsValue> {
        self.source
            .picture(id)
            .map_err(|error| throw(describe(&error)))
    }

    pub fn suggest(&self, targets: &str) -> Result<String, JsValue> {
        suggest(self, targets).map_err(throw)
    }
}

/// 여러 파일을 한 번에 확인하고 고친다.
#[wasm_bindgen]
#[derive(Default)]
pub struct ImportCheck {
    check: Check,
}

#[wasm_bindgen]
impl ImportCheck {
    #[wasm_bindgen(constructor)]
    pub fn new() -> ImportCheck {
        Self::default()
    }

    /// 읽은 파일을 더한다. 더한 뒤에는 `ImportFile`을 놓아도 된다.
    pub fn add(&mut self, file: &ImportFile, mapping: &str) -> Result<(), JsValue> {
        add(self, file, mapping).map_err(throw)
    }

    pub fn convert(&mut self, plan: &str) -> Result<String, JsValue> {
        convert(self, plan).map_err(throw)
    }

    /// `existing`이 빈 글자면 기존 자료를 모르는 것이고 `[]`면 기존 행이 없는 것이다.
    pub fn compare(&mut self, existing: &str, mode: &str) -> Result<String, JsValue> {
        compare(self, existing, mode).map_err(throw)
    }

    /// 서버가 견준 결과를 받는다.
    pub fn mark(&mut self, result: &str) -> Result<String, JsValue> {
        mark(self, result).map_err(throw)
    }

    pub fn summary(&self) -> Result<String, JsValue> {
        json(&self.check.summary()).map_err(throw)
    }

    pub fn rows(&self, from: u32, count: u32, filter: &str) -> Result<String, JsValue> {
        rows(self, from, count, filter).map_err(throw)
    }

    /// 순번 `[1, 5]`의 행. `rows`와 같은 모양이고 받은 순서다. 없는 순번은 지나친다.
    pub fn some(&self, indexes: &str) -> Result<String, JsValue> {
        some(self, indexes).map_err(throw)
    }

    pub fn edit(&mut self, index: u32, key: &str, text: &str) -> Result<String, JsValue> {
        output(self.check.edit(index, key, text)).map_err(throw)
    }

    pub fn exclude(&mut self, index: u32, on: bool) -> Result<String, JsValue> {
        output(self.check.exclude(index, on)).map_err(throw)
    }

    /// 이미 반영한 행을 뺀다. `exclude(index, false)`로 되돌릴 수 없다.
    #[wasm_bindgen(js_name = drop)]
    pub fn mark_applied(&mut self, indexes: &str) -> Result<(), JsValue> {
        mark_applied(self, indexes).map_err(throw)
    }

    pub fn fail(
        &mut self,
        index: u32,
        key: &str,
        code: &str,
        message: &str,
    ) -> Result<(), JsValue> {
        self.check
            .fail(index, key, code, message)
            .map_err(|error| throw(describe(&error)))
    }

    pub fn output(&self, only: &str) -> Result<String, JsValue> {
        reflect(self, only).map_err(throw)
    }

    #[wasm_bindgen(js_name = errorsCsv)]
    pub fn errors_csv(&self, titles: &str) -> Result<Vec<u8>, JsValue> {
        errors_csv(self, titles).map_err(throw)
    }
}

#[wasm_bindgen(js_name = writeFile)]
pub fn write_file(book: &str, options: &str) -> Result<Vec<u8>, JsValue> {
    write(book, options).map_err(throw)
}

/// 나눠 만드는 파일. 하나씩 만들므로 화면이 그 사이에 진행률을 보이고 멈출 수 있다.
#[wasm_bindgen]
pub struct SplitFile {
    splitter: Splitter,
    parts: Vec<Vec<u8>>,
    /// 파일마다 담은 구간의 이름.
    sections: Vec<String>,
}

#[wasm_bindgen]
impl SplitFile {
    #[wasm_bindgen(constructor)]
    pub fn new(book: &str, options: &str, plan: &str) -> Result<SplitFile, JsValue> {
        splitter(book, options, plan)
            .map(|splitter| Self {
                splitter,
                parts: Vec::new(),
                sections: Vec::new(),
            })
            .map_err(throw)
    }

    pub fn left(&self) -> usize {
        self.splitter.left()
    }

    /// 파일 하나를 만들고 그 안의 행 수를 돌려준다. 남은 것이 없으면 `undefined`다.
    pub fn step(&mut self) -> Result<Option<usize>, JsValue> {
        let part = self.splitter.next_part();
        let part = part.map_err(|error| throw(describe(&error)))?;
        Ok(part.map(|part| {
            self.parts.push(part.bytes);
            self.sections.push(part.section);
            part.rows
        }))
    }

    /// 만든 파일마다의 이름과 묶음의 이름. 파일이 하나면 묶음의 이름이 그 파일의 이름이다.
    pub fn names(&self, template: &str, values: &str) -> Result<String, JsValue> {
        part_names(template, values, &self.sections).map_err(throw)
    }

    /// 만든 파일을 돌려준다. 둘 이상이면 이름을 붙여 ZIP으로 묶는다.
    pub fn finish(&mut self, names: Vec<String>) -> Result<Vec<u8>, JsValue> {
        if self.parts.len() == 1 {
            return Ok(self.parts.swap_remove(0));
        }
        let files = names.iter().map(String::as_str);
        omgr_file::bundle(files.zip(self.parts.iter().map(Vec::as_slice)))
            .map_err(|error| throw(describe(&error)))
    }
}

#[wasm_bindgen(js_name = fileName)]
pub fn file_name(template: &str, values: &str) -> Result<String, JsValue> {
    name(template, values).map_err(throw)
}

fn throw(code: String) -> JsValue {
    JsValue::from_str(&code)
}

/// 오류를 `코드`나 `코드:나머지`로 적는다.
fn describe(error: &FileError) -> String {
    #[derive(Serialize)]
    struct Rest<'a> {
        #[serde(skip_serializing_if = "Option::is_none")]
        detail: &'a Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        limit: &'a Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        at: &'a Option<omgr_file::Position>,
    }
    let code = error.code.as_str();
    if error.code == ErrorCode::Option {
        return option(error.detail.as_deref().unwrap_or(""));
    }
    if error.detail.is_none() && error.limit.is_none() && error.at.is_none() {
        return code.to_owned();
    }
    let rest = json(&Rest {
        detail: &error.detail,
        limit: &error.limit,
        at: &error.at,
    });
    rest.map_or_else(|_| code.to_owned(), |rest| format!("{code}:{rest}"))
}

fn option(path: &str) -> String {
    format!("{}:{path}", ErrorCode::Option.as_str())
}

fn json(value: &impl Serialize) -> Result<String, String> {
    serde_json::to_string(value).map_err(|_| option("output"))
}

fn output(result: Result<impl Serialize, FileError>) -> Result<String, String> {
    json(&result.map_err(|error| describe(&error))?)
}

/// 빈 글자는 기본값이다. 잘못된 입력의 내용은 오류에 남기지 않는다.
fn parse<T: DeserializeOwned + Default>(input: &str, path: &str) -> Result<T, String> {
    if input.is_empty() {
        return Ok(T::default());
    }
    serde_json::from_str(input).map_err(|_| option(path))
}

/// 따옴표 없이 받은 열거형의 이름.
fn word<T: for<'de> Deserialize<'de>>(input: &str, path: &str) -> Result<T, String> {
    serde_json::from_value(serde_json::Value::from(input)).map_err(|_| option(path))
}

fn open(name: &str, bytes: Vec<u8>, limits: &str) -> Result<ImportFile, String> {
    let limits: Limits = parse(limits, "limits")?;
    let source = Source::open(name, bytes, limits).map_err(|error| describe(&error))?;
    Ok(ImportFile { source, read: None })
}

fn read(file: &mut ImportFile, options: &str) -> Result<String, String> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Preview<'a> {
        format: Format,
        sheets: &'a [SheetInfo],
        sheet: &'a Option<String>,
        headers: &'a [String],
        row_count: usize,
        notes: &'a Notes,
        preview: &'a [Row],
        header: Option<Header>,
        header_sure: bool,
        encoding: &'a Option<EncodingGuess>,
        delimiter: &'a Option<String>,
    }
    let options: ReadOptions = parse(options, "read")?;
    // 실패했을 때 앞서 읽은 표로 이어 가지 않는다. 큰 표 둘을 함께 들고 있지 않는 뜻도 있다.
    file.read = None;
    let book = file
        .source
        .read(&options)
        .map_err(|error| describe(&error))?;
    let table = &book.table;
    let text = json(&Preview {
        format: book.format,
        sheets: &book.sheets,
        sheet: &book.sheet,
        headers: &table.headers,
        row_count: table.rows.len(),
        notes: &book.notes,
        preview: &table.rows[..table.rows.len().min(PREVIEW)],
        header: book.header,
        header_sure: book.header_sure,
        encoding: &book.encoding,
        delimiter: &book.delimiter,
    })?;
    file.read = Some((book.sheet, Arc::new(book.table)));
    Ok(text)
}

fn pictures(file: &ImportFile, options: &str) -> Result<String, String> {
    let options: XlsxRead = parse(options, "read.xlsx")?;
    output(file.source.pictures(&options))
}

fn suggest(file: &ImportFile, targets: &str) -> Result<String, String> {
    let targets: Vec<Target> = parse(targets, "targets")?;
    let (_, table) = file.read.as_ref().ok_or_else(|| option("read"))?;
    json(&omgr_file::suggest(&table.headers, &targets))
}

fn add(check: &mut ImportCheck, file: &ImportFile, mapping: &str) -> Result<(), String> {
    let mapping: Vec<Mapping> = parse(mapping, "mapping")?;
    let (sheet, table) = file.read.as_ref().ok_or_else(|| option("read"))?;
    if mapping
        .iter()
        .any(|entry| entry.header >= table.headers.len())
    {
        return Err(option("mapping"));
    }
    check.check.add(
        file.source.name(),
        sheet.as_deref(),
        Arc::clone(table),
        mapping,
    );
    Ok(())
}

fn convert(check: &mut ImportCheck, plan: &str) -> Result<String, String> {
    let plan: ConvertPlan = parse(plan, "plan")?;
    json(&check.check.convert(plan))
}

fn compare(check: &mut ImportCheck, existing: &str, mode: &str) -> Result<String, String> {
    let mode: Mode = word(mode, "mode")?;
    let existing: Option<Vec<Existing>> = if existing.is_empty() {
        None
    } else {
        Some(parse(existing, "existing")?)
    };
    json(&check.check.compare(existing, mode))
}

fn mark(check: &mut ImportCheck, result: &str) -> Result<String, String> {
    let marks: Marks = parse(result, "result")?;
    json(&check.check.mark(marks))
}

fn rows(check: &ImportCheck, from: u32, count: u32, filter: &str) -> Result<String, String> {
    let filter: Filter = word(filter, "filter")?;
    json(&check.check.rows(from as usize, count as usize, filter))
}

fn some(check: &ImportCheck, indexes: &str) -> Result<String, String> {
    let indexes: Vec<u32> = parse(indexes, "indexes")?;
    json(&check.check.some(&indexes))
}

fn mark_applied(check: &mut ImportCheck, indexes: &str) -> Result<(), String> {
    let indexes: Vec<u32> = parse(indexes, "indexes")?;
    check.check.mark_applied(&indexes);
    Ok(())
}

fn reflect(check: &ImportCheck, only: &str) -> Result<String, String> {
    let only: Only = word(only, "only")?;
    json(&check.check.output(only))
}

fn errors_csv(check: &ImportCheck, titles: &str) -> Result<Vec<u8>, String> {
    let titles: HashMap<String, String> = parse(titles, "titles")?;
    check
        .check
        .errors_csv(&titles)
        .map_err(|error| describe(&error))
}

fn write(book: &str, options: &str) -> Result<Vec<u8>, String> {
    let book: OutBook = parse(book, "book")?;
    let options: WriteOptions = parse(options, "write")?;
    omgr_file::write(&book, &options).map_err(|error| describe(&error))
}

fn splitter(book: &str, options: &str, plan: &str) -> Result<Splitter, String> {
    let book: OutBook = parse(book, "book")?;
    let options: WriteOptions = parse(options, "write")?;
    let plan: SplitPlan = parse(plan, "split")?;
    Splitter::new(book, options, &plan).map_err(|error| describe(&error))
}

fn part_names(template: &str, values: &str, sections: &[String]) -> Result<String, String> {
    let values: NameValues = parse(values, "values")?;
    let mut names = omgr_file::part_names(template, &values, sections);
    if let [section] = sections {
        names.bundle = if section.is_empty() {
            omgr_file::file_name(template, &values)
        } else {
            names.files.swap_remove(0)
        };
        names.files.clear();
    }
    json(&names)
}

fn name(template: &str, values: &str) -> Result<String, String> {
    let values: NameValues = parse(values, "values")?;
    Ok(omgr_file::file_name(template, &values))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn value(text: &str) -> Value {
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn errors_keep_the_code_and_the_place() {
        let error = open("a.csv", b"PK\x03\x04".to_vec(), "").err().unwrap();
        assert_eq!(error, "FILE_DAMAGED");
        let error = open("a.xlsx", b"a,b\n1,2".to_vec(), "").err().unwrap();
        assert_eq!(error, r#"FILE_TYPE_MISMATCH:{"detail":"csv"}"#);
        let error = open("a.csv", b"a,b\n1,2".to_vec(), r#"{"bytes":3}"#)
            .err()
            .unwrap();
        assert_eq!(error, r#"FILE_TOO_LARGE:{"limit":"bytes"}"#);
        assert_eq!(
            open("a.csv", b"a".to_vec(), "{").err().unwrap(),
            "OPTION_INVALID:limits"
        );
        let book =
            r#"{"sheets":[{"name":"a","columns":[{"key":"a","title":"a"}],"rows":[["1,2"]]}]}"#;
        assert_eq!(
            write(book, r#"{"format":"csv","csv":{"quote":"none"}}"#).unwrap_err(),
            r#"FILE_QUOTE_NEEDED:{"at":{"row":2,"column":1}}"#
        );
    }

    #[test]
    fn walks_through_an_import() {
        let text = "주문 번호,수량\r\n0012,\"1,200\"\r\n0013,가\r\n";
        let mut file = open("주문.csv", text.as_bytes().to_vec(), "").unwrap();
        let read_text = read(&mut file, "").unwrap();
        let found = value(&read_text);
        assert_eq!(found["headers"], json!(["주문 번호", "수량"]));
        assert_eq!(found["rowCount"], 2);
        assert_eq!(
            found["preview"][0]["cells"][0],
            json!({"type": "text", "value": "0012"})
        );

        let targets =
            json!([{"key": "code", "title": "주문 번호"}, {"key": "qty", "title": "수량"}]);
        let found = value(&suggest(&file, &targets.to_string()).unwrap());
        assert_eq!(
            found[0],
            json!({"header": "주문 번호", "index": 0, "target": "code", "match": "exact"})
        );

        let mut check = ImportCheck::new();
        let mapping =
            json!([{"header": 0, "key": "code"}, {"header": 1, "key": "qty"}]).to_string();
        add(&mut check, &file, &mapping).unwrap();
        let plan = json!({
            "rules": [{"key": "code", "identifier": true}, {"key": "qty", "type": "number"}],
            "rowKey": "code", "mode": "upsert",
        });
        let found = value(&convert(&mut check, &plan.to_string()).unwrap());
        assert_eq!((&found["total"], &found["error"]), (&json!(2), &json!(1)));
        assert_eq!(
            found["errors"],
            json!([{"code": "NUMBER_INVALID", "key": "qty", "count": 1}])
        );
        let existing = json!([{"code": "0012", "qty": 3}]).to_string();
        let found = value(&compare(&mut check, &existing, "upsert").unwrap());
        assert_eq!((&found["changed"], &found["error"]), (&json!(1), &json!(1)));
        let found = value(&rows(&check, 0, 10, "changed").unwrap());
        assert_eq!(
            found[0]["cells"]["qty"],
            json!({"value": 1200, "raw": "1,200", "before": 3})
        );
        let found = value(&output(check.check.edit(1, "qty", "5")).unwrap());
        assert_eq!(found["counts"]["new"], 1);
        assert_eq!(
            value(&reflect(&check, "valid").unwrap())[1],
            json!({"index": 1, "state": "new", "key": "0013", "row": {"code": "0013", "qty": 5}})
        );
        assert!(rows(&check, 0, 10, "none").is_err());
        let picked = value(&some(&check, "[1,9,0]").unwrap());
        assert_eq!(
            (&picked[0]["index"], &picked[1]["index"]),
            (&json!(1), &json!(0))
        );
        assert_eq!(picked.as_array().unwrap().len(), 2);
        mark_applied(&mut check, "[0,9]").unwrap();
        assert_eq!(
            value(&reflect(&check, "all").unwrap())
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(some(&check, "[-1]").unwrap_err(), "OPTION_INVALID:indexes");
    }
}
