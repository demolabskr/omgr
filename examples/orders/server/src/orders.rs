//! 고정된 가상 주문 자료와 조회. 난수와 실존 정보를 쓰지 않는다.

use std::collections::BTreeMap;

use omgr_query::{Condition, Field, FieldType, MaskRule, Rows, Sort, ValueRef, mask};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::access::Access;
use crate::error::{ApiResult, Code};

pub const PAGE_SIZES: [u64; 7] = [10, 20, 30, 50, 100, 200, 500];
const SEARCH_LIMIT: usize = 200;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[serde(rename_all = "camelCase")]
pub enum Column {
    Code,
    Category,
    Item,
    Quantity,
    Amount,
    Status,
    OrderedOn,
    Buyer,
    Contact,
    Memo,
}

impl Column {
    pub const ALL: [Self; 10] = [
        Self::Code,
        Self::Category,
        Self::Item,
        Self::Quantity,
        Self::Amount,
        Self::Status,
        Self::OrderedOn,
        Self::Buyer,
        Self::Contact,
        Self::Memo,
    ];

    pub fn parse(key: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|column| column.key() == key)
    }

    pub fn key(self) -> &'static str {
        match self {
            Self::Code => "code",
            Self::Category => "category",
            Self::Item => "item",
            Self::Quantity => "quantity",
            Self::Amount => "amount",
            Self::Status => "status",
            Self::OrderedOn => "orderedOn",
            Self::Buyer => "buyer",
            Self::Contact => "contact",
            Self::Memo => "memo",
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Self::Code => "주문 코드",
            Self::Category => "분류",
            Self::Item => "품목",
            Self::Quantity => "수량",
            Self::Amount => "금액",
            Self::Status => "상태",
            Self::OrderedOn => "주문일",
            Self::Buyer => "구매자",
            Self::Contact => "연락처",
            Self::Memo => "메모",
        }
    }

    /// 가릴 수 있는 열의 규칙.
    pub fn mask_rule(self) -> Option<MaskRule> {
        match self {
            Self::Buyer => Some(MaskRule::Name),
            Self::Contact => Some(MaskRule::Phone),
            _ => None,
        }
    }

    fn field(self) -> Field {
        let kind = match self {
            Self::Category | Self::Status => FieldType::Select,
            Self::Quantity | Self::Amount => FieldType::Number,
            Self::OrderedOn => FieldType::Date,
            _ => FieldType::Text,
        };
        Field {
            key: self.key().into(),
            kind,
            // 분류와 상태는 저장한 값이 화면의 글자와 같아 검색어로도 찾을 수 있다.
            searchable: matches!(kind, FieldType::Text | FieldType::Select),
            filterable: true,
            sortable: true,
            parents: BTreeMap::new(),
        }
    }
}

/// 셀 값. 문자열과 숫자의 구분을 XLSX까지 유지한다.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cell<'a> {
    Number(i64),
    Text(&'a str),
}

impl From<Cell<'_>> for Value {
    fn from(cell: Cell<'_>) -> Self {
        match cell {
            Cell::Number(number) => number.into(),
            Cell::Text(text) => text.into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Order {
    pub key: String,
    pub code: String,
    pub category: String,
    pub item: String,
    pub quantity: i64,
    pub amount: i64,
    pub status: String,
    pub ordered_on: String,
    pub buyer: String,
    pub contact: String,
    pub memo: String,
    /// 처음은 1이고 주문이 바뀔 때마다 1 오른다. 저장할 때 견준다.
    pub version: u64,
}

impl Order {
    pub fn cell(&self, column: Column) -> Cell<'_> {
        match column {
            Column::Code => Cell::Text(&self.code),
            Column::Category => Cell::Text(&self.category),
            Column::Item => Cell::Text(&self.item),
            Column::Quantity => Cell::Number(self.quantity),
            Column::Amount => Cell::Number(self.amount),
            Column::Status => Cell::Text(&self.status),
            Column::OrderedOn => Cell::Text(&self.ordered_on),
            Column::Buyer => Cell::Text(&self.buyer),
            Column::Contact => Cell::Text(&self.contact),
            Column::Memo => Cell::Text(&self.memo),
        }
    }

    /// `key`, `version`과 주어진 열만 담는다. 볼 수 없는 열은 속성 자체가 없다.
    pub fn to_json(&self, columns: &[Column]) -> Value {
        let mut row = Map::new();
        row.insert("key".into(), self.key.clone().into());
        row.insert("version".into(), self.version.into());
        for &column in columns {
            row.insert(column.key().into(), self.cell(column).into());
        }
        Value::Object(row)
    }

    /// 원문을 가린 값으로 바꾼다. 규칙이 없는 열은 그대로다.
    pub fn mask(&mut self, column: Column) {
        let text = match column {
            Column::Buyer => &mut self.buyer,
            Column::Contact => &mut self.contact,
            _ => return,
        };
        if let Some(rule) = column.mask_rule() {
            *text = mask(rule, text);
        }
    }
}

pub fn initial_orders() -> Vec<Order> {
    const BOOKS: [&str; 5] = [
        "가상 소설",
        "가상 시집",
        "가상 여행기",
        "가상 그림책",
        "Sample Atlas",
    ];
    const GOODS: [&str; 5] = ["연필", "공책", "지우개", "파일첩", "Memo Pad"];
    const STATUSES: [&str; 4] = ["접수", "준비", "배송", "완료"];
    (1..=1250_i64)
        .map(|n| {
            let index = n.unsigned_abs() as usize;
            let (category, items) = if n <= 135 {
                ("도서", BOOKS)
            } else {
                ("문구", GOODS)
            };
            let memo = match n {
                2 => "=1+1".into(),
                3 => "+추가 포장".into(),
                4 => "-할인 없음".into(),
                5 => "@가상 담당".into(),
                6 => "첫 줄 메모\n둘째 줄 메모".into(),
                _ => format!("가상 메모 {}", n % 10),
            };
            Order {
                key: format!("ord-{n:04}"),
                code: format!("{n:04}"),
                category: category.into(),
                item: items[index % items.len()].into(),
                quantity: if n == 32 { -2 } else { n % 5 + 1 },
                amount: (n * 7 % 20 + 1) * 1000,
                status: STATUSES[index % STATUSES.len()].into(),
                ordered_on: format!("2026-{:02}-{:02}", n % 12 + 1, n % 28 + 1),
                buyer: format!("가상구매자 {:02}", n % 12 + 1),
                contact: format!("010-0000-{n:04}"),
                memo,
                version: 1,
            }
        })
        .collect()
}

/// 요청에 담겨 온 검색 조건.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct QueryInput {
    pub search: String,
    pub filters: BTreeMap<String, String>,
    pub condition: Option<Condition>,
    pub sort: Vec<Sort>,
}

/// 요청 당시의 권한으로 검사를 마친 검색 조건.
#[derive(Debug)]
pub struct Query {
    input: QueryInput,
    /// 같은 조건인지 견주는 데 쓴다.
    pub identity: String,
}

impl Query {
    pub fn check(mut input: QueryInput, access: &Access) -> ApiResult<Self> {
        if input.search.chars().count() > SEARCH_LIMIT {
            return Err(Code::QueryInvalid.into());
        }
        // 검사는 받은 그대로 하고, 보관은 정리한 형태로 한다.
        search(&[], access, &input)?;
        input.condition = input.condition.and_then(Condition::normalize);
        allow(&input, access)?;
        let identity = serde_json::to_string(&input).map_err(|_| Code::QueryInvalid)?;
        Ok(Self { input, identity })
    }

    /// 권한, 검색, 정렬을 적용한 전체 결과. 조건에 쓴 열을 지금은 볼 수 없으면 오류다.
    /// `orders`는 가릴 열을 이미 가린 자료(`Inner::rows_for`)다.
    /// 확인해 둔 조건을 나중에 다시 쓸 때도 지금 권한으로 판정한다.
    pub fn apply<'a>(&self, orders: &'a [Order], access: &Access) -> ApiResult<Vec<&'a Order>> {
        allow(&self.input, access)?;
        search(orders, access, &self.input)
    }
}

/// 검색, 정렬과 필터를 쓸 수 있는지 확인한다.
fn allow(input: &QueryInput, access: &Access) -> ApiResult<()> {
    let filtered = !input.filters.is_empty() || input.condition.is_some();
    let allowed = access.permissions;
    if (!allowed.search && !input.search.trim().is_empty())
        || (!allowed.sort && !input.sort.is_empty())
        || (!allowed.filter && filtered)
    {
        return Err(Code::QueryInvalid.into());
    }
    Ok(())
}

/// 검색어의 낱말이 그 열들의 값에 있는지 본다. 구분 기호를 빼고 견줘 `01012345678`도 찾는다.
pub fn holds_word(orders: &[Order], columns: &[Column], text: &str) -> bool {
    let plain = |text: &str| -> String {
        text.chars()
            .filter(|letter| letter.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect()
    };
    let words: Vec<String> = text
        .split_whitespace()
        .map(plain)
        .filter(|word| !word.is_empty())
        .collect();
    !words.is_empty()
        && orders.iter().any(|order| {
            columns.iter().any(|column| {
                let value = match order.cell(*column) {
                    Cell::Number(number) => number.to_string(),
                    Cell::Text(text) => plain(text),
                };
                words.iter().any(|word| value.contains(word))
            })
        })
}

/// 규칙은 모두 `omgr-query`에 있다. 볼 수 있는 열만 넘겨 숨긴 열은 없는 열과 같게 만든다.
fn search<'a>(
    orders: &'a [Order],
    access: &Access,
    input: &QueryInput,
) -> ApiResult<Vec<&'a Order>> {
    let columns = access.visible();
    let fields: Vec<Field> = columns.iter().map(|column| column.field()).collect();
    let query = omgr_query::Query {
        search: &input.search,
        filters: &input.filters,
        condition: input.condition.as_ref(),
        sort: &input.sort,
        calendar: None,
    };
    let found = omgr_query::run(&Visible { orders, columns }, &fields, &query)
        .map_err(|_| Code::QueryInvalid)?;
    Ok(found.into_iter().map(|row| &orders[row]).collect())
}

struct Visible<'a> {
    orders: &'a [Order],
    columns: Vec<Column>,
}

impl Rows for Visible<'_> {
    fn len(&self) -> usize {
        self.orders.len()
    }

    fn key(&self, row: usize) -> &str {
        &self.orders[row].key
    }

    fn value(&self, row: usize, field: usize) -> ValueRef<'_> {
        match self.orders[row].cell(self.columns[field]) {
            // 예제 값은 배정밀도에서 정확히 표현되는 작은 정수다.
            Cell::Number(number) => ValueRef::Number(number as f64),
            Cell::Text(text) => ValueRef::Text(text),
        }
    }
}
