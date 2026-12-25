# 행 묶기와 피벗

[안내서 목차](README.md)

같은 값, 기간이나 구간으로 행을 묶어 소계를 보고, 필드를 끌어 피벗을 만든다.

## 행 묶기

```ts
group: { by: ["region", { key: "ordered", unit: "quarter" }, { key: "amount", steps: { size: 100_000 } }], subtotal: "top", expanded: 1 },
columns: [
  { key: "amount", title: "금액", type: "number", rollup: "sum" },
  { key: "ordered", title: "주문일", type: "date", group: { unit: "month" } },
]
```

| 이름 | 내용 |
|---|---|
| `by` | 기준의 목록. 열 키나 `{ key, unit, steps, direction, order }`. 여덟 단계까지 |
| `unit` | `year`, `half`, `quarter`, `month`, `week`, `day`, `weekday`, `hour`, `fiscal` |
| `steps` | `"auto"`, `{ size, from }`, `{ edges }`, `{ parts }`, `{ percentile }`. 시작값은 넣고 끝값은 뺀다. |
| `subtotal` | `"top"`(기본), `"bottom"`, `"both"`, `"collapsed"`, `"none"` |
| `expanded` | 처음에 펼칠 단계. `true`면 모두 |
| `area`, `user` | 기준을 놓는 영역을 보일지, 사용자가 기준을 바꿀 수 있는지. 기본은 둘 다 `true` |
| `accordion` | 하나를 펼치면 형제를 접는다. |
| `weekStart`, `fiscalStart` | 주의 첫 요일(1이 월요일)과 회계연도의 첫날(`"04-01"`) |
| `loadLeaves` | 서버 처리 표에서 묶음 안의 행 키를 모두 돌려주는 함수. 없으면 받은 행만 고른다. |

- `columns[].rollup`은 집계의 이름이나 `{ kind }`다. `kind`에는 원본 값의 목록을 받아 값을 돌려주는 함수도 쓴다. 이름은 `sum`, `avg`, `min`, `max`, `count`, `rows`, `median`, `stdev`, `variance`, `stdevAll`, `varianceAll`, `distinct`, `duplicates`, `share`, `shareParent`, `first`, `last`다.
- `columns[].group`이 `false`면 그 열로 묶지 못한다. `{ order: ["wait", "done"] }`은 묶음의 순서다.
- 계층형 자료(`tree`)와 함께 쓸 수 없다. 어느 쪽으로 펼칠지 정할 수 없다.
- 사용자는 머리글을 끌어 놓거나 열 메뉴에서 묶는다. 묶은 기준과 펼침은 상태와 저장한 보기에 들어간다.
- 메서드는 `setGroup(by)`, `getGroup()`과 계층 표의 `expandAll`, `collapseAll`이고 이벤트는 `group`이다.
- 서버 처리 표는 조회 요청의 `tree`에 기준, 펼침과 집계를 싣고, 응답은 보이는 줄과 `nodes`, `above`를 준다. Rust 서버는 `omgr-query`의 `GroupView`로 답한다.

여러 값을 고르는 열로 묶으면 고른 순서와 관계없이 같은 조합끼리 묶는다.

## 피벗

```ts
const pivot = await createPivot(container, {
  fields: [{ key: "region", title: "지역" }, { key: "ordered", title: "주문일", type: "date" }, { key: "amount", title: "금액", type: "number" }],
  rows,                                   // 또는 loadRows, loadPivot
  pivot: { rows: ["region"], columns: [{ key: "ordered", unit: "quarter" }], values: ["amount", { key: null }] },
  detail: "modal",
});
```

| 이름 | 내용 |
|---|---|
| `fields[].pivot` | `{ areas, kinds }`. 놓을 수 있는 영역과 쓸 수 있는 집계 |
| `pivot` | `rows`, `columns`, `values`, `filters`, `calculated`, `totals`. `{ key: null }`은 원본 행의 수다. |
| `calculated` | `{ id, title, expr, mode, format }`. `after`(기본)는 집계한 값으로 `[amount:sum] / [:rows]`처럼, `row`는 행마다 `[price] * [quantity]`처럼 계산한다. |
| `detail` | `modal`(기본), `page`, `replace`, `below`, `event`나 `{ open, href, grid }`. `null`이면 원본을 열지 않는다. |
| `panel` | `true`는 단추로 열고 `"open"`은 펴 둔다. `false`면 사용자가 구성을 바꾸지 못한다. |
| `views` | 구성을 저장하고 나눈다. 같은 `storage`의 표 보기와 섞이지 않는다. |
| `limits` | 행 5,000과 열 200. 넘으면 일부만 보이지 않고 조건을 좁히라고 알린다. |

- 결과는 안쪽의 `omgr-grid`가 보인다. 정렬, 복사, 열 고정, 내보내기와 셀 집계는 표와 같다.
- 메서드는 `getState`, `setState`, `setPivot`, `swap`, `reset`, `refresh`, `setRows`, `togglePanel`, `setLocale`, `setTheme`, `on`, `destroy`이고 이벤트는 `change`, `detail`, `view`, `error`다.
- `loadPivot({ query, plan })`은 `{ rows, columns, cells, total }`을 준다. `fields`로 볼 수 있는 필드를, `detail: false`로 원본을 볼 수 없음을 알린다. 원본 행은 담지 않는다.
- `loadDetail({ query, plan, spot, page, pageSize, sort })`은 그 자리의 원본 한 쪽을 준다. 서버는 원본을 볼 권한을 여기서 다시 확인해야 한다.
- `detail: { open: "page", href }`는 다른 화면으로 옮긴다. 그 화면은 `createPivotDetail`로 원본을 보이고, 뒤로 오면 피벗의 구성, 펼침과 고른 셀이 돌아온다. 그사이 자료가 바뀌었으면 알린다.
- 저장한 보기에는 구성만 있고 집계한 값은 없다.

피벗에서는 `checkboxes: false`로 행을 고르는 칸을 뺄 수 있다. 표에도 쓰지만 `renderExpanded`와는 함께 쓸 수 없다.

## 화면에서 이렇게 동작한다

- 묶음의 줄은 어디를 눌러도 펼쳐진다. 키보드는 `Enter`와 좌우 화살표다.
- 묶음의 체크박스는 그 안의 원본 행을 모두 고른다. 건수, 총계와 내보내기도 원본 행만 센다.
- 날짜 열을 고르면 월로 묶는다.
- 피벗의 숫자를 한 번 누르거나 `Enter`를 치면 원본을 연다.
- 원본을 볼 권한이 없으면 누를 수 있는 모양을 빼고, 눌러도 이벤트를 내지 않고 까닭을 알린다.
- 피벗에서 자료가 없는 자리는 비우고 계산할 수 없는 값은 `–`로 적는다.
- 저장한 구성에 지금 볼 수 없는 필드가 있으면 빼고 무엇을 뺐는지 알린다.
