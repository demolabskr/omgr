# 화면 구성과 보기 저장

[안내서 목차](README.md)

툴바, 옆 패널, 표의 크기와 메뉴를 고르고, 사용자가 만든 화면을 보기로 저장해 함께 쓰는 방법이다.

## 화면 구성 고르기

```ts
layout: "management"
layout: { preset: "list", title: "주문", description: "오늘 접수한 주문", areas: { chips: false, pager: "top" } }
```

| 구성 | 제목 | 검색 | 툴바 | 적용 조건 | 건수 | 쪽 이동 | 상태 표시줄 | 패널 |
|---|---|---|---|---|---|---|---|---|
| `simple` | | | | | | 둘 이상일 때 | | |
| `list`(기본) | 있으면 | 있음 | 있음 | 있음 | 위 | 아래 | | |
| `management` | 있으면 | 있음 | 있음 | 있음 | 아래 | 아래 | 있음 | `detail`, `columns` |
| `spreadsheet` | | | 있음 | | 아래 | 아래 | 있음 | |
| `analytics` | 있으면 | 있음 | 있음 | 있음 | 위 | 아래 | | `columns` |
| `dashboard` | 있으면 | | | 있음 | 위 | 둘 이상일 때 | | |
| `compact` | | 있음 | 더보기 하나 | | 아래 | 아래 | 있음 | |
| `custom` | | `areas`에 적은 것만 | | | | | | |

- 영역 이름은 `title`, `search`, `toolbar`, `chips`, `count`, `pager`, `status`다. 값은 `true`, `false`이고 `toolbar`, `count`, `pager`에는 `"top"`이나 `"bottom"`도 쓴다. 숨긴 영역은 자리를 차지하지 않는다.
- 권한 없음, 오류와 자료 없음의 안내, 고정 안내와 선택한 행 수는 어떤 구성에서도 보인다.
- 구성은 조작 방식, 테마와 밀도를 바꾸지 않는다.
- 상태 표시줄은 건수, 고른 행과 셀의 수, 마지막으로 조회한 시각을 보인다.
- 메서드 `setLayout(layout)`은 자료, 선택과 보던 자리를 두고 배치만 바꾼다.

## 툴바

```ts
toolbar: {
  items: ["views", "|", { command: "approve", show: "both" }, { menu: "더 하기", icon: "more", items: ["copyWithTitles", "help"] },
          { align: "end", command: "settings" }, { align: "end", command: "export" }],
  show: "text",      // "icon" | "text" | "both"
}
```

- 기본값은 `settings`, `export`이다. `views`를 연결하면 맨 앞에 더한다.
- `align`은 `"start"`, `"center"`, `"end"`다. 빼면 앞 항목을 따르고 처음은 `"end"`다. `"|"`는 구분선이다. 양 끝과 잇따른 구분선은 그리지 않는다.
- `{ render: (context) => Node | string }`로 직접 만든 요소를 넣는다. 표를 떼거나 언어를 바꾸면 `context.signal`이 끊긴다.
- 폭이 모자라면 뒤의 항목부터 «더보기» 메뉴로 옮긴다. 순서와 사용 가능 여부는 그대로다. 직접 만든 요소는 옮기지 않는다.
- 아이콘만 보이는 단추에는 이름이 도움말과 화면 낭독기에 남는다.

`icons: { [이름]: string | (() => Node) }`로 아이콘을 바꾼다. 글자는 텍스트로만 넣는다.

## 명령

툴바, 우클릭 메뉴, 단축키와 `runCommand()`는 같은 명령을 실행한다. 권한 검사와 실행 전 확인도 같다.

| 이름 | 동작 | 있어야 하는 것 |
|---|---|---|
| `refresh`, `focusSearch`, `resetQuery` | 새로 고침, 검색 칸으로 이동, 조건 초기화 | |
| `conditions` | 상세 조건 | 조건을 걸 수 있는 열 |
| `settings`, `views`, `help` | 표 설정, 저장한 보기, 단축키 도움말 | `settings`, `views` |
| `export`, `import`, `print` | 내보내기, 가져오기, 인쇄 | `exporting`이나 내보내기 연결 함수, `importing`, `printing` |
| `copy`, `copyWithTitles` | 고른 셀 복사, 제목을 포함한 복사 | 복사 권한 |
| `maximize`, `fullscreen` | 페이지 안에서 최대화, 브라우저 전체 화면 | |
| `sortAscending`, `sortDescending`, `clearSort` | 열 정렬 | 정렬할 수 있는 열 |
| `filterByValue` | 이 값과 같은 것만 보기 | 조건을 걸 수 있는 열 |
| `pinColumnLeft`, `pinColumnRight`, `unpinColumn` | 열 고정 | `settings.pins` |
| `hideColumn`, `fitColumn`, `resetColumn` | 숨기기, 내용에 맞추기, 이 열만 처음 설정으로 | `settings.columns` |
| `pinRowTop`, `pinRowBottom`, `unpinRow` | 행 고정 | `settings.pins` |
| `openDetail`, `copyLink`, `toggleRow` | 상세 열기, 주소 복사, 선택 | 상세, 상세 주소와 복사 권한 |

셀을 옮기고 범위를 고르는 명령은 [자료 연결과 조회](data.md#셀-이동-명령)에 있다. 편집, 계층, 인쇄처럼 기능에 딸린 명령은 그 안내서에 있다.

```ts
commands: {
  approve: {
    label: "승인", icon: "check",
    enabled: ({ keys }) => keys.length === 1,
    run: ({ keys, key, column }) => approve(keys),
  },
}
```

`run`과 `enabled`가 받는 값은 `{ source, keys, all, key, column }`이다. `keys`는 고른 행, `key`와 `column`은 메뉴를 연 자리다. 검색 결과 전체를 골랐으면 `all`이 참이고 `keys`는 비어 있다. `enabled`가 던지면 쓸 수 없는 것으로 본다. 같은 명령이 끝나기 전에는 다시 실행하지 않는다. 기본 명령과 같은 이름은 쓸 수 없다.

메서드 `runCommand(name, { key, column })`는 실행했으면 `true`다. 연결하지 않았거나 쓸 수 없으면 `false`다. 확인을 기다려도 `false`다.

## 사이드 패널

```ts
panel: {
  items: ["detail", "columns", "conditions", "views", { id: "note", title: "메모", render: ({ keys, signal }) => node }],
  side: "right", width: 320, open: "detail", mode: "push",
}
renderDetail: ({ key, row }, { signal }) => Node | string | Promise<Node | string>
```

- 패널 끝의 탭으로 연다. 같은 탭을 다시 누르면 접힌다. 사용자는 폭을 끌거나 화살표 키로 바꾸고 좌우를 옮긴다. 폭은 240px부터 표의 절반까지다.
- `mode: "push"`는 표를 줄여 자리를 내고 `"over"`는 위에 겹친다. 표가 900px보다 좁으면 언제나 겹친다.
- 아직 셀을 고르지 않았으면 `detail`은 행을 누르라고 안내하고, `sortAscending`처럼 자리가 있어야 하는 명령은 흐리게 둔다.
- `detail`은 마지막으로 누른 행이나 현재 셀의 행을 보인다. 다른 행으로 옮기면 앞선 요청을 끊는다. `renderDetail`이 없으면 볼 수 있는 열의 이름과 값을 보인다. 여러 행을 골라도 마지막 행 하나다.
- `panel`에 `columns`나 `conditions`가 있으면 `settings`와 `conditions` 명령이 그 탭을 연다.
- 상세 패널의 값도 표의 값처럼 복사 권한과 `beforeCopy`를 거친다. 권한이 바뀌면 내용과 진행 중인 요청을 바로 버린다.
- 열림, 폭과 좌우는 `storage`가 있으면 기억한다. 메서드는 `openPanel(id)`, `closePanel()`이다.

## 크기와 최대화

| 옵션 | 설명 |
|---|---|
| `height: "fill"` | 표 위쪽부터 창 아래까지. `bottomGap`(기본 16px)만큼 띄운다. |
| `minHeight`, `maxHeight` | 표 영역의 한계(px). `height: "auto"`에 `maxHeight`를 주면 그보다 길 때 표 안에서 스크롤한다. |
| `resizableHeight` | 아래쪽 경계를 끌거나 화살표 키로 높이를 바꾼다. `storage`가 있으면 기억하고 두 번 누르면 처음 높이로 돌아간다. |

- `maximize`는 표를 페이지 위에 창 크기로 펼친다. 뒤의 내용은 스크롤되지 않고 Tab도 표 안에서 돈다. `fullscreen`은 브라우저의 전체 화면이다. 브라우저가 거절하면 최대화로 바꾸고 알린다. 끝내면 초점, 보던 행과 페이지의 위치로 돌아간다.
- `createSplit(container, { direction, ratio, min, on })`은 자식 둘 사이에 끌 수 있는 경계를 만든다. 화살표 키로도 옮기고, 두 번 누르면 처음 비율로 돌아간다. `{ ratio, setRatio(), destroy() }`를 돌려준다.

## 보기 저장과 공유

```ts
views: {
  store: "local" | ViewStore,
  save: { widths: true, visibility: true, pins: true, sort: true, query: true, pageSize: true, density: true, groups: true },
  scopes: ["private", "group", "public", "common"],
  groups: [{ value: "team-a", label: "가상 1팀" }],
}

interface ViewStore {
  list(context): Promise<{ views: ViewInfo[]; defaultId: string | null }>;
  read({ id }, context): Promise<{ view: ViewInfo; settings: ViewSettings; blocked?: boolean }>;
  save({ id, name, scope, groups, settings }, context): Promise<ViewInfo>;   // 새 보기면 id가 null
  remove({ id }, context): Promise<void>;
  setDefault({ id }, context): Promise<void>;                                // 지정을 풀면 id가 null
}
interface ViewInfo { id: string; name: string; scope: "private" | "group" | "public" | "common"; groups?: string[]; owner?: string; editable: boolean }
```

- `"local"`은 `storage`가 있어야 하고 `"private"`만 쓴다. 공유하려면 서버의 저장 함수를 연결한다. 서버에 저장하지 못해도 이 기기에 대신 저장하지 않는다.
- `save`에서 끈 항목은 저장할 때 빼고, 전에 저장한 값도 읽지 않는다. `widths`는 너비와 순서다. 조건, 정렬과 고정한 행의 키는 자료의 값을 담을 수 있으므로 공유하는 보기에는 고정한 행의 키를 넣지 않는다.
- 처음 열 때는 `initialState`, 개인이 정한 기본 보기, 서버가 `defaultId`로 준 공통 기본값, 기기에 기억한 설정, 옵션 순으로 쓴다. 보기 목록을 받지 못하면 뒤의 것으로 열고 알린다.
- 보기를 적용하면 첫 쪽에서 새로 조회하고 선택을 푼다. 없어진 열은 건너뛰고 새 열은 옵션의 값으로 둔다.
- 보기를 적용하면 `beforeView`, `beforeQuery`, `beforeLayout`에 차례로 묻는다. 뒤의 둘은 `kind: "view"`다. 하나라도 거절하면 아무것도 바꾸지 않고 `applyView()`가 거짓으로 끝난다.
- 서버는 받는 사람이 볼 수 없는 열의 이름과 조건값을 빼고 보낸다. 조건을 뺐으면 `blocked: true`로 알린다. 표는 조회를 멈추고, 정렬이나 표시 개수를 바꿔도 조건을 다시 고를 때까지 조회하지 않는다. 모르는 판이거나 조건을 읽을 수 없는 보기는 `RESPONSE_INVALID`로 거절한다.
- 목록은 보기 창을 열 때마다 다시 받는다. 저장을 보낸 뒤에 바꾼 것은 «바뀜»으로 남는다.
- 표의 조회 권한을 잃으면 목록과 이름을 화면에서 지운다. 저장소가 `ACCESS_DENIED`로 답하면 그 보기만 목록에서 뺀다.
- 이름은 60자까지다. 같은 범위에 같은 이름이 있으면 알리고 저장하지 않는다. 고치는 사이 원본이 바뀌었으면 저장 함수가 `CONFLICT`로 답하고, 사용자는 덮어쓰거나 새 이름으로 저장한다.
- 메서드: `getViews()`, `applyView(id)`, `saveView({ name, scope, groups })`, `resetColumn(key)`, `resetColumns()`, `resetQuery()`, `resetAll()`. 이벤트: `beforeView`와 `view`(`{ kind: "apply" | "save" | "remove" | "default", id }`).

## 우클릭 메뉴와 터치

```ts
contextMenu: false
contextMenu: ({ area, key, column, defaults }) => [...defaults, "|", "approve", { label: "보내기", icon: "send", items: ["export"] }]
```

- `area`는 `"cell"`, `"head"`, `"empty"`다. `defaults`는 그 자리의 기본 항목이다. 항목은 툴바와 같은 형식이고 하위 메뉴는 한 단계다.
- Shift+F10과 메뉴 키로 현재 셀에서 연다. 터치 화면에서는 500ms 동안 누르면 열린다. 그 전에 10px 넘게 움직이면 스크롤이다.
- 터치로 셀을 누르면 고르고, 고른 셀의 모서리에 생긴 손잡이를 끌어 범위를 넓힌다. 머리글의 경계는 닿는 자리를 넓힌다. 화면을 돌려도 고른 범위와 보던 행이 남는다.

## 조작 방식과 단축키

| `interaction` | 동작 |
|---|---|
| `standard`(기본) | 행을 누르면 `rowClick`을 따른다. |
| `spreadsheet` | 한 번 누르면 셀만 고르고 두 번 누르면 `rowClick`을 실행한다. Enter는 아래로 간다. |
| `readonly` | 탐색, 검색과 허용된 복사만 한다. `commands`의 명령과 메뉴에 직접 넣은 `run`은 `readonly: true`인 것만 쓸 수 있다. 열 배치, 고정과 보기는 자료를 바꾸지 않으므로 그대로 쓴다. |
| `data-entry` | Tab과 Enter로 다음 셀, 줄 끝에서 다음 행의 처음으로 간다. |
| `custom` | 기본 키가 없다. `keys`에 적은 것만 쓴다. |

- `keys`는 프리셋 위에 적용하고, `settings.keys: true`나 바꿀 수 있는 명령의 목록을 주면 사용자가 그 위에 바꾼다. 값에는 `commands`의 이름도 쓴다.
- 도움말(`help`, 기본 `Mod+/`)은 지금 쓰는 키를 묶음별로 보인다. 같은 창에서 키를 누르는 대로 바꾸고 하나씩 또는 모두 되돌린다. 브라우저가 먼저 쓰는 키는 안내한다.
- 사용자가 바꾼 키는 `storage`가 있으면 기억한다. 권한은 언제나 키보다 우선한다.

## 화면에서 이렇게 동작한다

- 쓸 수 없는 명령은 툴바에서 흐리게 두고, 연결하지 않은 명령은 보이지 않는다.
- 우클릭 메뉴에는 누른 자리에서 할 수 있는 일만 담는다.
- 고른 범위나 고른 행의 안쪽을 우클릭하면 선택을 지키고, 바깥이면 그 셀로 옮긴다.
- 입력 칸과 링크, 글자를 끌어 고른 곳에서는 브라우저 메뉴를 그대로 연다. Shift를 누르고 우클릭해도 그렇다.
- 보기를 고르면 바로 적용하고, 그 뒤에 바꾼 것은 저장하기 전까지 이름 옆에 «바뀜»으로 알린다.
- 남이 만든 보기에는 «내 보기로 저장»만 보인다.
- 보기의 조건에 지금 볼 수 없는 열이 있으면 조회를 멈추고 조건을 다시 고르게 한다. 열 이름과 값은 보이지 않는다.
- 저장하지 못하면 화면을 그대로 두고 다시 시도하게 한다.
- 모든 개인 설정의 초기화만 한 번 더 묻는다. 저장한 보기는 지우지 않는다.
- 패널은 화면이 900px보다 좁으면 표를 밀지 않고 위에 겹친다.
- Esc는 열린 메뉴, 패널 안의 창, 최대화 순으로 하나씩 닫는다.
- `simple` 구성에서도 쪽이 둘 이상이면 쪽 이동을 보인다.
- 사용자가 바꾼 단축키가 다른 명령과 겹치면 두 이름을 보여 주고 저장하지 않는다.
