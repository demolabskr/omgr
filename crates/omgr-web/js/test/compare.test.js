import assert from "node:assert/strict";
import test from "node:test";
import { compareRows, difference, growth } from "../compare-model.js";

const columns = ["count", "state", "way"].map((key) => ({ key }));
const orders = [
  { key: "A", row: { count: 10, state: "완료", way: "택배" } },
  { key: "B", row: { count: 20, state: "진행", way: "택배" } },
  { key: "C", row: { count: 10, state: "완료", way: "택배" } },
];
const numeric = ({ key }) => key === "count";

test("기준과의 차이와 증감률, 다른 값과 같은 항목을 가린다", () => {
  const [count, state, way] = compareRows({ columns, targets: orders, base: "A", numeric });
  assert.deepEqual(count.cells.map(({ delta, rate, differs }) => [delta, rate, differs]), [[null, null, false], [10, 1, true], [0, 0, false]]);
  assert.deepEqual(state.cells.map(({ differs }) => differs), [false, true, false]);
  assert.deepEqual([count.same, state.same, way.same], [false, false, true]);
  const again = compareRows({ columns, targets: orders, base: "B", numeric })[0];
  assert.deepEqual(again.cells.map(({ delta, rate }) => [delta, rate]), [[-10, -0.5], [null, null], [-10, -0.5]]);
});

test("기준이 0이면 차이만 있고 증감률은 정하지 않는다. 음수인 기준에서도 늘면 양수다", () => {
  assert.equal(growth(difference(5, 0), 0), "none");
  assert.equal(growth(difference(0, 0), 0), "none");
  assert.equal(growth(difference(-5, -10), -10), 0.5);
  assert.equal(difference(0.3, 0.1), 0.2);
  assert.equal(difference(9007199254740993n, 9007199254740992n), 1n);
});

test("빈 값과 단위가 다른 값은 빼지 않는다", () => {
  const targets = [{ key: "A", row: { count: 10, unit: "KRW" } }, { key: "B", row: { count: null, unit: "KRW" } }, { key: "C", row: { count: 30, unit: "USD" } }];
  const [item] = compareRows({ columns: columns.slice(0, 1), targets, base: "A", numeric, unit: (_, row) => row.unit });
  assert.deepEqual(item.cells.map(({ delta, differs }) => [delta, differs]), [[null, false], [null, true], [null, true]]);
  assert.equal(item.counted, false);
  const empty = compareRows({ columns: columns.slice(0, 1), targets: [{ key: "A", row: { count: null } }, { key: "B", row: {} }], base: "A" })[0];
  assert.equal(empty.same, true);
});

test("막은 값과 볼 수 없는 행은 같은지 다른지도 알리지 않는다", () => {
  const [count] = compareRows({ columns, targets: orders, base: "A", numeric, blocked: (key) => key === "C" });
  assert.deepEqual(count.cells[2], { key: "C", seen: false, differs: false, delta: null, rate: null });
  const [, , way] = compareRows({ columns, targets: orders, base: "A", blocked: (key, column) => key === "B" && column === "way" });
  assert.equal(way.same, false);
  // 기준을 볼 수 없으면 계산 결과가 모두 사라진다.
  const lost = compareRows({ columns, targets: [{ key: "A", row: null }, orders[1], orders[2]], base: "A", numeric });
  assert.ok(lost.every(({ cells, same }) => !same && cells.every(({ delta, rate, differs }) => delta === null && rate === null && !differs)));
});

test("큰 정수의 차이와 증감률을 잃지 않는다", () => {
  assert.equal(difference(1000000000000001, 0), 1000000000000001);
  assert.equal(difference(9007199254740991, -9007199254740991), 18014398509481982n);
  assert.equal(difference(5n, 3), 2n);
  assert.equal(difference(0.3, 0.1), 0.2);
  assert.equal(growth(10n ** 309n, 10n ** 309n), 1);
  assert.equal(growth(-(10n ** 309n), -(10n ** 310n)), -0.1);
  assert.equal(growth(5, -10), 0.5);
});
