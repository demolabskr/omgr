//! 그릴 범위와 고정 영역 계산의 연결부. 스크롤할 때마다 부르므로 숫자는 JSON을 거치지 않는다.

use omgr_core::Error;
use omgr_core::pins::{PinItem, PinLimit, fit};
use omgr_core::viewport::{Anchor, Viewport};
use wasm_bindgen::prelude::*;

use super::{json, parse, throw};

#[wasm_bindgen]
pub struct ViewportCore {
    viewport: Viewport,
}

#[wasm_bindgen]
impl ViewportCore {
    #[wasm_bindgen(constructor)]
    pub fn new(row_height: f64) -> ViewportCore {
        Self {
            viewport: Viewport::new(row_height),
        }
    }

    pub fn reset(&mut self, rows: u32, row_height: f64) {
        self.viewport.reset(rows, row_height);
    }

    #[wasm_bindgen(js_name = setRows)]
    pub fn set_rows(&mut self, rows: u32) {
        self.viewport.set_rows(rows);
    }

    #[wasm_bindgen(js_name = forgetFrom)]
    pub fn forget_from(&mut self, row: u32) {
        self.viewport.forget_from(row);
    }

    #[wasm_bindgen(js_name = setHeight)]
    pub fn set_height(&mut self, row: u32, height: f64) {
        self.viewport.set_height(row, height);
    }

    #[wasm_bindgen(js_name = rowHeight)]
    pub fn row_height(&self, row: u32) -> f64 {
        self.viewport.row_height(row)
    }

    pub fn height(&self) -> f64 {
        self.viewport.height()
    }

    /// `[첫 행, 끝 행 다음, 위 여백, 아래 여백, 막대 위치]`
    pub fn window(&mut self, scroll: f64, view: f64) -> Vec<f64> {
        let window = self.viewport.window(scroll, view);
        vec![
            f64::from(window.first),
            f64::from(window.end),
            window.top,
            window.bottom,
            window.scroll,
        ]
    }

    pub fn reveal(&mut self, row: u32, scroll: f64, view: f64) -> f64 {
        self.viewport.reveal(row, scroll, view)
    }

    /// `[맨 위의 행, 그 행에서 가려진 높이]`
    pub fn anchor(&self, scroll: f64) -> Vec<f64> {
        let anchor = self.viewport.anchor(scroll);
        vec![f64::from(anchor.row), anchor.offset]
    }

    pub fn restore(&mut self, row: u32, offset: f64, view: f64) -> f64 {
        self.viewport.restore(Anchor { row, offset }, view)
    }
}

/// 고정한 행 가운데 보일 것을 정한다. `{ room, shown, size, over }`를 돌려준다.
#[wasm_bindgen(js_name = fitPins)]
pub fn fit_pins(items: &str, total: f64, limit: &str) -> Result<String, JsValue> {
    let invalid = || Error::option("pinLimits");
    let items: Vec<PinItem> = parse(items, invalid()).map_err(throw)?;
    let limit: PinLimit = parse(limit, invalid()).map_err(throw)?;
    json(&fit(&items, total, &limit)).map_err(throw)
}
