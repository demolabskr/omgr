//! 한 목록을 구간으로 나눠 받을 때의 요청 순서와 앞뒤가 맞는지에 대한 검사.

use std::collections::{BTreeMap, BTreeSet};

use crate::query::Dropped;
use crate::trail::Trail;
use crate::{Error, ErrorCode, Grid, LoadRequest, Outcome, PageResponse, RowKey, Status};

/// 이어서 이만큼 다시 불러와도 앞뒤가 맞지 않으면 멈춘다.
const MAX_RESTARTS: u32 = 3;

#[derive(Debug, Default)]
pub(crate) struct Blocks {
    keys: BTreeMap<u32, Vec<RowKey>>,
    known: BTreeSet<RowKey>,
    /// 요청 번호와 구간 번호.
    pending: BTreeMap<u32, u32>,
    restarts: u32,
    restarting: bool,
    /// 처음부터 다시 받은 뒤에 앞뒤가 맞은 구간 수와 그 최댓값.
    fitted: u32,
    farthest: u32,
}

impl Blocks {
    /// 다시 불러온 횟수는 남긴다.
    pub(crate) fn clear(&mut self) {
        self.keys.clear();
        self.known.clear();
        self.pending.clear();
    }

    /// 자료가 바뀌어서가 아니라 사용자가 시작한 조회면 횟수를 처음부터 센다.
    pub(crate) fn begin(&mut self) {
        if !std::mem::take(&mut self.restarting) {
            self.restarts = 0;
            self.farthest = 0;
        }
        self.fitted = 0;
    }

    /// 앞선 시도보다 멀리 갔을 때만 횟수를 처음부터 센다. 늘 같은 구간에서 어긋나면 멈춘다.
    fn fit(&mut self) {
        self.fitted += 1;
        if self.fitted > self.farthest {
            self.restarts = 0;
        }
    }

    pub(crate) fn contains(&self, key: &RowKey) -> bool {
        self.known.contains(key)
    }

    /// 다른 구간과 겹치는 키가 있으면 넣지 않고 `false`다.
    pub(crate) fn insert(&mut self, block: u32, keys: Vec<RowKey>) -> bool {
        self.forget(block);
        let unique: BTreeSet<&RowKey> = keys.iter().collect();
        if unique.len() != keys.len() || keys.iter().any(|key| self.known.contains(key)) {
            return false;
        }
        self.known.extend(keys.iter().cloned());
        self.keys.insert(block, keys);
        true
    }

    /// `block` 뒤의 구간을 모두 버린다. 기다리던 답도 받지 않는다.
    pub(crate) fn cut(&mut self, block: u32) {
        let far: Vec<u32> = self.keys.range(block + 1..).map(|(at, _)| *at).collect();
        for block in far {
            self.forget(block);
        }
        self.pending.retain(|_, waiting| *waiting <= block);
    }

    fn forget(&mut self, block: u32) {
        for key in self.keys.remove(&block).unwrap_or_default() {
            self.known.remove(&key);
        }
    }
}

impl Grid {
    /// 첫 구간을 받은 뒤 다른 구간을 요청한다.
    pub fn begin_block(&mut self, block: u32) -> Result<LoadRequest, Error> {
        let shown = matches!(self.status, Status::Ready | Status::InvalidKeys);
        let there = if self.config.cursor {
            self.trail.knows(block)
        } else {
            self.block_rows(block) > 0
        };
        if !self.config.blocks || !shown || !there {
            return Err(ErrorCode::QueryInvalid.into());
        }
        let id = self.requests.advance().ok_or(ErrorCode::ResponseInvalid)?;
        self.blocks.pending.retain(|_, other| *other != block);
        self.blocks.pending.insert(id, block);
        let mut query = self.asked_query();
        query.page = block;
        Ok(LoadRequest {
            request_id: id,
            cursor: self.cursor_of(block),
            query,
        })
    }

    /// 전체 건수에 맞는 그 구간의 행 수.
    fn block_rows(&self, block: u32) -> u64 {
        let size = u64::from(self.query.page_size);
        let before = u64::from(block).saturating_sub(1).saturating_mul(size);
        match (block, self.total) {
            (0, _) | (_, None) => 0,
            (_, Some(total)) => total.saturating_sub(before).min(size),
        }
    }

    pub fn accept_block(&mut self, request_id: u32, response: PageResponse) -> Outcome {
        let Some(block) = self.blocks.pending.remove(&request_id) else {
            return Outcome::Stale;
        };
        let permissions = response.permissions.unwrap_or_default();
        if !permissions.read {
            self.revoke(ErrorCode::AccessDenied);
            return Outcome::Applied;
        }
        let visible = self.allowed_columns(response.columns.as_deref());
        if self.server_permissions != permissions || self.columns.as_ref() != Some(&visible) {
            // 다시 받을 때까지 기다리면 그사이 이전 권한으로 파일을 받거나 복사할 수 있다.
            let dropped = self.adopt_access(permissions, visible);
            if self.stops_view(dropped) {
                return Outcome::Applied;
            }
            if dropped != Dropped::Nothing {
                self.reload_without_hidden();
            }
            return self.restart();
        }
        // 커서는 자료가 늘어도 이어지므로 건수나 결과가 달라져도 다시 받지 않는다.
        let same = self.config.cursor
            || (self.total == response.total
                && (self.status == Status::InvalidKeys
                    || self.result_id.as_ref() == Some(&response.result_id)));
        if !same {
            return self.restart();
        }
        let fits = if self.config.cursor {
            self.continues(&response, block)
        } else {
            response.page == block
                && response.page_size == self.query.page_size
                && response.keys.len() as u64 == self.block_rows(block)
        };
        if !fits {
            self.fail_load(ErrorCode::ResponseInvalid);
            return Outcome::Applied;
        }
        let count = response.keys.len();
        if self.config.cursor {
            self.follow(block, count as u64, response.next, response.total);
        }
        if self.status == Status::InvalidKeys {
            return Outcome::Applied;
        }
        let keys: Vec<RowKey> = response
            .keys
            .into_iter()
            .flatten()
            .filter(|key| !key.0.is_empty())
            .collect();
        if keys.len() != count {
            self.status = Status::InvalidKeys;
            self.error = Some(ErrorCode::RowKeyInvalid);
            self.result_id = None;
            return Outcome::Applied;
        }
        self.selection.seen_in(&response.result_id, &keys);
        if !self.blocks.insert(block, keys) {
            return self.restart();
        }
        self.blocks.fit();
        Outcome::Applied
    }

    /// 앞서 받은 구간과 맞지 않는다. 그사이 자료가 바뀌었으므로 처음부터 다시 받는다.
    fn restart(&mut self) -> Outcome {
        if self.blocks.restarts >= MAX_RESTARTS {
            self.fail_load(ErrorCode::ResponseInvalid);
            return Outcome::Applied;
        }
        self.blocks.restarts += 1;
        self.blocks.farthest = self.blocks.farthest.max(self.blocks.fitted);
        self.blocks.restarting = true;
        self.blocks.clear();
        // 어느 구간의 커서가 어긋났는지 모르므로 첫 구간부터 잇는다.
        self.trail = Trail::default();
        Outcome::Reload
    }

    /// 권한을 잃은 오류가 아니면 표는 그대로 두고 그 구간만 비워 둔다.
    pub fn fail_block(&mut self, request_id: u32, code: ErrorCode) -> Outcome {
        if self.blocks.pending.remove(&request_id).is_none() {
            return Outcome::Stale;
        }
        if code.is_access_loss() {
            self.revoke(code);
        } else if code == ErrorCode::QueryInvalid {
            // 볼 수 있는 열이 바뀌었을 수 있다. 처음부터 받으면 그 규칙대로 처리한다.
            return self.restart();
        }
        Outcome::Applied
    }

    /// 멀리 있는 구간을 버린다. 선택은 그대로다.
    pub fn forget_block(&mut self, block: u32) {
        self.blocks.forget(block);
    }

    /// 고정해서 보이는 행을 알린다.
    pub fn set_pinned(&mut self, keys: Vec<RowKey>) {
        self.pinned = keys.into_iter().collect();
    }

    /// 받아서 보여 줄 수 있는 행인지.
    pub(crate) fn is_loaded(&self, key: &RowKey) -> bool {
        self.page_keys.contains(key) || self.blocks.contains(key) || self.pinned.contains(key)
    }
}
