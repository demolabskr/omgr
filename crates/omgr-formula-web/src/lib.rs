//! omgr-formula를 브라우저와 잇는다.
//!
//! 입력과 출력은 JSON 문자열이다. 행과 열은 키로, 글자의 자리는 UTF-16으로 적는다.
//! 읽을 수 없는 수식은 던지지 않고 `{ problem }`으로 돌려준다. 모양이 틀린 입력만 `FORMULA_INPUT`을 던진다.

mod desk;
mod wire;

use wasm_bindgen::prelude::*;

use crate::desk::Desk;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = performance)]
    fn now() -> f64;
}

/// 표 하나의 수식.
#[wasm_bindgen]
pub struct FormulaSheet {
    desk: Desk,
}

type Answer<T> = Result<T, String>;

#[wasm_bindgen]
impl FormulaSheet {
    #[wasm_bindgen(constructor)]
    pub fn new(settings: &str) -> Answer<FormulaSheet> {
        Ok(Self {
            desk: Desk::new(settings, Box::new(now))?,
        })
    }

    /// 열을 화면의 왼쪽부터 정한다. 읽을 수 없는 계산 열의 목록을 돌려준다.
    #[wasm_bindgen(js_name = setColumns)]
    pub fn set_columns(&mut self, columns: &str) -> Answer<String> {
        self.desk.set_columns(columns)
    }

    /// 이름을 지정한 범위. 대상을 찾지 못한 이름을 돌려준다.
    #[wasm_bindgen(js_name = setNames)]
    pub fn set_names(&mut self, names: &str) -> Answer<String> {
        self.desk.set_names(names)
    }

    /// 다른 표의 지금 값 `{ columns: [{ key, title, values }] }`이나 `{ error }`. 빈 글자면 뗀다.
    #[wasm_bindgen(js_name = setLink)]
    pub fn set_link(&mut self, name: &str, link: &str) -> Answer<()> {
        self.desk.set_link(name, link)
    }

    /// 수식이 읽는 다른 표의 이름
    #[wasm_bindgen(js_name = linkedNames)]
    pub fn linked_names(&self) -> String {
        self.desk.linked_names()
    }

    /// 행의 키와 열마다의 값, 셀 수식 `[행 순번, 열, 글자, 참조 대상]`을 넣는다.
    pub fn load(&mut self, keys: &str, columns: &str, values: &str, formulas: &str) -> Answer<()> {
        self.desk.load(keys, columns, values, formulas)
    }

    #[wasm_bindgen(js_name = setComplete)]
    pub fn set_complete(&mut self, complete: bool) {
        self.desk.sheet.set_complete(complete);
        if complete {
            self.desk.sheet.drop_unread();
        }
    }

    /// 화면의 위부터 적은 행과 0부터 센 행 번호.
    #[wasm_bindgen(js_name = numberRows)]
    pub fn number_rows(&mut self, keys: &str, numbers: &[u32]) -> Answer<()> {
        self.desk.number_rows(keys, numbers)
    }

    #[wasm_bindgen(js_name = orderColumns)]
    pub fn order_columns(&mut self, keys: &str) -> Answer<()> {
        self.desk.order_columns(keys)
    }

    /// 볼 수 없는 열과 셀 `[행 키, 열 키]`
    pub fn deny(&mut self, columns: &str, cells: &str) -> Answer<()> {
        self.desk.deny(columns, cells)
    }

    /// 확정된 변경을 넣는다. 읽을 수 없는 수식은 셀에 오류로 보인다.
    pub fn apply(&mut self, edits: &str) -> Answer<()> {
        self.desk.apply(edits)
    }

    /// 새 행을 넣고 참조가 넓어진 셀 `[행 키, 열 키]`를 돌려준다.
    #[wasm_bindgen(js_name = insertRow)]
    pub fn insert_row(&mut self, key: &str, place: &str) -> Answer<String> {
        self.desk.insert_row(key, place)
    }

    #[wasm_bindgen(js_name = removeRows)]
    pub fn remove_rows(&mut self, keys: &str) -> Answer<()> {
        self.desk.remove_rows(keys)
    }

    /// 다시 계산해야 하는 셀 `[행 키, 열 키]`
    pub fn pending(&mut self) -> String {
        self.desk.pending()
    }

    pub fn invalidate(&mut self) {
        self.desk.sheet.invalidate();
    }

    /// 바뀐 셀에 기대는 수식을 계산하고 결과를 돌려준다.
    pub fn recalculate(&mut self) -> String {
        self.desk.recalculate()
    }

    /// 셀 `[행 키, 열 키]`만 계산하고 나머지는 다시 계산해야 하는 셀로 남긴다.
    #[wasm_bindgen(js_name = recalculateOnly)]
    pub fn recalculate_only(&mut self, cells: &str) -> Answer<String> {
        self.desk.recalculate_only(cells)
    }

    /// `[복사한 행, 새 행, 자리]`마다 새 행에 둘 수식 `[순번, 열, 글자, 참조 대상]`
    pub fn carry(&mut self, rows: &str) -> Answer<String> {
        self.desk.carry(rows)
    }

    /// 변경을 넣어 본 결과. 표의 값은 그대로다. `own`이면 새로 적은 수식만 계산한다.
    pub fn preview(&mut self, edits: &str, own: bool) -> Answer<String> {
        self.desk.preview(edits, own)
    }

    /// 그 행들에서 수식이 정하는 셀의 지금 결과 `[행, 열, 값, 근사여부]`. 다시 계산해야 하는 셀은 뺀다.
    pub fn results(&self, keys: &str) -> Answer<String> {
        self.desk.results(keys)
    }

    /// `row` 행을 가리키던 주소를 «이 행의 열»로 바꿔 적는다.
    #[wasm_bindgen(js_name = onOwnRow)]
    pub fn on_own_row(&mut self, text: &str, refs: Option<String>, row: &str) -> Answer<String> {
        self.desk.on_own_row(text, refs.as_deref(), row)
    }

    /// 셀에 둔 수식의 지금 글자와 참조 대상
    pub fn describe(&self, row: &str, column: &str) -> Option<String> {
        self.desk.describe(row, column)
    }

    /// 수식을 지금 자리의 글자와 참조 대상으로 고쳐 적는다.
    pub fn express(
        &mut self,
        text: &str,
        refs: Option<String>,
        row: Option<String>,
    ) -> Answer<String> {
        self.desk.express(text, refs.as_deref(), row.as_deref())
    }

    /// 수식을 옮겨 적는다. 고정하지 않은 주소만 바뀐다.
    pub fn shift(
        &mut self,
        text: &str,
        refs: Option<String>,
        rows: i32,
        columns: i32,
    ) -> Answer<String> {
        self.desk.shift(text, refs.as_deref(), rows, columns)
    }

    /// 적고 있는 글자의 조각, 참조, 오류와 커서 자리의 함수를 돌려준다. `drawn`은 화면에 그려 둔 행의 키다.
    pub fn inspect(
        &mut self,
        text: &str,
        caret: u32,
        row: Option<String>,
        drawn: &str,
    ) -> Answer<String> {
        self.desk.inspect(text, caret, row.as_deref(), drawn)
    }

    /// `B2`처럼 적은 셀의 주소
    pub fn address(&self, row: &str, column: &str) -> Option<String> {
        self.desk.address(row, column)
    }

    /// 쓸 수 있는 함수와 인수
    pub fn functions(&self) -> String {
        self.desk.functions()
    }
}

/// 0부터 센 열의 글자
#[wasm_bindgen(js_name = columnLetters)]
#[must_use]
pub fn column_letters(index: u32) -> String {
    omgr_formula::column_letters(index as usize)
}
