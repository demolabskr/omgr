import assert from "node:assert/strict";
import { directionOf } from "../direction.js";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { codeOf, Core, OmgrError, randomKey } from "../core.js";
import { createTranslator, MESSAGES } from "../messages.js";
import { localize, readOptions, readPermissions } from "../options.js";
import { register } from "../registry.js";
import { STATE_NAMES } from "../states.js";

const base = { columns: [{ key: "code", title: "코드", sortable: true }], loadPage: async () => {} };
const rejects = (change, path) =>
  assert.throws(() => readOptions({ ...base, ...change }), (error) =>
    error instanceof OmgrError && error.code === "OPTION_INVALID" && error.path === path);

test("기본값을 채우고 받은 옵션은 바꾸지 않는다", () => {
  const options = readOptions(Object.freeze({ ...base }));
  assert.equal(options.pageSize, 30);
  assert.equal(options.rowKey, "key");
  assert.equal(localize(options).label, "목록");
  assert.equal(localize(options, "en").label, "List");
  assert.equal(options.exportConnected, false);
  assert.deepEqual(options.permissions, {});
  assert.equal(options.columns[0].exportable, true);
});

test("잘못된 옵션의 위치를 알린다", () => {
  rejects({ columns: [] }, "columns");
  rejects({ columns: [{ key: "a", title: "가" }, { key: "", title: "나" }] }, "columns[1].key");
  rejects({ columns: [{ key: "a", title: "가" }, { key: "a", title: "나" }] }, "columns[1].key");
  rejects({ columns: [{ key: "a", title: "가", align: "left" }] }, "columns[0].align");
  rejects({ loadPage: null }, "loadPage");
  rejects({ pageSize: 25 }, "pageSize");
  rejects({ pageSizes: [30, 0] }, "pageSizes[1]");
  rejects({ defaultSort: { key: "code", direction: "up" } }, "defaultSort[0].direction");
  rejects({ rows: [] }, "loadPage");
  rejects({ loadPage: "없는 이름" }, "loadPage");
  rejects({ columns: [{ key: "a", title: "가", type: "select", filterable: true }] }, "columns[0].options");
  rejects({ rowClick: "newTab" }, "detailHref");
  rejects({ recentSearches: true }, "storage");
  rejects({ pager: { block: 7 } }, "pager.block");
  rejects({ keys: { Enter: "없는 명령" } }, "keys.Enter");
  rejects({ states: { empty: { action: { label: "추가" } } } }, "states.empty.action.run");
  rejects({ filters: [{ key: "a", label: "가", options: [{ value: 1, label: "1" }] }] }, "filters[0].options[0].value");
  rejects({ permissions: { copy: "no" } }, "permissions.copy");
  rejects({ startExport: true }, "startExport");
  rejects({ locale: "fr" }, "locale");
  rejects({ messages: { retry: 1 } }, "messages.retry");
  rejects({ paging: "cursor", tree: { childrenOf: () => [] } }, "paging");
  rejects({ paging: "cursor", loadPage: null, rows: [] }, "paging");
});

test("모르는 문구 키는 건너뛰고 아는 문구만 쓴다", () => {
  assert.deepEqual(readOptions({ ...base, messages: { 없는문구: "x", retry: "다시" } }).messages, { retry: "다시" });
});

test("배열로 만든 표는 바로 검색하고 서버 표는 Enter로 검색한다", () => {
  const { loadPage, ...rest } = base;
  assert.equal(readOptions({ ...rest, rows: [] }).searchMode, "instant");
  assert.equal(readOptions(base).searchMode, "enter");
  register("시험용 조회", loadPage);
  assert.equal(readOptions({ ...rest, loadPage: "시험용 조회" }).loadPage, loadPage);
  assert.deepEqual(readOptions({ ...base, defaultSort: { key: "code", direction: "asc" } }).defaultSort, [{ key: "code", direction: "asc" }]);
});

test("네 함수를 모두 연결해야 내보내기를 쓸 수 있다", () => {
  const run = async () => {};
  assert.equal(readOptions({ ...base, prepareExport: run }).exportConnected, false);
  const all = { prepareExport: run, startExport: run, getExportStatus: run, downloadExport: run };
  assert.equal(readOptions({ ...base, ...all }).exportConnected, true);
});

test("권한은 받은 항목만 넘긴다", () => {
  assert.deepEqual(readPermissions({ export: false }), { export: false });
});

test("두 언어의 문구 키가 같고 오류 코드마다 문구가 있다", () => {
  assert.deepEqual(Object.keys(MESSAGES.en).sort(), Object.keys(MESSAGES.ko).sort());
  const t = createTranslator(MESSAGES.ko, "ko");
  assert.equal(t("totalRange", { total: 1250, from: 1, to: 30 }), "총 1,250건 중 1–30건");
  assert.equal(t.error("없는 코드"), MESSAGES.ko["error.UNKNOWN"]);
});

test("화면에서 부르는 문구가 모두 있다", async () => {
  const folder = new URL("../", import.meta.url);
  const missing = [];
  for (const name of await readdir(folder)) {
    if (!name.endsWith(".js")) continue;
    const source = await readFile(new URL(name, folder), "utf8");
    for (const [, key] of source.matchAll(/\bt\("([^"]+)"/g)) if (!Object.hasOwn(MESSAGES.ko, key)) missing.push(`${name}: ${key}`);
  }
  assert.deepEqual(missing, []);
  for (const name of STATE_NAMES) assert.ok(MESSAGES.ko[`status.${name}`], name);
});

test("연결 함수의 오류에서 코드 형식만 받아들인다", () => {
  assert.equal(codeOf({ code: "SESSION_EXPIRED" }), "SESSION_EXPIRED");
  assert.equal(codeOf({ code: "http://secret 0001" }), "SERVER_ERROR");
  assert.equal(codeOf({ code: 20 }), "SERVER_ERROR");
  assert.equal(codeOf(new TypeError("fetch failed")), "NETWORK_ERROR");
  assert.equal(codeOf(null), "SERVER_ERROR");
});

test("핵심 로직이 던진 문자열을 코드와 위치로 나누고 실패한 객체를 해제한다", () => {
  let freed = 0;
  class Broken {
    restore() {
      // 핵심 로직은 글자를 던진다.
      // eslint-disable-next-line no-throw-literal
      throw "OPTION_INVALID:initialState.sort.key";
    }
    free() {
      freed += 1;
    }
  }
  const options = { ...readOptions(base), initialState: { version: 1 } };
  assert.throws(() => new Core(Broken, options), { code: "OPTION_INVALID", path: "initialState.sort.key" });
  assert.equal(freed, 1);
});

test("randomUUID가 없으면 getRandomValues로 요청 키를 만든다", () => {
  const key = randomKey({ getRandomValues: (bytes) => bytes.fill(10) });
  assert.equal(key, "0a".repeat(16));
  assert.notEqual(randomKey(), randomKey());
});

test("한 목록으로 보는 방식의 기본값과 잘못된 조합", () => {
  const list = readOptions({ ...base, paging: "all" });
  assert.deepEqual([list.height, list.pageSize, list.pageSizes, list.virtualScroll], [560, 100, [100], true]);
  assert.equal(readOptions({ ...base, paging: "infinite", pageSize: 40, height: "parent" }).height, "parent");
  assert.equal(readOptions({ ...base, height: 300, virtualScroll: false }).virtualScroll, false);
  rejects({ paging: "scroll" }, "paging");
  rejects({ paging: "all", height: "auto" }, "height");
  rejects({ paging: "all", virtualScroll: false }, "virtualScroll");
  rejects({ paging: "all", pageSize: 0 }, "pageSize");
});

test("카드형 보기, 편집 창과 방향의 옵션을 읽는다", () => {
  // 켜지 않은 표는 작은 화면에서도 표로 남는다.
  assert.equal(readOptions(base).cards, null);
  assert.deepEqual(readOptions({ ...base, cards: true }).cards, { mode: "auto", below: 600, title: null, badge: null, fields: 5 });
  assert.equal(readOptions({ ...base, cards: false }).cards, null);
  assert.equal(readOptions({ ...base, cards: { mode: "card", fields: 2 } }).cards.fields, 2);
  rejects({ cards: { mode: "wide" } }, "cards.mode");
  rejects({ cards: { badge: "none" } }, "cards.badge");
  rejects({ cards: { fields: -1 } }, "cards.fields");
  const manual = { when: "manual" };
  const local = { columns: base.columns, rows: [], editing: manual };
  assert.equal(readOptions(local).editing.sheet, "auto");
  assert.throws(() => readOptions({ ...local, editing: { ...manual, sheet: "wide" } }), { path: "editing.sheet" });
  assert.equal(readOptions(base).direction, "auto");
  rejects({ direction: "up" }, "direction");
  assert.deepEqual(["ar", "ar-EG", "he", "uz-Arab", "az-Latn", "ko", "en-US", "ur-Latn", "en-u-nu-arab", "ar-u-nu-latn"].map(directionOf), ["rtl", "rtl", "rtl", "rtl", "ltr", "ltr", "ltr", "ltr", "ltr", "rtl"]);
});

test("고정과 요약 행의 옵션을 읽는다", () => {
  const column = { key: "a", title: "가" };
  const options = readOptions({
    ...base, columns: [{ ...column, pin: "left" }, { key: "b", title: "나", pin: { side: "right", required: true, priority: 2 }, wrap: false }],
    pinnedRows: { top: ["1", "1"], bottom: ["2"], required: ["2", "3"] }, summaryRows: [{ id: "sum", label: "합계" }],
  });
  assert.deepEqual(options.columns.map(({ pin }) => pin), [{ side: "left", required: false, priority: 0 }, { side: "right", required: true, priority: 2 }]);
  assert.deepEqual(options.columns.map(({ wrap }) => wrap), [true, false]);
  assert.deepEqual(options.pinnedRows, { top: ["1", "3"], bottom: ["2"], required: ["2", "3"], scope: "all" });
  assert.equal(options.summaryRows[0].position, "bottom");
  rejects({ columns: [{ ...column, pin: "top" }] }, "columns[0].pin");
  rejects({ pinnedRows: { top: ["1"], bottom: ["1"] } }, "pinnedRows.bottom[0]");
  rejects({ pinnedRows: { top: [""] } }, "pinnedRows.top[0]");
  rejects({ pinLimits: { width: 2 } }, "pinLimits.width");
  rejects({ summaryRows: [{ id: "s", label: "합" }, { id: "s", label: "계" }] }, "summaryRows[1].id");
  // 브라우저 처리에서는 값을 계산할 함수가 있어야 한다.
  rejects({ loadPage: undefined, rows: [], summaryRows: [{ id: "s", label: "합" }] }, "summaryRows[0].cells");
});

test("체크박스 열을 빼면 펼친 영역은 함께 쓰지 못한다", () => {
  const base = { rows: [], columns: [{ key: "a", title: "가" }] };
  assert.deepEqual([readOptions(base).checkboxes, readOptions({ ...base, checkboxes: false }).checkboxes], [true, false]);
  assert.throws(() => readOptions({ ...base, checkboxes: false, renderExpanded: () => null }), (error) => error.path === "checkboxes");
  // 행을 눌러 고르는 표에서는 체크박스가 없어도 키보드로 고른다.
  assert.deepEqual([{}, { checkboxes: false }, { checkboxes: false, rowClick: "select" }].map((more) => readOptions({ ...base, ...more }).picks), [true, false, true]);
});

test("함께 정렬할 열의 수와 설정 창의 열 항목을 읽는다", () => {
  const most = (more) => readOptions({ ...base, ...more }).maxSortKeys;
  assert.deepEqual([most({}), most({ maxSortKeys: 2 }), most({ multiSort: false }), most({ multiSort: false, maxSortKeys: 3 })], [null, 2, 1, 1]);
  for (const maxSortKeys of [0, 1.5, "1", -1, 2 ** 40]) rejects({ maxSortKeys }, "maxSortKeys");
  const columns = (value) => readOptions({ ...base, settings: { columns: value } }).settings.columns;
  const all = { visibility: true, width: true, order: true };
  assert.deepEqual([columns(undefined), columns(true), columns({}), columns(false)], [all, all, all, null]);
  assert.deepEqual(columns({ width: false, order: false }), { visibility: true, width: false, order: false });
  assert.equal(columns({ visibility: false, width: false, order: false }), null);
  rejects({ settings: { columns: { widths: false } } }, "settings.columns.widths");
  rejects({ settings: { columns: { width: 0 } } }, "settings.columns.width");
});
