# 모양과 언어

[안내서 목차](README.md)

테마, 행 높이, 언어와 지역, 불러오는 표시, 휴대폰 화면과 접근성을 다룬다.

## 화면 설정

| 옵션 | 기본값 | 설명 |
|---|---|---|
| `theme` | `"omgr-light"` | [테마](#테마)의 이름 |
| `density` | `"standard"` | `"extraCompact"` 24, `"compact"` 30, `"standard"` 38, `"comfortable"` 46, `"large"` 54 또는 px 숫자 |
| `rowSizing` | `"auto"` | `"auto"`는 줄을 바꿔 행을 늘린다. `"fixed"`는 한 줄만 보이고 나머지를 줄임표로 표시한다. |
| `height` | `"auto"` | `"auto"`는 행 수만큼, 숫자는 px, `"parent"`는 상위 영역에 맞춘다. 높이가 정해지면 머리글을 남기고 표 안에서 스크롤한다. |
| `formats` | `[]` | 조건부 서식 |
| `settings` | `{}` | 사용자에게 여는 설정. `{ columns: true, density: ["compact", "standard", "comfortable"], rowHeight: null, theme: [], formats: true }`. `rowHeight`는 `{ min, max }`다. `false`면 설정 단추를 없앤다. [설정 창의 열 목록](#설정-창의-열-목록) |
| `locale` | `"ko"` | 열, 묶음, 필터와 선택 값의 이름에 `{ ko, en }`을 쓸 수 있다. |

- 메서드: `setTheme`, `setDensity`, `setLocale(locale, { messages })`, `setFormats`, `getFormats`, `moveColumn(key, { before | after })`, `setColumnHidden`, `setColumnWidth`, `fitColumns(keys?)`, `setGroupCollapsed`, `resetLayout`, `openSettings`.
- `getState()`의 `layout`에 `{ columns, density, theme, formats }`가 들어 있고 `initialState`로 되돌리면 함께 복원한다. `storage`를 켜면 사용자와 메뉴별로 기억한다. `initialState`, 기억한 값, 옵션 순으로 쓴다. `initialState`의 테마와 행 높이는 올바른 값이면 그대로 쓰고, 기억한 값은 `settings`로 연 선택지만 되살린다. 볼 수 없는 열의 키, 너비와 서식 조건은 상태와 저장소에 담지 않는다. 옵션에 있던 서식은 이름만 남겨 권한이 돌아오면 되찾는다.
- 이벤트 `beforeLayout`과 `layout`에 `{ kind: "move" | "hide" | "width" | "group" | "density" | "theme" | "formats" | "reset", key? }`를 담는다. 확인을 기다리는 너비는 미리 보여 주되, 다른 배치를 바꾸거나 볼 수 있는 열이 바뀌면 되돌린다.

### 설정 창의 열 목록

`settings.columns`에 객체를 주면 열마다 보일 항목을 고른다. 적지 않은 것은 켠 것이다.

```js
settings: { pins: false, columns: { visibility: true, width: false, order: false } }   // 열 보이기만
```

여기서 끈 것은 설정 창에서만 빠진다. 머리글을 끌어 너비와 순서를 바꾸는 일은 열의 `resizable`, `movable`이 정한다. `movable: false`인 열에는 순서 단추를 그리지 않는다. `columns: false`면 목록과 함께 머리글 메뉴의 숨기기, 맞추기도 없앤다.

`height`에는 `"fill"`(창 아래까지)도 쓴다. 자세한 내용은 [화면 구성](layout.md#크기와-최대화)에 있다.

## 테마

내장 테마는 아래와 같다. 저마다 `-dark`를 붙인 어두운 쌍이 있다. `omgr-light`의 어두운 쌍은 `omgr-dark`다.

| 이름 | 모습 |
|---|---|
| `omgr-light` | 기본 |
| `minimal` | 구분선을 줄인 화면 |
| `enterprise` | 한 화면에 많은 행. 행 높이는 `compact`로 시작한다. |
| `spreadsheet` | 칸마다 선이 있고 촘촘하다. `compact`로 시작한다. |
| `modern` | 둥글고 넉넉하다. `comfortable`로 시작한다. |

`"system"`은 운영체제의 밝기를, `"inherit"`는 상위 화면을 따른다. `"unstyled"`는 꾸밈을 뺀다.

```ts
registerTheme("our-dark", { extends: "omgr-dark", mode: "dark", variables: { "--omgr-accent": "#7aa2ff" } })
```

- `variables`에는 `--omgr-`로 시작하는 이름만 쓴다. `url(`, `;`, `}`가 든 값은 받지 않는다. 없는 부모와 순환은 `OPTION_INVALID`로 거절하고 앞선 테마를 유지한다. `loadTheme(url)`은 같은 형식의 JSON을 등록한다.
- `npm run themes`는 `http://127.0.0.1:4190/`에서 편집 도구를 연다. 라이트와 다크를 나란히 보며 색, 글꼴, 간격과 크기를 바꾸고 명암비를 바로 확인한다. 이 컴퓨터에서만 열린다.
- 도구에서 내보낸 CSS는 클래스로 붙이고 JSON은 `registerTheme`에 넘긴다. JSON은 라이트와 다크 두 파일이며 다시 열어 고칠 수 있다.

### 테마 변수와 문구 키

색과 크기는 `.omgr-root`에 CSS 변수로, 문구는 `messages` 옵션으로 바꾼다.

| 변수 | 바꾸는 것 |
|---|---|
| `--omgr-accent` | 강조색 |
| `--omgr-head`, `--omgr-head-text` | 머리글의 배경과 글자색 |
| `--omgr-background`, `--omgr-surface` | 바탕과 창의 표면 |
| `--omgr-border` | 테두리 |
| `--omgr-dim-color`, `--omgr-dim-opacity` | 불러오는 동안 덮는 막의 색과 짙기 |

| 문구 키 | 기본 문구 |
|---|---|
| `searchPlaceholder` | 검색어 입력 |
| `command.saveChanges` | 저장 |
| `status.empty` | 아직 등록된 자료가 없습니다. |
| `status.noMatch` | 조건에 맞는 결과가 없습니다. |

전체는 설치한 판의 `omgr.css` 첫머리와 `messages*.js`에 있다.

## 꾸밈 변수

`.omgr-root`에 정한 CSS 변수를 영역별로 바꾼다. 우선순위가 가장 낮아 클래스 하나로 덮어쓸 수 있다.

| 영역 | 대표 변수 |
|---|---|
| 색상 | `--omgr-text`, `--omgr-muted`, `--omgr-background`, `--omgr-accent`, `--omgr-tone-{이름}-{bg\|text}` |
| 글꼴 | `--omgr-font`, `--omgr-font-size`, `--omgr-font-weight`, `--omgr-line-height` |
| 셀과 머리글 | `--omgr-cell-x`, `--omgr-cell-align`, `--omgr-head`, `--omgr-head-text`, `--omgr-head-weight` |
| 행 | `--omgr-stripe`, `--omgr-hover`, `--omgr-selected`, `--omgr-cell-selected` |
| 테두리 | `--omgr-border`, `--omgr-border-width`, `--omgr-border-style`, `--omgr-column-border`, `--omgr-radius` |
| 아이콘과 페이지 이동 | `--omgr-icon`, `--omgr-icon-size`, `--omgr-pager-size`, `--omgr-pager-gap`, `--omgr-pager-align` |
| 입력, 단추와 스크롤 막대 | `--omgr-control-height`, `--omgr-control`, `--omgr-control-border`, `--omgr-gap`, `--omgr-scrollbar-width` |

행 높이는 `density`로 바꾼다. 표가 `--omgr-row-height`를 직접 정하므로 CSS로는 바꾸지 않는다.

## 언어와 지역

```ts
registerLocale("ja", { extends: "en", messages: { reset: "リセット" }, name: "日本語" })
region: { timeZone: "Asia/Seoul", number: "ko-KR", currency: "KRW" }
```

- 내장 언어는 한국어(`ko`, 기본)와 영어(`en`)다. 다른 언어의 문구는 `registerLocale`이나 `messages`로 넘긴다.
- 문구는 `messages` 옵션, 고른 언어팩, 그 언어팩의 부모, 한국어 순으로 찾는다.
- `en-US`, `th-TH`처럼 지역이 붙은 태그는 등록하지 않아도 `en`, `th`의 문구를 쓴다. 숫자와 날짜는 받은 태그 그대로 표시한다. 지역을 빼도 등록한 언어가 없으면 `OPTION_INVALID`다.
- 모르는 문구 키는 건너뛴다. 판이 바뀌어 키가 없어져도 표는 그대로 뜬다. 개발 도구의 `checkOptions`가 그런 키를 알려 준다.
- 열, 묶음, 필터와 선택 값의 이름에는 `{ ko: "수량", en: "Quantity" }`를 쓸 수 있다.
- `setLocale()`과 `setRegion(region)`은 조건과 선택을 남긴 채 바꾼다.

### 오른쪽에서 왼쪽으로 쓰는 언어

`direction`은 `"auto"`(기본), `"ltr"`, `"rtl"`이다. `auto`는 `locale`이 아랍어나 히브리어처럼 오른쪽에서 시작하는 언어면 `rtl`이고, 아니면 페이지의 방향을 이어받는다. 열의 `align`과 `pin`의 `left`, `right`는 줄의 시작과 끝으로 읽는다.

## 불러오는 표시

자료를 기다리는 자리는 비워 두지 않는다. 기다리는 영역만 반투명 막으로 덮고 가운데에 스피너를 돌린다. 화면 전체를 불러올 때는 전체를 덮는다.

| 기다리는 것 | 덮는 곳 |
|---|---|
| 엔진 내려받기, 첫 조회 | 표가 놓일 자리. 행이 없어도 240px 이상을 잡는다 |
| 정렬, 검색, 쪽 이동 같은 다시 조회 | 머리글과 행. 보던 행은 막 뒤에 남는다 |
| 긴 목록에서 아직 받지 않은 곳으로 옮겨 감 | 표. 스크롤은 막지 않는다. 일부만 비었으면 빈자리의 첫 줄에 작은 스피너를 둔다 |
| 펼친 상세, 상세 패널 | 그 상세의 자리 |
| 차트, 피벗 계산 | 그림의 자리, 결과의 자리 |
| 보기, 작업, 가져오기, 인쇄 창 | 창의 내용 |
| 앱의 화면 전환 | `showLoading()`으로 화면 전체 |

- 앞선 내용이 있으면 120ms가 지난 뒤에 덮는다. 금방 온 답에서 화면이 깜빡이지 않게 한다. 비어 있던 자리는 바로 덮는다.
- 서버가 알린 변경을 뒤에서 받는 조용한 재조회는 덮지 않는다. 보거나 입력하던 것을 막지 않는다.
- 움직임 줄이기를 켠 기기나 `motion: "none"`인 표에서는 돌지 않고 멈춘 채 보인다.
- 막 뒤로 앞의 내용이 비치도록, 앱의 화면을 바꿀 때도 보던 것을 먼저 비우지 말고 답이 온 뒤에 바꾼다.

```js
const finish = showLoading({ text: "주문을 불러오는 중입니다." });
try {
  await openOrder();
} finally {
  finish();
}
```

`target`에 요소를 주면 그 요소만 덮는다. 덮는 동안 뒤의 것은 누르거나 Tab으로 들어갈 수 없고, 걷으면 초점을 돌려준다. 다른 방식은 `loading: { initial, refresh }`로 고른다. `"skeleton"`, `"progress"`, `"bar"`, `"keep"`이나 요소를 돌려주는 함수를 쓴다.

막의 기준 색과 짙기, 스피너는 세 곳에서 정한다. 앞의 것이 먼저다.

| 정하는 곳 | 쓰임 |
|---|---|
| 표의 `loading: { spinner, dimColor, dimOpacity }`, `showLoading({ … })` | 그 표나 그때만 |
| `setLoadingStyle({ spinner, dimColor, dimOpacity })` | 앱 전체. 떠 있는 막에도 바로 반영한다 |
| 테마의 `--omgr-dim-color`, `--omgr-dim-opacity`, `--omgr-dim-disc`(스피너의 둥근 바탕), `--omgr-loading`(스피너의 색) | 테마마다. 테마 편집 도구에서 고른다 |

`spinner`는 `"ring"`(고리, 기본), `"dots"`(점), `"bars"`(막대), `"pulse"`(번지는 원)이다. 요소를 돌려주는 함수를 주면 회사의 로고 같은 것도 쓸 수 있다. 함수는 막 위의 스피너에만 쓰고, 펼친 상세나 차트처럼 작은 자리에는 고리가 돈다. 화면을 열 때 엔진보다 먼저 보이는 막은 `<html data-omgr-spinner="dots">`처럼 적어 맞춘다.

다른 시스템에서 쓰던 스피너는 그쪽 문서의 HTML과 CSS를 그대로 옮긴다.

```js
setLoadingStyle({
  spinner: {
    html: '<div class="spinner-border"></div>',
    css: `.spinner-border { width: 2.5rem; height: 2.5rem; box-sizing: border-box; border: 0.3em solid currentColor;
      border-right-color: transparent; border-radius: 50%; animation: turn 0.75s linear infinite; }
      @keyframes turn { to { transform: rotate(360deg); } }`,
  },
});
```

- `css`는 스피너 안에서만 쓰인다. 같은 이름의 클래스나 `body`에 적은 규칙이 페이지에 닿지 않고, `:root`에 적은 변수도 안에서만 통한다.
- `css`를 적지 않으면 페이지에 이미 불러온 클래스를 쓴다. 앱이 쓰는 CSS 프레임워크의 스피너라면 `{ html: '<div class="spinner-border"></div>' }`로 충분하다.
- 색을 `currentColor`로 적은 것은 표의 `--omgr-loading`을 따른다.
- 그리는 데 쓰는 요소(`div`, `span`, `i`, `img`, `svg` 등)만 남긴다. 스크립트, 이벤트 속성과 다른 문서를 여는 요소는 뺀다. 남는 것이 없으면 고리가 돈다. 그림의 주소와 CSS의 `url()`은 막지 않으므로, 사용자가 적은 값을 다른 사용자에게 그대로 쓰지 않는다.
- 태그 이름이 있는 웹 컴포넌트(`<my-spinner>`)는 함수로 준다. `spinner: () => document.createElement("my-spinner")`
- 움직임을 줄인 기기와 `motion: "none"`에서는 멈춘 고리를 대신 보인다.
- `style-src 'self'`인 보안 정책에서도 `css`는 적용된다. HTML의 `style` 속성은 적용되지 않으므로 `css`로 옮긴다.

[화면 구성 예제](../examples/orders/web/workspace.html)의 «불러오는 표시»에서 «직접 넣기…»를 고르면 붙여 넣어 바로 볼 수 있다.

## 빈 화면과 오류의 안내

`states`로 상황마다 아이콘, 제목, 설명과 단추를 바꾼다. 상황은 `empty`, `noMatch`, `denied`, `serverError`, `offline`, `needsInput`이다.

```js
states: {
  empty: { title: "아직 주문이 없습니다", action: { label: "주문 등록", run: () => openForm() } },
},
```

## 움직임

`motion: "auto" | "none"`(기본 `"auto"`). 정렬한 행과 옮긴 열의 이동, 나타나고 사라지는 행, 바뀐 값의 강조, 메뉴와 패널의 열고 닫기, 불러오는 표시에 쓴다. 위치와 투명도만 바꾸고 배치를 다시 계산하지 않는다. 끄거나 줄여도 마지막 순서, 초점과 선택은 같다. 200ms를 넘지 않는다. 운영체제에서 움직임을 줄였거나 한 번에 60행 넘게 바뀌면 바로 바꾼다.

## 휴대폰

```js
cards: { below: 600, title: "item", badge: "status", fields: 4 }
```

| 옵션이나 메서드 | 내용 |
|---|---|
| `cards` | `true`나 객체. `mode`는 `"auto"`(기본), `"card"`, `"table"`이다. 켜면 도구 막대에 전환 단추가 있다. |
| `editing.sheet` | 화면을 채우는 편집 창. 기본은 좁은 화면을 손가락으로 쓸 때다. |

카드에서는 검색, 정렬, 고르기, 편집, 상세 열기와 묶은 제목이 된다. 셀 범위, 열 너비, 고정과 채우기는 표로 바꿔서 한다.

- 카드로 볼지는 창이 아니라 표의 너비로 정한다.
- 카드로 바꿔도 고른 행, 현재 행과 저장하지 않은 값은 그대로다.
- 편집 창은 «앞 칸», «다음 칸»으로 옮긴다.

## 접근성

WCAG 2.2의 A와 AA를 기준으로 삼았다. 자동 도구가 찾는 항목과 키보드로만 쓰기, 고대비 색, 400% 확대, 움직임 줄이기를 점검했다. 준수를 보증한다는 뜻은 아니다. 확인하지 못한 것은 [지원 환경과 제한](support.md)에 있다.

표 안에서 `Tab`은 다음 셀로 간다. 표 밖으로는 `Escape`를 누른 뒤 `Tab`으로 나간다. 화면 낭독기에는 표의 설명으로, 화면에는 도움말로 알린다.
