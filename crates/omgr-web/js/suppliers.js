// 고른 앱만 쓰는 자료 공급. GraphQL, IndexedDB, WebAssembly 메모리와 변경을 밀어 주는 연결.

import { codeOf, OmgrError } from "./core.js";
import { RequestError, requestJson } from "./sources.js";

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

// ── GraphQL ───────────────────────────────────────────────────

/**
 * `loadPage`에 넣을 함수. 조회 요청을 변수 `request`로 보내고 답의 첫 필드를 쪽으로 읽는다.
 * 스키마가 다르면 `variables(request)`와 `read(data)`로 맞춘다.
 */
export function fromGraphql(url, { query, headers, variables = (request) => ({ request }), read = (data) => Object.values(data)[0] } = {}) {
  check(typeof query === "string" && query.trim() !== "", "query");
  return async (request, { signal }) => {
    const body = await requestJson(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...headers },
      body: JSON.stringify({ query, variables: variables(request) }),
      cache: "no-store",
      signal,
    });
    // GraphQL은 실패해도 200으로 답한다. 일부만 온 자료도 쓰지 않는다.
    const [problem] = Array.isArray(body?.errors) ? body.errors : [];
    if (problem) throw new RequestError(codeOf(problem.extensions, "SERVER_ERROR"), problem.extensions?.requestId, problem.extensions);
    if (typeof body?.data !== "object" || body.data === null) throw new RequestError("RESPONSE_INVALID");
    return read(body.data);
  };
}

// ── IndexedDB ─────────────────────────────────────────────────

const asked = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/** `loadRows`에 넣을 함수. 앱이 만든 데이터베이스를 읽기만 하고 없으면 만들지 않는다. */
export function fromIndexedDb({ database, store, index = null, range = null, limit } = {}) {
  check(typeof database === "string" && database !== "", "database");
  check(typeof store === "string" && store !== "", "store");
  check(limit === undefined || (Number.isInteger(limit) && limit > 0), "limit");
  return async ({ signal }) => {
    const opening = indexedDB.open(database);
    // 없는 데이터베이스를 빈 채로 만들어 두면 앱이 나중에 저장소를 만들지 못한다.
    opening.onupgradeneeded = () => opening.transaction.abort();
    const opened = await asked(opening).catch(() => { throw new RequestError("SOURCE_NOT_FOUND"); });
    try {
      signal.throwIfAborted();
      if (!opened.objectStoreNames.contains(store)) throw new RequestError("SOURCE_NOT_FOUND");
      const place = opened.transaction(store, "readonly").objectStore(store);
      if (index !== null && !place.indexNames.contains(index)) throw new RequestError("SOURCE_NOT_FOUND");
      return await asked((index === null ? place : place.index(index)).getAll(range, limit));
    } finally {
      opened.close();
    }
  };
}

// ── WebAssembly 메모리 ─────────────────────────────────────────

const NUMBERS = { i8: Int8Array, u8: Uint8Array, i16: Int16Array, u16: Uint16Array, i32: Int32Array, u32: Uint32Array, i64: BigInt64Array, u64: BigUint64Array, f32: Float32Array, f64: Float64Array };

/** 메모리의 자리를 넘거나 맞지 않는 주소는 RangeError가 된다. */
function readColumn(buffer, count, { kind, data, offsets, valid = null }) {
  const bits = valid === null ? null : new Uint8Array(buffer, valid, Math.ceil(count / 8));
  const isValid = (at) => bits === null || (bits[at >> 3] >> (at & 7) & 1) === 1;
  if (kind === "text") {
    const ends = new Uint32Array(buffer, offsets, count + 1);
    const bytes = new Uint8Array(buffer, data, ends[count]);
    const decoder = new TextDecoder();
    return (at) => (isValid(at) ? decoder.decode(bytes.subarray(ends[at], ends[at + 1])) : null);
  }
  const values = kind === "bool" ? new Uint8Array(buffer, data, count) : new NUMBERS[kind](buffer, data, count);
  if (kind === "bool") return (at) => (isValid(at) ? values[at] !== 0 : null);
  return (at) => (isValid(at) ? Number(values[at]) : null);
}

/**
 * `loadRows`에 넣을 함수. Rust가 열마다 이어 적은 값을 읽는다. `table()`은 부를 때마다 지금 주소를 준다.
 * 메모리가 늘거나 풀려도 되도록 값을 모두 옮겨 온다.
 */
export function fromMemory(table) {
  check(typeof table === "function", "table");
  return async (context) => {
    const { memory, count, columns } = await table(context);
    check(Number.isInteger(count) && count >= 0, "count");
    check(typeof columns === "object" && columns !== null, "columns");
    for (const [key, column] of Object.entries(columns)) check(["text", "bool"].includes(column?.kind) || Object.hasOwn(NUMBERS, column?.kind), `columns.${key}`);
    let readers;
    try {
      readers = Object.entries(columns).map(([key, column]) => [key, readColumn(memory.buffer, count, column)]);
      return Array.from({ length: count }, (_, at) => Object.fromEntries(readers.map(([key, read]) => [key, read(at)])));
    } catch (error) {
      if (error instanceof RangeError || error instanceof TypeError) throw new RequestError("RESPONSE_INVALID");
      throw error;
    }
  };
}
