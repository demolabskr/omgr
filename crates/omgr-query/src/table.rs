//! 열 단위로 값을 보관하는 자료.

use std::collections::BTreeMap;

use crate::{Invalid, Rows, Value, ValueRef};

/// 글 끝 위치의 맨 위 비트. 빈 값을 빈 글과 구별한다.
const NULL: u32 = 1 << 31;

/// 글을 한 버퍼에 이어 붙인다. 행마다 따로 할당하지 않아 끝 위치 4바이트만 더 든다.
#[derive(Clone, Debug, Default)]
struct Texts {
    data: String,
    ends: Vec<u32>,
    /// 나중에 고친 글. 버퍼의 뒤쪽을 모두 밀지 않으려고 따로 둔다.
    patches: BTreeMap<usize, Option<String>>,
}

impl Texts {
    fn nulls(count: usize, capacity: usize) -> Self {
        let mut ends = Vec::with_capacity(capacity.max(count));
        ends.resize(count, NULL);
        Self {
            data: String::new(),
            ends,
            patches: BTreeMap::new(),
        }
    }

    /// 길이는 `Table::append`가 미리 검사한다.
    fn push(&mut self, text: Option<&str>) {
        let null = match text {
            Some(text) => {
                self.data.push_str(text);
                0
            }
            None => NULL,
        };
        self.ends.push(self.data.len() as u32 | null);
    }

    fn get(&self, row: usize) -> Option<&str> {
        if let Some(text) = self.patches.get(&row) {
            return text.as_deref();
        }
        let end = *self.ends.get(row)?;
        if end & NULL != 0 {
            return None;
        }
        let before = row.checked_sub(1).and_then(|row| self.ends.get(row));
        let start = before.map_or(0, |end| end & !NULL);
        self.data.get(start as usize..end as usize)
    }

    fn fits(&self, more: usize) -> bool {
        self.data.len().saturating_add(more) < NULL as usize
    }

    fn shrink(&mut self) {
        self.data.shrink_to_fit();
        self.ends.shrink_to_fit();
    }
}

#[derive(Clone, Debug)]
enum Column {
    /// 아직 빈 값만 받아 자료형을 정하지 않았다.
    Nulls(usize),
    /// NaN은 빈 값이다.
    Number(Vec<f64>),
    Text(Texts),
    /// 참거짓, 여러 값을 고른 셀이나 여러 자료형이 섞인 열.
    Mixed(Vec<Value>),
}

impl Column {
    fn push(&mut self, value: Value, capacity: usize) {
        match (&mut *self, value) {
            (Self::Nulls(count), Value::Null) => *count += 1,
            (Self::Nulls(count), value) => {
                let count = *count;
                *self = match value {
                    Value::Number(_) => {
                        let mut numbers = Vec::with_capacity(capacity.max(count + 1));
                        numbers.resize(count, f64::NAN);
                        Self::Number(numbers)
                    }
                    Value::Text(_) => Self::Text(Texts::nulls(count, capacity)),
                    _ => Self::Mixed(vec![Value::Null; count]),
                };
                self.push(value, capacity);
            }
            (Self::Number(numbers), Value::Null) => numbers.push(f64::NAN),
            (Self::Number(numbers), Value::Number(number)) => numbers.push(number),
            (Self::Text(texts), Value::Null) => texts.push(None),
            (Self::Text(texts), Value::Text(text)) => texts.push(Some(&text)),
            (Self::Mixed(values), value) => values.push(value),
            (_, value) => {
                self.mix();
                self.push(value, capacity);
            }
        }
    }

    /// 이미 있는 행의 값을 바꾼다.
    fn set(&mut self, row: usize, value: Value) {
        match (&mut *self, value) {
            (Self::Nulls(_), Value::Null) => {}
            (Self::Number(numbers), Value::Null) => numbers[row] = f64::NAN,
            (Self::Number(numbers), Value::Number(number)) => numbers[row] = number,
            (Self::Text(texts), Value::Null) => {
                texts.patches.insert(row, None);
            }
            (Self::Text(texts), Value::Text(text)) => {
                texts.patches.insert(row, Some(text));
            }
            (Self::Mixed(values), value) => values[row] = value,
            (_, value) => {
                self.mix();
                self.set(row, value);
            }
        }
    }

    /// 자료형이 다른 값이 들어왔다. 지금까지의 값을 그대로 옮긴다.
    fn mix(&mut self) {
        let len = match self {
            Self::Nulls(count) => *count,
            Self::Number(numbers) => numbers.len(),
            Self::Text(texts) => texts.ends.len(),
            Self::Mixed(_) => return,
        };
        let values = (0..len).map(|row| self.get(row).into()).collect();
        *self = Self::Mixed(values);
    }

    fn get(&self, row: usize) -> ValueRef<'_> {
        match self {
            Self::Nulls(_) => ValueRef::Null,
            Self::Number(numbers) => numbers
                .get(row)
                .filter(|number| !number.is_nan())
                .map_or(ValueRef::Null, |number| ValueRef::Number(*number)),
            Self::Text(texts) => texts.get(row).map_or(ValueRef::Null, ValueRef::Text),
            Self::Mixed(values) => values.get(row).map_or(ValueRef::Null, ValueRef::from),
        }
    }
}

fn text_len(values: &[Value]) -> usize {
    values
        .iter()
        .map(|value| match value {
            Value::Text(text) => text.len(),
            _ => 0,
        })
        .sum()
}

/// 브라우저 처리에서 검색과 정렬에 쓰는 열만 담는다. 열 순서는 `Field` 목록과 같아야 한다.
#[derive(Clone, Debug)]
pub struct Table {
    keys: Texts,
    columns: Vec<Column>,
    /// 예상 행 수. 버퍼를 한 번에 잡는다.
    capacity: usize,
}

impl Table {
    /// 열의 길이가 행 수와 다르거나 유한하지 않은 숫자가 있으면 그 위치를 돌려준다.
    /// 행 키의 중복은 부르는 쪽이 검사한다.
    pub fn new(keys: Vec<String>, columns: Vec<Vec<Value>>) -> Result<Self, Invalid> {
        let mut table = Self::with_capacity(columns.len(), keys.len());
        table.append(keys, columns)?;
        table.finish();
        Ok(table)
    }

    /// 빈 자료를 만들고 `append`로 나눠 채운다. `rows`는 예상 행 수다.
    pub fn with_capacity(columns: usize, rows: usize) -> Self {
        let mut keys = Texts::default();
        keys.ends.reserve(rows);
        Self {
            keys,
            columns: vec![Column::Nulls(0); columns],
            capacity: rows,
        }
    }

    /// 행 묶음 하나를 뒤에 붙인다. 오류가 있으면 아무것도 붙이지 않는다.
    /// 오류의 위치는 전체에서의 열과 행 순번이다.
    pub fn append(&mut self, keys: Vec<String>, chunks: Vec<Vec<Value>>) -> Result<(), Invalid> {
        if chunks.len() != self.columns.len() {
            return Err(Invalid::at("columns"));
        }
        let before = self.len();
        if !self.keys.fits(keys.iter().map(String::len).sum()) {
            return Err(Invalid::at("rows"));
        }
        for (index, (column, chunk)) in self.columns.iter().zip(&chunks).enumerate() {
            let full = matches!(column, Column::Text(texts) if !texts.fits(text_len(chunk)));
            if chunk.len() != keys.len() || full {
                return Err(Invalid::at(format!("columns[{index}]")));
            }
            let broken = |value: &Value| matches!(value, Value::Number(n) if !n.is_finite());
            if let Some(row) = chunk.iter().position(broken) {
                return Err(Invalid::at(format!("columns[{index}][{}]", before + row)));
            }
        }
        for key in &keys {
            self.keys.push(Some(key));
        }
        let capacity = self.capacity;
        for (column, chunk) in self.columns.iter_mut().zip(chunks) {
            for value in chunk {
                column.push(value, capacity);
            }
        }
        Ok(())
    }

    /// 셀 하나를 바꾼다. 없는 행이나 열, 유한하지 않은 숫자면 아무것도 바꾸지 않는다.
    pub fn set(&mut self, row: usize, field: usize, value: Value) -> Result<(), Invalid> {
        let broken = matches!(value, Value::Number(number) if !number.is_finite());
        let rows = self.len();
        match self.columns.get_mut(field) {
            Some(column) if row < rows && !broken => {
                column.set(row, value);
                Ok(())
            }
            _ => Err(Invalid::at(format!("columns[{field}][{row}]"))),
        }
    }

    /// 숫자 열 하나의 값을 모두 바꾼다. 유한하지 않은 수는 빈 값이다.
    pub fn fill(&mut self, field: usize, values: &[f64]) -> Result<(), Invalid> {
        let rows = self.len();
        match self.columns.get_mut(field) {
            Some(column) if values.len() == rows => {
                let finite = |value: &f64| if value.is_finite() { *value } else { f64::NAN };
                *column = Column::Number(values.iter().map(finite).collect());
                Ok(())
            }
            _ => Err(Invalid::at(format!("columns[{field}]"))),
        }
    }

    /// 다 채웠다. 남는 자리를 돌려준다.
    pub fn finish(&mut self) {
        self.keys.shrink();
        for column in &mut self.columns {
            match column {
                Column::Nulls(_) => {}
                Column::Number(numbers) => numbers.shrink_to_fit(),
                Column::Text(texts) => texts.shrink(),
                Column::Mixed(values) => values.shrink_to_fit(),
            }
        }
    }
}

impl Rows for Table {
    fn len(&self) -> usize {
        self.keys.ends.len()
    }

    fn key(&self, row: usize) -> &str {
        self.keys.get(row).unwrap_or("")
    }

    fn value(&self, row: usize, field: usize) -> ValueRef<'_> {
        self.columns
            .get(field)
            .map_or(ValueRef::Null, |column| column.get(row))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(value: &str) -> Value {
        Value::Text(value.to_owned())
    }

    fn keys(from: usize, count: usize) -> Vec<String> {
        (from..from + count).map(|n| format!("k{n}")).collect()
    }

    fn column(table: &Table, field: usize) -> Vec<ValueRef<'_>> {
        (0..table.len())
            .map(|row| table.value(row, field))
            .collect()
    }

    #[test]
    fn chunks_keep_every_value() {
        let mut table = Table::with_capacity(3, 5);
        table
            .append(
                keys(0, 2),
                vec![
                    vec![Value::Null, Value::Null],
                    vec![Value::Number(1.5), Value::Null],
                    vec![text("가"), text("")],
                ],
            )
            .unwrap();
        table
            .append(
                keys(2, 3),
                vec![
                    vec![text("늦은 글"), Value::Null, text("끝")],
                    vec![Value::Number(2.0), Value::Null, Value::Number(-0.5)],
                    vec![Value::Null, Value::Bool(true), Value::Number(7.0)],
                ],
            )
            .unwrap();
        table.finish();
        use ValueRef::{Bool, Null, Number, Text};
        assert_eq!(
            column(&table, 0),
            [Null, Null, Text("늦은 글"), Null, Text("끝")]
        );
        assert_eq!(
            column(&table, 1),
            [Number(1.5), Null, Number(2.0), Null, Number(-0.5)]
        );
        assert_eq!(
            column(&table, 2),
            [Text("가"), Text(""), Null, Bool(true), Number(7.0)]
        );
        assert_eq!((table.key(0), table.key(4), table.key(5)), ("k0", "k4", ""));
    }

    #[test]
    fn a_broken_chunk_adds_nothing() {
        let mut table = Table::with_capacity(1, 0);
        table
            .append(keys(0, 1), vec![vec![Value::Number(1.0)]])
            .unwrap();
        for (chunks, path) in [
            (vec![], "columns"),
            (vec![vec![]], "columns[0]"),
            (vec![vec![Value::Number(f64::INFINITY)]], "columns[0][1]"),
        ] {
            assert_eq!(table.append(keys(1, 1), chunks).unwrap_err().path, path);
        }
        assert_eq!(table.len(), 1);
        let broken = Table::new(keys(0, 1), vec![vec![Value::Number(f64::NAN)]]);
        assert_eq!(broken.unwrap_err().path, "columns[0][0]");
    }

    #[test]
    fn a_whole_column_can_be_filled_again() {
        let mut table = Table::new(keys(0, 3), vec![vec![Value::Null; 3]]).unwrap();
        table.fill(0, &[2.0, f64::NAN, f64::INFINITY]).unwrap();
        assert_eq!(
            column(&table, 0),
            [ValueRef::Number(2.0), ValueRef::Null, ValueRef::Null]
        );
        assert_eq!(table.fill(0, &[1.0]).unwrap_err().path, "columns[0]");
        assert_eq!(table.fill(1, &[1.0; 3]).unwrap_err().path, "columns[1]");
    }

    #[test]
    fn cells_change_in_place_whatever_the_type() {
        let text = |text: &str| Value::Text(text.into());
        let mut table = Table::new(
            vec!["a".into(), "b".into()],
            vec![
                vec![Value::Number(1.0), Value::Null],
                vec![text("가"), text("나")],
                vec![Value::Null, Value::Null],
            ],
        )
        .unwrap();
        table.set(1, 0, Value::Number(3.0)).unwrap();
        table.set(0, 1, text("다라")).unwrap();
        table.set(1, 1, Value::Null).unwrap();
        table.set(0, 2, Value::Bool(true)).unwrap();
        assert_eq!(table.value(1, 0), ValueRef::Number(3.0));
        assert_eq!(table.value(0, 1), ValueRef::Text("다라"));
        assert_eq!(table.value(1, 1), ValueRef::Null);
        assert_eq!(table.value(0, 2), ValueRef::Bool(true));
        // 숫자 열에 글이 들어와도 나머지 값은 그대로다.
        table.set(0, 0, text("약 1")).unwrap();
        assert_eq!(table.value(0, 0), ValueRef::Text("약 1"));
        assert_eq!(table.value(1, 0), ValueRef::Number(3.0));
        assert!(table.set(2, 0, Value::Null).is_err());
        assert!(table.set(0, 0, Value::Number(f64::NAN)).is_err());
    }
}
