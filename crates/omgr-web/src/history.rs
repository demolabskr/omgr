//! 작업 이력과 자동 채우기의 연결부.

use omgr_core::ErrorCode;
use omgr_core::history::{History, Step};
use omgr_core::series::{Given, Kind, fill};
use serde_json::Value;
use wasm_bindgen::prelude::*;

use super::{json, parse, throw};

fn read(step: &str) -> Result<Step<Value>, JsValue> {
    parse(step, ErrorCode::ResponseInvalid.into()).map_err(throw)
}

fn write(step: Option<&Step<Value>>) -> Result<Option<String>, JsValue> {
    step.map(json).transpose().map_err(throw)
}

/// 작업은 JSON 문자열로 주고받는다.
#[wasm_bindgen]
pub struct HistoryCore {
    history: History<Value>,
}

#[wasm_bindgen]
impl HistoryCore {
    #[wasm_bindgen(constructor)]
    pub fn new(limit: usize) -> Self {
        Self {
            history: History::new(limit),
        }
    }

    pub fn push(&mut self, step: &str) -> Result<(), JsValue> {
        self.history.push(read(step)?);
        Ok(())
    }

    /// 되돌릴 작업. 꺼내지 않는다.
    pub fn past(&self) -> Result<Option<String>, JsValue> {
        write(self.history.past())
    }

    /// 다시 할 작업. 꺼내지 않는다.
    pub fn future(&self) -> Result<Option<String>, JsValue> {
        write(self.history.future())
    }

    pub fn undo(&mut self) -> Result<Option<String>, JsValue> {
        write(self.history.undo().as_ref())
    }

    pub fn undone(&mut self, step: &str) -> Result<(), JsValue> {
        self.history.undone(read(step)?);
        Ok(())
    }

    pub fn redo(&mut self) -> Result<Option<String>, JsValue> {
        write(self.history.redo().as_ref())
    }

    pub fn redone(&mut self, step: &str) -> Result<(), JsValue> {
        self.history.redone(read(step)?);
        Ok(())
    }

    pub fn rename(&mut self, from: &str, to: &str) {
        self.history.rename(from, to);
    }

    /// 값은 JSON 문자열이다.
    pub fn amend(
        &mut self,
        key: &str,
        column: &str,
        sent: &str,
        saved: &str,
    ) -> Result<(), JsValue> {
        let read = |value| parse::<Value>(value, ErrorCode::ResponseInvalid.into()).map_err(throw);
        self.history.amend(key, column, &read(sent)?, &read(saved)?);
        Ok(())
    }

    #[wasm_bindgen(js_name = keepColumns)]
    pub fn keep_columns(&mut self, columns: Vec<String>) -> bool {
        self.history.keep_columns(&columns.into_iter().collect())
    }

    pub fn clear(&mut self) {
        self.history.clear();
    }

    pub fn next(&self) -> Result<String, JsValue> {
        json(&self.history.next()).map_err(throw)
    }

    pub fn keys(&self) -> Vec<String> {
        self.history.keys().into_iter().cloned().collect()
    }
}

/// 이어지는 값. `{ same: 순번 }`이나 `{ value }`의 배열이다.
#[wasm_bindgen(js_name = fillSeries)]
pub fn fill_series(values: &str, count: usize, kind: &str, back: bool) -> Result<String, JsValue> {
    let invalid = || ErrorCode::ResponseInvalid.into();
    let values: Vec<Given> = parse(values, invalid()).map_err(throw)?;
    let kind: Kind = parse(&format!("\"{kind}\""), invalid()).map_err(throw)?;
    json(&fill(&values, count, kind, back)).map_err(throw)
}
