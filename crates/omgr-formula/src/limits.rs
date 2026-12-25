//! 계산의 한도. 잘못 적은 수식 하나가 화면이나 서버를 멈추지 않게 한다.

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Limits {
    /// 수식의 글자 수
    pub length: usize,
    /// 함수 안에 함수를 넣는 깊이
    pub depth: usize,
    /// 한 함수의 인수
    pub arguments: usize,
    /// 수식 하나가 읽는 셀
    pub cells: usize,
    /// 수식 하나의 연산
    pub operations: usize,
    /// 수식 하나의 시간(ms)
    pub formula_ms: f64,
    /// 한 번의 재계산 전체의 시간(ms)
    pub total_ms: f64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            length: 8_192,
            depth: 64,
            arguments: 255,
            cells: 100_000,
            operations: 1_000_000,
            formula_ms: 1_000.0,
            total_ms: 30_000.0,
        }
    }
}
