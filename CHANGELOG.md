# 변경 이력

공개 API와 동작이 바뀐 내용을 판마다 남긴다. 정식 버전(1.0) 전에는 하위 호환을 보장하지 않는다.

## 0.22.0

### 더한 것

- 릴리스에 빌드한 묶음(`omgr-<버전>.tgz`)과 SHA-256을 붙인다. Rust 없이 설치하거나 `dist`만 꺼내 쓴다. [설치](docs/getting-started.md#설치)
- `maxSortKeys`. 함께 정렬할 수 있는 열의 수를 정한다. `multiSort: false`는 `maxSortKeys: 1`과 같다.
- `settings.columns`에 `{ visibility, width, order }`를 준다. 머리글을 끄는 조작은 남기고 설정 창의 항목만 뺀다. [설정 창의 열 목록](docs/appearance.md#설정-창의-열-목록)
- 지원하는 보안 정책을 [지원 환경](docs/support.md#보안-정책csp)에 적고 예제 화면 모두를 그 정책에서 시험한다.
- 서버가 검색어, 정렬 하나와 쪽 번호만 받을 때의 [옵션 예시](docs/data.md#읽기만-하는-서버-목록)

### 바꾼 것

- `checkboxes: false`면 Space와 우클릭 메뉴로도 행을 고르지 않는다. `rowClick: "select"`인 표와 `keys`로 직접 정한 키는 전과 같다.
- `ko-KR`, `th-TH`처럼 지역이 붙은 태그를 등록하지 않아도 지역을 뺀 언어의 문구로 받는다. 전에는 `OPTION_INVALID`였다.
- `messages`나 `states`로 상태의 제목만 바꾸면 내장 설명을 붙이지 않는다.
- 옮길 수 없는 열에는 설정 창의 순서 단추를 그리지 않는다.
- 저장한 정렬이 한도보다 길면 모두 지우지 않고 앞에서부터 남긴다.
- 배포 파일에 빌드한 컴퓨터의 경로를 남기지 않는다.

### 옮길 때 할 일

- 상태의 제목만 바꾸고 내장 설명을 그대로 쓰던 화면은 `status.<이름>.text`나 `description`을 함께 준다.
- 체크박스 없이 Space로 행을 고르게 하던 표는 `keys: { Space: "toggleRow" }`를 준다.
- 지역이 붙은 언어를 기본 언어로 잇느라 `registerLocale`에 별칭을 등록했으면 빼도 된다.
- 플러그인의 버전 범위가 `^0.21.0`이면 `^0.22.0`으로 고친다.

## 0.21.0

### 더한 것

- 커서로 이어 받는 목록. `paging: "cursor"`에서 `loadPage`가 `{ rows, next }`로 답한다. 전체 건수를 세지 않아도 되고 보는 동안 행이 더해져도 겹치거나 빠지지 않는다. [커서로 이어 받기](docs/data.md#커서로-이어-받기)
- 조회 요청과 응답의 JSON Schema. `omgr/schema/page-request.json`과 `omgr/schema/page-result.json`이다.
- 링크와 사진의 주소를 함수 없이 행의 필드로 정한다. `cell: { kind: "link", href: { field: "url" } }`
- WebAssembly에 든 외부 라이브러리의 고지를 `dist/THIRD-PARTY-NOTICES.txt`에 넣는다.
- 쓸 수 있는 가장 낮은 브라우저 판을 [지원 환경](docs/support.md#브라우저)에 적었다.

### 바꾼 것

- `dist`의 JavaScript를 묶었다. 첫 화면에서 받는 파일이 크게 줄었다. `omgr`, `omgr/react`처럼 가져오는 이름은 그대로다.
- `messages`와 `registerLocale`이 모르는 문구 키를 거절하지 않고 건너뛴다. 개발 도구는 `OPTION_UNKNOWN`으로 알린다. 글자가 아닌 값은 전과 같이 거절한다.
- 화면을 지우지 않고 다시 조회할 때와 인쇄할 때도 `requestId`가 0 이상의 정수다. 전에는 글자나 음수가 갔다.

### 옮길 때 할 일

- `dist/dom.js`처럼 공개하지 않은 파일을 직접 가져왔으면 `omgr`에서 가져온다. 이제 그 파일은 없다.
- 플러그인의 버전 범위가 `^0.20.0`이면 `^0.21.0`으로 고친다.
- 저장소를 직접 받아 빌드하면 먼저 `npm install`을 실행한다.

## 0.20.0

처음 공개하는 판이다. 할 수 있는 일은 [README](README.md)에, 확인한 환경과 알려진 제한은 [지원 환경과 제한](docs/support.md)에 있다.
