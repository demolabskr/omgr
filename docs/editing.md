# 셀 편집과 저장

[안내서 목차](README.md)

셀을 고치고 검증해 저장하는 방법, 충돌과 끊긴 연결, 집계를 다룬다. 붙여넣기, 채우기와 되돌리기는 [범위 편집](range-editing.md)에 있다.

## 편집

```ts
editing: {
  when: "cell",                              // "cell"(기본) | "row" | "manual" | "auto"
  delay: 1500,                               // "auto"에서 마지막 입력 뒤에 기다리는 시간(ms)
  start: ["doubleClick", "F2", "type"],      // 여기에 "enter"와 "click"을 더할 수 있다
  version: "version",                        // 행의 판을 담은 필드. 없으면 판을 보내지 않는다
  save: ({ requestId, changes }, { signal }) => Promise<{ results: SaveResult[] }>,
  check: ({ key, column, value, row }, { signal }) => Promise<string | null>,   // 서버의 확인
  validate: (row, { key }) => ({ [열]: "까닭" }) | null,                        // 여러 셀에 걸친 조건
  rows: { add: true, remove: true, defaults: () => ({}) },
  offline: "queue",                          // "queue"(기본) | "readonly"
  timeout: 30_000,                           // 저장의 답을 기다리는 시간(ms). 0이면 끝없이 기다린다
}
columns: [{ key: "quantity", type: "number", editable: true, editor: "number", rules: { required: true, min: 1, max: 999 } }]
```

- 열의 `editable`은 `true`, `false`(기본)나 `(row) => boolean`이다. `editing`이 없으면 표 전체를 고칠 수 없다. `permissions.edit`, 열의 `permissions.edit`, 행별 판정과 `can`(`action: "edit"`) 가운데 하나라도 거부하면 고칠 수 없다. 가린 셀과 행 키 열도 고칠 수 없다. 추가는 `create`, 삭제는 `delete` 권한을 따른다. `interaction: "readonly"`면 모두 막는다.
- 브라우저 처리 표는 `save`가 없어도 된다. 그때는 표의 자료를 바로 바꾸고 이벤트 `save`로 알린다. 서버 처리 표는 `save`가 있어야 한다.
- 편집을 시작하면 이벤트 `edit`, 저장을 마치면 `save`, 충돌하면 `conflict`가 나간다. 저장하기 직전에 확인 이벤트 `beforeSave`를 부른다. 앱이 답하기 전에 사용자가 일부를 취소하면 나머지로 다시 부르고, 모두 취소하면 보내지 않는다.

### 편집기

`editor`에 이름이나 `{ kind, … }`를 준다. 없으면 열의 `type`, `cell`과 `options`에서 정한다.

| 이름 | 기본으로 쓰는 열 | 비고 |
|---|---|---|
| `text` | 글자 | |
| `textarea` | | Enter는 줄바꿈, Ctrl+Enter(macOS는 Command)로 확정 |
| `number` | 숫자 | 천 단위 구분을 받아 읽는다. `step`이 있으면 위아래 화살표로 늘리고 줄인다. |
| `currency` | 통화 형식의 숫자 | 통화 기호와 괄호 음수를 받는다. |
| `percent` | 백분율 형식의 숫자 | `12.5`를 `0.125`로 저장한다. `stored: "number"`면 `12.5`다. |
| `date`, `datetime`, `time` | 날짜 | 저장 형식은 `2027-01-01`, `2027-01-01T09:30`, `09:30`. 시간대가 있는 일시는 원래 표기를 지킨다. |
| `checkbox` | 참과 거짓 | 편집기를 열지 않고 Space나 누르기로 바로 바꾼다. |
| `select` | 선택형 | 이름을 보이고 값을 저장한다. |
| `multiselect` | 배열 | 값의 배열을 저장한다. 브라우저 처리 표는 값마다 검색하고 거른다. |
| `autocomplete` | `searchOptions`가 있는 열 | 입력한 글자로 후보를 찾는다. 후보에 없는 값은 `free: true`일 때만 받는다. |
| `color` | | `#1f5fa8` 형식 |
| `custom` | | `{ kind: "custom", open({ value, row, column, element, commit, cancel }) → { value(), focus?(), close?() }, parse?(value) }` |

- 바로 입력으로 시작하면 친 글자부터 새 값이 된다. 한글도 첫 음절이 남는다. F2와 더블클릭은 원래 값을 두고 끝에 커서를 놓는다.
- Enter는 확정하고 아래로, Tab은 확정하고 옆의 고칠 수 있는 셀로 간다. 조합 중인 Enter는 조합만 마친다. `start`에 `"enter"`가 있으면 탐색 중의 Enter가 편집을 연다. 이때 상세는 Ctrl+Enter로 연다.
- 값이 그대로면 변경으로 치지 않는다. 읽을 수 없는 값(숫자 열의 글자 등)은 친 글자를 셀에 오류로 남기고 저장하지 않는다. 되돌리면 원래 값이 나온다.

### 검증

`rules: { required, minLength, maxLength, min, max, pattern, unique, validate, messages }`

- `pattern`은 정규식이나 그 글자이고 전체가 맞아야 한다. `min`과 `max`는 숫자와 날짜에 쓴다. `validate(value, row)`는 까닭을 돌려주면 막는다. 던지면 검사하지 못한 것으로 보고 막는다. `messages`로 규칙마다의 문구를 바꾼다.
- 셀의 규칙, 행의 `editing.validate`, `unique`, 서버의 `check` 순으로 본다. `unique`는 브라우저 처리 표에서는 전체 행을, 서버 처리 표에서는 받은 행만 본다. 다른 쪽의 중복은 `check`나 `save`가 알린다.
- 값이 다시 바뀌면 앞선 `check`의 답은 버린다. 다른 오류가 있으면 풀린 뒤에 묻는다. 확인이 끝날 때까지 저장하지 않고, 확인하지 못했으면 오류로 두었다가 다음에 다시 묻는다. 오류가 있는 행은 저장하지 않고 나머지는 저장한다.

### 저장

```ts
interface Change { key: string; kind: "new" | "changed" | "deleted"; version?: unknown; values: Record<string, unknown>; before: Record<string, unknown> }
interface SaveResult {
  key: string;
  status: "saved" | "failed" | "conflict" | "waiting";
  row?: Record<string, unknown>;               // 저장한 뒤의 행. 있으면 이 값을 쓴다.
  newKey?: string;                             // 새 행에 서버가 정한 키
  errors?: { column?: string; code?: string; message: string }[];
  current?: Record<string, unknown> | null;    // 충돌한 지금의 행. null이면 지워졌다.
  code?: string;
}
```

| `when` | 보내는 때 |
|---|---|
| `cell` | 셀 하나를 확정하고 검증을 통과했을 때. 새 행은 그 행을 벗어날 때 |
| `row` | 현재 셀이 그 행을 벗어나거나 Ctrl+S를 누를 때 |
| `manual` | 표 아래 띠의 «저장»이나 Ctrl+S를 누를 때 |
| `auto` | 마지막 확정에서 `delay`가 지났을 때 |

- 한 행의 변경은 한 번에 하나씩만 보낸다. 저장 중에 다시 고친 셀은 앞의 답으로 덮지 않고, 답이 온 뒤 새 판으로 이어서 보낸다.
- `requestId`는 같은 내용을 다시 보낼 때 그대로 쓴다. 서버는 같은 요청을 두 번 반영하지 않는다. 답이 오지 않아 다시 보낼 때도 같다.
- `timeout`이 지나면 `signal`을 끊고 `error` 이벤트를 `SAVE_TIMEOUT`으로 알린다. 입력은 남는다. «다시 시도»를 누르거나 다음 조회에 성공하면 같은 `requestId`로 다시 묻는다. 뒤늦게 온 답은 버린다. 연결이 끊긴 것으로 보지는 않는다.
- 한 행의 결과가 둘 이상이면 그 답 전체를 믿지 않는다. 아무것도 확정하지 않고 `RESPONSE_INVALID`(`path: "save.results"`)로 알린 뒤 같은 `requestId`로 다시 묻는다.
- 답에 없는 행은 처리됐는지 알 수 없으므로 실패로 표시하고, 다시 시도하면 같은 `requestId`와 같은 묶음으로 묻는다. 서버는 요청마다의 답을 기억해야 한다.
- 저장을 거절한 답은 `failed`로 본다. `code` 없이 `errors`만 주면 값이 맞지 않는 것으로 알린다. `ACCESS_DENIED`처럼 권한을 잃은 답이면 그 변경을 지우고 다시 조회한다.
- `waiting`이면 «승인 대기»를 표시하고 셀에는 원래 값을 보인다. 다시 조회해 값이 바뀌었으면 표시를 지운다. 같은 행의 다른 셀은 계속 고칠 수 있고 따로 저장한다. 새 행이면 청한 값을 보이고 고칠 수 없다. 답을 받기 전에 더 고친 값은 갖고 있다가 행이 생기면 그 행의 변경으로 저장한다. 답에 `newKey`를 주면 그 키의 행이 조회될 때 표시를 지우고, 없으면 행 앞의 단추로 지운다.
- 저장하는 동안 모두 취소해도 서버가 저장했으면 저장된 값을 보인다. 저장한 답보다 새 판의 변경을 먼저 받았으면 그 값을 두고 다시 확인한다.
- 저장이 끝난 행은 보던 자리에 둔다. 정렬이나 검색 조건에 맞지 않게 됐어도 다음 조회까지 옮기지 않는다.

### 상태

변경의 종류(`new`, `changed`, `deleted`)와 처리 상태(`idle`, `checking`, `invalid`, `saving`, `failed`, `conflict`, `waiting`)를 따로 표시한다. 행 앞의 표시, 셀 모서리와 글자로 알리고 색만으로 구분하지 않는다. 새 행은 저장하기 전까지 맨 위나 맨 아래에 따로 둔다.

표 아래의 띠에는 건수와 «저장»이나 «다시 시도», «모두 취소», «변경 보기», «오류 보기»와 «충돌 확인»을 둔다. `cell`, `row`와 `auto`에서는 실패, 충돌이나 오류가 있을 때만 보인다.

### 충돌

판이 다르면 서버가 `conflict`와 지금의 행을 돌려준다. 내가 고치지 않은 열만 달라졌으면 새 값과 판을 받아 한 번 더 저장한다. 같은 열이 달라졌으면 멈추고 «고치기 전», «지금 값», «내 입력»을 보인다.

| 선택 | 결과 |
|---|---|
| 지금 값 쓰기 | 내 입력을 버린다. 저장하지 않는다. |
| 내 입력으로 저장 | 지금 판을 기준으로 다시 저장한다. 그사이 또 바뀌었으면 다시 묻는다. |
| 다시 입력 | 편집기를 연다. |
| 나중에 | 내 입력을 두고 표시만 남긴다. 저절로 저장하지 않는다. |

볼 수 없는 열이나 가린 열의 값은 견주는 화면에도 보이지 않는다. 지워진 행이면 «지워진 행입니다»를 알리고 내 입력을 복사하거나 버리게 한다. 새 행으로 다시 만들지 않는다.

### 연결이 끊겼을 때

`setConnection("online" | "reconnecting" | "offline")`이나 브라우저의 상태로 안다. `queue`면 계속 고치고 변경을 메모리에 두었다가, 이어지면 권한과 자료를 다시 조회한 뒤 충돌하지 않은 것만 저장한다. `readonly`면 새 편집을 막고 이미 고친 것은 남긴다. 저장 요청이 `NETWORK_ERROR`로 실패해도 같다. 새로고침한 뒤의 복원은 보장하지 않는다.

### 메서드와 명령

`editCell(key, column)`, `setCells([{ key, column, value }])`, `addRow(values?, { place: "first" | "last" })`, `deleteRows(keys)`, `restoreRows(keys)`, `saveChanges()`, `discardChanges({ key?, column? })`, `getChanges()`. 명령은 `editCell`(F2), `saveChanges`(Ctrl+S, `manual`과 `row`에서만), `discardChanges`, `revertCell`, `addRow`, `deleteRows`, `restoreRows`다. `setCells`도 권한과 검증을 거친다.

[감사 기록](permissions.md#감사)의 `action`에는 `edit.save`(시작, 완료, 일부, 거부와 실패)와 `edit.discard`로 남는다. `auditValues: true`를 주면 완료 기록에 `changes: [{ key, column, before, after }]`를 100건까지 담는다. 가린 열은 담지 않는다. 기본은 값을 담지 않는다.

## 집계

```ts
aggregates: { columns: { amount: ["sum", "avg"], quantity: ["sum"] }, scopes: ["result", "selected"], position: "bottom" }
aggregate: ({ query, keys, excludedKeys, columns }, { signal }) => Promise<Totals>      // 서버 처리에서 고른 행이 다른 쪽에 있을 때
type Totals = { [열]: { count: number; sum: number; avg: number | null; min: number | null; max: number | null } }
```

- 숫자 열에만 쓴다. `import.identifier`인 열과 숫자가 아닌 열을 주면 옵션 오류다. `scopes`의 기본은 `result`다. 한 목록으로 보는 표에는 쪽이 없어 `page`를 주면 옵션 오류다.
- 서버 처리에서는 조회 응답의 `aggregates: Totals`를 `result`에 쓴다. 없으면 그 행을 비우고 까닭을 적는다. 고른 행을 모두 받았으면 브라우저가 계산하고, 아니면 `aggregate`를 부른다. 함수가 없으면 «받지 않은 행이 있어 계산할 수 없습니다»를 보인다.
- 빈 값은 건수와 평균에서 빼고 0은 넣는다. 합계는 십진수로 더해 0.1과 0.2의 합이 0.3이다. 볼 수 없거나 가린 열은 집계하지 않는다. 통화가 행마다 다르면 `currencyKey`로 통화 열을 알리고, 섞였으면 합계를 내지 않는다.
- 표시는 열의 `format`을 따르고 평균은 소수 둘째 자리까지 보인다.
- 서버 처리에서 저장하면 `aggregate`가 있을 때는 집계만, 없을 때는 보던 구간까지 조용히 다시 받는다.
- Rust 서버는 `omgr-query`의 `Stats`로 같은 계산을 한다.

### 계산 범위

`aggregates.scopes`에서 고른다. 한 표에서 여러 범위를 함께 보일 수 있다.

| 범위 | 더하는 행 |
|---|---|
| `all` | 조건과 관계없이 볼 수 있는 원본 전체. 서버 처리 표는 `aggregate`에 `scope: "all"`과 빈 조건을 보낸다. |
| `result` | 검색 결과 전체 |
| `loaded` | 지금까지 불러와 표가 가진 행. 멀리 지나와 치운 구간은 들지 않는다. |
| `page`, `selected` | 이 쪽, 고른 행 |

서버는 권한 밖의 행을 모든 범위에서 빼야 한다.

## 자료 갱신

서버에서 온 변경을 표에 반영한다. WebSocket이나 SSE로 잇는 방법은 [실시간과 함께 편집](realtime.md)에 있다.

```ts
applyChanges([{ type: "update" | "add" | "remove", key, values?, version?, at?, by? }], { id? })
live: { apply: "now", interval: 1000, highlight: { cells: true, added: true, removed: true, before: false, at: false, by: false }, duration: 2000, follow: false, animate }
```

- `apply`는 `now`(기본), `batch`(`interval`마다)와 `manual`(대기 건수를 보이고 누르면 반영)이다. 표 전체를 바꿀 때는 `setRows`나 `refresh`를 쓴다.
- 브라우저 처리 표는 자료를 고치고 검색, 정렬과 집계를 다시 한다. 서버 처리 표는 받은 행의 값을 바로 바꾼다. 정렬, 검색이나 조건에 쓰는 열이 바뀌었거나 행이 늘고 줄었으면 자리를 알 수 없으므로 보던 구간과 집계를 조용히 다시 조회한다.
- 바뀐 행만 다시 그린다. `id`가 같은 묶음은 두 번 반영하지 않는다. `version`이 화면의 것보다 오래됐으면 버린다. 판은 숫자나 같은 길이의 글자일 때만 견준다.
- 고치던 행이면 편집기와 입력을 그대로 두고 확정값만 바꾼다. 내가 고친 열이 바뀌었으면 충돌로 표시한다. 편집기를 연 셀이 바뀌었으면 입력을 확정할 때 충돌로 표시한다. 지워진 행이면 입력을 남기고 알린다.
- 바뀐 셀은 2초 동안 강조한다. `before`, `at`과 `by`를 켜면 셀의 도움말에 앞의 값, 시각과 바꾼 사람을 보인다. 가린 열의 앞뒤 값은 보이지 않는다. 지운 행은 «삭제됨»을 잠깐 보인 뒤 없앤다. 권한을 잃어 사라지는 행은 바로 지운다. `animate({ element, type, key })`로 강조를 바꾼다. 움직임을 줄인 환경에서는 바탕색만 바꾼다.
- 맨 위에 보이던 행이 같은 자리에 남도록 스크롤을 맞춘다. 고른 행, 현재 셀과 편집기를 지킨다. 편집기가 열려 있는 동안에는 값만 바꾸고 행의 자리를 옮기는 일은 편집을 마친 뒤에 한다. 새 행이 보이는 범위 밖에 생기면 «새로 온 3건» 단추를 보이고, `follow: true`면 새 행으로 따라간다.
- 권한이 줄었다는 통지는 `recheckAccess()`로 받는다. 대기 중인 변경보다 먼저 적용한다. 그 뒤에 반영하는 변경도 볼 수 있는 행과 열만 쓴다.

## 상태 표시줄

`layout.status`가 켜진 화면에서 `statusItems: ["total", "found", "selected", "cells", "stats", "place", "changes", "loadedAt", "loading", "connection"]` 가운데 고른다. 기본은 `selected`, `cells`, `stats`, `changes`, `loadedAt`과 `connection`이다. 숫자 셀을 둘 이상 고르면 합계, 평균, 최댓값, 최솟값을 보인다. 식별자와 서로 다른 통화는 더하지 않는다. 받지 않은 셀이 섞이면 통계를 내지 않는다.

## 화면에서 이렇게 동작한다

- 고칠 수 있는 열만 `editable`로 켠다. 고칠 수 있는 셀은 마우스를 올리면 바탕이 달라진다.
- 기본은 더블클릭, F2와 바로 입력이다. 상세가 열리는 표에서도 고칠 수 있는 셀은 한 번 눌러 상세를 열지 않는다. 상세는 고칠 수 없는 셀을 누르거나 Enter로 연다.
- 편집기는 셀 안에 그 자리의 크기로 연다. 여러 줄과 여러 선택은 셀 아래로 펼친다.
- 다른 곳을 누르면 입력을 확정한다. Esc만 취소다.
- 잘못된 값은 편집기를 닫지 않고 그 아래에 까닭을 적는다. 다른 셀을 누르면 값은 셀에 남기고 오류로 표시한다.
- 저장에 성공하면 표시를 조용히 지운다. 실패, 충돌과 오류만 표 아래의 띠에 모아 알린다. 띠는 긴 표에서도 화면 아래에 남고 고치는 셀을 덮지 않는다.
- 저장하지 않은 변경은 쪽을 넘기거나 검색해도 남는다. 띠의 «변경 보기»로 다른 쪽에 있는 것까지 모아 보고 하나씩 되돌린다.
- 저장의 답이 30초 안에 오지 않으면 기다리기를 멈추고 저장됐는지 알 수 없다고 알린다.
- 저장하지 않은 변경이 있으면 창을 닫기 전에 브라우저가 묻는다.
- 다른 사람이 고친 셀이 내가 고치던 셀이면 덮어쓰지 않고 세 값을 나란히 보인다.
- 집계 행에는 범위의 이름을 적는다. «검색 결과 합계», «선택 합계»
- 새 행은 저장하기 전까지 맨 위나 맨 아래에 따로 두고, 그 행을 벗어날 때 저장한다. 저장한 뒤에는 다음 조회에서 정렬한 자리로 간다.
- 아직 저장하지 않은 값은 집계에 넣지 않는다.
- 받지 않은 행이 섞인 선택은 합계를 내지 않고 까닭을 알린다.
