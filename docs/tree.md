# 계층형 표

[안내서 목차](README.md)

상위 행과 하위 행으로 이어진 자료를 펼치고 접고 옮긴다. 값이 같은 행끼리 모으려면 [행 묶기](grouping.md)를 쓴다.

## 옵션

```ts
tree: {
  parent: "parentId",                  // 또는 children: "items", 또는 path: "path"
  separator: "/",                      // path에서 단계를 나누는 글자
  column: "name",                      // 계층을 보일 열. 없으면 첫 열
  load: "expand",                      // 서버 처리: "expand" | "all" | 미리 받을 단계 수
  page: "roots",                       // "roots" | "rows" | "children"
  childPageSize: 50,
  maxDepth: null,
  expanded: 1,                         // 처음 펼칠 단계 수. true면 모두, 기본은 0
  accordion: false,
  expandLimit: 1000,                   // 모두 펼칠 때 받을 하위 행의 한도. 서버 처리의 기본값
  match: "path",                       // "path" | "only" | "subtree"
  sort: "siblings",                    // "siblings" | "roots" | "children" | "flat" | "given" | [[정렬], …]
  select: "single",                    // "single" | "shown" | "all"
  counts: true,
  icon: ({ row, depth, open, count }) => "📁",
  loadChildren, loadLeaves             // 서버 처리
}
columns: [{ key: "qty", rollup: { kind: "sum", scope: "descendants", own: false } }]
```

- `parent`는 부모의 키, `children`은 하위 행의 배열, `path`는 자기까지의 경로가 든 필드다. 경로의 중간이 없으면 있는 것 가운데 가장 가까운 상위 행에 붙인다.
- 단계는 1부터 센다. `maxDepth: 3`이면 3단계 행까지만 보이고 그 행에는 펼침 단추 대신 하위 행의 수만 적는다.
- `sort`에 배열을 주면 단계마다 기본 정렬이 다르다. 사용자가 머리글로 정렬하면 그 정렬을 형제 행에 쓴다. `given`은 받은 순서를 지키고 머리글 정렬을 막는다. `flat`은 계층을 풀어 한 목록으로 정렬한다.
- `paging`이 한 목록(`infinite`, `all`)이면 `page`는 언제나 보이는 행이다.
- 서로를 부모로 가리키는 행은 하나만 고르지 않고 모두 최상위에 둔다. 어느 것이 잘못됐는지 알 수 없기 때문이다.
- `cache`와 함께 쓸 수 없다. 하위 행을 따로 받으므로 쪽 단위로 보관한 응답과 맞지 않는다.
- `select: "shown"`에서 접힌 행을 고르면 먼저 펼쳐 무엇을 골랐는지 보인다. 한 목록을 서버에서 받을 때는 지금까지 받은 구간의 하위 행을 고른다.
- 직접 고른 행은 경로로 보이던 행이어도 «선택한 행»의 집계와 파일에 든다. 화면에서 고른 수와 파일의 행 수가 같아야 하기 때문이다.
- `loadLeaves({ keys })`의 답에 없는 행은 지워졌거나 고를 수 없게 된 것으로 보고 선택에서 뺀다.
- 하위 행을 받는 사이에 사용자가 선택을 풀면 늦게 온 답으로 다시 고르지 않는다. 펼치는 사이에 모두 접거나 다른 것을 찾을 때도 같다.
- 모두 펼치기는 상위 행마다 `childPageSize`까지만 받고 나머지는 «더 보기»로 남긴다. 하위 행이 많은 한 가지가 한도를 다 쓰지 않게 하기 위해서다. 하위 행을 쪽으로 나눌 때는 남은 한도보다 큰 쪽을 저절로 받지 않는다. 사용자가 가리킨 행의 첫 쪽은 언제나 받는다.
- 보이는 행으로 나누는 서버 처리에서 «이 행 아래 모두 펼치기»는 화면에 받은 행부터 한 단계씩 펼친다.
- 상위 행을 지우면 하위 행도 함께 지워진다. 브라우저 처리에서는 확인 창에 그 수를 적는다. 서버 처리에서는 서버가 하위 행의 처리를 정한다.

### 소계

- `kind`는 `sum`, `avg`, `min`, `max`, `count`나 `(values, { key, row }) => 값`이다.
- `scope`는 `descendants`(모든 하위 행), `children`(직속), `leaves`(맨 아래), `shown`(펼쳐서 보이는 행), `matched`(검색에 일치한 행)이다.
- `own: true`면 그 행에 직접 적힌 값도 넣는다. 원본 값은 한 번씩만 쓰고 계산한 소계를 다시 더하지 않는다. 빈 값은 빼고 0은 넣는다.
- 상위 행에 이미 계산한 소계가 저장된 자료라면 `leaves`를 쓴다.
- 소계는 상위 행의 셀에 보이고 `row`의 값은 바뀌지 않는다. 표의 집계 행은 행마다 원본 값을 한 번씩 센다.
- 가린 셀에는 소계를 보이지 않는다. 볼 수 없는 하위 행을 소계에서 빼는 일은 서버가 맡는다.
- 소계가 보이는 셀은 고칠 수 없다. 계산한 값을 고치는 것으로 헷갈리기 때문이다. 하위 행의 값을 고치면 소계는 바로 따라 바뀌고 행의 순서는 그대로다. 서버 처리에서는 소계를 보이는 열이 바뀌면 화면을 비우지 않고 다시 조회한다.
- `descendants`, `children`과 `leaves`는 검색과 관계없이 자료 전체에서 센다. 검색한 결과만 세려면 `matched`를 쓴다.

## 서버 연결

`loadPage`의 요청에 `tree`가, 응답에 `nodes`가 더해진다.

```ts
request.tree = { page, depth, match, sort, open }
response.nodes = [{ parent, children, leaves, matched, rollup }]     // rows와 같은 순서
tree.loadChildren({ parentKey, offset, limit, depth, query }, { signal }) → { rows, nodes, total }
tree.loadLeaves({ parentKeys, match, query } | { keys, match, query }, { signal }) → { leaves: [{ key, parents }] }
```

- `page`가 `roots`나 `children`이면 `loadPage`는 최상위 행만 주고 `total`도 최상위 행의 수다. 펼치면 그 부모의 `loadChildren`만 부른다. 접었다 펼치면 받은 것을 다시 쓴다. 조건, 정렬이나 권한이 바뀌거나 새로 고치면 버린다.
- `depth`는 함께 받고 싶은 단계 수다. 서버가 하위 행을 함께 보내면 `nodes[].parent`로 이어 붙인다.
- `page`가 `rows`이거나 한 목록이면 서버가 펼친 행까지 순서대로 편 목록에서 구간을 잘라 준다. 이때만 `open: { depth, except }`와 `maxDepth`를 보내고, `nodes`에 `depth`(0부터)와 `open`(펼칠 수 없으면 `null`)도 적는다. `depth`단계까지 펼치되(`null`이면 모두) `except`의 행은 반대다.
- `children`은 하위 행의 수, `leaves`는 고를 수 있는 맨 아래 행의 수다. `matched: false`는 경로를 보이려고 더한 행이다. `rollup`은 서버가 계산한 소계다. 표는 일부만 받은 행으로 소계를 만들지 않는다.
- `loadLeaves`는 `select: "all"`에서 아직 받지 않은 하위 행을 고를 때 부른다. `parentKeys`가 `null`이면 조건에 맞는 전체다. 서버는 고를 수 있는 행만, 맨 아래 행의 키와 상위 행의 키를 준다.
- Rust 서버는 `omgr-query`의 `Tree`로 같은 계산을 한다.

## 계층 이동

```js
createGrid(container, {
  rows, rowKey: "id",
  tree: { parent: "parentId", move: { can: ({ parentRow }) => parentRow?.kind !== "상품" || "상품 아래에는 둘 수 없습니다.", save } },
  columns,
});
```

| 이름 | 내용 |
|---|---|
| `tree.move` | `true`나 `{ into, reorder, confirm, can, save }`. `into`는 다른 부모로, `reorder`는 형제 사이에서 옮기는 것이다. 둘 다 기본은 `true`다. |
| `confirm` | `"parent"`(기본)는 부모가 바뀔 때, `true`는 언제나, `false`는 묻지 않는다. API로 옮길 때는 묻지 않는다. |
| `can({ keys, rows, parent, parentRow, place, near })` | `true`, `false`나 까닭을 돌려준다. 끄는 동안에도 부르므로 바로 답해야 한다. |
| `save({ moves, keys, action }, { signal })` | 이동을 차례로 저장한다. `action`은 `"move"`, `"undo"`, `"redo"`다. 거절은 `{ refused: "까닭" }`이다. 제자리로 돌리는 이동을 `undo`로 주면 되돌릴 때 그것을 쓴다. 서버가 처리하는 표에는 꼭 있어야 한다. |
| `moves`의 한 줄 | `{ key, parent, place, near }`. `place`는 `"first"`, `"last"`, `"before"`, `"after"`이고, `null`이면 부모만 바꾼다. |
| `grid.moveRows(keys, { parent, place, near })` | 옮겼으면 `true`. 사용자의 이동과 같은 검사를 한다. |
| `beforeMove`, `move` | 옮기기 전에 막거나, 옮긴 뒤에 받는다. |
| 명령 | `moveRowsUp`, `moveRowsDown`, `indentRows`, `outdentRows`, `holdRows`, `dropRowsInto`, `dropRowsAfter`. Alt+↑/↓는 순서를 바꾼다. |

- 자신이나 자신의 하위 행 아래로는 옮길 수 없다. 표가 알 수 없는 관계는 서버가 확인한다.
- 거절하거나 저장하지 못하면 원래 자리에 남는다.
- 서버가 처리하는 표는 받지 않은 형제를 모른다. `undo`가 없고 앞뒤의 형제도 모르면 되돌리기에 넣지 않는다.
- 경로가 곧 행의 키인 자료와 `sort: "flat"`에서는 켤 수 없다. 옮기면 키가 바뀌거나 보이는 자리가 없다.

- 정렬한 표에서는 순서를 바꾸는 자리를 보이지 않고 부모만 바꾼다.
- 끌지 않고도 옮긴다. «옮기기»로 행을 집고 놓을 행에서 «아래에 넣기»나 «다음에 놓기»를 고른다.

## 계층별 설정

```js
tree: {
  parent: "parentId",
  levels: [
    { columns: { price: false }, permissions: { delete: false } },
    { columns: { price: { editable: true, cell: { kind: "money", currency: "KRW" } } } },
  ],
}
```

첫 단계부터 적고, 더 깊은 행은 마지막 것을 쓴다. 깊이 대신 자료로 고르려면 `levelOf({ key, row, depth })`가 순번을 돌려준다.

| 이름 | 내용 |
|---|---|
| `columns.열` | `cell`, `editable`, `editor`, `rules`, `format`, `align`, `options`, `searchOptions`, `permissions` 가운데 바꿀 것. 적지 않은 것은 원래 열을 따른다. |
| `columns.열: false` | 그 단계에서 열을 비운다. 복사, 찾기, 브라우저가 만드는 파일과 인쇄에서도 빈칸이다. |
| `permissions` | `detail`, `copy`, `select`, `reveal`, `edit`, `delete`를 막는다. 막힌 것을 풀지는 못한다. |

비워 둔 열은 값을 감추는 권한이 아니다. 브라우저에 값이 와 있으므로 보면 안 되는 값은 서버가 보내지 않는다. 서버가 만드는 파일에는 이 설정이 적용되지 않는다.

## 상세 그리드

```js
detailGrid: ({ key, row }) => ({ rowKey: "id", columns, loadPage: (request, { signal }) => loadItems(key, request, signal) })
```

- 행을 펼치면 그 행만의 표를 연다. 받은 것은 `createGrid`의 옵션이고 `Promise`로 줄 수 있다. 앱이 만든 요소를 넣는 `renderExpanded`와는 함께 쓰지 않는다.
- 언어, 테마와 행 높이는 바깥 표를 따른다. 정렬, 쪽, 선택과 편집은 표마다 따로다. 안쪽 표의 이벤트는 바깥으로 번지지 않는다.
- `grid.getDetailGrid(key)`로 펼친 표를 얻는다. 접으면 없어진다.
- 저장하지 않은 변경이 있으면 접지 않고 알린다.
- 상위 행의 상세를 볼 권한을 잃으면 `renderExpanded`로 만든 것까지 바로 닫는다.

## 계층의 모양

| 옵션 | 내용 |
|---|---|
| `tree.lines` | 부모와 하위 행을 잇는 선 |
| `tree.icon` | `"folder"`면 하위 행이 있을 때 폴더, 없을 때 문서. 함수로 직접 정할 수도 있다. |
| `tree.trail` | 표 위에 현재 행까지의 경로를 보인다. 누르면 그 행으로 간다. |
| `tree.stick` | 높이를 정한 표에서 지나간 상위 행을 머리글 아래에 남긴다. 다섯 단계까지다. |

들여쓰기, 선과 아이콘의 색, 단계별 배경, 글자색, 굵기, 크기와 높이는 테마의 `--omgr-indent`, `--omgr-tree-line`, `--omgr-tree-icon`, `--omgr-level-1-background`처럼 정한다. 단계는 셋까지 따로 정하고 더 깊은 행은 셋째 단계를 쓴다.

## 메서드, 명령과 상태

- `expandRow(key)`, `collapseRow(key)`, `expandAll({ depth, key })`, `collapseAll()`, `treeState()`
- 명령 `expandAll`, `collapseAll`, `expandBranch`, `collapseBranch`. 툴바와 메뉴에 넣는다. 단축키는 `Alt+Shift+→`와 `Alt+Shift+←`가 한 행을 펼치고 접는다.
- 저장한 보기에 담지 않으려면 `views: { save: { tree: false } }`를 준다. 개인 범위 밖으로 저장하면 행의 키를 빼고 단계만 담는다. 펼치고 접는 것만으로는 보기가 «바뀜»이 되지 않는다.
- 이벤트 `expand`: `{ source, key, open }`. 모두 펼치거나 접으면 `key`가 `null`이다.
- `readState()`, 복귀 상태와 저장한 보기에 `tree: { depth, except }`를 담는다. 검색하느라 연 경로는 담지 않는다. `storage`에는 행의 키를 남기지 않는다.

## 파일

- 전체 내보내기는 접힌 하위 행도 넣고, 경로를 보이려고 더한 행은 넣지 않는다. 현재 쪽과 선택한 행은 화면에서 본 그대로여야 하므로 경로로 보이는 행도 넣는다.
- XLSX는 행을 묶어 엑셀에서 접고 펼 수 있고, 계층 열을 들여쓴다. 계층형 표에서 JSON의 모양은 `tree`가 기본이다. 하위 행이 `children` 배열에 든다. CSV는 행만 차례로 적는다.
- 엑셀은 행을 7단계까지만 묶는다. 더 깊은 행은 7단계로 묶고 들여쓰기는 15단계까지 넣는다.
- 가져오기는 `children` 배열을 가진 JSON을 상위 행, 하위 행의 차례로 편다. 파일 속의 포함 관계로 부모를 정하지 않는다. 이미 있는 행의 부모는 그대로이고, 부모 키의 열이 없는 새 행은 최상위에 놓인다. 같은 이름의 열이 있어 `children (2)`로 적은 파일도 읽는다. 이름은 `importing.read.json.children`으로 바꾼다.

## 화면에서 이렇게 동작한다

- 펼침 단추는 첫 열의 글자 앞에 둔다. 상세를 펼치는 단추는 그대로 체크박스 칸에 있다.
- 펼치는 동안 그 단추만 돌고 나머지 행은 계속 쓸 수 있다. 실패하면 그 행 아래에 까닭과 «다시 시도»를 보인다.
- 하위 행이 더 있으면 마지막 하위 행 아래에 «25건 더 보기»를 둔다.
- 첫 열에서 오른쪽 화살표는 접힌 행을 펼치고, 왼쪽 화살표는 펼친 행을 접거나 부모 행으로 간다.
- 검색하면 결과까지의 경로가 저절로 열리고, 경로를 보이려고 더한 행은 흐리게 적는다. 검색을 지우면 보던 펼침으로 돌아간다.
- 연동 선택에서 고르는 것은 맨 아래 행이고, 상위 행의 체크박스는 아래의 상태를 보인다.
- 부모를 찾을 수 없거나 서로를 부모로 가리키는 행은 최상위에 두고 안내한다.
- 펼치기 한도에 닿으면 멈춘 건수와 «이어서 펼치기»를 알린다.
- 소계는 옅은 글자로 적고, 상위 행에 직접 적은 값이 빠졌으면 도움말로 알린다.
