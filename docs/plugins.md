# 플러그인과 표 사이의 연동

[안내서 목차](README.md)

셀, 편집기, 필터, 명령, 테마와 파일 형식을 묶어 여러 화면에서 함께 쓰고, 표끼리 잇는다.

## 플러그인

```ts
const stars = definePlugin({
  id: "acme.stars", version: "1.0.0", omgr: "^0.20.0",
  requires: { "acme.base": "^1.0.0" }, conflicts: [],
  setup({ grid, settings, signal, on }) {
    return {
      cells: { stars: { mount, update, unmount } },
      editors: { stars: { open, parse } },
      functions: { bizno: (value) => valid(value) || "사업자 번호를 확인해 주세요." },
      filters: { band: { label: "금액대", options, test: (row, value) => true } },
      commands: { hello: { label: "인사", run() {} } }, toolbar: ["hello"], menu: ["hello"],
      themes: { dark: { extends: "omgr-dark", variables: {} } },
      dispose() {},
    };
  },
});
createGrid(el, { plugins: [base, [stars, { max: 5 }]], columns: [{ key: "score", cell: { kind: "acme.stars/stars", max: 5 } }] });
```

- 더한 이름은 `플러그인 id/이름`으로 부른다. 다른 플러그인이나 표의 이름과 겹치지 않는다. `toolbar`와 `menu`에는 자기 명령의 이름만 적고 표의 항목 뒤에 붙는다.
- `functions`는 함수를 받는 자리에 쓴다. `compare`, `rules.validate`, `format`, `summaryRows[].cells`, `loadRows`, `loadPage` 등이다.
- 셀과 편집기에 적은 나머지 값은 `options`로 받는다.
- 만들기 전에 같은 id(`PLUGIN_DUPLICATE`), 맞지 않는 버전(`PLUGIN_VERSION`), 없는 플러그인(`PLUGIN_MISSING`), 함께 쓸 수 없는 플러그인(`PLUGIN_CONFLICT`)과 순환(`PLUGIN_CYCLE`)을 찾는다. 하나라도 있으면 어느 플러그인도 시작하지 않는다.
- 버전 범위는 `1.2.3`, `^1.2.0`, `~1.2.0`, `>=1.2.0`, `*`와 빈칸으로 이은 조합, `||`를 받는다. `^0.20.0`은 0.20만 받는다.
- 기대는 순서대로 `setup`을 부르고 반대 순서로 `dispose`를 부른다. `setup`은 약속을 돌려줘도 된다. 실패하면 그 플러그인의 구독을 거두고 `error` 이벤트를 `PLUGIN_FAILED`와 `plugin`으로 알린다. 그것에 기댄 플러그인은 시작하지 않고 `failed`로 둔다.
- `on`으로 구독한 이벤트는 끌 때 저절로 풀리고 `signal`이 끊긴다. 표를 떼었다가 다시 붙이는 동안에는 켜진 채다. `destroy()`가 모두 해제한다.
- 켜고 끄는 일과 `setOptions`는 차례로 실행한다. `setup` 안에서 이 메서드들의 약속을 기다리면 서로 기다리게 되므로 기다리지 않는다.

```ts
await grid.use(plugin, settings)
await grid.disablePlugin(id); await grid.enablePlugin(id); await grid.removePlugin(id)
await grid.configurePlugin(id, settings)
grid.getPlugins()     // [{ id, version, status: "active" | "disabled" | "failed", requiredBy, uses }]
```

- 켜진 플러그인이 기대고 있으면 끄지 않고 `PLUGIN_IN_USE`로 알린다. 자료를 공급하는 플러그인도 끄지 않는다. `uses`는 그 플러그인을 쓰는 옵션의 위치다.
- 끈 플러그인의 셀, 편집기, 순서, 형식과 테마는 기본 모양으로 돌아가고 명령, 필터와 요약 행은 빠진다. `rules.validate`가 빠진 열은 저장하지 않고 까닭을 적는다.
- `removePlugin`은 옵션에 이름이 남아 있으면 끄기만 하고 `false`를 돌려준다.
- `configurePlugin`의 새 설정이 실패하면 앞의 설정으로 계속 쓴다.
- 바뀐 뒤에는 `plugin` 이벤트를 `{ kind, id, status }`로 알린다.

플러그인은 앱과 같은 권한으로 실행된다. 믿을 수 없는 코드를 격리하지 않는다.

## 파일 형식 플러그인

```js
definePlugin({
  id: "sample.markdown", version: "1.0.0",
  setup: () => ({
    files: {
      table: {
        label: "마크다운 표", extension: "md", type: "text/markdown",
        write: ({ title, columns, rows, header, signal }) => "…",
        read: async (file, { signal }) => ({ headers: ["품번"], rows: [["B100"]] }),
      },
    },
  }),
});
```

- 형식의 이름은 `sample.markdown/table`이다. `exporting.formats`, `importing.formats`와 `egress`에 이 이름을 쓴다. `write`와 `read` 가운데 하나만 둬도 된다.
- 쓰기는 브라우저 처리 표에서만 된다. 서버 처리 표의 파일은 서버가 만든다. 가린 값은 `null`로 넘긴다. 파일로 나누기, 합계와 묶은 모습은 고를 수 없다.
- 읽은 뒤의 열 연결, 검증과 권한은 기본 형식과 같다. 파일의 제한은 앱의 `egress`와 서버의 제한 가운데 좁은 쪽을 따른다.
- 플러그인을 끄면 두 창에서 형식이 사라지고 기본 형식만 남는다.

## Rust와 WebAssembly 플러그인

`setup`은 비동기라 WebAssembly를 내려받은 뒤에 부품을 돌려줄 수 있다. 필터에는 `test` 대신 `testAll(rows, value)`을 둘 수 있다. 행의 순서대로 참이나 0이 아닌 수를 돌려준다. 답의 수가 행의 수와 다르면 아무 행도 보이지 않고 `RESPONSE_INVALID`로 알린다.

```js
setup: async () => {
  await init();
  return { filters: { digit: { label: "품번", options, testAll: (rows, value) => passing(rows.map(({ code }) => code).join("\n"), value) } } };
}
```

예제는 `examples/filter-plugin`의 Rust 크레이트와 `examples/frameworks/filter.html`이다. omgr의 WebAssembly와 따로 빌드하며 서로의 메모리를 보지 않는다.

## 필터와 정렬

플러그인 없이 표의 옵션에 바로 적어도 된다.

```ts
filters: [{ key: "band", label: "금액대", options, test: (row, value) => row.amount >= Number(value) }]
{ key: "size", compare: (a, b, rowA, rowB) => ORDER.indexOf(a) - ORDER.indexOf(b) }
```

- 브라우저 처리 표가 쓴다. 쪽, 합계, 선택, 계층과 내보내기가 같은 결과를 쓴다. 빈 값은 언제나 뒤에 둔다.
- 서버 처리 표는 필터의 이름과 값, 정렬할 열을 그대로 서버에 보낸다. `test`와 `compare`는 부르지 않는다.
- 함수가 던지면 필터는 그 행을 빼고 정렬은 기본 순서로 둔 채 `HANDLER_FAILED`를 한 번 알린다.
- 결과는 자료나 필터의 값이 바뀔 때만 다시 계산한다. 함수가 바깥의 값에 기대면 바뀐 뒤 `refresh()`를 부른다. React와 Vue에서도 같다.

## 표 사이의 연동

```ts
const link = linkGrids(customers, contracts, { detail: true, select: false, search: false, scroll: false, widths: false, events: [], both: false, key: null, keyBack: null })
link.unlink()
```

| 이름 | 동작 |
|---|---|
| `detail` | 상위 표의 현재 행(`true`)이나 체크한 행(`"select"`)을 하위 표의 `setParent`에 넘긴다. |
| `select` | 같은 행 키를 고른다. 상대가 받지 않은 행은 건너뛴다. 검색 결과 전체를 고른 상태는 전하지 않는다. |
| `scroll` | 같은 행 키를 맨 위에 둔다. 상대에 없는 키면 제자리에 둔다. 두 표 모두 표 안에서 스크롤할 때만 맞춘다. |
| `search` | 같은 검색어로 조회한다. |
| `widths` | 같은 열 키의 너비를 맞춘다. 객체로 대응하는 열을 적는다. |
| `events` | 적은 이벤트를 상대 표의 `linked` 이벤트로 알린다. `before…`는 받지 않는다. |
| `both` | 양쪽으로 맞춘다. `detail`에는 쓰지 않는다. |
| `key`, `keyBack` | 이쪽의 행 키를 상대의 키로, 상대의 키를 이쪽의 키로 바꾼다. |

- 적지 않은 항목은 전하지 않는다. 상대가 이미 같은 상태면 아무것도 하지 않아 되돌아온 알림이 되풀이되지 않는다.
- 하위에 내역을 보이고 있는 상위 행은 왼쪽 띠와 `aria-current`로 알린다. 하위 표를 쓰는 동안에도 어느 행의 내역인지 보인다.
- 화살표 키로 상위 행을 빠르게 지나가면 멈춘 행만 조회한다.

```ts
createGrid(el, { parent: { column: "customer", many: false, empty: "고객을 고르면 계약이 보입니다." }, … })
contracts.setParent(["c1"])   // null이면 비운다
```

- `parent`를 켠 표는 상위를 받기 전에 조회하지 않는다. 자료를 다 가진 표는 `column`의 값이 상위의 키와 같은 행만 보인다. 서버 처리 표의 연결 함수는 `filters[column]`으로 키를 받는다. `many`면 키의 JSON 배열이다.
- 상위가 정한 조건은 사용자의 필터가 아니다. 초기화, 필터 권한과 저장한 보기가 바꾸지 않고 조건 칩에도 보이지 않는다. `getState()`에는 들어 있어 상세에서 돌아올 때 함께 돌아온다.

```ts
const moved = await transferRows(from, to, keys, { move: true, map: (row) => row })
// { status: "done" | "partial" | "failed", done: [{ from, to }], failed: [{ key, code }], left: [{ key, code }], retry() }
```

- 받은 행만 옮긴다. 원본의 복사 권한과 대상의 추가 권한을, 이동이면 원본의 삭제 권한도 먼저 본다. 볼 수 없거나 가린 값이 있는 행은 옮기지 않고(`VALUE_HIDDEN`), 복사할 때는 그 값을 뺀다.
- 대상에는 옮긴 행만 저장하고 다른 변경은 건드리지 않는다. 저장하지 못한 행은 대상에서 거두고 원본은 그대로 둔다(`failed`).
- `left`는 대상에 저장했지만 원본에도 남은 행과 저장됐는지 아직 모르는 행(`SAVE_UNKNOWN`, 승인 대기는 `SAVE_WAITING`)이다. 저장하는 사이 원본이 바뀌었으면 `ROW_CHANGED`로 남긴다. `retry()`는 이 행들만 이어서 하고 대상에 다시 더하지 않는다.
- 서버 처리 표가 저장하는 사이 다른 쪽을 보이고 있으면 그 행을 지울 수 없어 `ROW_NOT_FOUND`로 남긴다. 그 쪽으로 돌아와 `retry()`를 부른다.
- 높이를 정한 표에는 한 번에 둘 수 있는 새 행만큼 나눠 저장한다. 저장 요청이 여러 번 갈 수 있다. 저장하지 않은 새 행이 자리를 차지해 더 넣을 수 없으면 `EDIT_LIMIT`이다. 답을 잃으면 나머지는 보내지 않는다.

## 화면에서 이렇게 동작한다

- 플러그인을 켜고 꺼도 조건, 선택, 스크롤과 저장하지 않은 변경이 남는다.
- 셀 표현이나 정렬의 플러그인을 끄면 기본 모양으로 돌아간다. 검증 플러그인이 없으면 그 열은 저장하지 않고 까닭을 적는다.
- 플러그인 하나가 실패하면 그것과 그것에 기댄 것만 빠진 채 표를 연다.
- 하위 목록은 상위를 고르기 전에 비어 있고 «고르면 보입니다»라고 적는다.
- 상위를 바꾸면 하위의 앞선 결과를 바로 지운다.
- 이동은 대상에 저장한 뒤에 원본을 지운다. 원본을 지우지 못하면 양쪽에 있다고 알리고 지우는 일만 다시 한다.
