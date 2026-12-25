import assert from "node:assert/strict";
import { test } from "node:test";
import { OmgrError } from "../core.js";
import { turnFixed } from "../formula-input.js";
import { lettersOf } from "../formula-layer.js";
import { readOptions } from "../options.js";

const number = (key, more = {}) => ({ key, title: key, type: "number", ...more });
const base = { rows: [], editing: true, columns: [number("a", { editable: true, formulas: true }), number("b", { formula: "=[a]*2" })] };
const rejects = (change, path) =>
  assert.throws(() => readOptions({ ...base, ...change }), (error) => error instanceof OmgrError && error.code === "OPTION_INVALID" && error.path === path);

test("수식을 쓰는 열이 있을 때만 수식 설정을 만든다", () => {
  assert.equal(readOptions({ rows: [], columns: [number("a")] }).formulas, null);
  const { formulas, columns } = readOptions(base);
  assert.deepEqual([formulas.field, formulas.store, formulas.mode, formulas.extras, formulas.bar, formulas.view], ["formulas", "both", "auto", ["refs", "error"], true, true]);
  assert.deepEqual(columns.map(({ formula }) => formula), [null, "=[a]*2"]);
});

test("잘못된 수식 설정의 위치를 알린다", () => {
  rejects({ columns: [number("a", { formula: "[b]" })] }, "columns[0].formula");
  rejects({ columns: [number("a", { formula: "=1", editable: true })] }, "columns[0].editable");
  rejects({ columns: [number("a", { formulas: true })] }, "columns[0].formulas");
  rejects({ columns: [number("a", { formula: "=1", numeric: { rounding: "near" } })] }, "columns[0].numeric.rounding");
  rejects({ formulas: { field: "a" } }, "formulas.field");
  rejects({ formulas: { store: "none" } }, "formulas.store");
  rejects({ formulas: { extras: ["refs", "who"] } }, "formulas.extras[1]");
  rejects({ formulas: { mode: "later" } }, "formulas.mode");
  rejects({ formulas: { names: { "1a": { columns: ["a"] } } } }, "formulas.names.1a");
  rejects({ formulas: { names: { all: { columns: ["z"] } } } }, "formulas.names.all.columns");
  rejects({ formulas: { grids: { "1a": () => null } } }, "formulas.grids.1a");
  rejects({ formulas: { grids: { prices: {} } } }, "formulas.grids.prices");
  rejects({ formulas: { limits: { cells: 0 } } }, "formulas.limits.cells");
  rejects({ formulas: { limits: { memory: 1 } } }, "formulas.limits.memory");
  rejects({ formulas: { errors: { stock: { title: "재고" } } } }, "formulas.errors.stock");
  rejects({ columns: [number("a")], formulas: {} }, "formulas");
});

test("열 번호를 글자로 바꾼다", () => {
  assert.deepEqual([0, 25, 26, 51, 52, 701, 702].map(lettersOf), ["A", "Z", "AA", "AZ", "BA", "ZZ", "AAA"]);
});

test("F4는 고정하는 자리를 차례로 바꾼다", () => {
  assert.deepEqual(["A1", "$A$1", "A$1", "$A1", "A1:B2", "A:B"].map(turnFixed), ["$A$1", "A$1", "$A1", "A1", "$A$1:$B$2", "$A:$B"]);
});
