import assert from "node:assert/strict";
import { test } from "node:test";
import { OmgrError } from "../core.js";
import { isHeadingKey, pathOf } from "../group-text.js";
import { keepBy, kindFits } from "../options-group.js";
import { readOptions } from "../options.js";
import { calculatedKey, kindsOf, namesIn, readPivot, readValueName, valueName } from "../options-pivot.js";
import { conditionOf, exprOf, exprText, isShut, planOf } from "../pivot-model.js";

const COLUMNS = [
  { key: "region", title: "지역" },
  { key: "day", title: "주문일", type: "date", group: { unit: "quarter" } },
  { key: "qty", title: "수량", type: "number", rollup: "sum", group: { steps: { size: 10 } } },
  { key: "memo", title: "메모", group: false },
];
const read = (group, more = {}) => readOptions({ rows: [], columns: COLUMNS, group, ...more });
const fails = (path) => (error) => error instanceof OmgrError && error.code === "OPTION_INVALID" && error.path === path;
const rejects = (group, path, more) => assert.throws(() => read(group, more), fails(path));

test("묶는 기준을 열에 정한 단위와 구간으로 채운다", () => {
  assert.equal(readOptions({ rows: [], columns: [{ key: "region", title: "지역" }], group: false }).group, null);
  const { by, subtotal, tree } = read(["region", "day", { key: "day", unit: "month", direction: "desc" }, "qty"]).group;
  assert.deepEqual(by.map(({ key, unit, steps, direction }) => [key, unit, steps, direction]), [
    ["region", null, null, "asc"], ["day", "quarter", null, "asc"], ["day", "month", null, "desc"], ["qty", null, { size: 10, from: 0 }, "asc"],
  ]);
  assert.deepEqual([subtotal, tree.expanded, tree.select], ["top", 0, "all"]);
  assert.equal(read({ expanded: true }).group.tree.expanded, null);
});

test("잘못된 묶기 설정의 위치를 알린다", () => {
  rejects(["memo"], "group.by[0].key");
  rejects(["region", "region"], "group.by[1].key");
  rejects([{ key: "region", unit: "month" }], "group.by[0].unit");
  rejects([{ key: "qty", steps: { edges: [3, 1] } }], "group.by[0].steps.edges");
  rejects([{ key: "qty", steps: { size: 1, parts: 2 } }], "group.by[0].steps");
  rejects({ by: ["day"], fiscalStart: "02-30" }, "group.fiscalStart");
  rejects({ by: ["region"], expanded: -1 }, "group.expanded");
  rejects(["region"], "group", { tree: { parent: "region" } });
});

test("저장한 묶기에서 지금 쓸 수 있는 기준만 남긴다", () => {
  const { columns } = read(true);
  assert.deepEqual(keepBy([{ key: "gone" }, "region", "memo", "region", { key: "day", unit: "week" }], columns).map(({ key, unit }) => [key, unit]), [["region", null], ["day", "week"]]);
  assert.deepEqual(keepBy("region", columns), []);
});

test("묶음의 키에서 자리를 읽고 앱의 키와 섞지 않는다", () => {
  assert.deepEqual(pathOf('omgr:group:["서울",null]'), ["서울", null]);
  assert.deepEqual(pathOf("omgr:group:x"), []);
  assert.deepEqual([isHeadingKey("omgr:group:[]"), isHeadingKey("서울"), isHeadingKey(undefined)], [true, false, false]);
  assert.deepEqual([kindFits("median", "text"), kindFits("max", "date"), kindFits("count", "text")], [false, true, true]);
});

const base = read(true).columns.map((column) => ({ ...column, pivot: null }));
const PIVOT = {
  rows: ["region"], columns: ["day"], values: ["qty", { key: null }, { key: calculatedKey("rate") }],
  filters: [{ key: "region", values: ["서울", "서울", null] }], calculated: [{ id: "rate", title: "평균", expr: "[qty:sum] / [:rows]" }],
};

test("피벗의 구성을 읽고 볼 수 없는 필드는 빼며 무엇을 뺐는지 알린다", () => {
  const pivot = readPivot(PIVOT, base);
  assert.deepEqual(pivot.values.map(valueName), ["qty:sum", ":rows", "calc:rate:after"]);
  assert.deepEqual(pivot.filters[0].values, ["서울", null]);
  const lost = [];
  const left = readPivot(PIVOT, base.filter(({ key }) => key !== "qty"), "pivot", lost);
  assert.deepEqual([left.values.map(valueName), left.calculated, lost], [[":rows"], [], ["평균", "qty", calculatedKey("rate")]]);
  assert.throws(() => readPivot({ rows: ["region"], columns: ["region"] }, base), fails("pivot.columns[0].key"));
  assert.throws(() => readPivot({ values: [{ key: "region", kind: "sum" }] }, base), fails("pivot.values[0].kind"));
  assert.equal(kindsOf(base[0])[0], "count");
});

test("값의 이름과 식의 이름을 오간다", () => {
  assert.deepEqual([readValueName("a:b:sum"), readValueName(":rows"), readValueName("x")], [{ key: "a:b", kind: "sum" }, { key: null, kind: "rows" }, null]);
  const names = new Map([["qty:sum", "수량 합계"], [":rows", "건수"]]);
  const expr = "[qty:sum] / [:rows]";
  assert.equal(exprText(expr, names), "[수량 합계] / [건수]");
  assert.equal(exprOf("[수량 합계] / [건수]", names), expr);
  assert.deepEqual(namesIn(expr), ["qty:sum", ":rows"]);
});

test("고른 값이 하나도 없으면 묻지 않고 요청에는 자리마다 집계 하나씩 담는다", () => {
  const { filters, ...pivot } = readPivot(PIVOT, base);
  assert.equal(isShut([{ key: "region", values: [] }]), true);
  assert.equal(isShut(filters), false);
  assert.equal(conditionOf([], base), null);
  assert.notEqual(conditionOf(filters, base), null);
  const { plan } = planOf(pivot, { calendar: { weekStart: 1, fiscalMonth: 1, fiscalDay: 1 }, limits: { rows: 10, columns: 10 } });
  assert.deepEqual([plan.rows.length, plan.columns.length], [1, 1]);
});
