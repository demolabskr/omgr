# 자료 연결과 조회

[안내서 목차](README.md)

자료를 주는 방법, 서버와 주고받는 모양, 검색과 정렬, 이벤트와 오류를 다룬다.

## 자료를 주는 방법

`rows`, `loadRows`, `loadPage` 가운데 하나만 준다.

| 옵션 | 처리하는 곳 | 쓸 때 |
|---|---|---|
| `rows` | 브라우저 | 자료를 이미 배열로 갖고 있다. |
| `loadRows({ signal })` | 브라우저 | 한 번에 받아 브라우저에서 찾고 정렬한다. |
| `loadPage(request, { signal })` | 서버 | 자료가 많거나 권한 때문에 서버가 걸러야 한다. |

브라우저 처리 표에는 사용자가 봐도 되는 자료만 준다. 화면에서 감춘 값도 브라우저에는 와 있기 때문이다.

## 조회 요청과 응답

`loadPage`가 받는 `request`다.

```ts
{
  requestId: number;
  search: string;                    // 빠른 검색의 글자. 없으면 ""
  filters: Record<string, string>;   // filters에 적은 필터마다 고른 값
  condition: Condition | null;       // 상세 조건
  sort: { key: string; direction: "asc" | "desc" }[];   // 앞이 우선한다. 없으면 []
  page: number;                      // 1부터
  pageSize: number;
}
```

`requestId`는 조회마다 다른 0 이상의 정수다. 고정한 행이 있으면 `pinnedKeys`, `tree`나 `group`을 쓰면 `tree`, `cache`를 쓰면 `cached`가 더 온다. 돌려줄 값이다.

```ts
{
  rows: Row[];
  total: number;      // 권한과 조건을 적용한 전체 건수
  page: number;       // 실제로 돌려준 쪽
  pageSize: number;
  resultId: string;   // 이 결과를 가리키는 값
}
```

여기까지가 필수다. 전체 건수를 세기 어려우면 [커서로 이어 받는다](#커서로-이어-받기). 필요하면 아래를 더한다.

| 이름 | 내용 |
|---|---|
| `columns` | 이 사용자가 볼 수 있는 열 키. 목록에 없는 열은 제목도 그리지 않는다. |
| `permissions` | 옵션과 함께 적용하며 하나라도 `false`면 막는다. |
| `masked`, `access` | 가린 열과 행마다의 판정. [권한과 보호](permissions.md) |
| `aggregates`, `summary` | 집계와 요약 행의 값. [셀 편집과 저장](editing.md#집계), [긴 목록과 고정](scrolling.md#고정) |
| `pinned`, `pinnedAt` | 고정한 행 가운데 지금도 볼 수 있는 것. [긴 목록과 고정](scrolling.md#고정) |
| `nodes`, `above`, `matched` | 계층과 묶음의 정보. [계층형 표](tree.md), [행 묶기와 피벗](grouping.md) |

요청과 응답의 JSON Schema(draft-07)가 패키지에 들어 있다. `omgr/schema/page-request.json`과 `omgr/schema/page-result.json`이다. 서버의 시험이나 요청 검사에 쓴다. 요청에는 다음 판에서 속성이 늘 수 있으므로 모르는 속성은 거절하지 않고 건너뛴다.

요청한 쪽이 없어졌으면 서버가 유효한 쪽으로 고쳐 답해도 되고, `total`만 맞게 답하면 표가 마지막 쪽을 한 번 다시 조회한다.

### 커서로 이어 받기

`paging: "cursor"`는 쪽 번호가 아니라 앞 구간의 답이 준 커서로 다음 구간을 받는다. 기록이나 알림처럼 계속 더해지는 목록을 최신순으로 볼 때 쓴다. 보는 동안 앞에 행이 더해져도 행이 겹치거나 빠지지 않고, 서버는 전체 건수를 세지 않아도 된다.

```js
import { createGrid, fromRest } from "omgr";

await createGrid(document.querySelector("#events"), {
  rowKey: "id",
  columns: [{ key: "at", title: "시각" }, { key: "message", title: "내용" }],
  paging: "cursor",
  pageSize: 100,
  // 받는 값: { …, page, pageSize, cursor }   첫 구간의 cursor는 null이다.
  // 돌려줄 값: { rows, next }                끝이면 next가 null이다.
  loadPage: fromRest("/api/events/query"),
});
```

- `next`는 서버만 뜻을 아는 비어 있지 않은 글자다. 뒤에 행이 더 있으면 `rows`를 `pageSize`만큼 채우고 `next`를 준다. 덜 채웠거나 `next`가 빠졌으면 `RESPONSE_INVALID`(`path: "loadPage.next"`)다.
- `total`, `page`, `pageSize`, `resultId`는 주지 않아도 된다. `total`이 없으면 건수 자리에 «N건까지 불러옴»이 나오고, 끝까지 받으면 전체 건수가 나온다.
- 서버는 커서를 정렬 값과 행 키로 만든다. 같은 값이 있어도 순서가 하나로 정해져야 이어진다.
- 커서는 검색, 조건, 정렬과 권한이 같을 때만 쓴다. 이 가운데 하나가 바뀌면 표가 처음부터 다시 받는다. 읽을 수 없는 커서에는 `QUERY_INVALID`로 답한다. 표가 첫 구간부터 다시 받는다.
- 멀어져서 버린 구간은 기억해 둔 커서로 다시 받는다. 그 답의 `next`가 전과 다르면 뒤의 구간을 버리고 새 커서로 잇는다.
- 새로 더해진 행은 맨 위에서 다시 조회할 때 보인다.
- 검색 결과 전체를 고르는 것은 전체 건수를 알 때만 된다. 아직 받지 않은 자리로 건너뛸 수 없다. `tree`, `group`과 브라우저 처리에는 쓰지 못한다.

### 읽기만 하는 서버 목록

서버가 검색어, 정렬 하나와 쪽 번호만 받으면 그 밖의 것을 보내는 기능을 끈다. 아래처럼 만들면 `filters`는 언제나 `{}`, `condition`은 `null`, `sort`는 하나까지이고 `pageSize`는 바뀌지 않는다.

```js
import { createGrid, fromRest } from "omgr";

await createGrid(document.querySelector("#orders"), {
  rowKey: "code",
  columns: [
    { key: "code", title: "주문 코드" },
    { key: "quantity", title: "수량", type: "number" },
    { key: "memo", title: "메모", sortable: false },   // 서버가 정렬하지 못하는 열
  ],
  loadPage: fromRest("/api/orders/query"),
  pageSize: 30,
  pageSizes: [30],
  maxSortKeys: 1,
  advancedSearch: false,
  checkboxes: false,
  settings: { pins: false, formats: false, columns: { width: false, order: false } },
});
```

| 옵션 | 끄지 않으면 |
|---|---|
| `advancedSearch: false` | 상세 조건과 ‘이 값으로 거르기’가 `condition`을 보낸다. |
| `maxSortKeys: 1` | Shift로 정렬을 더한 만큼 `sort`가 길어진다. |
| `pageSizes: [30]` | 표시 개수를 바꾸면 `pageSize`가 달라진다. |
| `settings.pins: false` | 행을 고정하면 요청에 `pinnedKeys`가 더 온다. |
| `checkboxes: false` | 할 일이 없는 선택과 ‘N건 선택’이 보인다. |
| `settings.columns`, `formats` | 설정 창에 열 너비, 순서와 서식까지 보인다. 요청과는 관계없다. |

`filters`, `exporting`, `storage`, `cache`, `tree`와 `group`은 주지 않으면 꺼져 있다. 서버는 모르는 값을 믿지 말고 [스키마](#조회-요청과-응답)로 요청을 확인한다.

## 검색 조건

```ts
type Condition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { key: string; op: Op; value?: string | number; to?: string | number; values?: string[]; includeChildren?: boolean };
```

| 열 `type` | 쓸 수 있는 `op` | 값 |
|---|---|---|
| `text`(기본) | `contains`, `equals`, `startsWith`, `endsWith`, `notContains` | `value` 문자열 |
| `number` | `equals`, `gte`, `lte`, `gt`, `lt`, `between` | `value`, `between`은 `to`도 |
| `date` | `equals`, `between`, `onOrBefore`, `onOrAfter` | `YYYY-MM-DD` |
| `select`, `user` | `in` | `values` 한 개 이상. 글자 열에도 쓴다. |
| `org` | `in` | `values`, `includeChildren` |
| 공통 | `empty`, `notEmpty` | 없음 |

- 값은 `null`, 참거짓, 숫자, 문자열이다. `null`, 속성 없음과 빈 문자열은 빈 값이다. 공백만 있는 문자열은 빈 값이 아니다.
- `between`은 양 끝을 포함한다. 시작이 끝보다 크면 잘못된 조건이다. 날짜 열의 값에 시간대(`Z`, `+09:00`)가 적혀 있으면 표의 시간대에서의 날짜로, 없으면 앞 10자리로 비교한다. 브라우저 처리 표는 `region.timeZone`(없으면 브라우저의 시간대)을 쓰고, 서버는 `Query.calendar`로 준다. 주지 않으면 앞 10자리다.
- 빈 값은 `empty`와 `notContains`에만 일치한다. 열의 자료형과 다른 값은 그 조건에 일치하지 않는다.
- 문자 비교는 소문자로 바꿔서 한다. `in`은 저장된 값과 정확히 같아야 한다.
- 여러 값을 고른 셀(글자의 배열)은 하나라도 맞으면 맞는다. ‘포함하지 않음’은 하나도 없어야 한다.
- 빈 묶음은 지우고 같은 종류의 중첩 묶음은 합친다. 묶음의 깊이는 5, 조건 수는 50까지 받는다.
- 서버가 Rust면 [`omgr-query`](rust.md)로 같은 규칙을 그대로 쓴다.

### 빠른 검색

검색어를 공백으로 나누고 모든 낱말이 각각 검색 열 가운데 한 곳 이상에 있어야 한다. 낱말의 초성 글자(`ㄱ`~`ㅎ`)는 같은 글자이거나 그 초성으로 시작하는 음절과 일치한다. `ㄱㅊㅅ`과 `김ㅊㅅ`은 모두 `김철수`를 찾는다. 겹자음은 `ㄲ`, `ㄸ`, `ㅃ`, `ㅆ`, `ㅉ`만 초성으로 본다. 숫자 열은 검색하지 않는다.

### 정렬

`sort`는 `{ key, direction }[]`이다. 앞이 우선한다. 같은 열은 한 번만 넣는다. 빈 값은 항상 끝이고 숫자, 참거짓(거짓이 먼저), 문자 순서로 자료형을 나눈다. 문자는 소문자로 바꾼 유니코드 순서로, 같으면 원문 순서로 비교한다. 모두 같으면 행 키 오름차순이다. 정렬이 하나도 없으면 받은 배열의 순서를 그대로 쓴다.

## 표 옵션

| 옵션 | 기본값 | 설명 |
|---|---|---|
| `columns[].type`, `options`, `searchOptions` | `"text"` | `options`는 `{ value, label, parent? }[]`, `searchOptions(text, { signal })`는 같은 배열을 돌려준다. |
| `searchMode`, `searchDelay` | 처리 방식에 따름, `300` | `"instant"` 또는 `"enter"` |
| `advancedSearch` | `true` | 상세 조건을 쓴다. |
| `multiSort` | `true` | 여러 열을 정렬한다. `false`는 `maxSortKeys: 1`과 같다. |
| `maxSortKeys` | `null` | 함께 정렬할 수 있는 열의 수. 가득 찬 뒤에 Shift로 더하면 맨 뒤의 정렬을 바꾼다. `null`이면 제한하지 않는다. |
| `checkboxes` | `true` | 행을 고르는 칸. `false`면 칸을 빼고 Space와 우클릭 메뉴로도 고르지 않는다. `rowClick: "select"`면 칸이 없어도 고를 수 있다. `renderExpanded`와는 함께 끄지 못한다. |
| `recentSearches` | `false` | `storage`가 있어야 한다. 열 개까지 기억한다. |
| `storage` | 없음 | `{ user, menu }`. 표시 개수와 켠 경우의 최근 검색어를 `localStorage`에 둔다. 없으면 저장하지 않는다. |
| `pager` | `{ position: "bottom", block: 5 }` | `position`은 `top`, `bottom`, `both`, `block`은 5나 10 |
| `rowClick` | `detail`이 연결됐으면 `"detail"`, 아니면 `"none"` | `"detail"`, `"newTab"`, `"select"`, `"expand"`, `"none"` |
| `detailHref({ key })` | 없음 | 상세 주소. 새 탭 열기와 주소 복사를 할 수 있다. `http:`, `https:`와 상대 주소만 받는다. |
| `renderExpanded({ key, row }, { signal })` | 없음 | 행 아래에 펼칠 요소나 문자열 |
| `keys` | `{}` | `{ "Mod+Enter": "openDetail", "Enter": null }`. `null`은 끈다. `Mod`는 macOS에서 Command, 나머지에서 Ctrl이다. |
| `loading` | `{ initial: "spinner", refresh: "spinner" }` | `"skeleton"`, `"spinner"`, `"progress"`, `"bar"`, `"keep"` 또는 요소를 돌려주는 함수. [불러오는 표시](appearance.md#불러오는-표시) |
| `states` | `{}` | `empty`, `noMatch`, `denied`, `serverError`, `offline`, `needsInput`마다 `{ icon?, title?, description?, action?: { label, run }, render? }` |

상세 주소에는 행 키가 들어가 방문 기록과 서버 기록에 남는다. 이름, 전화번호처럼 개인을 알아볼 수 있는 값은 행 키로 쓰지 않는다. 브라우저의 새 탭 메뉴는 `beforeDetail`을 거치지 않는다. 상세를 볼 권한은 서버가 확인해야 한다.

`states`나 `messages`로 상태의 제목(`status.<이름>`)만 바꾸면 내장 설명은 보이지 않는다. 설명도 보이려면 `description`이나 `status.<이름>.text`를 함께 준다.

필터의 `key`가 표의 열이면 그 열을 볼 수 없는 사용자에게 필터도 보이지 않는다. 필수 필터라도 요구하지 않는다.

## 연결 함수

모든 함수는 두 번째 인자로 `{ signal }`을 받는다. 필요한 것만 연결한다.

| 함수 | 받는 값 | 돌려줄 값 |
|---|---|---|
| `openDetail` | `{ key, state }`. `state`에는 상세를 연 셀 `cell: { key, column }`도 있어 `initialState`로 돌려주면 그 셀로 초점이 돌아간다. | 없음 |
| `verifySelection` | `{ keys, query }` | 계속 선택할 수 있는 키 배열 |
| `prepareExport` | `{ scope, query, keys, excludedKeys, columns, resultId }`. `exporting`을 켜면 형식과 옵션이 더 온다. | `{ confirmationId, count, columns, requires? }`. `requires`에는 `"approval"`이나 `"reason"`이 들어간다. |
| `approveExport` | `{ confirmationId, requires, reason? }` | `{ approval: string }`이나 [승인 기다리기](jobs.md#승인-기다리기)의 `{ pending: true }` |
| `startExport` | `{ requestKey, confirmationId, approval? }` | 작업 |
| `getExportStatus` | `{ jobId }` | 작업 |
| `downloadExport` | `{ jobId }` | `{ blob, fileName }` |

작업은 `{ jobId, status, progress?: 0~1, code? }`다. `status`는 [작업의 상태](jobs.md#작업)와 같다. 서버가 파일을 만드는 순서는 [파일 가져오기와 내보내기](files.md#서버가-만드는-파일)에 있다.

응답의 모양이 틀리면 오류의 `path`에 `loadPage.rows[1]`처럼 처음 틀린 자리를 싣는다.

## 상태를 저장하고 되돌리기

`grid.getState()`가 조건, 정렬, 쪽, 선택과 배치를 돌려준다. 행의 값은 담지 않는다. 이 값을 `initialState`로 주면 같은 화면으로 연다.

- `version`은 2다. 예전 형식(`version: 1`)도 읽는다.
- `selection`은 `{ all, keys }`다. `all`이 참이면 검색 결과 전체를 고른 것이고 `keys`는 제외한 행이다.
- `paging: "cursor"`에서는 보던 구간까지의 커서를 `cursors`에 담아 그 자리에서 연다. 저장한 보기에는 넣지 않는다.
- 없는 열의 정렬과 허용하지 않는 표시 개수는 처음 값으로 바꾸고 알린다. 없는 열의 필터나 조건이면 조회를 멈춘다. 조건을 빼고 넓게 조회하지 않기 위해서다.
- 선택이 있는 상태로 열면 첫 조회 뒤 `verifySelection`으로 확인한다. 함수가 없거나 실패하면 선택을 풀고 알린다.

## 이벤트

`grid.on(name, handler)`와 `grid.once(name, handler)`는 해제 함수를 돌려준다. `before`로 시작하는 이벤트의 처리기가 `false`를 돌려주거나 `event.cancel()`을 부르면 실행하지 않는다. 비동기 처리기는 기다린다. 기다리는 사이 같은 종류의 새 동작이 오거나 표를 떼면 앞의 동작을 버린다.

| 이벤트 | 때 |
|---|---|
| `beforeQuery`, `query` | 검색, 조건, 정렬, 페이지를 바꾸기 전과 결과를 표시한 뒤 |
| `beforeSelect`, `select` | 행 선택 |
| `beforeDetail`, `detail` | 상세 열기 |
| `beforeCopy`, `copy` | 복사. 브라우저가 기다려 주지 않으므로 `beforeCopy`는 비동기 결과를 받지 않는다. |
| `beforeExport`, `export` | 파일 만들기 |
| `cells` | 셀 범위가 바뀐 뒤 |
| `error` | 오류. 처리기가 던진 오류는 `HANDLER_FAILED`로 알리고 동작을 멈춘다. |

이벤트에는 `{ name, gridId, actionId, source: "user" | "api" }`와 대상 키를 담는다. 행 값과 검색어는 담지 않는다. 표 요소에는 DOM 이벤트 `omgr-error`와 `omgr-statechange`도 온다.

기능마다의 이벤트는 해당 안내서에 있다.

## 셀 이동 명령

셀을 옮기는 명령은 `moveUp`, `moveDown`, `moveLeft`, `moveRight`, `moveNext`, `movePrevious`, `moveRowStart`, `moveRowEnd`, `moveFirst`, `moveLast`, `movePageUp`, `movePageDown`, `moveEdgeUp`, `moveEdgeDown`, `moveEdgeLeft`, `moveEdgeRight`다. 범위를 늘리는 명령은 `extendUp`처럼 `move` 대신 `extend`를 붙인다. `selectAll`, `selectColumn`, `selectRow`, `toggleRow`, `copy`, `clear`, `openDetail`도 있다. `toggleRow`(기본 Space)는 행 체크박스를 켜고 끈다. `checkboxes: false`인 표에서는 Space를 비워 두고, `keys`로 직접 정한 키는 따른다. 키를 바꾸는 방법은 [조작 방식과 단축키](layout.md#조작-방식과-단축키)에 있다.

## 조회와 선택의 규칙

- 늦게 온 응답은 성공과 실패 모두 버린다. 마지막 요청의 답만 쓴다.
- 검색어와 조건을 바꾸면 1쪽으로 가고 선택을 푼다. 정렬과 표시 개수를 바꾸면 1쪽으로 가되 선택은 남는다.
- 조회 중이거나 실패한 동안에는 행을 고르거나 상세와 내보내기를 시작할 수 없다.
- 응답의 권한이나 볼 수 있는 열이 앞의 응답과 다르면 선택을 푼다.
- 키가 비었거나 문자열이 아니거나 겹치면 행은 보이지만 고를 수 없다.
- 필터에 `required: true`를 두면 값을 고를 때까지 조회하지 않는다.
- 권한을 잃은 열의 조건으로 조회하면 서버는 `QUERY_INVALID`와 함께 지금 볼 수 있는 열을 오류의 `columns`에 싣는다. 표는 그 열의 필터, 조건과 정렬을 빼고 한 번 다시 조회한다. 조건이 빠지면 결과가 넓어지므로 선택도 푼다.

## 오류 코드

실패는 `code`가 있는 오류로 던진다. 코드가 없으면 `fetch`가 던진 `TypeError`만 `NETWORK_ERROR`로, 나머지는 `SERVER_ERROR`로 본다. 표에 없는 코드도 `error` 이벤트에 그대로 싣는다.

| 코드 | 화면 조치 |
|---|---|
| `NETWORK_ERROR` | 같은 조건으로 다시 시도할 수 있다. |
| `SERVER_ERROR` | 서버의 실패를 알린다. 다시 시도할 수 있다. |
| `REQUIRED_INPUT` | 필수 필터를 고를 때까지 조회하지 않는다. |
| `ACCESS_DENIED`, `SESSION_EXPIRED` | 행, 선택, 검색 조건과 내보내기 상태를 지운다. 다시 시도 버튼을 보이지 않는다. |
| `QUERY_INVALID` | 조건을 고칠 때까지 요청하지 않는다. |
| `ROW_KEY_INVALID` | 받은 행은 보여 주고 복사할 수 있지만 선택, 상세와 내보내기를 막는다. |
| `RESPONSE_INVALID` | 응답을 쓰지 않는다. 다시 시도할 수 있다. |
| `EXPORT_NO_ROWS`, `EXPORT_NO_COLUMNS` | 요청을 보내지 않고 선택을 요구한다. |
| `DETAIL_DENIED` | 상세만 열 수 없다. 목록은 그대로 쓴다. |
| `EXPORT_DENIED` | 내보내기만 중단한다. 다시 시도할 수 없다. |
| `EXPORT_SCOPE_CHANGED`, `EXPORT_CONFIRMATION_EXPIRED` | 현재 범위와 건수를 다시 확인한다. |
| `EXPORT_REQUEST_CONFLICT` | 같은 요청 키를 다른 내용에 썼다. 다시 확인한다. |
| `EXPORT_GENERATION_FAILED` | 사용자가 재생성을 고를 수 있다. 새 요청 키를 쓴다. |
| `EXPORT_JOB_NOT_FOUND`, `EXPORT_FILE_EXPIRED` | 받을 수 없다. 다시 확인해 새로 만든다. |
| `EXPORT_APPROVAL_REQUIRED` | 승인 절차가 연결되지 않았거나 통과하지 못했다. 요청하지 않는다. |
| `FEATURE_NOT_CONNECTED` | 연결하지 않은 기능을 호출했다. |
| `HANDLER_FAILED` | 앱의 처리기나 표시 함수가 던졌다. 그 동작을 멈춘다. |
| `ENGINE_FAILED` | 엔진을 실행하지 못했다. [보안 정책](getting-started.md#보안-정책csp)을 확인한다. |
| `OPTION_INVALID` | 옵션이 잘못됐다. `path`에 자리가 있다. |

## 다른 곳에서 자료 받기

| 이름 | 쓰는 곳 | 내용 |
|---|---|---|
| `fromJson(url)` | `loadRows` | 배열이 든 JSON을 받는다. |
| `fromRest(url, { headers })` | `loadPage` | 조회 요청을 그 주소로 보낸다. |
| `fromGraphql(url, { query, headers, variables, read })` | `loadPage` | 조회 요청을 변수 `request`로 보낸다. 답에 `errors`가 있으면 일부가 왔어도 쓰지 않는다. |
| `fromIndexedDb({ database, store, index, range, limit })` | `loadRows` | 앱이 만든 데이터베이스를 읽기만 한다. 없으면 `SOURCE_NOT_FOUND`다. |
| `fromMemory(table)` | `loadRows` | Rust가 WebAssembly 메모리에 열마다 이어 적은 값을 읽는다. 글자는 `u32` 자리와 UTF-8, 빈 값은 비트로 적는다. |
| `followSocket(grid, url, options)` | 만든 표 | WebSocket의 변경을 `applyChanges`로 넣는다. |
| `followEvents(grid, url, options)` | 만든 표 | SSE의 변경을 넣는다. `event`로 이름을 고른다. |

- 실시간 연결의 메시지와 다시 잇기는 [실시간과 함께 편집](realtime.md)에 있다.
- 받은 행을 기기에 보관하려면 [`cache`](permissions.md#조회한-행의-보관)를 쓴다.

## 화면에서 이렇게 동작한다

- 빈 값은 정렬 방향과 관계없이 끝에 둔다.
- 문자 비교는 영문 대소문자를 구분하지 않는다.
- 날짜의 ‘이전’과 ‘이후’는 기준일을 포함한다.
- ‘제외’ 조건은 빈 값을 남긴다.
- 브라우저 처리 표는 입력 즉시, 서버 처리 표는 Enter로 검색한다.
- 머리글을 누르면 그 열만 정렬하고 Shift를 누른 채 누르면 정렬을 더한다.
- 머리글 체크박스는 현재 쪽만 고른다. 한 쪽을 모두 고르면 ‘검색 결과 N건 모두 선택’을 제안한다.
- 상세를 여는 표에서 Enter는 상세를 연다. 상세가 없으면 아래 셀로 이동한다.
- Tab은 다음 셀로 가고 마지막 셀에서는 표를 벗어난다. Esc를 누른 뒤의 Tab은 바로 표를 벗어난다.
- 조건 편집기는 ‘적용’을 눌러야 조회한다.
- 불러오는 동안 스피너를 보인다. 다시 조회할 때는 보던 행 위에 반투명한 막을 덮는다.
