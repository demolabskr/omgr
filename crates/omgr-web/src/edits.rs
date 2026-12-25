//! 저장하지 않은 변경의 연결부. 판을 담은 필드만 꺼내고 나머지는 그대로 넘긴다.

use std::collections::BTreeSet;

use omgr_core::edits::{Batch, Choice, Edits, Kind, Place, Problem, Saved, Status, Values};
use omgr_core::{Error, ErrorCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use wasm_bindgen::prelude::*;

use super::{json, parse, throw};

fn invalid() -> Error {
    ErrorCode::ResponseInvalid.into()
}

/// 보낼 묶음. 답을 잃어 다시 보내는 것이면 `again`은 이번에 답을 받을 행이다.
#[derive(Serialize)]
struct Started {
    #[serde(flatten)]
    batch: Batch<Value>,
    again: Option<Vec<String>>,
}

/// 앱의 저장 함수가 행마다 돌려준 답.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Answer {
    key: String,
    status: Status,
    #[serde(default)]
    row: Option<Values<Value>>,
    #[serde(default)]
    new_key: Option<String>,
    #[serde(default)]
    errors: Option<Vec<Problem>>,
    #[serde(default)]
    current: Option<Values<Value>>,
    #[serde(default)]
    code: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedRow {
    key: String,
    new_key: Option<String>,
    kind: Kind,
    place: Place,
    values: Values<Value>,
    before: Values<Value>,
}

#[derive(Serialize)]
struct Settled {
    saved: Vec<SavedRow>,
    missing: Vec<String>,
    skipped: Vec<String>,
    retry: bool,
}

#[wasm_bindgen]
pub struct EditCore {
    edits: Edits<Value>,
    version: Option<String>,
}

impl EditCore {
    fn version_of(&self, row: &Values<Value>) -> Option<Value> {
        row.get(self.version.as_deref()?).cloned()
    }

    fn settle(&mut self, request_id: &str, results: &str) -> Result<String, String> {
        // 하나를 읽지 못했다고 이미 저장한 나머지까지 실패로 만들지 않는다.
        let answers: Vec<Value> = parse(results, invalid())?;
        let answers: Vec<Answer> = answers
            .into_iter()
            .filter_map(|answer| serde_json::from_value(answer).ok())
            .collect();
        let mut keys = std::collections::BTreeMap::new();
        let mut results = Vec::with_capacity(answers.len());
        for answer in answers {
            let row = match answer.status {
                Status::Conflict => answer.current,
                _ => answer.row,
            };
            if let Some(new_key) = answer.new_key.filter(|key| !key.is_empty()) {
                keys.insert(answer.key.clone(), new_key);
            }
            results.push(Saved {
                version: row.as_ref().and_then(|row| self.version_of(row)),
                key: answer.key,
                status: answer.status,
                row,
                errors: answer.errors.unwrap_or_default(),
                code: answer.code,
            });
        }
        let settled = self
            .edits
            .end_save(request_id, results)
            .ok_or_else(|| invalid().to_string())?;
        let saved = settled.saved.into_iter().map(|row| {
            let new_key = keys.remove(&row.key).filter(|_| row.kind == Kind::New);
            if let Some(new_key) = &new_key {
                self.edits.rename(&row.key, new_key);
            }
            SavedRow {
                key: row.key,
                new_key,
                kind: row.kind,
                place: row.place,
                values: row.values,
                before: row.before,
            }
        });
        json(&Settled {
            saved: saved.collect(),
            missing: settled.missing,
            skipped: settled.skipped,
            retry: settled.retry,
        })
    }

    fn start(
        &mut self,
        request_id: String,
        keys: Option<String>,
        force: bool,
    ) -> Result<Option<String>, String> {
        let keys: Option<BTreeSet<String>> =
            keys.map(|keys| parse(&keys, invalid())).transpose()?;
        let Some(batch) = self.edits.begin_save(request_id, keys.as_ref(), force) else {
            return Ok(None);
        };
        let again = self.edits.resent(&batch.request_id);
        json(&Started { batch, again }).map(Some)
    }
}

/// 값과 판은 JSON 문자열로 받는다.
#[wasm_bindgen]
impl EditCore {
    #[wasm_bindgen(constructor)]
    pub fn new(version: Option<String>, prefix: String) -> Self {
        Self {
            edits: Edits::with_prefix(prefix),
            version,
        }
    }

    pub fn set(
        &mut self,
        key: &str,
        column: &str,
        before: &str,
        value: &str,
        version: Option<String>,
    ) -> Result<bool, JsValue> {
        let read = |text: &str| parse::<Value>(text, invalid()).map_err(throw);
        let version = version.as_deref().map(read).transpose()?;
        Ok(self
            .edits
            .set(key, column, read(before)?, read(value)?, version))
    }

    pub fn add(&mut self, values: &str, first: bool) -> Result<String, JsValue> {
        let values = parse(values, invalid()).map_err(throw)?;
        let place = if first { Place::First } else { Place::Last };
        Ok(self.edits.add(values, Value::Null, place))
    }

    pub fn remove(&mut self, key: &str, version: Option<String>) -> Result<bool, JsValue> {
        let version = version
            .map(|text| parse::<Value>(&text, invalid()).map_err(throw))
            .transpose()?;
        Ok(self.edits.remove(key, version))
    }

    pub fn restore(&mut self, key: &str) -> bool {
        self.edits.restore(key)
    }

    pub fn discard(&mut self, key: &str, column: Option<String>) -> bool {
        self.edits.discard(key, column.as_deref())
    }

    /// 답을 받지 못한 저장이 있었으면 `true`다.
    pub fn clear(&mut self) -> bool {
        self.edits.clear()
    }

    pub fn reset(&mut self) {
        self.edits.reset();
    }

    pub fn abandon(&mut self, key: &str, column: Option<String>) -> bool {
        self.edits.abandon(key, column.as_deref())
    }

    /// 승인을 기다리던 새 행이 생겼다. 그 뒤에 더 고친 것이 남으면 `true`다.
    pub fn arrive(&mut self, from: &str, to: &str, values: &str) -> Result<bool, JsValue> {
        let values: Values<Value> = parse(values, invalid()).map_err(throw)?;
        let version = self.version_of(&values);
        Ok(self.edits.arrive(from, to, &values, version))
    }

    #[wasm_bindgen(js_name = stopChecks)]
    pub fn stop_checks(&mut self) {
        self.edits.stop_checks();
    }

    /// 편집기를 연 뒤에 바뀐 셀을 충돌로 둔다. `seen`은 열 때 보던 값이다.
    pub fn contest(
        &mut self,
        key: &str,
        column: &str,
        seen: &str,
        current: &str,
        version: Option<String>,
    ) -> Result<bool, JsValue> {
        let read = |text: &str| parse::<Value>(text, invalid()).map_err(throw);
        let version = version.as_deref().map(read).transpose()?;
        Ok(self
            .edits
            .contest(key, column, read(seen)?, read(current)?, version))
    }

    #[wasm_bindgen(js_name = setError)]
    pub fn set_error(&mut self, key: &str, column: Option<String>, message: Option<String>) {
        self.edits.set_error(key, column.as_deref(), message);
    }

    #[wasm_bindgen(js_name = beginCheck)]
    pub fn begin_check(&mut self, key: &str, column: &str) -> Option<f64> {
        self.edits
            .begin_check(key, column)
            .map(|ticket| ticket as f64)
    }

    #[wasm_bindgen(js_name = endCheck)]
    pub fn end_check(
        &mut self,
        key: &str,
        column: &str,
        ticket: f64,
        message: Option<String>,
    ) -> bool {
        self.edits.end_check(key, column, ticket as u64, message)
    }

    /// 보낼 것이 없으면 `undefined`다.
    #[wasm_bindgen(js_name = beginSave)]
    pub fn begin_save(
        &mut self,
        request_id: String,
        keys: Option<String>,
        force: bool,
    ) -> Result<Option<String>, JsValue> {
        self.start(request_id, keys, force).map_err(throw)
    }

    #[wasm_bindgen(js_name = recallSave)]
    pub fn recall_save(&mut self, request_id: &str, lost: bool) -> bool {
        self.edits.recall_save(request_id, lost)
    }

    #[wasm_bindgen(js_name = failSave)]
    pub fn fail_save(&mut self, request_id: &str, code: &str, lost: bool) -> bool {
        self.edits.fail_save(request_id, code, lost)
    }

    #[wasm_bindgen(js_name = endSave)]
    pub fn end_save(&mut self, request_id: &str, results: &str) -> Result<String, JsValue> {
        self.settle(request_id, results).map_err(throw)
    }

    /// 다시 받은 값을 고친 것과 견준다.
    pub fn observe(&mut self, key: &str, values: &str) -> Result<(), JsValue> {
        let values: Values<Value> = parse(values, invalid()).map_err(throw)?;
        let version = self.version_of(&values);
        self.edits.observe(key, &values, version);
        Ok(())
    }

    #[wasm_bindgen(js_name = observeGone)]
    pub fn observe_gone(&mut self, key: &str) -> bool {
        self.edits.observe_gone(key)
    }

    /// `mine`이면 내 입력을 지금 판을 기준으로 저장하게 한다.
    pub fn resolve(&mut self, key: &str, column: Option<String>, mine: bool) -> bool {
        let choice = if mine { Choice::Mine } else { Choice::Current };
        self.edits.resolve(key, column.as_deref(), choice)
    }

    pub fn snapshot(&self) -> Result<String, JsValue> {
        json(&self.edits.snapshot()).map_err(throw)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str) -> Value {
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn answers_carry_versions_keys_and_unreadable_items() {
        let mut core = EditCore::new(Some("version".into()), "omgr-new-".into());
        let set = |core: &mut EditCore, key: &str| {
            let (before, value) = (Value::from(1), Value::from(2));
            core.edits.set(key, "qty", before, value, Some(1.into()));
        };
        set(&mut core, "a");
        set(&mut core, "b");
        let values = Values::from([("qty".to_owned(), Value::from(1))]);
        let new = core.edits.add(values, Value::Null, Place::First);
        let sent = read(&core.start("r1".into(), None, false).unwrap().unwrap());
        assert_eq!(sent["requestId"], "r1");
        assert_eq!(sent["changes"][0]["version"], 1);
        assert_eq!(sent["changes"][2]["kind"], "new");
        let results = format!(
            r#"[{{"key":"a","status":"saved","row":{{"qty":2,"version":7}}}},{{"key":"b","status":"?"}},{{"key":"{new}","status":"saved","newKey":"n1","row":{{"qty":1,"version":1}}}}]"#
        );
        let settled = read(&core.settle("r1", &results).unwrap());
        assert_eq!(settled["saved"][0]["values"]["version"], 7);
        assert_eq!(settled["saved"][1]["newKey"], "n1");
        let left = core.edits.snapshot().rows;
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].code.as_deref(), Some("RESPONSE_INVALID"));
        // 읽지 못한 답은 같은 번호로 다시 묻고, 이미 받은 답은 다시 쓰지 않는다.
        assert_eq!(settled["missing"][0], "b");
        let again = r#"[{"key":"a","status":"failed"},{"key":"b","status":"saved"}]"#;
        let again = read(&core.settle("r1", again).unwrap());
        assert_eq!(again["skipped"].as_array().unwrap().len(), 2);
        assert_eq!(again["saved"][0]["key"], "b");
        assert_eq!(core.settle("r1", "[]").unwrap_err(), "RESPONSE_INVALID");
    }
}
