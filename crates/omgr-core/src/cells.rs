//! 셀 이동과 범위 선택. 현재 쪽의 행 순번과 열 순번만 다룬다.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

/// 현재 쪽 안의 셀 위치.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cell {
    pub row: u32,
    pub column: u32,
}

/// 직사각형 범위. 양 끝을 포함한다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Area {
    pub top: u32,
    pub left: u32,
    pub bottom: u32,
    pub right: u32,
}

impl Area {
    fn between(a: Cell, b: Cell) -> Self {
        Self {
            top: a.row.min(b.row),
            left: a.column.min(b.column),
            bottom: a.row.max(b.row),
            right: a.column.max(b.column),
        }
    }

    fn contains(&self, cell: Cell) -> bool {
        (self.top..=self.bottom).contains(&cell.row)
            && (self.left..=self.right).contains(&cell.column)
    }

    /// 셀 하나를 뺀 나머지를 겹치지 않는 직사각형으로 나눠 담는다.
    fn without(self, cell: Cell, into: &mut Vec<Area>) {
        if !self.contains(cell) {
            into.push(self);
            return;
        }
        if cell.row > self.top {
            into.push(Area {
                bottom: cell.row - 1,
                ..self
            });
        }
        let line = Area {
            top: cell.row,
            bottom: cell.row,
            ..self
        };
        if cell.column > self.left {
            into.push(Area {
                right: cell.column - 1,
                ..line
            });
        }
        if cell.column < self.right {
            into.push(Area {
                left: cell.column + 1,
                ..line
            });
        }
        if cell.row < self.bottom {
            into.push(Area {
                top: cell.row + 1,
                ..self
            });
        }
    }
}

/// 현재 셀을 옮기는 방법.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Move {
    Up,
    Down,
    Left,
    Right,
    Next,
    Previous,
    RowStart,
    RowEnd,
    First,
    Last,
    PageUp,
    PageDown,
    EdgeUp,
    EdgeDown,
    EdgeLeft,
    EdgeRight,
}

/// 복사할 행과 열. `selected[i][j]`는 `rows[i]`행 `columns[j]`열을 골랐는지다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyGrid {
    pub rows: Vec<u32>,
    pub columns: Vec<u32>,
    pub selected: Vec<Vec<bool>>,
}

/// 마지막 범위를 늘리는 방식.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
enum Shape {
    #[default]
    Cells,
    Rows,
    Columns,
    /// 방금 셀을 빼서 늘릴 범위가 없다.
    Removed,
}

/// 한 쪽의 현재 셀과 선택 범위.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cells {
    rows: u32,
    columns: u32,
    current: Option<Cell>,
    areas: Vec<Area>,
    /// 범위를 늘릴 때 움직이지 않는 셀.
    #[serde(skip)]
    anchor: Cell,
    #[serde(skip)]
    shape: Shape,
}

impl Cells {
    /// 이어 불러와 `at`번째 앞에 행이 끼어들었다. 그 아래에 고정한 행의 셀과 범위는 같은 행을 따라간다.
    pub fn insert_rows(&mut self, at: u32, count: u32) {
        let shift = |row: &mut u32| {
            if *row >= at {
                *row = row.saturating_add(count);
            }
        };
        self.rows = self.rows.saturating_add(count);
        shift(&mut self.anchor.row);
        if let Some(current) = &mut self.current {
            shift(&mut current.row);
        }
        for area in &mut self.areas {
            shift(&mut area.top);
            shift(&mut area.bottom);
        }
    }

    /// 크기가 바뀌면 범위를 비우고 현재 셀을 안쪽으로 옮긴다. 이어 불러와 행만 늘면 그대로 둔다.
    pub fn resize(&mut self, rows: u32, columns: u32) {
        if (rows, columns) == (self.rows, self.columns) {
            return;
        }
        let grown = columns == self.columns && rows > self.rows && self.rows > 0;
        self.rows = rows;
        self.columns = columns;
        if grown {
            return;
        }
        self.areas.clear();
        self.shape = Shape::Cells;
        self.current =
            (rows > 0 && columns > 0).then(|| self.clamp(self.current.unwrap_or_default()));
        self.anchor = self.current.unwrap_or_default();
    }

    /// 범위를 현재 셀 하나로 바꾼다.
    pub fn focus(&mut self, cell: Cell) {
        if self.current.is_none() {
            return;
        }
        let cell = self.clamp(cell);
        self.current = Some(cell);
        self.anchor = cell;
        self.shape = Shape::Cells;
        self.areas = vec![Area::between(cell, cell)];
    }

    /// 기준 셀부터 마지막 범위를 늘린다. 행이나 열을 고른 뒤에는 전체 행과 열을 유지한다.
    pub fn extend(&mut self, cell: Cell) {
        if self.current.is_none() {
            return;
        }
        let cell = self.clamp(cell);
        self.current = Some(cell);
        if self.shape == Shape::Removed {
            // 셀을 뺀 자리에서 포인터가 그대로면 다시 고르지 않는다.
            if cell != self.anchor {
                self.shape = Shape::Cells;
                self.areas.push(Area::between(self.anchor, cell));
            }
            return;
        }
        let mut area = Area::between(self.anchor, cell);
        match self.shape {
            Shape::Rows => (area.left, area.right) = (0, self.columns - 1),
            Shape::Columns => (area.top, area.bottom) = (0, self.rows - 1),
            Shape::Cells | Shape::Removed => {}
        }
        match self.areas.last_mut() {
            Some(last) => *last = area,
            None => self.areas.push(area),
        }
    }

    /// 떨어진 범위를 더한다. 이미 고른 셀이면 뺀다. 하나 남은 셀은 빼지 않는다.
    pub fn add(&mut self, cell: Cell) {
        let Some(current) = self.current else {
            return;
        };
        let cell = self.clamp(cell);
        // 범위를 비운 뒤에도 현재 셀은 고른 것으로 본다.
        if self.areas.is_empty() {
            self.areas.push(Area::between(current, current));
        }
        self.current = Some(cell);
        self.anchor = cell;
        self.shape = Shape::Cells;
        if !self.areas.iter().any(|area| area.contains(cell)) {
            self.areas.push(Area::between(cell, cell));
            return;
        }
        let mut rest = Vec::with_capacity(self.areas.len() + 3);
        for area in &self.areas {
            area.without(cell, &mut rest);
        }
        if !rest.is_empty() {
            self.areas = rest;
            self.shape = Shape::Removed;
        }
    }

    /// 현재 셀을 옮긴다. `extend`면 기준 셀을 두고 범위를 늘린다.
    ///
    /// 옮길 수 없으면 `false`다. 다만 `Next`, `Previous`가 아닌 이동은 현재 셀이 그대로여도
    /// 넓은 범위를 현재 셀 하나로 줄였으면 `true`다.
    pub fn step(&mut self, to: Move, extend: bool, page: u32, empty: &[u32]) -> bool {
        let Some(current) = self.current else {
            return false;
        };
        let target = self.target(current, to, page, empty);
        if target != current {
            if extend {
                self.extend(target);
            } else {
                self.focus(target);
            }
            return true;
        }
        let collapse = !extend
            && !matches!(to, Move::Next | Move::Previous)
            && !self.areas.is_empty()
            && self.areas != [Area::between(current, current)];
        if collapse {
            self.focus(current);
        }
        collapse
    }

    /// `from`행부터 `to`행까지 모든 열을 고른다.
    pub fn select_rows(&mut self, from: u32, to: u32, add: bool) {
        let Some(current) = self.current else {
            return;
        };
        let column = current.column;
        let from = self.clamp(Cell { row: from, column });
        let to = self.clamp(Cell { row: to, column });
        let area = Area {
            top: from.row.min(to.row),
            left: 0,
            bottom: from.row.max(to.row),
            right: self.columns - 1,
        };
        self.select_line(area, from, to, Shape::Rows, add);
    }

    /// `from`열부터 `to`열까지 모든 행을 고른다.
    pub fn select_columns(&mut self, from: u32, to: u32, add: bool) {
        let Some(current) = self.current else {
            return;
        };
        let row = current.row;
        let from = self.clamp(Cell { row, column: from });
        let to = self.clamp(Cell { row, column: to });
        let area = Area {
            top: 0,
            left: from.column.min(to.column),
            bottom: self.rows - 1,
            right: from.column.max(to.column),
        };
        self.select_line(area, from, to, Shape::Columns, add);
    }

    /// 표 전체를 고른다. 현재 셀은 옮기지 않는다.
    pub fn select_all(&mut self) {
        let Some(current) = self.current else {
            return;
        };
        self.anchor = current;
        self.shape = Shape::Cells;
        self.areas = vec![Area {
            top: 0,
            left: 0,
            bottom: self.rows - 1,
            right: self.columns - 1,
        }];
    }

    /// 범위를 비우고 현재 셀은 남긴다. 현재 셀 밖에 고른 것이 없었으면 `false`다.
    pub fn clear(&mut self) -> bool {
        let Some(current) = self.current else {
            return false;
        };
        let changed = !self.areas.is_empty() && self.areas != [Area::between(current, current)];
        self.areas.clear();
        self.anchor = current;
        self.shape = Shape::Cells;
        changed
    }

    pub fn current(&self) -> Option<Cell> {
        self.current
    }

    pub fn areas(&self) -> &[Area] {
        &self.areas
    }

    /// 고른 셀 수. 겹친 셀은 한 번만 센다.
    pub fn count(&self) -> u64 {
        // 범위의 경계로 나눈 가로 띠마다 열 구간을 합친다.
        let edges: BTreeSet<u64> = self
            .areas
            .iter()
            .flat_map(|area| [u64::from(area.top), u64::from(area.bottom) + 1])
            .collect();
        let mut spans: Vec<(u64, u64)> = Vec::with_capacity(self.areas.len());
        let mut total = 0;
        for (&top, &end) in edges.iter().zip(edges.iter().skip(1)) {
            spans.clear();
            spans.extend(
                self.areas
                    .iter()
                    .filter(|area| u64::from(area.top) <= top && top <= u64::from(area.bottom))
                    .map(|area| (u64::from(area.left), u64::from(area.right) + 1)),
            );
            spans.sort_unstable();
            let mut covered = 0;
            let mut width = 0;
            for &(left, right) in &spans {
                width += right.saturating_sub(left.max(covered));
                covered = covered.max(right);
            }
            total += width * (end - top);
        }
        total
    }

    /// `copy_grid`가 만들 칸 수. 떨어진 범위를 함께 고르면 고른 셀보다 훨씬 많을 수 있다.
    pub fn copy_size(&self) -> u64 {
        let union = |mut lines: Vec<(u32, u32)>| {
            lines.sort_unstable();
            let mut next = 0;
            lines.into_iter().fold(0, |sum, (from, to)| {
                let end = u64::from(to) + 1;
                let new = end.saturating_sub(u64::from(from).max(next));
                next = end.max(next);
                sum + new
            })
        };
        let rows: u64 = union(self.areas.iter().map(|a| (a.top, a.bottom)).collect());
        let columns: u64 = union(self.areas.iter().map(|a| (a.left, a.right)).collect());
        rows.saturating_mul(columns)
    }

    /// 고른 행과 열을 차례로 모은다. 범위를 비운 상태에서는 현재 셀 하나다.
    /// 표가 비었으면 `None`이다. 크기는 `copy_size`로 먼저 확인한다.
    pub fn copy_grid(&self) -> Option<CopyGrid> {
        let current = self.current?;
        let fallback = [Area::between(current, current)];
        let areas: &[Area] = if self.areas.is_empty() {
            &fallback
        } else {
            &self.areas
        };
        let rows: BTreeSet<u32> = areas.iter().flat_map(|a| a.top..=a.bottom).collect();
        let columns: BTreeSet<u32> = areas.iter().flat_map(|a| a.left..=a.right).collect();
        let rows: Vec<u32> = rows.into_iter().collect();
        let columns: Vec<u32> = columns.into_iter().collect();
        let mut selected = vec![vec![false; columns.len()]; rows.len()];
        for area in areas {
            let top = rows.partition_point(|&row| row < area.top);
            let bottom = rows.partition_point(|&row| row <= area.bottom);
            let left = columns.partition_point(|&column| column < area.left);
            let right = columns.partition_point(|&column| column <= area.right);
            for line in &mut selected[top..bottom] {
                line[left..right].fill(true);
            }
        }
        Some(CopyGrid {
            rows,
            columns,
            selected,
        })
    }

    /// 표가 비어 있지 않을 때만 부른다.
    fn clamp(&self, cell: Cell) -> Cell {
        Cell {
            row: cell.row.min(self.rows.saturating_sub(1)),
            column: cell.column.min(self.columns.saturating_sub(1)),
        }
    }

    fn select_line(&mut self, area: Area, from: Cell, to: Cell, shape: Shape, add: bool) {
        if !add {
            self.areas.clear();
        }
        self.areas.push(area);
        self.anchor = from;
        self.current = Some(to);
        self.shape = shape;
    }

    fn target(&self, from: Cell, to: Move, page: u32, empty: &[u32]) -> Cell {
        let Cell { row, column } = from;
        let last_row = self.rows.saturating_sub(1);
        let last_column = self.columns.saturating_sub(1);
        let at = |row, column| Cell { row, column };
        let up = |index: u32| at(index, column);
        let across = |index: u32| at(row, index);
        match to {
            Move::Up => up(row.saturating_sub(1)),
            Move::Down => up(row.saturating_add(1).min(last_row)),
            Move::Left => across(column.saturating_sub(1)),
            Move::Right => across(column.saturating_add(1).min(last_column)),
            Move::Next if column < last_column => across(column + 1),
            Move::Next if row < last_row => at(row + 1, 0),
            Move::Previous if column > 0 => across(column - 1),
            Move::Previous if row > 0 => at(row - 1, last_column),
            Move::Next | Move::Previous => from,
            Move::RowStart => across(0),
            Move::RowEnd => across(last_column),
            Move::First => at(0, 0),
            Move::Last => at(last_row, last_column),
            Move::PageUp => up(row.saturating_sub(page.max(1))),
            Move::PageDown => up(row.saturating_add(page.max(1)).min(last_row)),
            Move::EdgeUp => up(edge(row, 0, empty)),
            Move::EdgeDown => up(edge(row, last_row, empty)),
            Move::EdgeLeft => across(edge(column, 0, empty)),
            Move::EdgeRight => across(edge(column, last_column, empty)),
        }
    }
}

/// 엑셀의 Ctrl+방향키. `from`에서 `end`쪽으로 갈 때 멈추는 순번이다.
/// `empty`는 움직이는 줄에서 값이 없는 순번을 작은 것부터 늘어놓은 것이다. 전체 셀 수와 무관하게 끝난다.
fn edge(from: u32, end: u32, empty: &[u32]) -> u32 {
    if from == end {
        return from;
    }
    let forward = end > from;
    let toward = |index: u32| if forward { index + 1 } else { index - 1 };
    let blank = |index: u32| empty.binary_search(&index).is_ok();
    let mut index = toward(from);
    if blank(from) || blank(index) {
        while index != end && blank(index) {
            index = toward(index);
        }
        return index;
    }
    let at = empty.partition_point(|&other| other < from);
    let stop = if forward {
        empty.get(at).filter(|&&other| other <= end)
    } else {
        at.checked_sub(1).and_then(|before| empty.get(before))
    };
    match stop {
        Some(&stop) if forward => stop - 1,
        Some(&stop) => stop + 1,
        None => end,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(row: u32, column: u32) -> Cell {
        Cell { row, column }
    }

    fn area(top: u32, left: u32, bottom: u32, right: u32) -> Area {
        Area {
            top,
            left,
            bottom,
            right,
        }
    }

    fn table(rows: u32, columns: u32) -> Cells {
        let mut cells = Cells::default();
        cells.resize(rows, columns);
        cells
    }

    fn step(cells: &mut Cells, to: Move, extend: bool) -> bool {
        cells.step(to, extend, 3, &[])
    }

    #[test]
    fn empty_tables_ignore_every_operation() {
        for (rows, columns) in [(0, 0), (0, 3), (3, 0)] {
            let mut cells = table(rows, columns);
            cells.focus(at(1, 1));
            cells.extend(at(1, 1));
            cells.add(at(1, 1));
            cells.select_rows(0, 1, false);
            cells.select_columns(0, 1, true);
            cells.select_all();
            assert!(!step(&mut cells, Move::Down, false));
            assert!(!cells.clear());
            assert_eq!(cells.current(), None);
            assert!(cells.areas().is_empty());
            assert_eq!(cells.count(), 0);
            assert_eq!(cells.copy_grid(), None);
        }
    }

    #[test]
    fn outside_input_is_clamped() {
        let mut cells = table(3, 4);
        cells.focus(at(99, 99));
        assert_eq!(cells.current(), Some(at(2, 3)));
        cells.select_rows(99, 1, false);
        assert_eq!(cells.areas(), [area(1, 0, 2, 3)]);
        cells.select_columns(99, 99, false);
        assert_eq!(cells.areas(), [area(0, 3, 2, 3)]);
    }

    #[test]
    fn resize_clears_ranges_only_when_size_changes() {
        let mut cells = table(5, 5);
        cells.focus(at(4, 4));
        cells.resize(5, 5);
        assert_eq!(cells.areas().len(), 1);
        cells.resize(9, 5);
        assert_eq!(cells.areas().len(), 1);
        cells.resize(2, 3);
        assert_eq!(cells.current(), Some(at(1, 2)));
        assert!(cells.areas().is_empty());
        cells.resize(0, 3);
        assert_eq!(cells.current(), None);
        cells.resize(2, 3);
        assert_eq!(cells.current(), Some(at(0, 0)));
    }

    #[test]
    fn moves_and_page_boundaries() {
        let mut cells = table(10, 4);
        for (to, expected) in [
            (Move::Down, at(1, 0)),
            (Move::Right, at(1, 1)),
            (Move::RowEnd, at(1, 3)),
            (Move::Next, at(2, 0)),
            (Move::Previous, at(1, 3)),
            (Move::RowStart, at(1, 0)),
            (Move::PageDown, at(4, 0)),
            (Move::Last, at(9, 3)),
            (Move::PageUp, at(6, 3)),
            (Move::Up, at(5, 3)),
            (Move::Left, at(5, 2)),
            (Move::First, at(0, 0)),
        ] {
            assert!(step(&mut cells, to, false), "{to:?}");
            assert_eq!(cells.current(), Some(expected), "{to:?}");
        }
        assert!(!step(&mut cells, Move::Previous, false));
        assert!(!step(&mut cells, Move::Up, false));
        cells.focus(at(9, 3));
        assert!(!step(&mut cells, Move::Next, false));
        assert!(!step(&mut cells, Move::PageDown, false));
    }

    #[test]
    fn blocked_arrow_collapses_range_but_tab_does_not() {
        let mut cells = table(3, 3);
        cells.focus(at(0, 2));
        cells.extend(at(0, 0));
        assert!(step(&mut cells, Move::Left, false));
        assert_eq!(cells.areas(), [area(0, 0, 0, 0)]);
        cells.focus(at(2, 0));
        cells.extend(at(2, 2));
        assert!(!step(&mut cells, Move::Next, false));
        assert_eq!(cells.areas(), [area(2, 0, 2, 2)]);
    }

    #[test]
    fn edge_moves_follow_filled_runs() {
        // 10칸 가운데 비어 있는 자리다.
        let empty = [3, 4, 6, 9];
        let mut cells = table(1, 10);
        for expected in [2, 5, 7, 8, 9] {
            assert!(cells.step(Move::EdgeRight, false, 1, &empty));
            assert_eq!(cells.current(), Some(at(0, expected)));
        }
        assert!(!cells.step(Move::EdgeRight, false, 1, &empty));
        for expected in [8, 7, 5, 2, 0] {
            assert!(cells.step(Move::EdgeLeft, false, 1, &empty));
            assert_eq!(cells.current(), Some(at(0, expected)));
        }
        let mut cells = table(10, 1);
        assert!(cells.step(Move::EdgeDown, false, 1, &empty));
        assert!(cells.step(Move::EdgeDown, false, 1, &empty));
        assert_eq!(cells.current(), Some(at(5, 0)));
        assert!(cells.step(Move::EdgeUp, false, 1, &empty));
        assert_eq!(cells.current(), Some(at(2, 0)));
    }

    #[test]
    fn inserted_rows_push_down_the_cells_below() {
        let mut cells = table(5, 2);
        cells.focus(at(4, 1));
        cells.insert_rows(4, 10);
        assert_eq!(cells.current(), Some(at(14, 1)));
        assert!(!cells.step(Move::Down, false, 1, &[]));
        cells.focus(at(2, 0));
        cells.extend(at(14, 0));
        cells.insert_rows(14, 5);
        assert_eq!(cells.areas(), [area(2, 0, 19, 0)]);
    }

    #[test]
    fn copy_size_counts_the_gaps_between_ranges() {
        let mut cells = table(90_000, 1000);
        assert_eq!(cells.copy_size(), 0);
        cells.focus(at(0, 0));
        cells.extend(at(89_999, 0));
        assert_eq!(cells.copy_size(), 90_000);
        cells.add(at(0, 1));
        cells.extend(at(0, 999));
        assert_eq!(cells.copy_size(), 90_000_000);
    }

    #[test]
    fn extending_keeps_the_anchor() {
        let mut cells = table(5, 5);
        cells.focus(at(2, 2));
        step(&mut cells, Move::Down, true);
        step(&mut cells, Move::Right, true);
        assert_eq!(cells.areas(), [area(2, 2, 3, 3)]);
        step(&mut cells, Move::First, true);
        assert_eq!(cells.areas(), [area(0, 0, 2, 2)]);
        assert_eq!(cells.current(), Some(at(0, 0)));
    }

    #[test]
    fn extending_keeps_whole_rows_and_columns() {
        let mut cells = table(6, 4);
        cells.focus(at(2, 1));
        cells.select_rows(2, 2, false);
        assert_eq!(cells.current(), Some(at(2, 1)));
        step(&mut cells, Move::Down, true);
        assert_eq!(cells.areas(), [area(2, 0, 3, 3)]);
        cells.select_columns(1, 2, false);
        step(&mut cells, Move::Right, true);
        assert_eq!(cells.areas(), [area(0, 1, 5, 3)]);
    }

    #[test]
    fn separate_ranges_and_removal() {
        let mut cells = table(5, 5);
        cells.focus(at(0, 0));
        cells.add(at(2, 2));
        cells.extend(at(3, 3));
        assert_eq!(cells.areas(), [area(0, 0, 0, 0), area(2, 2, 3, 3)]);
        cells.add(at(2, 3));
        assert_eq!(cells.count(), 4);
        // 뺀 셀 위에서 포인터가 머물러도 다시 고르지 않는다.
        cells.extend(at(2, 3));
        assert_eq!(cells.count(), 4);
    }

    #[test]
    fn removing_the_middle_splits_into_four() {
        let mut cells = table(3, 3);
        cells.select_all();
        cells.add(at(1, 1));
        assert_eq!(cells.areas().len(), 4);
        assert_eq!(cells.count(), 8);
    }

    #[test]
    fn last_selected_cell_stays() {
        let mut cells = table(3, 3);
        cells.focus(at(1, 1));
        cells.add(at(1, 1));
        assert_eq!(cells.areas(), [area(1, 1, 1, 1)]);
    }

    #[test]
    fn current_cell_counts_as_selected_after_clearing() {
        let mut cells = table(3, 3);
        cells.focus(at(1, 1));
        assert!(!cells.clear());
        assert!(cells.areas().is_empty());
        let grid = cells.copy_grid();
        assert_eq!(grid.map(|g| (g.rows, g.columns)), Some((vec![1], vec![1])));
        cells.add(at(2, 2));
        assert_eq!(cells.areas(), [area(1, 1, 1, 1), area(2, 2, 2, 2)]);
        assert!(cells.clear());
        assert_eq!(cells.current(), Some(at(2, 2)));
    }

    #[test]
    fn copy_grid_skips_unselected_lines() {
        let mut cells = table(6, 6);
        cells.focus(at(4, 4));
        cells.add(at(1, 1));
        let grid = cells.copy_grid();
        assert_eq!(
            grid,
            Some(CopyGrid {
                rows: vec![1, 4],
                columns: vec![1, 4],
                selected: vec![vec![true, false], vec![false, true]],
            })
        );
    }

    #[test]
    fn count_merges_overlaps() {
        let mut cells = table(500, 400);
        cells.select_rows(0, 99, false);
        cells.select_columns(0, 9, true);
        cells.select_rows(50, 149, true);
        assert_eq!(cells.count(), 150 * 400 + 350 * 10);
        for row in 0..40 {
            cells.select_rows(row, row + 1, true);
        }
        assert_eq!(cells.count(), 150 * 400 + 350 * 10);
    }

    #[test]
    fn count_does_not_overflow_on_huge_tables() {
        let mut cells = table(u32::MAX, u32::MAX);
        cells.select_all();
        assert_eq!(cells.count(), u64::from(u32::MAX) * u64::from(u32::MAX));
    }

    #[test]
    fn serializes_in_camel_case() {
        assert_eq!(
            serde_json::to_string(&Move::RowStart).ok().as_deref(),
            Some("\"rowStart\"")
        );
        let mut cells = table(2, 2);
        cells.focus(at(0, 1));
        assert_eq!(
            serde_json::to_string(&cells).ok().as_deref(),
            Some(concat!(
                r#"{"rows":2,"columns":2,"current":{"row":0,"column":1},"#,
                r#""areas":[{"top":0,"left":1,"bottom":0,"right":1}]}"#
            ))
        );
    }
}
