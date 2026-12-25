//! 행의 높이와 스크롤 위치에서 그릴 범위를 구한다. DOM과 행 값을 모른다.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// 브라우저마다 다른 요소 높이의 한도보다 작게 잡은 스크롤 영역의 높이(px).
const MAX_HEIGHT: f64 = 12_000_000.0;
/// 화면 밖에 미리 그려 두는 높이(px).
const OVERSCAN: f64 = 240.0;
/// 스크롤 위치를 정수로 맞추는 브라우저가 있어, 이만큼 모자란 것은 다음 행의 맨 위로 본다(px).
const SNAP: f64 = 1.0;
/// 잰 높이를 모아 두는 묶음의 행 수.
const CHUNK: u32 = 1024;

/// 그릴 범위. `first`부터 `end` 앞까지다.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Window {
    pub first: u32,
    pub end: u32,
    /// 그린 행의 위와 아래에 비워 둘 높이.
    pub top: f64,
    pub bottom: f64,
    /// 스크롤 막대를 옮겨야 할 위치. 넘겨받은 값과 같으면 옮기지 않는다.
    pub scroll: f64,
}

/// 맨 위에 보이는 행과 그 행에서 가려진 높이.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Anchor {
    pub row: u32,
    pub offset: f64,
}

/// 기본 높이와 다른 행만 모아 둔 묶음.
#[derive(Debug, Clone, Default)]
struct Chunk {
    /// 기본 높이와의 차이를 모두 더한 값.
    extra: f64,
    rows: BTreeMap<u32, f64>,
}

#[derive(Debug, Clone)]
pub struct Viewport {
    rows: u32,
    row_height: f64,
    chunks: BTreeMap<u32, Chunk>,
    /// 실제 위치에서 스크롤 위치를 뺀 값. 높이가 한도를 넘을 때만 0이 아니다.
    shift: f64,
    last: f64,
}

fn valid(value: f64) -> f64 {
    if value.is_finite() {
        value.max(0.0)
    } else {
        0.0
    }
}

/// 실제 위치에 맞는 막대의 위치. 양쪽 끝까지 남은 거리가 짧으면 막대에도 그만큼 남겨
/// 조금씩 움직여 끝에 닿게 한다.
fn place_of(position: f64, end: f64, farthest: f64, view: f64) -> f64 {
    let margin = (view * 10.0).min(farthest / 4.0);
    let share = if end > 0.0 {
        farthest * position / end
    } else {
        0.0
    };
    share
        .max(position.min(margin))
        .min(farthest - (end - position).min(margin))
}

impl Viewport {
    pub fn new(row_height: f64) -> Self {
        Self {
            rows: 0,
            row_height: valid(row_height).max(1.0),
            chunks: BTreeMap::new(),
            shift: 0.0,
            last: 0.0,
        }
    }

    /// 자료나 행 높이가 바뀌었다. 잰 높이를 버리고 맨 위로 간다.
    pub fn reset(&mut self, rows: u32, row_height: f64) {
        *self = Self::new(row_height);
        self.rows = rows;
    }

    /// 잰 높이는 두고 행 수만 바꾼다.
    pub fn set_rows(&mut self, rows: u32) {
        if rows < self.rows {
            self.forget_from(rows);
        }
        self.rows = rows;
    }

    /// 그 행부터 순번이 달라졌다. 그 뒤의 높이는 다시 재야 한다.
    pub fn forget_from(&mut self, row: u32) {
        self.chunks.split_off(&(row / CHUNK + 1));
        if let Some(chunk) = self.chunks.get_mut(&(row / CHUNK)) {
            chunk.rows.split_off(&row);
            chunk.extra = chunk.rows.values().sum();
        }
    }

    pub fn rows(&self) -> u32 {
        self.rows
    }

    /// 잰 높이를 기억한다. 원래 자리에서 빠진 행은 0이다.
    pub fn set_height(&mut self, row: u32, height: f64) {
        if row >= self.rows {
            return;
        }
        let extra = valid(height) - self.row_height;
        let chunk = self.chunks.entry(row / CHUNK).or_default();
        let before = if extra == 0.0 {
            chunk.rows.remove(&row)
        } else {
            chunk.rows.insert(row, extra)
        };
        // 소수를 거듭 더하고 빼며 생기는 오차가 쌓이지 않게 다시 더한다.
        if before != Some(extra) {
            chunk.extra = chunk.rows.values().sum();
        }
    }

    pub fn row_height(&self, row: u32) -> f64 {
        let extra = self
            .chunks
            .get(&(row / CHUNK))
            .and_then(|chunk| chunk.rows.get(&row))
            .copied()
            .unwrap_or(0.0);
        self.row_height + extra
    }

    /// 그 행의 위쪽 끝. `row`가 행 수와 같으면 전체 높이다.
    pub fn offset(&self, row: u32) -> f64 {
        let row = row.min(self.rows);
        let chunk = row / CHUNK;
        let before: f64 = self.chunks.range(..chunk).map(|(_, item)| item.extra).sum();
        let inside: f64 = self.chunks.get(&chunk).map_or(0.0, |item| {
            item.rows.range(..row).map(|(_, extra)| extra).sum()
        });
        f64::from(row) * self.row_height + before + inside
    }

    fn full(&self) -> f64 {
        self.offset(self.rows)
    }

    /// 스크롤 영역의 높이.
    pub fn height(&self) -> f64 {
        self.full().min(MAX_HEIGHT)
    }

    /// 그 위치를 덮는 행.
    fn row_at(&self, position: f64) -> u32 {
        let (mut low, mut high) = (0, self.rows);
        // offset(low) <= position < offset(high)를 지키며 좁힌다.
        while high - low > 1 {
            let middle = low + (high - low) / 2;
            if self.offset(middle) <= position {
                low = middle;
            } else {
                high = middle;
            }
        }
        low
    }

    /// 스크롤 위치를 실제 위치로 바꾼다. 조금 움직이면 그 거리만큼, 크게 움직이면 비율로 옮긴다.
    fn locate(&mut self, scroll: f64, view: f64) -> (f64, f64) {
        let full = self.full();
        let height = self.height();
        let farthest = (height - view).max(0.0);
        let scroll = valid(scroll).min(farthest);
        let hidden = (full - height).max(0.0);
        if hidden == 0.0 {
            self.shift = 0.0;
            self.last = scroll;
            return (scroll, scroll);
        }
        let ratio = if farthest > 0.0 {
            scroll / farthest
        } else {
            0.0
        };
        if (scroll - self.last).abs() > view.max(1.0) * 2.0 {
            self.shift = hidden * ratio;
        }
        let end = full - view;
        let mut place = scroll;
        // 끝에 닿았는데 실제로는 끝이 아니거나 그 반대면 막대를 제자리로 옮긴다.
        let position = scroll + self.shift;
        let near = view.max(1.0);
        if (scroll <= near && self.shift > 0.0)
            || (scroll >= farthest - near && self.shift < hidden)
            || position > end
        {
            let position = position.clamp(0.0, end);
            place = place_of(position, end, farthest, view);
            self.shift = position - place;
        }
        self.last = place;
        (place, place + self.shift)
    }

    /// `view`는 고정 영역을 뺀 본문이 보이는 높이다.
    pub fn window(&mut self, scroll: f64, view: f64) -> Window {
        let view = valid(view);
        let (scroll, position) = self.locate(scroll, view);
        if self.rows == 0 {
            return Window {
                first: 0,
                end: 0,
                top: 0.0,
                bottom: 0.0,
                scroll: 0.0,
            };
        }
        let first = self.row_at((position - OVERSCAN).max(0.0));
        let end = (self.row_at(position + view + OVERSCAN) + 1).min(self.rows);
        let top = (self.offset(first) - self.shift).max(0.0);
        let drawn = self.offset(end) - self.offset(first);
        Window {
            first,
            end,
            top,
            bottom: (self.height() - top - drawn).max(0.0),
            scroll,
        }
    }

    /// 그 위치가 맨 위에 오도록 한 스크롤 위치.
    fn move_to(&mut self, position: f64, view: f64) -> f64 {
        let full = self.full();
        let height = self.height();
        let end = (full - view).max(0.0);
        let position = position.clamp(0.0, end);
        let farthest = (height - view).max(0.0);
        let scroll = if full <= height {
            position
        } else {
            place_of(position, end, farthest, view)
        };
        self.shift = position - scroll;
        self.last = scroll;
        scroll
    }

    /// 그 행이 모두 보이는 가장 가까운 스크롤 위치.
    pub fn reveal(&mut self, row: u32, scroll: f64, view: f64) -> f64 {
        let view = valid(view);
        let (scroll, position) = self.locate(scroll, view);
        let top = self.offset(row);
        let bottom = top + self.row_height(row);
        if top < position || bottom - top > view {
            self.move_to(top, view)
        } else if bottom > position + view {
            self.move_to(bottom - view, view)
        } else {
            scroll
        }
    }

    pub fn anchor(&self, scroll: f64) -> Anchor {
        let position = valid(scroll) + self.shift;
        let row = self.row_at(position);
        let below = self.offset(row + 1) - position;
        let row = if row + 1 < self.rows && below < SNAP {
            row + 1
        } else {
            row
        };
        Anchor {
            row,
            offset: (position - self.offset(row)).clamp(0.0, self.row_height(row)),
        }
    }

    /// 앞서 맨 위에 있던 행을 같은 자리에 두는 스크롤 위치.
    pub fn restore(&mut self, anchor: Anchor, view: f64) -> f64 {
        let row = anchor.row.min(self.rows.saturating_sub(1));
        let offset = valid(anchor.offset).min(self.row_height(row));
        self.move_to(self.offset(row) + offset, valid(view))
    }
}

#[cfg(test)]
#[allow(clippy::float_cmp, reason = "정수로 떨어지는 값만 비교한다")]
mod tests {
    use super::*;

    fn viewport(rows: u32, height: f64) -> Viewport {
        let mut view = Viewport::new(height);
        view.reset(rows, height);
        view
    }

    /// 빈자리와 그린 행을 더하면 늘 전체 높이다.
    fn check(view: &mut Viewport, scroll: f64, height: f64) -> Window {
        let window = view.window(scroll, height);
        let drawn = view.offset(window.end) - view.offset(window.first);
        assert!((window.top + drawn + window.bottom - view.height()).abs() < 0.5);
        window
    }

    #[test]
    fn 보이는_행과_여유분만_그린다() {
        let mut view = viewport(100_000, 40.0);
        let window = check(&mut view, 4000.0, 400.0);
        assert_eq!((window.first, window.end, window.top), (94, 117, 3760.0));
        assert_eq!(window.scroll, 4000.0);
        let last = check(&mut view, 1e12, 400.0);
        assert_eq!((last.end, last.bottom), (100_000, 0.0));
        assert_eq!(last.scroll, 100_000.0 * 40.0 - 400.0);
        let mut empty = viewport(0, 40.0);
        assert_eq!(empty.window(10.0, 400.0).end, 0);
        assert_eq!(empty.anchor(10.0).row, 0);
    }

    #[test]
    fn 잰_높이가_바뀌어도_맨_위의_행이_제자리에_있다() {
        let mut view = viewport(5000, 40.0);
        view.window(80_010.0, 400.0);
        let anchor = view.anchor(80_010.0);
        assert_eq!(
            anchor,
            Anchor {
                row: 2000,
                offset: 10.0
            }
        );
        for row in 0..3000 {
            view.set_height(row, if row % 2 == 0 { 100.0 } else { 40.0 });
        }
        // 같은 높이를 다시 넣어도 합이 달라지지 않는다.
        view.set_height(0, 100.0);
        let scroll = view.restore(anchor, 400.0);
        assert_eq!(scroll, 2000.0 * 70.0 + 10.0);
        assert_eq!(view.anchor(scroll), anchor);
        view.set_height(0, 40.0);
        assert_eq!(view.offset(1), 40.0);
        // 원래 자리에서 빠진 행은 자리를 차지하지 않는다.
        view.set_height(1, 0.0);
        assert_eq!(view.offset(2), 40.0);
        assert_eq!(view.offset(5000), view.height());
    }

    #[test]
    fn 그_행이_보일_만큼만_움직인다() {
        let mut view = viewport(1000, 40.0);
        assert_eq!(view.reveal(5, 100.0, 400.0), 100.0);
        assert_eq!(view.reveal(1, 100.0, 400.0), 40.0);
        assert_eq!(view.reveal(20, 100.0, 400.0), 21.0 * 40.0 - 400.0);
        view.set_height(50, 900.0);
        assert_eq!(view.reveal(50, 0.0, 400.0), 2000.0);
    }

    #[test]
    fn 한도를_넘는_높이에서도_끝까지_가고_조금씩_움직인다() {
        let mut view = viewport(10_000_000, 38.0);
        let farthest = view.height() - 600.0;
        assert_eq!(view.height(), MAX_HEIGHT);
        // 막대를 끌면 비율로 옮긴다.
        let middle = check(&mut view, farthest / 2.0, 600.0);
        assert!(middle.first.abs_diff(5_000_000) < 30);
        // 바퀴로 움직이면 실제 거리만큼만 움직인다.
        let before = view.anchor(middle.scroll);
        let moved = check(&mut view, middle.scroll + 380.0, 600.0);
        assert_eq!(view.anchor(moved.scroll).row, before.row + 10);
        // 끝까지 가면 마지막 행이 보인다.
        assert_eq!(check(&mut view, farthest, 600.0).end, 10_000_000);
        // 어느 행으로든 곧바로 갈 수 있다.
        let scroll = view.reveal(800_000, farthest, 600.0);
        let window = check(&mut view, scroll, 600.0);
        assert!((window.first..window.end).contains(&800_000));
        assert_eq!(view.anchor(scroll).row, 800_000);
    }

    #[test]
    fn 조금씩_움직여도_양쪽_끝에_닿는다() {
        let mut view = viewport(10_000_000, 38.0);
        let farthest = view.height() - 600.0;
        let start = view.reveal(30, 0.0, 600.0);
        view.reveal(200, start, 600.0);
        let mut scroll = view.reveal(100, view.last, 600.0);
        for _ in 0..200 {
            scroll = view.window(scroll - 100.0, 600.0).scroll;
        }
        assert_eq!((scroll, view.anchor(scroll).row), (0.0, 0));
        let mut scroll = view.reveal(9_999_800, 0.0, 600.0);
        for _ in 0..200 {
            scroll = view.window(scroll + 100.0, 600.0).scroll;
        }
        assert_eq!(scroll, farthest);
        assert_eq!(view.window(scroll, 600.0).end, 10_000_000);
    }

    #[test]
    fn 스크롤을_정수로_맞추는_브라우저에서도_같은_행이_맨_위다() {
        for rows in [1_000, 10_000_000] {
            let mut view = viewport(rows, 38.4);
            let row = rows * 4 / 5 - 1;
            let scroll = view.reveal(row, view.height(), 600.0);
            for given in [scroll, scroll.floor(), scroll.round()] {
                assert_eq!(view.anchor(given).row, row, "{rows} {scroll} {given}");
            }
            assert_eq!(view.anchor(scroll - 2.0).row, row - 1);
        }
    }
}
