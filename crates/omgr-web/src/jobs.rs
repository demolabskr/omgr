//! 백그라운드 작업의 연결부.

use omgr_core::ErrorCode;
use omgr_core::jobs::{JobBoard, JobNews, PlaceLimits, Segments, place, retry_wait};
use wasm_bindgen::prelude::*;

use super::{json, parse, throw};

#[wasm_bindgen]
#[derive(Default)]
pub struct JobCore {
    board: JobBoard,
}

#[wasm_bindgen]
impl JobCore {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn track(&mut self, job_id: &str) {
        self.board.track(job_id);
    }

    pub fn receive(&mut self, news: &str) -> Result<String, JsValue> {
        let news: Vec<JobNews> = parse(news, ErrorCode::ResponseInvalid.into()).map_err(throw)?;
        json(&self.board.receive(news)).map_err(throw)
    }

    pub fn expire(&mut self, now: f64) -> Result<String, JsValue> {
        json(&self.board.expire(now)).map_err(throw)
    }

    #[wasm_bindgen(js_name = keepOnly)]
    pub fn keep_only(&mut self, job_ids: Vec<String>) {
        self.board.keep_only(&job_ids);
    }

    pub fn see(&mut self) {
        self.board.see();
    }

    pub fn counts(&self) -> Result<String, JsValue> {
        json(&self.board.counts()).map_err(throw)
    }
}

/// 다시 하기까지 기다릴 시간(ms). 저절로 다시 하지 않으면 `undefined`다.
#[wasm_bindgen(js_name = retryWait)]
pub fn wait(
    code: &str,
    failed: u32,
    limit: u32,
    retry_after: Option<f64>,
    random: f64,
) -> Option<f64> {
    retry_wait(code, failed, limit, retry_after, random)
}

/// 파일을 만들 곳. `direct`, `worker`, `server`나 `job`이다.
#[wasm_bindgen(js_name = placeOf)]
pub fn place_of(
    rows: f64,
    columns: u32,
    local: bool,
    server: bool,
    limits: &str,
) -> Result<String, JsValue> {
    let limits: PlaceLimits = parse(limits, ErrorCode::OptionInvalid.into()).map_err(throw)?;
    let chosen = place(rows as u64, u64::from(columns), local, server, limits);
    json(&chosen).map_err(throw)
}

#[wasm_bindgen]
pub struct SegmentCore {
    segments: Segments,
}

#[wasm_bindgen]
impl SegmentCore {
    #[wasm_bindgen(constructor)]
    pub fn new(total: usize, size: usize) -> Self {
        Self {
            segments: Segments::new(total, size),
        }
    }

    /// 지금 보낼 구간. 끝났으면 `null`이다.
    pub fn current(&self) -> Result<String, JsValue> {
        json(&self.segments.current()).map_err(throw)
    }

    pub fn answered(&mut self, index: usize) -> bool {
        self.segments.answered(index)
    }

    pub fn failed(
        &mut self,
        code: &str,
        limit: u32,
        retry_after: Option<f64>,
        random: f64,
    ) -> Option<f64> {
        self.segments.failed(code, limit, retry_after, random)
    }

    pub fn resume(&mut self) {
        self.segments.resume();
    }
}
