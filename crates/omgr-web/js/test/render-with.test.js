import assert from "node:assert/strict";
import { test } from "node:test";
import { readCell } from "../cell-kinds.js";
import { motionAllowed, planRows, signature } from "../motion.js";
import { readOptions } from "../options.js";
import { renderWith } from "../render-with.js";
import { splitSize } from "../split.js";

const tools = {
  check(condition, path) {
    if (!condition) throw new Error(path);
  },
  readFunction(value, path) {
    if (value === undefined || value === null) return null;
    if (typeof value !== "function") throw new Error(path);
    return value;
  },
};

test("custom 셀은 mount가 있어야 하고 update와 unmount는 없어도 된다", () => {
  const mount = () => {};
  assert.deepEqual(readCell({ kind: "custom", mount }, "cell", tools), { kind: "custom", mount, update: null, unmount: null });
  assert.throws(() => readCell({ kind: "custom" }, "cell", tools), { message: "cell.mount" });
  assert.throws(() => readCell("custom", "cell", tools), { message: "cell.mount" });
  assert.throws(() => readCell({ kind: "custom", mount, update: 1 }, "cell", tools), { message: "cell.update" });
});

test("renderWith는 값이 바뀌면 다시 그리기만 하고 마지막 해제 함수를 끝에 한 번 부른다", () => {
  const log = [];
  let give = true;
  const cell = renderWith((element, { value }) => {
    log.push(`render ${value}`);
    return give ? () => log.push(`cleanup ${value}`) : undefined;
  });
  const state = cell.mount({}, { value: 1 });
  cell.update(state, { value: 2 });
  give = false;
  cell.update(state, { value: 3 });
  cell.unmount(state);
  cell.unmount(state);
  assert.deepEqual(log, ["render 1", "render 2", "render 3", "cleanup 2"]);
});

test("renderWith는 같은 해제 함수를 다시 받으면 부르지 않는다", () => {
  let count = 0;
  const release = () => { count += 1; };
  const cell = renderWith(() => release);
  const state = cell.mount({}, {});
  cell.update(state, {});
  assert.equal(count, 0);
  cell.unmount(state);
  assert.equal(count, 1);
  assert.throws(() => renderWith(null), { code: "OPTION_INVALID" });
});

test("motion 옵션은 auto와 none만 받는다", () => {
  const options = { columns: [{ key: "name", title: "이름" }], rows: [] };
  assert.equal(readOptions(options).motion, "auto");
  assert.equal(readOptions({ ...options, motion: "none" }).motion, "none");
  assert.throws(() => readOptions({ ...options, motion: false }), { path: "motion" });
});

const rows = (...list) => new Map(list.map(([key, top, value = 0]) => [key, { top, values: new Map([["v", value]]) }]));

test("옮긴 행, 새 행, 사라진 행과 바뀐 값을 가린다", () => {
  const plan = planRows(rows(["a", 0], ["b", 30], ["c", 60], ["d", 90]), rows(["b", 0], ["a", 30, 1], ["e", 60]), (key) => key === "d");
  assert.deepEqual(plan, { moved: ["b", "a"], appeared: ["e"], vanished: ["c"], changed: [["a", ["v"]]] });
});

test("앞선 행이 없거나 바뀐 행이 60개를 넘으면 움직이지 않는다", () => {
  const many = (count, shift) => rows(...Array.from({ length: count }, (_, at) => [`k${at}`, at * 30 + shift]));
  assert.equal(planRows(new Map(), many(3, 0), () => false), null);
  assert.equal(planRows(many(60, 0), many(60, 30), () => false).moved.length, 60);
  assert.equal(planRows(many(61, 0), many(61, 30), () => false), null);
});

test("값의 글자는 그 자리에서 고친 배열도 가린다", () => {
  const values = [1, 2];
  const before = signature(values);
  values.push(3);
  assert.notEqual(signature(values), before);
  assert.notEqual(signature(1), signature("1"));
  assert.equal(motionAllowed(null), false);
});

test("분할 크기는 최소를 지키고, 지킬 수 없으면 비율대로 줄인다", () => {
  assert.equal(splitSize(1000, 0.5, 120), 500);
  assert.equal(splitSize(1000, 0.05, 120), 120);
  assert.equal(splitSize(1000, 0.99, 120), 880);
  assert.equal(splitSize(200, 0.25, 120), 50);
  assert.equal(splitSize(0, 0.5, 120), 0);
});
