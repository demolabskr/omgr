import assert from "node:assert/strict";
import { test } from "node:test";
import { QuietRefresh } from "../quiet-refresh.js";

const tick = () => new Promise((resolve) => setTimeout(resolve));

/** 조회마다 답할 때를 시험이 정하는 대기열 */
function make({ open = true } = {}) {
  const state = { open, runs: [], failures: [], idle: 0, ended: [] };
  const quiet = new QuietRefresh({
    canStart: () => state.open,
    run: ({ signal, reuse }) => new Promise((resolve, reject) => { state.runs.push({ signal, reuse, resolve, reject }); }),
    failed: (error) => { state.failures.push(error.message); },
    idle: () => { state.idle += 1; },
  });
  const ask = (name, options) => { quiet.request(options).then(() => state.ended.push(name)); };
  return { state, quiet, ask };
}

test("하는 동안 청한 것은 모아서 한 번에 하고 모두 놓아준다", async () => {
  const { state, ask } = make();
  ask("a");
  for (const name of ["b", "c", "d"]) ask(name);
  assert.equal(state.runs.length, 1);
  state.runs[0].resolve(true);
  await tick();
  assert.deepEqual([state.runs.length, state.ended], [2, ["a"]]);
  assert.equal(state.idle, 0);
  state.runs[1].resolve(true);
  await tick();
  assert.deepEqual([state.runs.length, state.ended, state.idle], [2, ["a", "b", "c", "d"], 1]);
});

test("하나라도 새로 받아야 하면 받은 하위 행을 다시 쓰지 않는다", async () => {
  const { state, quiet, ask } = make({ open: false });
  ask("fresh");
  ask("reuse", { reuse: true });
  assert.equal(state.runs.length, 0);
  state.open = true;
  quiet.resume();
  assert.equal(state.runs[0].reuse, false);
  // 끝내지 못하고 다시 할 때도 그대로다.
  state.open = false;
  state.runs[0].resolve(false);
  await tick();
  assert.deepEqual([state.ended, quiet.running], [[], false]);
  ask("later", { reuse: true });
  state.open = true;
  quiet.resume();
  assert.equal(state.runs[1].reuse, false);
  state.runs[1].resolve(true);
  await tick();
  assert.deepEqual(state.ended, ["fresh", "reuse", "later"]);
  ask("last", { reuse: true });
  assert.equal(state.runs[2].reuse, true);
});

test("중단 신호를 듣지 않는 요청을 대신하면 다음 것을 바로 하고 늦은 답은 버린다", async () => {
  const { state, quiet, ask } = make();
  ask("old");
  quiet.supersede();
  assert.equal(state.runs[0].signal.aborted, true);
  await tick();
  assert.deepEqual([state.ended, quiet.running], [["old"], false]);
  ask("new");
  assert.equal(state.runs.length, 2);
  state.runs[0].reject(new Error("늦은 실패"));
  await tick();
  assert.deepEqual([state.failures, quiet.running, state.idle, state.ended], [[], true, 0, ["old"]]);
  state.runs[1].resolve(true);
  await tick();
  assert.deepEqual(state.ended, ["old", "new"]);
});

test("반영하지 못하면 한 번만 알리고 기다리던 쪽을 놓아준다", async () => {
  const { state, ask, quiet } = make();
  ask("a");
  state.runs[0].reject(new Error("틀림"));
  await tick();
  assert.deepEqual([state.failures, state.ended, quiet.running], [["틀림"], ["a"], false]);
});

test("없애면 하던 것과 기다리던 것을 모두 놓아주고 더 하지 않는다", async () => {
  const { state, quiet, ask } = make();
  ask("running");
  ask("waiting");
  quiet.dispose();
  ask("after");
  await tick();
  assert.deepEqual(state.ended, ["running", "waiting", "after"]);
  assert.equal(state.runs[0].signal.aborted, true);
  state.runs[0].resolve(false);
  await tick();
  assert.deepEqual([state.runs.length, state.idle], [1, 0]);
});
