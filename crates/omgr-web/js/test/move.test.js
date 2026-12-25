import assert from "node:assert/strict";
import test from "node:test";
import { anchor, arrange, chain, isSame, isUnder, topmost, wayBack } from "../move-model.js";

/** 부모마다의 하위 행으로 관계를 만든다. */
const family = (tree) => {
  const parents = new Map(Object.entries(tree).flatMap(([parent, keys]) => keys.map((key) => [key, parent === "" ? null : parent])));
  const parentOf = (key) => parents.get(key) ?? null;
  const childrenOf = (parent) => tree[parent ?? ""] ?? [];
  const before = (key) => { const list = childrenOf(parentOf(key)); return list[list.indexOf(key) - 1] ?? null; };
  return { parentOf, childrenOf, before };
};
const apply = (tree, moves) => {
  const next = structuredClone(tree);
  for (const move of moves) {
    const parents = new Set([...Object.keys(next), move.parent ?? ""]);
    for (const parent of parents) next[parent] = arrange(next[parent] ?? [], [move], parent === "" ? null : parent);
  }
  return next;
};
const GOODS = { "": ["a", "b"], a: ["a1", "a2", "a3"], b: ["b1"], a1: ["x"] };

test("함께 고른 상위 행의 하위 행은 따로 옮기지 않는다", () => {
  const { parentOf } = family(GOODS);
  assert.deepEqual(topmost(["a1", "x", "b1"], parentOf), ["a1", "b1"]);
  assert.equal(isUnder("x", new Set(["a"]), parentOf), true);
  assert.equal(isUnder("a", new Set(["a"]), parentOf), true);
  assert.equal(isUnder("b1", new Set(["a"]), parentOf), false);
  assert.equal(isUnder(null, new Set(["a"]), parentOf), false);
});

test("순환하는 자료에서도 멈춘다", () => {
  const { parentOf } = family({ a: ["b"], b: ["a"] });
  assert.equal(isUnder("a", new Set(["z"]), parentOf), false);
});

test("여러 행을 어느 자리로 옮겨도 고른 순서를 지키고 되돌리면 처음과 같다", () => {
  const at = family(GOODS);
  for (const [spot, expected] of [
    [{ parent: "b", place: "first", near: null }, ["a1", "a3", "b1"]],
    [{ parent: "b", place: "last", near: null }, ["b1", "a1", "a3"]],
    [{ parent: "b", place: "before", near: "b1" }, ["a1", "a3", "b1"]],
    [{ parent: "b", place: "after", near: "b1" }, ["b1", "a1", "a3"]],
  ]) {
    const moved = apply(GOODS, chain(["a1", "a3"], spot));
    assert.deepEqual([moved.b, moved.a], [expected, ["a2"]]);
    assert.deepEqual(apply(moved, wayBack(["a1", "a3"], at)), GOODS);
  }
});

test("그대로인 이동과 순서를 정하지 않은 이동", () => {
  const at = family(GOODS);
  assert.equal(isSame(chain(["a2"], { parent: "a", place: "after", near: "a1" }), at), true);
  assert.equal(isSame(chain(["a2"], { parent: "a", place: "before", near: "a1" }), at), false);
  assert.equal(isSame(chain(["a2"], { parent: "a", place: null, near: null }), at), true);
  assert.equal(isSame(chain(["a2"], { parent: "b", place: null, near: null }), at), false);
  assert.deepEqual(wayBack(["a2"], { parentOf: at.parentOf, before: () => undefined }), [{ key: "a2", parent: "a", place: null, near: null }]);
});

test("옮기는 행을 기준으로 삼으면 남을 형제를 기준으로 놓는다", () => {
  const siblings = ["a", "b", "c"];
  const put = (keys, spot) => arrange(siblings, chain(keys, anchor({ parent: null, ...spot }, keys, siblings)), null);
  assert.deepEqual(put(["a", "b"], { place: "before", near: "b" }), ["a", "b", "c"]);
  assert.deepEqual(put(["b", "c"], { place: "after", near: "b" }), ["a", "b", "c"]);
  assert.deepEqual(put(["a", "c"], { place: "before", near: "c" }), ["b", "a", "c"]);
  assert.deepEqual(put(["a", "c"], { place: "after", near: "a" }), ["a", "c", "b"]);
});

test("앞의 형제를 모르면 뒤의 형제로 제자리를 적는다", () => {
  const siblings = ["a", "b", "c"];
  const ways = { parentOf: () => null, before: (key) => (key === "a" ? undefined : siblings[siblings.indexOf(key) - 1]), after: (key, keys) => siblings.slice(siblings.indexOf(key) + 1).find((name) => !keys.includes(name)) };
  assert.deepEqual(wayBack(["a", "b"], ways), [{ key: "a", parent: null, place: "before", near: "c" }, { key: "b", parent: null, place: "after", near: "a" }]);
  assert.deepEqual(arrange(["c", "a", "b"], wayBack(["a", "b"], ways), null), siblings);
});
