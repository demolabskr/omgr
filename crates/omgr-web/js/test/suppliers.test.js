import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { fromGraphql, fromMemory } from "../suppliers.js";

const signal = new AbortController().signal;
const failsWith = (code) => (error) => error.code === code;
const kept = { fetch: globalThis.fetch };
afterEach(() => Object.assign(globalThis, kept));

test("GraphQL은 조회 요청을 변수로 보내고 오류가 섞인 답은 쓰지 않는다", async () => {
  const sent = [];
  let body = { data: { orders: { rows: [{ id: "1" }], total: 1 } } };
  globalThis.fetch = async (url, init) => {
    sent.push([url, JSON.parse(init.body)]);
    return new Response(JSON.stringify(body));
  };
  const query = "query($request: Request!) { orders(request: $request) { rows total } }";
  assert.deepEqual(await fromGraphql("/graphql", { query })({ page: 2 }, { signal }), { rows: [{ id: "1" }], total: 1 });
  assert.deepEqual(sent, [["/graphql", { query, variables: { request: { page: 2 } } }]]);
  const own = fromGraphql("/graphql", { query, variables: ({ page }) => ({ page }), read: ({ orders }) => ({ ...orders, page: 1 }) });
  assert.equal((await own({ page: 1 }, { signal })).page, 1);
  assert.deepEqual(sent[1][1].variables, { page: 1 });

  body = { ...body, errors: [{ message: "숨은 사유", extensions: { code: "ACCESS_DENIED" } }] };
  await assert.rejects(own({}, { signal }), failsWith("ACCESS_DENIED"));
  body = { errors: [{ message: "숨은 사유" }] };
  await assert.rejects(own({}, { signal }), failsWith("SERVER_ERROR"));
  body = { data: null };
  await assert.rejects(own({}, { signal }), failsWith("RESPONSE_INVALID"));
  assert.throws(() => fromGraphql("/graphql"), failsWith("OPTION_INVALID"));
});

test("WebAssembly 메모리에 이어 적은 열을 행으로 옮긴다", async () => {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const text = new TextEncoder().encode("서울부산");
  new Uint32Array(memory.buffer, 0, 4).set([0, 6, 6, 12]);
  new Uint8Array(memory.buffer, 16, text.length).set(text);
  new Float64Array(memory.buffer, 64, 3).set([1.5, 2, 3]);
  new Uint8Array(memory.buffer, 96, 3).set([1, 0, 1]);
  new BigInt64Array(memory.buffer, 104, 3).set([7n, 8n, 9n]);
  // 둘째 행은 값이 없다.
  new Uint8Array(memory.buffer, 128, 1)[0] = 0b101;
  const columns = { city: { kind: "text", offsets: 0, data: 16, valid: 128 }, qty: { kind: "f64", data: 64, valid: 128 }, done: { kind: "bool", data: 96 }, seen: { kind: "i64", data: 104 } };
  const load = (table) => fromMemory(() => table)({ signal });
  const rows = await load({ memory, count: 3, columns });
  memory.grow(1);
  assert.deepEqual(rows, [{ city: "서울", qty: 1.5, done: true, seen: 7 }, { city: null, qty: null, done: false, seen: 8 }, { city: "부산", qty: 3, done: true, seen: 9 }]);
  // 메모리 밖이나 맞지 않는 주소는 읽지 않는다.
  await assert.rejects(load({ memory, count: 3, columns: { qty: { kind: "f64", data: 131_070 } } }), failsWith("RESPONSE_INVALID"));
  await assert.rejects(load({ memory, count: 1, columns: { qty: { kind: "f64", data: 3 } } }), failsWith("RESPONSE_INVALID"));
  await assert.rejects(load({ memory, count: 1, columns: { qty: { kind: "f16", data: 0 } } }), failsWith("OPTION_INVALID"));
});
