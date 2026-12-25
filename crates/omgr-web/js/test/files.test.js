import assert from "node:assert/strict";
import { test } from "node:test";
import { egressRule } from "../egress.js";
import { blockOf, connectHeaders, isSettled, mergeRows, outcomeOf, relink, ruleOf, toMemory } from "../import-model.js";
import { pastedFile } from "../import-panel.js";
import { readOptions } from "../options.js";
import { LocalSource } from "../sources.js";

const targets = [{ key: "code", title: "주문 번호", required: true }, { key: "item", title: "품목", required: false }];
const found = (index, target, match) => ({ index, target, match });
const refused = (options, path) => assert.throws(() => readOptions({ columns: [{ key: "code", title: "번호" }], ...options }), (error) => error.code === "OPTION_INVALID" && error.path === path, path);

test("같은 이름만 저절로 연결하고 비슷한 이름은 추천한다", () => {
  const links = connectHeaders(["주문 번호", "품목명", "비고"], [found(0, "code", "exact"), found(1, "item", "similar")], targets);
  assert.deepEqual(links.map(({ key }) => key), ["code", null, null]);
  assert.deepEqual(links[1].similar, ["item"]);
  const file = { links, headerSure: true, encoding: null, sheets: [], format: "csv" };
  assert.equal(isSettled(file, targets, []), false);
  assert.equal(isSettled(file, targets, ["columns"]), true);
});

test("기억한 연결은 지금 쓸 수 있는 열만 따르고 뺀 머리글은 다시 묻지 않는다", () => {
  const known = { "품목명": "item", "비고": null, "예전 열": "gone" };
  const links = connectHeaders(["주문 번호", "품목명 ", "비고", "예전 열"], [found(0, "code", "exact")], targets, known);
  assert.deepEqual(links.map(({ key, settled }) => [key, settled]), [["code", true], ["item", true], [null, true], [null, false]]);
  assert.deepEqual(toMemory([{ links }]), { "주문 번호": "code", "품목명": "item", "비고": null, "예전 열": null });
});

test("한 열은 한 머리글에만 연결한다", () => {
  const links = connectHeaders(["a", "b"], [found(0, "code", "exact")], targets);
  assert.deepEqual(relink(links, 1, "code").map(({ key }) => key), [null, "code"]);
});

test("단추의 결과와 막는 까닭", () => {
  const counts = { new: 97, changed: 0, error: 2, excluded: 1, missing: 4 };
  assert.deepEqual(outcomeOf(counts, "append"), { added: 97, changed: 0, removed: 0, skipped: 3 });
  assert.equal(blockOf(counts, { mode: "append", unit: "rows", stale: false }), null);
  assert.equal(blockOf(counts, { mode: "append", unit: "all", stale: false }), "errors");
  assert.equal(blockOf(counts, { mode: "replace", unit: "rows", stale: false }), "errors");
  assert.equal(blockOf({ ...counts, error: 0 }, { mode: "upsert", unit: "rows", stale: true }), "stale");
  assert.equal(blockOf({ new: 0, changed: 0, error: 0, missing: 3 }, { mode: "upsert", unit: "all", stale: false }), "nothing");
  assert.equal(blockOf({ new: 0, changed: 0, error: 0, missing: 3 }, { mode: "replace", unit: "all", stale: false }), null);
});

test("자료에 반영할 때 연결하지 않은 열과 다른 업무 키를 지킨다", () => {
  const rows = [{ key: "k1", code: "1", item: "가", memo: "남김" }, { key: "k2", code: "2", item: "나" }];
  const output = [{ state: "changed", key: "1", row: { code: "1", item: "다" } }, { state: "new", key: "3", row: { code: "3", item: "라" } }];
  const result = mergeRows(rows, output, { rowKey: "key", key: "code", mode: "replace", removed: ["2"], newKey: () => "k3" });
  assert.deepEqual(result.rows, [{ key: "k1", code: "1", item: "다", memo: "남김" }, { code: "3", item: "라", key: "k3" }]);
  assert.deepEqual(result.removed, ["k2"]);
  assert.equal(rows[0].item, "가");
});

test("열의 규칙에 고른 날짜의 순서와 선택 목록을 담는다", () => {
  const column = { key: "status", options: [{ value: 1, label: "접수", parent: "x" }], import: { rule: { type: "text" } } };
  assert.deepEqual(ruleOf(column, {}), { type: "text", key: "status", options: [{ value: "1", label: "접수" }] });
  const day = { key: "day", import: { rule: { type: "date", date: { formats: ["YYYYMMDD"] } } } };
  assert.deepEqual(ruleOf(day, { answers: { day: { order: "dmy" } } }).date, { formats: ["YYYYMMDD"], order: "dmy" });
});

test("반출은 옵션과 서버 가운데 좁은 쪽을 따르고 모르는 제한은 막는다", () => {
  assert.deepEqual(egressRule("csv", { csv: { max: 10 } }, { csv: { max: 5, reason: "required" } }), { allowed: true, max: 5, reason: "required", approval: false });
  assert.equal(egressRule("csv", { csv: true }, { csv: false }).allowed, false);
  assert.equal(egressRule("csv", {}, { csv: { max: "많이" } }).allowed, false);
  assert.equal(egressRule("copy", {}, {}).max, Infinity);
});

test("가져오기, 내보내기와 반출 옵션의 잘못된 자리를 알린다", () => {
  const local = { rows: [], rowKey: "code" };
  const { importing, exporting } = readOptions({ ...local, columns: [{ key: "code", title: "번호" }], importing: true, exporting: true });
  assert.deepEqual([importing.key, importing.modes[0], exporting.formats], ["code", "append", ["xlsx", "csv", "json"]]);
  // 키를 받을 열이 없으면 더하기만 할 수 있다.
  assert.deepEqual(readOptions({ rows: [], columns: [{ key: "code", title: "번호" }], importing: true }).importing.modes, ["append"]);
  refused({ rows: [], importing: { modes: ["upsert"] } }, "importing.key");
  refused({ ...local, importing: { modes: ["merge"] } }, "importing.modes[0]");
  refused({ loadPage: async () => {}, rowKey: "code", importing: true }, "importing.check");
  refused({ loadPage: async () => {}, rowKey: "code", exporting: { sheets: () => [] } }, "exporting.sheets");
  refused({ ...local, egress: { copy: { reason: "required" } } }, "egress.copy.reason");
  refused({ ...local, egress: { pdf: false } }, "egress.pdf");
});

test("업무 키로 견줄 때 파일의 내부 키가 겹치면 새로 만든다", () => {
  const rows = [{ id: "a", code: "1" }];
  const output = [{ state: "new", key: "2", row: { id: "a", code: "2" } }, { state: "changed", key: "1", row: { id: "z", code: "1" } }];
  const result = mergeRows(rows, output, { rowKey: "id", key: "code", mode: "upsert", newKey: () => "new" });
  assert.deepEqual(result.rows.map(({ id }) => id), ["a", "new"]);
});

test("붙여 넣은 표의 머리글이 [로 시작해도 JSON으로 보지 않는다", () => {
  assert.equal(pastedFile("[번호]\t품목\n1\t붓", "a").name, "a.csv");
  assert.equal(pastedFile('[{"a":\t1}]', "a").name, "a.json");
});

test("표가 읽는 중인 자료를 가져오기가 함께 기다린다", async () => {
  class Table { append() {} finish() {} free() {} page() { return '{"rows":[0],"total":1}'; } }
  const calls = [];
  const loadRows = () => new Promise((resolve) => calls.push(resolve));
  const source = new LocalSource({ columns: [], rowKey: "id", loadRows, rows: null }, Table);
  const quiet = () => ({ signal: new AbortController().signal });
  const request = { page: 1, pageSize: 10, filters: {}, sort: [] };
  const page = source.loadPage(request, quiet());
  const all = source.everyRow(quiet());
  await new Promise((resolve) => setTimeout(resolve));
  assert.equal(calls.length, 1);
  calls[0]([{ id: "a" }]);
  assert.deepEqual([(await page).total, (await all).length], [1, 1]);
  // 취소하면 빈 자료가 아니라 실패다.
  source.invalidate();
  const stopped = new AbortController();
  const failing = source.everyRow({ signal: stopped.signal });
  stopped.abort();
  calls[1]([{ id: "a" }]);
  await assert.rejects(failing, { name: "AbortError" });
});
