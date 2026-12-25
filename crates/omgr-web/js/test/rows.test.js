import assert from "node:assert/strict";
import { test } from "node:test";
import { BlockLoader } from "../block-loader.js";
import { RowStore } from "../row-store.js";

const rows = (from, count) => Array.from({ length: count }, (_, at) => ({ key: `k${from + at}` }));

test("구간을 받은 자리에 두고 이어 불러올 때는 조금 앞까지만 자리를 둔다", () => {
  const store = new RowStore();
  store.reset(rows(20, 10), { block: 3, size: 10, total: 95 });
  assert.deepEqual([store.get(20).key, store.get(0), store.extent, store.empty], ["k20", undefined, 95, false]);
  assert.equal(store.indexOf(({ key }) => key === "k25"), 25);
  store.reset(rows(0, 10), { block: 1, size: 10, total: 95, infinite: true });
  assert.equal(store.extent, 13);
  store.put(2, rows(10, 10));
  assert.equal(store.extent, 23);
  store.put(10, rows(90, 5));
  assert.equal(store.extent, 95);
  store.clear();
  assert.equal(store.empty, true);
});

test("지금 보는 자리에서 먼 구간부터 버린다", () => {
  const store = new RowStore();
  store.reset(rows(0, 1), { block: 1, size: 1, total: 100 });
  for (let block = 2; block <= 30; block += 1) store.put(block, rows(block - 1, 1));
  assert.deepEqual(store.trim([30]).toSorted((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual([store.has(10), store.has(11)], [false, true]);
});

/** 요청한 구간을 적고 `answer(block)`으로 답하는 가짜 화면 */
function setUp(answer) {
  const store = new RowStore();
  store.reset(rows(0, 10), { block: 1, size: 10, total: 1000 });
  const log = { asked: [], failed: [], forgotten: [], aborted: [], commits: 0 };
  let id = 0;
  const view = {
    options: { local: true }, snapshot: { status: "ready" },
    core: {
      json: (name, block) => (name === "snapshot" ? { total: 1000 } : { requestId: (id += 1), page: block }),
      call: (name, value) => { if (name === "forgetBlock") log.forgotten.push(value); return "applied"; },
    },
    source: {
      loadPage: async ({ page }, { signal }) => {
        log.asked.push(page);
        signal.addEventListener("abort", () => log.aborted.push(page));
        return answer(page);
      },
    },
    canAsk: () => true, withCursor: (request) => request, cursorAfter: () => null,
    access: { adopt() {} }, dropRefused() {}, keepRefusals() {},
    accept: (name, id, response) => (response.wrong ? { outcome: "applied", accepted: false, path: "loadPage.total" } : { outcome: "applied", accepted: true, path: null }),
    commit: () => { log.commits += 1; }, report: (code) => log.failed.push(code), reload() {},
  };
  return { store, log, view, loader: new BlockLoader(view, store) };
}

const pause = (time = 5) => new Promise((resolve) => setTimeout(resolve, time));

test("화면에 필요한 구간만 한 번씩 요청하고 지나간 요청은 끊는다", async () => {
  const waits = new Map();
  const { store, log, loader } = setUp((page) => new Promise((resolve) => waits.set(page, () => resolve({ rows: rows((page - 1) * 10, 10) }))));
  loader.want(0, 5);
  await pause();
  assert.deepEqual(log.asked, []);
  loader.want(300, 315);
  loader.want(302, 316);
  await pause();
  assert.deepEqual(log.asked, [31, 32]);
  loader.want(700, 705);
  await pause();
  assert.deepEqual([log.asked, log.aborted], [[31, 32, 71], [31, 32]]);
  for (const answer of waits.values()) answer();
  await pause();
  assert.deepEqual([store.has(31), store.has(71), log.commits], [false, true, 1]);
});

test("쓸 수 없는 구간의 답은 행으로 두지 않고 편집과 수식에도 넘기지 않는다", async () => {
  const seen = [];
  const { store, log, view, loader } = setUp(() => ({ rows: rows(0, 10), wrong: true }));
  Object.assign(view, { edits: { adopt: () => seen.push("edits") }, formulas: { more: (given) => { seen.push("formulas"); return given; } } });
  loader.want(10, 15);
  await pause(80);
  assert.deepEqual([store.has(2), seen, log.commits], [false, [], 1]);
});

test("실패한 구간은 다시 시도할 때까지 되풀이해 요청하지 않는다", async () => {
  let broken = true;
  const { store, log, loader } = setUp(async (page) => {
    if (broken) throw Object.assign(new Error(), { code: "SERVER_ERROR" });
    return { rows: rows((page - 1) * 10, 10) };
  });
  loader.want(50, 55);
  await pause();
  loader.want(51, 56);
  await pause();
  assert.deepEqual([log.asked, log.failed, loader.failed(52)], [[6], ["SERVER_ERROR"], true]);
  broken = false;
  loader.retry(52);
  await pause();
  assert.deepEqual([store.has(6), loader.failed(52)], [true, false]);
});
