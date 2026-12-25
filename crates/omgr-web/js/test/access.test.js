import assert from "node:assert/strict";
import { test } from "node:test";

import { accessDiffers, AccessLayer } from "../access.js";
import { Audit, TARGET_LIMIT } from "../audit.js";
import { maskRows, ruleText } from "../mask.js";
import { ACCESS_MESSAGES } from "../messages-access.js";
import { readOptions } from "../options.js";
import { RowCache } from "../row-cache.js";
import { ServerSource } from "../sources.js";

const layer = ({ can = null, permissions = {}, commands } = {}) => {
  const failures = [];
  const columns = [{ key: "phone", mask: { kind: "phone" }, permissions }, { key: "name", mask: null, permissions: {} }];
  const rows = new Map([["a", { key: "a", phone: "******" }], ["b", { key: "b" }]]);
  const access = new AccessLayer({
    options: { can, columns, rowKey: "key", permissions: { commands } }, columnsByKey: new Map(columns.map((column) => [column.key, column])),
    rows: { rowOf: (key) => rows.get(key) }, handlerFailed: (error) => failures.push(error.message),
  });
  return { access, failures };
};

test("두 언어의 권한 문구는 키가 같다", () => {
  assert.deepEqual(Object.keys(ACCESS_MESSAGES.ko).sort(), Object.keys(ACCESS_MESSAGES.en).sort());
});

test("열, 서버와 함수 가운데 하나라도 거부하면 막는다", () => {
  const { access, failures } = layer({ permissions: { copy: false }, can: ({ key }) => { if (key === "b") throw new Error("실패"); return true; } });
  assert.equal(access.allows("copy", { key: "a", column: "phone" }), false);
  assert.equal(access.allows("copy", { key: "a", column: "name" }), true);
  access.adopt({ access: { a: { deny: ["detail"], cells: { name: ["copy"] } } } });
  assert.equal(access.allows("copy", { key: "a", column: "name" }), false);
  assert.equal(access.allows("copy", { key: "a" }), true);
  assert.equal(access.allows("detail", { key: "a" }), false);
  assert.equal(access.allows("detail", { key: "b" }), false);
  assert.deepEqual(failures, ["실패"]);
});

test("모양이 다른 판정은 모두 거부로 보고 새 결과가 오면 앞선 판정을 버린다", () => {
  const { access } = layer();
  access.adopt({ access: { a: "deny" }, permissions: { commands: { refresh: false } } });
  assert.deepEqual(["detail", "copy", "select", "reveal"].map((action) => access.allows(action, { key: "a" })), [false, false, false, false]);
  assert.equal(access.blocks("refresh"), true);
  // 이어 받은 구간은 앞선 판정에 더한다.
  access.adopt({ access: { b: { deny: ["detail"] } } }, { fresh: false });
  assert.equal(access.allows("detail", { key: "a" }), false);
  access.adopt({});
  assert.equal(access.allows("detail", { key: "a" }) && access.allows("detail", { key: "b" }), true);
  assert.equal(access.varies("detail") || access.blocks("refresh"), false);
});

test("서버가 가린 셀을 알리지 않으면 규칙이 있는 열을 모두 가린 것으로 본다", () => {
  const { access } = layer();
  assert.deepEqual([access.masked("a", "phone"), access.masked("a", "name")], [true, false]);
  access.adopt({ masked: ["name"] });
  assert.deepEqual([access.masked("a", "phone"), access.masked("a", "name")], [false, true]);
  access.adopt({ masked: { a: ["phone"] } }, { rows: [{ key: "a" }, { key: "b" }] });
  assert.deepEqual([access.masked("a", "phone"), access.masked("b", "phone")], [true, false]);
});

test("받은 행을 고치지 않고 가리며 알 수 없는 값은 모두 가린다", () => {
  const asked = [];
  const maskValues = (rule, values) => { asked.push([rule, values]); return JSON.stringify(JSON.parse(values).map((value) => value && "#")); };
  const rows = [{ key: "a", phone: "1", memo: "비밀" }, { key: "b", phone: null, memo: "" }, { key: "c", phone: { value: "1" }, memo: "오류" }, null];
  const failures = [];
  const columns = [{ key: "phone", mask: { kind: "custom", keep: { start: 1, end: 0 } } }, { key: "memo", mask: (value) => { if (value === "오류") throw new Error(value); return 3; } }, { key: "none", mask: null }];
  const made = maskRows(rows, columns, { maskValues, failed: (error) => failures.push(error.message), covers: (row, column) => !(row.key === "a" && column === "phone") });
  assert.deepEqual(made, [{ key: "a", phone: "1", memo: "******" }, { key: "b", phone: null, memo: "" }, { key: "c", phone: "#", memo: "******" }, null]);
  assert.deepEqual(rows[0], { key: "a", phone: "1", memo: "비밀" });
  assert.deepEqual(asked, [['{"kind":"custom","keep":{"start":1,"end":0}}', '[null,"******"]']]);
  assert.deepEqual(failures, ["오류"]);
  assert.equal(ruleText("name"), '"name"');
});

test("감사 기록은 대상을 켰을 때만 정한 수까지 담고 앱이 던져도 넘어간다", async () => {
  const seen = [];
  const options = { audit: (entry) => { seen.push(entry); throw new Error("실패"); }, auditTargets: false, storage: { user: "u", menu: "orders" }, label: "주문" };
  const audit = new Audit(() => options);
  const targets = Array.from({ length: 150 }, (_, at) => ({ key: `k${at}`, column: "a", value: "비밀" }));
  audit.record("copy", "done", { count: 150, targets, code: undefined, reason: "" });
  options.auditTargets = true;
  audit.record("detail", "denied", { targets: [{ key: "k1", column: null }, ...targets] });
  assert.equal(seen.length, 0, "사용자의 동작이 끝난 뒤에 부른다");
  await Promise.resolve();
  const [first, second] = seen;
  assert.deepEqual(Object.keys(first).sort(), ["action", "at", "count", "grid", "id", "result", "source"]);
  assert.equal(first.grid, "orders");
  assert.equal(second.targets.length, TARGET_LIMIT);
  assert.deepEqual(second.targets.slice(0, 2), [{ key: "k1" }, { key: "k0", column: "a" }]);
});

const memory = (broken = {}) => {
  const kept = new Map();
  return {
    kept, read: async (name) => kept.get(name) ?? null, write: async (name, text) => { kept.set(name, text); },
    remove: async (prefix) => { for (const name of [...kept.keys()]) if (name.startsWith(prefix)) kept.delete(name); }, ...broken,
  };
};

test("보관한 행은 같은 사용자의 같은 조건에서만 읽고 이름에 조건을 남기지 않는다", async () => {
  const store = memory();
  const cache = (user, seconds = 60) => new RowCache({ store, seconds }, { user, menu: "orders" });
  const first = cache("kim");
  await first.write('{"search":"비밀"}', { rows: [1] });
  assert.deepEqual(await cache("kim").read('{"search":"비밀"}'), { rows: [1] });
  assert.equal(await first.read('{"search":"다른"}'), null);
  assert.equal([...store.kept.keys()].some((name) => name.includes("비밀") || name.includes(encodeURIComponent("비밀"))), false);
  assert.equal(await cache("lee").read('{"search":"비밀"}'), null);
  assert.equal([...store.kept.keys()].some((name) => name.includes(":kim:")), false);
});

test("시간이 지난 행은 지우고 스무 개까지만 보관한다", async () => {
  const store = memory();
  const cache = new RowCache({ store, seconds: 60 }, { user: "kim", menu: "orders" });
  for (let at = 0; at < 25; at += 1) await cache.write(`q${at}`, { at });
  assert.equal([...store.kept.keys()].filter((name) => !/owner$|index$/.test(name)).length, 20);
  assert.equal(await cache.read("q0"), null);
  assert.deepEqual(await cache.read("q24"), { at: 24 });
  const old = new RowCache({ store, seconds: 0.000001 }, { user: "kim", menu: "orders" });
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  assert.equal(await old.read("q24"), null);
  assert.equal(await cache.read("q24"), null, "읽지 않고 지운다");
});

test("지운 뒤에 끝난 쓰기는 되살아나지 않고 고장 난 저장소는 없는 것으로 본다", async () => {
  const store = memory();
  const cache = new RowCache({ store, seconds: 60 }, { user: "kim", menu: "orders" });
  const writing = cache.write("q", { rows: [] });
  await cache.clear();
  await writing;
  assert.equal(await cache.read("q"), null);
  for (const broken of [{ read: () => { throw new Error("x"); } }, { read: () => new Promise(() => {}) }, { write: async () => { throw new Error("가득 참"); } }]) {
    const other = new RowCache({ store: memory(broken), seconds: 60 }, { user: "kim", menu: "orders" });
    await other.write("q", { rows: [] });
    assert.equal(await other.read("q"), null);
    await other.clear();
  }
});

test("기다리기를 그만둔 쓰기가 지운 뒤에 끝나도 남지 않는다", async () => {
  let release;
  const store = memory();
  const { write } = store;
  store.write = async (name, text) => { if (!/owner$|index$/.test(name)) await new Promise((resolve) => { release = resolve; }); return write(name, text); };
  const cache = new RowCache({ store, seconds: 60 }, { user: "kim", menu: "orders" });
  await cache.write("q", { rows: ["비밀"] });
  await cache.clear();
  release();
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  assert.equal([...store.kept.values()].some((text) => text.includes("비밀")), false);
});

test("글자로 바꿀 수 없는 응답은 보관하지 않고 다음 응답은 보관한다", async () => {
  const cache = new RowCache({ store: memory(), seconds: 60 }, { user: "kim", menu: "orders" });
  await cache.write("a", { rows: [{ size: 1n }] });
  await cache.write("b", { rows: [] });
  assert.equal(await cache.read("a"), null);
  assert.deepEqual(await cache.read("b"), { rows: [] });
});

test("이미 가린 사본은 다시 가리지 않고 원문이 든 응답은 보관하지 않는다", async () => {
  const columns = [{ key: "memo", mask: (value) => `${value}*` }];
  const tools = { maskValues: null, failed: () => {} };
  const once = maskRows([{ memo: "가" }], columns, tools);
  assert.deepEqual(maskRows(once, columns, tools), [{ memo: "가*" }]);
  const kept = [];
  const cache = { read: async () => null, write: (name, response) => kept.push(response), clear: () => {} };
  const signal = new AbortController().signal;
  for (const open of [false, true]) {
    const source = new ServerSource({ loadPage: async () => ({ rows: [{ memo: "원문" }] }) }, { mask: (response) => response, cache, storable: () => open });
    await source.loadPage({ page: 1 }, { signal });
    assert.equal(kept.length, open ? 1 : 0);
  }
  // 서버가 행별 판정을 빼고 답하면 보관할 때의 판정을 쓴다.
  const access = { a: { deny: ["copy"] } };
  const source = new ServerSource({ loadPage: async () => ({ unchanged: true }) }, { mask: () => assert.fail("다시 가렸다"), cache: { read: async () => ({ resultId: "r", rows: [], access }) } });
  assert.deepEqual((await source.loadPage({ page: 1 }, { signal })).access, access);
});

test("고른 채 쪽을 넘긴 행의 명령 판정을 기억한다", () => {
  const { access } = layer();
  access.adopt({ access: { a: { deny: ["approve"] } } });
  access.remember(["approve", "print"], ["a", "b"], () => true);
  access.adopt({});
  assert.equal(access.refusedAway("approve", () => true), true);
  assert.equal(access.refusedAway("print", () => true), false);
  access.remember(["approve"], [], () => false);
  assert.equal(access.refusedAway("approve", () => true), false);
});

test("행의 판정은 양쪽에서 받은 행만 견준다", () => {
  const { access } = layer();
  const rule = { deny: ["copy"] };
  access.adopt({ access: { a: rule, b: rule } });
  const before = access.capture(["a", "b"]);
  access.adopt({ access: { a: rule } });
  assert.equal(accessDiffers(before, access.capture(["a"])), false);
  assert.equal(accessDiffers(before, access.capture(["a", "b"])), true);
  access.adopt({ access: { a: rule }, permissions: { commands: { approve: false } } });
  assert.equal(accessDiffers(before, access.capture(["a"])), true);
});

test("권한, 가리기와 열람의 옵션을 검사한다", () => {
  const base = { columns: [{ key: "a", title: "가" }, { key: "n", title: "수", type: "number" }], loadPage: async () => ({}) };
  const read = (extra, column = {}) => readOptions({ ...base, ...extra, columns: [{ ...base.columns[0], ...column }, base.columns[1]] });
  const bad = (path, extra, column) => assert.throws(() => read(extra, column), (error) => error.code === "OPTION_INVALID" && error.path === path, path);
  const load = async () => ({ values: [] });
  bad("permissions.sort", { permissions: { sort: "no" } });
  bad("permissions.commands.x", { permissions: { commands: { x: 1 } } });
  bad("can", { can: true });
  bad("reveal.load", { reveal: {} });
  bad("reveal.seconds", { reveal: { load, seconds: 4 } });
  bad("reveal.reason", { reveal: { load, reason: "maybe" } });
  bad("reveal.scope", { reveal: { load, scope: "table" } });
  bad("auditTargets", { auditTargets: "yes" });
  bad("cache.store", { cache: { store: "disk" }, storage: { user: "u", menu: "m" } });
  bad("storage", { cache: { store: "session" } });
  bad("columns[0].mask.keep", {}, { mask: { kind: "custom" } });
  bad("columns[0].mask.keep", {}, { mask: { kind: "phone", keep: { end: 1 } } });
  bad("columns[0].permissions.copy", {}, { permissions: { copy: 0 } });
  assert.throws(() => readOptions({ ...base, columns: [{ key: "n", title: "수", type: "number", mask: "phone" }] }), { path: "columns[0].mask" });
  assert.throws(() => readOptions({ rows: [], columns: base.columns, cache: { store: "session" }, storage: { user: "u", menu: "m" } }), { path: "cache" });
  const made = read({ reveal: { load } }, { permissions: { sort: false, filter: false, export: false }, mask: "name" });
  assert.deepEqual([made.columns[0].sortable, made.columns[0].filterable, made.columns[0].exportable, made.columns[0].mask, made.reveal.seconds], [false, false, false, { kind: "name" }, 30]);
});
