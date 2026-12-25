//! omgr-core와 웹 화면을 잇는다.
//!
//! 입력과 출력은 JSON 문자열이고 실패는 오류 코드 문자열이다.
//! 해석에 실패한 입력의 내용은 오류에 담지 않는다.

mod cells;
mod columns;
mod edits;
mod formats;
mod history;
mod jobs;
mod mask;
mod table;
mod tree;
mod viewport;

use omgr_core::{
    Condition, Config, Direction, Error, ErrorCode, ExportChoice, Grid, JobResponse, Outcome,
    PageResponse, PermissionsUpdate, PrepareResponse, PrintChoice, RowKey, SavedState, Sort,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use wasm_bindgen::prelude::*;

/// 표 하나. 연결부는 값 변환만 한다.
#[wasm_bindgen]
pub struct GridCore {
    grid: Grid,
}

#[wasm_bindgen]
impl GridCore {
    #[wasm_bindgen(constructor)]
    pub fn new(config: &str) -> Result<GridCore, JsValue> {
        create(config).map(|grid| Self { grid }).map_err(throw)
    }

    /// 저장해 둔 정렬이나 표시 개수를 처음 값으로 바꿨으면 참이다.
    pub fn restore(&mut self, state: &str) -> Result<bool, JsValue> {
        restore(&mut self.grid, state).map_err(throw)
    }

    /// 저장한 보기의 조건을 적용한다.
    #[wasm_bindgen(js_name = applyView)]
    pub fn apply_view(&mut self, state: &str) -> Result<(), JsValue> {
        let state = parse(state, Error::option("view")).map_err(throw)?;
        self.grid.apply_view(state);
        Ok(())
    }

    #[wasm_bindgen(js_name = beginLoad)]
    pub fn begin_load(&mut self) -> Result<String, JsValue> {
        output(self.grid.begin_load()).map_err(throw)
    }

    #[wasm_bindgen(js_name = acceptPage)]
    pub fn accept_page(&mut self, request_id: f64, result: &str) -> String {
        accept_page(&mut self.grid, request_id, result)
            .as_str()
            .to_owned()
    }

    #[wasm_bindgen(js_name = failPage)]
    pub fn fail_page(
        &mut self,
        request_id: f64,
        code: &str,
        columns: Option<Vec<String>>,
        permissions: Option<String>,
    ) -> String {
        let code = ErrorCode::from_code(code);
        let columns: Option<Vec<omgr_core::ColumnKey>> =
            columns.map(|keys| keys.into_iter().map(omgr_core::ColumnKey).collect());
        // 읽지 못한 권한은 받지 않은 것으로 본다. 어차피 실패한 조회다.
        let permissions = permissions.and_then(|text| serde_json::from_str(&text).ok());
        number(request_id)
            .map_or(Outcome::Stale, |id| {
                self.grid
                    .fail_page(id, code, columns.as_deref(), permissions)
            })
            .as_str()
            .to_owned()
    }

    /// 화면에 놓은 열의 순서와 숨긴 열. 둘 다 키 배열이다.
    #[wasm_bindgen(js_name = arrangeColumns)]
    pub fn arrange_columns(&mut self, order: &str, hidden: &str) -> Result<(), JsValue> {
        let invalid = || omgr_core::Error::option("columns");
        let order = parse(order, invalid()).map_err(throw)?;
        let hidden = parse(hidden, invalid()).map_err(throw)?;
        self.grid.arrange_columns(order, hidden);
        Ok(())
    }

    #[wasm_bindgen(js_name = setSearch)]
    pub fn set_search(&mut self, text: &str) -> bool {
        self.grid.set_search(text)
    }

    #[wasm_bindgen(js_name = setFilter)]
    pub fn set_filter(&mut self, key: &str, value: Option<String>) -> Result<bool, JsValue> {
        self.grid.set_filter(key, value.as_deref()).map_err(thrown)
    }

    /// 상위 표처럼 화면 밖에서 정하는 필터.
    #[wasm_bindgen(js_name = setOuter)]
    pub fn set_outer(&mut self, key: &str, value: Option<String>) -> Result<bool, JsValue> {
        self.grid.set_outer(key, value.as_deref()).map_err(thrown)
    }

    #[wasm_bindgen(js_name = resetQuery)]
    pub fn reset_query(&mut self) -> bool {
        self.grid.reset_query()
    }

    #[wasm_bindgen(js_name = setSort)]
    pub fn set_sort(
        &mut self,
        key: &str,
        direction: Option<String>,
        add: bool,
    ) -> Result<bool, JsValue> {
        set_sort(&mut self.grid, key, direction.as_deref(), add).map_err(throw)
    }

    #[wasm_bindgen(js_name = setSorts)]
    pub fn set_sorts(&mut self, sort: &str) -> Result<bool, JsValue> {
        set_sorts(&mut self.grid, sort).map_err(throw)
    }

    /// JSON `null`이면 조건을 지운다.
    #[wasm_bindgen(js_name = setCondition)]
    pub fn set_condition(&mut self, condition: &str) -> Result<bool, JsValue> {
        set_condition(&mut self.grid, condition).map_err(throw)
    }

    /// 사용자의 조건과 따로 덧붙인 조건. JSON `null`이면 푼다.
    #[wasm_bindgen(js_name = setFocus)]
    pub fn set_focus(&mut self, focus: &str) -> Result<bool, JsValue> {
        parse(focus, ErrorCode::QueryInvalid.into())
            .and_then(|focus| {
                self.grid
                    .set_focus(focus)
                    .map_err(|error| error.to_string())
            })
            .map_err(throw)
    }

    #[wasm_bindgen(js_name = removeCondition)]
    pub fn remove_condition(&mut self, path: &[u32]) -> Result<bool, JsValue> {
        let path: Vec<usize> = path.iter().map(|index| *index as usize).collect();
        self.grid.remove_condition(&path).map_err(thrown)
    }

    #[wasm_bindgen(js_name = setPage)]
    pub fn set_page(&mut self, page: f64) -> Result<bool, JsValue> {
        let page = number(page).ok_or_else(|| thrown(ErrorCode::QueryInvalid.into()))?;
        self.grid.set_page(page).map_err(thrown)
    }

    #[wasm_bindgen(js_name = setPageSize)]
    pub fn set_page_size(&mut self, page_size: f64) -> Result<bool, JsValue> {
        let size = number(page_size).ok_or_else(|| thrown(ErrorCode::QueryInvalid.into()))?;
        self.grid.set_page_size(size).map_err(thrown)
    }

    #[wasm_bindgen(js_name = toggleRow)]
    pub fn toggle_row(&mut self, key: &str) -> Result<(), JsValue> {
        self.grid.toggle_row(key).map_err(thrown)
    }

    #[wasm_bindgen(js_name = togglePage)]
    pub fn toggle_page(&mut self, selected: bool) -> Result<(), JsValue> {
        self.grid.toggle_page(selected).map_err(thrown)
    }

    /// 화면에 받은 여러 행을 고르거나 해제한다.
    #[wasm_bindgen(js_name = selectRows)]
    pub fn select_rows(&mut self, keys: Vec<String>, selected: bool) -> Result<(), JsValue> {
        self.grid
            .select_rows(&row_keys(keys), selected)
            .map_err(thrown)
    }

    /// 받지 않은 하위 행까지 고르거나 해제한다.
    #[wasm_bindgen(js_name = selectKnown)]
    pub fn select_known(&mut self, keys: Vec<String>, selected: bool) -> Result<(), JsValue> {
        self.grid
            .select_known(&row_keys(keys), selected)
            .map_err(thrown)
    }

    /// 키마다 골랐으면 1이다.
    pub fn selected(&self, keys: Vec<String>) -> Vec<u8> {
        row_keys(keys)
            .iter()
            .map(|key| u8::from(self.grid.is_selected(key)))
            .collect()
    }

    #[wasm_bindgen(js_name = beginBlock)]
    pub fn begin_block(&mut self, block: u32) -> Result<String, JsValue> {
        output(self.grid.begin_block(block)).map_err(throw)
    }

    #[wasm_bindgen(js_name = acceptBlock)]
    pub fn accept_block(&mut self, request_id: f64, result: &str) -> String {
        accept_block(&mut self.grid, request_id, result).to_owned()
    }

    #[wasm_bindgen(js_name = failBlock)]
    pub fn fail_block(&mut self, request_id: f64, code: &str) -> String {
        let code = ErrorCode::from_code(code);
        number(request_id)
            .map_or(Outcome::Stale, |id| self.grid.fail_block(id, code))
            .as_str()
            .to_owned()
    }

    /// 그 구간을 요청할 때 보낼 커서. 첫 구간이거나 모르면 없다.
    #[wasm_bindgen(js_name = cursorOf)]
    pub fn cursor_of(&self, block: u32) -> Option<String> {
        self.grid.cursor_of(block)
    }

    #[wasm_bindgen(js_name = forgetBlock)]
    pub fn forget_block(&mut self, block: u32) {
        self.grid.forget_block(block);
    }

    #[wasm_bindgen(js_name = setPinned)]
    pub fn set_pinned(&mut self, keys: Vec<String>) {
        self.grid.set_pinned(row_keys(keys));
    }

    #[wasm_bindgen(js_name = selectAll)]
    pub fn select_all(&mut self) -> Result<(), JsValue> {
        self.grid.select_all().map_err(thrown)
    }

    #[wasm_bindgen(js_name = clearSelection)]
    pub fn clear_selection(&mut self) {
        self.grid.clear_selection();
    }

    #[wasm_bindgen(js_name = beginVerify)]
    pub fn begin_verify(&mut self) -> Result<String, JsValue> {
        // 확인할 것이 없으면 JSON `null`이다.
        json(&self.grid.begin_verify()).map_err(throw)
    }

    #[wasm_bindgen(js_name = acceptVerified)]
    pub fn accept_verified(&mut self, request_id: f64, keys: &str) -> String {
        accept_verified(&mut self.grid, request_id, keys)
            .as_str()
            .to_owned()
    }

    #[wasm_bindgen(js_name = failVerify)]
    pub fn fail_verify(&mut self, request_id: f64) -> String {
        number(request_id)
            .map_or(Outcome::Stale, |id| self.grid.fail_verify(id))
            .as_str()
            .to_owned()
    }

    #[wasm_bindgen(js_name = setPermissions)]
    pub fn set_permissions(&mut self, permissions: &str) -> Result<bool, JsValue> {
        set_permissions(&mut self.grid, permissions).map_err(throw)
    }

    pub fn revoke(&mut self, code: &str) {
        self.grid.revoke(ErrorCode::from_code(code));
    }

    #[wasm_bindgen(js_name = restoreAccess)]
    pub fn restore_access(&mut self) {
        self.grid.restore_access();
    }

    pub fn release(&mut self) {
        self.grid.release();
    }

    #[wasm_bindgen(js_name = takeNotice)]
    pub fn take_notice(&mut self) -> Option<String> {
        self.grid
            .take_notice()
            .map(|notice| notice.as_str().to_owned())
    }

    pub fn state(&self) -> Result<String, JsValue> {
        json(&self.grid.state()).map_err(throw)
    }

    pub fn snapshot(&self) -> Result<String, JsValue> {
        json(&self.grid.snapshot()).map_err(throw)
    }

    #[wasm_bindgen(js_name = exportOpen)]
    pub fn export_open(&mut self) -> Result<(), JsValue> {
        self.grid.export_open().map_err(thrown)
    }

    #[wasm_bindgen(js_name = exportClose)]
    pub fn export_close(&mut self) {
        self.grid.export_close();
    }

    #[wasm_bindgen(js_name = exportChoose)]
    pub fn export_choose(&mut self, choice: &str) -> Result<(), JsValue> {
        export_choose(&mut self.grid, choice).map_err(throw)
    }

    #[wasm_bindgen(js_name = printRequest)]
    pub fn print_request(&self, choice: &str) -> Result<String, JsValue> {
        print_request(&self.grid, choice).map_err(throw)
    }

    #[wasm_bindgen(js_name = exportPrepare)]
    pub fn export_prepare(&mut self) -> Result<String, JsValue> {
        output(self.grid.export_prepare()).map_err(throw)
    }

    #[wasm_bindgen(js_name = exportPrepared)]
    pub fn export_prepared(&mut self, token: f64, response: &str) -> String {
        export_prepared(&mut self.grid, token, response)
            .as_str()
            .to_owned()
    }

    #[wasm_bindgen(js_name = exportConfirm)]
    pub fn export_confirm(
        &mut self,
        request_key: &str,
        approval: Option<String>,
    ) -> Result<String, JsValue> {
        output(self.grid.export_confirm(request_key, approval.as_deref())).map_err(throw)
    }

    #[wasm_bindgen(js_name = exportJob)]
    pub fn export_job(&mut self, token: f64, job: &str) -> String {
        export_job(&mut self.grid, token, job).as_str().to_owned()
    }

    #[wasm_bindgen(js_name = exportPoll)]
    pub fn export_poll(&mut self) -> Result<String, JsValue> {
        output(self.grid.export_poll()).map_err(throw)
    }

    #[wasm_bindgen(js_name = exportDownload)]
    pub fn export_download(&mut self) -> Result<String, JsValue> {
        output(self.grid.export_download()).map_err(throw)
    }

    #[wasm_bindgen(js_name = exportDownloaded)]
    pub fn export_downloaded(&mut self, token: f64) -> String {
        number(token)
            .map_or(Outcome::Stale, |token| self.grid.export_downloaded(token))
            .as_str()
            .to_owned()
    }

    #[wasm_bindgen(js_name = exportFail)]
    pub fn export_fail(&mut self, token: f64, code: &str) -> String {
        let code = ErrorCode::from_code(code);
        number(token)
            .map_or(Outcome::Stale, |token| self.grid.export_fail(token, code))
            .as_str()
            .to_owned()
    }

    #[wasm_bindgen(js_name = exportRetry)]
    pub fn export_retry(&mut self, request_key: Option<String>) -> Result<String, JsValue> {
        output(self.grid.export_retry(request_key.as_deref())).map_err(throw)
    }
}

// 아래 함수는 JsValue를 만들지 않아 네이티브에서 시험할 수 있다.

fn throw(code: String) -> JsValue {
    JsValue::from_str(&code)
}

fn thrown(error: Error) -> JsValue {
    throw(error.to_string())
}

/// JavaScript number 가운데 u32 정수만 받는다. 잘라 내거나 되감지 않는다.
fn number(value: f64) -> Option<u32> {
    (value.fract() == 0.0 && (0.0..=f64::from(u32::MAX)).contains(&value)).then_some(value as u32)
}

fn json(value: &impl Serialize) -> Result<String, String> {
    serde_json::to_string(value).map_err(|_| ErrorCode::ResponseInvalid.as_str().to_owned())
}

fn output(result: Result<impl Serialize, Error>) -> Result<String, String> {
    json(&result.map_err(|error| error.to_string())?)
}

fn parse<T: DeserializeOwned>(input: &str, error: Error) -> Result<T, String> {
    serde_json::from_str(input).map_err(|_| error.to_string())
}

fn create(config: &str) -> Result<Grid, String> {
    let config: Config = parse(config, Error::option("config"))?;
    Grid::new(config).map_err(|error| error.to_string())
}

fn restore(grid: &mut Grid, state: &str) -> Result<bool, String> {
    let state: SavedState = parse(state, Error::option("initialState"))?;
    grid.restore(state).map_err(|error| error.to_string())
}

/// 문자열이 아닌 행 키를 `None`으로 바꿔 행 키 오류로 판정하게 한다.
fn page_response(grid: &Grid, input: &str) -> Option<PageResponse> {
    #[derive(Deserialize)]
    struct Keys {
        keys: Vec<Value>,
    }
    let mut value: Value = serde_json::from_str(input).ok()?;
    let Keys { keys } = Keys::deserialize(&value).ok()?;
    let keys = keys
        .into_iter()
        .map(|key| match key {
            Value::String(key) => Value::String(key),
            _ => Value::Null,
        })
        .collect();
    value
        .as_object_mut()?
        .insert("keys".into(), Value::Array(keys));
    let response: PageResponse = serde_json::from_value(value).ok()?;
    (response.total.is_some() || grid.is_by_cursor()).then_some(response)
}

fn accept_page(grid: &mut Grid, request_id: f64, result: &str) -> Outcome {
    let Some(id) = number(request_id) else {
        return Outcome::Stale;
    };
    match page_response(grid, result) {
        Some(response) => grid.accept_page(id, response),
        None => grid.reject_page(id),
    }
}

/// 읽을 수 없는 응답은 그 구간만 비워 두고 `"invalid"`로 알린다.
fn accept_block(grid: &mut Grid, request_id: f64, result: &str) -> &'static str {
    let Some(id) = number(request_id) else {
        return Outcome::Stale.as_str();
    };
    match page_response(grid, result) {
        Some(response) => grid.accept_block(id, response).as_str(),
        None => match grid.fail_block(id, ErrorCode::ResponseInvalid) {
            Outcome::Applied => "invalid",
            other => other.as_str(),
        },
    }
}

fn row_keys(keys: Vec<String>) -> Vec<RowKey> {
    keys.into_iter().map(RowKey).collect()
}

fn set_sort(
    grid: &mut Grid,
    key: &str,
    direction: Option<&str>,
    add: bool,
) -> Result<bool, String> {
    let direction = match direction {
        None => None,
        Some("asc") => Some(Direction::Asc),
        Some("desc") => Some(Direction::Desc),
        Some(_) => return Err(ErrorCode::QueryInvalid.as_str().to_owned()),
    };
    grid.set_sort(key, direction, add)
        .map_err(|error| error.to_string())
}

fn set_sorts(grid: &mut Grid, sort: &str) -> Result<bool, String> {
    let sort: Vec<Sort> = parse(sort, ErrorCode::QueryInvalid.into())?;
    grid.set_sorts(sort).map_err(|error| error.to_string())
}

fn set_condition(grid: &mut Grid, condition: &str) -> Result<bool, String> {
    let condition: Option<Condition> = parse(condition, ErrorCode::QueryInvalid.into())?;
    grid.set_condition(condition)
        .map_err(|error| error.to_string())
}

fn accept_verified(grid: &mut Grid, request_id: f64, keys: &str) -> Outcome {
    let Some(id) = number(request_id) else {
        return Outcome::Stale;
    };
    match serde_json::from_str::<Vec<RowKey>>(keys) {
        Ok(keys) => grid.accept_verified(id, &keys),
        // 읽을 수 없으면 확인에 실패한 것으로 본다.
        Err(_) => grid.fail_verify(id),
    }
}

fn set_permissions(grid: &mut Grid, permissions: &str) -> Result<bool, String> {
    let update: PermissionsUpdate = parse(permissions, Error::option("permissions"))?;
    Ok(grid.set_permissions(update))
}

fn export_choose(grid: &mut Grid, choice: &str) -> Result<(), String> {
    let choice: ExportChoice = parse(choice, Error::option("choice"))?;
    grid.export_choose(choice)
        .map_err(|error| error.to_string())
}

fn print_request(grid: &Grid, choice: &str) -> Result<String, String> {
    let choice: PrintChoice = parse(choice, Error::option("choice"))?;
    output(grid.print_request(choice))
}

fn export_prepared(grid: &mut Grid, token: f64, response: &str) -> Outcome {
    let Some(token) = number(token) else {
        return Outcome::Stale;
    };
    match serde_json::from_str::<PrepareResponse>(response) {
        Ok(response) => grid.export_prepared(token, response),
        Err(_) => grid.export_fail(token, ErrorCode::ResponseInvalid),
    }
}

fn export_job(grid: &mut Grid, token: f64, job: &str) -> Outcome {
    let Some(token) = number(token) else {
        return Outcome::Stale;
    };
    match serde_json::from_str::<JobResponse>(job) {
        Ok(job) => grid.export_job(token, job),
        Err(_) => grid.export_fail(token, ErrorCode::ResponseInvalid),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONFIG: &str = r#"{"columns":[{"key":"code","sortable":true}],"exportConnected":true}"#;
    const PAGE: &str = r#"{"keys":["a"],"total":1,"page":1,"pageSize":30,"resultId":"r","columns":null,"permissions":null}"#;

    fn value(text: &str) -> Value {
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn boundary_json_shapes() {
        let mut grid = create(CONFIG).unwrap();
        let request = value(&output(grid.begin_load()).unwrap());
        assert_eq!(request["requestId"], 1);
        assert_eq!(request["pageSize"], 30);
        assert_eq!(accept_page(&mut grid, 1.0, PAGE), Outcome::Applied);
        let snapshot = value(&json(&grid.snapshot()).unwrap());
        assert_eq!(snapshot["status"], "ready");
        assert_eq!(snapshot["pageSelection"], "none");
        assert_eq!(snapshot["pageCount"], 1);
        assert_eq!(snapshot["export"]["stage"], "closed");
        assert_eq!(snapshot["export"]["countDiffers"], false);
        assert_eq!(
            value(&json(&grid.state()).unwrap())["selection"],
            value(r#"{"all":false,"keys":[]}"#)
        );
        assert_eq!(json(&grid.begin_verify()).unwrap(), "null");

        grid.export_open().unwrap();
        let ticket = value(&output(grid.export_prepare()).unwrap());
        assert_eq!(ticket["request"]["resultId"], "r");
        assert_eq!(ticket["request"]["keys"], Value::Null);
        let token = ticket["token"].as_f64().unwrap();
        let prepared = r#"{"confirmationId":"c","count":1,"columns":["code"]}"#;
        assert_eq!(
            export_prepared(&mut grid, token, prepared),
            Outcome::Applied
        );
        let start = value(&output(grid.export_confirm("k", None)).unwrap());
        assert_eq!(
            start["request"],
            value(r#"{"requestKey":"k","confirmationId":"c"}"#)
        );
    }

    #[test]
    fn bad_input_never_leaks_values() {
        let error = create(r#"{"columns":"secret"}"#).err().unwrap();
        assert_eq!(error, "OPTION_INVALID:config");

        let mut grid = create(CONFIG).unwrap();
        grid.begin_load().unwrap();
        assert_eq!(accept_page(&mut grid, 1.5, PAGE), Outcome::Stale);
        assert_eq!(accept_page(&mut grid, 2.0, "secret"), Outcome::Stale);
        assert_eq!(accept_page(&mut grid, 1.0, "secret"), Outcome::Applied);
        assert_eq!(
            value(&json(&grid.snapshot()).unwrap())["error"],
            "RESPONSE_INVALID"
        );

        grid.begin_load().unwrap();
        let numeric = PAGE.replace(r#"["a"]"#, "[7]");
        assert_eq!(accept_page(&mut grid, 2.0, &numeric), Outcome::Applied);
        assert_eq!(
            value(&json(&grid.snapshot()).unwrap())["status"],
            "invalidKeys"
        );
        assert_eq!(
            set_sort(&mut grid, "code", Some("up"), false).unwrap_err(),
            "QUERY_INVALID"
        );
    }

    #[test]
    fn numbers_are_not_truncated_or_wrapped() {
        for (input, expected) in [
            (0.0, Some(0)),
            (f64::from(u32::MAX), Some(u32::MAX)),
            (f64::from(u32::MAX) + 1.0, None),
            (-1.0, None),
            (1.5, None),
            (f64::NAN, None),
        ] {
            assert_eq!(number(input), expected);
        }
    }
}
