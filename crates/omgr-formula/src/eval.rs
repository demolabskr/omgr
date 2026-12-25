//! 수식 하나의 계산. 참조하는 셀은 먼저 계산해 둔 값을 읽는다.

use std::cmp::Ordering;

use crate::ast::{Cell, ColumnId, Expr, Node, Operator, Reference, RowId, RowOf};
use crate::criteria::Criterion;
use std::collections::HashMap;

use crate::decimal::{Decimal, MAX_SCALE, Rounding};
use crate::functions::Function;
use crate::links::is_linked;
use crate::sheet::Sheet;
use crate::token::Span;
use crate::value::{ErrorCode, Value};

/// 이만큼 연산할 때마다 시계를 본다.
const TICK: usize = 1_024;
/// 실수를 가장 짧게 적었을 때 이보다 긴 숫자는 계산하면서 생긴 끝자리로 본다.
const TRUSTED_DIGITS: u32 = 15;

/// 계산을 멈춘 까닭과 그 자리.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Failure {
    pub code: ErrorCode,
    pub span: Span,
}

type Evaluated<T> = Result<T, Failure>;

impl ErrorCode {
    /// 계산을 끝까지 하지 못한 것이라 다른 값으로 바꾸지 않는다.
    fn is_stopped(&self) -> bool {
        matches!(self, Self::Timeout | Self::Limit)
    }
}

pub(crate) struct Evaluator<'a> {
    sheet: &'a Sheet,
    row: Option<RowId>,
    /// 십진수로 계산하는 열인지
    decimal: bool,
    operations: usize,
    cells: usize,
    started: f64,
    /// 재계산 전체를 멈출 시각
    deadline: f64,
    /// 정밀도를 잃었을 수 있는 변환을 했는지
    pub approximate: bool,
}

/// 숫자의 합. 십진수로 더할 수 있는 동안에는 순서와 관계없이 정확하다.
#[derive(Clone, Debug)]
struct Total {
    exact: Option<Decimal>,
    float: f64,
    count: usize,
    integers: bool,
    decimals: bool,
    /// 끝자리를 믿을 수 없는 실수를 더했는지
    rough: bool,
}

impl Total {
    fn new() -> Self {
        Self {
            exact: Some(Decimal::ZERO),
            float: 0.0,
            count: 0,
            integers: true,
            decimals: false,
            rough: false,
        }
    }

    fn add(&mut self, value: &Value) {
        let Some(float) = value.as_f64() else { return };
        self.count += 1;
        self.integers &= matches!(value, Value::Integer(_));
        self.decimals |= matches!(value, Value::Decimal(_));
        let found = exact(value);
        self.rough |= is_rough(value, found);
        self.exact = self.exact.and_then(|sum| sum.checked_add(found?));
        self.float += float;
    }

    fn merge(&mut self, other: &Self) {
        self.count += other.count;
        self.integers &= other.integers;
        self.decimals |= other.decimals;
        self.rough |= other.rough;
        self.exact = self.exact.and_then(|sum| sum.checked_add(other.exact?));
        self.float += other.float;
    }

    fn value(&self, decimal: bool) -> Result<Value, ErrorCode> {
        if decimal || self.decimals {
            return self.exact.map(Value::Decimal).ok_or(ErrorCode::Number);
        }
        Ok(match self.exact {
            Some(sum) if self.integers => sum
                .to_i64()
                .map_or_else(|| Value::float(sum.to_f64()), Value::Integer),
            Some(sum) => Value::float(sum.to_f64()),
            None => Value::float(self.float),
        })
    }
}

/// 숫자를 훑어 얻은 것. 전체 열은 한 번 훑고 그 열을 읽는 모든 수식이 나눠 쓴다.
#[derive(Clone, Debug)]
pub(crate) struct Digest {
    total: Total,
    greatest: Option<Value>,
    least: Option<Value>,
    /// 읽은 셀의 수. 나눠 쓰는 수식도 한도를 똑같이 따른다.
    cells: usize,
    failed: Option<ErrorCode>,
}

/// 나눠 쓸 수 있는 조건: 오류에서 멈추는지, 십진수로 읽는지와 열
pub(crate) type DigestKey = (bool, bool, Vec<ColumnId>);

impl Digest {
    fn new() -> Self {
        Self {
            total: Total::new(),
            greatest: None,
            least: None,
            cells: 0,
            failed: None,
        }
    }

    fn keep(place: &mut Option<Value>, value: &Value, wanted: Ordering) {
        if place
            .as_ref()
            .is_none_or(|best| compare_numbers(value, best) == Some(wanted))
        {
            *place = Some(value.clone());
        }
    }

    fn add(&mut self, value: &Value) {
        self.total.add(value);
        Self::keep(&mut self.greatest, value, Ordering::Greater);
        Self::keep(&mut self.least, value, Ordering::Less);
    }

    fn merge(&mut self, other: &Self) {
        self.total.merge(&other.total);
        if let Some(value) = &other.greatest {
            Self::keep(&mut self.greatest, value, Ordering::Greater);
        }
        if let Some(value) = &other.least {
            Self::keep(&mut self.least, value, Ordering::Less);
        }
    }
}

/// 숫자를 십진수로. 담을 수 없으면 `None`이다.
fn exact(value: &Value) -> Option<Decimal> {
    match value {
        Value::Integer(value) => Some((*value).into()),
        Value::Float(value) => Decimal::from_f64(*value),
        Value::Decimal(value) => Some(*value),
        _ => None,
    }
}

/// 실수를 십진수로 옮기면서 끝자리가 달라졌을 수 있는지
fn is_rough(value: &Value, exact: Option<Decimal>) -> bool {
    matches!(value, Value::Float(_)) && exact.is_some_and(|made| made.digits() > TRUSTED_DIGITS)
}

pub(crate) fn compare_numbers(one: &Value, other: &Value) -> Option<Ordering> {
    if let (Value::Integer(one), Value::Integer(other)) = (one, other) {
        return Some(one.cmp(other));
    }
    if (matches!(one, Value::Decimal(_)) || matches!(other, Value::Decimal(_)))
        && let (Some(one), Some(other)) = (exact(one), exact(other))
    {
        return Some(one.cmp(&other));
    }
    one.as_f64()?.partial_cmp(&other.as_f64()?)
}

/// 숫자를 소수점 아래 `places`자리로 맞춘다. 십진수가 아니면 화면에 보이는 숫자를 기준으로 맞춘다.
pub(crate) fn round(value: &Value, places: i32, rounding: Rounding) -> Result<Value, ErrorCode> {
    match value {
        Value::Integer(_) if places >= 0 => Ok(value.clone()),
        Value::Decimal(number) => number
            .round(places, rounding)
            .map(Value::Decimal)
            .ok_or(ErrorCode::Number),
        Value::Integer(_) | Value::Float(_) => {
            let Some(number) = exact(value) else {
                return round_beyond(value, places, rounding);
            };
            let made = number.round(places, rounding).ok_or(ErrorCode::Number)?;
            Ok(Value::number(made.to_f64()))
        }
        _ => Err(ErrorCode::Value),
    }
}

/// 십진수로 담지 못한 실수를 맞춘다.
fn round_beyond(value: &Value, places: i32, rounding: Rounding) -> Result<Value, ErrorCode> {
    let number = value.as_f64().unwrap_or(0.0);
    let most = i32::try_from(MAX_SCALE).unwrap_or(i32::MAX);
    if number.abs() >= 1.0 || places >= most {
        // 큰 수에는 소수점 아래가 없다.
        return Ok(value.clone());
    }
    if let Some(head) = Decimal::parse(&format!("{number:.*}", MAX_SCALE as usize))
        && !head.is_zero()
    {
        let made = head.round(places, rounding).ok_or(ErrorCode::Number)?;
        return Ok(Value::number(made.to_f64()));
    }
    // 0에 가까워도 0은 아니다. 방향이 있는 방식은 그 자리의 1이 된다.
    let away = match rounding {
        Rounding::Up => true,
        Rounding::Ceiling => number > 0.0,
        Rounding::Floor => number < 0.0,
        _ => false,
    };
    if !away {
        return Ok(Value::Integer(0));
    }
    let unit: f64 = format!("1e{}", -places).parse().unwrap_or(f64::NAN);
    Ok(Value::number(unit.copysign(number)))
}

/// 숫자처럼 적은 글자. 앞뒤 빈칸과 천 단위 쉼표는 받지 않는다.
pub(crate) fn read_number(text: &str) -> Option<Value> {
    let decimal = Decimal::parse(text.trim())?;
    Some(
        decimal
            .to_i64()
            .map_or_else(|| Value::float(decimal.to_f64()), Value::Integer),
    )
}

/// 견줄 숫자. 실수로 담으면 끝자리를 잃는 글자는 십진수로 읽는다.
pub(crate) fn read_exactly(text: &str) -> Option<Value> {
    let decimal = Decimal::parse(text.trim())?;
    let near = read_number(text)?;
    Some(if exact(&near) == Some(decimal) {
        near
    } else {
        Value::Decimal(decimal)
    })
}

impl<'a> Evaluator<'a> {
    pub(crate) fn new(
        sheet: &'a Sheet,
        row: Option<RowId>,
        column: ColumnId,
        deadline: f64,
    ) -> Self {
        Self {
            sheet,
            row,
            decimal: sheet.numeric(column).decimal,
            operations: 0,
            cells: 0,
            started: sheet.now(),
            deadline,
            approximate: false,
        }
    }

    fn fail<T>(code: ErrorCode, node: &Node) -> Evaluated<T> {
        Err(Failure {
            code,
            span: node.span.clone(),
        })
    }

    fn step(&mut self, node: &Node) -> Evaluated<()> {
        self.operations += 1;
        if self.operations > self.sheet.settings.limits.operations {
            return Self::fail(ErrorCode::Limit, node);
        }
        if self.operations.is_multiple_of(TICK) {
            let now = self.sheet.now();
            if now - self.started > self.sheet.settings.limits.formula_ms || now > self.deadline {
                return Self::fail(ErrorCode::Timeout, node);
            }
        }
        Ok(())
    }

    /// 셀 하나를 읽는다. 셀에 든 오류도 값으로 돌려준다. 볼 수 없거나 없는 셀은 실패다.
    fn peek(&mut self, cell: Cell, node: &Node) -> Evaluated<&'a Value> {
        self.step(node)?;
        self.cells += 1;
        if self.cells > self.sheet.settings.limits.cells {
            return Self::fail(ErrorCode::Limit, node);
        }
        self.sheet
            .readable(cell)
            .or_else(|code| Self::fail(code, node))
    }

    /// 계산을 끝내지 못한 셀은 값이 없는 셀이 아니므로 세거나 건너뛰지 않는다.
    fn finished(&mut self, cell: Cell, node: &Node) -> Evaluated<&'a Value> {
        match self.peek(cell, node)? {
            Value::Error(code) if code.is_stopped() => Self::fail(code.clone(), node),
            value => Ok(value),
        }
    }

    fn read(&mut self, cell: Cell, node: &Node) -> Evaluated<&'a Value> {
        match self.peek(cell, node)? {
            Value::Error(code) => Self::fail(code.clone(), node),
            value => Ok(value),
        }
    }

    pub(crate) fn value(&mut self, node: &'a Node) -> Evaluated<Value> {
        self.step(node)?;
        match &node.expr {
            Expr::Number(text) => self.literal(text, node),
            Expr::Literal(value) => Ok(value.clone()),
            Expr::Group(inner) => self.value(inner),
            Expr::Plus(inner) => self.number(inner),
            Expr::Negate(inner) => {
                let value = self.number(inner)?;
                self.arithmetic(Operator::Subtract, &Value::Integer(0), &value, node)
            }
            Expr::Percent(inner) => {
                let value = self.number(inner)?;
                self.arithmetic(Operator::Divide, &value, &Value::Integer(100), node)
            }
            Expr::Chain(first, rest) => {
                let mut value = self.value(first)?;
                let mut left: &Node = first;
                for (operator, next) in rest {
                    self.step(next)?;
                    let right = self.value(next)?;
                    value = self.binary(*operator, (value, left), (right, next), node)?;
                    left = next;
                }
                Ok(value)
            }
            Expr::Call(function, arguments) => self.call(*function, arguments, node),
            Expr::Broken(_, code) => Self::fail(code.clone(), node),
            Expr::Linked {
                sheet, from, to, ..
            } => {
                // 한 행 한 열뿐이면 그 셀과 같다.
                let cells = self
                    .sheet
                    .linked(sheet, from, to)
                    .or_else(|code| Self::fail(code, node))?;
                match (cells.rows, cells.columns.len()) {
                    (1, 1) => self.read(cells.at(0, 0), node).cloned(),
                    _ => Self::fail(ErrorCode::Value, node),
                }
            }
            Expr::Reference(reference) => match self.single(reference, node)? {
                Some(cell) => self.read(cell, node).cloned(),
                None => Self::fail(ErrorCode::Value, node),
            },
        }
    }

    fn literal(&self, text: &str, node: &Node) -> Evaluated<Value> {
        if self.decimal {
            return Decimal::parse(text)
                .map(Value::Decimal)
                .map_or_else(|| Self::fail(ErrorCode::Number, node), Ok);
        }
        if let Ok(value) = text.parse() {
            return Ok(Value::Integer(value));
        }
        let value = text.parse().unwrap_or(f64::NAN);
        match Value::number(value) {
            Value::Error(code) => Self::fail(code, node),
            value => Ok(value),
        }
    }

    /// 셀 하나를 가리키면 그 셀, 범위면 `None`이다.
    fn single(&self, reference: &'a Reference, node: &Node) -> Evaluated<Option<Cell>> {
        match reference {
            Reference::Cell { row, column, .. } => {
                let row = match row {
                    RowOf::At(row) => Some(*row),
                    RowOf::Current => self.row,
                };
                match row {
                    Some(row) => Ok(Some(Cell {
                        row,
                        column: *column,
                    })),
                    None => Self::fail(ErrorCode::Reference, node),
                }
            }
            Reference::Name(name) => match self.sheet.named(name) {
                Some(found) => self.single(found, node),
                None => Self::fail(ErrorCode::Name, node),
            },
            // 한 칸짜리 범위는 그 셀과 같다.
            Reference::Range { rows, columns, .. } => match (rows.as_slice(), columns.as_slice()) {
                ([row], [column]) => Ok(Some(Cell {
                    row: *row,
                    column: *column,
                })),
                _ => Ok(None),
            },
            Reference::Columns { .. } => Ok(None),
        }
    }

    fn as_number(&mut self, value: Value, node: &Node) -> Evaluated<Value> {
        let settings = &self.sheet.settings;
        match value {
            Value::Integer(_) | Value::Float(_) | Value::Decimal(_) => Ok(value),
            Value::Empty if settings.strict => Self::fail(ErrorCode::Value, node),
            Value::Empty => Ok(Value::Integer(0)),
            Value::Bool(value) => Ok(Value::Integer(value.into())),
            Value::Text(text) if settings.coerce => self
                .spelled(&text)
                .map_or_else(|| Self::fail(ErrorCode::Value, node), Ok),
            Value::Text(_) => Self::fail(ErrorCode::Value, node),
            Value::Error(code) => Self::fail(code, node),
        }
    }

    /// 숫자처럼 적은 글자를 이 열의 방식으로 읽는다.
    fn spelled(&self, text: &str) -> Option<Value> {
        if self.decimal {
            Decimal::parse(text.trim()).map(Value::Decimal)
        } else {
            read_number(text)
        }
    }

    fn number(&mut self, node: &'a Node) -> Evaluated<Value> {
        let value = self.value(node)?;
        self.as_number(value, node)
    }

    fn exactly(&mut self, value: &Value) -> Option<Decimal> {
        let made = exact(value);
        self.approximate |= is_rough(value, made);
        made
    }

    fn arithmetic(
        &mut self,
        operator: Operator,
        one: &Value,
        other: &Value,
        node: &Node,
    ) -> Evaluated<Value> {
        let made = if self.decimal
            || matches!(one, Value::Decimal(_))
            || matches!(other, Value::Decimal(_))
        {
            match (self.exactly(one), self.exactly(other)) {
                (Some(one), Some(other)) => match operator {
                    Operator::Add => one.checked_add(other).ok_or(ErrorCode::Number),
                    Operator::Subtract => one.checked_sub(other).ok_or(ErrorCode::Number),
                    Operator::Multiply => one.checked_mul(other).ok_or(ErrorCode::Number),
                    _ if other.is_zero() => Err(ErrorCode::DivideByZero),
                    _ => one.checked_div(other).ok_or(ErrorCode::Number),
                }
                .map(Value::Decimal),
                // 십진수로 정확히 옮길 수 없는 크기다.
                _ => Err(ErrorCode::Number),
            }
        } else if let (Value::Integer(one), Value::Integer(other)) = (one, other) {
            integers(operator, *one, *other)
        } else {
            let (one, other) = (one.as_f64().unwrap_or(0.0), other.as_f64().unwrap_or(0.0));
            match operator {
                Operator::Add => Ok(one + other),
                Operator::Subtract => Ok(one - other),
                Operator::Multiply => Ok(one * other),
                _ if other == 0.0 => Err(ErrorCode::DivideByZero),
                _ => Ok(one / other),
            }
            .map(Value::float)
        };
        match made {
            Ok(Value::Error(code)) | Err(code) => Self::fail(code, node),
            Ok(value) => Ok(value),
        }
    }

    fn binary(
        &mut self,
        operator: Operator,
        (one, left): (Value, &Node),
        (other, right): (Value, &Node),
        node: &Node,
    ) -> Evaluated<Value> {
        if matches!(
            operator,
            Operator::Add | Operator::Subtract | Operator::Multiply | Operator::Divide
        ) {
            let one = self.as_number(one, left)?;
            let other = self.as_number(other, right)?;
            // 0으로 나눈 자리는 분모다.
            let at = if operator == Operator::Divide {
                right
            } else {
                node
            };
            return self.arithmetic(operator, &one, &other, at);
        }
        let order = compare(&one, &other);
        let answer = match operator {
            Operator::Equal => order == Some(Ordering::Equal),
            Operator::NotEqual => order != Some(Ordering::Equal),
            _ => {
                let Some(order) = order else {
                    return Self::fail(ErrorCode::Value, node);
                };
                match operator {
                    Operator::Less => order.is_lt(),
                    Operator::LessOrEqual => order.is_le(),
                    Operator::Greater => order.is_gt(),
                    _ => order.is_ge(),
                }
            }
        };
        Ok(Value::Bool(answer))
    }

    // ── 범위 ─────────────────────────────────────────────

    /// 참조면 그 셀들을 줄 순서로 본다. 참조가 아니면 `false`다.
    fn each_cell(
        &mut self,
        node: &'a Node,
        run: &mut impl FnMut(&mut Self, Cell) -> Evaluated<()>,
    ) -> Evaluated<bool> {
        let mut inner = node;
        while let Expr::Group(next) = &inner.expr {
            inner = next;
        }
        if let Expr::Linked {
            sheet, from, to, ..
        } = &inner.expr
        {
            let cells = self
                .sheet
                .linked(sheet, from, to)
                .or_else(|code| Self::fail(code, node))?;
            for row in 0..cells.rows {
                for column in 0..cells.columns.len() {
                    run(self, cells.at(row, column))?;
                }
            }
            return Ok(true);
        }
        let Expr::Reference(reference) = &inner.expr else {
            return Ok(false);
        };
        let mut reference = reference;
        if let Reference::Name(name) = reference {
            let Some(found) = self.sheet.named(name) else {
                return Self::fail(ErrorCode::Name, node);
            };
            reference = found;
        }
        let sheet = self.sheet;
        match reference {
            Reference::Range { rows, columns, .. } => {
                let mut left = false;
                for row in rows {
                    // 지운 행은 범위에서 빠진다.
                    if sheet.is_removed(*row) {
                        continue;
                    }
                    for column in columns {
                        if sheet.is_column_removed(*column) {
                            continue;
                        }
                        left = true;
                        run(
                            self,
                            Cell {
                                row: *row,
                                column: *column,
                            },
                        )?;
                    }
                }
                if !left {
                    return Self::fail(ErrorCode::Reference, node);
                }
            }
            Reference::Columns { columns, .. } => {
                if !sheet.complete {
                    // 받은 일부의 결과를 전체의 결과로 보이지 않는다.
                    return Self::fail(ErrorCode::NotAvailable, node);
                }
                if columns
                    .iter()
                    .all(|column| sheet.is_column_removed(*column))
                {
                    return Self::fail(ErrorCode::Reference, node);
                }
                for row in sheet.rows() {
                    for column in columns {
                        if !sheet.is_column_removed(*column) {
                            run(
                                self,
                                Cell {
                                    row: *row,
                                    column: *column,
                                },
                            )?;
                        }
                    }
                }
            }
            _ => {
                if let Some(cell) = self.single(reference, node)? {
                    run(self, cell)?;
                }
            }
        }
        Ok(true)
    }

    /// 집계할 숫자를 하나씩 준다. 범위의 빈 셀, 글자와 참거짓은 세지 않는다.
    fn numbers(
        &mut self,
        arguments: &'a [Node],
        errors: bool,
        mut run: impl FnMut(&Value),
    ) -> Evaluated<()> {
        let coerce = self.sheet.settings.coerce;
        for node in arguments {
            let from_cells = self.each_cell(node, &mut |this, cell| {
                match this.finished(cell, node)? {
                    Value::Error(code) if errors => return Self::fail(code.clone(), node),
                    Value::Text(text) if coerce => {
                        if let Some(number) = this.spelled(text) {
                            run(&number);
                        }
                    }
                    value if value.is_number() => run(value),
                    _ => {}
                }
                Ok(())
            })?;
            if !from_cells {
                match self.value(node)? {
                    Value::Empty => {}
                    value => {
                        let value = self.as_number(value, node)?;
                        run(&value);
                    }
                }
            }
        }
        Ok(())
    }

    /// 열 전체를 가리키면 그 열들. 셀이나 범위면 `None`이다.
    fn whole(&self, node: &'a Node) -> Option<Vec<ColumnId>> {
        let mut inner = node;
        while let Expr::Group(next) = &inner.expr {
            inner = next;
        }
        match &inner.expr {
            Expr::Linked {
                sheet, from, to, ..
            } => {
                let cells = self.sheet.linked(sheet, from, to).ok()?;
                Some(
                    (0..cells.columns.len())
                        .map(|at| cells.at(0, at).column)
                        .collect(),
                )
            }
            Expr::Reference(reference) => {
                let found = match reference {
                    Reference::Name(name) => self.sheet.named(name)?,
                    reference => reference,
                };
                match found {
                    Reference::Columns { columns, .. } => Some(columns.clone()),
                    _ => None,
                }
            }
            _ => None,
        }
    }

    /// 다른 수식이 이미 읽은 셀도 이 수식이 읽은 것으로 센다. 계산하는 순서에 따라 한도가 달라지지 않는다.
    fn charge(&mut self, cells: usize, node: &Node) -> Evaluated<()> {
        self.cells += cells;
        self.operations += cells;
        let limits = &self.sheet.settings.limits;
        if self.cells > limits.cells || self.operations > limits.operations {
            return Self::fail(ErrorCode::Limit, node);
        }
        Ok(())
    }

    fn digest(&mut self, arguments: &'a [Node], errors: bool) -> Evaluated<Digest> {
        let mut digest = Digest::new();
        for node in arguments {
            let part = std::slice::from_ref(node);
            let Some(columns) = self.whole(node) else {
                self.numbers(part, errors, |value| digest.add(value))?;
                continue;
            };
            let key = (errors, self.decimal, columns);
            let kept = self.sheet.digest(&key);
            let kept = if let Some(kept) = kept {
                self.charge(kept.cells, node)?;
                kept
            } else {
                let before = self.cells;
                let mut own = Digest::new();
                match self.numbers(part, errors, |value| own.add(value)) {
                    Err(failure) if failure.code.is_stopped() => return Err(failure),
                    Err(failure) => own.failed = Some(failure.code),
                    Ok(()) => {}
                }
                own.cells = self.cells - before;
                self.sheet.keep_digest(key, &own);
                own
            };
            if let Some(code) = &kept.failed {
                return Self::fail(code.clone(), node);
            }
            digest.merge(&kept);
        }
        Ok(digest)
    }

    fn total(&mut self, arguments: &'a [Node]) -> Evaluated<Total> {
        Ok(self.digest(arguments, true)?.total)
    }

    fn sum(&mut self, total: &Total, node: &Node) -> Evaluated<Value> {
        self.approximate |= total.rough && (self.decimal || total.decimals);
        total
            .value(self.decimal)
            .or_else(|code| Self::fail(code, node))
    }

    fn truth(&mut self, value: &Value, node: &Node) -> Evaluated<bool> {
        match value {
            Value::Bool(value) => Ok(*value),
            Value::Empty => Ok(false),
            Value::Error(code) => Self::fail(code.clone(), node),
            Value::Text(_) => Self::fail(ErrorCode::Value, node),
            number => Ok(number.as_f64() != Some(0.0)),
        }
    }

    fn truths(&mut self, arguments: &'a [Node], node: &Node, any: bool) -> Evaluated<Value> {
        let mut seen = false;
        let mut answer = !any;
        for argument in arguments {
            let from_cells = self.each_cell(argument, &mut |this, cell| {
                let value = this.read(cell, argument)?;
                if matches!(value, Value::Bool(_)) || value.is_number() {
                    let found = this.truth(value, argument)?;
                    seen = true;
                    answer = if any {
                        answer || found
                    } else {
                        answer && found
                    };
                }
                Ok(())
            })?;
            if !from_cells {
                let value = self.value(argument)?;
                let found = self.truth(&value, argument)?;
                seen = true;
                answer = if any {
                    answer || found
                } else {
                    answer && found
                };
            }
        }
        if seen {
            Ok(Value::Bool(answer))
        } else {
            Self::fail(ErrorCode::Value, node)
        }
    }

    fn cells_of(&mut self, node: &'a Node) -> Evaluated<Vec<Cell>> {
        let mut cells = Vec::new();
        let limit = self.sheet.settings.limits.cells;
        let ranged = self.each_cell(node, &mut |_, cell| {
            if cells.len() >= limit {
                return Self::fail(ErrorCode::Limit, node);
            }
            cells.push(cell);
            Ok(())
        })?;
        if ranged {
            Ok(cells)
        } else {
            Self::fail(ErrorCode::Value, node)
        }
    }

    /// 조건에 맞는 셀의 짝을 더한다. 더할 범위가 없으면 조건을 본 셀 자신이다.
    fn total_if(&mut self, arguments: &'a [Node]) -> Evaluated<(usize, Total)> {
        let tested = self.cells_of(&arguments[0])?;
        let wanted = self.value(&arguments[1])?;
        let criterion = Criterion::read(&wanted);
        let added = match arguments.get(2) {
            Some(node) => {
                let cells = self.cells_of(node)?;
                if cells.len() != tested.len() {
                    return Self::fail(ErrorCode::Value, node);
                }
                Some(paired(&tested, cells))
            }
            None => None,
        };
        let mut matched = 0;
        let mut total = Total::new();
        for (index, cell) in tested.iter().enumerate() {
            let value = self.finished(*cell, &arguments[0])?;
            if !criterion.matches(value) {
                continue;
            }
            matched += 1;
            let (value, node) = match &added {
                Some(cells) => (self.peek(cells[index], &arguments[2])?, &arguments[2]),
                None => (value, &arguments[0]),
            };
            match value {
                Value::Error(code) => return Self::fail(code.clone(), node),
                Value::Text(text) if self.sheet.settings.coerce => {
                    if let Some(number) = self.spelled(text) {
                        total.add(&number);
                    }
                }
                value => total.add(value),
            }
        }
        Ok((matched, total))
    }

    fn average(&mut self, total: &Total, node: &Node) -> Evaluated<Value> {
        if total.count == 0 {
            return Self::fail(ErrorCode::DivideByZero, node);
        }
        let sum = self.sum(total, node)?;
        let count = Value::Integer(i64::try_from(total.count).unwrap_or(i64::MAX));
        self.arithmetic(Operator::Divide, &sum, &count, node)
    }

    // ── 함수 ─────────────────────────────────────────────

    fn call(
        &mut self,
        function: Function,
        arguments: &'a [Node],
        node: &'a Node,
    ) -> Evaluated<Value> {
        if !self.sheet.settings.allows(function) {
            return Self::fail(ErrorCode::Permission, node);
        }
        match function {
            Function::Sum => {
                let total = self.total(arguments)?;
                self.sum(&total, node)
            }
            Function::Average => {
                let total = self.total(arguments)?;
                self.average(&total, node)
            }
            Function::Count => {
                let count = self.digest(arguments, false)?.total.count;
                Ok(Value::Integer(i64::try_from(count).unwrap_or(i64::MAX)))
            }
            Function::Max | Function::Min => {
                let digest = self.digest(arguments, true)?;
                let best = if function == Function::Max {
                    digest.greatest
                } else {
                    digest.least
                };
                Ok(best.unwrap_or(Value::Integer(0)))
            }
            Function::Abs => {
                let value = self.number(&arguments[0])?;
                if value.as_f64().is_some_and(|number| number < 0.0) {
                    self.arithmetic(Operator::Subtract, &Value::Integer(0), &value, node)
                } else {
                    Ok(value)
                }
            }
            Function::Round => {
                let value = self.number(&arguments[0])?;
                let places = match arguments.get(1) {
                    Some(argument) => {
                        let places = self.number(argument)?;
                        let places = places.as_f64().unwrap_or(0.0).trunc();
                        if places.abs() > 100.0 {
                            return Self::fail(ErrorCode::Number, argument);
                        }
                        places as i32
                    }
                    None => 0,
                };
                round(&value, places, self.sheet.settings.round_function)
                    .or_else(|code| Self::fail(code, node))
            }
            Function::If => {
                let condition = self.value(&arguments[0])?;
                if self.truth(&condition, &arguments[0])? {
                    self.value(&arguments[1])
                } else {
                    arguments
                        .get(2)
                        .map_or(Ok(Value::Bool(false)), |other| self.value(other))
                }
            }
            Function::And => self.truths(arguments, node, false),
            Function::Or => self.truths(arguments, node, true),
            Function::Not => {
                let value = self.value(&arguments[0])?;
                Ok(Value::Bool(!self.truth(&value, &arguments[0])?))
            }
            Function::SumIf => {
                let (_, total) = self.total_if(arguments)?;
                self.sum(&total, node)
            }
            Function::CountIf => {
                // 센 셀의 값은 더하지 않으므로 오류가 든 셀도 조건에 맞으면 센다.
                let cells = self.cells_of(&arguments[0])?;
                let wanted = self.value(&arguments[1])?;
                let criterion = Criterion::read(&wanted);
                let mut count = 0;
                for cell in cells {
                    count += i64::from(criterion.matches(self.finished(cell, &arguments[0])?));
                }
                Ok(Value::Integer(count))
            }
            Function::AverageIf => {
                let (_, total) = self.total_if(arguments)?;
                self.average(&total, node)
            }
            Function::IfError => match self.value(&arguments[0]) {
                Err(failure) if !failure.code.is_stopped() => self.value(&arguments[1]),
                other => other,
            },
            Function::IsError => match self.value(&arguments[0]) {
                Err(failure) if !failure.code.is_stopped() => Ok(Value::Bool(true)),
                Err(failure) => Err(failure),
                Ok(_) => Ok(Value::Bool(false)),
            },
            Function::IsBlank => Ok(Value::Bool(matches!(
                self.value(&arguments[0])?,
                Value::Empty
            ))),
        }
    }
}

/// 정렬한 뒤에는 행을 적은 범위와 전체 열의 순서가 다를 수 있다. 같은 행들이면 행끼리 짝짓는다.
fn paired(tested: &[Cell], added: Vec<Cell>) -> Vec<Cell> {
    let rows = |cells: &[Cell]| {
        let mut rows: Vec<RowId> = cells.iter().map(|cell| cell.row).collect();
        rows.dedup();
        rows
    };
    // 다른 표의 행 번호는 이 표의 번호와 뜻이 다르다. 적힌 순서대로 짝짓는다.
    let strange = |cells: &[Cell]| cells.first().is_some_and(|cell| is_linked(cell.column));
    if strange(tested) || strange(&added) {
        return added;
    }
    let (wanted, given) = (rows(tested), rows(&added));
    if wanted == given || wanted.len() != given.len() {
        return added;
    }
    let width = added.len() / given.len();
    let places: HashMap<RowId, usize> = given
        .iter()
        .enumerate()
        .map(|(place, row)| (*row, place * width))
        .collect();
    let order: Option<Vec<usize>> = wanted.iter().map(|row| places.get(row).copied()).collect();
    match order {
        Some(order) => order
            .into_iter()
            .flat_map(|from| added[from..from + width].iter().copied())
            .collect(),
        None => added,
    }
}

fn integers(operator: Operator, one: i64, other: i64) -> Result<Value, ErrorCode> {
    let made = match operator {
        Operator::Add => one.checked_add(other),
        Operator::Subtract => one.checked_sub(other),
        Operator::Multiply => one.checked_mul(other),
        _ if other == 0 => return Err(ErrorCode::DivideByZero),
        // 나누어떨어지지 않으면 소수다.
        _ if one.checked_rem(other) == Some(0) => one.checked_div(other),
        _ => None,
    };
    if let Some(value) = made {
        return Ok(Value::Integer(value));
    }
    let (one, other) = (one as f64, other as f64);
    Ok(Value::float(match operator {
        Operator::Add => one + other,
        Operator::Subtract => one - other,
        Operator::Multiply => one * other,
        _ => one / other,
    }))
}

/// 같은 종류끼리 견준다. 빈 셀은 0이나 빈 글자와 같다. 종류가 다르면 `None`이다.
pub(crate) fn compare(one: &Value, other: &Value) -> Option<Ordering> {
    let empty = Value::text("");
    match (one, other) {
        (Value::Empty, Value::Empty) => Some(Ordering::Equal),
        (Value::Empty, Value::Text(_)) => compare(&empty, other),
        (Value::Text(_), Value::Empty) => compare(one, &empty),
        (Value::Empty, Value::Bool(_)) => compare(&Value::Bool(false), other),
        (Value::Bool(_), Value::Empty) => compare(one, &Value::Bool(false)),
        (Value::Empty, _) => compare(&Value::Integer(0), other),
        (_, Value::Empty) => compare(one, &Value::Integer(0)),
        (Value::Bool(one), Value::Bool(other)) => Some(one.cmp(other)),
        (Value::Text(one), Value::Text(other)) => {
            Some(one.to_lowercase().cmp(&other.to_lowercase()))
        }
        _ if one.is_number() && other.is_number() => compare_numbers(one, other),
        _ => None,
    }
}
