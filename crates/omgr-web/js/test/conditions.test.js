import assert from "node:assert/strict";
import { test } from "node:test";
import { chipsOf, describe } from "../chips.js";
import {
  blankRule,
  changeColumn,
  labelOf,
  normalize,
  parseNumber,
  rememberLabels,
  removeNode,
  ruleAt,
  rulesOf,
  toCondition,
  toTree,
} from "../condition-model.js";
import { createTranslator } from "../messages.js";
import { CONDITION_MESSAGES } from "../messages-conditions.js";

const columns = [
  { key: "customer", title: "고객" },
  { key: "quantity", title: "수량", type: "number" },
  { key: "ordered", title: "주문일", type: "date" },
  { key: "shipped", title: "배송일", type: "date" },
  {
    key: "category",
    title: "분류",
    type: "select",
    options: [{ value: "book", label: "도서" }, { value: "pen", label: "문구" }],
  },
  { key: "team", title: "부서", type: "org", options: [{ value: "sales", label: "영업본부" }] },
  { key: "owner", title: "담당자", type: "user", searchOptions: async () => [] },
];
const byKey = new Map(columns.map((column) => [column.key, column]));
const without = (...keys) => new Map([...byKey].filter(([key]) => !keys.includes(key)));
const ko = createTranslator(CONDITION_MESSAGES.ko, "ko");
const en = createTranslator(CONDITION_MESSAGES.en, "en");
const say = (rule) => describe(rule, columns, ko, "ko");
const row = (values) => ({ ...blankRule(), ...values });

const book = { key: "category", op: "in", values: ["book"] };
const pen = { key: "category", op: "in", values: ["pen"] };
const many = { key: "quantity", op: "gte", value: 3 };
const sent = { key: "shipped", op: "notEmpty" };
const order = { all: [{ any: [book, pen] }, many, sent] };

test("두 언어의 문구 키가 같다", () => {
  assert.deepEqual(Object.keys(CONDITION_MESSAGES.en).sort(), Object.keys(CONDITION_MESSAGES.ko).sort());
});

test("조건을 문장으로 바꾼다", () => {
  assert.equal(say(many), "수량 3 이상");
  assert.equal(say({ key: "ordered", op: "onOrBefore", value: "2026-07-01" }), "주문일 2026-07-01 이전(당일 포함)");
  assert.equal(say(sent), "배송일 값 있음");
  assert.equal(say({ key: "category", op: "in", values: ["book", "pen"] }), "분류 도서, 문구");
  assert.equal(say({ key: "quantity", op: "between", value: 1000, to: 2500.5 }), "수량 1,000 이상 2,500.5 이하");
  assert.equal(say({ key: "ordered", op: "between", value: "2026-07-01", to: "2026-07-31" }), "주문일 2026-07-01부터 2026-07-31까지");
  assert.equal(say({ key: "team", op: "in", values: ["sales"], includeChildren: true }), "부서 영업본부(하위 부서 포함)");
  assert.equal(say({ key: "customer", op: "contains", value: "{title} 서울" }), "고객 ‘{title} 서울’ 포함");
  assert.equal(describe(many, columns, en, "en"), "수량 at least 3");
  assert.equal(describe({ ...many, key: "secret", value: 987 }, columns, ko, "ko"), "볼 수 없는 열의 조건");
});

test("열마다 쓸 수 있는 모든 방식에 문구가 있다", () => {
  const ops = {
    customer: ["contains", "equals", "startsWith", "endsWith", "notContains", "empty", "notEmpty"],
    quantity: ["equals", "gte", "lte", "gt", "lt", "between"],
    ordered: ["equals", "between", "onOrBefore", "onOrAfter"],
  };
  for (const [key, names] of Object.entries(ops)) {
    for (const op of names) for (const t of [ko, en]) assert.ok(describe({ key, op, value: "1", to: "2" }, columns, t, "ko"));
  }
});

test("검색 함수가 알려 준 이름을 기억하고 모르는 값은 그대로 보인다", () => {
  assert.equal(labelOf(byKey.get("owner"), "u1"), "u1");
  rememberLabels(byKey.get("owner"), [{ value: "u1", label: "김철수" }]);
  assert.equal(say({ key: "owner", op: "in", values: ["u1", "u2"] }), "담당자 김철수, u2");
});

test("빈 묶음을 지우고 하나뿐인 묶음을 풀고 같은 종류를 합친다", () => {
  assert.deepEqual(normalize({ all: [{ all: [many, { any: [sent] }] }, { any: [] }, { any: [book, { any: [pen] }] }] }), {
    all: [many, sent, { any: [book, pen] }],
  });
  assert.equal(normalize({ all: [{ any: [] }] }), null);
  assert.equal(normalize(null), null);
});

test("조건을 줄로 바꿨다가 되돌려도 같다", () => {
  for (const condition of [order, many, { any: [order, { key: "team", op: "in", values: ["sales"], includeChildren: true }] }, null]) {
    const { root, dropped } = toTree(condition, byKey);
    assert.equal(dropped, 0);
    assert.deepEqual(toCondition(root, byKey), { condition, errors: [] });
  }
});

test("처음 열면 빈 줄이 하나 있고 손대지 않은 줄은 조건이 아니다", () => {
  const { root } = toTree(null, byKey);
  assert.equal(rulesOf(root).length, 1);
  root.items.push(row({ key: "quantity", op: "gte", value: " １,２００ " }));
  assert.deepEqual(toCondition(root, byKey).condition, { key: "quantity", op: "gte", value: 1200 });
});

test("쓸 수 없는 열의 조건을 버려도 나머지 줄의 위치를 찾는다", () => {
  const { root, dropped } = toTree(order, without("category"));
  assert.equal(dropped, 1 + 1);
  assert.deepEqual(rulesOf(root).map(({ key }) => key), ["quantity", "shipped"]);
  assert.equal(ruleAt(root, [2]).key, "shipped");
  assert.equal(ruleAt(root, [0, 1]), null);
  assert.deepEqual(ruleAt(toTree(order, byKey).root, [0]).values, ["book"]);
  assert.equal(ruleAt(toTree(many, byKey).root, []).key, "quantity");
});

test("빠지거나 잘못된 값을 줄마다 알린다", () => {
  const code = (values) => toCondition({ join: "all", items: [row(values)] }, byKey).errors.map(({ field, code: name }) => `${field}:${name}`)[0];
  assert.equal(code({ key: "customer", op: "contains", value: "  " }), "value:value");
  assert.equal(code({ key: "quantity", op: "gte", value: "세 개" }), "value:number");
  assert.equal(code({ key: "quantity", op: "between", value: "3" }), "to:to");
  assert.equal(code({ key: "quantity", op: "between", to: "3" }), "value:from");
  assert.equal(code({ key: "quantity", op: "between", value: "10", to: "9" }), "to:order");
  assert.equal(code({ key: "quantity", op: "between", value: "9", to: "10" }), undefined);
  assert.equal(code({ key: "ordered", op: "equals", value: "2026-02-30" }), "value:date");
  assert.equal(code({ key: "category", op: "in" }), "values:values");
  assert.equal(code({ key: "category", op: "empty", value: "남은 값" }), undefined);
  const { condition, errors } = toCondition({ join: "all", items: [row({ key: "customer", op: "contains" }), row({ key: "quantity", op: "gte" })] }, byKey);
  assert.equal(condition, null);
  assert.equal(errors.length, 2);
});

test("숫자는 자릿수 쉼표와 전각을 받고 모호한 값은 받지 않는다", () => {
  assert.equal(parseNumber("1,234,567.5"), 1234567.5);
  assert.equal(parseNumber("-0.5"), -0.5);
  assert.equal(parseNumber(".5"), 0.5);
  assert.equal(parseNumber(String(1e21)), 1e21);
  for (const text of ["", "1,23", "12개", "1.2.3", "-", "e5", "0x10", "1 000"]) assert.equal(parseNumber(text), null, text);
});

test("열을 바꿔도 쓸 수 있는 값과 방식은 남긴다", () => {
  const rule = row({ key: "customer", op: "equals", value: "12" });
  changeColumn(rule, byKey.get("quantity"), byKey.get("customer"));
  assert.deepEqual([rule.op, rule.value], ["equals", "12"]);
  changeColumn(rule, byKey.get("ordered"), byKey.get("quantity"));
  assert.deepEqual([rule.op, rule.value], ["equals", ""]);
  rule.value = "2026-07-01";
  changeColumn(rule, byKey.get("shipped"), byKey.get("ordered"));
  assert.equal(rule.value, "2026-07-01");
  changeColumn(rule, byKey.get("category"), byKey.get("shipped"));
  assert.equal(rule.op, "in");
  rule.values = ["book"];
  changeColumn(rule, byKey.get("team"), byKey.get("category"));
  assert.deepEqual(rule.values, []);
});

test("줄을 지우면 비게 된 묶음도 지우고 모두 비면 빈 줄을 남긴다", () => {
  const { root } = toTree(order, byKey);
  for (const rule of rulesOf(root).slice(0, 2)) removeNode(root, rule);
  assert.deepEqual(root.items.map(({ key }) => key), ["quantity", "shipped"]);
  for (const rule of rulesOf(root)) removeNode(root, rule);
  assert.deepEqual(root.items, [blankRule()]);
});

const read = (chips) => chips.map(({ join, open, close, text }) =>
  `${join ? `${join === "all" ? "그리고" : "또는"} ` : ""}${"(".repeat(open)}${text}${")".repeat(close)}`).join(" ");

test("칩은 괄호와 잇는 말까지 논리식과 같게 읽힌다", () => {
  const chips = chipsOf({ condition: order }, columns, ko, "ko");
  assert.equal(read(chips), "(분류 도서 또는 분류 문구) 그리고 수량 3 이상 그리고 배송일 값 있음");
  assert.deepEqual(chips.map(({ target }) => target.path), [[0, 0], [0, 1], [1], [2]]);
  assert.deepEqual(chipsOf({ condition: many }, columns, ko, "ko")[0].target, { kind: "condition", path: [] });
  assert.equal(read(chipsOf({ condition: { any: [many, sent] } }, columns, ko, "ko")), "수량 3 이상 또는 배송일 값 있음");
  assert.equal(
    read(chipsOf({ condition: { any: [{ all: [many, { any: [book, pen] }] }, sent] } }, columns, ko, "ko")),
    "(수량 3 이상 그리고 (분류 도서 또는 분류 문구)) 또는 배송일 값 있음",
  );
  assert.deepEqual(chipsOf({ search: " ", filters: [], condition: { all: [] } }, columns, ko, "ko"), []);
});

test("검색어와 필터가 앞에 있으면 '하나라도 만족'을 괄호로 묶는다", () => {
  const query = {
    search: "서울",
    filters: [{ key: "category", label: "분류", valueLabel: "도서" }],
    condition: { any: [many, sent] },
  };
  assert.equal(
    read(chipsOf(query, columns, ko, "ko")),
    "검색어 ‘서울’ 그리고 분류 도서 그리고 (수량 3 이상 또는 배송일 값 있음)",
  );
});

test("볼 수 없는 열의 조건은 제목과 값을 드러내지 않는다", () => {
  const visible = ["shipped"];
  const filters = [{ key: "category", label: "분류", valueLabel: "도서" }, { key: "region", label: "지역", valueLabel: "서울" }];
  const chips = chipsOf({ filters, condition: { all: [many, sent] }, visible }, columns, ko, "ko");
  assert.deepEqual(chips.map(({ hidden }) => hidden), [true, false, true, false]);
  assert.doesNotMatch(JSON.stringify(chips), /분류|도서|수량|3 이상/);
});
