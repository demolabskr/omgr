# 기여 안내

[프로젝트 소개](README.md) | [안내서](docs/README.md)

## 준비와 검사

[rustup](https://rustup.rs)과 Node 22 이상이 필요하다. Rust 판은 `rust-toolchain.toml`에 고정되어 있다.

```sh
npm run setup    # 처음 한 번: 시험과 예제의 의존성, 시험용 Chromium
npm run check    # 형식, 린트, Rust·JavaScript 시험, 빌드, 타입과 브라우저 시험
```

| 명령 | 쓸 때 |
|---|---|
| `npm run build` | 패키지를 `dist`에 만든다. JavaScript를 esbuild로 묶고 외부 라이브러리의 고지를 모은다. |
| `npm run check:browsers` | 초점, 스크롤, 클립보드나 끌기를 고쳤을 때 Firefox와 WebKit에서도 확인한다. 먼저 `npm run setup -- --browsers`로 받는다. |
| `npm run visual` | 화면을 기준 그림과 비교한다. 달라진 그림은 `tests/visual/output/`에 남는다. 의도한 변경이면 `npm run visual -- --update`로 기준을 바꾼다. |
| `npm run bench`, `bench:formulas`, `bench:save` | 성능을 잰다. |
| `npm run release` | 릴리스에 붙일 묶음과 SHA-256을 만든다. `-- --try`면 태그 없이 만들어 본다. |
| `npm run themes` | 테마 편집 도구를 연다. |

화면 비교의 기준 그림은 macOS의 Chromium에서 만들었다. 글꼴이 다른 환경에서는 그 환경의 기준을 먼저 만든다.

cargo는 `./cargo.sh`로 부른다(Windows에서는 `cargo`). 빌드 결과를 다른 디스크에 두려면 `.build.env`(Git 제외)에 `CARGO_TARGET_DIR` 같은 환경 변수를 적는다.

## 변경을 보내는 순서

1. `dev`에서 작업한다. 외부에서 보낼 때는 포크한 저장소의 브랜치를 쓴다.
2. 동작을 바꾸면 시험을 함께 고치고, 공개 API가 바뀌면 `crates/omgr-web/js/index.d.ts`, 해당 안내서와 [변경 이력](CHANGELOG.md)도 고친다.
3. `npm run check`를 통과시킨다.
4. `main`으로 풀 리퀘스트를 연다. `main`에는 직접 올리지 않는다. 올린 뒤에 저절로 도는 검사가 없으므로 3번의 결과를 풀 리퀘스트에 적는다.

## 판과 태그

- 공개한 커밋은 지우거나 고쳐 쓰지 않는다. 앱이 커밋이나 태그로 판을 고정해 쓰기 때문이다. `main`과 `dev`에 강제로 올리지 않는다.
- 판을 낼 때는 `package.json`, `Cargo.toml`과 `crates/omgr-web/js/version.js`의 버전을 함께 올리고, 변경 이력에 더한 것, 바꾼 것과 옮길 때 할 일을 적는다.
- `main`에 합친 커밋에 `v0.22.0`처럼 버전과 같은 태그를 단다. 올린 태그는 다른 커밋으로 옮기지 않는다. 고칠 것이 있으면 다음 판을 낸다.
- 태그한 커밋에서 `npm run release`를 실행한다. `release/`에 생긴 `omgr-<버전>.tgz`와 `.sha256`을 그 태그의 GitHub 릴리스에 붙인다. 안내서가 이 주소를 가리키므로 태그와 함께 올린다. 붙인 파일은 바꾸지 않는다.

## 저장소 구조

| 위치 | 내용 |
|---|---|
| `crates/omgr-query` | 검색, 조건, 정렬, 집계, 묶기, 피벗과 마스킹 규칙. 서버와 브라우저가 함께 쓴다. |
| `crates/omgr-core` | 표의 상태. 조회 순서, 쪽, 선택, 셀 이동, 열 배치, 스크롤 위치와 편집 |
| `crates/omgr-file` | XLSX, CSV와 JSON 엔진 |
| `crates/omgr-formula` | 수식 엔진 |
| `crates/omgr-web`, `omgr-file-web`, `omgr-formula-web` | 위의 것을 WebAssembly로 묶는 연결부. 화면을 그리는 JavaScript는 `crates/omgr-web/js`, 조회의 JSON Schema는 `crates/omgr-web/schema`에 있다. |
| `examples/orders` | 가상 주문 예제와 서버 |
| `examples/frameworks`, `examples/angular` | 프레임워크별 예제 |
| `examples/filter-plugin` | Rust로 만든 필터 플러그인 |
| `tests/e2e`, `tests/visual` | 브라우저 시험과 화면 비교 |
| `tools/theme-editor` | 테마 편집 도구 |

## 지킬 것

- omgr는 특정 업무와 프레임워크에 매이지 않는다. 특정 회사의 계정, 주소와 디자인을 공통 코드에 넣지 않는다. 예제와 시험에는 가상 자료만 쓴다.
- 문서, 주석과 커밋 메시지는 한국어로 쓴다.
- 조회 규칙을 바꾸면 서버와 브라우저가 같은 자료에서 같은 결과를 내는지 함께 확인한다.
- 화면에서 막은 일도 서버가 다시 확인해야 한다는 점을 문서와 예제에 유지한다.

### Rust 코드

| 대상 | 기준 |
|---|---|
| 역할 | 정렬, 선택, 집계와 수식은 DOM, 네트워크와 저장소 없이 시험할 수 있게 만든다. 브라우저 이벤트와 JavaScript 값의 변환은 연결부가 맡는다. |
| 타입 | 헷갈리기 쉬운 값은 타입으로 나누고 상태와 실패 사유는 열거형으로 표현한다. 밖에서 필요한 것만 공개한다. |
| 오류 | 일어날 수 있는 실패는 `Result`로 돌려준다. `unwrap`, `expect`와 `panic`을 쓰지 않는다. 오류와 로그에 셀 값이나 인증 정보를 남기지 않는다. |
| 수치 | 행 수와 순번을 바꿀 때 범위를 넘는지 확인한다. 십진수 계산에서 표시 형식 때문에 정밀도를 잃지 않게 한다. |
| 의존성 | 표준 라이브러리와 이미 쓰는 것으로 먼저 해결한다. 더할 때는 용도, 라이선스와 WebAssembly 크기를 확인한다. |

성능을 고쳤으면 같은 조건에서 잰 앞뒤 결과를 함께 남긴다.
