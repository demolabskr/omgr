# 권한과 보호

[안내서 목차](README.md)

기능, 행과 셀마다 할 수 있는 일을 정하고, 값을 가리고, 기록을 남긴다. **화면의 권한은 쓸 수 없는 일을 미리 막을 뿐이다. 서버가 같은 판정을 다시 해야 한다.**

## 권한

```ts
permissions: { read: true, detail: true, copy: true, export: false, search: true, sort: true, filter: true, share: false, reveal: true, create: false, edit: false, delete: false, paste: false, import: false, print: false, commands: { approve: false } }
columns: [{ key: "phone", permissions: { copy: false, sort: false } }]
can: ({ action, key, row, column }) => action !== "detail" || row.owner === "kim"
```

- 빠진 값은 허용이다. 옵션, 서버 응답의 `permissions`, 열의 `permissions`, 응답의 행별 판정과 `can` 가운데 하나라도 거부하면 막는다.
- 열에는 `copy`, `export`, `search`, `sort`, `filter`, `reveal`, `edit`를 지정한다. `sortable: false` 같은 열 옵션도 함께 적용한다.
- `can`이 받는 `action`은 `detail`, `copy`, `select`, `reveal`과 `commands`의 이름이다. 행을 그릴 때와 실행하기 직전에 부른다. `true`가 아니거나 던지면 거부다. `row`는 가린 값이 든 사본이고, 행이 정해지지 않은 자리에서는 없다. JSON 설정에서는 등록한 이름을 쓴다.
- 앱의 명령은 메뉴처럼 자리가 정해졌으면 그 행이나 셀을, 툴바와 단축키에서는 고른 행을 모두 본다. 고른 행이 없으면 현재 셀이다. 고른 행 가운데 하나라도 막혔으면 실행하지 않는다. 쪽을 넘겨 보이지 않는 행은 마지막에 본 판정을 따르고, 받은 적이 없는 행은 서버가 판정한다.
- 고를 수 없는 행은 «모두 선택»에서도 뺀다. 아직 받지 않은 행은 받을 때 빼고, 그 전에 실행한 작업은 서버가 판정한다.
- 서버는 응답의 `access`에 행별 판정을 싣는다. `{ [행 키]: { deny: ["detail"], cells: { amount: ["copy"] } } }`. 판정에 쓴 비공개 값은 보내지 않는다.
- `commands`에 `false`를 준 명령은 툴바, 메뉴, 단축키와 `runCommand`에서 없는 것으로 본다. 기본 명령에도 쓴다. `copy`를 막으면 브라우저의 복사 키로도 셀을 가져가지 못한다.
- 앱이 그린 셀의 입력란은 그 셀의 복사 권한을, `renderDetail`이 그린 상세는 그 행의 복사 권한을 따른다. 상세에서는 어느 열의 값인지 알 수 없으므로 복사를 막은 셀이 하나라도 있으면 상세 전체를 막는다.
- 열의 `filter`가 `false`면 상세 조건뿐 아니라 그 열의 간편 필터도 숨기고 `setFilter`를 거절한다. `sort`나 `filter`를 막은 열도 개발자가 정한 처음 정렬과 조건에는 쓸 수 있다. 그 열이 든 처음 조건은 언제나 맨 앞에 남고 사용자는 나머지만 바꾼다. 다른 열로 정렬하면 처음 정렬은 풀린다.
- `search: false`면 검색 칸과 최근 검색어를 없애고 `setSearch`를 거절한다. `sort`와 `filter`도 같다. 개발자가 정한 처음 조건은 그대로 쓴다. 이미 넣은 검색어나 조건이 있는데 권한이 없어졌으면 조건만 빼고 넓게 조회하지 않고 멈춰서 알린다. 정렬은 처음 정렬로 돌린다. 서버가 조회를 거절할 때 오류에 `permissions`를 함께 실으면 같은 규칙으로 처리한다. 서버가 개발자가 정한 처음 조건도 거절한다면 그 조건을 옵션에서 뺀다.
- `share: false`면 보기를 개인 범위로만 저장한다.

### 권한이 바뀔 때

`setPermissions(changes)`는 옵션의 권한 가운데 적은 것만 바꾼다. `recheckAccess()`는 서버의 권한이 바뀌었다는 통지를 받았을 때 부른다. 행, 원문, 선택과 보관한 자료를 바로 지우고 조회와 보기 목록을 다시 확인한다. 진행 중인 내보내기와 열린 메뉴, 도움말과 사유 창은 닫는다. 보던 조건과 쪽은 남긴다. 답을 받을 때까지 서버가 마지막으로 알린 제한을 그대로 둔다. 볼 수 있는 열, 권한이나 받은 행의 판정이 달라졌으면 «권한이 바뀌어 화면을 새로 불러왔습니다»를 알린다. 행의 판정은 앞뒤에서 모두 받은 행만 견주고, 답을 받지 못했으면 다음에 받은 답과 견준다. 늦게 온 응답은 버린다. 조회 권한을 잃은 화면은 `restoreAccess()`로만 다시 연다.

## 마스킹

```ts
columns: [{ key: "phone", mask: "phone" }, { key: "code", mask: { kind: "custom", keep: { end: 5 } } }]
```

| 종류 | 규칙 | 예 |
|---|---|---|
| `name` | 첫 글자와 끝 글자를 남긴다. 두 글자면 첫 글자만, 한 글자면 모두 가린다. | `김*수` |
| `phone` | 앞 자리와 끝 네 자리 | `010-****-5678` |
| `email` | 앞 두 글자와 도메인. 앞이 두 글자 이하면 모두 가린다. | `ab***@example.com` |
| `address` | 앞 두 마디 | `서울특별시 강남구 ****` |
| `account` | 첫 마디 | `123-****-****` |
| `text` | 길이도 숨긴다. | `******` |
| `custom` | `keep: { start, end }`만 남긴다. 함수를 주면 그 결과를 쓴다. | `****-4821` |

- 규칙은 `omgr-query`의 Rust 함수 하나다. 서버는 `omgr_query::mask(rule, value)`를, 브라우저는 내보낸 `mask(rule, value)`를 쓴다. 규칙에 맞지 않는 값은 `text`로 가린다. 가린 부분의 별표 수는 정해진 수만 쓰고 원래 길이를 드러내지 않는다.
- **서버 처리에서는 서버가 가려서 보낸다.** 응답의 `masked: { [행 키]: ["phone"] }`이나 `masked: ["phone"]`(모든 행)이 가린 셀을 알린다. 행마다 알릴 때 적지 않은 행은 가리지 않은 것이다. `masked`가 없으면 `mask`를 준 열은 모두 가린 것으로 보고, 그리드가 받은 값에 규칙을 한 번 더 적용한다. 이미 가린 값은 바뀌지 않는다. `mask`는 글자 열에만 쓴다.
- 브라우저 처리(`rows`, `loadRows`)에서는 받자마자 가린 값으로 바꾸고 원문을 보관하지 않는다. 다만 원문이 이미 브라우저까지 왔으므로 보호 수단으로 쓰지 않는다.
- 가린 열의 검색, 정렬과 조건은 가린 값으로만 한다. 서버 처리에서는 서버가 원문으로 찾지 않아야 한다. 찾으면 결과 건수로 원문을 알아낼 수 있다.

## 원문 열람

```ts
reveal: {
  load: ({ cells, reason, proof }, { signal }) => Promise<{ values: { key, column, value }[]; seconds?: number }>,
  verify: ({ cells, reason }, { signal }) => Promise<{ proof: string }>,   // 추가 인증이 필요할 때
  reason: "required",       // "none"(기본) | "optional" | "required"
  scope: "cell",            // "cell"(기본) | "row"
  seconds: 30,              // 5~600. 기본 30
}
```

- 눈 단추, 우클릭의 «원문 보기 또는 가리기»(`revealCell` 명령)와 메서드 `reveal(cells, { reason })`로 연다. 키보드에서는 Alt+Shift+V로 현재 셀을 연다. 같은 셀을 다시 열람하면 먼저 가리고 새로 요청한다. `hideRevealed()`는 모두 가린다.
- 사유는 200자까지다. `verify`가 실패하거나 취소되면 모두 가린 채로 둔다. `load`가 요청하지 않은 셀을 돌려주면 버린다. 일부만 돌려주면 그 셀만 연다.
- 남은 시간은 서버의 `seconds`와 옵션 가운데 짧은 쪽이다. 시간은 응답을 받은 때부터 세고, 멈춘 탭이 다시 움직이면 지난 시간을 먼저 확인한다.
- 원문은 행 자료와 따로 메모리에만 두고 셀의 글자로만 그린다. 툴팁, `title`, `data-` 속성, 복사, 상세 패널의 `row`, 보기, 보관한 자료와 이벤트에 넣지 않는다.
- 조회 조건이나 쪽이 바뀌거나, 권한이 바뀌거나, 창이 가려지거나, 표를 떼면 지우고 진행 중인 요청을 끊는다.

## 감사

```ts
audit: (entry) => send(entry)
interface AuditEntry { id: string; at: string; grid: string; action: string; result: "started" | "done" | "partial" | "denied" | "failed"; source: "user" | "api"; count?: number; code?: string; scope?: string; targets?: { key: string; column?: string }[]; reason?: string }
```

| `action` | 언제 |
|---|---|
| `query` | 조회의 성공과 실패. 건수를 담는다. 한 목록에서 스크롤하며 이어 받는 구간은 남기지 않는다. |
| `reveal`, `conceal` | 원문 요청의 결과와 다시 가린 때. `reveal`에만 `reason`이 있다. |
| `detail`, `copy`, `export` | 상세 열기, 복사한 셀 수, 내보내기의 시작·완료·실패. 파일을 저장했는지는 알 수 없어 `done`은 브라우저에 넘긴 때다. |
| `view.save`, `view.remove`, `view.apply` | 보기. `scope`에 공유 범위를 담는다. |
| `command` | 앱의 명령. `scope`에 명령의 이름을 담는다. 권한이 없는 기본 명령을 쓰려 한 시도도 여기에 남긴다. |
| `access` | 권한 회수와 재확인 |

- 거부한 시도는 같은 `action`에 `result: "denied"`로 남긴다. 화면에 없는 단추까지 알리지는 않고, 단축키와 API로 시도한 것만 남는다. 고를 수 없는 행을 고르려 한 시도는 `command`에 `scope: "toggleRow"`로, 거부한 조건 변경은 `query`에 바꾸려던 종류로 남긴다.
- `targets`는 `auditTargets: true`일 때만 담는다. 검색어, 셀 값, 클립보드와 파일 내용은 어떤 설정에서도 담지 않는다.
- `audit`이 던지거나 늦어도 사용자의 동작은 멈추지 않는다. 서버에서 확인한 기록이 언제나 기준이다. 이벤트 `omgr-audit`는 두지 않는다. 다른 스크립트가 엿듣지 않게 하기 위해서다.
- `grid`는 `storage.menu`, 없으면 `label`이다.

## 조회한 행의 보관

```ts
cache: { store: "session", seconds: 600 }     // "memory"(기본) | "session" | "local" | "indexed" | { read, write, remove }
```

- 화면 설정은 `storage`, 업무 자료는 `cache`로 따로 정한다. `cache`를 켜려면 `storage`의 사용자와 메뉴가 있어야 하고 `loadPage`에서만 쓴다.
- 보관한 자료를 확인 없이 먼저 보이지 않는다. 다음에 같은 조건으로 조회할 때 요청의 `cached: { resultId }`로 알리고, 서버가 권한과 판을 확인해 `{ unchanged: true, columns, permissions }`로 답하면 보관한 행을 쓴다. `access`를 빼고 답하면 보관할 때의 행별 판정을 쓴다. 자료가 바뀌었으면 서버는 평소처럼 행을 보낸다.
- 열이나 권한이 보관할 때와 다르면 버리고 `cached` 없이 다시 조회한다.
- 가린 값만 보관한다. 열람한 원문은 보관하지 않고, `mask`를 준 열을 서버가 가리지 않고 보낸 응답도 보관하지 않는다. 가리는 규칙이 바뀌면 앞서 보관한 것을 쓰지 않는다.
- 조건은 저장소의 이름에 그대로 쓰지 않고 요약한다. 요약 함수는 보안 연결(HTTPS나 `localhost`)에서만 쓸 수 있어, 그 밖에서는 보관하지 않는다.
- 다른 사용자로 열거나, 권한을 잃거나, 권한을 바꾸거나, `recheckAccess()`와 `resetAll()`을 부르면 지운다. 정한 시간이 지난 자료는 읽지 않고 지운다. 저장소가 가득 차면 보관하지 않고 이어 간다. 메뉴마다 스무 쪽까지다.
- 직접 연결한 저장소의 함수는 `read(name)`, `write(name, text)`, `remove(prefix)`이고 Promise를 돌려줄 수 있다. 느리거나 실패하면 보관한 것이 없는 것으로 본다.

## 화면에서 이렇게 동작한다

- 권한이 없는 기능은 단추와 메뉴에서 숨기고, 행이나 셀에 따라 갈리는 기능은 흐리게 둔다.
- 막힌 셀이 섞인 범위를 복사하면 그 칸을 비우고 몇 칸을 뺐는지 알린다.
- 가린 셀은 가린 글자 그대로 보이고, 열람할 수 있으면 셀에 눈 모양 단추를 둔다.
- 원문은 남은 시간을 셀에 표시하고 시간이 되면 저절로 가린다. 눈 단추를 다시 누르면 바로 가린다.
- 원문을 보는 동안에도 복사와 내보내기에는 가린 값을 쓴다.
- 창을 가리거나 다른 탭으로 옮기면 원문을 바로 가린다.
- 사유가 필요하면 그 셀 옆이 아니라 가운데 작은 창에서 한 번만 묻고, 같은 사유를 이어 쓸 수 있게 채워 둔다.
- 권한이 바뀌면 화면을 먼저 비우고 무엇을 다시 할 수 있는지 알린다. 제한된 열이나 값의 이름은 쓰지 않는다.
