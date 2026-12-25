# 열과 셀 모양

[안내서 목차](README.md)

열의 너비와 묶음, 셀을 그리는 방법, 조건부 서식을 다룬다.

## 열

| 열 옵션 | 기본값 | 설명 |
|---|---|---|
| `width` | 내용에 맞춤 | 고정 너비(px) |
| `flex` | 없음 | 남은 폭을 나누는 비율. `width`와 함께 쓸 수 없다. |
| `minWidth`, `maxWidth` | `48`, 없음 | 한계(px) |
| `resizable`, `movable`, `hideable` | `true` | 사용자가 너비, 순서, 표시를 바꿀 수 있는지 |
| `hidden` | `false` | 처음에 숨긴다. `hideable: false`와 함께 쓸 수 없다. |

`columnGroups`는 `{ key, title, children: (string | Group)[], representative?, collapsed?, collapsible? }[]`다. 문자열은 열 키다. 어느 묶음에도 없는 열은 `columns`의 순서대로 놓고 묶음은 첫 열의 자리에 놓는다. 열과 묶음의 키, 묶음에 든 열은 한 번만 쓴다.

접은 묶음에는 대표 열(`representative`)과 `hideable: false`인 열만 남는다. 대표 열을 볼 수 없거나 숨겼으면 표시할 수 있는 첫 열을 쓴다.

너비를 나누는 순서는 이렇다. 사용자가 정한 너비, `width`, 내용 너비 순으로 기준을 정하고 한계로 자른다. `flex` 열이 있으면 남은 폭을 비율대로 나누되 한계를 벗어난 열은 한계로 고정하고 나머지에 다시 나눈다. `flex` 열이 없으면 내용에 맞춘 열이 기준 너비에 비례해 나눈다. 폭이 모자라면 줄이지 않고 가로로 스크롤한다. 내용에 맞춘 열은 `maxWidth`가 없으면 480px까지만 넓힌다. 결과는 정수로 맞추고 남는 1px 차이는 나눠 받은 마지막 열에 준다.

## 셀 표현

열의 `cell`에 이름이나 `{ kind, … }`를 쓴다. `format`이 있으면 글자는 그 결과를 쓴다.

| `kind` | 설정 | 표시 |
|---|---|---|
| `badge` | `tones: { [값]: Tone }` | 색과 이름. 이름은 `options`의 `label`을 쓴다. |
| `person` | `photo({ key, row })`나 `photo: { field }` | 사진과 이름. 사진이 없거나 읽지 못하면 이름의 첫 글자 |
| `date`, `datetime` | `dateStyle`, `timeZone` | 언어에 맞춘 날짜. `YYYY-MM-DD`는 시간대를 바꾸지 않는다. |
| `number` | `digits` | 천 단위 구분자 |
| `money` | `currency`(코드 또는 `({ row }) => 코드`), `display: "symbol" \| "code"` | 금액과 통화 |
| `progress` | `max`(기본 100) | 숫자와 막대. 100%를 넘어도 숫자는 그대로 보인다. |
| `check` | 없음 | 참과 거짓. 행 선택과 모양을 구분한다. |
| `file` | `open({ key, row, value })` | 파일 종류 아이콘과 이름. `open`이 없으면 글자만 보인다. |
| `link` | `href({ key, row, value })`나 `href: { field }`, `newTab` | 허용한 주소만 링크로 만든다. |
| `actions` | `items({ key, row })` → `{ label, run, disabled?, danger? }[]` | 행별 작업 메뉴. 항목이 없으면 단추를 보이지 않는다. |
| `line`, `bars`, `area`, `winloss` | `min`, `max` | 숫자 배열의 미니 차트. `null`은 빈 자리다. |
| `delta` | `digits` | 증감 방향과 숫자 |

`href: { field: "url" }`처럼 쓰면 함수 없이 행의 그 속성에서 주소를 읽는다. 화면에 두지 않는 속성이어도 된다. `http:`, `https:`와 상대 주소만 쓰고 나머지는 글자로 보인다.

`Tone`은 `"neutral"`, `"info"`, `"success"`, `"warning"`, `"danger"`다. 색만으로 뜻을 전하지 않도록 글자를 함께 둔다. 복사와 화면 낭독기에는 셀의 글자를 쓴다. 미니 차트에는 값을 이은 글자를 화면에 보이지 않게 둔다. 빈 값은 비워 두고 0과 구분한다. 앱이 준 함수가 던지면 셀을 비우고 `HANDLER_FAILED`로 알린다. `format`으로 글자를 가려도 막대, 증감과 미니 차트의 모양은 원래 값을 따르므로 가려야 할 열에는 이 표현을 쓰지 않는다.

## 직접 그린 셀

앱의 컴포넌트를 셀에 넣는다. React, Vue와 Svelte에서는 [프레임워크 연결](frameworks.md)의 `cell: { component }`가 더 쉽다.

```ts
{ key: "owner", cell: { kind: "custom",
  mount(element, { value, row, key, column, signal }) { /* 만든 것을 돌려주면 update와 unmount가 받는다 */ },
  update(instance, info) {}, unmount(instance) {} } }
```

- 셀이 화면에 들어올 때 `mount`, 같은 행의 값이 바뀌면 `update`, 나갈 때 `unmount`를 부른다. 다른 행에 다시 쓰지 않는다. `signal`은 나갈 때 끊긴다. 검색 강조, 정렬과 복사는 열의 값을 쓴다. 던지면 값의 글자를 보이고 오류를 알린다.
- `update`를 빼면 값이 바뀔 때 떼고 다시 만든다. 언어를 바꿔도 다시 만든다. 첫 열이어도 상세 링크로 감싸지 않는다. 검색에 걸리면 셀에 테두리를 두고 내용은 고치지 않는다.
- `renderWith(render)`는 `(element, props) => 해제 함수` 형식의 함수를 위 형식으로 바꾼다. React와 Vue는 이것으로도 연결할 수 있다. 값이 바뀌면 `render`만 다시 부르고 해제 함수는 셀이 사라질 때 마지막 것을 한 번 부른다.
- 옵션 `components`는 표가 쓰는 단추, 입력 칸과 창을 앱의 것으로 바꾼다. 적지 않은 것은 기본 요소다. `button({ label, icon, run, className })`처럼 필요한 값을 받고 `{ element, set(changes) }`를 돌려준다. 표 안의 체크박스는 행 선택과 바로 이어져 있어 바꾸지 않고 `--omgr-` 변수로 모양만 바꾼다. `toast({ text, kind })`는 표 안의 안내를 대신한다. 화면 낭독기가 읽을 안내는 표에도 남긴다.

## 숫자와 날짜의 형식

열의 `format`은 함수나 아래의 객체를 받는다.

```ts
{ key: "amount", type: "number", format: { style: "currency", currency: "KRW" } }
{ key: "orderedAt", type: "date", format: { date: "medium", time: "short", timeZone: "UTC" } }
```

객체를 주면 `Intl`로 표시한다. 정렬, 조건, 복사의 원래 값은 그대로다. 복사한 글자는 화면과 같다. `style`은 `"decimal"`, `"currency"`, `"percent"`, `"unit"`이다. 시각이 없는 날짜(`2026-02-02`)는 시간대를 바꿔도 날짜가 바뀌지 않는다. 빈 값은 빈 칸이다. 표 전체의 시간대와 통화는 [`region`](appearance.md#언어와-지역)으로 정한다.

## 조건부 서식

```ts
type FormatRule = {
  id: string; column: string; target?: "cell" | "row"; enabled?: boolean; locked?: boolean;
} & (
  | { when: { op, value?, to?, values?, includeChildren? }; style: Style }
  | { when: { top: number } | { bottom: number }; style: Style }
  | { when: { average: "above" | "below" }; style: Style }
  | { when: "duplicate" | "unique"; style: Style }
  | { when: (value, row) => boolean; label: string; style: Style }
  | { show: "scale" | "bar"; tone?: Tone }
  | { show: "arrows" | "signals" }
);
type Style = { tone?: Tone; bold?: boolean; color?: string; background?: string };
```

- 목록의 앞이 우선한다. 바탕, 글자색, 굵기, 막대와 아이콘은 각각 처음 맞는 규칙의 것을 쓴다.
- `when.op`는 상세 조건과 같은 규칙으로 비교한다. 순위의 동점은 모두 포함한다. 빈 값은 순위, 평균과 중복에서 뺀다.
- `scale`과 `bar`는 가장 작은 값과 큰 값 사이의 위치다. 모든 값이 같으면 가운데로 본다. 음수가 있는 막대는 0에서 시작한다. `arrows`와 `signals`는 셋으로 나눈다.
- 행 규칙이 먼저 차지한 바탕, 글자색과 굵기는 뒤에 오는 셀 규칙이 덮지 않는다. 순위와 평균은 숫자 열에만 쓴다. `show`는 행 전체에 쓸 수 없다.
- 사용자가 서식을 고친 뒤에는 저장한 목록이 우선한다. 그 뒤 개발자가 더한 일반 규칙은 `resetLayout()`이나 «처음 설정으로»를 해야 나타난다.
- `locked` 규칙은 사용자가 바꾸거나 끌 수 없다. 함수로 만든 규칙은 순서를 바꾸고 끌 수만 있다. 볼 수 없는 열의 규칙은 적용하지 않고 목록에도 보이지 않는다.

## 화면에서 이렇게 동작한다

- 열은 같은 묶음 안에서만 옮긴다. 묶음은 제목을 끌어 통째로 옮긴다.
- 옮길 수 없는 열은 제자리를 지키고 다른 열도 그 열을 건너가지 못한다.
- 너비를 바꾸면 그 열과 왼쪽 열의 너비를 지키고 남은 폭은 오른쪽 열이 나눈다.
- 너비를 정하지 않은 열은 지금까지 받은 내용에 맞추고 줄어들지 않는다.
- 열 순서, 표시, 너비를 바꾸는 단추를 설정 창에도 둔다. 보일 항목은 [`settings.columns`](appearance.md#설정-창의-열-목록)로 고른다.
- 숨긴 열은 검색과 조건에 계속 쓴다. 내보내기에서는 처음에 빼고 고를 수 있게 한다.
- 서식의 색은 의미 있는 다섯 가지에서 고른다.
- 순위와 평균은 서버 처리에서 지금 쪽, 브라우저 처리에서 검색 결과 전체를 기준으로 하고 화면에 기준을 적는다.

