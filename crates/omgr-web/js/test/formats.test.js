import assert from "node:assert/strict";
import { test } from "node:test";
import { applyFormats, readFormats, restoreFormats, saveFormats } from "../format-rules.js";
import { CONDITION_MESSAGES } from "../messages-conditions.js";
import { FORMAT_MESSAGES } from "../messages-formats.js";

const columns = [
  { key: "name", title: "이름" },
  { key: "amount", title: "금액", type: "number" },
  { key: "due", title: "기한", type: "date" },
  { key: "dept", title: "부서", type: "org", options: [{ value: "a", label: "영업" }, { value: "b", label: "영업1", parent: "a" }] },
];
const columnsByKey = new Map(columns.map((column) => [column.key, column]));
const keys = columns.map(({ key }) => key);

const rule = (id, extra = {}) => ({ id, column: "amount", when: { op: "gte", value: 10 }, style: { tone: "info" }, ...extra });
const ids = (rules) => rules.map(({ id }) => id);

/** 요청을 기록하고, 방식마다 정한 판정을 모든 셀에 돌려주는 가짜 */
function fake(marks = {}) {
  const requests = [];
  const evaluate = (input) => {
    const parsed = JSON.parse(input);
    requests.push(...parsed);
    return JSON.stringify(parsed.map(({ test, cells }) => {
      const name = typeof test === "string" ? test : Object.keys(test)[0];
      return cells.map(() => marks[name] ?? true);
    }));
  };
  return { evaluate, requests };
}

function apply(rules, extra = {}) {
  const errors = [];
  const result = applyFormats({
    rules: readFormats(rules, columns),
    columns: keys,
    allowed: keys,
    columnsByKey,
    rows: [{ name: "가", amount: 5 }],
    scopeOf: () => null,
    evaluate: fake().evaluate,
    failed: (error) => errors.push(error),
    ...extra,
  });
  return { result, errors };
}

test("규칙은 기본값을 채운 새 배열로 읽고 저장했다 읽은 것도 받는다", () => {
  const input = [rule("a"), { id: "b", column: "amount", show: "bar" }];
  const read = readFormats(input, columns);
  assert.deepEqual(read[0], { ...input[0], target: "cell", enabled: true, locked: false });
  assert.notEqual(read[0].style, input[0].style);
  assert.deepEqual(readFormats(JSON.parse(JSON.stringify(read)), columns), read);
});

test("잘못된 규칙은 위치와 함께 거절한다", () => {
  const cases = [
    [[rule("a"), rule("a")], "formats[1].id"],
    [[rule("a", { column: "none" })], "formats[0].column"],
    [[rule("a", { column: "name" })], "formats[0].when.op"],
    [[rule("a", { when: { op: "gte", value: "10" } })], "formats[0].when.value"],
    [[rule("a", { when: { op: "between", value: 5, to: 1 } })], "formats[0].when.to"],
    [[rule("a", { column: "due", when: { op: "equals", value: "2026-02-30" } })], "formats[0].when.value"],
    [[rule("a", { column: "name", when: { top: 3 } })], "formats[0].when.top"],
    [[rule("a", { when: { top: 0 } })], "formats[0].when.top"],
    [[rule("a", { when: { top: 1, bottom: 1 } })], "formats[0].when"],
    [[rule("a", { style: { tone: "red" } })], "formats[0].style.tone"],
    [[rule("a", { when: () => true })], "formats[0].label"],
    ...["scale", "bar", "arrows", "signals"].map((show) => [[{ id: "a", column: "name", show }], "formats[0].show"]),
    [[{ id: "a", column: "amount", show: "bar", target: "row" }], "formats[0].target"],
  ];
  for (const [rules, path] of cases) {
    assert.throws(() => readFormats(rules, columns), { code: "OPTION_INVALID", path }, path);
  }
});

test("자리마다 목록에서 처음 맞는 규칙을 쓴다", () => {
  const rules = [
    rule("a", { style: { color: "red" } }),
    rule("b", { style: { tone: "danger", color: "blue" } }),
    rule("c", { style: { background: "black", bold: true } }),
    { id: "d", column: "amount", show: "scale" },
    { id: "e", column: "amount", show: "bar", tone: "success" },
    { id: "f", column: "amount", show: "arrows" },
    { id: "g", column: "amount", show: "signals" },
  ];
  const marks = { rule: true, scale: 0.5, bar: [0, 1], steps: { step: 2 } };
  const { result } = apply(rules, { evaluate: fake(marks).evaluate });
  assert.deepEqual(result[0].cells.get("amount"), {
    color: "red", tone: "danger", bold: true,
    bar: { from: 0, to: 1, tone: "success" }, icon: { set: "arrows", step: 2 },
  });
  const reordered = apply([rules[3], rules[1]], { evaluate: fake(marks).evaluate }).result;
  assert.deepEqual(reordered[0].cells.get("amount"), { scale: { ratio: 0.5, tone: "info" }, color: "blue" });
});

test("앞선 행 규칙이 차지한 자리는 셀이 덮지 않는다", () => {
  const row = rule("row", { target: "row", style: { tone: "warning" } });
  const cell = rule("cell", { style: { tone: "info", bold: true } });
  assert.deepEqual(apply([row, cell]).result[0], { row: { tone: "warning" }, cells: new Map([["amount", { bold: true }]]) });
  assert.deepEqual(apply([cell, row]).result[0], {
    row: { tone: "warning" }, cells: new Map([["amount", { tone: "info", bold: true }]]),
  });
});

test("숨긴 열은 행 서식에만 쓰고 볼 수 없는 열의 규칙은 건너뛴다", () => {
  const rules = [rule("cell"), rule("row", { target: "row" })];
  const hidden = apply(rules, { columns: ["name"] }).result[0];
  assert.equal(hidden.cells.size, 0);
  assert.deepEqual(hidden.row, { tone: "info" });
  const denied = apply(rules, { allowed: ["name"] }).result[0];
  assert.deepEqual(denied, { row: null, cells: new Map() });
  assert.equal(apply([rule("off", { enabled: false })]).result[0].cells.size, 0);
});

test("기준 자료는 열 전체를 쓰는 방식에만 넘긴다", () => {
  const { evaluate, requests } = fake({ top: null, rule: null });
  let asked = 0;
  apply([rule("a"), rule("b", { when: { top: 1 } }), { id: "c", column: "amount", show: "arrows" }], {
    evaluate,
    rows: [{ amount: 1 }, { amount: [1, 2] }, { amount: NaN }],
    scopeOf: () => { asked += 1; return [1, 2, 3]; },
  });
  assert.deepEqual(requests.map(({ test, scope }) => [test, scope]), [
    [{ rule: { op: "gte", value: 10 } }, null],
    [{ top: 1 }, [1, 2, 3]],
    ["steps", [1, 2, 3]],
  ]);
  assert.deepEqual(requests[0].cells, [1, null, null]);
  assert.equal(asked, 1);
});

test("조직 조건에는 상위 관계를 넘긴다", () => {
  const { evaluate, requests } = fake();
  apply([rule("a", { column: "dept", when: { op: "in", values: ["a"], includeChildren: true } })], { evaluate });
  assert.deepEqual(requests[0].field.parents, { b: "a" });
});

test("함수 조건이 던지면 한 번 알리고 그 셀은 맞지 않은 것으로 본다", () => {
  const when = (value) => {
    if (value < 0) throw new Error("x");
    return value > 1;
  };
  const { result, errors } = apply([rule("a", { when, label: "큰 값" })], {
    rows: [{ amount: -1 }, { amount: 2 }, { amount: -2 }, { amount: 0 }],
  });
  assert.deepEqual(result.map(({ cells }) => cells.size), [0, 1, 0, 0]);
  assert.equal(errors.length, 1);
});

test("판정에 실패하면 알리고 함수 규칙은 계속 적용한다", () => {
  const { result, errors } = apply([rule("a"), rule("b", { when: () => true, label: "모두", style: { bold: true } })], {
    evaluate: () => { throw new Error("x"); },
  });
  assert.deepEqual(result[0].cells.get("amount"), { bold: true });
  assert.equal(errors.length, 1);
});

test("저장 형식: 함수와 잠긴 규칙은 옵션에서 되찾는다", () => {
  const when = () => true;
  const initial = readFormats([rule("lock", { locked: true }), rule("fn", { when, label: "함수" }), rule("plain")], columns);
  const saved = JSON.parse(JSON.stringify(saveFormats(initial)));
  assert.deepEqual(saved[0], { id: "lock", enabled: true });
  assert.deepEqual(saved[1], { id: "fn", enabled: true });
  assert.deepEqual(restoreFormats(saved, initial, columns), initial);

  const changed = [{ id: "lock", enabled: false, column: "amount", show: "bar" }, { id: "fn", enabled: false }];
  const restored = restoreFormats(changed, initial, columns);
  assert.deepEqual(ids(restored), ["lock", "fn"]);
  assert.equal(restored[0], initial[0]);
  assert.equal(restored[1].when, when);
  assert.equal(restored[1].enabled, false);
});

test("저장 형식: 빠진 잠긴 규칙과 함수 규칙은 살아 있고 낡은 규칙은 뺀다", () => {
  const initial = readFormats([
    rule("a"),
    rule("lock", { locked: true }),
    rule("b"),
    rule("fn", { when: () => true, label: "함수" }),
    rule("end", { locked: true }),
  ], columns);
  assert.deepEqual(ids(restoreFormats([], initial, columns)), ["lock", "fn", "end"]);

  const saved = [
    rule("new"),
    rule("b"),
    rule("end"),
    rule("a", { locked: true }),
    rule("stale", { column: "gone" }),
    { id: "removed", enabled: true },
    rule("new"),
    null,
  ];
  const restored = restoreFormats(saved, initial, columns);
  // 잠긴 규칙을 건너가도록 고친 순서는 되돌리고, 새 규칙은 마지막 구간에 둔다.
  assert.deepEqual(ids(restored), ["a", "lock", "b", "fn", "end", "new"]);
  assert.equal(restored[0].locked, false);
  assert.deepEqual(restoreFormats(null, initial, columns), initial);
});

test("두 언어의 문구 키는 같고 format으로 시작한다", () => {
  assert.deepEqual(Object.keys(FORMAT_MESSAGES.ko), Object.keys(FORMAT_MESSAGES.en));
  for (const key of Object.keys(FORMAT_MESSAGES.ko)) {
    assert.match(key, /^format/);
    assert.ok(!(key in CONDITION_MESSAGES.ko));
  }
});

test("볼 수 없는 열의 조건은 저장하지 않고 깨진 저장값은 옵션의 규칙으로 되찾는다", () => {
  const initial = readFormats([
    { id: "given", column: "amount", when: { op: "gte", value: 5 }, style: { tone: "info" } },
  ], columns);
  const mine = readFormats([{ id: "mine", column: "amount", when: { op: "gte", value: 7 }, style: { tone: "danger" } }], columns);
  const saved = saveFormats([...mine, ...initial], [], initial);
  assert.deepEqual(saved, [{ id: "given", enabled: true }]);
  assert.deepEqual(restoreFormats(saved, initial, columns), initial);
  assert.deepEqual(restoreFormats([{ ...initial[0], style: { tone: "없는 색" } }], initial, columns), initial);
});
