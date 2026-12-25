# 차트

[안내서 목차](README.md)

표나 피벗의 결과를 차트로 보고, 막대를 눌러 표를 좁힌다. 그리는 엔진은 [ECharts](https://echarts.apache.org) 6 이상이고 앱이 설치해 넘긴다. 차트를 쓰지 않는 앱은 차트 모듈도 엔진도 받지 않는다.

## 차트 붙이기

```js
import { createChart } from "omgr/charts";
import * as echarts from "echarts";

const chart = createChart(grid, { engine: echarts, x: "region", values: [{ key: "amount", kind: "sum" }] });
```

`grid`에는 `createGrid`나 `createPivot`이 돌려준 요소를 준다. 묶음을 줄이려면 `BarChart`, `LineChart`, `PieChart`, `GridComponent`, `SVGRenderer`와 `LabelLayout`만 등록한 뒤 `{ init }`을 넘긴다. 예는 `examples/frameworks/src/echarts.js`에 있다.

| 옵션 | 내용 |
|---|---|
| `engine` | `init`이 있는 ECharts |
| `place` | `top`(기본), `bottom`, `left`, `right`나 요소 |
| `type` | `column`(기본), `bar`, `line`, `area`, `combo`, `scatter`, `heatmap`, `pie`, `donut`. 히트맵은 `x`와 `series`를 두 축으로 쓴다. |
| `x`, `series` | 열의 키나 [묶는 기준](grouping.md#행-묶기). `{ key, unit }`, `{ key, steps }`. 피벗에서는 쓰지 않는다. |
| `values` | 넷까지. `{ key, kind, format }`. 적지 않으면 건수다. 계열로 나누면 하나만 쓴다. |
| `data` | `result`(기본), `group`, `selected`, `cells` |
| `load(request)` | 서버 처리에서 집계를 묻는다. 요청과 응답은 피벗의 `loadPivot`과 같고, 고른 행만 셀 때 `selection: { all, keys }`를 더 보낸다. |
| `title`, `subtitle` | 제목이 없으면 «지역별 금액 합계»처럼 만든다. |
| `order` | `name`(기본), `desc`, `asc` |
| `labels` | `null`(기본)이면 자리가 넉넉할 때만 값을 적는다. |
| `numbers`, `dates` | `column`, `plain`, `compact`와 `long`, `short` |
| `legend` | `auto`(기본), 네 방향, `none` |
| `palette`, `colors` | `basic`, `tone`이나 색 여덟까지. 이름마다 정한 색 |
| `measure` | 피벗에서 그릴 값의 순번 |
| `size`, `open` | 두께(px)와 처음에 열지 |
| `refresh` | 표와 차트를 함께 새로 받는 주기(ms). 숨긴 탭에서는 쉰다. |
| `panel` | `false`면 사용자가 구성을 바꾸지 못한다. |
| `limits.items` | 그릴 항목의 한도. 기본 200 |
| `messages` | 바꿀 문구 |

| 메서드 | 내용 |
|---|---|
| `update(state)`, `reset()`, `getState()` | 구성을 바꾸고, 되돌리고, 읽는다. |
| `select(items)`, `clearSelection()`, `selection` | `{ x, series }`의 목록으로 표를 좁힌다. |
| `fromCells()` | 지금 고른 셀 범위로 그린다. |
| `refresh()`, `pause()`, `resume()` | 갱신한다. 멈춘 동안의 변경은 이을 때 지금 값을 한 번에 받는다. |
| `toImage(format)`, `saveImage(format)` | `png`나 `svg`를 Blob으로 받거나 내려받는다. |
| `show()`, `hide()`, `destroy()` | 여닫고 뗀다. 표를 없애면 차트도 사라진다. |
| `on(name, handler)` | `select`, `change`, `render`, `error` |

- 그림은 `export` 권한을 따르고 감사 기록에 `chart.save`로 남는다. 승인이나 이유를 받아야 하는 내보내기에서는 그림을 저장할 수 없다.
- PNG를 만들려면 보안 정책의 `img-src`에 `blob:`이 있어야 한다. 막혔으면 `CHART_IMAGE_FAILED`다. SVG에는 필요하지 않다.
- 볼 수 없거나 가린 열은 축과 값에서 빠진다. 권한을 잃으면 그린 값과 표로 보기의 값도 지운다.
- 표의 상태에 `focus`(고른 항목의 조건)와 `chart`(구성)가 들어간다. 사용자가 적은 `condition`에는 섞지 않는다. 조회, 내보내기와 인쇄의 요청에는 둘을 합친 조건이 간다.
- 보기의 `save.chart`를 `false`로 하면 차트의 구성을 저장하지 않는다. 고른 항목은 언제나 저장하지 않는다. 함께 쓰는 보기에서는 자료의 값으로 이름 붙인 색도 뺀다. 직접 적은 제목은 그대로 공유된다.
- 명령 `chart`와 도구 막대의 단추는 차트를 붙였을 때만 보인다.
- 색은 변수 `--omgr-chart-1`부터 `8`, 한 색의 짙기는 `--omgr-chart-tone-1`부터 `4`로 바꾼다.

## 여러 차트와 더 많은 종류

`createChart`를 한 표에 여러 번 부르면 여덟까지 붙는다.

```js
createChart(grid, {
  engine, id: "trend", type: "combo", x: { key: "ordered", unit: "quarter" },
  values: [{ key: "amount", kind: "sum" }, { key: "quantity", kind: "sum", axis: "right" }],
  lines: [{ value: 25_000_000, text: "분기 목표", goal: true }],
});
```

| 옵션이나 메서드 | 내용 |
|---|---|
| `stack` | `none`(기본), `stack`, `full`(100%) |
| `smooth`, `trend`, `motion`, `tooltip` | 곡선, 추세선, 움직임, 설명 상자 |
| `range`, `rangeSecond` | 축의 범위. `min`이 `max`보다 작지 않으면 저장하기 전에 알린다. |
| `lines` | 기준선과 목표선. 넷까지 |
| `values[].shape`, `values[].axis` | 조합 차트의 모양과 축 |
| `id`, `share`, `limits.charts` | 보기에서 찾는 이름, 옆 차트와 나누는 몫, 사용자가 만들 수 있는 전체 수(기본 4) |
| `expand(mode)`, `collapse()`, `staged` | `dialog`, `full`, `window`로 키우고 되돌린다. 새 창이 막혔으면 `false`다. |
| `toImage("jpeg")`, `copyImage()`, `mayCopy` | JPEG와 클립보드. 클립보드에는 보안 연결과 `copy`, `export` 권한이 모두 있어야 한다. |

## 화면에서 이렇게 동작한다

- 차트는 보이는 쪽이 아니라 검색 결과 전체로 그린다.
- 서버가 처리하는 표에는 `load`가 없으면 차트를 만들지 않는다.
- 차트에서 고른 항목은 사용자의 조건과 따로 두고 칩으로 보인다. 차트는 고르기 전의 결과로 그린 채 고른 것만 또렷하게 남긴다.
- 누를 때마다 더하고 뺀다.
- 계열이 하나면 막대가 아니라 그 칸의 어디를 눌러도 고른다.
- 색은 이름마다 자리를 정해 두고 조건을 바꿔도 그대로 둔다.
- 계열은 여덟까지다. 더 많으면 «기타 N개»로 모으고, 평균처럼 더할 수 없는 값이면 빼고 몇 개인지 알린다.
- 축은 하나다. 막대와 선을 함께 그리는 `combo`에서만 두 축을 쓴다.
- 원형은 음수를 빼고 몇 개인지 알린다.
- 항목이 `limits.items`(기본 200)를 넘으면 그리지 않고 줄이는 방법을 알린다.
- 요일, 시와 «기타»를 누르면 표를 좁히지 않고 까닭을 알린다.
- 바꾼 설정은 바로 보인다. «적용» 단추가 없다.
- 좁은 화면에서는 옆에 둔 차트를 위아래로 쌓고, 설정하는 동안 차트를 가린다.
- 떨어진 자리의 차트도 표의 테마를 따른다.
- 피벗의 막대를 고르면 피벗을 좁히지 않고 그 자리를 표시한다.
- 색과 모양을 볼 수 없어도 «표로 보기»와 방향키로 같은 값을 읽고 고른다.
- 더할 수 없는 값(평균 등)은 쌓지 않고 나란히 그린다.
- 크게 본 상태는 보기에 저장하지 않는다.
