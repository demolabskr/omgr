# 변경 이력

공개 API와 동작이 바뀐 내용을 판마다 남긴다. 정식 버전(1.0) 전에는 하위 호환을 보장하지 않는다.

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
