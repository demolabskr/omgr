# 인쇄와 워터마크

[안내서 목차](README.md)

고른 범위를 용지에 맞춰 인쇄하고, 머리글, 쪽 번호와 워터마크를 넣는다.

## 옵션

```ts
printing: true
printing: { maxRows: 1000, paper: "A4", orientation: "landscape", breakBefore: (row, before) => row.place !== before.place }
```

| 이름 | 내용 |
|---|---|
| `scopes` | 고를 수 있는 범위. `all`, `page`, `selected`, `cells`, `everything` |
| `maxRows` | 브라우저에서 한 번에 인쇄할 행의 수. 기본 2,000. `egress.print.max`가 더 작으면 그것을 따른다. |
| `paper` | `A3`, `A4`(기본), `A5`, `B4`, `B5`, `Letter`, `Legal`이나 `{ width, height }`(mm) |
| `orientation` | `portrait`(기본), `landscape` |
| `margins` | `normal`(12mm, 기본), `narrow`(6mm), `wide`(20mm), 숫자나 네 변 |
| `scale` | `width`(기본), `page`나 10~400 |
| `title` | 첫 쪽의 제목. 없으면 표의 제목, `false`면 넣지 않는다. |
| `breakBefore(row, before)` | `true`를 돌려준 행부터 새 쪽 |
| `check(request)` | 서버의 확인. `{ count, columns?, excluded? }`를 돌려준다. 준비할 때와 인쇄 창을 열기 직전에 부른다. |
| `loadRows(request)` | 인쇄할 행을 한 번에 돌려준다. 없으면 `loadPage`를 쪽마다 부르고, 받는 사이에 결과가 바뀌면 멈춘다. |
| `send(request)` | 서버에 맡기고 `{ jobId }`를 돌려준다. 행을 받지 않는다. `jobs` 옵션이 있어야 한다. |
| `print(document)` | 브라우저의 인쇄 창 대신 부른다. `html`, `title`, `count`, `pages`, `columns`, `setup`을 받는다. |

- `columns[].printable`의 기본은 `exportable`이다. 내보내지 못하게 한 열이 종이로 나가지 않는다.
- 권한은 `print`다. 행과 셀마다의 판정과 `can`에도 쓴다. 막은 행은 빼고 몇 건인지 알리고, 막은 셀은 비운다.
- `egress.print`는 `true`, `false`나 `{ max, reason, approval }`이다. 승인은 `approveExport`에 `kind: "print"`로 묻는다.
- 가린 값은 원문을 열어 본 동안에도 가린 채 인쇄한다.
- 서버 처리에서 묶거나 계층으로 펼친 표는 `loadRows`가 없으면 받은 행만 인쇄할 수 있다.

## 인쇄 문서

```js
printing: {
  title: "시설 점검표", subtitle: "10월",
  header: { left: "{logo}", right: "{date} {time}" },
  footer: { left: "{filters}", center: "{page} / {pages}", right: "{user}" },
  logo: { image: "/logo.png", height: 8 },
  columns: ["code", { key: "memo", width: 320 }],
  theme: { color: false, borders: "rows", size: 12 },
  totals: { page: true, all: true },
  groupPages: true,
},
```

| 옵션 | 기본 | 설명 |
|---|---|---|
| `header`, `footer` | 바닥글 가운데의 쪽 번호 | 왼쪽, 가운데, 오른쪽에 글자나 함수를 놓는다. 한 쪽뿐이면 쪽 번호를 적지 않는다. `false`면 없앤다. |
| `subtitle`, `logo` | 없음 | 제목 아래의 글과 `{logo}`에 넣을 그림 |
| `columns` | 화면에 보이는 열 | 인쇄할 순서와 너비(px). 화면에서 숨긴 열도 권한이 있으면 넣는다. |
| `theme` | 흑백, 테두리 모두, 제목 바탕 | `color`, `background`, `formats`(조건부 서식), `borders`, `font`, `size` |
| `totals` | 마지막 합계만 | `aggregates`에 정한 집계를 쪽마다, 마지막에 적는다. |
| `groupPages`, `folded` | 끔 | 맨 위 묶음마다 새 쪽, 접은 묶음은 접은 채 |
| `content` | `"both"` | 차트가 열려 있으면 표와 함께, 표만, 차트만 |
| `preview` | `true` | 인쇄 창의 «미리보기» |

글자에는 `{label}`, `{title}`, `{subtitle}`, `{user}`, `{userId}`, `{company}`, `{date}`, `{time}`, `{filters}`, `{count}`를 넣는다. 머리글과 바닥글에는 `{page}`, `{pages}`와 `{logo}`도 된다. 사용자와 회사는 `watermark`에 적은 것을 쓴다.

- 흑백이면 조건부 서식의 색을 빼고 굵기와 기호만 남긴다.
- 미리보기를 보는 사이에 자료, 권한이나 조건이 바뀌면 치우고 까닭을 알린다. 바뀐 내용으로 다시 만들어야 인쇄할 수 있다.
- 피벗과 차트도 같은 창에서 인쇄한다. `createPivot`에 `printing`을 준다.

여러 표를 한 문서로 묶을 때는 `printGrids`를 부른다. 용지와 머리글은 첫 표의 설정을 따른다.

```js
await printGrids([orders, { grid: stock, newPage: true, title: "재고" }, returns], { title: "월말 자료" });
```

## 워터마크

```js
watermark: {
  user: session.name, company: "가상 상사",
  screen: "{user}",
  print: { text: "{company} · {user} · {date}", required: true, server: true },
  xlsx: { text: "{user}", required: true, server: true },
},
```

세 경로를 따로 정한다. 적지 않은 경로에는 넣지 않는다. 글자만 주거나 `text`, `image`, `opacity`(기본 0.12), `size`(기본 16), `required`, `server`를 준다.

- `required`인데 그림을 받지 못하거나 형식에 넣을 자리가 없으면 파일이나 인쇄물을 만들지 않고 까닭을 알린다. `xlsx`가 필수인데 CSV나 JSON을 고르면 창에 까닭을 적고 만들지 않는다.
- 서버가 만드는 파일과 인쇄물에는 화면이 넣을 수 없다. 서버가 넣는다면 `server: true`로 밝힌다. 필수인데 밝히지 않으면 서버에 맡기지 않는다. 서버는 화면이 보낸 이름이 아니라 로그인한 사용자를 넣어야 한다.
- 엑셀에는 시트의 배경과 머리글 그림으로 넣는다. 받은 사람이 지울 수 있다.
- 화면 캡처를 막는 기능이 아니다. 누가 언제 보았는지 남기는 표시다.

## 메서드, 명령과 이벤트

| 이름 | 내용 |
|---|---|
| `openPrint()` | 인쇄 창을 연다. 명령 `print`와 도구 모음의 단추가 같은 일을 한다. |
| `print(options)` | 창 없이 인쇄한다. `{ scope, columns, reason, server }`와 용지 설정을 받고 `{ count, pages, excluded }`나 `{ count, jobId }`를 돌려준다. |
| `beforePrint` | 인쇄하기 전에 멈출 수 있다. |
| `print` | 인쇄 창을 열었거나 서버에 맡겼다. |

`Ctrl+P`는 가로채지 않는다. 브라우저의 화면 인쇄로 남겨 둔다.

오류는 `PRINT_NO_ROWS`, `PRINT_NO_COLUMNS`, `PRINT_DENIED`, `PRINT_LIMIT`, `PRINT_SCOPE_CHANGED`, `PRINT_UNLOADED`, `PRINT_REASON_REQUIRED`, `PRINT_APPROVAL_REQUIRED`와 `PRINT_TOO_SMALL`이다. `printing`을 연결하지 않았으면 `FEATURE_NOT_CONNECTED`다.

## 서버가 할 일

화면은 범위와 조건만 보낸다. 서버는 `check`와 `loadRows`에서 권한, 볼 수 있는 열, 막은 행과 한도를 **따로** 확인해야 한다. 화면의 확인만으로는 요청을 직접 보내는 사람을 막지 못한다. 예제는 `examples/orders/server/src/print.rs`에 있다.

콘텐츠 보안 정책에서 `style-src 'self'`만 허용해도 인쇄된다. 인쇄할 문서의 규칙을 인라인으로 넣지 않는다.

## 화면에서 이렇게 동작한다

- 화면을 그대로 인쇄하지 않고 인쇄할 행만 담은 문서를 따로 만든다.
- 흰 배경에 검은 글자로 인쇄한다. 배지와 막대 같은 셀 표현은 글자로 바꾼다.
- 고른 행이 있으면 «선택한 행»이, 결과가 한도를 넘으면 «지금 쪽»이 먼저 골라져 있다.
- 용지와 배율은 표가 있는 동안 기억한다.
- 쪽수는 «약 3쪽»으로 적는다.
- 글자가 원래의 60%보다 작아지면 가로 방향이나 열을 줄이도록 권한다.
- B4와 B5는 JIS 크기(257 × 364, 182 × 257mm)다.
- 고정한 열이 용지 너비의 절반을 넘으면 옆으로 나눈 쪽에 되풀이하지 않는다.
- 한도를 넘으면 행을 받기 전에 막고 서버에서 만드는 단추를 권한다.
- 저장하지 않은 변경은 인쇄하지 않고 그 사실을 알린다.
- 감사 기록에는 «시작»으로만 남긴다.
- 쪽은 표가 직접 나누고 브라우저에는 이미 나눈 쪽을 넘긴다.
- 워터마크는 글자를 가리지 않게 옅게, 비스듬히 되풀이한다. 화면 캡처를 막는다고 안내하지 않는다.
- 필수 워터마크를 넣을 수 없는 형식은 파일을 만들기 전에 막고 까닭을 알린다.
- 인쇄의 저장한 설정을 불러와도 화면의 열과 테마는 바뀌지 않는다.
