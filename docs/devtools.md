# 개발 도구

[안내서 목차](README.md)

표가 무엇을 조회했고 어디에서 막혔는지 본다. 개발하는 동안에만 붙인다.

```js
import { attachDevtools } from "omgr/devtools";

const tools = attachDevtools(grid);
```

- 메서드 호출, 조회, 이벤트와 처리기의 결과, 걸린 시간, 상태, 플러그인과 잘못 쓴 옵션의 경고를 화면 아래에 보인다. 화면 없이 `log()`, `snapshot(grid)`, `plugins(grid)`, `warnings(grid)`와 `export()`로도 읽는다.
- **원문을 남기지 않는다.** 셀 값, 검색어, 행의 키와 서버의 문구는 종류와 개수로만 적는다. `setSearch(글자 3자)`처럼 보인다.
- `mode`를 적지 않으면 주소로 정한다. `localhost`, `*.test`, `127.*`와 파일로 연 페이지가 개발 모드다. 운영 모드에서는 화면을 띄우지 않고 `resume()`을 부르기 전에는 기록하지 않는다.
- `checkOptions(options)`는 표를 만들지 않고 옵션을 확인하고, `explainError(error)`는 오류 코드를 한국어나 영어로 설명한다. 언어가 달라도 코드는 같다.
- `detach()`하면 표에 건 것이 모두 사라진다.

붙이기 전의 조회는 기록하지 않는다. 피벗에는 안쪽 표(`omgr-grid`)를 넘긴다.
