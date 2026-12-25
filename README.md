# omgr

**Oh My Grid for Rust.** 웹에서 쓰는 오픈소스 데이터 그리드다. 배열이나 서버의 자료를 넣으면 검색하고, 정렬하고, 고치고, 엑셀로 주고받는 표가 된다.

- **어디에나 붙는다.** 일반 JavaScript로 쓰고 React, Vue, Svelte와 Angular 연결도 들어 있다.
- **많은 자료도 다룬다.** 계산은 Rust로 만든 WebAssembly가 하고 화면에는 보이는 만큼만 그린다.
- **필요한 만큼만 켠다.** 열과 자료만 주면 목록이 되고, 편집·파일·차트는 옵션으로 켠다.

> 0.22.0이다. 정식 버전 전이라 다음 판에서 이름과 동작이 바뀔 수 있다. 도입하기 전에 [지원 환경과 제한](docs/support.md)을 확인한다.

## 무엇을 할 수 있나

| 하고 싶은 일 | 되는 것 |
|---|---|
| **찾기** | 빠른 검색(초성 포함), 상세 조건, 여러 열 정렬, 쪽 넘기기나 이어 보기 |
| **보기** | 열 너비·순서·고정, 배지와 막대 셀, 조건부 서식, 밝고 어두운 테마, 휴대폰 카드 |
| **고치기** | 셀 편집과 검증, 엑셀 붙여넣기, 자동 채우기, 실행 취소, 수식 |
| **분석하기** | 묶기와 소계, 계층, 피벗, 차트, 행 비교 |
| **주고받기** | XLSX·CSV·JSON 가져오기와 내보내기, 인쇄, 오래 걸리는 작업 관리 |
| **함께 쓰기** | 저장한 보기 공유, 실시간 갱신, 잠금과 충돌 확인 |
| **지키기** | 행과 셀 권한, 값 가리기, 원문 열람 기록, 반출 한도 |

## 예제로 먼저 보기

[rustup](https://rustup.rs)과 Node 22 이상이 필요하다.

```sh
git clone https://github.com/demolabskr/omgr.git
cd omgr
npm install          # 의존성을 받고 dist에 빌드한다
./cargo.sh run -p omgr-example-orders -- --port 4173
```

`http://127.0.0.1:4173/`을 열면 가상 주문 1,250건이 나온다. 편집, 피벗, 차트 같은 화면의 주소는 [예제 설명](examples/orders/README.md)에 있다. Windows에서는 `./cargo.sh` 대신 `cargo`를 쓴다.

## 내 프로젝트에 넣기

npm 레지스트리에는 올리지 않는다. GitHub 주소로 설치하고 태그나 커밋으로 판을 고정한다. 설치할 때 소스에서 빌드하므로 rustup이 있어야 하고 처음에는 몇 분이 걸린다. [빌드한 묶음](docs/getting-started.md#설치)을 받으면 rustup이 없어도 된다.

```sh
npm install "git+https://github.com/demolabskr/omgr.git#v0.22.0"
```

열과 자료를 주면 표가 된다.

```js
import { createGrid } from "omgr";
import "omgr/omgr.css";

await createGrid(document.querySelector("#orders"), {
  rowKey: "code",
  columns: [{ key: "code", title: "주문 코드" }, { key: "quantity", title: "수량", type: "number" }],
  rows: [{ code: "A-001", quantity: 3 }, { code: "A-002", quantity: 12 }],
});
```

`rowKey`는 행마다 다른 문자열이 있는 속성이다. 기능은 옵션을 더해 켠다.

```js
await createGrid(document.querySelector("#stock"), {
  rowKey: "code",
  columns: [
    { key: "code", title: "품번", pin: "left" },
    { key: "place", title: "창고" },
    { key: "quantity", title: "수량", type: "number", editable: true, rules: { min: 0 } },
  ],
  rows,
  editing: true,                    // 셀 편집, 붙여넣기, 실행 취소
  exporting: true,                  // XLSX, CSV, JSON 내보내기
  group: ["place"],                 // 창고마다 묶기
  aggregates: { columns: { quantity: ["sum"] } },
});
```

자료가 많아 서버에서 쪽마다 받으려면 `rows` 대신 `loadPage`를 준다. [시작하기](docs/getting-started.md#서버에서-받는-표)에 예제가 있다.

## 더 알아보기

- [시작하기](docs/getting-started.md): 서버 연결, 상세 화면, 보안 정책처럼 처음에 막히는 것
- [안내서 목차](docs/README.md): 기능별 옵션과 동작
- [프레임워크 연결](docs/frameworks.md): React, Vue, Svelte, Angular
- [Rust 서버에서 쓰기](docs/rust.md): 같은 검색과 파일 규칙을 서버에서 쓰는 방법
- [변경 이력](CHANGELOG.md)

모든 옵션과 메서드의 형식은 TypeScript 선언(`index.d.ts`)에 설명과 함께 있어 편집기에서 바로 보인다.

## 함께 만들기

오류나 제안은 [이슈](https://github.com/demolabskr/omgr/issues)에 남긴다. 고쳐서 보내려면 [기여 안내](CONTRIBUTING.md)를 본다.

## 라이선스

[MIT](LICENSE)
