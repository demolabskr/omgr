//! 커서로 이어 받는 목록. 구간마다 시작 커서를 기억해 멀어져 버린 구간도 같은 자리에서 다시 받는다.

use std::collections::BTreeMap;

use crate::query::MAX_SAFE_INTEGER;
use crate::{Grid, Notice, PageResponse, Query};

#[derive(Debug, Default)]
pub(crate) struct Trail {
    /// 구간의 시작 커서. 첫 구간은 커서가 없으므로 넣지 않는다.
    starts: BTreeMap<u32, String>,
    /// 마지막 구간과 그 구간의 행 수. 끝까지 받기 전에는 `None`이다.
    end: Option<(u32, u64)>,
    /// 이 커서를 받은 조건. 되돌린 상태의 커서는 아직 모른다.
    asked: Option<Query>,
}

impl Trail {
    /// `starts`는 둘째 구간부터의 커서다. 빈 커서가 있으면 그 앞까지만 쓴다.
    pub(crate) fn restored(starts: Vec<String>) -> Self {
        Self {
            starts: (2..)
                .zip(starts.into_iter().take_while(|cursor| !cursor.is_empty()))
                .collect(),
            ..Self::default()
        }
    }

    pub(crate) fn starts(&self) -> Vec<String> {
        self.starts.values().cloned().collect()
    }

    pub(crate) fn start(&self, block: u32) -> Option<&str> {
        self.starts.get(&block).map(String::as_str)
    }

    /// 그 구간을 요청할 수 있는지.
    pub(crate) fn knows(&self, block: u32) -> bool {
        block == 1 || self.starts.contains_key(&block)
    }

    /// 다른 조건에서 받은 커서면 버린다.
    fn ask(&mut self, query: Query) {
        if self.asked.as_ref().is_some_and(|asked| *asked != query) {
            *self = Self::default();
        }
        self.asked = Some(query);
    }

    /// 끝까지 받았을 때의 전체 건수.
    fn count(&self, size: u64) -> Option<u64> {
        self.end
            .map(|(block, rows)| u64::from(block - 1).saturating_mul(size) + rows)
    }

    /// 받았거나 이어 받을 수 있는 자리까지의 행 수.
    fn reach(&self, size: u64) -> u64 {
        let last = self.starts.last_key_value().map_or(1, |(block, _)| *block);
        self.count(size)
            .unwrap_or_else(|| u64::from(last).saturating_mul(size))
    }

    /// 구간 하나의 답을 잇는다. 뒤에 있던 구간을 이어 쓸 수 없으면 `true`다.
    fn follow(&mut self, block: u32, rows: u64, next: Option<String>) -> bool {
        let after = block + 1;
        let Some(next) = next else {
            let cut = !self.starts.split_off(&after).is_empty();
            self.end = Some((block, rows));
            return cut;
        };
        if self.start(after) == Some(&next) {
            return false;
        }
        let cut = !self.starts.split_off(&after).is_empty();
        self.starts.insert(after, next);
        self.end = None;
        cut
    }
}

impl Grid {
    /// 커서로 이어 받는 표면 지금 조건에 쓸 수 있는 구간에서 시작하게 한다.
    pub(crate) fn begin_trail(&mut self) {
        if !self.config.cursor {
            return;
        }
        let mut asked = self.asked_query();
        asked.page = 0;
        self.trail.ask(asked);
        if !self.trail.knows(self.query.page) {
            self.query.page = 1;
        }
    }

    pub fn is_by_cursor(&self) -> bool {
        self.config.cursor
    }

    /// 그 구간을 요청할 때 보낼 커서. 첫 구간이면 `None`이다.
    pub fn cursor_of(&self, block: u32) -> Option<String> {
        self.trail.start(block).map(str::to_owned)
    }

    /// 화면에 자리를 둘 행 수. 커서로 이어 받지 않는 표면 `None`이다.
    pub(crate) fn reach(&self) -> Option<u64> {
        self.config
            .cursor
            .then(|| self.trail.reach(u64::from(self.query.page_size)))
    }

    /// 답이 요청한 구간에 맞는지. 뒤가 더 있으면 구간을 채워 보내야 행의 순번이 맞는다.
    pub(crate) fn continues(&self, response: &PageResponse, block: u32) -> bool {
        let rows = response.keys.len() as u64;
        let size = u64::from(self.query.page_size);
        response.page == block
            && block < u32::MAX
            && response.page_size == self.query.page_size
            && response.total.is_none_or(|total| total <= MAX_SAFE_INTEGER)
            && match &response.next {
                Some(next) => {
                    rows == size && !next.is_empty() && self.trail.start(block) != Some(next)
                }
                None => rows <= size,
            }
    }

    /// 받은 구간을 잇는다. 이어 쓸 수 없게 된 뒤의 구간은 버린다.
    pub(crate) fn follow(
        &mut self,
        block: u32,
        rows: u64,
        next: Option<String>,
        given: Option<u64>,
    ) {
        if self.trail.follow(block, rows, next) {
            self.blocks.cut(block);
        }
        let size = u64::from(self.query.page_size);
        self.total = self.trail.count(size).or(given);
        // 건수를 모르면 몇 행을 골랐는지 알릴 수 없다.
        if self.selection.is_all() && self.total.is_none() {
            self.clear_selection();
            self.notify(Notice::SelectionCleared);
        }
    }
}
