//! 막대 차트 하나를 Charming으로 그리는 시제품.

use charming::component::{Axis, Grid};
use charming::element::AxisType;
use charming::series::Bar;
use charming::{Chart, Echarts, WasmRenderer};
use wasm_bindgen::prelude::*;

fn chart(names: Vec<String>, values: Vec<f64>) -> Chart {
    Chart::new()
        .grid(Grid::new().left(60).right(10).top(10).bottom(30))
        .x_axis(Axis::new().type_(AxisType::Category).data(names))
        .y_axis(Axis::new().type_(AxisType::Value))
        .series(Bar::new().data(values))
        .animation(false)
}

#[wasm_bindgen]
pub struct Drawn(Echarts);

fn failed(error: charming::EchartsError) -> JsValue {
    JsValue::from_str(&error.to_string())
}

#[wasm_bindgen]
pub fn draw(id: &str, names: Vec<String>, values: Vec<f64>) -> Result<Drawn, JsValue> {
    WasmRenderer::new(640, 320)
        .render(id, &chart(names, values))
        .map(Drawn)
        .map_err(failed)
}

#[wasm_bindgen]
impl Drawn {
    pub fn update(&self, names: Vec<String>, values: Vec<f64>) -> Result<(), JsValue> {
        WasmRenderer::update(&self.0, &chart(names, values)).map_err(failed)
    }
}

/// 차트 옵션으로 바꾸는 데 드는 시간만 재려고 옵션의 길이를 돌려준다.
#[wasm_bindgen]
pub fn convert(names: Vec<String>, values: Vec<f64>) -> Result<usize, JsValue> {
    serde_json::to_string(&chart(names, values)).map(|text| text.len()).map_err(|error| JsValue::from_str(&error.to_string()))
}
