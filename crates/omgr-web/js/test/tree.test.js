import assert from "node:assert/strict";
import { test } from "node:test";
import { OmgrError } from "../core.js";
import { readOptions } from "../options.js";
import { flatten, parentsOf, RemoteTree } from "../tree-source.js";
import { applySettings, pickSettings, sameSettings } from "../view-store.js";

const columns = [{ key: "name", title: "이름", sortable: true }, { key: "qty", title: "수량", type: "number" }];
const local = { columns, rows: [], tree: { parent: "up" } };
const loadChildren = async () => {};
const remote = { columns, loadPage: async () => {}, tree: { loadChildren } };
const rejects = (options, path) => assert.throws(() => readOptions(options), (error) => error instanceof OmgrError && error.path === path, path);

test("계층 옵션의 기본값과 잘못된 조합", () => {
  const { tree, columns: made } = readOptions({ ...local, columns: [columns[0], { ...columns[1], rollup: "sum" }] });
  assert.deepEqual([tree.form, tree.field, tree.page, tree.match, tree.sort, tree.select, tree.expanded, tree.expandLimit], ["parent", "up", "roots", "path", "siblings", "single", 0, null]);
  assert.deepEqual(made[1].rollup, { kind: "sum", scope: "descendants", own: false });
  assert.equal(readOptions(remote).tree.expandLimit, 1000);
  assert.equal(readOptions({ ...local, tree: { parent: "up", expanded: true } }).tree.expanded, null);
  // 한 목록으로 보면 보이는 행이 기준이다. 받은 순서를 지키면 머리글로 정렬하지 않는다.
  assert.equal(readOptions({ ...local, paging: "all" }).tree.page, "rows");
  assert.equal(readOptions({ ...local, tree: { parent: "up", sort: "given" } }).columns[0].sortable, false);
  assert.equal(readOptions({ columns, rows: [] }).tree, null);

  rejects({ ...local, tree: {} }, "tree.parent");
  rejects({ ...local, tree: { parent: "up", path: "at" } }, "tree.parent");
  rejects({ ...local, tree: { parent: "up", maxDepth: 0 } }, "tree.maxDepth");
  rejects({ ...local, tree: { parent: "up", column: "none" } }, "tree.column");
  rejects({ ...local, tree: { parent: "up", expanded: -1 } }, "tree.expanded");
  rejects({ ...local, tree: { parent: "up", sort: [{ key: "none", direction: "asc" }] } }, "tree.sort[0]");
  rejects({ ...remote, tree: {} }, "tree.loadChildren");
  rejects({ ...remote, tree: { loadChildren, select: "all" } }, "tree.loadLeaves");
  rejects({ ...remote, cache: "memory", storage: { user: "a", menu: "b" } }, "cache");
  rejects({ columns: [columns[0], { ...columns[1], rollup: "sum" }], rows: [] }, "columns[1].rollup");
  rejects({ ...local, columns: [{ ...columns[0], rollup: "sum" }] }, "columns[0].rollup");
  rejects({ ...local, columns: [columns[0], { ...columns[1], rollup: { kind: "sum", scope: "all" } }] }, "columns[1].rollup.scope");
});

test("중첩 배열을 펴고 자기를 품은 자료에서도 멈춘다", () => {
  const child = { key: "b", items: [{ key: "c" }] };
  const root = { key: "a", name: "가", items: [child] };
  child.items.push(root);
  const { rows, parents } = flatten([root], "items", "key");
  assert.deepEqual(rows, [{ key: "a", name: "가" }, { key: "b" }, { key: "c" }]);
  assert.deepEqual([...parents], [["b", "a"], ["c", "b"]]);
  assert.deepEqual(parentsOf(rows, { form: "children", field: "items" }, parents, "key"), { keys: [null, "a", "b"] });
  // 숫자로 적은 부모도 글자로 된 키를 찾는다.
  assert.deepEqual(parentsOf([{ up: 1 }, { up: null }], { form: "parent", field: "up" }, new Map(), "key"), { keys: ["1", null] });
});

const open = (...except) => ({ depth: 0, except });
/** 최상위 둘. 부모마다 하위 다섯 */
function source(tree = {}, answer = () => ({})) {
  const calls = [];
  const all = (up) => (/^[ab]$/.test(up) ? Array.from({ length: 5 }, (_, at) => ({ key: `${up}${at}` })) : []);
  const options = readOptions({
    columns, tree: {
      childPageSize: 2, ...tree,
      loadChildren: async ({ parentKey, offset, limit }) => {
        calls.push([parentKey, offset, limit]);
        const rows = all(parentKey).slice(offset, offset + limit);
        return { rows, nodes: rows.map(() => ({ children: 0 })), total: 5, ...answer(parentKey, offset) };
      },
    },
    loadPage: async () => {
      calls.push("page");
      return { rows: [{ key: "a" }, { key: "b" }], nodes: [{ children: 5 }, { children: 5 }], total: 2, page: 1, pageSize: 30, resultId: "r", permissions: { copy: true } };
    },
  });
  const made = new RemoteTree(options, { mask: (response) => response });
  const load = (state, { reuse = "branches", search = "" } = {}) =>
    made.loadPage({ requestId: 1, page: 1, pageSize: 30, search, tree: { match: "path", sort: "siblings", open: state, childPages: {}, reuse } }, { signal: new AbortController().signal });
  return { made, calls, load };
}
const keys = ({ rows }) => rows.map(({ key }) => key).join(" ");

test("펼친 부모만 받고 접었다 펼쳐도 다시 받지 않는다", async () => {
  const { made, calls, load } = source();
  assert.equal(keys(await load(open(), { reuse: false })), "a b");
  assert.equal(keys(await load(open("b"), { reuse: true })), "a b b0 b1");
  await load(open(), { reuse: true });
  const answer = await load(open("b"), { reuse: true });
  assert.deepEqual(calls, ["page", ["b", 0, 2]]);
  assert.deepEqual([answer.nodes[1].more, answer.nodes[2].parent, answer.nodes[2].of, answer.roots, answer.total], [3, "b", 5, 2, 2]);
  await made.prime("b", 1, { more: true });
  assert.equal(keys(await load(open("b"), { reuse: true })), "a b b0 b1 b2 b3");
  assert.deepEqual(made.pathOf("b3"), ["b"]);
  assert.equal(made.pathOf("모름"), null);
  // 조건이 바뀌면 버린다.
  await load(open("b"), { reuse: true, search: "가" });
  assert.deepEqual(calls.slice(3), ["page", ["b", 0, 2]]);
});

test("겹친 요청은 한 번만 보내고, 실패한 가지만 접어 둔다", async () => {
  let broken = true;
  const { made, calls, load } = source({}, (key) => {
    if (key === "a" && broken) throw Object.assign(new Error(), { code: "NETWORK_ERROR" });
    return {};
  });
  await load(open(), { reuse: false });
  await Promise.all([made.prime("b"), made.prime("b")]);
  assert.equal(calls.length, 2);
  const answer = await load(open("a", "b"), { reuse: true });
  assert.equal(keys(answer), "a b b0 b1");
  assert.equal(answer.nodes[0].open, false);
  assert.equal(made.failed.get("a"), "NETWORK_ERROR");
  broken = false;
  await made.prime("a");
  assert.equal(keys(await load(open("a", "b"), { reuse: true })), "a a0 a1 b b0 b1");
});

test("한도까지만 받고, 이어서 펼치면 더 받는다", async () => {
  const { made, calls, load } = source({ childPageSize: 50, expandLimit: 7 });
  const answer = await load({ depth: null, except: [] }, { reuse: false });
  assert.equal(calls.slice(1).reduce((sum, [, , limit]) => sum + limit, 0), 7);
  assert.equal(answer.rows.length, 9);
  assert.equal(answer.stopped || answer.nodes.some(({ more }) => more > 0), true);
  made.grant();
  await made.prime("b", 1, { more: true });
  assert.equal((await load({ depth: null, except: [] }, { reuse: true })).rows.length, 12);
});

test("받는 사이에 권한이 달라지면 앞서 받은 행을 버리고 다시 받는다", async () => {
  let copy = false;
  const { calls, load } = source({}, () => ({ permissions: { copy } }));
  await load(open(), { reuse: false });
  await assert.rejects(load(open("a"), { reuse: true }), { code: "RESPONSE_INVALID" });
  assert.equal(calls.filter((name) => name === "page").length, 2);
  copy = true;
  assert.equal(keys(await load(open("a"), { reuse: true })), "a a0 a1 b");
});

test("보기에는 펼침을 담되 공유하면 행의 키를 뺀다", () => {
  const state = { search: "", filters: {}, sort: [], pageSize: 30, layout: {}, tree: { depth: 1, except: ["a"] } };
  const settings = pickSettings(state);
  assert.deepEqual(settings.tree, state.tree);
  assert.deepEqual(pickSettings(state, {}, { shared: true }).tree, { depth: 1, except: [] });
  assert.equal(pickSettings(state, { tree: false }).tree, undefined);
  assert.deepEqual(applySettings({ ...state, tree: { depth: 0, except: [] } }, settings).tree, state.tree);
  // 펼치고 접는 것만으로 «바뀜»이라고 하지 않는다.
  assert.equal(sameSettings(settings, { ...settings, tree: { depth: 0, except: [] } }), true);
});
