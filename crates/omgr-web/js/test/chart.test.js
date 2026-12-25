// 차트의 구성, 자료 변환과 고른 항목의 조건
import assert from "node:assert/strict";
import { test } from "node:test";
import { canNarrow, chartData, chartPlan, fixSteps, focusOf, itemKey, OTHERS, periodOf, picksOf, Slots, stepAt, stepsOf } from "../chart-model.js";
import { chartOption, inkOn } from "../chart-option.js";
import { chartMessages } from "../messages-charts.js";
import { createTranslator, MESSAGES } from "../messages.js";
import { fillChart, readChart, readChartOptions, saveChart } from "../options-chart.js";
import { readOptions } from "../options.js";

const { columns, ...options } = readOptions({
  rows: [], rowKey: "id", locale: "ko",
  columns: [{ key: "region", title: "지역" }, { key: "kind", title: "분류" }, { key: "day", title: "날짜", type: "date" }, { key: "amount", title: "금액", type: "number" }, { key: "secret", title: "비밀", mask: "phone" }],
});
const columnsByKey = new Map(columns.map((column) => [column.key, column]));
const t = createTranslator(MESSAGES.ko, "ko");
const view = { t, say: createTranslator(chartMessages.ko, "ko"), options, columnsByKey, calculated: [], cellContext: { format: (_, value) => String(value) } };
const context = { columnsByKey, calendar: { fiscalMonth: 4, fiscalDay: 1 } };
const engine = { init() {} };
const heading = (...path) => ({ path, leaf: path.length > 0 });

test("구성에서 잘못된 곳을 알리고 저장한 구성에서는 그것만 뺀다", () => {
  for (const [given, path] of [
    [{ type: "radar" }, "chart.type"], [{ x: "none" }, "chart.x.key"], [{ x: "secret" }, "chart.x.key"], [{ values: [{ key: "region", kind: "sum" }] }, "chart.values[0].kind"],
    [{ colors: { 서울: "red" } }, "chart.colors"], [{ series: "kind", values: ["amount", { key: "amount", kind: "avg" }] }, "chart.series"], [{ values: Array(5).fill("amount") }, "chart.values"],
  ]) assert.throws(() => readChart(given, columns), { code: "OPTION_INVALID", path }, JSON.stringify(given));
  const lost = [];
  const kept = readChart({ type: "line", x: "gone", series: "kind", values: ["amount"] }, columns, { lost });
  assert.deepEqual([kept.type, kept.x, kept.series.key, kept.values[0].kind, lost], ["line", null, "kind", "sum", ["x"]]);
});

test("서버가 자료를 가진 표에는 집계할 함수가 있어야 한다", () => {
  const given = { engine, x: "region" };
  assert.throws(() => readChartOptions(given, columns, { local: false, pivot: false }), { path: "load" });
  assert.throws(() => readChartOptions({ x: "region" }, columns, { local: true, pivot: false }), { path: "engine" });
  assert.throws(() => readChartOptions({ ...given, refresh: 200 }, columns, { local: true, pivot: false }), { path: "refresh" });
  assert.equal(readChartOptions({ ...given, load: async () => {} }, columns, { local: false, pivot: false }).chart.place, "top");
});

test("축과 값을 정하지 않으면 표에서 고르고 묶음을 따를 수 있다", () => {
  const blank = readChart({}, columns);
  const filled = fillChart(blank, columns);
  assert.deepEqual([filled.x.key, filled.values], ["day", [{ key: null, kind: "rows", format: null }]]);
  const by = [{ key: "region" }, { key: "kind" }];
  assert.deepEqual(fillChart({ ...blank, data: "group" }, columns, by).series, by[1]);
  // 원형은 계열로 나누지 않고, 볼 수 없는 열로 묶은 기준은 쓰지 않는다.
  assert.equal(fillChart({ ...blank, type: "pie", data: "group" }, columns, by).series, null);
  assert.equal(fillChart({ ...blank, type: "donut", x: by[0], series: by[1] }, columns).series, null);
  assert.deepEqual(fillChart({ ...blank, data: "group" }, columns.filter(({ key }) => key !== "region"), by).x, by[1]);
});

test("공유하는 구성에는 자료의 값이 든 이름과 고른 셀을 넣지 않는다", () => {
  const chart = readChart({ colors: { 서울: "#112233" }, data: "cells", cells: { keys: ["a"], columns: ["amount"] } }, columns);
  const own = saveChart(chart);
  assert.deepEqual([own.cells, own.data, own.colors], [undefined, "result", { 서울: "#112233" }]);
  assert.deepEqual(saveChart(chart, { shared: true }).colors, {});
});

test("집계 결과를 순서대로 놓고 계열이 많으면 기타로 모은다", () => {
  const chart = readChart({ x: "region", series: "kind", values: ["amount"], order: "desc" }, columns);
  const kinds = Array.from({ length: 10 }, (_, at) => `k${at}`);
  const result = { rows: [heading("가"), heading("나"), heading()], columns: [...kinds.map((kind) => heading(kind)), heading()], cells: [[...kinds.map(() => [1]), [10]], [...kinds.map((_, at) => (at === 0 ? [] : [2])), [18]], [[]]] };
  const data = chartData(chart, result, view);
  assert.deepEqual(data.categories.map(({ text }) => text), ["나", "가"]);
  assert.equal(data.series.length, 8);
  assert.deepEqual([data.series[7].token, data.series[7].values, data.series[7].text], [OTHERS, [6, 3], "기타 3개"]);
  assert.equal(data.series[0].values[0], null, "자료가 없는 자리는 0이 아니다");
  // 평균은 더할 수 없으므로 모으지 않고 뺀 것을 알린다.
  const averages = chartData({ ...chart, values: [{ key: "amount", kind: "avg", format: null }] }, result, view);
  assert.deepEqual([averages.series.length, averages.omitted.series], [8, 2]);
});

test("원형은 음수를 빼고 알리며 작은 조각을 모은다", () => {
  const chart = readChart({ type: "pie", x: "region", values: ["amount"] }, columns);
  const values = [-5, 0, 9, 8, 7, 6, 5, 4, 3, 2, 1];
  const data = chartData(chart, { rows: values.map((_, at) => heading(`r${at}`)), columns: [heading()], cells: values.map((value) => [[value]]) }, view);
  assert.equal(data.omitted.negative, 1);
  assert.deepEqual(data.series[0].values, [9, 8, 7, 6, 5, 4, 3, 3]);
  assert.equal(data.categories.at(-1).token, OTHERS);
});

test("고른 항목을 더하고 뺀 합집합을 조건으로 바꾸고 다시 항목으로 푼다", () => {
  const chart = { x: { key: "region" }, series: null };
  const keys = (...names) => names.map((x) => itemKey({ x }));
  assert.equal(focusOf([], chart, context), null);
  assert.deepEqual(focusOf(keys("서울", "부산"), chart, context), { key: "region", op: "in", values: ["서울", "부산"] });
  assert.deepEqual(focusOf(keys("서울", null), chart, context), { any: [{ key: "region", op: "in", values: ["서울"] }, { key: "region", op: "empty" }] });
  assert.equal(focusOf(keys(OTHERS), chart, context), null);
  const all = keys("서울", "부산", "대구", null);
  for (const picked of [keys("서울"), keys("부산", "서울"), keys("서울", null)]) assert.deepEqual(picksOf(focusOf(picked, chart, context), all, chart, context).sort(), [...picked].sort());
  const split = { x: { key: "day", unit: "month" }, series: { key: "kind" } };
  const pairs = ["2026-01", "2026-02"].flatMap((x) => ["가", "나", null].map((series) => itemKey({ x, series })));
  const picked = [pairs[0], pairs[1], pairs[5]];
  const focus = focusOf(picked, split, context);
  assert.deepEqual(focus.any[0], { all: [{ key: "day", op: "between", value: "2026-01-01", to: "2026-01-31" }, { key: "kind", op: "in", values: ["가", "나"] }] });
  assert.deepEqual(picksOf(focus, pairs, split, context), picked);
  // 표의 다른 조건이면 고른 항목이 아니다.
  assert.deepEqual(picksOf({ key: "region", op: "equals", value: "서울" }, all, chart, context), []);
});

test("날짜 묶음과 숫자 구간의 양 끝", () => {
  const { calendar } = context;
  assert.deepEqual(periodOf("month", "2024-02"), ["2024-02-01", "2024-02-29"]);
  assert.deepEqual(periodOf("quarter", "2026-Q4"), ["2026-10-01", "2026-12-31"]);
  assert.deepEqual(periodOf("half", "2026-H2"), ["2026-07-01", "2026-12-31"]);
  assert.deepEqual(periodOf("week", "2025-12-29"), ["2025-12-29", "2026-01-04"]);
  assert.deepEqual(periodOf("fiscal", "2025", calendar), ["2025-04-01", "2026-03-31"]);
  assert.equal(periodOf("weekday", "1"), null);
  assert.equal(canNarrow({ key: "day", unit: "weekday" }, columnsByKey.get("day")), false);
  const steps = { x: { key: "amount", steps: { size: 10 } }, series: null };
  assert.deepEqual(focusOf([itemKey({ x: "10..20" })], steps, context), { all: [{ key: "amount", op: "gte", value: 10 }, { key: "amount", op: "lt", value: 20 }] });
  assert.deepEqual(fixSteps({ key: "amount", steps: { parts: 3 } }, ["..5", "5..9", "9..", null]).steps, { edges: [5, 9] });
});

test("계열이 줄었다 늘어도 남은 계열의 색 자리는 그대로다", () => {
  const slots = new Slots();
  assert.deepEqual(slots.assign(["가", "나", "다"]), [0, 1, 2]);
  assert.deepEqual(slots.assign(["다"]), [2]);
  assert.deepEqual(slots.assign(["나", "다"]), [1, 2]);
});

test("그리는 옵션에 축은 하나이고 고른 항목만 또렷하다", () => {
  const chart = readChart({ x: "region", values: ["amount"] }, columns);
  assert.deepEqual(chartPlan(chart, { calendar: {}, items: 5 }).limits, { rows: 5, columns: 100 });
  const data = chartData(chart, { rows: [heading("가"), heading("나")], columns: [heading()], cells: [[[3]], [[-1]]] }, view);
  const look = { text: "#111111", muted: "#555555", line: "#dddddd", background: "#ffffff", font: "sans", size: 12 };
  const made = chartOption(chart, data, { colors: ["#257de0"], look, locale: "ko", width: 400, height: 200, picked: new Set([itemKey({ x: "가" })]), linked: new Set([itemKey({ x: "나" })]) });
  assert.ok(!Array.isArray(made.yAxis));
  const [one, two] = made.series[0].data;
  assert.deepEqual([one.itemStyle.opacity, two.itemStyle.opacity, two.itemStyle.borderColor], [undefined, 0.28, "#111111"]);
  assert.deepEqual([inkOn("#ffffff"), inkOn("#000000")], ["#191919", "#ffffff"]);
});

test("두 언어의 차트 문구 키가 같다", () => {
  assert.deepEqual(Object.keys(chartMessages.en).sort(), Object.keys(chartMessages.ko).sort());
});

test("더할 수 없는 값의 원형은 계열의 첫 값이 아니라 전체의 값을 쓰고, 가장 큰 값은 마지막 구간에 든다", () => {
  const chart = readChart({ type: "pie", x: "region", series: "kind", values: [{ key: "amount", kind: "avg" }] }, columns);
  const result = { rows: [heading("a"), heading("b")], columns: [heading(), heading("x"), heading("y")], cells: [[[5], [1], [9]], [[5], [9], [1]]] };
  assert.deepEqual(chartData(chart, result, view).series[0].values, [5, 5]);
  const steps = stepsOf([0.1, 0.1 + 0.2]);
  assert.equal(stepAt(steps, 0.1 + 0.2), steps.length - 1);
  assert.equal(stepAt([], 1), -1);
});

test("아주 큰 값도 구간을 나누기를 끝내고 다른 값을 다른 색으로 칠한다", () => {
  const large = [1e12, 1e12 + 1, 1e12 + 2];
  const steps = stepsOf(large);
  assert.equal(new Set(large.map((value) => stepAt(steps, value))).size, 3);
  assert.ok(stepsOf([1e15, 1e15 + 0.125]).every(({ from, to }) => from < to));
  assert.ok(stepsOf([-9e15, 9e15]).length > 1);
  // 작은 수의 경계는 짧게 적는다.
  assert.deepEqual(stepsOf([0.1, 0.5]).map(({ from }) => from), [0.1, 0.2, 0.3, 0.4]);
});
