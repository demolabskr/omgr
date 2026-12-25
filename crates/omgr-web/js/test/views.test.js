import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { createTranslator, MESSAGES } from "../messages.js";
import { VIEW_MESSAGES } from "../messages-views.js";
import { ViewList } from "../view-list.js";
import { applySettings, LocalViewStore, pickSettings, sameSettings, trimSettings } from "../view-store.js";

const stored = new Map();
const storage = {
  getItem: (key) => stored.get(key) ?? null,
  setItem: (key, value) => stored.set(key, value),
};
Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: storage });
beforeEach(() => {
  stored.clear();
  globalThis.localStorage = storage;
});

const state = () => ({
  version: 2,
  search: "비밀",
  filters: { category: "도서", status: "" },
  condition: { all: [] },
  sort: [{ key: "code", direction: "desc" }],
  page: 3,
  pageSize: 50,
  selection: { all: false, keys: ["row-1"] },
  scroll: { row: 40 },
  layout: {
    density: "compact",
    theme: "omgr-dark",
    formats: [{ column: "code" }],
    columns: {
      order: ["item", { key: "money", children: ["amount", "quantity"] }, "code"],
      hidden: ["code"],
      collapsed: ["money"],
      widths: { item: 200 },
      pins: [{ key: "item", side: "left" }],
    },
    pins: { top: ["row-2"], bottom: [], collapsed: false },
  },
});

const defaults = () => ({
  search: "",
  filters: {},
  condition: null,
  sort: [],
  pageSize: 30,
  pageSizes: [30, 50],
  layout: {
    density: "standard",
    columns: { order: ["code", "item", { key: "money", children: ["quantity", "amount"] }], hidden: [], collapsed: [], widths: {}, pins: [] },
    pins: { top: [], bottom: [], collapsed: false },
  },
});

const ITEMS = ["widths", "visibility", "pins", "sort", "query", "pageSize", "density", "groups"];

test("행 값, 선택, 쪽, 스크롤, 테마와 서식은 담지 않는다", () => {
  const settings = pickSettings(state());
  assert.equal(settings.version, 1);
  const text = JSON.stringify(settings);
  for (const word of ["row-1", "omgr-dark", "formats", "scroll", "selection", "\"page\""]) assert.ok(!text.includes(word), word);
  assert.deepEqual(settings.pins.rows.top, ["row-2"]);
});

test("공유하는 설정에는 고정한 행의 키가 없다", () => {
  const settings = pickSettings(state(), {}, { shared: true });
  assert.ok(!JSON.stringify(settings).includes("row-2"));
  assert.deepEqual(settings.pins.columns, [{ key: "item", side: "left" }]);
  assert.deepEqual(trimSettings(pickSettings(state()), {}, { shared: true }).pins.rows, { collapsed: false });
});

test("끈 항목은 담지 않고 전에 저장한 값도 읽지 않는다", () => {
  for (const name of ITEMS) {
    const save = { [name]: false };
    assert.equal(pickSettings(state(), save)[name], undefined, name);
    const applied = applySettings(defaults(), pickSettings(state()), save, defaults());
    const expected = applySettings(defaults(), pickSettings(state()), {}, defaults());
    const kept = pickSettings(applied)[name];
    assert.deepEqual(kept, pickSettings(defaults())[name], name);
    assert.notDeepEqual(kept, pickSettings(expected)[name], name);
  }
});

test("검색만 끄면 검색값이 없고 열 순서는 남는다", () => {
  const settings = pickSettings(state(), { query: false });
  assert.ok(!JSON.stringify(settings).includes("비밀"));
  assert.deepEqual(settings.widths.order, state().layout.columns.order);
});

test("적용하면 첫 쪽으로 가고 선택을 풀며 받은 객체는 그대로다", () => {
  const [current, settings, initial] = [defaults(), pickSettings(state()), defaults()];
  const before = JSON.stringify([current, settings, initial]);
  const next = applySettings(current, settings, {}, initial);
  assert.equal(JSON.stringify([current, settings, initial]), before);
  assert.equal(next.page, 1);
  assert.deepEqual(next.selection, { all: false, keys: [] });
  assert.deepEqual(next.layout.columns.order, state().layout.columns.order);
  assert.ok(sameSettings(pickSettings(next), settings));
});

test("깨진 항목과 모르는 버전은 기본값으로 둔다", () => {
  const broken = {
    ...pickSettings(state()), sort: "code", pageSize: 7, density: "tiny",
    widths: { order: [3], widths: { item: "넓게" } }, query: { search: 1, filters: { category: "도서" }, condition: "x" },
  };
  const next = applySettings(state(), broken, {}, defaults());
  assert.deepEqual(next.sort, []);
  assert.equal(next.pageSize, 30);
  assert.equal(next.layout.density, "standard");
  assert.equal(next.search, "");
  assert.deepEqual(next.filters, { category: "도서" });
  assert.equal(next.condition, null);
  assert.deepEqual(next.layout.columns.order, defaults().layout.columns.order);
  assert.deepEqual(next.layout.columns.widths, {});
  assert.deepEqual(next.layout.columns.hidden, ["code"]);
  const unknown = applySettings(state(), { ...pickSettings(state()), version: 9 }, {}, defaults());
  assert.deepEqual(unknown.sort, []);
  assert.equal(unknown.layout.theme, "omgr-dark");
});

test("저장할 때 없던 열은 옵션의 값을 따른다", () => {
  const settings = pickSettings(state());
  const current = state();
  current.layout.columns.order.push("memo");
  const initial = defaults();
  initial.layout.columns.order.push("memo");
  initial.layout.columns.hidden = ["memo"];
  initial.layout.columns.pins = [{ key: "memo", side: "right" }];
  const next = applySettings(current, settings, { widths: false }, initial);
  assert.deepEqual(next.layout.columns.hidden, ["code", "memo"]);
  assert.deepEqual(next.layout.columns.pins, [{ key: "item", side: "left" }, { key: "memo", side: "right" }]);
  assert.ok(sameSettings(pickSettings(next, { widths: false }), trimSettings(settings, { widths: false })));
});

test("순서에 뜻이 없는 것은 무시하고 비교한다", () => {
  const a = pickSettings(state());
  const b = structuredClone(a);
  b.query.filters = { status: "", category: "도서" };
  b.widths.widths = { ...b.widths.widths };
  assert.ok(sameSettings(a, b));
  delete b.query.filters.status;
  assert.ok(sameSettings(a, b));
  b.sort = [{ key: "code", direction: "asc" }];
  assert.ok(!sameSettings(a, b));
});

const settings = () => pickSettings(state());

test("이 기기의 보기는 사용자와 메뉴별로 나뉜다", async () => {
  const kim = new ViewList({ store: new LocalViewStore({ user: "kim:1", menu: "orders" }) });
  const saved = await kim.saveAs({ name: "  배송 대기  " }, settings());
  assert.equal(saved.name, "배송 대기");
  await kim.setDefault(saved.id);
  assert.deepEqual([...stored.keys()], ["omgr:1:views:kim%3A1:orders"]);
  const other = new ViewList({ store: new LocalViewStore({ user: "lee", menu: "orders" }) });
  await other.load();
  assert.deepEqual(other.views, []);
  const again = new ViewList({ store: new LocalViewStore({ user: "kim:1", menu: "orders" }) });
  await again.load();
  assert.equal(again.defaultId, saved.id);
  assert.deepEqual((await again.read(saved.id)).settings, settings());
  await again.rename(saved.id, "지역별");
  await again.remove(saved.id);
  assert.deepEqual([again.views, again.defaultId, again.currentId], [[], null, null]);
});

test("저장 공간이 막히거나 깨지면 성공으로 보이지 않는다", async () => {
  const store = new LocalViewStore({ user: "kim", menu: "orders" });
  globalThis.localStorage = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
  const failed = [];
  const list = new ViewList({ store, failed: (error) => failed.push(error.code) });
  await assert.rejects(list.saveAs({ name: "a" }, settings()), { code: "STORAGE_FAILED" });
  assert.deepEqual([list.views, list.currentId, list.error.code, list.failedAction.name, failed], [[], null, "STORAGE_FAILED", "saveAs", ["STORAGE_FAILED"]]);
  globalThis.localStorage = storage;
  await list.retry();
  assert.equal(list.views.length, 1);
  assert.equal(list.error, null);
  globalThis.localStorage = undefined;
  await assert.rejects(store.list(), { code: "STORAGE_FAILED" });
  globalThis.localStorage = storage;
  stored.set("omgr:1:views:kim:orders", "{");
  await assert.rejects(store.save({ id: null, name: "b", scope: "private", settings: {} }), { code: "STORAGE_FAILED" });
  assert.equal(stored.get("omgr:1:views:kim:orders"), "{");
});

const info = (id, more = {}) => ({ id, name: id, scope: "private", editable: true, ...more });

function fakeStore(views = [info("a"), info("b", { editable: false, scope: "public" })]) {
  const calls = [];
  return {
    calls,
    views,
    answers: {},
    async call(name, input, context, fallback) {
      calls.push([name, input]);
      const answer = this.answers[name];
      return answer ? answer(input, context) : fallback();
    },
    list(context) { return this.call("list", null, context, () => ({ views: this.views, defaultId: null })); },
    read(input, context) { return this.call("read", input, context, () => ({ view: this.views.find(({ id }) => id === input.id), settings: settings() })); },
    save(input, context) { return this.call("save", input, context, () => info(input.id ?? "new", { name: input.name, scope: input.scope })); },
    remove(input, context) { return this.call("remove", input, context, () => undefined); },
    setDefault(input, context) { return this.call("setDefault", input, context, () => undefined); },
  };
}

const failure = (code) => () => { throw Object.assign(new Error(code), { code }); };

async function loaded(store = fakeStore(), more = {}) {
  const list = new ViewList({ store, scopes: ["private", "group", "public"], ...more });
  await list.load();
  return list;
}

test("앞선 요청의 늦은 응답은 버린다", async () => {
  const store = fakeStore();
  const list = await loaded(store);
  const waiting = [];
  const signals = [];
  store.answers.read = ({ id }, { signal }) => new Promise((resolve) => {
    signals.push(signal);
    waiting.push(() => resolve({ view: info(id), settings: settings() }));
  });
  const first = list.read("a");
  const second = list.read("b");
  assert.equal(signals[0].aborted, true);
  assert.equal(list.busy, true);
  waiting[1]();
  assert.equal((await second).view.id, "b");
  waiting[0]();
  assert.equal(await first, null);
  assert.equal(list.currentId, "b");
  assert.equal(list.busy, false);
});

test("버린 목록은 늦은 응답을 받지 않는다", async () => {
  const store = fakeStore();
  let done;
  store.answers.list = () => new Promise((resolve) => { done = resolve; });
  const list = new ViewList({ store });
  const pending = list.load();
  list.dispose();
  done({ views: [info("a")], defaultId: null });
  assert.equal(await pending, null);
  assert.deepEqual(list.views, []);
});

test("모양이 잘못된 답은 받지 않는다", async () => {
  for (const answer of [null, { views: {} }, { views: [{ id: 1 }], defaultId: null }, { views: [info("a"), info("a")], defaultId: null }, { views: [] }]) {
    const store = fakeStore();
    store.answers.list = () => answer;
    const list = new ViewList({ store });
    await assert.rejects(list.load(), { code: "RESPONSE_INVALID" });
    assert.deepEqual(list.views, []);
  }
});

test("읽기를 거절당한 보기만 목록에서 뺀다", async () => {
  const store = fakeStore();
  const list = await loaded(store);
  store.answers.read = failure("ACCESS_DENIED");
  await assert.rejects(list.read("a"), { code: "ACCESS_DENIED" });
  assert.deepEqual(list.views.map(({ id }) => id), ["b"]);
  assert.equal(list.failedAction, null);
  store.answers.list = failure("ACCESS_DENIED");
  await assert.rejects(list.load());
  assert.deepEqual(list.views, []);
});

test("충돌은 구분하고 덮어쓰기는 원본을 다시 읽은 뒤 저장한다", async () => {
  const store = fakeStore();
  const list = await loaded(store);
  await list.read("a");
  store.answers.save = failure("CONFLICT");
  await assert.rejects(list.overwrite("a", settings()), { code: "CONFLICT" });
  assert.deepEqual(list.conflict, { id: "a" });
  assert.equal(list.currentId, "a");
  assert.equal(await list.retry(), null);
  delete store.answers.save;
  store.calls.length = 0;
  await list.overwrite("a", settings(), { force: true });
  assert.deepEqual(store.calls.map(([name]) => name), ["read", "save"]);
  assert.equal(list.conflict, null);
});

test("고칠 수 없는 보기와 겹친 이름, 긴 이름은 보내지 않는다", async () => {
  const store = fakeStore([info("a"), info("b", { editable: false, scope: "public" }), info("g", { scope: "group", groups: ["team-a"] })]);
  const list = await loaded(store);
  store.calls.length = 0;
  for (const run of [() => list.overwrite("b", settings()), () => list.rename("b", "x"), () => list.remove("b")]) {
    await assert.rejects(run(), { code: "ACCESS_DENIED" });
  }
  await assert.rejects(list.saveAs({ name: " a " }, settings()), { code: "VIEW_NAME_TAKEN" });
  await assert.rejects(list.saveAs({ name: "g", scope: "group", groups: ["team-a"] }, settings()), { code: "VIEW_NAME_TAKEN" });
  await assert.rejects(list.saveAs({ name: "가".repeat(61) }, settings()), { code: "VIEW_NAME_INVALID" });
  await assert.rejects(list.saveAs({ name: "  " }, settings()), { code: "VIEW_NAME_INVALID" });
  await assert.rejects(list.saveAs({ name: "x", scope: "common" }, settings()), { code: "FEATURE_NOT_CONNECTED" });
  assert.deepEqual(store.calls, []);
  await list.saveAs({ name: "g", scope: "group", groups: ["team-b"] }, settings());
  assert.ok(!JSON.stringify(store.calls[0][1].settings).includes("row-2"));
});

test("저장에 실패하면 목록과 지금 보기를 두고 다시 시도한다", async () => {
  const store = fakeStore();
  const list = await loaded(store);
  await list.read("a");
  const before = list.views;
  store.answers.remove = failure("NETWORK_ERROR");
  await assert.rejects(list.remove("a"), { code: "NETWORK_ERROR" });
  assert.deepEqual([list.views, list.currentId], [before, "a"]);
  delete store.answers.remove;
  await list.retry();
  assert.deepEqual([list.views.map(({ id }) => id), list.currentId], [["b"], null]);
});

test("저장을 끈 항목은 보내지 않는다", async () => {
  const store = fakeStore();
  const list = await loaded(store, { save: { query: false } });
  await list.saveAs({ name: "n" }, settings());
  assert.equal(store.calls.at(-1)[1].settings.query, undefined);
  assert.equal((await list.read("a")).settings.query, undefined);
});

test("두 언어의 문구 키가 같고 표의 문구에 합쳐진다", () => {
  assert.deepEqual(Object.keys(VIEW_MESSAGES.ko), Object.keys(VIEW_MESSAGES.en));
  assert.equal(createTranslator(MESSAGES.ko, "ko").error("CONFLICT"), VIEW_MESSAGES.ko["error.CONFLICT"]);
});

test("다른 창에서 고친 보기는 덮어쓰지 않는다", async () => {
  const kept = new Map();
  const before = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key) => kept.get(key) ?? null, setItem: (key, text) => kept.set(key, text) } });
  try {
    const [one, two] = [new LocalViewStore({ user: "u", menu: "m" }), new LocalViewStore({ user: "u", menu: "m" })];
    const saved = await one.save({ id: null, name: "가", scope: "private", settings: { version: 1 } });
    await two.list();
    await one.save({ ...saved, settings: { version: 1, pageSize: 20 } });
    await two.list();
    await assert.rejects(two.save({ ...saved, settings: { version: 1, pageSize: 50 } }), { code: "CONFLICT" });
    await two.read({ id: saved.id });
    await two.save({ ...saved, settings: { version: 1, pageSize: 50 } });
  } finally {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: before });
  }
});
