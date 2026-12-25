# 큰 파일과 작업

[안내서 목차](README.md)

많은 자료를 나눠 만들고 나눠 보내며, 오래 걸리는 작업을 목록에서 이어 본다.

## 어디에서 만들지

```ts
exporting: { run: { direct: 1000, worker: 10000, server: 100000 } }
```

- 행 수가 `direct` 이하면 화면, `worker` 이하면 Web Worker, `server` 이하면 서버, 그보다 많으면 서버 작업이다. 열이 많으면 기준을 그만큼 낮춘다. 20열까지는 행 수 그대로이고 그 뒤로는 셀 수가 같아지게 줄인다.
- 서버 처리 표는 건수와 관계없이 서버에서 만든다. 브라우저 처리 표는 서버 연결 함수가 있으면 `worker`를 넘을 때 서버로 보내고, 없으면 Web Worker에서 만든다.
- 내보내기 창에는 만드는 동안 «만들기 멈추기»가 있다. 창을 닫으면 아직 받지 않은 파일이 작업 목록으로 넘어가 이어서 만든다. `jobs`를 연결하지 않아도 `getExportStatus`와 `downloadExport`로 이어서 본다.

## 여러 파일로 나누기

```ts
exporting: { split: { rows: 100000, into: "files", maxBytes } }     // into: "files" | "sheets"
```

- `rows`는 머리글을 뺀 자료의 행 수다. 100,000행은 하나이고 100,001행은 둘이다. 파일이나 시트마다 머리글을 반복한다. XLSX는 엑셀의 한도(1,048,576행)를 넘지 않게 더 작게 나눈다. `maxBytes`를 넘는 파일은 반으로 나눠 다시 만든다.
- 파일이 둘 이상이면 ZIP 하나로 묶는다. 이름에는 `001`처럼 세 자리 순번을 붙인다. 자리는 `{partNumber}`로 정하고, 없으면 끝이다. 시트로 나누는 것은 XLSX에서만 된다. `split: false`면 나누지 않는다.
- Rust 서버는 `omgr-file`의 `Splitter`, `bundle`과 `part_names`로 같은 파일을 만든다.

## 작업

```ts
jobs: {
  list: ({ cursor?, limit }, { signal }) => Promise<{ jobs: Job[]; next?: string }>,
  get: ({ jobIds }, { signal }) => Promise<{ jobs: Job[] }>,          // 없으면 list를 다시 부른다.
  cancel, retry, regenerate: ({ jobId, requestKey }, { signal }) => Promise<Job>,
  download: ({ jobId }, { signal }) => Promise<{ blob: Blob; fileName: string }>,
  errors: ({ jobId }, { signal }) => Promise<{ blob: Blob; fileName: string }>,
  statuses: { [이름]: { title: string; as: 공통 상태 } },
  retries: 3, interval: 1500,
}
interface Job {
  jobId: string; kind: "export" | "import" | string; title: string; status: string;
  createdAt: string; finishedAt?: string; expiresAt?: string;
  progress?: number; done?: number; total?: number; remaining?: number;   // 남은 초. 서버가 추정할 수 있을 때만 준다.
  applied?: number; excluded?: number; position?: number;                  // 반영한 건수, 제외한 건수, 대기 순서
  asOf?: string; basis?: "request" | "run"; basisMissed?: boolean;
  downloads?: { used: number; max: number };
  can?: { cancel?: boolean; retry?: boolean; regenerate?: boolean; download?: boolean; errors?: boolean };
  attempt?: number; code?: string;
}
```

| 상태 | `status` | 상태 | `status` |
|---|---|---|---|
| 대기 | `queued` | 취소 완료 | `cancelled` |
| 준비 | `preparing` | 완료 | `done` |
| 처리 중 | `running` | 부분 완료 | `partial` |
| 생성 중 | `writing` | 실패 | `failed` |
| 압축 중 | `zipping` | 만료 | `expired` |
| 취소 요청 | `cancelling` | | |

- 진행 중인 상태는 대기, 준비, 처리 중, 생성 중, 압축 중, 취소 요청의 순서로만 나아간다. 드문드문 물어보므로 중간 상태는 건너뛸 수 있다. 끝난 작업은 바뀌지 않고, 완료와 부분 완료만 만료로 바뀐다. 취소를 청한 뒤에도 서버가 먼저 끝냈으면 완료가 될 수 있다.
- 늦게 온 답이 끝난 작업을 진행 중으로 되돌리지 않는다. 같은 작업을 다시 시작하면 서버가 `attempt`를 키워야 화면이 받아들인다.
- `can`이 없으면 상태로 정한다. 권한이 없는 작업은 서버가 목록에서 뺀다. 목록을 받다가 권한이 거부되면 화면은 받은 이름과 알림을 모두 지운다.
- 모르는 상태는 `statuses`의 `as`를 따르고, 거기에도 없으면 «처리 중»으로 보며 이름을 그대로 적는다.
- `expiresAt`이 지나면 화면은 바로 받기를 막는다. 권한, 만료와 횟수는 받을 때마다 서버가 다시 확인한다.
- 완료, 부분 완료와 실패는 작업마다 한 번만 알린다. 확인하는 사이에 끝나고 보관 기간까지 지났으면 만료를 알린다. 같은 결과를 다시 받거나 표를 옮겨 붙여도 다시 알리지 않는다. 화면을 연 뒤에 끝난 작업만 알린다.
- 브라우저에서 만드는 파일도 목록에 보인다. 이 작업은 창을 닫으면 사라지며 그 사실을 적는다.

## 재시도

- 작업의 동작, 작업의 상태 확인과 나눠 가져오기에 적용한다. 내보내기 창의 확인, 시작과 받기, 한 번에 보내는 가져오기는 사용자가 앞에 있으므로 바로 알리고 다시 시도하는 단추를 보인다.
- `NETWORK_ERROR`와 `SERVER_BUSY`만 저절로 다시 한다. 처음을 빼고 3번까지이고 간격은 2초, 6초, 18초에 조금씩 흩어 준다. 서버가 `retryAfter`(초)를 주면 그 시간 뒤에 한다.
- 검증 오류, 권한 거부와 그 밖의 오류는 저절로 다시 하지 않는다.
- 같은 일을 다시 할 때는 같은 `requestKey`를 쓴다.

## 기준 시점

```ts
exporting: { basis: "request" }     // "request" | "run"
```

내보내기 요청에 `basis`와 `split`을 담는다. 서버는 작업에 실제로 쓴 시각을 `asOf`로 답한다. 요청 시점을 재현하지 못했으면 `basisMissed: true`를 준다. 한 파일에 서로 다른 시점의 자료를 섞지 않는다. 이어서 만들 수 없으면 `EXPORT_SCOPE_CHANGED`로 실패하고 화면은 다시 확인하게 한다.

## 나눠 가져오기

```ts
importing: { chunk: 5000, across: ["all", "files", "rows"] }     // 하나면 글자로 적어도 된다. 처음 것이 기본이다.
apply: ({ requestKey, mode, rows, remove, keep, token, columns, part }, { signal }) => Promise<Applied>
part: { index: number; count: number; total: number; atomic: boolean }
```

- 서버 처리 표에서 보낼 행이 `chunk`보다 많으면 나눠 보낸다. 모든 구간의 `requestKey`는 같고 `part.index`는 0부터다. `remove`와 `keep`은 마지막 구간에만 담는다. 한 번에 보낼 수 있으면 `part`를 담지 않는다. 다만 여러 파일을 모두 맞아야 반영할 때는 구간이 하나여도 `part`로 `atomic`을 알린다.
- `part.atomic`이면 서버는 마지막 구간까지 받은 뒤 한 번에 반영하고, 그 전의 답은 `applied: 0`이다. 전체 교체와, `across: "all"`이면서 오류를 빼지 않는 가져오기가 여기에 든다. 하나라도 실패하면 아무것도 반영하지 않고 `failed`에는 틀린 행만 담는다.
- `atomic`이 아니면 구간마다 반영한다. 실패한 구간은 위의 재시도를 따르고, 그래도 안 되면 멈춘 구간부터 이어서 보낸다. 이미 답을 받은 구간은 보내지 않는다. 서버는 이어서 보낼 수 있는 동안 구간마다의 답을 기억해야 한다. 잊었으면 `IMPORT_CHANGED`로 답하고 화면은 남은 행을 다시 견준다. 답을 잃은 구간은 같은 `requestKey`와 `index`로 다시 묻고 서버는 앞의 답을 돌려준다. 답을 잃은 채 멈추면 반영됐는지 알 수 없다고 적는다.
- 보내는 중에 창을 닫으면 작업 목록에서 이어진다. 그 작업을 취소하면 보내던 구간까지 마치고 멈추며 «열기»로 다시 열어 이어 보낸다.
- 여러 파일은 `across`로 반영 단위를 정한다. `all`은 모두 맞아야 반영하고, `files`는 오류가 있는 파일을 통째로 빼고, `rows`는 오류가 있는 행만 뺀다. 확인 화면에 단위마다 반영할 행 수를 적고 사용자가 바꿀 수 있다. `across`를 정하지 않으면 셋을 모두 보이고, `errors`에 `"skip"`이 없으면 `all`만 쓴다. 전체 교체에는 `all`만 쓴다. 파일을 통째로 빼는 것은 확인할 때 찾은 오류까지다. 반영하는 사이에 서버가 새로 거절한 행은 그 행만 빠진다. 뺀 행은 반영한 뒤에 «남은 행 고치기»로 이어서 고친다.

## 승인 기다리기

`approveExport`가 바로 답할 수 없으면 `pending`을 돌려준다. 창에 누구의 승인을 기다리는지 보이고 `wait`초마다 같은 `ticket`으로 다시 묻는다. «승인됐는지 확인»을 누르면 바로 묻는다.

```js
approveExport: async ({ confirmationId, ticket, reason, kind }, { signal }) => {
  const answer = await askManager({ confirmationId, ticket, reason, kind, signal });
  if (answer.refused) throw new OmgrError("APPROVAL_REFUSED");
  return answer.token ? { approval: answer.token } : { pending: true, ticket: answer.id, by: "정보보호 담당", wait: 10 };
},
```

인쇄도 같은 함수를 쓰고 `kind: "print"`로 구별한다. 창을 닫으면 `signal`이 끊긴다. 승인을 믿을지는 파일을 만드는 서버가 정한다.

## 전체 작업 내역

```js
const center = await createJobCenter(document.querySelector("#jobs"), {
  jobs, grids: [orders, stock], scopes: ["mine", "all"],
});
```

표가 없는 화면에도 놓는다. 이름, 상태, 종류와 누구의 작업인지로 거르고 허용된 일만 한다. `grids`를 주면 그 화면에서 만드는 작업도 함께 보인다. 돌려받은 것에는 `element`, `refresh()`, `destroy()`가 있다.

`list`는 `search`, `states`, `kinds`, `scope`를 더 받는다. 서버가 걸러서 준다. `scope: "all"`을 볼 수 있는지도 서버가 확인한다.

| 작업의 값 | 뜻 |
|---|---|
| `owner` | 다른 사용자의 작업이면 그 이름 |
| `can.prioritize` | «먼저 처리»를 보인다. `jobs.prioritize`를 부른다. |
| `code` | 멈추거나 실패한 까닭. `JOB_STOPPED`(관리자), `JOB_TIMEOUT`, `JOB_FILE_TOO_LARGE`, `JOB_DAILY_LIMIT` |

목록의 답에 `limits: { active, rows, files }`를 넣으면 한도와 쓴 양을 보인다. 저마다 `{ used, max }`이고 `rows`와 `files`는 오늘 쓴 양이다. 한도는 서버가 지킨다.

## 알림

```js
jobs: { ...api, notify: { toast: "bottom", badge: true, browser: true, send: (notice) => portal.notify(notice) } },
```

| 길 | 기본 | 설명 |
|---|---|---|
| `toast` | 켬 | 표 위에 놓는다. `"top"`이나 `"bottom"`이면 창의 모서리에 띄운다. |
| `badge` | 켬 | 도구 모음의 진행 중인 수와 새 결과의 점 |
| `browser` | 끔 | 보안 연결에서만 된다. 토스트를 껐거나 화면이 가려져 있을 때 띄운다. |
| `send` | 없음 | 상위 시스템의 알림이나 메일에 잇는다. 셀 값은 넘기지 않는다. |

작업 목록이나 전체 작업 내역에서 보고 있던 작업은 알린 것으로 치고 어느 길로도 알리지 않는다. 같은 `list` 함수를 쓰는 표가 여럿이면 한 표만 알린다. 사용자가 화면을 닫은 뒤의 메일은 서버가 보내야 한다.

## 메서드, 명령과 오류 코드

- `openJobs()`는 작업 목록을 열고 `refreshJobs()`는 앱이 작업을 시작했을 때 다시 받는다. 명령은 `jobs`, 옆 패널의 이름도 `jobs`다.
- `components.toast`는 끝난 작업을 `{ text, kind: "job", actions }`로 받는다. 앱이 띄운 알림은 앱이 거둔다.
- 오류 코드는 `EXPORT_CANCELLED`, `SERVER_BUSY`, `JOB_NOT_FOUND`, `JOB_CONFLICT`와 `JOB_DOWNLOADS_USED`다. 연결 함수가 던지는 오류에 `retryAfter`(초)를 담을 수 있다.

## 이벤트와 감사

이벤트 `job`은 작업의 상태가 바뀔 때 `{ jobId, kind, status, code? }`를 담아 한 번씩 나간다. 감사의 `action`에는 `job.cancel`, `job.retry`, `job.regenerate`로, 내려받기는 `export`로 남긴다. 파일 이름과 값은 담지 않는다.

## 화면에서 이렇게 동작한다

- 실행 위치는 사용자에게 고르게 하지 않는다. 오래 걸리면 «창을 닫아도 계속 만듭니다»라고 알린다.
- 분할 기준을 넘으면 시작하기 전에 «10만 행씩 파일 12개, ZIP 하나»라고 적는다.
- 작업 단추는 작업이 하나라도 있을 때만 툴바에 보인다. 숫자는 진행 중인 수이고, 끝났는데 아직 보지 않은 작업은 점으로 알린다.
- 완료 알림에 «받기»를 둔다. 실패 알림은 저절로 사라지지 않는다.
- 취소를 누르면 «취소하는 중»으로 바꾸고, 서버가 멈췄다고 답한 뒤에만 «취소됨»으로 보인다.
- 자동 재시도를 기다리는 동안 «12초 뒤 다시 시도 (2/3)»와 «지금 다시 시도»를 보인다.
- 진행률을 모르면 막대 없이 단계와 건수만 적는다.
- 요청 시점의 자료를 쓰지 못했으면 완료 알림과 목록에 실제 기준 시각을 적는다.
- 나눠 가져오다 멈추면 반영한 건수와 남은 건수를 적고 «이어서 반영»을 보인다.
