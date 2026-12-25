# Rust 서버에서 쓰기

[안내서 목차](README.md)

브라우저가 쓰는 규칙을 서버에서도 그대로 쓴다. 서버와 브라우저가 같은 코드로 찾고, 정렬하고, 가리고, 파일을 만들므로 결과가 어긋나지 않는다. 서버가 Rust가 아니어도 omgr를 쓸 수 있다. 그때는 [자료 연결과 조회](data.md)의 규칙대로 답하면 된다.

| 크레이트 | 하는 일 |
|---|---|
| `omgr-query` | 검색, 조건, 정렬, 집계, 계층, 묶기, 피벗과 마스킹 |
| `omgr-file` | XLSX, CSV와 JSON 읽기, 검사, 비교와 쓰기 |
| `omgr-formula` | 수식 읽기와 계산 |

모두 DOM, 네트워크, 저장소와 시계를 쓰지 않는다. Rust 1.90 이상이 필요하다. crates.io에는 올리지 않으므로 커밋을 정해 가져온다.

```toml
[dependencies]
omgr-query = { git = "https://github.com/demolabskr/omgr", rev = "<커밋>" }
```

## 조회

`Rows`를 자료에 구현하거나 `Table`에 담아 `run`에 넘긴다. 조건에 맞는 행의 순번을 정렬해 돌려주고, 쪽은 부르는 쪽이 나눈다.

```rust
use std::collections::BTreeMap;
use omgr_query::{Direction, Field, FieldType, Invalid, Query, Sort, Table, Value, run};

fn main() -> Result<(), Invalid> {
    let field = |key: &str, kind, searchable| Field {
        key: key.into(), kind, searchable, filterable: true, sortable: true, parents: BTreeMap::new(),
    };
    // 이 사용자가 볼 수 있는 열만 넣는다.
    let fields = [field("name", FieldType::Text, true), field("quantity", FieldType::Number, false)];
    let table = Table::new(
        vec!["A-001".into(), "A-002".into()],
        vec![
            vec![Value::Text("상자".into()), Value::Text("큰 상자".into())],
            vec![Value::Number(3.0), Value::Number(12.0)],
        ],
    )?;
    let sort = [Sort { key: "quantity".into(), direction: Direction::Desc }];
    let found = run(&table, &fields, &Query {
        search: "상자", filters: &BTreeMap::new(), condition: None, sort: &sort, calendar: None,
    })?;
    assert_eq!(found, [1, 0]);
    Ok(())
}
```

- 볼 수 없는 열은 `fields`에 넣지 않는다. 넣으면 결과 건수로 값을 짐작할 수 있다.
- `Condition`과 `Sort`는 요청의 JSON을 그대로 읽는다. 잘못된 조건은 `Invalid`의 `path`에 자리를 적는다. 값은 담지 않는다.
- 가린 값은 `mask(rule, value)`로 만든다. 찾기와 정렬에도 가린 값을 넘긴다.
- 합계와 평균은 `Stats`, 계층은 `Tree`, 묶기는 `GroupView`, 피벗은 `Pivot`이 맡는다.

## 파일

읽기는 `inspect` → `read` → `suggest` → `convert` → `compare` 순서다. 쓰기는 `write`와 `file_name`이다. 큰 파일은 `Splitter`로 나누고 `bundle`이 ZIP으로 묶는다. 모든 옵션과 결과는 `serde`로 읽고 쓰며 이름은 [파일 가져오기와 내보내기](files.md)의 옵션과 같다. 한도를 넘거나 손상된 파일은 `FileError`로 거절하고 오류에 셀 값을 담지 않는다.

## 수식

```rust
use omgr_formula::{Numeric, Sheet, Value};

fn main() -> Result<(), omgr_formula::ParseError> {
    let mut sheet = Sheet::default();
    for (key, title) in [("quantity", "수량"), ("price", "단가"), ("amount", "금액")] {
        sheet.set_column(key, title, Numeric::default());
    }
    sheet.add_row("order-1");
    sheet.set_value("order-1", "quantity", Value::Integer(3));
    sheet.set_value("order-1", "price", Value::Integer(2_000));
    sheet.set_column_formula("amount", Some("=quantity*[단가]"))?;
    sheet.recalculate();
    assert_eq!(sheet.value("order-1", "amount"), Some(Value::Integer(6_000)));
    Ok(())
}
```

## 예제 서버

[가상 주문 예제](../examples/orders/README.md)의 서버가 세 크레이트를 모두 쓴다. 권한 확인, 저장, 파일 작업과 실시간 연결을 어떻게 나눴는지 «바꿔 끼울 곳» 표에서 파일마다 확인한다.
