import assert from "node:assert/strict";
import { test } from "node:test";
import { OmgrError } from "../core.js";
import { readOptions } from "../options.js";
import { readChanges } from "../options-editing.js";
import { LocalSource } from "../sources.js";

const save = async () => ({ results: [] });
const base = { columns: [{ key: "name", title: "이름" }, { key: "count", title: "수", type: "number" }], loadPage: async () => {} };
const columns = (change) => ({ columns: [base.columns[0], { ...base.columns[1], ...change }] });
const rejects = (change, path) =>
  assert.throws(() => readOptions({ ...base, ...change }), (error) => error instanceof OmgrError && error.code === "OPTION_INVALID" && error.path === path);

test("편집을 켜지 않으면 표는 조회 전용이다", () => {
  const options = readOptions(base);
  assert.deepEqual([options.editing, options.aggregates, options.columns[0].editable, options.columns[0].editor], [null, null, false, null]);
  const { editing } = readOptions({ ...base, editing: { save } });
  assert.deepEqual([editing.when, editing.start, editing.offline, editing.rows.add], ["cell", ["doubleClick", "F2", "type"], "queue", false]);
});

test("편집기는 열의 자료형과 표현에서 정한다", () => {
  const kind = (column) => readOptions({ ...base, columns: [{ key: "a", title: "가", editable: true, ...column }] }).columns[0].editor.kind;
  assert.deepEqual([
    kind({}), kind({ type: "number" }), kind({ type: "number", format: { style: "percent" } }), kind({ type: "number", cell: { kind: "money", currency: "KRW" } }),
    kind({ type: "date" }), kind({ type: "date", cell: "datetime" }), kind({ cell: "check" }), kind({ type: "select", options: [{ value: "a", label: "가" }] }),
  ], ["text", "number", "percent", "currency", "date", "datetime", "checkbox", "select"]);
  // 켜고 끄는 열은 표시로 보여야 눌러 바꿀 수 있다.
  assert.equal(readOptions({ ...base, columns: [{ key: "a", title: "가", editable: true, editor: "checkbox" }] }).columns[0].cell.kind, "check");
});

test("서버 처리 표는 저장 함수가 있어야 고칠 수 있다", () => {
  rejects({ editing: true }, "editing.save");
  const { loadPage, ...local } = base;
  assert.equal(readOptions({ ...local, rows: [], editing: true }).editing.save, null);
});

test("잘못된 편집 옵션의 위치를 알린다", () => {
  rejects({ editing: { save, when: "later" } }, "editing.when");
  rejects({ editing: { save, start: ["hover"] } }, "editing.start[0]");
  rejects(columns({ editable: true, editor: "select" }), "columns[1].editor.kind");
  rejects(columns({ editable: true, rules: { size: 3 } }), "columns[1].rules.size");
  rejects(columns({ editable: true, rules: { pattern: "(" } }), "columns[1].rules.pattern");
  rejects({ aggregates: { columns: { name: ["sum"] } } }, "aggregates.columns.name");
  rejects({ aggregates: { columns: { count: ["median"] } } }, "aggregates.columns.count");
  rejects({ aggregates: { columns: { count: ["sum"] }, scopes: ["page"] }, paging: "infinite", height: 400 }, "aggregates.scopes");
  rejects({ live: { apply: "soon" } }, "live.apply");
  rejects({ statusItems: ["clock"] }, "statusItems[0]");
});

test("갱신은 종류와 키를 확인해 읽는다", () => {
  assert.deepEqual(readChanges([{ type: "remove", key: "a" }]), [{ type: "remove", key: "a", values: {}, version: null, at: null, by: null }]);
  assert.throws(() => readChanges([{ type: "move", key: "a" }]), { path: "changes[0].type" });
  assert.throws(() => readChanges([{ type: "add", key: "" }]), { path: "changes[0].key" });
});

const context = { signal: new AbortController().signal };
const request = { page: 1, pageSize: 10, search: "", filters: {}, sort: [] };

/** 넣은 행을 차례대로 돌려주는 가짜 표 */
class Table {
  static calls = [];
  #size = 0;
  append(names) { this.#size += JSON.parse(names).length; }
  finish() {}
  free() {}
  forget() { Table.calls.push("forget"); }
  patch(index, values) { Table.calls.push([index, JSON.parse(values)]); }
  page() { return JSON.stringify({ rows: Array.from({ length: this.#size }, (_, at) => at), total: this.#size }); }
}

test("브라우저 처리 표는 고친 값과 새 행을 다음 조회의 결과에 넣는다", async () => {
  Table.calls = [];
  const rows = [{ key: "a", name: "가" }, { key: "b", name: "나" }];
  const source = new LocalSource({ columns: base.columns, rowKey: "key", rows }, Table);
  await source.loadPage(request, context);
  source.patch([{ key: "b", values: { name: "다" } }]);
  source.insert([{ key: "c", name: "라" }]);
  source.patch([{ key: "c", values: { name: "마" } }]);
  assert.deepEqual(Table.calls, [[1, { name: "다" }]]);
  assert.equal(rows[1].name, "나");
  assert.deepEqual(source.known.map(({ key, name }) => key + name), ["a가", "b다", "c마"]);
  assert.equal((await source.loadPage(request, context)).total, 2);
  source.renew();
  assert.deepEqual((await source.loadPage(request, context)).rows.map(({ key }) => key), ["c", "a", "b"]);
  source.remove(["a"]);
  assert.deepEqual((await source.loadPage(request, context)).rows.map(({ key }) => key), ["c", "b"]);
});
