//! 조건부 서식의 연결부. 판정은 `omgr-query`가 하고 색과 우선순위는 화면이 정한다.

use omgr_query::{Field, FormatTest, Mark, Value, evaluate};
use serde::{Deserialize, Serialize, Serializer};
use wasm_bindgen::prelude::*;

use super::{json, parse, throw};

const INVALID: omgr_core::ErrorCode = omgr_core::ErrorCode::QueryInvalid;

#[derive(Deserialize)]
struct Request {
    field: Field,
    test: FormatTest,
    /// 기준 자료. 없으면 `cells`가 기준이다.
    #[serde(default)]
    scope: Option<Vec<Value>>,
    cells: Vec<Value>,
}

/// 아니면 `null`, 맞으면 `true`, 비율은 숫자, 구간은 `[from, to]`, 단계는 `{ "step": n }`.
pub(super) struct Judged(pub(super) Mark);

impl Serialize for Judged {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        struct Step {
            step: u8,
        }
        match self.0 {
            Mark::No => serializer.serialize_unit(),
            Mark::Yes => serializer.serialize_bool(true),
            Mark::Ratio(ratio) => serializer.serialize_f64(ratio),
            Mark::Span { from, to } => [from, to].serialize(serializer),
            Mark::Step(step) => Step { step }.serialize(serializer),
        }
    }
}

fn judge(request: &str) -> Result<String, String> {
    let requests: Vec<Request> = parse(request, INVALID.into())?;
    let results = requests
        .iter()
        .map(|request| {
            let scope = request.scope.as_deref().unwrap_or(&request.cells);
            evaluate(&request.field, &request.test, scope, &request.cells)
                .map(|marks| marks.into_iter().map(Judged).collect::<Vec<_>>())
                .map_err(|invalid| omgr_core::Error::from(invalid).to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    json(&results)
}

/// 요청마다 셀 순서의 판정 배열을 돌려준다.
#[wasm_bindgen(js_name = evaluateFormats)]
pub fn evaluate_formats(request: &str) -> Result<String, JsValue> {
    judge(request).map_err(throw)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    const NUMBER: &str =
        r#"{"key":"n","type":"number","searchable":false,"filterable":true,"sortable":false}"#;

    fn request(test: &str, scope: &str, cells: &str) -> String {
        format!(r#"{{"field":{NUMBER},"test":{test},"scope":{scope},"cells":{cells}}}"#)
    }

    #[test]
    fn marks_are_small_json() {
        let requests = [
            request(r#"{"top":1}"#, "[1,9]", "[1,9]"),
            request(r#""scale""#, "null", "[0,4,null]"),
            request(r#""bar""#, "null", "[0,4]"),
            request(r#""steps""#, "null", "[0,4]"),
            request(r#"{"rule":{"op":"lt","value":2}}"#, "null", "[1,3]"),
        ];
        assert_eq!(
            judge(&format!("[{}]", requests.join(","))).unwrap(),
            r#"[[null,true],[0.0,1.0,null],[[0.0,0.0],[0.0,1.0]],[{"step":0},{"step":2}],[true,null]]"#
        );
    }

    #[test]
    fn bad_requests_do_not_leak_values() {
        assert_eq!(judge("secret").unwrap_err(), "QUERY_INVALID");
        let request = request(r#"{"rule":{"op":"gt","value":"secret"}}"#, "null", "[]");
        let error = judge(&format!("[{request}]")).unwrap_err();
        assert!(error.starts_with("QUERY_INVALID"), "{error}");
        assert!(!error.contains("secret"));
    }
}
