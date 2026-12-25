import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseLayout, copyOf, forDevice, formatsFor, forView, initialOf, layoutOf } from "../grid-state.js";

const rule = (id, column, more = {}) => ({ id, column, target: "cell", when: { op: "gt", value: 1 }, style: { tone: "bad" }, enabled: true, ...more });
const own = [rule("one", "name"), rule("two", "count")];
const base = { density: "normal", theme: "auto", columns: { order: ["name", "count"] }, pins: { top: ["a"], bottom: [], collapsed: false }, formats: own, ownFormats: own };
const options = {
  density: "normal", theme: "auto", formats: own, columns: [{ key: "name", type: "text" }, { key: "count", type: "number" }], pinnedRows: { top: ["a"], bottom: [] },
  settings: { columns: true, density: ["normal", "compact"], theme: ["omgr-dark"], formats: true }, split: { user: true, direction: "none" },
  defaultFilters: { kind: "x" }, defaultCondition: null, defaultSort: [], pageSize: 20, pageSizes: [20, 50],
};

test("볼 수 있는 열을 모르면 배치에 모양만 담고, 고치지 않은 서식은 담지 않는다", () => {
  assert.deepEqual(layoutOf({ ...base, viewable: null, split: { direction: "rows" } }), { density: "normal", theme: "auto" });
  const plain = layoutOf({ ...base, viewable: ["name", "count"] });
  assert.deepEqual(Object.keys(plain), ["density", "theme", "columns", "pins"]);
  const changed = layoutOf({ ...base, formats: [...own, rule("mine", "count")], viewable: ["name"], split: { direction: "rows" }, compare: { keys: ["a"] } });
  // 볼 수 없는 열의 조건은 남기지 않고, 옵션에 있던 규칙은 이름만 남긴다.
  assert.deepEqual(changed.formats.map((item) => Object.keys(item).length > 2), [true, false]);
  assert.deepEqual([changed.split, changed.compare], [{ direction: "rows" }, { keys: ["a"] }]);
});

test("기기에는 어떤 행을 보았는지 남기지 않고 원래 상태는 그대로 둔다", () => {
  const layout = Object.freeze({ density: "normal", pins: Object.freeze({ top: ["secret-1"], bottom: ["secret-2"], collapsed: true }), compare: Object.freeze({ keys: ["secret-3"], base: "secret-3", open: true, side: "bottom" }) });
  const kept = forDevice(layout);
  assert.equal(JSON.stringify(kept).includes("secret"), false);
  assert.deepEqual(kept, { density: "normal", pins: { collapsed: true }, compare: { side: "bottom" } });
  assert.deepEqual(forDevice({ density: "normal" }), { density: "normal" });
});

test("보기에는 상위 표가 정한 조건을 담지 않는다", () => {
  const state = Object.freeze({ search: "가", filters: Object.freeze({ order: "o1", kind: "x" }) });
  assert.deepEqual(forView(state, { parent: { column: "order" }, chart: { type: "bar" } }), { search: "가", filters: { kind: "x" }, chart: { type: "bar" } });
  assert.deepEqual(forView(state), state);
});

test("처음 값은 켠 기능만 담는다", () => {
  const first = initialOf(options, { columns: { order: [] } });
  assert.deepEqual([first.filters, first.pageSize, first.layout.pins], [{ kind: "x" }, 20, { top: ["a"], bottom: [], collapsed: false }]);
  assert.equal("tree" in first || "split" in first.layout, false);
  assert.deepEqual(initialOf(options, { columns: {}, split: { direction: "rows" }, tree: { depth: 1 } }).tree, { depth: 1 });
});

test("받은 서식을 고쳐도 표의 서식은 그대로이고 함수는 옮긴다", () => {
  const judge = () => ({ tone: "good" });
  const rules = [rule("one", "name", { when: judge }), rule("two", "count"), rule("three", "hidden")];
  const given = formatsFor(rules, ["name", "count"]);
  assert.deepEqual(given.map(({ id }) => id), ["one", "two"]);
  assert.equal(given[0].when, judge);
  given[1].when.value = 99;
  given[1].style.tone = "good";
  given.pop();
  assert.deepEqual([rules[1].when.value, rules[1].style.tone, rules.length], [1, "bad", 3]);
  const at = new Date(0);
  assert.equal(copyOf({ at }).at, at);
});

test("남긴 배치는 낡거나 깨진 항목만 옵션의 값으로 두고, 앱이 준 것은 사용자에게 열지 않은 선택지도 쓴다", () => {
  const saved = { columns: { order: ["count"] }, density: "compact", theme: "omgr-dark", pins: { top: ["b", 3, "b"], bottom: ["b", "c"], collapsed: true }, split: { direction: "rows" } };
  assert.deepEqual(chooseLayout(saved, options), {
    pins: { top: ["b"], bottom: ["c"], collapsed: true }, columns: { order: ["count"] }, split: { direction: "rows" }, compare: undefined, density: "compact", theme: "omgr-dark", formats: own,
  });
  const closed = { ...options, settings: null, split: { user: false } };
  const plain = chooseLayout({ ...saved, density: "huge", theme: "neon", pins: { top: "a", bottom: null } }, closed);
  assert.deepEqual([plain.columns, plain.split, plain.density, plain.theme, plain.pins], [null, null, "normal", "auto", { top: [], bottom: [], collapsed: false }]);
  const given = chooseLayout(saved, closed, { given: true });
  assert.deepEqual([given.columns, given.split, given.density, given.theme], [saved.columns, saved.split, "compact", "omgr-dark"]);
  assert.deepEqual(chooseLayout({}, options).pins, { top: ["a"], bottom: [], collapsed: false });
});
