# 프레임워크 연결

[안내서 목차](README.md)

React, Vue, Svelte와 Angular에서 쓰는 방법이다. 네 라이브러리는 패키지에 들어 있지 않고 앱이 설치한 것을 쓴다. 표만 쓰는 앱은 연결 코드를 내려받지 않는다. 같은 표를 다섯 가지로 만든 예제가 `examples/frameworks`와 `examples/angular`에 있다.

| 가져오는 곳 | 필요한 판 |
|---|---|
| `omgr/react` | React 18 이상 |
| `omgr/vue` | Vue 3.3 이상 |
| `omgr/svelte` | Svelte 5 이상 |
| `omgr/angular` | Angular 20 이상 |

어디에서나 꾸밈은 `import "omgr/omgr.css"`로 한 번 불러온다.

## React

```jsx
import { OmgrGrid } from "omgr/react";
<OmgrGrid rowKey="key" rows={rows} columns={[{ key: "owner", title: "담당", cell: { component: Owner } }]} onSelect={…} ref={grid} />
```

## Vue

```vue
<OmgrGrid row-key="key" :rows="rows" :columns="columns" @select="…" ref="grid" />
```

`rows`를 제자리에서 고쳐도 듣는다. 큰 자료는 `shallowRef`로 주고 배열을 바꾼다.

## Svelte와 Angular

```svelte
<script>
  import { OmgrGrid } from "omgr/svelte";
  let grid = $state(null);
</script>
<OmgrGrid bind:grid label="주문" {rows} rowKey="id" {columns} onSelect={({ count }) => (picked = count)} />
```

```ts
import { injectGrid } from "omgr/angular";

export class Orders {
  readonly host = viewChild<ElementRef<HTMLElement>>("host");
  readonly grid = injectGrid(this.host, () => ({ label: "주문", rows: this.rows(), rowKey: "id", columns }));
}
```

Angular는 컴포넌트가 아니라 함수로 연결한다. 이 패키지를 Angular 컴파일러로 따로 묶지 않아도 되어 앱의 Angular 판과 부딪히지 않는다.

## 함께 지키는 규칙

- 표의 옵션을 속성으로, 이벤트를 `onSelect`와 `@select`처럼 받는다. `rows`만 바뀌면 자료만 바꾸고, 함수만 새로 만들어졌으면 표를 다시 세우지 않고 새 함수를 부른다. `plugins`와 `initialState`는 처음 값만 쓴다.
- 셀에 컴포넌트를 그리려면 `cell: { component }`로 적는다. 컴포넌트는 `{ value, row, column, options }`를 받고 바깥의 Context와 provide를 그대로 쓴다.
- `ref`로 표의 메서드를 부른다. React에서는 표가 준비되기 전에 `null`이고, Vue에서는 메서드가 아무 일도 하지 않는다. 준비되면 `onReady`와 `@ready`를 부른다.
- 옵션이 틀리면 `onError`와 `@error`로 알린다. 받는 곳이 없으면 던져서 Error Boundary나 Vue의 오류 처리기가 받게 한다.

## 옵션 바꾸기

프레임워크 없이 쓸 때는 `setOptions`로 바꾼다.

```ts
await grid.setOptions({ columns, density: "compact" })
```

- 적은 옵션만 바꾼다. 조건, 선택, 배치, 보던 자리, 현재 셀, 저장하지 않은 변경과 실행 취소 이력이 남는다. 펼친 상세와 열어 둔 창은 닫힌다. 잘못된 옵션이면 거부하고 앞선 표를 그대로 둔다.
- 저장하는 중이면 답을 받은 뒤에 바꾼다. `loadRows`와 `loadPage`는 다시 부른다.
- 사용자가 바꾼 열의 너비, 순서, 숨김과 고정은 남긴다. 앱이 그 열의 값을 바꿨으면 앱의 값을 쓴다.
- `rows`를 주지 않으면 표가 가진 자료를 그대로 쓴다. 이미 가린 값은 `mask`를 풀어도 돌아오지 않으므로 `rows`도 함께 준다.
