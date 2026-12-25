# 파일 가져오기와 내보내기

[안내서 목차](README.md)

XLSX, CSV와 JSON 파일로 내보내고, 받은 파일을 미리 확인해 반영한다. 큰 파일을 나누고 서버 작업으로 만드는 방법은 [큰 파일과 작업](jobs.md)에 있다.

## 내보내기

```ts
exporting: {
  formats: ["xlsx", "csv", "json"], fileName: "{title}_{date}", nameValues: () => ({}),
  scopes: ["all", "page", "selected", "cells", "everything"],
  values: "raw", keep, csv, json, sheets: () => [otherGrid, { name, columns, rows }],
}
```

- 브라우저 처리 표는 `exporting`만 주면 서버 연결 함수 없이 파일을 만든다. `exporting`이 없으면 연결 함수가 있을 때만 내보낸다.
- 서버 처리 표는 `prepareExport`의 요청에 `format`, `values`와 `options`를 더해 보낸다.

| `scope` | 뜻 |
|---|---|
| `all` | 검색 결과 전체 |
| `page` | 지금 쪽. 한 목록에서는 고를 수 없다. `keys`에 행의 키를 담는다. |
| `selected` | 고른 행 |
| `cells` | 고른 셀 범위의 행과 열. `keys`와 `columns`에 담는다. 떨어진 범위는 행과 열을 각각 모은다. |
| `everything` | 사용자가 넣은 조건을 뺀 전체. 개발자가 정한 처음 조건은 남는다. |

- `values: "display"`면 화면에 보이는 글자를 쓴다. 두 방식 모두 가린 값은 가린 채로 나간다. 서버 처리에서는 서버가 정한다.
- 파일의 색과 너비는 `keep`에서 고르며 기본은 너비, 숫자·날짜 형식과 머리글의 굵기다. XLSX의 머리글 행은 고정한다. 화면의 조건부 서식은 담지 않는다.
- `sheets`에 다른 표나 자료를 주면 한 XLSX에 시트로 더한다. 다른 표의 권한도 따로 확인하고 모든 시트의 행을 더해 한도를 본다. 내보낼 수 없으면 만들지 않고 알린다.

### 합계, 나누기와 엑셀 서식

```js
exporting: {
  totals: true, grouped: false,
  keep: { filter: true, links: true, protect: false },
  images: { photo: ({ row }) => row.photoUrl },
  split: { into: "sheets", choices: ["region", { key: "orderedOn", unit: "month" }, { label: "담당 팀", of: ({ row }) => teamOf(row) }] },
  json: { shape: "lines" },
},
```

| 옵션 | 설명 |
|---|---|
| `totals` | 마지막에 합계 행을 넣는다. 값이나 날짜로 나누면 파일(시트)마다 그 합계를 넣고, 구간별 합계와 전체를 모은 «합계» 파일(시트)을 더한다. |
| `grouped` | 묶은 표를 화면처럼 제목과 소계를 넣어 담는다. 이 파일을 다시 가져오면 제목, 소계와 합계 행은 «뺀 행»으로 시작한다. |
| `keep` | 엑셀에 남길 것. `headers`(여러 단의 제목)와 `freeze`(제목 고정)는 켜져 있고 `filter`, `links`, `images`, `protect`는 꺼져 있다. |
| `images` | 셀에 넣을 그림의 주소. 다른 곳의 그림은 그쪽에서 허용해야 읽는다. 그림을 넣은 셀에는 값을 적지 않는다. |
| `split.by`, `split.choices` | 열의 값, 날짜 단위, 숫자 구간이나 함수로 나눈다. `by`는 처음에 고를 것, `choices`는 창에서 고를 수 있는 것이다. |
| `json.shape` | `"lines"`는 한 줄에 객체 하나(`.jsonl`), `"columns"`는 열의 정의와 함께 담는다. |

- `images`, `grouped`와 함수로 나누기는 화면에서 만드는 파일에만 쓴다. 서버 처리 표에서는 서버에 맡기지 않는다.
- 서버에 맡기는 요청에는 `totals`, `split.by`가 더해진다. 서버는 나누는 열의 권한도 확인한다.
- 배열인 값은 JSON에 배열로 남는다. 다른 형식에는 이어 쓴 글자로 들어간다.
- 시트 보호는 실수를 막는 장치다. 누구나 풀 수 있다.

가져오기에서는 `.jsonl`, `.ndjson`과 열의 정의를 담은 JSON도 읽는다. 병합한 셀은 알리고 «같은 값을 모든 칸에 넣기»를 고르게 한다. `importing.images`를 켜면 시트에 붙은 그림의 시트, 셀과 연결된 열을 보이고 `apply`의 `images`로 넘긴다. 이번에 반영하지 않는 행의 그림은 `index`가 `null`이다.

### 파일의 형식 옵션

```ts
exporting: {
  csv?: { encoding?: string; delimiter?: string; newline?: "crlf" | "lf"; quote?: "needed" | "all" | "none"; guard?: boolean };
  json?: { shape?: "objects" | "arrays" | "nested" | "tree" | "lines" | "columns"; indent?: number; path?: string; names?: "key" | "title" };
  keep?: { widths, fonts, colors, borders, formats, headers, freeze, filter, links, images, protect };   // 저마다 참거짓
}
```

- CSV의 기본은 UTF-8 BOM, 쉼표, CRLF와 필요한 셀만 감싸기다. `quote: "none"`인데 값에 구분자나 줄바꿈이 있으면 `FILE_QUOTE_NEEDED`와 첫 위치를 알린다. 고른 인코딩으로 쓸 수 없는 글자가 있으면 `FILE_ENCODING_INVALID`다.
- 글자가 `=`, `+`, `-`, `@`, 탭이나 줄바꿈으로 시작하면 CSV에서는 앞에 `'`를 붙인다(`guard`, 기본 true). 숫자 열의 음수에는 붙이지 않는다. XLSX에서는 글자 셀로 써서 실행되지 않는다. 숫자나 날짜를 수식으로 만들지 않는다.
- 시트 이름은 엑셀이 받지 않는 글자를 바꾸고 31자로 줄이며 겹치면 번호를 붙인다. 시트가 둘 이상이면 XLSX로만 쓴다.
- JSON의 숫자는 `exact` 열이면 글자로 쓴다. `arrays`에는 없는 값을 적을 자리가 없어 `null`로 쓴다. `nested`는 `order.qty`를 중첩 객체로 푼다.

### 파일명

`{gridName}`, `{title}`, `{date}`, `{time}`, `{datetime}`, `{year}`, `{month}`, `{day}`, `{userName}`, `{groupName}`, `{partNumber}`와 앱이 정한 변수를 바꾼다. 값이 없는 변수는 빼고 남은 구분자를 정리한다. 경로 구분자, 제어 문자와 운영체제가 받지 않는 글자와 이름은 `_`로 바꾼다. 날짜와 시각은 `20270101`, `153000`처럼 구분자 없이 쓴다. 확장자는 엔진이 붙이고 이름은 확장자를 빼고 120자와 230바이트까지다.

### 반출 제어

```ts
egress: { copy: { max: 1000 }, drag: false, xlsx: true, csv: { max: 5000, reason: "required" }, json: { approval: true } }
```

- 경로마다 `false`, `true`나 `{ max, reason, approval }`을 준다. 빠진 경로는 허용이다. 서버 응답의 `permissions.egress`와 함께 쓰며 더 좁은 쪽을 따른다.
- `max`를 넘으면 실행하지 않고 한도를 알린다. `copy`와 `drag`는 셀, 파일은 행을 센다. 끌기는 셀의 글자를 표 밖으로 끄는 것이다.
- 사유는 내보내기 창에서 받아 연결 함수의 요청에 담고 감사 기록에도 남긴다. 승인은 `approveExport`가 맡는다. 복사에는 `max`만 쓴다.
- 허용한 형식이 하나도 없으면 내보내기 단추를 숨긴다.

### 서버가 만드는 파일

서버 처리 표는 서버가 파일을 만든다. `prepareExport`로 범위와 건수를 확인하고, `startExport`로 시작하고, `getExportStatus`로 상태를 묻고, `downloadExport`로 받는다. 함수의 모양은 [연결 함수](data.md#연결-함수)에 있다.

- 시작하기 전에 검색 조건, 정렬이나 선택이 바뀌면 범위부터 다시 확인한다. 시작한 뒤에는 검색을 바꿔도 작업의 대상이 그대로이고, 이전 조건의 파일임을 표시한다.
- 시작 요청의 답을 잃으면 같은 `requestKey`로 다시 보낸다. 서버는 같은 키로 파일을 두 번 만들지 않아야 한다. 만들기에 실패한 것이 확인되면 새 키를 쓴다.
- 서버는 확인, 시작과 받기에서 매번 권한을 다시 본다.
- 오류 코드는 [자료 연결과 조회](data.md#오류-코드)의 `EXPORT_…`를 쓴다.

## 가져오기

```ts
importing: {
  modes: ["append", "upsert", "update", "replace", "compare"],   // 처음 것이 기본
  errors: ["stop", "skip", "fix"],                                // 고를 수 있는 오류 처리
  formats: ["xlsx", "csv", "json"], maxFiles: 10,
  key: "code",                                                    // 기존 행을 찾는 열. 기본은 rowKey
  limits, read, detect,
  zone: 540,                                                      // 시간대를 적은 일시를 바꿀 시간대(UTC에서의 분)
  check: ({ mode, rows, columns, keep, scope }, { signal }) => Promise<Checked>,   // 서버 처리 표
  apply: ({ requestKey, mode, rows, remove, keep, token, columns }, { signal }) => Promise<Applied>,
  source: ({ signal }) => Promise<File | Blob | object[]>,        // 개발자가 연결한 공급 함수
  mapping: "remember",                                            // 기본. storage가 있으면 연결을 기억한다.
  skip: ["sheet", "columns"],                                     // 생략할 단계
}
columns: [{ key: "code", title: "주문 번호", import: { aliases: ["주문번호", "No."], identifier: true, required: true } }]
```

- 열의 `import`에는 `aliases`와 아래 [값 변환](#값-변환)의 항목을 쓴다. `false`면 가져오지 않는다. 자료형은 열의 `type`과 `options`에서 정한다. `import.validate(value, row)`가 글자를 돌려주면 그 까닭을 오류로 보인다. 던지면 검사하지 못한 것으로 보고 막는다.
- 기존 행은 `key` 열의 값으로 찾는다. 화면의 행 키가 내부 번호이고 파일에는 주문 번호가 있을 때 쓴다. 파일에서 키를 받을 열이 없으면 추가(`append`)만 할 수 있다.
- `errors`에 `skip`이 없으면 오류가 있는 동안 반영할 수 없다. `fix`가 없으면 화면에서 값을 고칠 수 없다.
- 여는 길은 넷이다. 툴바와 메뉴의 «파일 가져오기»(`import` 명령), 표 위로 끌어 놓기, 가져오기 창에 붙여넣기(파일이나 표 모양의 글자)와 `source`. 메서드 `openImport(files?)`로도 연다.
- `permissions.import`가 `false`면 모두 막힌다. 열의 `permissions.import`가 `false`이거나 볼 수 없거나 가린 열은 연결할 수 없다. 기억한 연결도 열 때마다 다시 확인한다.
- `check`의 요청에 담는 행은 `{ index, state, key, row }`다. `keep`에는 사용자가 뺀 행의 키를 담는다. 전체 교체에서도 이 행은 지우지 않으므로 서버도 지울 행에서 빼야 한다.
- `check`는 `{ rows: [{ index, state, changes?, errors? }], missing?: string[], missingCount?, token? }`를 돌려준다. 브라우저 처리 표는 엔진이 직접 비교하고 `check`와 `apply`가 없어도 된다. 그때는 표의 자료를 바꾸고 `import` 이벤트로 새 행, 바꾼 행과 지운 키를 알린다.
- `apply`는 `{ applied: number, failed?: [{ index, code, message? }] }`를 돌려준다. `requestKey`가 같으면 서버는 두 번 반영하지 않는다. 실패한 행만 남겨 다시 보내며 이미 반영한 행은 보내지 않는다. 반영 직전에 원본이 바뀌었으면 `IMPORT_CHANGED`를 던지고, 화면은 다시 비교한 결과를 보인다. 브라우저 처리 표도 확인한 뒤에 앱이 자료를 바꿨으면 다시 비교한다.
- 전체 교체는 모두 반영하거나 하나도 반영하지 않아야 한다. `replace`의 응답에 `failed`가 있으면 화면은 아무것도 바뀌지 않은 것으로 본다. 다른 방식에서 일부만 반영했으면 실패한 행만 남고, 파일이나 열 연결로 되돌아갈 수 없다.
- `compare`에서는 `apply`를 부르지 않는다. `replace`는 `errors`의 설정과 관계없이 오류가 한 건이라도 있으면 반영할 수 없고, 지울 행의 확인을 생략할 수 없다.
- 오류 목록은 파일, 시트, 원본 행 번호, 열과 까닭을 담은 CSV로 받는다. 값은 담지 않는다. 여러 파일은 한 번에 확인하고 파일 사이에 겹치는 키도 찾는다.
- 창을 닫거나 취소하면 읽은 내용을 버린다. 값을 고치거나 행을 뺀 뒤에는 한 번 더 눌러야 닫힌다. 반영 중에 닫으면 하던 일을 마치고 결과를 표의 알림으로 보인다.
- 창을 연 동안 권한이 사라지면 곧바로 닫고 읽은 내용을 버린다.

### 비교하는 방식

| 방식 | 하는 일 |
|---|---|
| `append` | 새 행만 더한다. |
| `update` | 이미 있는 행만 바꾼다. |
| `upsert` | 있으면 바꾸고 없으면 더한다. |
| `replace` | 파일의 내용으로 모두 바꾼다. 파일에 없는 행은 지운다. |
| `compare` | 다른 점만 보이고 반영하지 않는다. |

행마다 `new`, `changed`, `same`, `error` 가운데 하나로 나눈다. 같은 키가 파일 안에 둘 이상 있으면 모두 오류이고 서로의 위치를 알린다.

### 읽기 옵션

`importing.read`에 준다.

```ts
read: {
  sheet?: string;                                  // 없으면 보이는 첫 시트
  header?: { row: number; rows?: number } | null;  // 1부터. 여러 행이면 이름을 " / "로 잇는다. null이면 머리글이 없다. 없으면 추측한다.
  emptyRows?: "keep" | "drop";                     // 기본 "keep". 끝에 이어진 빈 행은 언제나 뺀다.
  trim?: boolean;                                  // 기본 false
  csv?: { encoding?: string; delimiter?: string; quote?: boolean };   // 없으면 감지한다.
  json?: { path?: string; keys?: string[]; children?: string };       // "data.rows". keys는 배열의 배열에 붙일 열 이름, children은 하위 행의 배열
  xlsx?: { values?: "raw" | "display"; merged?: "first" | "repeat"; hiddenRows?: boolean; hiddenColumns?: boolean; hiddenSheets?: boolean };
  unguard?: boolean;                               // 기본 true. 내보낼 때 붙인 보호 문자를 뗀다.
}
```

- 숫자 셀에 날짜 형식이 있으면 날짜로 읽고 1904 기준도 확인한다.
- 숨겨서 뺀 행·열·시트와 병합한 범위는 확인 화면에 알린다. 이름이 같은 머리글은 `이름 (2)`로 구분하고, 빈 머리글은 `열 3`으로 부른다.
- 중첩 객체의 키는 `order.qty`처럼 잇는다. 객체 배열에서는 모든 행의 키를 처음 나온 순서로 모으고, 없는 키는 `missing`이다.
- CSV의 인코딩은 `utf-8`, `utf-8-bom`, `euc-kr`, `cp949`, `utf-16le`, `utf-16be`와 표준 이름을 받는다. 적지 않으면 내용으로 가려내고, 한 가지로 정할 수 없으면 사용자가 고르게 한다.

### 열 연결

파일의 머리글을 열의 제목, 키와 `import.aliases`에 견준다. 앞뒤 공백, 대소문자와 전각·반각의 차이는 같은 것으로 본다. 정확히 맞는 것만 저절로 연결하고, 비슷하기만 하거나 둘 이상이 맞으면 사용자가 고른다.

### 값 변환

열의 `import`에 아래를 쓴다.

```ts
import: {
  type?: "text" | "number" | "boolean" | "date" | "datetime" | "time";
  identifier?: boolean;        // 언제나 글자로 둔다.
  required?: boolean;
  nullable?: boolean;          // 기본 true
  empty?: "keep" | "null" | "blank" | "default" | "error";   // 기존 자료를 고칠 때의 빈 셀. 기본 "keep"
  default?: string | number | boolean;
  nullText?: string[];         // null로 읽을 글자
  number?: { decimal?: "." | ","; group?: "," | "." | " " | "'" | ""; currency?: string[]; percent?: "ratio" | "number"; digits?: number; round?: "half" | "up" | "down"; exact?: boolean };
  date?: { formats?: string[]; order?: "ymd" | "mdy" | "dmy"; unix?: "seconds" | "milliseconds"; zone?: number; to?: number };  // zone과 to는 UTC에서의 분
  validate?: (value, row) => string | null;   // 까닭을 돌려주면 막는다.
}
```

- `type`을 적지 않으면 열의 자료형을 따른다. 열에 `options`가 있으면 파일의 이름을 저장할 값으로 바꾼다.
- 전체 방식은 `importing.detect: "column"`(기본. 열의 자료형), `"auto"`(값마다 추측) 또는 `"text"`(모두 글자)다. `identifier` 열은 어느 방식에서도 글자다.
- 숫자는 `1,200`, `₩1,200`, `(300)`, `12.5%`, `1.2e3`을 읽는다. 열의 숫자가 배정밀도에서 달라지면 `exact`를 권하고, `exact`면 십진수 글자로 둔다. 반올림은 십진수로 한다.
- 날짜는 `2027-01-01`, `2027.01.01`, `2027/01/01`, `2027년 1월 1일`, `YYYY MM DD HH mm ss A` 조합의 사용자 형식, ISO 8601과 엑셀 일련번호를 읽는다. 날짜만 있는 값은 시간대를 바꾸지 않는다. `03/04/2027`처럼 월과 일을 가릴 수 없으면 `order`를 정할 때까지 `DATE_AMBIGUOUS` 오류와 두 해석을 알린다.
- 셀의 오류 코드는 `REQUIRED`, `NUMBER_INVALID`, `DATE_INVALID`, `DATE_AMBIGUOUS`, `BOOLEAN_INVALID`, `OPTION_UNKNOWN`, `NULL_NOT_ALLOWED`, `EMPTY_NOT_ALLOWED`, `FORMULA_WITHOUT_RESULT`, `CELL_ERROR`, `TEXT_TOO_LONG`, `KEY_MISSING`, `KEY_DUPLICATE`, `KEY_EXISTS`, `KEY_NOT_FOUND`, `KEY_AMBIGUOUS`(기존 자료에 같은 키가 둘 이상이다)다.
- 누락한 필드는 기존 값을 그대로 둔다. 새 행에서는 `default`나 `null`이 된다.

## 설정에 이름 붙여 저장하기

```js
presets: { store: { list, save, remove }, scopes: ["private", "shared"] },
```

`presets: true`면 `storage`의 사용자와 메뉴마다 이 기기에 저장한다. 인쇄와 파일의 창에 «저장한 설정»이 생긴다. 고르기, 새로 저장, 바꾼 내용 저장, 지우기, 기본값으로 되돌리기와 JSON으로 옮기기를 한다.

- 담는 것은 설정과 열의 키뿐이다. 행의 값, 조건, 내보내는 이유는 담지 않는다.
- 저장한 뒤 없어지거나 볼 수 없게 된 열은 빼고 알린다. 모르는 새 판의 파일은 쓰지 않는다.
- 공통 프리셋은 앱의 저장소에서만 쓴다. `editable: false`면 고르거나 복제만 한다.

## 감사와 이벤트

감사의 `action`에 `import`(시작, 완료, 일부, 거부와 실패. `count`는 반영한 행 수, `scope`는 방식)를 더하고 `export`의 `scope`에는 `csv:selected`처럼 형식과 범위를 적는다. 이벤트 `import`는 건수 `{ mode, added, changed, removed, failed }`를 담고, 브라우저 처리 표에서는 `rows: { added, changed, removed }`로 바뀐 행도 함께 넘긴다. 확인 이벤트 `beforeImport`는 `{ mode, added, changed, removed }`를 담아 반영하기 직전에 부른다. 파일 이름과 값은 담지 않는다.

## 오류 코드

| 코드 | 뜻 |
|---|---|
| `EXPORT_LIMIT` | 경로에 정한 최대 건수를 넘었다. |
| `EXPORT_REASON_REQUIRED` | 사유를 적지 않았다. |
| `EXPORT_FILE_INVALID` | 고른 옵션으로 파일을 만들 수 없다. |
| `EXPORT_UNLOADED` | 아직 받지 않은 행이 있어 브라우저에서 파일을 만들 수 없다. |
| `FILE_TOO_MANY` | 한 번에 고를 수 있는 파일 수를 넘었다. |
| `FILE_TIMEOUT` | 처리 시간을 넘겨 멈췄다. |
| `FILE_ENGINE_FAILED` | 파일 엔진을 내려받거나 실행하지 못했다. |
| `IMPORT_CHANGED` | 확인한 뒤에 원본이 바뀌었다. 다시 견준 결과를 보인다. |

셀 오류에는 앱의 검사 함수가 막은 `INVALID`와 검사 함수가 실패한 `CHECK_FAILED`가 더 있다.

| 파일을 읽고 쓸 때의 코드 | 뜻 |
|---|---|
| `FILE_TYPE_UNSUPPORTED` | 지원하지 않는 형식. XLS처럼 알아볼 수 있으면 `detail`에 형식을 적는다. |
| `FILE_TYPE_MISMATCH` | 확장자와 내용이 다르다. |
| `FILE_ENCRYPTED` | 암호가 걸렸다. |
| `FILE_DAMAGED` | 손상됐거나 압축 구조가 비정상이다. |
| `FILE_TOO_LARGE` | 한도를 넘었다. `limit`에 넘은 항목의 이름을 적는다. |
| `FILE_ENCODING_INVALID` | 고른 인코딩으로 읽거나 쓸 수 없다. `at`에 첫 위치를 적는다. |
| `FILE_JSON_INVALID` | JSON이 아니거나 지정한 경로에 배열이 없다. |
| `FILE_EMPTY` | 읽을 행이 없다. |

오류에 셀 값을 담지 않는다. 읽는 한도의 기본값은 파일 50MB, 압축을 푼 크기 500MB, 압축률 200배, 시트 100개, 행 200,000개, 열 500개, 셀 6,000,000개와 글자 32,767자다. `importing.limits`로 바꾼다. 30초를 넘으면 `FILE_TIMEOUT`으로 멈춘다. Web Worker를 만들 수 없는 환경에서는 시간 제한을 적용하지 못한다.

## 화면에서 이렇게 동작한다

- 파일을 표 위로 끌면 놓을 자리를 표 전체에 보인다.
- 파일을 열면 시트, 머리글 행과 열 연결을 먼저 추측하고, 모두 분명하면 바로 확인 화면을 연다. 앞 단계는 언제든 되돌아갈 수 있다.
- 이름이 비슷하기만 한 열은 추천만 하고 연결하지 않는다.
- 확인 화면은 오류가 있는 행부터 보이고, 그 자리에서 값을 고치거나 행을 뺀다.
- 원본 글자와 바뀐 값이 다를 때만 원본을 함께 보인다.
- 반영 단추에 결과를 적는다. «97행 추가, 3행 제외»
- 전체 교체는 지울 행을 보이고 건수를 다시 확인한 뒤에만 실행한다.
- 내보내기 창에는 형식과 범위만 먼저 보이고, 인코딩 같은 옵션은 접어 둔다.
- CSV의 식별자가 다른 프로그램에서 숫자로 바뀔 수 있으면 XLSX를 권한다.
