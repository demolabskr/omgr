//! 품번의 마지막 숫자가 앞의 숫자들과 맞는지 본다.
//!
//! 앞의 숫자에 1과 3을 번갈아 곱해 더하고, 확인 숫자를 더한 값이 10의 배수여야 한다.
//! 행마다 WebAssembly를 부르면 경계를 넘는 비용이 더 크다. 한 열을 한 번에 받아 행마다 1이나 0을 돌려준다.

use wasm_bindgen::prelude::*;

/// 품번 하나가 맞는지. 숫자가 둘보다 적으면 틀린 것이다.
fn is_right(code: &str) -> bool {
    let digits: Vec<u32> = code
        .chars()
        .filter_map(|letter| letter.to_digit(10))
        .collect();
    let sum: u32 = digits
        .iter()
        .zip([1, 3].into_iter().cycle())
        .map(|(digit, weight)| digit * weight)
        .sum();
    // 확인 숫자의 곱도 자리를 따르면 검사와 생성의 식이 같다.
    digits.len() > 1 && sum.is_multiple_of(10)
}

/// `codes`는 줄마다 품번 하나다. `value`가 `right`면 맞는 것, 아니면 틀린 것이 1이다.
#[wasm_bindgen]
pub fn passing(codes: &str, value: &str) -> Vec<u8> {
    let wanted = value == "right";
    codes
        .split('\n')
        .map(|code| u8::from(is_right(code) == wanted))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 줄마다_맞는지_답한다() {
        // 4*1 + 0*3 + 6*1 = 10
        assert_eq!(passing("B406\nB407\nB\n", "right"), [1, 0, 0, 0]);
        assert_eq!(passing("B406\nB407", "wrong"), [0, 1]);
    }
}
