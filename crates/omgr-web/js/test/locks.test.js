import assert from "node:assert/strict";
import { test } from "node:test";
import { colorOf, inkOn, readPeople } from "../crowd.js";
import { covers, Locks, readLock } from "../locks.js";
import { readEditing, readLive, readPresence } from "../options-editing.js";

const settled = () => new Promise((done) => { setTimeout(done, 0); });

/** 서버의 답을 정해 주는 잠금 */
function setup({ scope = "row", refuse = [], ttl = 30_000, idle = 0 } = {}) {
  const log = [];
  let number = 0;
  const lock = {
    scope, idle,
    acquire: async ({ targets }) => {
      log.push(["acquire", ...targets.map(({ key, column, name }) => name ?? `${key}/${column}`)]);
      const no = (target) => refuse.includes(target.name ?? target.key);
      return { locks: targets.filter((target) => !no(target)).map((target) => ({ id: `k${number += 1}`, ...target, ttl })), refused: targets.filter(no).map((target) => ({ target, by: { name: "이정" } })) };
    },
    renew: async ({ ids }) => {
      log.push(["renew", ...ids]);
      return { locks: ids.map((id) => ({ id, ttl })) };
    },
    release: ({ ids }) => { log.push(["release", ...ids]); },
  };
  const wanted = [];
  const view = { options: { editing: { lock } }, connection: "online", host: new EventTarget(), t: (key, { name } = {}) => (name ? `${key}:${name}` : key), live: { render: () => {} }, say: (text) => log.push(["say", text]), handlerFailed: () => log.push(["failed"]) };
  const edits = { lockable: () => wanted, isUnsaved: () => false, rowFor: () => ({ id: "7", team: "가" }), rows: [], close: () => {}, turnedAway: (cell) => log.push(["away", cell.key, cell.by]) };
  return { locks: new Locks(view, edits), log, wanted, lock, view, edits };
}

test("같은 대상은 한 번만 청하고 범위마다 대상을 다르게 보낸다", async () => {
  const { locks, log } = setup();
  const cells = [{ key: "1", column: "a" }, { key: "1", column: "b" }, { key: "2", column: "a" }];
  assert.equal(locks.lacks(cells), true);
  const [first, second] = await Promise.all([locks.secure(cells), locks.secure(cells)]);
  assert.deepEqual([first, second, log, locks.ids, locks.lacks(cells)], [[], [], [["acquire", "1/null", "2/null"]], ["k1", "k2"], false]);
  locks.dispose();

  for (const [scope, want] of [["cell", "1/a"], ["grid", "null/null"], [({ row }) => `팀:${row.team}`, "팀:가"]]) {
    const other = setup({ scope });
    await other.locks.secure([{ key: "1", column: "a" }]);
    assert.deepEqual(other.log, [["acquire", want]]);
    other.locks.dispose();
  }
});

test("거절한 셀마다 가진 사람을 알리고 묻지 못했으면 던진다", async () => {
  const { locks, lock } = setup({ refuse: ["2"] });
  assert.deepEqual(await locks.secure([{ key: "1", column: "a" }, { key: "2", column: "a" }]), [{ key: "2", column: "a", by: "이정" }]);
  assert.deepEqual(locks.ids, ["k1"]);
  lock.acquire = async () => { throw new Error("끊김"); };
  await assert.rejects(locks.secure([{ key: "3", column: "a" }]), /끊김/);
  // 실패한 청은 남지 않아 다시 물을 수 있다.
  lock.acquire = async () => ({ locks: [{ id: "k9", key: "3" }] });
  assert.deepEqual(await locks.secure([{ key: "3", column: "a" }]), []);
  locks.dispose();
});

test("편집기를 열 때 거절당하면 알린다", async () => {
  const { locks, log } = setup({ refuse: ["1"] });
  locks.hold("1", "a");
  await settled();
  assert.deepEqual(log.at(-1), ["away", "1", "이정"]);
  locks.dispose();
});

test("쓰지 않는 잠금은 놓고, 놓는 요청이 닿은 뒤에 다시 청한다", async () => {
  const { locks, log, wanted, lock } = setup();
  await locks.secure([{ key: "1", column: "a" }, { key: "2", column: "a" }]);
  wanted.push({ key: "2", column: "a" });
  let arrive;
  lock.release = ({ ids }) => {
    log.push(["release", ...ids]);
    return new Promise((done) => { arrive = done; });
  };
  locks.settle();
  await new Promise((done) => { setTimeout(done, 450); });
  assert.deepEqual([log.at(-1), locks.ids], [["release", "k1"], ["k2"]]);
  const again = locks.secure([{ key: "1", column: "a" }]);
  await settled();
  assert.equal(log.at(-1)[0], "release");
  arrive();
  await again;
  assert.deepEqual(log.at(-1), ["acquire", "1/null"]);
  locks.dispose();
});

test("절반이 지나면 이어 가고, 이어 가지 못한 잠금은 가진 것으로 보지 않는다", async () => {
  const { locks, log, lock, wanted } = setup({ ttl: 200 });
  wanted.push({ key: "1", column: "a" }, { key: "2", column: "a" });
  await locks.secure(wanted);
  await new Promise((done) => { setTimeout(done, 130); });
  assert.deepEqual([log.at(-1), locks.ids.length], [["renew", "k1", "k2"], 2]);
  lock.renew = async () => ({ locks: [{ id: "k2", ttl: 200 }] });
  await new Promise((done) => { setTimeout(done, 120); });
  assert.deepEqual(locks.ids, ["k2"]);
  locks.dispose();
  await settled();
  assert.deepEqual(log.at(-1), ["release", "k2"]);
});

test("놓는 답이 오지 않아도 다음 청이 멈추지 않고, 만료된 잠금은 다시 청한다", async () => {
  const { locks, lock, log, wanted } = setup({ ttl: 150 });
  lock.release = () => new Promise(() => {});
  lock.renew = () => new Promise(() => {});
  await locks.secure([{ key: "1", column: "a" }]);
  await new Promise((done) => { setTimeout(done, 200); });
  assert.equal(locks.lacks([{ key: "1", column: "a" }]), true);
  await locks.secure([{ key: "1", column: "a" }]);
  assert.equal(log.length, 2);
  locks.settle();
  await new Promise((done) => { setTimeout(done, 450); });
  assert.deepEqual([wanted, locks.ids], [[], []]);
  await locks.secure([{ key: "2", column: "a" }]);
  assert.equal(locks.ids.length, 1);
  locks.dispose();
});

test("지울 행은 정한 범위와 상관없이 행 전체를 잠근다", async () => {
  const { locks, log } = setup({ scope: () => "일부" });
  await locks.secure([{ key: "1", column: null }]);
  assert.deepEqual(log, [["acquire", "1/null"]]);
  locks.dispose();
});

test("끊긴 사이에 온 잠금은 쓰지 않고 돌려준다", async () => {
  const { locks, log, lock } = setup();
  let answer;
  lock.acquire = () => new Promise((done) => { answer = done; });
  const asked = locks.secure([{ key: "1", column: "a" }]);
  await settled();
  locks.forget();
  answer({ locks: [{ id: "k1", key: "1", ttl: 1_000 }] });
  await assert.rejects(asked, { name: "AbortError" });
  assert.deepEqual([locks.ids, log], [[], [["release", "k1"]]]);
  locks.dispose();
});

test("오래 쓰지 않으면 놓고 변경은 남긴다", async () => {
  const { locks, log, edits } = setup({ idle: 40 });
  edits.rows = [{}];
  await locks.secure([{ key: "1", column: "a" }]);
  await new Promise((done) => { setTimeout(done, 80); });
  assert.deepEqual([locks.ids, log.slice(1)], [[], [["say", "lockIdle"], ["release", "k1"]]]);
  locks.dispose();
});

test("남의 잠금은 덮는 셀만 막고 내 것은 뺀다", async () => {
  const { locks } = setup();
  await locks.secure([{ key: "9", column: "a" }]);
  assert.equal(locks.set([{ id: "k1", key: "9" }, { id: "x", key: "1", column: "a", by: { name: "이정" } }, { id: "y", keys: ["2", "3"], by: {} }, { key: "8" }]), true);
  assert.equal(locks.set([{ id: "y", keys: ["2", "3"], by: {} }, { id: "x", key: "1", column: "a", by: { name: "이정" } }]), false);
  assert.deepEqual([locks.blocker("1", "a")?.by, locks.blocker("1", "b"), locks.blocker("1")?.id, locks.blocker("3", "b")?.by, locks.blocker("9", "a"), locks.blocker("8", "a")], ["이정", null, "x", null, null, null]);
  assert.equal(covers(readLock({ id: "z" }), "아무 행", "아무 열"), true);
  assert.deepEqual([{ id: 1 }, { id: "z", keys: "1" }, { id: "z", key: 3 }, null].map(readLock), [null, null, null, null]);
  locks.dispose();
});

test("접속자는 보이기로 한 것만 읽고 색은 사람마다 같다", () => {
  const all = ["cell", "editing", "range", "name", "image"];
  const person = { id: "u1", name: "이정", cell: { key: "1", column: "a" }, editing: true, color: "red" };
  const [one, ...rest] = readPeople([person, { ...person, name: "겹침" }, { name: "식별자 없음" }, null], all);
  assert.deepEqual([one.name, one.cell, one.editing, one.color, rest.length], ["이정", { key: "1", column: "a" }, true, colorOf("u1"), 0]);
  const [bare] = readPeople([person], ["cell"]);
  assert.deepEqual([bare.name, bare.editing, bare.range], [null, false, null]);
  const [wide] = readPeople([{ id: "u", range: { rows: Array.from({ length: 1_001 }, (_, at) => `${at}`), columns: ["a"] } }], all);
  assert.equal(wide.range, null);
  assert.deepEqual([inkOn("#ffff00"), inkOn("#1f5fa8")], ["#000000", "#ffffff"]);
});

test("잠금, 접속자와 부하의 옵션을 확인한다", () => {
  const calls = { acquire: async () => {}, renew: async () => {}, release: () => {} };
  const read = (lock) => readEditing({ save: async () => {}, lock }, { local: false }).lock;
  assert.deepEqual([read(undefined), read(calls).scope, read(calls).idle], [null, "row", 300_000]);
  for (const lock of [{}, { ...calls, scope: "page" }, { ...calls, idle: -1 }, { ...calls, ttl: 1 }]) assert.throws(() => read(lock), { code: "OPTION_INVALID" });
  assert.throws(() => readEditing({ lock: calls }, { local: true }), { path: "editing.save" });
  assert.deepEqual([readPresence(undefined), readPresence(true).share], [null, []]);
  for (const presence of [{ share: ["cell"] }, { show: ["face"] }, { me: "" }, { who: 1 }]) assert.throws(() => readPresence(presence), { code: "OPTION_INVALID" });
  assert.deepEqual([readLive({}).pace, readLive({}).background, readLive({}).limit], [100, 5_000, 10_000]);
  for (const live of [{ pace: -1 }, { limit: 0 }, { background: "1" }]) assert.throws(() => readLive(live), { code: "OPTION_INVALID" });
});
