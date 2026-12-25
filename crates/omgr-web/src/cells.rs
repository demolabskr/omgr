//! 셀 이동과 범위 선택의 연결부.

use omgr_core::cells::{Cell, Cells, Move};
use serde::Serialize;
use wasm_bindgen::prelude::*;

use super::{json, throw};

#[wasm_bindgen]
#[derive(Default)]
pub struct CellCore {
    cells: Cells,
}

fn movement(name: &str) -> Option<Move> {
    Some(match name {
        "Up" => Move::Up,
        "Down" => Move::Down,
        "Left" => Move::Left,
        "Right" => Move::Right,
        "Next" => Move::Next,
        "Previous" => Move::Previous,
        "RowStart" => Move::RowStart,
        "RowEnd" => Move::RowEnd,
        "First" => Move::First,
        "Last" => Move::Last,
        "PageUp" => Move::PageUp,
        "PageDown" => Move::PageDown,
        "EdgeUp" => Move::EdgeUp,
        "EdgeDown" => Move::EdgeDown,
        "EdgeLeft" => Move::EdgeLeft,
        "EdgeRight" => Move::EdgeRight,
        _ => return None,
    })
}

#[wasm_bindgen]
impl CellCore {
    #[wasm_bindgen(constructor)]
    pub fn new() -> CellCore {
        Self::default()
    }

    pub fn resize(&mut self, rows: u32, columns: u32) {
        self.cells.resize(rows, columns);
    }

    #[wasm_bindgen(js_name = insertRows)]
    pub fn insert_rows(&mut self, at: u32, count: u32) {
        self.cells.insert_rows(at, count);
    }

    /// 복사할 때 만들 칸 수.
    #[wasm_bindgen(js_name = copySize)]
    pub fn copy_size(&self) -> f64 {
        self.cells.copy_size() as f64
    }

    pub fn focus(&mut self, row: u32, column: u32) {
        self.cells.focus(Cell { row, column });
    }

    pub fn extend(&mut self, row: u32, column: u32) {
        self.cells.extend(Cell { row, column });
    }

    pub fn add(&mut self, row: u32, column: u32) {
        self.cells.add(Cell { row, column });
    }

    /// `empty`는 움직이는 방향의 한 줄에서 값이 없는 순번을 작은 것부터 늘어놓은 것이다. 경계로 가는 이동에만 쓴다.
    pub fn step(&mut self, to: &str, extend: bool, page: u32, empty: &[u32]) -> bool {
        let Some(to) = movement(to) else {
            return false;
        };
        self.cells.step(to, extend, page, empty)
    }

    #[wasm_bindgen(js_name = selectRows)]
    pub fn select_rows(&mut self, from: u32, to: u32, add: bool) {
        self.cells.select_rows(from, to, add);
    }

    #[wasm_bindgen(js_name = selectColumns)]
    pub fn select_columns(&mut self, from: u32, to: u32, add: bool) {
        self.cells.select_columns(from, to, add);
    }

    #[wasm_bindgen(js_name = selectAll)]
    pub fn select_all(&mut self) {
        self.cells.select_all();
    }

    pub fn clear(&mut self) -> bool {
        self.cells.clear()
    }

    pub fn snapshot(&self) -> Result<String, JsValue> {
        #[derive(Serialize)]
        struct Snapshot<'a> {
            current: Option<Cell>,
            areas: &'a [omgr_core::cells::Area],
            count: u64,
        }
        json(&Snapshot {
            current: self.cells.current(),
            areas: self.cells.areas(),
            count: self.cells.count(),
        })
        .map_err(throw)
    }

    /// 고른 셀이 없으면 JSON `null`이다.
    #[wasm_bindgen(js_name = copyGrid)]
    pub fn copy_grid(&self) -> Result<String, JsValue> {
        json(&self.cells.copy_grid()).map_err(throw)
    }
}
