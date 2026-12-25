# 실시간과 함께 편집

[안내서 목차](README.md)

서버에서 온 변경을 바로 보이고, 여러 사람이 같은 표를 고칠 때 잠금과 접속자를 보인다.

## 연결

```js
import { followSocket, followEvents, followStream } from "omgr";

const link = followSocket(grid, "wss://example.test/live", { resume: true });
```

| 함수 | 연결 |
|---|---|
| `followSocket(grid, url, options)` | WebSocket |
| `followEvents(grid, url, options)` | SSE. `event`로 이름을 고른다. |
| `followStream(grid, open, options)` | 앱이 만든 연결. `open({ position, ready, message, lost })`가 닫는 함수를 돌려준다. `message`에는 글자나 객체를 준다. |

돌려받은 `link`를 부르면(`link()`) 그만둔다. 그 밖에 아래를 쓴다. 한 표에는 연결 하나만 둔다.

| 이름 | 내용 |
|---|---|
| `link.state` | `connecting`, `online`, `waiting`, `stopped` |
| `link.position` | 마지막으로 받은 처리 위치 |
| `link.attempts` | 이어지지 않고 거듭 시도한 횟수 |
| `link.reconnect()` | 기다리지 않고 다시 잇는다. 앞의 연결과 예약한 시도는 버린다. |
| `link.send(data)` | WebSocket으로 보낸다. 이어지지 않았으면 `false`다. |

| 옵션 | 내용 |
|---|---|
| `read(message)` | 받은 메시지를 아래 모양으로 바꾼다. |
| `resume` | `true`면 끊긴 뒤 이을 때 주소에 `from=<처리 위치>`를 붙인다. 함수 `(url, position) => url`로 바꿀 수 있다. |
| `retry` | `{ first: 1000, longest: 30000, factor: 2, spread: 0.2 }`. `spread`는 여럿이 한꺼번에 잇지 않도록 흩는 비율이다. |
| `silence` | 이 시간(ms) 동안 아무것도 오지 않으면 끊긴 것으로 본다. 기본은 보지 않는다. |
| `onError(error)` | 읽을 수 없는 메시지 |

### 메시지

```ts
{
  id?: string,                 // 같은 묶음을 두 번 반영하지 않는다
  position?: string | number,  // 이 메시지까지의 처리 위치
  after?: string | number,     // 바로 앞 메시지의 처리 위치
  changes?: Change[],          // applyChanges의 변경
  reset?: true,                // 이어 줄 수 없으니 다시 조회하라
  access?: true,               // 권한이 바뀌었으니 다시 확인하라
  locks?: Lock[],              // 지금 다른 사람이 가진 잠금 전부
  presence?: { count: number, people?: Person[] }
}
```

- `after`가 마지막으로 받은 위치와 다르면 빠진 것이 있다고 보고 표를 다시 조회한다.
- 위치를 주지 않는 서버에는 이을 때마다 표를 다시 조회한다.
- 처음 이었을 때도 한 번 조용히 다시 조회한다. 표를 조회한 뒤 이을 때까지의 변경은 어느 쪽에도 없기 때문이다.
- 이미 받은 위치나 `id`가 다시 오면 건너뛴다. 반영하지 못한 변경이 있으면 표를 다시 조회한다.
- 표를 떼어 둔 동안 온 메시지는 받지 않은 것으로 보고, 다시 붙이면 그 자리부터 이어 받는다.
- 권한의 변경은 대기 중인 변경보다 먼저 반영한다. 화면은 앞선 잠금과 접속자를 지우므로 서버는 `access` 뒤에 둘을 다시 보낸다.
- 받았지만 아직 그리지 않은 변경은 끊겨도 남는다. 그래서 이어 받을 자리는 마지막으로 **받은** 위치다.
- 서버는 받는 사람이 볼 수 없는 행, 열과 접속자를 메시지에서 빼야 한다.

앱이 연결을 직접 다루면 `setConnection`, `applyChanges`, `setLocks`, `setPresence`를 부른다. `setConnection("online", { resumed: true })`는 끊긴 동안의 변경을 이어 받았다는 뜻이다. 저장하지 않은 변경이 있으면 그래도 권한과 판을 다시 확인한 뒤 저장한다.

## 부하

```ts
live: { pace: 100, background: 5000, limit: 10000 }
```

| 이름 | 내용 |
|---|---|
| `pace` | 그리는 간격의 하한(ms). `now`에서도 이보다 자주 그리지 않는다. 첫 변경은 바로 그린다. |
| `background` | 보이지 않는 탭에서 모아 두는 시간(ms). `0`이면 돌아올 때까지 그리지 않는다. |
| `limit` | 그리지 않은 변경의 한도. 넘으면 버리고 표를 다시 조회한다. |

변경은 하나도 건너뛰지 않고 순서대로 자료에 넣고, 화면만 마지막 값으로 한 번 그린다. `getLive()`가 `{ received, applied, skipped, waiting, draws, resyncs, delay: { last, average, longest } }`를 돌려준다. `skipped`는 오래됐거나 볼 수 없어 쓰지 않은 변경이고, `delay`는 받은 때부터 그릴 때까지의 시간(ms)이다.

## 잠금

```ts
editing: { lock: { scope: "row", acquire, renew, release, idle: 300000 } }
```

| 이름 | 내용 |
|---|---|
| `scope` | `cell`, `row`(기본), `grid`나 `({ key, column, row }) => string` |
| `acquire({ requestId, targets }, { signal })` | `{ locks: Lock[], refused: { target, by }[] }`를 돌려준다. |
| `renew({ ids }, { signal })` | 지금도 가진 것만 `{ locks }`로 돌려준다. |
| `release({ ids })` | 놓는다. 답은 기다리지 않는다. |
| `idle` | 이 시간(ms) 동안 쓰지 않으면 놓는다. `0`이면 놓지 않는다. |

```ts
type Target = { key: string | null, column: string | null, name: string | null };
type Lock = { id: string, key?: string | null, column?: string | null, name?: string | null, keys?: string[], columns?: string[], ttl?: number, by?: { id?: string, name?: string } };
```

- `cell`은 행과 열, `row`는 행, `grid`는 빈 대상, 함수는 그 이름을 `name`에 담아 보낸다. 앱이 정한 범위가 덮는 행과 열은 서버가 `keys`와 `columns`로 돌려준다. 청한 대상의 `key`, `column`과 `name`도 그대로 적어 어느 대상의 답인지 알린다. 적지 않으면 모든 행이나 모든 열이다.
- `ttl`은 앞으로 남은 시간(ms)이다. 화면과 서버의 시계가 달라도 된다. 절반이 지나면 연장한다.
- 저장 함수는 `save({ requestId, changes, locks })`로 가진 잠금의 식별자를 함께 받는다. **서버는 저장할 때 다른 사람의 잠금과 판을 다시 확인해야 한다.** 거절한 행은 `{ status: "failed", code: "LOCKED" }`로 답한다.
- 같은 대상을 다시 청하면 서버는 새 `id`를 준다. 앞의 청을 놓는 요청이 늦게 닿아도 새 잠금이 남게 하기 위해서다.
- 새 행에는 잠금을 걸지 않는다. 지울 때는 행 전체를 잠근다.
- 잠금을 얻지 못한 변경은 `failed`로 남고 «다시 시도»로 다시 잠근다. 변경은 사라지지 않는다.
- `setLocks(locks)`는 다른 사람이 가진 잠금 전부를 바꾼다. 내가 가진 것이 섞여 있으면 뺀다.

얻지 못하면 `LOCKED`(다른 사람이 고치는 중), 확인하지 못하면 `LOCK_FAILED`로 알린다.

## 접속자

```ts
presence: { me: "user-1", share: ["cell", "editing", "range"], send: (state) => link.send({ presence: state }) }
```

| 이름 | 내용 |
|---|---|
| `show` | 보일 것. `count`, `list`, `cell`, `editing`, `range`, `name`, `image` 가운데 고른다. 기본은 모두다. |
| `share` | 내 상태에서 보낼 것. 기본은 아무것도 보내지 않는다. |
| `send(state)` | `{ cell: { key, column } | null, editing: boolean, range: { rows: string[], columns: string[] } | null }` 가운데 `share`에 든 것을 받는다. 200ms마다 한 번까지 부른다. |

```ts
type Person = { id: string, name?: string, image?: string, color?: string, cell?: { key, column } | null, editing?: boolean, range?: { rows, columns } | null };
setPresence({ count, people })
```

- `count`는 나를 포함한 수다. `people`이 없으면 수만 보인다. 이름을 받지 못한 사람은 «다른 사용자»로 보인다.
- `color`가 없으면 `id`로 정한다. 같은 사람은 언제나 같은 색이다.
- 볼 수 없거나 가린 열, 지금 받지 않은 행의 위치는 그리지 않는다. 범위가 한 번에 1,000행을 넘으면 보내지 않는다.
- `image`는 앱의 보안 정책이 허용한 주소여야 한다. 그리지 못하면 이름의 첫 글자를 보인다.

## 화면에서 이렇게 동작한다

- 잠금은 켜지 않으면 쓰지 않는다. 기본은 저장할 때의 [충돌 검사](editing.md#충돌)다.
- 편집기를 먼저 열고 잠금을 확인한다.
- 잠금을 얻지 못하면 편집기를 닫고 누가 고치는지 알린다. 이미 친 글자는 저장하지 않은 변경으로 남긴다.
- 남이 잠근 셀에는 자물쇠를 보이고 편집기를 열지 않는다.
- 저장하지 않은 변경이 있는 동안 잠금을 이어 가고, 오래 쓰지 않으면 놓는다. 변경은 남기고 저장할 때 다시 잠근다.
- 끊겼다 이어지면 앞의 잠금을 쓰지 않는다.
- 끊긴 지 2초가 지나면 «지금 연결» 단추가 든 안내를 표 아래에 보인다. 그 전에는 상태 표시줄에만 보인다. 남은 시간은 세지 않는다.
- 다시 보이는 탭이나 다시 이어진 네트워크에서는 기다리지 않고 바로 잇는다.
- 이어 받을 수 있으면 표를 다시 조회하지 않는다.
- 뒤에 있는 탭은 모아 두었다가 돌아올 때 한 번에 그린다.
- 접속자의 표시는 테두리와 이름표로 한다. 색만 쓰지 않는다.
- 이름표는 고치는 셀에만 늘 보이고, 짚기만 한 셀은 마우스를 올릴 때 보인다.
- 접속자의 위치는 표를 움직이지 않는다. 목록에서 이름을 눌러야 그 행으로 간다.
