//! 계산 필드의 식. 사칙연산과 괄호, `[이름]`으로 가리키는 숫자만 쓴다.

use crate::{Field, FieldType, Invalid, Rows, ValueRef};

/// 식 하나의 길이와 괄호의 깊이. 저장한 보기와 서버 요청으로도 들어온다.
const LONGEST: usize = 1_000;
const DEEPEST: usize = 32;

#[derive(Clone, Debug, PartialEq)]
enum Node {
    Number(f64),
    /// 이름을 찾은 순번
    Name(usize),
    Negative(Box<Node>),
    Pair(char, Box<Node>, Box<Node>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Expr(Node);

struct Reader<'a, F> {
    rest: &'a str,
    find: F,
    depth: usize,
}

impl<F: Fn(&str) -> Option<usize>> Reader<'_, F> {
    fn peek(&mut self) -> Option<char> {
        self.rest = self.rest.trim_start();
        self.rest.chars().next()
    }

    fn take(&mut self, wanted: &[char]) -> Option<char> {
        let found = self.peek().filter(|sign| wanted.contains(sign))?;
        self.rest = &self.rest[found.len_utf8()..];
        Some(found)
    }

    fn sum(&mut self) -> Option<Node> {
        let mut left = self.product()?;
        while let Some(sign) = self.take(&['+', '-']) {
            left = Node::Pair(sign, Box::new(left), Box::new(self.product()?));
        }
        Some(left)
    }

    fn product(&mut self) -> Option<Node> {
        let mut left = self.part()?;
        while let Some(sign) = self.take(&['*', '/']) {
            left = Node::Pair(sign, Box::new(left), Box::new(self.part()?));
        }
        Some(left)
    }

    fn part(&mut self) -> Option<Node> {
        self.depth += 1;
        if self.depth > DEEPEST {
            return None;
        }
        let found = if self.take(&['-']).is_some() {
            Node::Negative(Box::new(self.part()?))
        } else if self.take(&['(']).is_some() {
            let inside = self.sum()?;
            self.take(&[')'])?;
            inside
        } else if self.take(&['[']).is_some() {
            let (name, rest) = self.rest.split_once(']')?;
            self.rest = rest;
            Node::Name((self.find)(name.trim())?)
        } else {
            self.peek()?;
            let end = self
                .rest
                .find(|sign: char| !sign.is_ascii_digit() && sign != '.')
                .unwrap_or(self.rest.len());
            let (digits, rest) = self.rest.split_at(end);
            self.rest = rest;
            Node::Number(digits.parse().ok()?)
        };
        self.depth -= 1;
        Some(found)
    }
}

impl Expr {
    /// `find`는 `[이름]`의 순번을 찾는다. 모르는 이름이나 잘못 쓴 식이면 `None`이다.
    pub fn new(text: &str, find: impl Fn(&str) -> Option<usize>) -> Option<Self> {
        if text.len() > LONGEST {
            return None;
        }
        let mut reader = Reader {
            rest: text,
            find,
            depth: 0,
        };
        let node = reader.sum()?;
        reader.peek().is_none().then_some(Self(node))
    }

    /// 빈 값이 끼거나 0으로 나누면 값이 없다.
    pub fn value(&self, of: impl Fn(usize) -> Option<f64>) -> Option<f64> {
        fn value(node: &Node, of: &impl Fn(usize) -> Option<f64>) -> Option<f64> {
            match node {
                Node::Number(number) => Some(*number),
                Node::Name(at) => of(*at),
                Node::Negative(node) => value(node, of).map(|number| -number),
                Node::Pair(sign, left, right) => {
                    let (left, right) = (value(left, of)?, value(right, of)?);
                    Some(match sign {
                        '+' => left + right,
                        '-' => left - right,
                        '*' => left * right,
                        _ => left / right,
                    })
                }
            }
        }
        value(&self.0, &of).filter(|number| number.is_finite())
    }
}

/// 행마다 계산한 숫자 열을 더한 자료
pub struct Computed<'a, R: Rows> {
    rows: &'a R,
    base: usize,
    list: Vec<Expr>,
}

impl<'a, R: Rows> Computed<'a, R> {
    /// `list`는 새 열의 키와 식이다. 더한 열까지 든 목록을 함께 준다.
    pub fn new<'b>(
        rows: &'a R,
        fields: &[Field],
        list: impl Iterator<Item = (&'b str, &'b str)>,
    ) -> Result<(Self, Vec<Field>), Invalid> {
        let mut all = fields.to_vec();
        let mut made = Vec::new();
        for (at, (key, expr)) in list.enumerate() {
            if key.is_empty() || all.iter().any(|field| field.key == key) {
                return Err(Invalid::at(format!("calculated[{at}].key")));
            }
            let find = |name: &str| {
                fields.iter().position(|field| {
                    !name.is_empty() && field.key == name && field.kind == FieldType::Number
                })
            };
            made.push(
                Expr::new(expr, find)
                    .ok_or_else(|| Invalid::at(format!("calculated[{at}].expr")))?,
            );
            all.push(Field {
                key: key.to_owned(),
                kind: FieldType::Number,
                searchable: false,
                filterable: true,
                sortable: true,
                parents: std::collections::BTreeMap::new(),
            });
        }
        let computed = Self {
            rows,
            base: fields.len(),
            list: made,
        };
        Ok((computed, all))
    }
}

impl<R: Rows> Rows for Computed<'_, R> {
    fn len(&self) -> usize {
        self.rows.len()
    }

    fn key(&self, row: usize) -> &str {
        self.rows.key(row)
    }

    fn value(&self, row: usize, field: usize) -> ValueRef<'_> {
        let Some(at) = field.checked_sub(self.base) else {
            return self.rows.value(row, field);
        };
        let number = |field: usize| match self.rows.value(row, field) {
            ValueRef::Number(number) => Some(number),
            _ => None,
        };
        self.list
            .get(at)
            .and_then(|expr| expr.value(number))
            .map_or(ValueRef::Null, ValueRef::Number)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(text: &str) -> Option<f64> {
        let find = |name: &str| {
            ["금액 합계", "수량", "빈 값"]
                .iter()
                .position(|known| *known == name)
        };
        Expr::new(text, find)?.value(|at| [Some(100.0), Some(4.0), None][at])
    }

    #[test]
    fn 곱셈을_먼저_하고_괄호를_따른다() {
        assert_eq!(answer("[금액 합계] / [수량]"), Some(25.0));
        assert_eq!(answer("1 + 2 * 3 - 4 / 2"), Some(5.0));
        assert_eq!(answer("(1 + 2) * -3"), Some(-9.0));
        assert_eq!(answer("10 - 3 - 2"), Some(5.0));
        assert_eq!(answer(" .5*[ 수량 ] "), Some(2.0));
    }

    #[test]
    fn 계산할_수_없으면_값이_없다() {
        for text in [
            "1 / 0",
            "[빈 값] + 1",
            "[모름]",
            "1 +",
            "(1",
            "1 2",
            "",
            "1..2",
            "alert(1)",
            "[수량",
        ] {
            assert_eq!(answer(text), None, "{text}");
        }
        let deep = format!("{}1{}", "(".repeat(5_000), ")".repeat(5_000));
        assert_eq!(answer(&deep), None);
        assert_eq!(answer(&"-".repeat(500)), None);
    }
}
