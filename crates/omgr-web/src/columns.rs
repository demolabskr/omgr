//! 열 배치 계산의 연결부.

use std::collections::BTreeMap;

use omgr_core::Error;
use omgr_core::columns::{ColumnSpec, Group, Item, Layout, PinSpace, Side, State};
use serde::de::DeserializeOwned;
use wasm_bindgen::prelude::*;

use super::{json, parse, throw, thrown};

#[wasm_bindgen]
pub struct ColumnCore {
    layout: Layout,
}

fn input<T: DeserializeOwned>(text: &str, path: &str) -> Result<T, JsValue> {
    parse(text, Error::option(path)).map_err(throw)
}

fn widths(text: &str) -> Result<Vec<(String, f64)>, JsValue> {
    let widths: BTreeMap<String, f64> = input(text, "widths")?;
    Ok(widths.into_iter().collect())
}

fn pair(item: &str, target: &str) -> Result<(Item, Item), JsValue> {
    Ok((input(item, "item")?, input(target, "target")?))
}

#[wasm_bindgen]
impl ColumnCore {
    #[wasm_bindgen(constructor)]
    pub fn new(columns_json: &str, groups_json: &str) -> Result<ColumnCore, JsValue> {
        let columns: Vec<ColumnSpec> = input(columns_json, "columns")?;
        let groups: Vec<Group> = input(groups_json, "columnGroups")?;
        let layout = Layout::new(columns, groups).map_err(thrown)?;
        Ok(Self { layout })
    }

    #[wasm_bindgen(js_name = setAllowed)]
    pub fn set_allowed(&mut self, json: &str) -> Result<(), JsValue> {
        let keys: Vec<String> = input(json, "allowed")?;
        self.layout.set_allowed(&keys);
        Ok(())
    }

    #[wasm_bindgen(js_name = canMove)]
    pub fn can_move(
        &self,
        item_json: &str,
        target_json: &str,
        after: bool,
    ) -> Result<bool, JsValue> {
        let (item, target) = pair(item_json, target_json)?;
        Ok(self.layout.can_move(&item, &target, after))
    }

    #[wasm_bindgen(js_name = moveTo)]
    pub fn move_to(
        &mut self,
        item_json: &str,
        target_json: &str,
        after: bool,
    ) -> Result<bool, JsValue> {
        let (item, target) = pair(item_json, target_json)?;
        Ok(self.layout.move_to(&item, &target, after))
    }

    pub fn step(&mut self, item_json: &str, forward: bool) -> Result<bool, JsValue> {
        let item: Item = input(item_json, "item")?;
        Ok(self.layout.step(&item, forward))
    }

    #[wasm_bindgen(js_name = setHidden)]
    pub fn set_hidden(&mut self, key: &str, hidden: bool) -> bool {
        self.layout.set_hidden(key, hidden)
    }

    #[wasm_bindgen(js_name = setCollapsed)]
    pub fn set_collapsed(&mut self, group: &str, collapsed: bool) -> bool {
        self.layout.set_collapsed(group, collapsed)
    }

    /// `side`는 `"left"`, `"right"`이고 없으면 고정을 푼다.
    pub fn pin(&mut self, keys_json: &str, side: Option<String>) -> Result<bool, JsValue> {
        let keys: Vec<String> = input(keys_json, "columns")?;
        let side = match side.as_deref() {
            None => None,
            Some("left") => Some(Side::Left),
            Some("right") => Some(Side::Right),
            Some(_) => return Err(thrown(Error::option("side"))),
        };
        Ok(self.layout.pin(&keys, side))
    }

    /// 고정한 열이 크기나 개수의 한도를 넘는지.
    #[wasm_bindgen(js_name = pinsOver)]
    pub fn pins_over(&self, space_json: &str) -> Result<bool, JsValue> {
        let space: PinSpace = input(space_json, "pinLimits")?;
        Ok(self.layout.pins_over(&space))
    }

    /// 자리에 맞춰 고정을 잠시 풀거나 되돌린다. 보이는 고정이 바뀌면 `true`다.
    #[wasm_bindgen(js_name = fitPins)]
    pub fn fit_pins(&mut self, space_json: &str, collapsed: bool) -> Result<bool, JsValue> {
        let space: PinSpace = input(space_json, "pinLimits")?;
        Ok(self.layout.fit_pins(&space, collapsed))
    }

    /// `{ 열 키: 내용 너비 }`
    pub fn measure(&mut self, json: &str) -> Result<(), JsValue> {
        self.layout.measure(&widths(json)?);
        Ok(())
    }

    /// 보이는 열의 너비를 JSON 배열로 돌려준다.
    pub fn arrange(&mut self, available: f64) -> Result<String, JsValue> {
        json(&self.layout.arrange(available)).map_err(throw)
    }

    pub fn resize(&mut self, key: &str, width: f64) -> bool {
        self.layout.resize(key, width)
    }

    pub fn fit(&mut self, json: &str) -> Result<bool, JsValue> {
        Ok(self.layout.fit(&widths(json)?))
    }

    pub fn reset(&mut self) {
        self.layout.reset();
    }

    #[wasm_bindgen(js_name = resetColumn)]
    pub fn reset_column(&mut self, key: &str) -> bool {
        self.layout.reset_column(key)
    }

    pub fn state(&self) -> Result<String, JsValue> {
        json(&self.layout.state()).map_err(throw)
    }

    /// 볼 수 있는 열만 담은 상태
    pub fn shareable(&self) -> Result<String, JsValue> {
        json(&self.layout.shareable()).map_err(throw)
    }

    pub fn restore(&mut self, json: &str) -> Result<(), JsValue> {
        let state: State = input(json, "layout")?;
        self.layout.restore(&state);
        Ok(())
    }

    pub fn snapshot(&self) -> Result<String, JsValue> {
        json(&self.layout.snapshot()).map_err(throw)
    }
}
