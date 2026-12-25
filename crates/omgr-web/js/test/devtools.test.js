import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { OmgrError } from "../core.js";
import { attachDevtools, checkOptions, explainError, guessMode } from "../devtools.js";
import { nearest } from "../devtools-checks.js";
import { LOCALES, TEXT_KEYS } from "../devtools-messages.js";
import { ARGUMENTS, COLUMN_OPTIONS, OPTIONS } from "../devtools-names.js";
import { describeCall, describeEvent, Recorder, safePath, summarize } from "../devtools-record.js";

const SECRET = "가상비밀값";
const names = { columns: new Set(["amount", "code"]), commands: new Set(["approve"]), panels: new Set(["notes"]), plugins: (id) => id === "sample.stars" };
const types = readFileSync(new URL("../index.d.ts", import.meta.url), "utf8");
/** `index.d.ts`에서 그 인터페이스에 적은 속성의 이름 */
const fieldsOf = (head) => {
  const from = types.indexOf(head);
  assert.ok(from >= 0, head);
  return [...types.slice(from, types.indexOf("\n}", from)).matchAll(/^ {2}(\w+)\??:/gm)].map(([, name]) => name);
};

test("인수는 종류와 개수만 남기고 원문을 남기지 않는다", () => {
  const values = [SECRET, { [SECRET]: SECRET }, [SECRET, SECRET], [{ key: SECRET, column: "amount", value: SECRET }], () => SECRET, 987654321, 12345678901234567890n, new Date(0), null, undefined, true];
  for (const name of [...Object.keys(ARGUMENTS), "setSearch", "setRows", "setCells", "reveal", "없는메서드"]) {
    for (const value of values) {
      const text = JSON.stringify(describeCall(name, [value, value, value], names));
      assert.ok(!text.includes(SECRET), `${name} ${text}`);
      // 수는 쪽, 너비처럼 정한 자리에서만 남는다.
      if (value === 987654321 && !(ARGUMENTS[name] ?? []).includes("number")) assert.ok(!text.includes("987654321"), name);
    }
  }
  assert.deepEqual(describeCall("setSearch", ["가나다"], names), [{ type: "text", count: 3 }]);
  // 검색어가 열이나 방향의 이름과 같아도 그 자리가 아니면 남기지 않는다.
  assert.deepEqual(describeCall("setSearch", ["amount"], names), [{ type: "text", count: 6 }]);
  assert.deepEqual(describeCall("setFilter", ["code", "asc"], names), [{ type: "column", name: "code" }, { type: "text", count: 3 }]);
  assert.deepEqual(describeCall("editCell", ["amount", "amount"], names), [{ type: "text", count: 6 }, { type: "column", name: "amount" }]);
  assert.deepEqual(describeCall("setSort", ["amount", "desc", { add: true }], names), [{ type: "column", name: "amount" }, { type: "word", name: "desc" }, { type: "object", count: 1 }]);
  assert.deepEqual(describeCall("pinColumns", [["amount", SECRET], "left"], names), [{ type: "columns", names: ["amount"], count: 2 }, { type: "word", name: "left" }]);
  assert.deepEqual(describeCall("setOptions", [{ density: "compact", [SECRET]: 1 }], names), [{ type: "options", names: ["density"], count: 2 }]);
  assert.deepEqual(describeCall("runCommand", ["approve"], names), [{ type: "command", name: "approve" }]);
});

test("이벤트는 낱말, 건수와 열 이름만 남긴다", () => {
  assert.deepEqual(describeEvent("select", { source: "user", keys: [SECRET, "b"], count: 2, all: false }, names), { source: "user", count: 2, keys: 2, all: false });
  assert.deepEqual(describeEvent("layout", { source: "api", kind: "width", key: "amount" }, names), { source: "api", kind: "width", column: "amount" });
  // 행 키가 열 이름과 같아도 행의 이벤트에서는 남기지 않는다.
  assert.deepEqual(describeEvent("detail", { source: "user", key: "amount" }, names), { source: "user" });
  assert.deepEqual(describeEvent("edit", { source: "user", key: SECRET, column: "code" }, names), { source: "user", column: "code" });
  assert.deepEqual(describeEvent("job", { source: "api", jobId: SECRET, kind: SECRET, status: "done" }, names), { source: "api", status: "done" });
  assert.deepEqual(describeEvent("view", { source: SECRET, kind: "apply", id: SECRET }, names), { kind: "apply" });
  assert.deepEqual(describeEvent("plugin", { source: "api", kind: "use", id: "sample.stars", status: "active" }, names), { source: "api", kind: "use", status: "active", plugin: "sample.stars" });
  assert.deepEqual(describeEvent("linked", { source: "api", event: { name: "select", keys: [SECRET] } }, names), { source: "api", event: "select" });
});

test("옵션의 위치에서 모르는 이름은 가린다", () => {
  for (const [path, wanted] of [
    ["columns[2].width", "columns[2].width"], [`defaultFilters.${SECRET}`, "defaultFilters.…"], ["defaultFilters.amount", "defaultFilters.amount"], [`keys.${SECRET}.${SECRET}`, "keys.…"],
    ["sample.stars", "sample.stars"], [`sample.stars: ${SECRET}`, "sample.stars: …"], ["plugins.sample.stars.cells.mount", "plugins.sample.stars.cells.mount"], [`${SECRET}: b`, "…"], [null, null], ["", null],
  ]) assert.equal(safePath(path, names), wanted, String(path));
});

test("기록 전체에 원문이 없고 한도를 지킨다", async () => {
  const recorder = new Recorder(5);
  const key = "행-1";
  recorder.call("omgr-1", "setSearch", [SECRET], names).done();
  recorder.call("omgr-1", "editCell", [key, "amount"], names).done(false);
  recorder.call("omgr-1", "getRow", [key], names).done({ amount: SECRET });
  recorder.call("omgr-1", "addRow", [{ amount: SECRET }], names).done(key);
  recorder.call("omgr-1", "setOptions", [{}], names).failed(new OmgrError("OPTION_INVALID", `defaultFilters.${SECRET}`));
  recorder.call("omgr-1", "runCommand", [SECRET], names).failed(Object.assign(new Error(SECRET), { code: SECRET }));
  recorder.event("omgr-1", "error", { code: "SERVER_BUSY", requestId: SECRET }, 1, names)("sent");
  const request = { search: SECRET, filters: { code: SECRET }, condition: null, sort: [], page: 1, pageSize: 10 };
  assert.equal((await recorder.query("omgr-1", "loadPage", request, null, async () => ({ rows: [{ id: key, amount: SECRET }], total: 1, resultId: SECRET }), { local: false })).total, 1);
  await assert.rejects(recorder.query("omgr-1", "loadPage", request, null, async () => { throw new TypeError(SECRET); }, { local: false }), TypeError);
  for (let at = 0; at < 9; at += 1) recorder.draw("omgr-1", "full")(at);
  const { list, errors } = recorder;
  assert.equal(list.length, 10);
  assert.equal(list.filter(({ kind }) => kind === "draw").length, 5);
  const text = JSON.stringify([list, errors, recorder.watched("omgr-1")]);
  assert.ok(!text.includes(SECRET) && !text.includes(key), text);
  assert.deepEqual(list.find(({ kind, code }) => kind === "query" && !code).rows, 1);
  assert.deepEqual(errors.map(({ code, path }) => [code, path]), [["OPTION_INVALID", "defaultFilters.…"], ["UNKNOWN", null], ["SERVER_BUSY", null], ["NETWORK_ERROR", null]]);
  // 사본을 고쳐도 기록은 그대로다.
  list[0].name = "바꿈";
  assert.notEqual(recorder.list[0].name, "바꿈");
  recorder.clear();
  assert.deepEqual([recorder.list, recorder.errors], [[], []]);
});

test("잇단 상태 읽기와 스크롤은 한 줄로 합치고 나머지는 그대로 둔다", () => {
  const recorder = new Recorder(10);
  for (let at = 0; at < 4; at += 1) recorder.call("omgr-1", "getState", [], names).done({});
  for (let at = 0; at < 3; at += 1) recorder.event("omgr-1", "scroll", { key: String(at) }, 1, names)("sent");
  for (let at = 0; at < 2; at += 1) recorder.call("omgr-1", "refresh", [], names).done();
  assert.deepEqual(recorder.list.map(({ name, times }) => [name, times]), [["getState", 4], ["scroll", 3], ["refresh", undefined], ["refresh", undefined]]);
});

test("조건이 같은데 답마다 resultId가 다르면 센다", async () => {
  const recorder = new Recorder(10);
  const ask = (resultId, search = "") => recorder.query("omgr-1", "loadPage", { search, filters: {}, sort: [] }, null, async () => ({ rows: [], total: 0, resultId }), { local: false });
  for (const id of ["a", "b", "c", "d"]) await ask(id);
  assert.equal(recorder.watched("omgr-1").ids.changes, 3);
  await ask("d");
  assert.equal(recorder.watched("omgr-1").ids.changes, 0);
  await ask("e", "가");
  assert.equal(recorder.watched("omgr-1").ids.changes, 0);
});

test("잘못된 옵션은 두 언어에서 코드와 위치가 같고 문구가 다르다", () => {
  const columns = [{ key: "a", title: "가" }];
  for (const [options, wanted] of [
    [{ columns, rows: [], pageSize: -1 }, [["OPTION_INVALID", "pageSize"]]],
    [{ columns: [{ key: "a", title: "가", widht: 3 }], rows: [], pagesize: 3 }, [["OPTION_UNKNOWN", "pagesize"], ["OPTION_UNKNOWN", "columns[0].widht"]]],
    [{ columns: [{ ...columns[0], compare: () => 0, editable: true }], loadPage: async () => {}, searchDelay: 9, bottomGap: 3, virtualScroll: true }, [
      ["OPTION_NO_EFFECT", "searchDelay"], ["OPTION_NO_EFFECT", "bottomGap"], ["OPTION_NO_EFFECT", "virtualScroll"], ["OPTION_NO_EFFECT", "columns[0].compare"], ["OPTION_NO_EFFECT", "columns[0].editable"],
    ]],
    [{ columns, rows: [], messages: { retri: "다시", retry: "다시" } }, [["OPTION_UNKNOWN", "messages.retri"]]],
    [null, [["OPTION_INVALID", "options"]]],
    [{ columns, rows: [], pageSize: 30, maxHeight: 300, virtualScroll: true }, []],
  ]) {
    const [ko, en] = LOCALES.map((locale) => checkOptions(options, { locale }));
    assert.deepEqual(ko.map(({ code, path }) => [code, path]), wanted);
    assert.deepEqual(en.map(({ code, path }) => [code, path]), wanted);
    ko.forEach(({ text, hint }, at) => {
      assert.match(text, /[가-힣]/);
      assert.doesNotMatch(en[at].text + en[at].hint, /[가-힣]/);
      assert.ok(!/\{\w+\}/.test(text + hint + en[at].text + en[at].hint));
    });
  }
  assert.equal(checkOptions({ columns, rows: [], pagesize: 3 }, { locale: "en" })[0].hint, "Did you mean pageSize?");
  const setup = () => ({});
  assert.deepEqual(checkOptions({ columns: [{ key: "a", title: "가", cell: "p/mark" }], rows: [], plugins: [{ id: "p", version: "1.0.0", setup }] }), []);
  assert.equal(checkOptions({ columns, rows: [], plugins: [{ id: "p", version: "1.0.0", requires: { q: "*" }, setup }] })[0].code, "PLUGIN_MISSING");
  assert.equal(nearest("asdf", OPTIONS), null);
});

test("모든 오류 코드에 두 언어의 설명이 있고 문구의 이름이 서로 같다", () => {
  assert.deepEqual(TEXT_KEYS.ko.toSorted(), TEXT_KEYS.en.toSorted());
  const panel = readFileSync(new URL("../devtools-panel.js", import.meta.url), "utf8");
  const used = [...panel.matchAll(/\bsay\("([^"]+)"/g)].map(([, key]) => key);
  assert.ok(used.length > 30);
  assert.deepEqual(used.filter((key) => !TEXT_KEYS.ko.includes(key)), []);
  const from = types.indexOf("export type ErrorCode =");
  const folder = new URL("../", import.meta.url);
  const sources = readdirSync(folder).filter((name) => name.endsWith(".js")).map((name) => readFileSync(new URL(name, folder), "utf8")).join("\n");
  // 플러그인의 코드는 함수의 인수로 넘긴다.
  const codes = new Set([...types.slice(from, types.indexOf(";", from)).matchAll(/"([A-Z_]+)"/g), ...sources.matchAll(/OmgrError\("([A-Z_]+)"/g), ...sources.matchAll(/"(PLUGIN_[A-Z_]+)"/g)].map(([, code]) => code));
  assert.ok(codes.size > 40);
  for (const locale of LOCALES) {
    const app = explainError("없는코드", locale).text;
    for (const code of codes) {
      const { text } = explainError(new OmgrError(code), locale);
      assert.ok(text !== app && !/\{\w+\}/.test(text), `${locale} ${code} ${text}`);
    }
  }
  assert.deepEqual(explainError(new OmgrError("OPTION_INVALID", "columns[0].key"), "en-US").path, "columns[0].key");
  assert.equal(explainError(new Error(SECRET)).code, "UNKNOWN");
});

test("아는 옵션의 이름이 공개 타입과 같다", () => {
  assert.deepEqual(OPTIONS.toSorted(), [...new Set(["rows", "loadRows", "loadPage", ...fieldsOf("interface CommonOptions<")])].toSorted());
  assert.deepEqual(COLUMN_OPTIONS.toSorted(), ["key", ...fieldsOf("export interface ColumnLayout {"), ...fieldsOf("export interface ColumnOf<")].toSorted());
});

test("개발자의 컴퓨터가 아니면 운영 모드다", () => {
  for (const [hostname, wanted] of [["localhost", "development"], ["127.0.0.1", "development"], ["[::1]", "development"], ["app.localhost", "development"], ["app.test", "development"], ["example.com", "production"], ["localhost.example.com", "production"], ["", "production"]]) {
    assert.equal(guessMode({ protocol: "https:", hostname }), wanted, hostname);
  }
  assert.equal(guessMode({ protocol: "file:", hostname: "" }), "development");
});

test("걸린 시간을 요약하고 끝나지 않은 것은 뺀다", () => {
  const entries = [...Array.from({ length: 20 }, (_, at) => ({ ms: at + 1, outcome: "done", rows: at })), { ms: null, outcome: "running" }, { ms: 900, outcome: "aborted" }];
  assert.deepEqual(summarize(entries), { count: 20, last: 20, median: 10, high: 19, most: 20, rows: 19 });
  assert.equal(summarize([]), null);
});

test("표가 아니거나 모르는 설정이면 거절한다", () => {
  for (const [target, options, path] of [[{}, {}, "grid"], [null, {}, "grid"], [[], { mode: "test" }, "devtools.mode"], [[], { limit: 0 }, "devtools.limit"], [[], { panel: false, locale: "fr" }, "devtools.locale"]]) {
    assert.throws(() => attachDevtools(target, { panel: false, ...options }), { code: "OPTION_INVALID", path });
  }
});
