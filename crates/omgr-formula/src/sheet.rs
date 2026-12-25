//! 행, 열과 수식을 담고 바뀐 셀에 기대는 수식만 다시 계산한다.

use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::hash::{BuildHasherDefault, Hasher};
use std::rc::Rc;
use std::sync::Arc;

use crate::ast::{Cell, ColumnId, Expr, Fixed, Node, Notation, Reference, RowId, RowOf};
use crate::decimal::{Decimal, Rounding};
use crate::eval::{Digest, DigestKey, Evaluator, round};
use crate::functions::Function;
use crate::layout::{Layout, Presence, column_letters};
use crate::limits::Limits;
use crate::links::{Link, LinkedRange, Links, is_linked};
use crate::parse::{ParseError, Parser, Target};
use crate::render::render;
use crate::token::Span;
use crate::value::{ErrorCode, Value};

/// 순서를 정할 때 열 하나의 모든 셀을 대신하는 행
const EVERY: RowId = RowId(u32::MAX);

/// 번호로 된 키만 담아 빠르게 섞는다.
#[derive(Default)]
struct IdHasher(u64);

impl Hasher for IdHasher {
    fn finish(&self) -> u64 {
        self.0
    }

    fn write(&mut self, bytes: &[u8]) {
        for byte in bytes {
            self.write_u32((*byte).into());
        }
    }

    fn write_u32(&mut self, value: u32) {
        self.0 = (self.0.rotate_left(5) ^ u64::from(value)).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
}

type Quick = BuildHasherDefault<IdHasher>;
type CellMap<T> = HashMap<Cell, T, Quick>;
type CellSet = HashSet<Cell, Quick>;

/// 엔진 전체의 설정.
#[derive(Clone, Debug, Default)]
pub struct Settings {
    /// 빈 셀이 든 산술을 오류로 본다.
    pub strict: bool,
    /// 숫자처럼 적은 글자를 숫자로 바꿔 계산한다.
    pub coerce: bool,
    /// 범위의 끝 바로 다음에 넣은 행과 열도 범위에 넣는다.
    pub extend: bool,
    /// `ROUND`의 반올림 방식
    pub round_function: Rounding,
    /// 쓸 수 있는 함수. 없으면 모두다.
    pub allowed: Option<Vec<Function>>,
    pub limits: Limits,
}

impl Settings {
    pub(crate) fn allows(&self, function: Function) -> bool {
        self.allowed
            .as_ref()
            .is_none_or(|allowed| allowed.contains(&function))
    }
}

/// 열의 계산 방식.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Numeric {
    /// 십진수로 계산한다. 끄면 정수와 부동소수점이다.
    pub decimal: bool,
    /// 결과를 실제로 맞출 소수점 아래 자릿수. 표시 자릿수와 다르다.
    pub digits: Option<i32>,
    pub rounding: Rounding,
}

/// 수식 하나. 셀이나 열 전체에 둔다.
#[derive(Debug)]
struct Formula {
    node: Node,
}

/// 기대는 쪽. 열 전체의 수식이면 그 열의 모든 행이다.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Dependent {
    Cell(Cell),
    Column(ColumnId),
}

#[derive(Debug, Default)]
struct Column {
    numeric: Numeric,
    formula: Option<Rc<Formula>>,
    values: Vec<Value>,
    /// 이 열에 수식이 든 셀의 수
    formulas: usize,
    denied: bool,
    /// 같은 행에서 이 열을 읽는 계산 열
    local: Vec<ColumnId>,
    /// 이 열의 범위를 읽는 수식. 행이 없으면 모든 행이다.
    ranged: Vec<(Option<Arc<HashSet<RowId>>>, Dependent)>,
}

/// 한 번의 재계산에 쓸 시간. 주소를 찾고 순서를 정하고 계산하는 반복이 모두 여기에 걸음을 적는다.
/// 나눠 세면 짧은 반복이 여러 번일 때 시계를 보지 않으므로 하나를 끝까지 넘겨 쓴다.
struct Budget {
    started: f64,
    deadline: f64,
    /// 마지막으로 시계를 본 뒤의 걸음
    steps: usize,
    /// 다 썼다. 한번 다 쓰면 남은 일을 모두 그만둔다.
    spent: bool,
}

impl Budget {
    /// 시계를 보는 걸음의 간격
    const EVERY: usize = 1_024;
    /// 식 하나를 다시 읽는 일은 셀 하나를 지나는 것보다 무겁다.
    const PARSE: usize = 64;

    fn new(started: f64, limit: f64) -> Self {
        Self {
            started,
            deadline: started + limit,
            steps: 0,
            spent: false,
        }
    }

    /// 편집처럼 멈출 수 없는 일에 쓴다.
    fn endless() -> Self {
        Self::new(0.0, f64::INFINITY)
    }

    /// 걸음을 적고 시간을 다 썼는지 돌려준다.
    fn spend(&mut self, clock: &dyn Fn() -> f64, steps: usize) -> bool {
        self.steps += steps;
        if self.steps >= Self::EVERY {
            self.look(clock);
        }
        self.spent
    }

    /// 지금 시계를 본다.
    fn look(&mut self, clock: &dyn Fn() -> f64) -> bool {
        self.steps = 0;
        self.spent = self.spent || clock() > self.deadline;
        self.spent
    }
}

/// 되돌릴 때 쓰는 앞의 상태.
enum Change {
    Value(Cell, Value),
    Formula(Cell, Option<Rc<Formula>>),
    ColumnFormula(ColumnId, Option<Rc<Formula>>),
    Name(Arc<str>, Option<Reference>),
    Row(RowId, Presence),
    /// 오류가 난 자리와 정밀도 표시
    Note(Cell, Option<usize>, bool),
}

/// 한 번의 재계산.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Recalculation {
    /// 다시 계산한 셀. 계산한 순서다.
    pub cells: Vec<Cell>,
    pub elapsed_ms: f64,
    /// 전체 시간의 한도를 넘겨 멈췄다. 남은 셀은 `#TIMEOUT!`이다.
    pub stopped: bool,
}

/// 미리보기에서 계산할 범위.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Reach {
    /// 달라지는 셀 모두
    #[default]
    All,
    /// 새로 적은 수식만. 나머지는 `pending`으로 알린다.
    Own,
}

/// 변경을 넣어 본 결과.
#[derive(Clone, Debug, PartialEq)]
pub struct Preview {
    /// 다시 계산한 셀과 그 값
    pub values: Vec<(Cell, Value)>,
    /// 달라질 수 있지만 계산하지 않은 셀
    pub pending: Vec<Cell>,
    /// 끝자리를 잃었을 수 있는 결과
    pub approximate: Vec<Cell>,
    pub calculation: Recalculation,
}

/// 저장하지 않고 견주어 볼 변경.
#[derive(Clone, Debug)]
pub enum Edit<'a> {
    /// 새 행. 자리를 적으면 두 이웃을 품은 범위에 들어간다.
    Row {
        row: &'a str,
        beside: Option<Beside<'a>>,
    },
    Value {
        row: &'a str,
        column: &'a str,
        value: Value,
    },
    Formula {
        row: &'a str,
        column: &'a str,
        text: &'a str,
        targets: Option<&'a [StoredTarget]>,
    },
}

/// 새 행이나 열을 둘 자리.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Beside<'a> {
    First,
    Last,
    Before(&'a str),
    After(&'a str),
}

impl Beside<'_> {
    /// 새것을 뺀 순서에서의 자리. 옆에 둘 것이 없으면 맨 끝이다.
    fn place(self, count: usize, place: impl Fn(&str) -> Option<usize>) -> usize {
        match self {
            Self::First => 0,
            Self::Last => count,
            Self::Before(key) => place(key).unwrap_or(count),
            Self::After(key) => place(key).map_or(count, |at| at + 1),
        }
        .min(count)
    }
}

/// 수식과 함께 저장하는 참조 대상. 행과 열의 키로 적는다.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StoredTarget {
    Lost(ErrorCode),
    Current(String),
    Cell {
        row: String,
        column: String,
    },
    Range {
        rows: Vec<String>,
        columns: Vec<String>,
    },
    Columns(Vec<String>),
}

/// 화면이 참조의 테두리를 그릴 자리.
#[derive(Clone, Debug, PartialEq)]
pub struct ReferenceSpan {
    /// 수식 글자의 자리
    pub span: Span,
    /// 가리키는 행. 비었으면 모든 행이다.
    pub rows: Vec<RowId>,
    pub columns: Vec<ColumnId>,
    pub every_row: bool,
}

/// 보여 줄 수식.
#[derive(Clone, Debug, PartialEq)]
pub struct Described {
    pub text: String,
    pub references: Vec<ReferenceSpan>,
    pub targets: Vec<StoredTarget>,
    /// 오류가 난 자리
    pub failure: Option<Span>,
}

pub struct Sheet {
    pub(crate) layout: Layout,
    pub(crate) settings: Settings,
    clock: Box<dyn Fn() -> f64>,
    columns: Vec<Column>,
    formulas: CellMap<Rc<Formula>>,
    /// 셀 하나를 읽는 수식
    points: CellMap<Vec<Dependent>>,
    names: HashMap<Arc<str>, Reference>,
    denied: CellSet,
    links: Links,
    /// 한 번 계산하는 동안 전체 열을 훑은 결과. 읽는 열은 모두 먼저 계산하므로 그동안 바뀌지 않는다.
    digests: RefCell<Option<HashMap<DigestKey, Digest>>>,
    /// 모든 행을 받았는지. 아니면 전체 열을 계산하지 않는다.
    pub(crate) complete: bool,
    dirty: CellSet,
    /// 모든 행을 이미 `dirty`에 넣은 계산 열. 셀이 바뀔 때마다 다시 훑지 않는다.
    marked: HashSet<ColumnId>,
    approximate: CellSet,
    /// 오류가 난 자리. 저장한 수식 나무의 조각 순번이다.
    failures: CellMap<usize>,
    log: Option<Vec<Change>>,
    /// 아직 받지 않은 행의 주소를 적은 식이 있는지
    unresolved: bool,
    /// 마지막으로 주소를 찾아본 뒤에 행이나 그런 식이 더해졌는지
    unsettled: bool,
}

const NOTHING: Value = Value::Empty;

#[cfg(not(target_arch = "wasm32"))]
fn system_clock() -> Box<dyn Fn() -> f64> {
    let start = std::time::Instant::now();
    Box::new(move || start.elapsed().as_secs_f64() * 1_000.0)
}

/// 브라우저에서는 [`Sheet::with_clock`]으로 시계를 준다. 없으면 시간 한도를 보지 않는다.
#[cfg(target_arch = "wasm32")]
fn system_clock() -> Box<dyn Fn() -> f64> {
    Box::new(|| 0.0)
}

impl Default for Sheet {
    fn default() -> Self {
        Self::new(Settings::default())
    }
}

impl Sheet {
    #[must_use]
    pub fn new(settings: Settings) -> Self {
        Self::with_clock(settings, system_clock())
    }

    /// `clock`은 밀리초를 돌려준다.
    #[must_use]
    pub fn with_clock(settings: Settings, clock: Box<dyn Fn() -> f64>) -> Self {
        Self {
            layout: Layout::default(),
            settings,
            links: Links::default(),
            digests: RefCell::new(None),
            clock,
            columns: Vec::new(),
            formulas: CellMap::default(),
            points: CellMap::default(),
            names: HashMap::new(),
            denied: CellSet::default(),
            complete: true,
            dirty: CellSet::default(),
            marked: HashSet::new(),
            approximate: CellSet::default(),
            failures: CellMap::default(),
            log: None,
            unresolved: false,
            unsettled: false,
        }
    }

    pub(crate) fn now(&self) -> f64 {
        (self.clock)()
    }

    // ── 열과 행 ───────────────────────────────────────────

    /// 열을 더하거나 제목과 계산 방식을 바꾼다. 제목을 바꿔도 이미 묶은 참조는 그대로다.
    pub fn set_column(&mut self, key: &str, title: &str, numeric: Numeric) -> ColumnId {
        let id = self.layout.add_column(key, title);
        let restored = self.layout.restore_column(id);
        if self.columns.len() <= id.index() {
            self.columns.resize_with(id.index() + 1, Column::default);
        }
        if self.columns[id.index()].numeric != numeric {
            self.columns[id.index()].numeric = numeric;
            self.touch_column(id);
        } else if restored {
            // 없앤 동안 `#REF!`가 된 수식이 다시 읽는다.
            self.touch_column(id);
        }
        id
    }

    /// 열을 없앤다. 가리키던 참조는 `#REF!`가 되고 범위에서는 빠진다. 다시 더하면 돌아온다.
    pub fn remove_column(&mut self, key: &str) -> bool {
        let Some(id) = self.layout.live_column(key) else {
            return false;
        };
        self.touch_column(id);
        self.layout.remove_column(id);
        true
    }

    /// 화면의 왼쪽부터 적은 순서. 적지 않은 열은 뒤에 둔다. 묶어 둔 참조는 바뀌지 않는다.
    pub fn order_columns<'k>(&mut self, keys: impl IntoIterator<Item = &'k str>) {
        let ids: Vec<ColumnId> = keys
            .into_iter()
            .filter_map(|key| self.layout.live_column(key))
            .collect();
        self.layout.order_columns(ids.into_iter());
    }

    /// 화면의 위부터 적은 순서. 적지 않은 행은 뒤에 둔다. 묶어 둔 참조는 바뀌지 않는다.
    pub fn order_rows<'k>(&mut self, keys: impl IntoIterator<Item = &'k str>) {
        let ids: Vec<RowId> = keys
            .into_iter()
            .filter_map(|key| self.layout.row(key))
            .collect();
        self.layout.order_rows(ids.into_iter());
    }

    /// 자료의 행을 뒤에 더한다. 이미 있으면 그 행이다.
    pub fn add_row(&mut self, key: &str) -> RowId {
        let before = self
            .layout
            .row(key)
            .map_or(Presence::Removed, |id| self.layout.presence(id));
        let (id, fresh) = self.layout.add_row(key, Presence::Here);
        if fresh {
            if let Some(log) = &mut self.log {
                log.push(Change::Row(id, before));
            }
            self.arrived(id);
        }
        id
    }

    /// 화면의 위부터 적은 순서와 그 행 번호(0부터). 앞의 쪽을 받지 않은 표에서도 화면의 번호로 읽고 적는다.
    pub fn number_rows<'k>(&mut self, rows: impl IntoIterator<Item = (&'k str, u32)>) {
        let (ids, numbers): (Vec<RowId>, Vec<u32>) = rows
            .into_iter()
            .filter_map(|(key, number)| Some((self.row(key)?, number)))
            .unzip();
        self.layout.number_rows(&ids, &numbers);
        self.unsettled = true;
    }

    /// 있던 행 사이에 새 행을 넣는다. 두 이웃을 모두 품은 범위는 새 행까지 넓어진다.
    /// 참조가 넓어진 셀을 함께 돌려준다.
    pub fn insert_row(&mut self, key: &str, beside: Beside<'_>) -> (RowId, Vec<Cell>) {
        let id = self.add_row(key);
        let place = |key: &str| {
            self.layout
                .row(key)
                .and_then(|id| self.layout.row_place(id))
        };
        let mut order = self.layout.row_order.clone();
        order.retain(|other| *other != id);
        let at = beside.place(order.len(), place);
        let before = at.checked_sub(1).map(|at| order[at]);
        let next = order.get(at).copied();
        order.insert(at, id);
        self.layout.order_rows(order.into_iter());
        let extend = self.settings.extend;
        let here: HashSet<RowId> = self.layout.row_order.iter().copied().collect();
        let live = |row: RowId| here.contains(&row);
        let grown = self.stretch(&mut |reference| match reference {
            Reference::Range { rows, .. } => join(rows, id, before, next, extend, &live),
            _ => false,
        });
        (id, grown)
    }

    /// 있던 열 사이에 새 열을 넣는다. 두 이웃을 모두 품은 범위는 새 열까지 넓어진다.
    /// 참조가 넓어진 셀을 함께 돌려준다.
    pub fn insert_column(
        &mut self,
        key: &str,
        title: &str,
        numeric: Numeric,
        beside: Beside<'_>,
    ) -> (ColumnId, Vec<Cell>) {
        let id = self.set_column(key, title, numeric);
        let place = |key: &str| {
            self.layout
                .live_column(key)
                .and_then(|id| self.layout.column_place(id))
        };
        let mut order = self.layout.column_order.clone();
        order.retain(|other| *other != id);
        let at = beside.place(order.len(), place);
        let before = at.checked_sub(1).map(|at| order[at]);
        let next = order.get(at).copied();
        order.insert(at, id);
        self.layout.order_columns(order.into_iter());
        let extend = self.settings.extend;
        let here = self.layout.column_order.clone();
        let live = |column: ColumnId| here.contains(&column);
        let grown = self.stretch(&mut |reference| match reference {
            Reference::Range { columns, .. } | Reference::Columns { columns, .. } => {
                join(columns, id, before, next, extend, &live)
            }
            _ => false,
        });
        (id, grown)
    }

    /// 행을 지운다. 가리키던 참조는 `#REF!`가 되고 범위에서는 빠진다. 같은 키로 다시 더하면 돌아온다.
    pub fn remove_rows<'k>(&mut self, keys: impl IntoIterator<Item = &'k str>) {
        let gone: HashSet<RowId> = keys
            .into_iter()
            .filter_map(|key| self.layout.row(key))
            .filter(|id| self.layout.presence(*id) != Presence::Removed)
            .collect();
        for id in &gone {
            self.touch_row(*id);
        }
        self.layout
            .drop_rows(&gone.iter().copied().collect::<Vec<_>>());
        self.dirty.retain(|cell| !gone.contains(&cell.row));
    }

    /// 저장한 새 행이 받은 키로 바꾼다.
    pub fn rename_row(&mut self, from: &str, to: &str) -> bool {
        self.layout.rename_row(from, to)
    }

    fn arrived(&mut self, id: RowId) {
        for index in 0..self.columns.len() {
            let column = ColumnId(u32::try_from(index).unwrap_or(u32::MAX));
            let cell = Cell { row: id, column };
            if self.formula_at(cell).is_some() {
                self.dirty.insert(cell);
            }
        }
        self.unsettled = true;
        self.touch_row(id);
    }

    /// 그 행의 셀을 읽는 수식을 다시 계산하게 한다.
    fn touch_row(&mut self, id: RowId) {
        for index in 0..self.columns.len() {
            self.touch(Cell {
                row: id,
                column: ColumnId(u32::try_from(index).unwrap_or(u32::MAX)),
            });
        }
    }

    fn touch_column(&mut self, id: ColumnId) {
        let rows = self.layout.row_order.clone();
        for row in rows {
            let cell = Cell { row, column: id };
            if self.formula_at(cell).is_some() {
                self.dirty.insert(cell);
            }
            self.touch(cell);
        }
    }

    #[must_use]
    pub fn row(&self, key: &str) -> Option<RowId> {
        self.layout
            .row(key)
            .filter(|id| self.layout.presence(*id) == Presence::Here)
    }

    #[must_use]
    pub fn column(&self, key: &str) -> Option<ColumnId> {
        self.layout.live_column(key)
    }

    #[must_use]
    pub fn cell(&self, row: &str, column: &str) -> Option<Cell> {
        Some(Cell {
            row: self.row(row)?,
            column: self.column(column)?,
        })
    }

    #[must_use]
    pub fn row_key(&self, id: RowId) -> &str {
        self.layout.row_key(id)
    }

    #[must_use]
    pub fn column_key(&self, id: ColumnId) -> &str {
        &self.layout.columns[id.index()].key
    }

    /// 화면의 위부터 놓인 행.
    #[must_use]
    pub fn rows(&self) -> &[RowId] {
        &self.layout.row_order
    }

    pub(crate) fn is_removed(&self, id: RowId) -> bool {
        self.layout.presence(id) == Presence::Removed
    }

    pub(crate) fn is_column_removed(&self, id: ColumnId) -> bool {
        self.layout.column_place(id).is_none()
    }

    pub(crate) fn numeric(&self, id: ColumnId) -> Numeric {
        self.columns[id.index()].numeric
    }

    /// 모든 행을 받았는지 정한다. 받지 않은 행이 있으면 전체 열의 계산은 `#N/A`다.
    pub fn set_complete(&mut self, complete: bool) {
        self.layout.partial = !complete;
        self.unsettled = true;
        if self.complete != complete {
            self.complete = complete;
            for index in 0..self.columns.len() {
                let wide: Vec<Dependent> = self.columns[index]
                    .ranged
                    .iter()
                    .filter(|(rows, _)| rows.is_none())
                    .map(|(_, dependent)| *dependent)
                    .collect();
                for dependent in wide {
                    self.mark(dependent);
                }
            }
        }
    }

    // ── 값 ───────────────────────────────────────────────

    /// 값을 넣는다. 그 셀의 수식은 없앤다. 표에 없는 셀이면 `false`다.
    pub fn set_value(&mut self, row: &str, column: &str, value: Value) -> bool {
        let Some(cell) = self.cell(row, column) else {
            return false;
        };
        self.put_value(cell, value);
        true
    }

    /// 번호로 값을 넣는다. 자료를 한꺼번에 넣을 때 쓴다.
    pub fn put_value(&mut self, cell: Cell, value: Value) {
        self.put_formula(cell, None);
        if self.columns[cell.column.index()].formula.is_some() {
            // 계산 열의 값은 수식이 정한다.
            return;
        }
        let value = self.normal(cell.column, value);
        if self.stored(cell) != &value {
            self.store(cell, value);
            self.touch(cell);
        }
    }

    /// 십진수 열의 숫자는 화면에 적힌 자릿수 그대로 읽는다.
    fn normal(&self, column: ColumnId, value: Value) -> Value {
        if !self.numeric(column).decimal {
            return value;
        }
        let read = match &value {
            Value::Integer(number) => Some(Decimal::from(*number)),
            Value::Float(number) => Decimal::from_f64(*number),
            Value::Text(text) => Decimal::parse(text.trim()),
            _ => None,
        };
        read.map_or(value, Value::Decimal)
    }

    fn stored(&self, cell: Cell) -> &Value {
        self.columns[cell.column.index()]
            .values
            .get(cell.row.index())
            .unwrap_or(&NOTHING)
    }

    fn store(&mut self, cell: Cell, value: Value) {
        let count = self.layout.row_count();
        let values = &mut self.columns[cell.column.index()].values;
        if values.len() <= cell.row.index() {
            values.resize(count.max(cell.row.index() + 1), Value::Empty);
        }
        let before = std::mem::replace(&mut values[cell.row.index()], value);
        if let Some(log) = &mut self.log {
            log.push(Change::Value(cell, before));
        }
    }

    /// 지금 값. 볼 수 없는 셀은 `#PERMISSION!`이다.
    #[must_use]
    pub fn value(&self, row: &str, column: &str) -> Option<Value> {
        self.cell(row, column).map(|cell| self.value_at(cell))
    }

    #[must_use]
    pub fn value_at(&self, cell: Cell) -> Value {
        match self.readable(cell) {
            Ok(value) => value.clone(),
            Err(code) => Value::Error(code),
        }
    }

    pub(crate) fn readable(&self, cell: Cell) -> Result<&Value, ErrorCode> {
        if is_linked(cell.column) {
            return self.links.value(cell);
        }
        if self.is_column_removed(cell.column) {
            return Err(ErrorCode::Reference);
        }
        if self.columns[cell.column.index()].denied || self.denied.contains(&cell) {
            return Err(ErrorCode::Permission);
        }
        match self.layout.presence(cell.row) {
            Presence::Here => Ok(self.stored(cell)),
            Presence::Unread => Err(ErrorCode::NotAvailable),
            Presence::Removed => Err(ErrorCode::Reference),
        }
    }

    /// 볼 수 없는 열과 셀을 정한다. 앞의 값은 바로 읽을 수 없게 되고 기대는 수식도 다시 계산한다.
    pub fn deny<'k>(
        &mut self,
        columns: impl IntoIterator<Item = &'k str>,
        cells: impl IntoIterator<Item = (&'k str, &'k str)>,
    ) {
        let columns: Vec<ColumnId> = columns
            .into_iter()
            .filter_map(|key| self.layout.column(key))
            .collect();
        for index in 0..self.columns.len() {
            let id = ColumnId(u32::try_from(index).unwrap_or(u32::MAX));
            let denied = columns.contains(&id);
            if self.columns[index].denied != denied {
                self.columns[index].denied = denied;
                self.touch_column(id);
            }
        }
        let next: CellSet = cells
            .into_iter()
            .filter_map(|(row, column)| self.cell(row, column))
            .collect();
        let changed: Vec<Cell> = self.denied.symmetric_difference(&next).copied().collect();
        self.denied = next;
        for cell in changed {
            self.touch(cell);
        }
    }

    // ── 수식 ─────────────────────────────────────────────

    /// 이름을 지정한 범위. `None`이면 없앤다. 이미 쓰는 수식은 다시 계산한다.
    ///
    /// # Errors
    /// 범위로 읽을 수 없으면 까닭을 돌려준다.
    pub fn set_name(&mut self, name: &str, text: Option<&str>) -> Result<(), ParseError> {
        let found = match text {
            Some(text) => {
                let node = Parser::new(text, &self.layout, &self.settings.limits).read()?;
                match node.expr {
                    Expr::Reference(reference) => Some(reference),
                    _ => {
                        return Err(ParseError {
                            kind: crate::parse::ParseErrorKind::Unexpected,
                            span: node.span,
                        });
                    }
                }
            }
            None => None,
        };
        self.bind_name(name, found);
        Ok(())
    }

    /// 열의 키로 정한 이름. `rows`가 없으면 모든 행이다. 모르는 열이나 행이 있으면 `false`다.
    pub fn set_name_by_keys(
        &mut self,
        name: &str,
        columns: &[&str],
        rows: Option<&[&str]>,
    ) -> bool {
        let found: Option<Vec<ColumnId>> = columns.iter().map(|key| self.column(key)).collect();
        let Some(columns) = found.filter(|columns| !columns.is_empty()) else {
            return false;
        };
        let reference = match rows {
            Some(rows) => {
                let found: Option<Vec<RowId>> = rows.iter().map(|key| self.row(key)).collect();
                let Some(rows) = found else { return false };
                Reference::Range {
                    rows,
                    columns,
                    from: Fixed::default(),
                    to: Fixed::default(),
                }
            }
            None => Reference::Columns {
                columns,
                notation: Notation::Key,
                from: false,
                to: false,
            },
        };
        self.bind_name(name, Some(reference));
        true
    }

    fn bind_name(&mut self, name: &str, found: Option<Reference>) {
        // 이름을 쓰는 수식의 관계를 앞의 대상에서 떼고 새 대상에 잇는다.
        let users = self
            .users(&|reference| matches!(reference, Reference::Name(other) if &**other == name));
        for (user, formula) in &users {
            self.unlink(*user, formula);
        }
        let before = match found {
            Some(reference) => self.names.insert(name.into(), reference),
            None => self.names.remove(name),
        };
        if let Some(log) = &mut self.log {
            log.push(Change::Name(name.into(), before));
        }
        for (user, formula) in &users {
            self.link(*user, formula);
            self.mark(*user);
        }
    }

    /// 다른 표를 잇거나 새 값으로 바꾼다. `None`이면 뗀다. 그 표를 읽는 수식을 다시 계산할 것으로 적는다.
    pub fn set_link(&mut self, name: &str, link: Option<Link>) {
        self.links.set(name, link);
        let users = self
            .owners(&|expr| matches!(expr, Expr::Linked { sheet, .. } if sheet.as_ref() == name));
        for (user, _) in users {
            self.mark(user);
        }
    }

    pub(crate) fn digest(&self, key: &DigestKey) -> Option<Digest> {
        self.digests.borrow().as_ref()?.get(key).cloned()
    }

    /// 계산하는 동안에만 남긴다.
    pub(crate) fn keep_digest(&self, key: DigestKey, digest: &Digest) {
        if let Some(kept) = self.digests.borrow_mut().as_mut() {
            kept.insert(key, digest.clone());
        }
    }

    pub(crate) fn linked(
        &self,
        name: &str,
        from: &str,
        to: &str,
    ) -> Result<LinkedRange, ErrorCode> {
        self.links.range(name, from, to)
    }

    /// 수식이 읽는 다른 표의 이름
    pub fn linked_names(&self) -> BTreeSet<Arc<str>> {
        let mut found = BTreeSet::new();
        let columns = self
            .columns
            .iter()
            .filter_map(|column| column.formula.as_ref());
        for formula in self.formulas.values().chain(columns) {
            formula.node.walk(&mut |node| {
                if let Expr::Linked { sheet, .. } = &node.expr {
                    found.insert(Arc::clone(sheet));
                }
            });
        }
        found
    }

    pub(crate) fn named(&self, name: &str) -> Option<&Reference> {
        self.names
            .get(name)
            // 이름이 다른 이름을 가리키지는 않는다.
            .filter(|reference| !matches!(reference, Reference::Name(_)))
    }

    /// 정한 이름. 추천에 쓴다.
    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.names.keys().map(AsRef::as_ref)
    }

    fn users(&self, test: &dyn Fn(&Reference) -> bool) -> Vec<(Dependent, Rc<Formula>)> {
        self.owners(&|expr| matches!(expr, Expr::Reference(reference) if test(reference)))
    }

    /// 그런 조각이 든 수식
    fn owners(&self, test: &dyn Fn(&Expr) -> bool) -> Vec<(Dependent, Rc<Formula>)> {
        let uses = |formula: &Formula| has(formula, test);
        let cells = self
            .formulas
            .iter()
            .filter(|(_, formula)| uses(formula))
            .map(|(cell, formula)| (Dependent::Cell(*cell), Rc::clone(formula)));
        let columns = self
            .columns
            .iter()
            .enumerate()
            .filter_map(|(index, column)| {
                let formula = column.formula.as_ref().filter(|formula| uses(formula))?;
                let id = ColumnId(u32::try_from(index).unwrap_or(u32::MAX));
                Some((Dependent::Column(id), Rc::clone(formula)))
            });
        cells.chain(columns).collect()
    }

    fn budget(&self) -> Budget {
        Budget::new(self.now(), self.settings.limits.total_ms)
    }

    /// 아직 받지 않은 행이라 잇지 못한 주소를 지금의 행에서 다시 찾는다. 시간이 다 되면 다음에 다시 찾는다.
    fn resolve(&mut self, budget: &mut Budget) {
        if !self.unresolved || !std::mem::take(&mut self.unsettled) {
            return;
        }
        self.unresolved = false;
        for (user, formula) in self.owners(&is_unresolved) {
            if budget.spend(&*self.clock, Budget::PARSE) {
                self.unresolved = true;
                self.unsettled = true;
                return;
            }
            let mut node = formula.node.clone();
            let mut changed = false;
            node.walk_mut(&mut |node| {
                let Expr::Broken(text, ErrorCode::NotAvailable) = &node.expr else {
                    return;
                };
                let mut parser = Parser::new(text, &self.layout, &self.settings.limits);
                if matches!(user, Dependent::Column(_)) {
                    parser = parser.column_wide();
                }
                if let Ok(found) = parser.read()
                    && !is_unresolved(&found.expr)
                {
                    node.expr = found.expr;
                    changed = true;
                }
            });
            if !changed {
                self.unresolved = true;
                continue;
            }
            let formula = Some(Rc::new(Formula { node }));
            match user {
                Dependent::Cell(cell) => self.put_formula(cell, formula),
                Dependent::Column(column) => self.put_column_formula(column, formula),
            }
        }
        self.unsettled = false;
    }

    /// 범위를 넓힌다. `run`은 바꿨으면 `true`다.
    fn stretch(&mut self, run: &mut dyn FnMut(&mut Reference) -> bool) -> Vec<Cell> {
        let mut grown = Vec::new();
        let users = self.users(&|reference| {
            matches!(
                reference,
                Reference::Range { .. } | Reference::Columns { .. }
            )
        });
        for (user, formula) in users {
            let mut node = formula.node.clone();
            let mut changed = false;
            node.walk_mut(&mut |node| {
                if let Expr::Reference(reference) = &mut node.expr {
                    changed |= run(reference);
                }
            });
            if changed {
                match user {
                    Dependent::Cell(cell) => {
                        grown.push(cell);
                        self.put_formula(cell, Some(Rc::new(Formula { node })));
                    }
                    Dependent::Column(column) => {
                        self.put_column_formula(column, Some(Rc::new(Formula { node })));
                    }
                }
            }
        }
        let names: Vec<Arc<str>> = self.names.keys().cloned().collect();
        for name in names {
            let Some(mut reference) = self.names.get(&name).cloned() else {
                continue;
            };
            if run(&mut reference) {
                self.bind_name(&name, Some(reference));
            }
        }
        grown
    }

    /// 셀에 수식을 넣는다. `targets`는 저장해 둔 참조 대상이다.
    ///
    /// # Errors
    /// 읽을 수 없으면 까닭과 자리를 돌려주고 앞의 값을 그대로 둔다.
    pub fn set_formula(
        &mut self,
        row: &str,
        column: &str,
        text: &str,
        targets: Option<&[StoredTarget]>,
    ) -> Result<bool, ParseError> {
        let Some(cell) = self.cell(row, column) else {
            return Ok(false);
        };
        let node = self.parse(text, targets)?;
        self.put_formula(cell, Some(Rc::new(Formula { node })));
        Ok(true)
    }

    /// 저장된 수식을 넣는다. 읽을 수 없으면 셀에 오류로 보이고 글자는 남긴다.
    pub fn load_formula(
        &mut self,
        row: &str,
        column: &str,
        text: &str,
        targets: Option<&[StoredTarget]>,
    ) -> bool {
        match self.set_formula(row, column, text, targets) {
            Ok(done) => done,
            Err(error) => {
                let Some(cell) = self.cell(row, column) else {
                    return false;
                };
                let written = text.trim_start().strip_prefix('=').unwrap_or(text);
                let node = Node {
                    expr: Expr::Broken(written.into(), error.code()),
                    span: 0..written.len(),
                };
                self.put_formula(cell, Some(Rc::new(Formula { node })));
                true
            }
        }
    }

    /// 열 전체의 수식. `A1`처럼 적은 1행은 각 행 자신이다.
    ///
    /// # Errors
    /// 읽을 수 없으면 까닭과 자리를 돌려준다.
    pub fn set_column_formula(
        &mut self,
        column: &str,
        text: Option<&str>,
    ) -> Result<bool, ParseError> {
        let Some(id) = self.layout.live_column(column) else {
            return Ok(false);
        };
        let node = match text {
            Some(text) => Some(
                Parser::new(text, &self.layout, &self.settings.limits)
                    .column_wide()
                    .read()?,
            ),
            None => None,
        };
        self.put_column_formula(id, node.map(|node| Rc::new(Formula { node })));
        Ok(true)
    }

    fn put_column_formula(&mut self, id: ColumnId, formula: Option<Rc<Formula>>) {
        let owner = Dependent::Column(id);
        let before = self.columns[id.index()].formula.take();
        if let Some(before) = &before {
            self.unlink(owner, before);
        }
        if let Some(log) = &mut self.log {
            log.push(Change::ColumnFormula(id, before));
        }
        if let Some(formula) = formula {
            self.watch(&formula);
            self.link(owner, &formula);
            self.columns[id.index()].formula = Some(formula);
        }
        self.mark(owner);
    }

    fn put_formula(&mut self, cell: Cell, formula: Option<Rc<Formula>>) {
        let before = match &formula {
            Some(formula) => self.formulas.insert(cell, Rc::clone(formula)),
            None => self.formulas.remove(&cell),
        };
        if before.is_none() && formula.is_none() {
            return;
        }
        let column = &mut self.columns[cell.column.index()];
        column.formulas += usize::from(formula.is_some());
        column.formulas -= usize::from(before.is_some());
        let owner = Dependent::Cell(cell);
        if let Some(before) = &before {
            self.unlink(owner, before);
        }
        match &formula {
            Some(formula) => {
                self.watch(formula);
                self.link(owner, formula);
                self.dirty.insert(cell);
            }
            None => {
                if self.columns[cell.column.index()].formula.is_some() {
                    self.dirty.insert(cell);
                } else {
                    self.dirty.remove(&cell);
                }
                self.note(cell, None, false);
            }
        }
        if let Some(log) = &mut self.log {
            log.push(Change::Formula(cell, before));
        }
    }

    fn watch(&mut self, formula: &Formula) {
        if has(formula, &is_unresolved) {
            self.unresolved = true;
            self.unsettled = true;
        }
    }

    fn formula_at(&self, cell: Cell) -> Option<&Rc<Formula>> {
        self.formulas
            .get(&cell)
            .or(self.columns[cell.column.index()].formula.as_ref())
    }

    #[must_use]
    pub fn has_formula(&self, cell: Cell) -> bool {
        self.formulas.contains_key(&cell)
    }

    /// 표의 모든 셀 수식.
    pub fn formula_cells(&self) -> impl Iterator<Item = Cell> {
        self.formulas.keys().copied()
    }

    // ── 관계 ─────────────────────────────────────────────

    /// 수식이 읽는 셀마다 부른다. 이름은 가리키는 대상으로 바꾼다.
    fn sources(&self, formula: &Formula, run: &mut dyn FnMut(&Reference)) {
        formula.node.walk(&mut |node| {
            if let Expr::Reference(reference) = &node.expr {
                match reference {
                    Reference::Name(name) => {
                        if let Some(found) = self.named(name) {
                            run(found);
                        }
                    }
                    other => run(other),
                }
            }
        });
    }

    fn link(&mut self, owner: Dependent, formula: &Formula) {
        self.relate(owner, formula, true);
    }

    fn unlink(&mut self, owner: Dependent, formula: &Formula) {
        self.relate(owner, formula, false);
    }

    fn relate(&mut self, owner: Dependent, formula: &Formula, on: bool) {
        let mut sources = Vec::new();
        self.sources(formula, &mut |reference| sources.push(reference.clone()));
        for reference in sources {
            match reference {
                Reference::Cell { row, column, .. } => {
                    let cell = match (row, owner) {
                        (RowOf::At(row), _) => Cell { row, column },
                        (RowOf::Current, Dependent::Cell(own)) => Cell {
                            row: own.row,
                            column,
                        },
                        (RowOf::Current, Dependent::Column(own)) => {
                            let local = &mut self.columns[column.index()].local;
                            if on && !local.contains(&own) {
                                local.push(own);
                            } else if !on {
                                local.retain(|other| *other != own);
                            }
                            continue;
                        }
                    };
                    if on {
                        self.points.entry(cell).or_default().push(owner);
                    } else if let Some(list) = self.points.get_mut(&cell) {
                        list.retain(|other| *other != owner);
                        if list.is_empty() {
                            self.points.remove(&cell);
                        }
                    }
                }
                Reference::Range { rows, columns, .. } => {
                    let rows = Arc::new(rows.into_iter().collect::<HashSet<RowId>>());
                    for column in columns {
                        self.relate_range(column, Some(&rows), owner, on);
                    }
                }
                Reference::Columns { columns, .. } => {
                    for column in columns {
                        self.relate_range(column, None, owner, on);
                    }
                }
                Reference::Name(_) => {}
            }
        }
    }

    fn relate_range(
        &mut self,
        column: ColumnId,
        rows: Option<&Arc<HashSet<RowId>>>,
        owner: Dependent,
        on: bool,
    ) {
        let list = &mut self.columns[column.index()].ranged;
        if on {
            list.push((rows.cloned(), owner));
        } else {
            list.retain(|(_, other)| *other != owner);
        }
    }

    fn mark(&mut self, dependent: Dependent) {
        match dependent {
            Dependent::Cell(cell) => {
                if self.layout.presence(cell.row) == Presence::Here {
                    self.dirty.insert(cell);
                }
            }
            Dependent::Column(column) => {
                self.marked.insert(column);
                for row in &self.layout.row_order {
                    self.dirty.insert(Cell { row: *row, column });
                }
            }
        }
    }

    /// 이 셀을 읽는 수식과, 그것을 읽는 수식까지 모두 다시 계산할 것으로 적는다.
    fn touch(&mut self, cell: Cell) {
        self.follow(cell, &mut Budget::endless());
    }

    /// 이 셀에 기대는 수식을 따라가며 적는다. 시간이 다 되어 그만두면 `false`다.
    fn follow(&mut self, cell: Cell, budget: &mut Budget) -> bool {
        let mut waiting = VecDeque::from([cell]);
        while let Some(cell) = waiting.pop_front() {
            if budget.spend(
                &*self.clock,
                1 + self.columns[cell.column.index()].ranged.len(),
            ) {
                return false;
            }
            let mut found: Vec<Dependent> = self.points.get(&cell).cloned().unwrap_or_default();
            let column = &self.columns[cell.column.index()];
            found.extend(
                column
                    .ranged
                    .iter()
                    .filter(|(rows, _)| rows.as_ref().is_none_or(|rows| rows.contains(&cell.row)))
                    .map(|(_, dependent)| *dependent),
            );
            for own in &column.local {
                let next = Cell {
                    row: cell.row,
                    column: *own,
                };
                // 셀에 따로 둔 수식이 열의 수식을 대신한다.
                if !self.formulas.contains_key(&next)
                    && self.layout.presence(cell.row) == Presence::Here
                    && self.dirty.insert(next)
                {
                    waiting.push_back(next);
                }
            }
            for dependent in found {
                match dependent {
                    Dependent::Cell(next) => {
                        if self.layout.presence(next.row) == Presence::Here
                            && self.dirty.insert(next)
                        {
                            waiting.push_back(next);
                        }
                    }
                    Dependent::Column(column) => {
                        if !self.marked.insert(column) {
                            continue;
                        }
                        budget.spend(&*self.clock, self.layout.row_order.len());
                        for row in &self.layout.row_order {
                            let next = Cell { row: *row, column };
                            if !self.formulas.contains_key(&next) && self.dirty.insert(next) {
                                waiting.push_back(next);
                            }
                        }
                    }
                }
            }
        }
        true
    }

    // ── 재계산 ───────────────────────────────────────────

    /// 다시 계산해야 하는 셀의 수. 수동 계산에서 알릴 때 쓴다.
    #[must_use]
    pub fn pending(&self) -> usize {
        self.dirty.len()
    }

    /// 고른 셀과 그 셀이 기대는 셀만 계산한다. 나머지는 다시 계산해야 하는 셀로 남는다.
    pub fn recalculate_only(&mut self, own: &[Cell]) -> Recalculation {
        let mut budget = self.budget();
        self.resolve(&mut budget);
        let mut waiting = self.spread(&mut budget);
        let own: CellSet = own
            .iter()
            .copied()
            .filter(|cell| waiting.contains(cell))
            .collect();
        let done = self.calculate(&waiting, Some(&own), &mut budget);
        for cell in &done.cells {
            waiting.remove(cell);
        }
        self.dirty = waiting;
        done
    }

    /// 행을 복사해 새 행을 만들었을 때 그 행의 셀에 둘 수식. 표는 그대로다.
    /// `rows`는 복사한 행, 새 행의 키와 자리다.
    pub fn carried(
        &mut self,
        rows: &[(&str, &str, Beside<'_>)],
    ) -> Vec<(usize, String, Described)> {
        let waiting = self.dirty.clone();
        let marked = std::mem::take(&mut self.marked);
        let slots = self.layout.slots();
        self.log = Some(Vec::new());
        for (_, new, beside) in rows {
            self.insert_row(new, *beside);
        }
        let mut found = Vec::new();
        for (at, (from, new, _)) in rows.iter().enumerate() {
            let (Some(from), Some(to)) = (self.layout.row(from), self.layout.row(new)) else {
                continue;
            };
            for column in self.layout.column_order.clone() {
                let Some(text) = self.copied(Cell { row: from, column }, Cell { row: to, column })
                else {
                    continue;
                };
                if let Ok(described) = self.express(&text, None, None) {
                    found.push((at, self.column_key(column).to_owned(), described));
                }
            }
        }
        self.roll_back();
        self.layout.restore_slots(slots);
        self.dirty = waiting;
        self.marked = marked;
        found
    }

    /// 다시 계산해야 하는 셀. 행과 열의 순서다.
    pub fn pending_cells(&mut self) -> Vec<Cell> {
        let dirty = self.spread(&mut Budget::endless());
        self.dirty.clone_from(&dirty);
        let mut cells: Vec<Cell> = dirty.into_iter().collect();
        cells.sort_unstable_by_key(|cell| (cell.row, cell.column));
        cells
    }

    /// `B2`처럼 적은 지금 자리의 주소
    #[must_use]
    pub fn address(&self, cell: Cell) -> Option<String> {
        let letters = column_letters(self.layout.column_place(cell.column)?);
        Some(format!("{letters}{}", self.layout.row_slot(cell.row)? + 1))
    }

    #[must_use]
    pub fn is_pending(&self, cell: Cell) -> bool {
        self.dirty.contains(&cell)
    }

    /// 수식을 모두 다시 계산할 것으로 적는다.
    pub fn invalidate(&mut self) {
        let cells: Vec<Cell> = self.formulas.keys().copied().collect();
        for cell in cells {
            self.mark(Dependent::Cell(cell));
        }
        for index in 0..self.columns.len() {
            if self.columns[index].formula.is_some() {
                self.mark(Dependent::Column(ColumnId(
                    u32::try_from(index).unwrap_or(u32::MAX),
                )));
            }
        }
    }

    /// 바뀐 셀에 기대는 수식만 참조 순서대로 계산한다.
    pub fn recalculate(&mut self) -> Recalculation {
        let mut budget = self.budget();
        self.resolve(&mut budget);
        let dirty = self.spread(&mut budget);
        self.calculate(&dirty, None, &mut budget)
    }

    /// 다시 계산할 `dirty`에서 `own`만 계산한다. 없으면 모두다. 순환은 `dirty` 전체에서 찾는다.
    /// `budget`은 기댄 수식을 모으기 시작한 때부터 센 것이다. 다 쓰면 남은 셀은 `#TIMEOUT!`이 된다.
    fn calculate(
        &mut self,
        dirty: &CellSet,
        own: Option<&CellSet>,
        budget: &mut Budget,
    ) -> Recalculation {
        let mut done = Recalculation::default();
        let mut roots: Vec<Cell> = own.unwrap_or(dirty).iter().copied().collect();
        // 같은 입력이면 언제나 같은 순서로 계산한다.
        roots.sort_unstable_by_key(|cell| (cell.row, cell.column));
        let mut walk = Walk {
            marks: CellMap::default(),
            next: 0,
            open: Vec::new(),
            order: Vec::with_capacity(roots.len()),
        };
        budget.look(&*self.clock);
        for cell in roots {
            let spent = budget.spend(&*self.clock, 1);
            if walk.marks.contains_key(&cell) {
                continue;
            }
            // 순서를 정하지 못한 셀도 끝내지 못했다고 알린다.
            if spent {
                walk.order.push((cell, false));
            } else if !self.visit(cell, dirty, budget, &mut walk) {
                let left = std::mem::take(&mut walk.open);
                walk.order
                    .extend(left.into_iter().map(|cell| (cell, false)));
            }
        }
        *self.digests.get_mut() = Some(HashMap::new());
        for (cell, circular) in walk.order {
            if cell.row == EVERY {
                continue;
            }
            budget.spend(&*self.clock, 1);
            if circular {
                self.finish(cell, Value::Error(ErrorCode::Circular), None, false);
                done.cells.push(cell);
            } else {
                self.compute(cell, budget, &mut done);
            }
        }
        *self.digests.get_mut() = None;
        done.stopped = budget.spent;
        done.elapsed_ms = self.now() - budget.started;
        done
    }

    /// 적어 둔 셀에서 시작해 기대는 수식까지 모두 모은다. 읽을 수 없게 된 셀은 뺀다.
    /// 다 모으기 전에 시간이 다 되면 어디까지 번지는지 모른다. 낡은 값을 맞는 값처럼 두지 않도록 모든 수식을 돌려준다.
    fn spread(&mut self, budget: &mut Budget) -> CellSet {
        let roots: Vec<Cell> = self.dirty.iter().copied().collect();
        for cell in roots {
            if !self.follow(cell, budget) {
                self.invalidate();
                break;
            }
        }
        let dirty = std::mem::take(&mut self.dirty);
        self.marked.clear();
        dirty
            .into_iter()
            .filter(|cell| {
                self.layout.presence(cell.row) == Presence::Here && self.formula_at(*cell).is_some()
            })
            .collect()
    }

    /// 이 셀보다 먼저 계산해야 하는 셀. 시간이 다 되면 모으던 데까지만 돌려준다.
    fn waiting_for(&self, cell: Cell, dirty: &CellSet, budget: &mut Budget) -> Vec<Cell> {
        let mut found = Vec::new();
        if cell.row == EVERY {
            for row in &self.layout.row_order {
                if budget.spend(&*self.clock, 1) {
                    break;
                }
                let next = Cell { row: *row, ..cell };
                if dirty.contains(&next) {
                    found.push(next);
                }
            }
            return found;
        }
        let Some(formula) = self.formula_at(cell).cloned() else {
            return found;
        };
        let mut waited = Vec::new();
        self.sources(&formula, &mut |reference| {
            let mut add = |next: Cell| {
                if dirty.contains(&next) {
                    found.push(next);
                }
            };
            let computed = |column: &ColumnId| {
                let column = &self.columns[column.index()];
                column.formula.is_some() || column.formulas > 0
            };
            match reference {
                Reference::Cell { row, column, .. } => add(Cell {
                    row: match row {
                        RowOf::At(row) => *row,
                        RowOf::Current => cell.row,
                    },
                    column: *column,
                }),
                Reference::Range { rows, columns, .. } => {
                    for column in columns.iter().filter(|column| computed(column)) {
                        for row in rows {
                            if budget.spend(&*self.clock, 1) {
                                return;
                            }
                            add(Cell {
                                row: *row,
                                column: *column,
                            });
                        }
                    }
                }
                Reference::Columns { columns, .. } => {
                    // 행마다 모든 행을 다시 세지 않도록 열 하나를 셀 하나처럼 기다린다.
                    let columns = columns.iter().filter(|column| computed(column));
                    waited.extend(columns.map(|column| Cell {
                        row: EVERY,
                        column: *column,
                    }));
                }
                Reference::Name(_) => {}
            }
        });
        found.extend(waited);
        found
    }

    /// 깊이 우선으로 먼저 계산할 것부터 순서를 정한다. 서로 기대는 묶음은 순환이다.
    /// 시간이 다 되어 그만두면 `false`이고, 순서를 정하지 못한 셀은 `walk.open`에 남는다.
    fn visit(&self, root: Cell, dirty: &CellSet, budget: &mut Budget, walk: &mut Walk) -> bool {
        let mut frames = vec![(root, self.waiting_for(root, dirty, budget), 0_usize)];
        walk.enter(root);
        while let Some((cell, sources, at)) = frames.last_mut() {
            if budget.spend(&*self.clock, 1) {
                return false;
            }
            let cell = *cell;
            if let Some(next) = sources.get(*at).copied() {
                *at += 1;
                match walk.marks.get(&next) {
                    Some(mark) if mark.open => {
                        let seen = mark.index;
                        walk.lower(cell, seen);
                    }
                    Some(_) => {}
                    None => {
                        walk.enter(next);
                        frames.push((next, self.waiting_for(next, dirty, budget), 0));
                    }
                }
                continue;
            }
            let itself = sources.contains(&cell);
            frames.pop();
            let Some(mark) = walk.marks.get(&cell).copied() else {
                continue;
            };
            if let Some((parent, _, _)) = frames.last() {
                walk.lower(*parent, mark.low);
            }
            if mark.low != mark.index {
                continue;
            }
            // 여기까지가 서로 기대는 한 묶음이다. 혼자면 순환이 아니다.
            let from = walk
                .open
                .iter()
                .rposition(|other| *other == cell)
                .unwrap_or(0);
            let group = walk.open.split_off(from);
            let circular = group.len() > 1 || itself;
            for member in group {
                if let Some(mark) = walk.marks.get_mut(&member) {
                    mark.open = false;
                }
                walk.order.push((member, circular));
            }
        }
        true
    }

    fn compute(&mut self, cell: Cell, budget: &mut Budget, done: &mut Recalculation) {
        done.cells.push(cell);
        if budget.spent {
            self.finish(cell, Value::Error(ErrorCode::Timeout), None, false);
            return;
        }
        let Some(formula) = self.formula_at(cell).cloned() else {
            return;
        };
        let numeric = self.numeric(cell.column);
        let mut evaluator = Evaluator::new(self, Some(cell.row), cell.column, budget.deadline);
        let found = evaluator.value(&formula.node);
        let approximate = evaluator.approximate;
        let (value, failure) = match found {
            Ok(value) => match settle(value, numeric) {
                Ok(value) => (value, None),
                Err(code) => (Value::Error(code), None),
            },
            Err(failure) => {
                if failure.code == ErrorCode::Timeout {
                    budget.look(&*self.clock);
                }
                // 자리는 다시 적을 때 바뀌므로 몇 번째 조각인지로 둔다.
                let mut index = 0;
                let mut at = None;
                formula.node.walk(&mut |node| {
                    if at.is_none() && node.span == failure.span {
                        at = Some(index);
                    }
                    index += 1;
                });
                (Value::Error(failure.code), at)
            }
        };
        self.finish(cell, value, failure, approximate);
    }

    fn finish(&mut self, cell: Cell, value: Value, failure: Option<usize>, approximate: bool) {
        self.note(cell, failure, approximate);
        self.store(cell, value);
    }

    /// 오류가 난 자리와 정밀도 표시를 바꾼다. 미리보기를 되돌릴 수 있도록 앞선 것을 적어 둔다.
    fn note(&mut self, cell: Cell, failure: Option<usize>, approximate: bool) {
        let failed = match failure {
            Some(at) => self.failures.insert(cell, at),
            None => self.failures.remove(&cell),
        };
        let rough = if approximate {
            !self.approximate.insert(cell)
        } else {
            self.approximate.remove(&cell)
        };
        if let Some(log) = &mut self.log {
            log.push(Change::Note(cell, failed, rough));
        }
    }

    /// 십진수로 바꾸면서 끝자리를 잃었을 수 있는 결과인지.
    #[must_use]
    pub fn is_approximate(&self, cell: Cell) -> bool {
        self.approximate.contains(&cell)
    }

    // ── 미리보기 ─────────────────────────────────────────

    /// 변경을 넣었을 때 달라지는 결과. 넣은 것은 되돌리므로 표의 값은 그대로다.
    ///
    /// # Errors
    /// 수식을 읽을 수 없으면 몇 번째 변경인지와 까닭을 돌려준다.
    pub fn preview(
        &mut self,
        edits: &[Edit<'_>],
        reach: Reach,
    ) -> Result<Preview, (usize, ParseError)> {
        let waiting = std::mem::take(&mut self.dirty);
        let marked = std::mem::take(&mut self.marked);
        let slots = self.layout.slots();
        self.log = Some(Vec::new());
        let mut own = Vec::new();
        let mut failed = None;
        for (index, edit) in edits.iter().enumerate() {
            match edit {
                Edit::Row { row, beside: None } => {
                    self.add_row(row);
                }
                Edit::Row {
                    row,
                    beside: Some(beside),
                } => {
                    self.insert_row(row, *beside);
                }
                Edit::Value { row, column, value } => {
                    self.add_row(row);
                    self.set_value(row, column, value.clone());
                }
                Edit::Formula {
                    row,
                    column,
                    text,
                    targets,
                } => {
                    self.add_row(row);
                    if let Err(error) = self.set_formula(row, column, text, *targets) {
                        failed = Some((index, error));
                        break;
                    }
                    own.extend(self.cell(row, column));
                }
            }
        }
        let result = if let Some(failed) = failed {
            Err(failed)
        } else {
            let mut budget = self.budget();
            let dirty = self.spread(&mut budget);
            let own: Option<CellSet> = (reach == Reach::Own).then(|| {
                own.into_iter()
                    .filter(|cell| dirty.contains(cell))
                    .collect()
            });
            let done = self.calculate(&dirty, own.as_ref(), &mut budget);
            let pending = own.map_or_else(Vec::new, |_| {
                let ready: CellSet = done.cells.iter().copied().collect();
                dirty
                    .into_iter()
                    .filter(|cell| !ready.contains(cell))
                    .collect()
            });
            let values = done
                .cells
                .iter()
                .map(|cell| (*cell, self.value_at(*cell)))
                .collect();
            Ok(Preview {
                values,
                pending,
                approximate: done
                    .cells
                    .iter()
                    .copied()
                    .filter(|cell| self.is_approximate(*cell))
                    .collect(),
                calculation: done,
            })
        };
        self.roll_back();
        self.layout.restore_slots(slots);
        self.dirty = waiting;
        self.marked = marked;
        result
    }

    fn roll_back(&mut self) {
        let log = self.log.take().unwrap_or_default();
        let mut added = Vec::new();
        for change in log.into_iter().rev() {
            match change {
                Change::Value(cell, value) => {
                    if let Some(slot) = self.columns[cell.column.index()]
                        .values
                        .get_mut(cell.row.index())
                    {
                        *slot = value;
                    }
                }
                Change::Formula(cell, formula) => self.put_formula(cell, formula),
                Change::ColumnFormula(column, formula) => self.put_column_formula(column, formula),
                Change::Name(name, reference) => self.bind_name(&name, reference),
                Change::Row(row, before) => added.push((row, before)),
                Change::Note(cell, failure, approximate) => self.note(cell, failure, approximate),
            }
        }
        if !added.is_empty() {
            let gone: Vec<RowId> = added.iter().map(|(row, _)| *row).collect();
            self.layout.drop_rows(&gone);
            for (row, before) in added {
                self.layout.set_absent(row, before);
            }
        }
        self.dirty.clear();
        self.marked.clear();
    }

    // ── 글자로 적기 ──────────────────────────────────────

    /// 셀의 수식을 지금 자리의 글자로 적는다. 셀에 둔 수식이 없으면 열의 수식이다.
    #[must_use]
    pub fn describe(&self, cell: Cell) -> Option<Described> {
        let mut own = self.formula_at(cell)?.node.clone();
        // 열의 식에 적은 `A1`은 그 행의 주소다.
        own.walk_mut(&mut |node| {
            if let Expr::Reference(Reference::Cell {
                row: row @ RowOf::Current,
                notation: Notation::Address,
                ..
            }) = &mut node.expr
            {
                *row = RowOf::At(cell.row);
            }
        });
        let mut described = self.written(own.clone(), Some(cell.row));
        described.failure = self.failures.get(&cell).and_then(|wanted| {
            let mut node = own.clone();
            render(&mut node, &self.layout);
            let mut index = 0;
            let mut found = None;
            node.walk(&mut |node| {
                if index == *wanted {
                    found = Some(node.span.clone());
                }
                index += 1;
            });
            found
        });
        Some(described)
    }

    /// 저장했거나 적고 있는 수식을 지금 자리의 글자로 고쳐 적는다. 표의 값은 바뀌지 않는다.
    ///
    /// # Errors
    /// 읽을 수 없으면 까닭과 자리를 돌려준다.
    pub fn express(
        &mut self,
        text: &str,
        targets: Option<&[StoredTarget]>,
        row: Option<&str>,
    ) -> Result<Described, ParseError> {
        let node = self.parse(text, targets)?;
        Ok(self.written(node, row.and_then(|key| self.layout.row(key))))
    }

    /// 수식을 `rows`행과 `columns`열만큼 옮겨 적는다.
    ///
    /// # Errors
    /// 읽을 수 없으면 까닭과 자리를 돌려준다.
    pub fn shift(
        &mut self,
        text: &str,
        targets: Option<&[StoredTarget]>,
        rows: isize,
        columns: isize,
    ) -> Result<Described, ParseError> {
        let node = self.parse(text, targets)?;
        let moved = self.shifted(&node, rows, columns);
        self.express(&moved, None, None)
    }

    /// `row` 행을 가리키던 주소를 수식이 있는 행의 열 이름으로 바꿔 적는다.
    ///
    /// # Errors
    /// 읽을 수 없으면 까닭과 자리를 돌려준다.
    pub fn on_own_row(
        &mut self,
        text: &str,
        targets: Option<&[StoredTarget]>,
        row: &str,
    ) -> Result<Described, ParseError> {
        let mut node = self.parse(text, targets)?;
        let own = self.layout.row(row);
        node.walk_mut(&mut |node| {
            if let Expr::Reference(Reference::Cell {
                row: at @ RowOf::At(_),
                notation,
                ..
            }) = &mut node.expr
                && matches!(at, RowOf::At(id) if Some(*id) == own)
            {
                *at = RowOf::Current;
                *notation = Notation::Title;
            }
        });
        Ok(self.written(node, own))
    }

    fn parse(&mut self, text: &str, targets: Option<&[StoredTarget]>) -> Result<Node, ParseError> {
        let targets = targets.map(|targets| self.found(targets));
        Parser::new(text, &self.layout, &self.settings.limits)
            .bound(targets.as_deref())
            .read()
    }

    fn written(&self, mut node: Node, row: Option<RowId>) -> Described {
        let text = render(&mut node, &self.layout);
        let targets = Parser::new(&text, &self.layout, &self.settings.limits)
            .read_targets()
            .map(|(_, targets)| targets.iter().map(|target| self.kept(target)).collect())
            .unwrap_or_default();
        Described {
            references: self.references(&node, row),
            text,
            targets,
            failure: None,
        }
    }

    /// 적고 있는 글자를 읽어 참조를 돌려준다. 표의 값은 바뀌지 않는다.
    ///
    /// # Errors
    /// 읽을 수 없으면 까닭과 자리를 돌려준다.
    pub fn inspect(&self, text: &str, row: Option<&str>) -> Result<Vec<ReferenceSpan>, ParseError> {
        let node = Parser::new(text, &self.layout, &self.settings.limits).read()?;
        Ok(self.references(&node, row.and_then(|key| self.layout.row(key))))
    }

    fn references(&self, node: &Node, row: Option<RowId>) -> Vec<ReferenceSpan> {
        let mut found = Vec::new();
        node.walk(&mut |node| {
            let Expr::Reference(reference) = &node.expr else {
                return;
            };
            let reference = match reference {
                Reference::Name(name) => match self.named(name) {
                    Some(reference) => reference,
                    None => return,
                },
                other => other,
            };
            let (rows, columns, every_row) = match reference {
                Reference::Cell {
                    row: at, column, ..
                } => {
                    let at = match at {
                        RowOf::At(row) => Some(*row),
                        RowOf::Current => row,
                    };
                    (at.into_iter().collect(), vec![*column], false)
                }
                Reference::Range { rows, columns, .. } => (rows.clone(), columns.clone(), false),
                Reference::Columns { columns, .. } => (Vec::new(), columns.clone(), true),
                Reference::Name(_) => return,
            };
            found.push(ReferenceSpan {
                span: node.span.clone(),
                rows,
                columns,
                every_row,
            });
        });
        found
    }

    /// 수식을 다른 셀로 복사할 때의 글자. 고정하지 않은 주소는 옮긴 거리만큼 바뀐다.
    #[must_use]
    pub fn copied(&self, from: Cell, to: Cell) -> Option<String> {
        let rows = distance(
            self.layout.row_slot(from.row)?,
            self.layout.row_slot(to.row)?,
        )?;
        let columns = self.columns_between(from.column, to.column)?;
        let formula = self.formulas.get(&from)?;
        Some(self.shifted(&formula.node, rows, columns))
    }

    /// 두 열이 떨어진 거리
    #[must_use]
    pub fn columns_between(&self, from: ColumnId, to: ColumnId) -> Option<isize> {
        distance(
            self.layout.column_place(from)?,
            self.layout.column_place(to)?,
        )
    }

    fn shifted(&self, node: &Node, rows: isize, columns: isize) -> String {
        let mut node = node.clone();
        node.walk_mut(&mut |node| {
            if let Expr::Reference(reference) = &mut node.expr {
                if let Some(moved) = self.moved(reference, rows, columns) {
                    *reference = moved;
                } else {
                    let code = ErrorCode::Reference;
                    node.expr = Expr::Broken(code.as_str().into(), code);
                }
            }
        });
        render(&mut node, &self.layout)
    }

    fn moved_row(&self, row: RowId, fixed: bool, by: isize) -> Option<RowId> {
        if fixed {
            return Some(row);
        }
        let slot = self.layout.row_slot(row)?.checked_add_signed(by)?;
        self.layout.row_at(slot).ok()
    }

    fn moved_column(&self, column: ColumnId, fixed: bool, by: isize) -> Option<ColumnId> {
        if fixed {
            return Some(column);
        }
        let place = self.layout.column_place(column)?.checked_add_signed(by)?;
        self.layout.column_order.get(place).copied()
    }

    fn live_columns(&self, columns: &[ColumnId]) -> Vec<ColumnId> {
        columns
            .iter()
            .copied()
            .filter(|column| !self.is_column_removed(*column))
            .collect()
    }

    /// 옮긴 자리의 참조. 표를 벗어나면 `None`이다.
    fn moved(&self, reference: &Reference, by_rows: isize, by_columns: isize) -> Option<Reference> {
        Some(match reference {
            Reference::Cell {
                row: RowOf::At(row),
                column,
                notation,
                fixed,
            } => Reference::Cell {
                row: RowOf::At(self.moved_row(*row, fixed.row, by_rows)?),
                column: self.moved_column(*column, fixed.column, by_columns)?,
                notation: *notation,
                fixed: *fixed,
            },
            Reference::Range {
                rows,
                columns,
                from,
                to,
            } => Reference::Range {
                rows: spread_over(
                    &rows
                        .iter()
                        .copied()
                        .filter(|row| !self.is_removed(*row))
                        .collect::<Vec<_>>(),
                    from.row,
                    to.row,
                    &self.layout.row_order,
                    |row, fixed| self.moved_row(row, fixed, by_rows),
                )?,
                columns: spread_over(
                    &self.live_columns(columns),
                    from.column,
                    to.column,
                    &self.layout.column_order,
                    |column, fixed| self.moved_column(column, fixed, by_columns),
                )?,
                from: *from,
                to: *to,
            },
            Reference::Columns {
                columns,
                notation: Notation::Address,
                from,
                to,
            } => Reference::Columns {
                columns: spread_over(
                    &self.live_columns(columns),
                    *from,
                    *to,
                    &self.layout.column_order,
                    |column, fixed| self.moved_column(column, fixed, by_columns),
                )?,
                notation: Notation::Address,
                from: *from,
                to: *to,
            },
            // 이름과 현재 행의 열은 옮겨도 같은 이름이다.
            other => other.clone(),
        })
    }

    // ── 저장하는 대상 ────────────────────────────────────

    fn kept(&self, target: &Target) -> StoredTarget {
        let row = |id: &RowId| self.row_key(*id).to_owned();
        let column = |id: &ColumnId| self.column_key(*id).to_owned();
        match target {
            Target::Lost(code) => StoredTarget::Lost(code.clone()),
            Target::Current(id) => StoredTarget::Current(column(id)),
            Target::Cell(cell) => StoredTarget::Cell {
                row: row(&cell.row),
                column: column(&cell.column),
            },
            Target::Range { rows, columns } => StoredTarget::Range {
                rows: rows.iter().map(row).collect(),
                columns: columns.iter().map(column).collect(),
            },
            Target::Columns(columns) => StoredTarget::Columns(columns.iter().map(column).collect()),
        }
    }

    /// 저장한 키를 번호로 바꾼다. 받지 않은 행은 자리만 만들어 `#N/A`로 보인다.
    fn found(&mut self, targets: &[StoredTarget]) -> Vec<Target> {
        targets.iter().map(|target| self.find(target)).collect()
    }

    fn find_row(&mut self, key: &str) -> RowId {
        self.layout.add_row(key, Presence::Unread).0
    }

    fn find(&mut self, target: &StoredTarget) -> Target {
        let lost = Target::Lost(ErrorCode::Reference);
        match target {
            StoredTarget::Lost(code) => Target::Lost(code.clone()),
            StoredTarget::Current(key) => self.layout.column(key).map_or(lost, Target::Current),
            StoredTarget::Cell { row, column } => match self.layout.column(column) {
                Some(column) => Target::Cell(Cell {
                    row: self.find_row(row),
                    column,
                }),
                None => lost,
            },
            StoredTarget::Range { rows, columns } => {
                let columns: Vec<ColumnId> = columns
                    .iter()
                    .filter_map(|key| self.layout.column(key))
                    .collect();
                if columns.is_empty() {
                    return lost;
                }
                Target::Range {
                    rows: rows.iter().map(|key| self.find_row(key)).collect(),
                    columns,
                }
            }
            StoredTarget::Columns(columns) => {
                let columns: Vec<ColumnId> = columns
                    .iter()
                    .filter_map(|key| self.layout.column(key))
                    .collect();
                if columns.is_empty() {
                    lost
                } else {
                    Target::Columns(columns)
                }
            }
        }
    }

    /// 받지 않은 행으로 둔 자리를 지운 행으로 바꾼다. 모든 자료를 받은 뒤에도 없는 행이다.
    pub fn drop_unread(&mut self) {
        let gone: Vec<RowId> = (0..self.layout.row_count())
            .map(|index| RowId(u32::try_from(index).unwrap_or(u32::MAX)))
            .filter(|id| self.layout.presence(*id) == Presence::Unread)
            .collect();
        for id in &gone {
            self.touch_row(*id);
        }
        self.layout.drop_rows(&gone);
    }
}

fn distance(from: usize, to: usize) -> Option<isize> {
    isize::try_from(to)
        .ok()?
        .checked_sub(isize::try_from(from).ok()?)
}

/// 이어진 범위는 두 끝을 옮겨 그 사이를 채우고, 떨어진 범위는 하나씩 옮긴다.
fn spread_over<T: Copy + PartialEq>(
    members: &[T],
    from: bool,
    to: bool,
    order: &[T],
    moved: impl Fn(T, bool) -> Option<T>,
) -> Option<Vec<T>> {
    let first = *members.first()?;
    let last = *members.last()?;
    let place = |item: T| order.iter().position(|other| *other == item);
    let joined = place(first)
        .and_then(|at| order.get(at..at + members.len()))
        .is_some_and(|run| run == members);
    if !joined {
        return members.iter().map(|item| moved(*item, from)).collect();
    }
    let (one, other) = (place(moved(first, from)?)?, place(moved(last, to)?)?);
    Some(order[one.min(other)..=one.max(other)].to_vec())
}

/// 두 이웃을 모두 품었으면 그 사이에 넣는다. `live`는 지우지 않은 것이다. `extend`면 끝의 바로 다음에도 붙인다.
fn join<T: Copy + PartialEq>(
    members: &mut Vec<T>,
    fresh: T,
    before: Option<T>,
    next: Option<T>,
    extend: bool,
    live: &impl Fn(T) -> bool,
) -> bool {
    if members.contains(&fresh) {
        return false;
    }
    let Some(before) = before else { return false };
    let Some(at) = members.iter().position(|item| *item == before) else {
        return false;
    };
    // 지운 것은 이웃이 아니다.
    let after = members[at + 1..].iter().copied().find(|item| live(*item));
    let ahead = members[..at].iter().rev().copied().find(|item| live(*item));
    if (after.is_some() && after == next) || (extend && after.is_none()) {
        members.insert(at + 1, fresh);
    } else if ahead.is_some() && ahead == next {
        // 거꾸로 놓인 범위다.
        members.insert(at, fresh);
    } else {
        return false;
    }
    true
}

fn is_unresolved(expr: &Expr) -> bool {
    matches!(expr, Expr::Broken(_, ErrorCode::NotAvailable))
}

fn has(formula: &Formula, test: &dyn Fn(&Expr) -> bool) -> bool {
    let mut found = false;
    formula.node.walk(&mut |node| found |= test(&node.expr));
    found
}

/// 결과를 열의 계산 방식에 맞춘다.
fn settle(value: Value, numeric: Numeric) -> Result<Value, ErrorCode> {
    if !value.is_number() {
        return Ok(value);
    }
    let value = if numeric.decimal {
        let exact = match &value {
            Value::Integer(number) => Some(Decimal::from(*number)),
            Value::Float(number) => Decimal::from_f64(*number),
            Value::Decimal(number) => Some(*number),
            _ => None,
        };
        Value::Decimal(exact.ok_or(ErrorCode::Number)?)
    } else {
        value
    };
    match numeric.digits {
        Some(digits) => round(&value, digits, numeric.rounding),
        None => Ok(value),
    }
}

#[derive(Clone, Copy)]
struct Mark {
    index: usize,
    /// 여기서 닿는 가장 앞선 셀
    low: usize,
    open: bool,
}

struct Walk {
    marks: CellMap<Mark>,
    next: usize,
    open: Vec<Cell>,
    /// 계산할 순서와 순환인지
    order: Vec<(Cell, bool)>,
}

impl Walk {
    fn enter(&mut self, cell: Cell) {
        let index = self.next;
        self.next += 1;
        self.marks.insert(
            cell,
            Mark {
                index,
                low: index,
                open: true,
            },
        );
        self.open.push(cell);
    }

    fn lower(&mut self, cell: Cell, seen: usize) {
        if let Some(mark) = self.marks.get_mut(&cell) {
            mark.low = mark.low.min(seen);
        }
    }
}
