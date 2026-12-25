import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { STREAM, VIEW } from "../link.js";
import { followEvents, followSocket, followStream, readMessage, waitFor } from "../stream.js";

const page = new EventTarget();
const kept = Object.fromEntries(["WebSocket", "EventSource", "document", "addEventListener", "removeEventListener"].map((name) => [name, globalThis[name]]));
const steady = { retry: { spread: 0 } };
const same = (value) => value;

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  for (const name of ["addEventListener", "removeEventListener"]) globalThis[name] = page[name].bind(page);
  globalThis.document = Object.assign(new EventTarget(), { hidden: false, baseURI: "https://example.test/app/" });
});
afterEach(() => {
  mock.timers.reset();
  Object.assign(globalThis, kept);
});

/** 부른 것을 적는 가짜 표 */
function fakeGrid() {
  const log = [];
  const seen = new Set();
  const view = { connection: "online", refreshQuietly: () => log.push("refresh"), live: { resync: () => log.push("resync"), knows: (id) => seen.has(id) } };
  return {
    log, view,
    attached: true,
    [VIEW]() { return this.attached ? view : null; },
    setConnection: (state, { resumed } = {}) => {
      view.connection = state;
      log.push(state === "online" ? `online:${resumed ?? "-"}` : state);
    },
    recheckAccess: () => log.push("access"),
    setLocks: (locks) => log.push(`locks:${locks.length}`),
    setPresence: (presence) => log.push(`presence:${presence?.count ?? null}`),
    applyChanges: (changes, { id }) => {
      if (changes.includes("잘못된 변경")) throw new Error("잘못된 변경");
      seen.add(id);
      log.push([id, changes.length]);
    },
  };
}

function fakeSockets() {
  const sockets = [];
  globalThis.WebSocket = class {
    readyState = 1;
    sent = [];
    constructor(url) { sockets.push(Object.assign(this, { url, closed: false })); }
    close() { this.closed = true; }
    send(text) { this.sent.push(text); }
  };
  return sockets;
}

const say = (socket, message) => socket.onmessage({ data: typeof message === "string" ? message : JSON.stringify(message) });
const change = { type: "remove", key: "1" };

test("끊기면 간격을 늘려 다시 잇고 그만둔 뒤의 메시지는 버린다", () => {
  const sockets = fakeSockets();
  const grid = fakeGrid();
  const errors = [];
  const link = followSocket(grid, "wss://example.test/orders", { ...steady, onError: (error) => errors.push(error.code) });
  assert.equal(link.state, "connecting");
  sockets[0].onopen();
  say(sockets[0], { id: "e1", changes: [change] });
  say(sockets[0], "{");
  say(sockets[0], { hello: 1 });
  assert.deepEqual([grid.log, errors], [["online:false", "refresh", ["e1", 1]], ["RESPONSE_INVALID", "RESPONSE_INVALID"]]);
  sockets[0].onclose();
  assert.deepEqual([link.state, link.attempts], ["waiting", 1]);
  mock.timers.tick(1_000);
  // 두 번째에도 못 이으면 기다리는 시간이 는다.
  sockets[1].onclose();
  mock.timers.tick(1_999);
  assert.equal(sockets.length, 2);
  mock.timers.tick(1);
  sockets[2].onopen();
  say(sockets[0], { changes: [change] });
  // 위치를 주지 않은 서버이므로 다시 조회한다.
  assert.deepEqual(grid.log.slice(3), ["reconnecting", "reconnecting", "online:false"]);
  link();
  assert.deepEqual([link.state, sockets[2].closed], ["stopped", true]);
  const count = grid.log.length;
  say(sockets[2], { changes: [change] });
  mock.timers.tick(60_000);
  assert.deepEqual([grid.log.length, sockets.length], [count, 3]);
});

test("이어지자마자 끊기기를 거듭하면 간격이 되돌아가지 않는다", () => {
  const sockets = fakeSockets();
  const link = followSocket(fakeGrid(), "wss://example.test/", steady);
  sockets[0].onopen();
  sockets[0].onclose();
  mock.timers.tick(1_000);
  sockets[1].onopen();
  sockets[1].onclose();
  assert.equal(link.attempts, 2);
  mock.timers.tick(2_000);
  sockets[2].onopen();
  mock.timers.tick(5_000);
  assert.equal(link.attempts, 0);
  link();
});

test("이어 받을 때는 마지막 위치를 주소에 붙이고 빠진 것이 있을 때만 다시 조회한다", () => {
  const sockets = fakeSockets();
  const grid = fakeGrid();
  const link = followSocket(grid, "/live?user=a", { ...steady, resume: true });
  assert.equal(sockets[0].url, "/live?user=a");
  sockets[0].onopen();
  say(sockets[0], { position: 7 });
  sockets[0].onclose();
  mock.timers.tick(1_000);
  assert.equal(sockets[1].url, "wss://example.test/live?user=a&from=7");
  sockets[1].onopen();
  say(sockets[1], { after: 7, position: 9, changes: [change] });
  say(sockets[1], { after: 10, position: 11, changes: [change] });
  say(sockets[1], { reset: true, position: 20 });
  assert.deepEqual(grid.log, ["online:false", "refresh", "reconnecting", "online:true", [null, 1], "resync", "resync"]);
  assert.equal(link.position, 20);
  link();
});

test("권한의 변경은 함께 온 변경보다 먼저 알린다", () => {
  const grid = fakeGrid();
  let push;
  const link = followStream(grid, ({ ready, message }) => {
    push = message;
    ready();
  });
  push({ access: true, changes: [change], locks: [{ id: "k" }], presence: { count: 3 } });
  assert.deepEqual(grid.log, ["online:false", "refresh", "access", [null, 1], "locks:1", "presence:3"]);
  link();
  assert.deepEqual(grid.log.slice(6), ["locks:0", "presence:null"]);
});

test("다시 온 메시지는 건너뛰고 반영하지 못한 변경은 다시 조회한다", () => {
  const sockets = fakeSockets();
  const grid = fakeGrid();
  const errors = [];
  const link = followSocket(grid, "wss://example.test/", { ...steady, onError: (error) => errors.push(error.message) });
  sockets[0].onopen();
  say(sockets[0], { position: 10 });
  const one = { id: "c1", after: 10, position: 11, changes: [change] };
  say(sockets[0], one);
  say(sockets[0], one);
  say(sockets[0], { id: "c2", after: 11, position: 12, changes: [change] });
  say(sockets[0], one);
  assert.deepEqual([grid.log.slice(2), link.position], [[["c1", 1], ["c2", 1]], 12]);
  say(sockets[0], { id: "c3", after: 12, position: 13, changes: ["잘못된 변경"] });
  assert.deepEqual([grid.log.at(-1), errors, link.position], ["resync", ["잘못된 변경"], 13]);
  link();
});

test("표를 떼어 둔 동안 온 것은 받지 않은 것으로 두고 다시 붙이면 이어 받는다", () => {
  const sockets = fakeSockets();
  const grid = fakeGrid();
  const link = followSocket(grid, "wss://example.test/", { ...steady, resume: true });
  sockets[0].onopen();
  say(sockets[0], { position: 3 });
  grid.attached = false;
  say(sockets[0], { after: 3, position: 4, changes: [change] });
  grid.attached = true;
  grid[STREAM].rejoin();
  assert.deepEqual([sockets[0].closed, sockets[1].url], [true, "wss://example.test/?from=3"]);
  link();
});

test("다시 보이거나 네트워크가 돌아오면 기다리지 않고, 새로 이으면 앞의 연결을 그만둔다", () => {
  const sockets = fakeSockets();
  const grid = fakeGrid();
  const link = followSocket(grid, "wss://example.test/a", steady);
  sockets[0].onclose();
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(sockets.length, 1);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(sockets.length, 2);
  // 이미 잇는 중이면 겹쳐 잇지 않는다. 예약한 시도도 사라진다.
  document.dispatchEvent(new Event("visibilitychange"));
  mock.timers.tick(60_000);
  assert.equal(sockets.length, 2);
  const next = followSocket(grid, "wss://example.test/b", steady);
  assert.deepEqual([link.state, sockets[1].closed, sockets.length], ["stopped", true, 3]);
  sockets[2].onopen();
  next.reconnect();
  assert.deepEqual([sockets[2].closed, sockets.length], [true, 4]);
  next();
});

test("조용한 연결은 끊긴 것으로 보고, 보내기는 이어진 동안만 된다", () => {
  const sockets = fakeSockets();
  const link = followSocket(fakeGrid(), "wss://example.test/", { ...steady, silence: 10_000 });
  assert.equal(link.send({ a: 1 }), false);
  sockets[0].onopen();
  assert.equal(link.send({ a: 1 }), true);
  assert.deepEqual(sockets[0].sent, ['{"a":1}']);
  mock.timers.tick(9_000);
  say(sockets[0], { position: 1 });
  mock.timers.tick(9_000);
  assert.equal(link.state, "online");
  mock.timers.tick(1_000);
  assert.deepEqual([link.state, sockets[0].closed], ["waiting", true]);
  link();
});

test("SSE는 서버가 붙인 이름의 메시지만 읽고 앱의 형식을 바꿔 쓴다", () => {
  let source;
  globalThis.EventSource = class extends EventTarget {
    constructor() { super(); source = this; }
    close() { this.closed = true; }
  };
  const grid = fakeGrid();
  const stop = followEvents(grid, "/events", { event: "orders", read: ({ no, list }) => (list ? { id: no, changes: list } : null) });
  const tell = (name, data) => source.dispatchEvent(Object.assign(new Event(name), { data: JSON.stringify(data) }));
  source.onopen();
  tell("message", { no: "a", list: [1] });
  tell("orders", { no: "b", list: [1, 2] });
  tell("orders", { no: "잊어도 되는 메시지" });
  assert.deepEqual([grid.log, stop.send("x")], [["online:false", "refresh", ["b", 2]], false]);
  stop();
  tell("orders", { no: "c", list: [1] });
  assert.deepEqual([grid.log.filter(Array.isArray).length, source.closed], [1, true]);
});

test("기다릴 시간과 메시지의 모양, 옵션을 확인한다", () => {
  const rule = { first: 1_000, longest: 30_000, factor: 2, spread: 0.2 };
  assert.deepEqual([1, 2, 5, 6, 99].map((attempt) => waitFor(attempt, rule, 0.5)), [1_000, 2_000, 16_000, 30_000, 30_000]);
  assert.deepEqual([waitFor(1, rule, 0), waitFor(1, rule, 1)], [800, 1_200]);
  for (const wrong of ["{", "3", "{}", '{"changes":{}}', '{"position":{}}', '{"locks":1}', '{"presence":[]}']) assert.throws(() => readMessage(wrong, same), { code: "RESPONSE_INVALID" }, wrong);
  assert.equal(readMessage("{}", () => null), null);
  for (const options of [{ retry: { first: 0 } }, { retry: { most: 1 } }, { silence: 0 }, { read: 1 }]) assert.throws(() => followStream(fakeGrid(), () => {}, options), { code: "OPTION_INVALID" });
});
