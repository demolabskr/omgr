# 시작하기

[안내서 목차](README.md)

표를 처음 연결할 때 보는 문서다. 설치하고, 배열이나 서버의 자료를 보이고, 상세 화면을 오가는 데까지 다룬다. 모든 이름과 형식은 패키지의 `index.d.ts`에 있다.

## 설치

[rustup](https://rustup.rs)과 Node 22 이상이 필요하다. npm 레지스트리에는 올리지 않는다. GitHub 주소로 설치하고 판마다 붙는 태그(`v0.22.0`)나 커밋으로 고정한다. 설치할 때 소스에서 빌드하므로 처음에는 몇 분이 걸린다.

```sh
npm install "git+https://github.com/demolabskr/omgr.git#v0.22.0"
```

릴리스에 붙은 묶음을 받으면 rustup이 없어도 되고 빌드하지 않는다. 설치하거나, 풀어서 `package/dist`를 그대로 쓴다.

```sh
npm install "https://github.com/demolabskr/omgr/releases/download/v0.22.0/omgr-0.22.0.tgz"
```

같은 자리에 있는 `omgr-0.22.0.tgz.sha256`으로 받은 파일을 확인한다. `shasum -a 256 -c omgr-0.22.0.tgz.sha256`

## 배열을 보이는 표

검색, 정렬과 쪽 이동을 브라우저가 한다.

```js
import { createGrid } from "omgr";
import "omgr/omgr.css";

await createGrid(document.querySelector("#orders"), {
  rowKey: "code",
  columns: [{ key: "code", title: "주문 코드" }, { key: "quantity", title: "수량", type: "number" }],
  rows: [{ code: "A-001", quantity: 3 }, { code: "A-002", quantity: 12 }],
});
```

`rowKey`는 행마다 다른 문자열이 있는 속성이다. 자료가 바뀌면 `grid.setRows(rows)`로 다시 넣는다.

## 서버에서 받는 표

서버에서 쪽마다 받는 표는 `rows` 대신 `loadPage`를 준다.

```js
await createGrid(document.querySelector("#orders"), {
  rowKey: "code",
  columns: [{ key: "code", title: "주문 코드" }, { key: "quantity", title: "수량", type: "number" }],
  loadPage: async (request, { signal }) => {
    const response = await fetch("/api/orders/query", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
      signal,
    });
    if (!response.ok) throw Object.assign(new Error(), await response.json());
    return response.json();
  },
});
```

서버는 `{ rows, total, page, pageSize, resultId }`를 돌려준다. 계속 더해지는 목록이면 [커서로 이어 받는다](data.md#커서로-이어-받기). 요청과 응답의 모양은 [자료 연결과 조회](data.md)에 있다.

## 자주 보는 기본값

| 옵션 | 기본값 | 알아 둘 것 |
|---|---|---|
| `rowKey` | `"key"` | 행마다 다른, 비어 있지 않은 문자열이 있는 속성이다. 없거나 겹치면 행은 보이지만 고를 수 없고 안내가 나온다. |
| `columns[].type` | `"text"` | `text`, `number`, `date`, `select`, `org`, `user`. 숫자 열은 오른쪽에 맞춘다. |
| `columns[].sortable`, `filterable` | `true` | 서버가 지원하지 않는 열은 끈다. |
| `columns[].searchable` | `text` 열만 `true` | 빠른 검색에서 찾는 열이다. |
| `defaultSort` | `null` | `{ key, direction }` 하나나 그 배열. 앞이 우선한다. |
| `pageSize` | `30` | `pageSizes` 가운데 하나여야 한다. |
| `paging` | `"pages"` | `"infinite"`와 `"all"`은 한 목록으로 이어서 보인다. |
| `searchMode` | 배열은 `"instant"`, `loadPage`는 `"enter"` | 적는 대로 찾을지, Enter를 눌러 찾을지 |
| `height` | `"auto"` | 숫자(px), `"parent"`, `"fill"`이면 표 안에서 스크롤한다. |
| `theme`, `locale` | `"omgr-light"`, `"ko"` | [모양과 언어](appearance.md) |

`createGrid`가 돌려주는 약속은 첫 조회가 끝나기 전에 이행한다. 행이 필요하면 `query` 이벤트를 기다린다.

```js
grid.on("query", ({ status, total }) => console.log(status, total));
```

## 상세 화면을 열고 돌아오기

`openDetail`을 연결하면 행을 누를 때 부른다. 받은 `state`를 두었다가 돌아올 때 `initialState`로 주면 조건, 쪽과 스크롤이 돌아오고 상세를 연 셀로 초점이 간다.

```js
const options = {
  rowKey: "code",
  columns,
  loadPage,
  initialState: history.state?.orders ?? null,
  detailHref: ({ key }) => `/orders/${encodeURIComponent(key)}`,
  openDetail: ({ key, state }) => {
    history.replaceState({ orders: state }, "");
    router.push(`/orders/${encodeURIComponent(key)}`);
  },
};
```

`detailHref`를 함께 주면 새 탭 열기와 주소 복사를 할 수 있다. 저장해 둔 상태의 열이 그사이 없어졌으면 그 정렬만 빼고 연다.

## 화면을 떠날 때

`grid.destroy()`로 표를 없앤다. 표를 만드는 동안에도 화면을 떠날 수 있으면 `signal`을 준다. 붙이기 전에 끊기면 표를 붙이지 않고 약속을 거절한다.

```js
const leaving = new AbortController();
const grid = await createGrid(container, options, { signal: leaving.signal });
// 화면을 떠날 때
leaving.abort();
```

## HTML이나 JSON으로 만들기

```html
<omgr-grid load-page="orders" page-size="30">
  <omgr-column key="code" title="주문 코드"></omgr-column>
  <omgr-column key="quantity" title="수량" type="number" align="end"></omgr-column>
</omgr-grid>
```

```js
import { OmgrGrid, register, fromRest } from "omgr";
register("orders", fromRest("/api/orders/query"));
const grid = await new OmgrGrid({ container: "#orders", columns, loadPage: "orders" }).ready;
const same = await OmgrGrid.fromConfig("/config/orders.json", { container: "#orders" });
```

함수를 넣을 자리에 `register`로 등록한 이름을 쓸 수 있다. 등록하지 않은 이름은 `OPTION_INVALID`다. HTML과 JSON의 글자를 코드로 실행하지 않는다. JSON 설정에는 `version: 1`을 둔다.

## 자주 막히는 것

### 페이지의 CSS

표는 그림자 DOM을 쓰지 않는다. 테마를 바꾸기 쉬운 대신 페이지의 태그 선택자가 표 안에도 닿는다. 앱의 규칙은 클래스로 걸거나 표를 뺀다.

```css
button:not(.omgr-root *) { min-height: 48px; }
```

### 보안 정책(CSP)

엔진이 WebAssembly라 `script-src`에 `'wasm-unsafe-eval'`이 있어야 한다. 아래는 같은 출처에서 배포할 때 표를 만들고 CSV를 내보내는 데 쓰는 예시다. 자료를 다른 출처에서 받으면 `connect-src`에 더한다.

```
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'
```

이 정책은 인라인 스크립트, `eval`과 다른 출처를 막는다. 표는 `eval`과 `new Function`을 쓰지 않는다. 정책이 엔진을 막으면 `createGrid`가 `ENGINE_FAILED`로 거절된다. 엔진 파일을 받지 못하면 `NETWORK_ERROR`다. 원래 오류는 `cause`에 있다. 차트를 그림으로 받으려면 `img-src`에 `blob:`도 필요하다.

### 서버 렌더링

`omgr`, `omgr/charts`와 `omgr/devtools`는 서버에서 가져와도 멈추지 않는다. 표를 만드는 일은 브라우저에서만 된다. 서버에서 부르는 코드에 엔진을 싣지 않으려면 브라우저에서만 실행되는 곳에서 가져온다.

```js
const { createGrid } = await import("omgr");
```

### 옵션이 틀렸을 때

틀린 옵션은 `OPTION_INVALID`로 거절하고 오류의 `path`에 `columns[1].key`처럼 자리를 적는다. 표를 만들지 않고 옵션만 확인하려면 [개발 도구](devtools.md)의 `checkOptions`를 쓴다.
