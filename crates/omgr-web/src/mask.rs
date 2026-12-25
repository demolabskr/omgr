//! 가리는 규칙을 브라우저에 내보낸다. 서버와 같은 코드다.

use omgr_query::{MaskRule, mask};
use wasm_bindgen::prelude::*;

use super::throw;

/// `values`는 글자나 `null`의 JSON 배열이고 같은 순서로 돌려준다.
fn mask_all(rule: &str, values: &str) -> Result<String, String> {
    let rule: MaskRule = serde_json::from_str(rule).map_err(|_| "OPTION_INVALID:mask")?;
    let values: Vec<Option<String>> =
        serde_json::from_str(values).map_err(|_| "OPTION_INVALID:mask")?;
    let masked: Vec<Option<String>> = values
        .into_iter()
        .map(|value| value.map(|value| mask(rule, &value)))
        .collect();
    serde_json::to_string(&masked).map_err(|_| "RESPONSE_INVALID".to_owned())
}

#[wasm_bindgen(js_name = maskValues)]
pub fn mask_values(rule: &str, values: &str) -> Result<String, JsValue> {
    mask_all(rule, values).map_err(throw)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    #[test]
    fn 순서와_빈_값을_지키고_잘못된_규칙은_값을_싣지_않고_거절한다() {
        assert_eq!(
            mask_all("\"name\"", r#"["가나다",null,""]"#).unwrap(),
            r#"["가*다",null,""]"#
        );
        assert_eq!(
            mask_all("\"secret\"", r#"["원문"]"#).unwrap_err(),
            "OPTION_INVALID:mask"
        );
    }
}
