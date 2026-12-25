import assert from "node:assert/strict";
import { egressRule } from "../egress.js";
import { readAdded } from "../file-plugins.js";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Derived, ranksOf } from "../derived.js";
import { arrange, compile, definePlugin, Plugins, readPlugins, satisfies, usesOf } from "../plugins.js";
import { carryColumns, carryState, mergeOptions, settleState } from "../renew.js";
import { VERSION } from "../version.js";

const plugin = (id, more = {}) => definePlugin({ id, version: "1.2.3", setup: () => ({}), ...more });
const code = (run) => {
  try {
    run();
    return null;
  } catch (error) {
    return error.code;
  }
};

test("버전 상수는 package.json과 같다", () => {
  assert.equal(VERSION, JSON.parse(readFileSync(new URL("../../../../package.json", import.meta.url), "utf8")).version);
});

test("버전 범위를 읽는다", () => {
  for (const [version, range, wanted] of [
    ["1.2.3", "1.2.3", true], ["1.2.4", "1.2.3", false], ["1.9.0", "^1.2.0", true], ["2.0.0", "^1.2.0", false], ["1.1.9", "^1.2.0", false],
    ["0.12.5", "^0.12.0", true], ["0.14.0", "^0.12.0", false], ["0.0.4", "^0.0.3", false], ["0.0.3", "^0.0.3", true],
    ["1.2.9", "~1.2.0", true], ["1.3.0", "~1.2.0", false], ["1.9.0", "~1", true], ["5.0.0", "*", true],
    ["1.5.0", ">=1.2.0 <2.0.0", true], ["2.0.0", ">=1.2.0 <2.0.0", false], ["1.5.0", ">= 1.2.0 < 2", true], ["1.2.7", "1.2", true], ["1.2.7", "1.x", true],
    ["3.1.0", "^1.0.0 || ^3.0.0", true], ["1.2.3", "아무거나", false], ["1.2.0", ">1.2.0", false], ["1.2.1", ">1.2.0", true], ["1.2.9", "<=1.2", true],
  ]) assert.equal(satisfies(version, range), wanted, `${version} ${range}`);
});

test("겹침, 버전, 누락, 충돌과 순환을 시작하기 전에 찾는다", () => {
  assert.equal(code(() => arrange([plugin("a"), plugin("a")])), "PLUGIN_DUPLICATE");
  assert.equal(code(() => arrange([plugin("a", { omgr: "^99.0.0" })])), "PLUGIN_VERSION");
  assert.equal(code(() => arrange([plugin("a", { requires: { b: "*" } })])), "PLUGIN_MISSING");
  assert.equal(code(() => arrange([plugin("a", { requires: { b: "^2.0.0" } }), plugin("b")])), "PLUGIN_VERSION");
  assert.equal(code(() => arrange([plugin("a", { conflicts: ["b"] }), plugin("b")])), "PLUGIN_CONFLICT");
  assert.equal(code(() => arrange([plugin("a", { requires: { b: "*" } }), plugin("b", { requires: { c: "*" } }), plugin("c", { requires: { a: "*" } })])), "PLUGIN_CYCLE");
  assert.deepEqual(arrange([plugin("a", { requires: { b: "*" } }), plugin("b", { requires: { c: "*" } }), plugin("c")]).map(({ id }) => id), ["c", "b", "a"]);
  for (const bad of [{ id: "a/b" }, { version: "1" }, { omgr: "언제나" }, { setup: null }]) assert.equal(code(() => plugin("a", bad)), "OPTION_INVALID");
  assert.deepEqual(readPlugins([plugin("a"), [plugin("b"), { x: 1 }], { plugin: plugin("c"), enabled: false }]).map(({ plugin: { id }, settings, enabled }) => [id, settings, enabled]), [["a", {}, true], ["b", { x: 1 }, true], ["c", {}, false]]);
});

test("기대는 순서로 켜고 반대로 끄며, 실패한 것과 그것에 기댄 것만 빠진다", async () => {
  const log = [];
  const make = (id, more = {}) => plugin(id, { setup: ({ on, signal }) => {
    log.push(`+${id}`);
    on("query", () => {});
    signal.addEventListener("abort", () => log.push(`!${id}`));
    return { dispose: () => log.push(`-${id}`) };
  }, ...more });
  let offs = 0;
  const failed = [];
  const plugins = new Plugins({ grid: null, on: () => () => { offs += 1; }, renew: async () => {}, failed: (_, id) => failed.push(id), uses: () => ({}) });
  await plugins.start([make("top", { requires: { base: "*" } }), make("base"), plugin("bad", { setup: () => { throw new Error("깨짐"); } }), make("needs", { requires: { bad: "*" } })]);
  assert.deepEqual(log, ["+base", "+top"]);
  assert.deepEqual(failed, ["bad"]);
  assert.deepEqual(plugins.list().map(({ id, status, requiredBy }) => [id, status, requiredBy]), [["top", "active", []], ["base", "active", ["top"]], ["bad", "failed", []], ["needs", "failed", []]]);
  await assert.rejects(plugins.disable("base"), { code: "PLUGIN_IN_USE" });
  await assert.rejects(plugins.use(plugin("top")), { code: "PLUGIN_DUPLICATE" });
  plugins.close();
  assert.deepEqual(log.slice(2), ["!top", "-top", "!base", "-base"]);
  assert.equal(offs, 2);
  await assert.rejects(plugins.enable("base"), { code: "PLUGIN_CLOSED" });
});

test("잇달아 켜고 꺼도 차례로 하고, 표를 세우지 못하면 되돌린다", async () => {
  let refuse = false;
  const renew = async () => { if (refuse) throw new Error("틀린 옵션"); };
  const plugins = new Plugins({ grid: null, on: () => () => {}, renew, failed: () => {}, uses: () => ({ columns: [{ cell: "a/x" }] }) });
  await plugins.start([]);
  const [on, off, again] = await Promise.all([plugins.use(plugin("a")), plugins.disable("a"), plugins.enable("a")]);
  assert.deepEqual([on, off, again, plugins.list()[0].status], [true, true, true, "active"]);
  assert.equal(await plugins.disable("a", { forget: true }), false, "옵션이 이름을 쓰면 등록은 남긴다");
  refuse = true;
  await assert.rejects(plugins.enable("a"));
  assert.equal(plugins.list()[0].status, "disabled");
  await assert.rejects(plugins.use(plugin("b")));
  assert.equal(plugins.list().length, 1);
});

test("설정을 바꾸다 실패하면 앞의 것을 그대로 쓴다", async () => {
  const seen = [];
  const plugins = new Plugins({ grid: null, on: () => () => {}, renew: async () => {}, failed: () => {}, uses: () => ({}) });
  await plugins.start([[plugin("a", { setup: ({ settings }) => {
    if (settings.bad) throw new Error("못 켬");
    return { functions: { x: () => settings.n }, dispose: () => seen.push(settings.n) };
  } }), { n: 1 }]]);
  assert.equal(await plugins.configure("a", { bad: true }), false);
  assert.deepEqual([plugins.list()[0].status, plugins.active[0].made.functions.x(), seen], ["active", 1, []]);
  assert.equal(await plugins.configure("a", { n: 2 }), true);
  assert.deepEqual([plugins.active[0].made.functions.x(), seen], [2, [1]]);
});

test("꺼진 플러그인의 이름은 기본 동작이 되고, 검증은 저장을 막는다", () => {
  const options = {
    columns: [{ key: "a", cell: { kind: "p.x/star", max: 3 }, compare: "p.x/size", format: "p.x/text", rules: { required: true, validate: "p.x/ok" } }],
    summaryRows: [{ id: "s", cells: "p.x/sum" }, { id: "t" }], toolbar: { items: ["refresh", "p.x/go", { menu: "더", items: ["p.x/go"] }] }, keys: { "Mod+G": "p.x/go", "Mod+H": "refresh" }, theme: "p.x/dark",
  };
  assert.deepEqual(usesOf(options, "p.x").slice(0, 3), ["columns[0].cell.kind", "columns[0].compare", "columns[0].format"]);
  const { options: off } = compile(options, [], new Map([["p.x", {}]]));
  const [column] = off.columns;
  assert.deepEqual([column.cell, column.compare, column.format, column.rules.required, typeof column.rules.validate], [undefined, undefined, undefined, true, "function"]);
  assert.deepEqual([off.summaryRows, off.toolbar.items, off.keys, off.theme], [[{ id: "t" }], ["refresh"], { "Mod+H": "refresh" }, undefined]);
  assert.equal(code(() => compile(options, [], new Map())), "PLUGIN_MISSING");
  const active = [{ plugin: { id: "p.x" }, made: { cells: {}, functions: {} } }];
  assert.equal(code(() => compile(options, active, new Map([["p.x", {}]]))), "OPTION_INVALID", "켜진 플러그인에 없는 이름은 잘못 적은 것이다");
});

test("비교 함수의 순위는 같은 값을 묶고 빈 값을 뺀다", () => {
  const order = ["소", "중", "대"];
  const rows = ["대", null, "소", "대", "중", ""].map((size) => ({ size }));
  assert.deepEqual([...ranksOf(rows, "size", (one, other) => order.indexOf(one) - order.indexOf(other))], [2, Number.NaN, 0, 2, 1, Number.NaN]);
});

test("앱의 필터와 정렬은 조건이 바뀔 때만 다시 계산하고, 던지면 한 번 알린다", () => {
  const calls = [];
  const failures = [];
  const table = { fill: (name, values) => calls.push([name, [...values]]) };
  const derived = new Derived({
    columns: [{ key: "a", compare: (one, other) => other - one }, { key: "b", compare: () => { throw new Error("깨짐"); } }],
    filters: [{ key: "big", test: (row, value) => { if (row.a === 9) throw new Error("깨짐"); return row.a >= Number(value); } }],
  }, (error) => failures.push(error.message));
  const rows = [{ a: 1, b: 1 }, { a: 5, b: 2 }, { a: 9, b: 3 }];
  const request = { filters: { big: "2", plain: "x" }, sort: [{ key: "a", direction: "asc" }, { key: "b", direction: "desc" }] };
  const read = derived.read(request, table, rows);
  assert.deepEqual(read.filters, { "\u0000test:big": "1", plain: "x" });
  assert.deepEqual(read.sort.map(({ key }) => key), ["\u0000order:a", "b"]);
  assert.deepEqual(calls, [["\u0000test:big", [Number.NaN, 1, Number.NaN]], ["\u0000order:a", [2, 1, 0]]]);
  assert.equal(failures.length, 2);
  derived.read({ ...request, page: 2 }, table, rows);
  assert.deepEqual([calls.length, failures.length], [2, 2]);
  derived.read({ ...request, filters: { big: "6" } }, table, rows);
  assert.equal(calls.length, 3);
});

test("옵션을 바꿀 때 사용자의 배치에 앱이 바꾼 열만 얹는다", () => {
  assert.deepEqual(mergeOptions({ loadRows: 1, rowKey: "id" }, { rows: [] }), { rows: [], rowKey: "id" });
  const columns = (...list) => ({ columns: list.map(([key, more]) => ({ key, ...more })), columnGroups: [] });
  const state = { order: ["b", "a", "c"], hidden: ["c"], collapsed: [], widths: { a: 100, b: 200 }, pins: [{ key: "a", side: "left" }] };
  const before = columns(["a", { width: 50 }], ["b"], ["c", { hidden: false }]);
  assert.deepEqual(carryColumns(state, before, columns(["a", { width: 80 }], ["b"], ["c", { hidden: false }])), { order: ["b", "c"], hidden: ["c"], collapsed: [], widths: { b: 200 }, pins: [] });
  assert.deepEqual(carryColumns(state, before, columns(["b"], ["a", { width: 50 }], ["c", { hidden: false }])).order, []);
  const next = { ...before, filters: [{ key: "x" }], pageSize: 10, pageSizes: [10], tree: null };
  const carried = carryState({ version: 2, search: "가", filters: { x: "1", gone: "2" }, sort: [], page: 3, pageSize: 30, layout: { density: "compact", theme: "t" }, scroll: { row: 4 } }, before, next, { density: "standard" });
  assert.deepEqual([carried.initialState.filters, carried.initialState.page, carried.initialState.pageSize, carried.initialLayout, carried.initialRow], [{ x: "1" }, 1, 10, { theme: "t" }, 4]);
  assert.equal(settleState({ condition: 1, sort: [2], page: 3 }, ({ condition }) => condition === null).sort.length, 1);
});

test("더한 형식은 따로 정하지 않으면 기본 형식의 제한을 모두 따른다", () => {
  assert.equal(egressRule("p/md", {}, {}).allowed, true);
  assert.equal(egressRule("p/md", { csv: false }, {}).allowed, false);
  assert.deepEqual([egressRule("p/md", { xlsx: { max: 10 }, json: { max: 5, reason: "required" } }, {})].map(({ max, reason }) => [max, reason]), [[5, "required"]]);
  assert.equal(egressRule("p/md", { csv: false, "p/md": { max: 7 } }, {}).max, 7);
  // 앱이 열어도 서버의 제한은 남는다.
  assert.equal(egressRule("p/md", { "p/md": true }, { xlsx: false }).allowed, false);
});

test("여러 행을 한 번에 보는 필터는 행의 수와 답의 수가 같아야 한다", () => {
  const failures = [];
  const calls = [];
  const table = { fill: (name, values) => calls.push([...values]) };
  const derived = new Derived({ columns: [], filters: [{ key: "a", testAll: (rows, value) => ({ 1: new Uint8Array([1, 0]), 2: [true], 3: "00" })[value] }] }, (error) => failures.push(error.code));
  derived.read({ filters: { a: "1" } }, table, [{}, {}]);
  derived.read({ filters: { a: "2" } }, table, [{}, {}]);
  derived.read({ filters: { a: "3" } }, table, [{}, {}]);
  assert.deepEqual(calls, [[1, Number.NaN], [Number.NaN, Number.NaN], [Number.NaN, Number.NaN]]);
  assert.deepEqual(failures, ["RESPONSE_INVALID", "RESPONSE_INVALID"]);
});

test("플러그인이 읽은 표의 모양이 틀리면 반쯤 읽지 않고 깨진 파일로 알린다", async () => {
  const { signal } = new AbortController();
  const read = (table) => readAdded({ read: () => table }, null, signal).then((bytes) => JSON.parse(new TextDecoder().decode(bytes)), ({ code }) => code);
  assert.deepEqual(await read({ headers: ["가", "나"], rows: [[1], [2, 3]] }), [{ 가: 1, 나: null }, { 가: 2, 나: 3 }]);
  for (const table of [null, { headers: ["가"], rows: [[1, 2]] }, { headers: ["가", "가"], rows: [] }, { headers: ["가"], rows: [[1n]] }]) assert.equal(await read(table), "FILE_DAMAGED");
});
