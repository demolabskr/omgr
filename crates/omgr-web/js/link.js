// 두 표를 잇는다. 상대가 이미 같은 상태면 아무것도 하지 않아 양쪽으로 이어도 되풀이되지 않는다.

import { OmgrError } from "./core.js";

/** 이 패키지의 다른 부분이 표의 화면을 얻는 이름 */
export const VIEW = Symbol("omgr.view");
export const LINKED = Symbol("omgr.linked");
/** 표에 변경을 밀어 주는 연결 */
export const STREAM = Symbol("omgr.stream");
/** 표에 붙은 차트. 표는 차트 모듈을 불러오지 않고 이 이름으로만 안다. */
export const CHART = Symbol("omgr.chart");
/** 피벗이 차트에 결과를 넘기는 이름 */
export const CHART_PIVOT = Symbol("omgr.chart.pivot");

/** 화살표 키를 누른 채 상위 행을 지나갈 때마다 하위를 조회하지 않게 한다(ms). */
const CALM = 150;
/** 표가 스스로 움직인 스크롤로 보는 시간(ms) */
const ECHO = 500;

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

const isGrid = (grid) => typeof grid?.[VIEW] === "function";
const isFunction = (value) => typeof value === "function";
const flat = (nodes) => nodes.flatMap((node) => (typeof node === "string" ? [node] : flat(node.children)));

function readLink(options) {
  check(typeof options === "object" && options !== null, "link");
  const { detail = false, select = false, search = false, scroll = false, widths = false, events = [], both = false, key = null, keyBack = null } = options;
  check([true, false, "select"].includes(detail), "link.detail");
  for (const [name, value] of Object.entries({ select, search, scroll, both })) check(typeof value === "boolean", `link.${name}`);
  check(typeof widths === "boolean" || (typeof widths === "object" && widths !== null && Object.values(widths).every((name) => typeof name === "string")), "link.widths");
  check(Array.isArray(events) && events.every((name) => typeof name === "string" && !name.startsWith("before") && name !== "linked"), "link.events");
  check(key === null || isFunction(key), "link.key");
  // 되돌아오는 키를 모르면 다른 행을 고르게 된다.
  check(keyBack === null ? key === null || !both : isFunction(keyBack), "link.keyBack");
  return { detail, select, search, scroll, widths, events, both, key: key ?? ((name) => name), keyBack: keyBack ?? ((name) => name) };
}

/** 상위에서 고른 행을 하위에 넘긴다. */
function linkDetail(from, to, mode, key, offs) {
  let timer = null;
  let last = 0;
  let shown;
  const chosen = () => {
    if (mode === "select") {
      const { selection } = from.getState() ?? {};
      // 받지 않은 행까지 고른 상태에서는 키를 모두 알 수 없다.
      return !selection || selection.all ? [] : selection.keys;
    }
    const now = from.getCells()?.key ?? null;
    return now === null || from[VIEW]()?.edits?.isUnsaved(now) ? [] : [now];
  };
  const send = () => {
    clearTimeout(timer);
    timer = null;
    last = Date.now();
    const keys = chosen();
    const mark = JSON.stringify(keys);
    // 표를 다시 세웠으면 표시도 다시 해야 한다.
    from[VIEW]()?.rows.markLinked(keys);
    // 떼어 둔 하위는 다시 붙어 조회할 때 받는다.
    if (mark === shown || !to[VIEW]()) return;
    shown = mark;
    to.setParent(keys.map((name) => key(name)));
  };
  const changed = () => {
    if (timer !== null) return;
    const rest = last + CALM - Date.now();
    if (rest <= 0) send();
    else timer = setTimeout(send, rest);
  };
  offs.push(from.on(mode === "select" ? "select" : "cells", changed), from.on("query", changed), to.on("query", changed), () => {
    clearTimeout(timer);
    from[VIEW]()?.rows.markLinked([]);
  });
  send();
}

function linkSelect(from, to, key, offs) {
  let known = new Set();
  const read = (grid) => {
    const { selection } = grid.getState() ?? {};
    return !selection || selection.all ? null : new Set(selection.keys);
  };
  const send = () => {
    const now = read(from);
    // 검색 결과 전체를 고른 상태는 상대의 결과와 다를 수 있어 전하지 않는다.
    if (!now) return;
    const there = read(to);
    const added = [...now].filter((name) => !known.has(name));
    const removed = [...known].filter((name) => !now.has(name));
    known = now;
    if (!there) return;
    for (const [names, wanted] of [[added, true], [removed, false]]) {
      for (const name of names.map((item) => key(item))) if (there.has(name) !== wanted && to[VIEW]()?.rows.has(name)) to.toggleRow(name);
    }
  };
  // 조건을 바꾸면 고른 것이 풀릴 수 있다.
  offs.push(from.on("select", send), from.on("query", send));
  send();
}

function linkSearch(from, to, offs) {
  const send = () => {
    const [here, there] = [from.getState(), to.getState()];
    if (here && there && here.search !== there.search) to.setSearch(here.search);
  };
  offs.push(from.on("query", send));
  send();
}

function linkScroll(from, to, key, quiet, offs) {
  // 사용자가 직접 움직이기 시작하면 바로 다시 듣는다.
  const wake = () => quiet.delete(from);
  const acts = ["pointerdown", "wheel", "keydown", "touchstart"];
  for (const name of acts) from.addEventListener(name, wake, { capture: true, passive: true });
  offs.push(() => { for (const name of acts) from.removeEventListener(name, wake, { capture: true }); });
  offs.push(from.on("scroll", ({ key: at }) => {
    if ((quiet.get(from) ?? 0) > Date.now()) return;
    // 표 안에서 스크롤하지 않는 상대는 페이지를 움직이게 된다.
    if (!to[VIEW]()?.size.inner) return;
    quiet.set(to, Date.now() + ECHO);
    if (!to.scrollToKey(key(at))) quiet.delete(to);
  }));
}

function linkWidths(from, to, names, offs) {
  const pairs = (columns) => (names === true ? columns.map((name) => [name, name]) : Object.entries(names));
  const read = (grid) => grid.getState()?.layout.columns;
  const send = () => {
    const [here, there] = [read(from), read(to)];
    if (!here || !there) return;
    const known = new Set(flat(there.order));
    for (const [one, other] of pairs(flat(here.order))) {
      const width = here.widths[one];
      if (width !== undefined && known.has(other) && there.widths[other] !== width) to.setColumnWidth(other, width);
    }
  };
  offs.push(from.on("layout", send), from.once("query", send));
  send();
}

export function linkGrids(from, to, options = {}) {
  check(isGrid(from) && isGrid(to) && from !== to, "link");
  const { detail, select, search, scroll, widths, events, both, key, keyBack } = readLink(options);
  const offs = [];
  const quiet = new Map();
  const unlink = () => { for (const off of offs.splice(0)) off(); };
  const one = (source, target, turn) => {
    if (select) linkSelect(source, target, turn, offs);
    if (search) linkSearch(source, target, offs);
    if (scroll) linkScroll(source, target, turn, quiet, offs);
    if (widths) linkWidths(source, target, widths === true || source === from ? widths : Object.fromEntries(Object.entries(widths).map(([here, there]) => [there, here])), offs);
    for (const name of events) offs.push(source.on(name, (event) => target[LINKED](source, event)));
  };
  try {
    if (detail) linkDetail(from, to, detail, key, offs);
    one(from, to, key);
    if (both) one(to, from, keyBack);
  } catch (error) {
    unlink();
    throw error;
  }
  return { unlink };
}

// ── 행 옮기기 ─────────────────────────────────────────────────

/** 옮기는 중인 행. 단추를 두 번 눌러도 두 번 더하지 않는다. */
const busy = new WeakMap();

function hold(grid, keys) {
  const held = busy.get(grid) ?? busy.set(grid, new Set()).get(grid);
  const free = keys.filter((key) => !held.has(key));
  for (const key of free) held.add(key);
  return { free, release: () => { for (const key of free) held.delete(key); } };
}

/** 받아 둔 행. 브라우저 처리 표는 다른 쪽의 행도 가지고 있다. 저장하지 않은 변경을 반영한다. */
function rowAt(view, key) {
  const shown = view.rowOf(key);
  if (shown) return shown;
  const row = view.source.rowOf?.(key);
  return row && (view.edits?.shown(key, row) ?? row);
}

/** 옮길 수 있는 값. 볼 수 없거나 가린 값이 있으면 이동은 거절하고 복사는 그 값을 뺀다. */
function valuesOf(view, key, move) {
  const { access, columnsByKey, snapshot: { columns } } = view;
  const row = rowAt(view, key);
  if (!row || view.edits?.isDeleted(key)) return { code: "ROW_NOT_FOUND" };
  if (!access.allows("copy", { key, row })) return { code: "ACCESS_DENIED" };
  if (move && !view.edits.mayRemove(key)) return { code: "ACCESS_DENIED" };
  const values = {};
  for (const name of columnsByKey.keys()) {
    const open = columns.includes(name) && !access.masked(key, name) && access.allows("copy", { key, column: name, row });
    if (open) values[name] = row[name] ?? null;
    else if (move) return { code: "VALUE_HIDDEN" };
  }
  return { values };
}

/** 원본에서 지운다. 지우지 못한 행과 까닭을 돌려준다. `asked`는 앞서 지우려 한 행이다. */
async function removeFrom(view, keys, asked) {
  const edits = view?.edits;
  // 표를 떼었거나 편집을 껐다.
  if (!edits) return keys.map((key) => ({ key, code: "ROW_NOT_FOUND" }));
  const stuck = new Map();
  const plain = [];
  for (const key of keys) {
    if (edits.isDeleted(key)) continue;
    if (rowAt(view, key)) plain.push(key);
    // 서버 처리 표가 다른 쪽을 보이고 있으면 지웠다고 볼 수 없다. 브라우저 처리 표에 없으면 이미 지운 행이다.
    else if (!view.source.rowOf && !asked.has(key)) stuck.set(key, "ROW_NOT_FOUND");
  }
  if (plain.length > 0) edits.deleteRows(plain, "api");
  // 지울 수 없게 된 행은 표시되지 않은 채 남는다. 저장하지 않은 새 행은 표시 없이 사라진다.
  for (const key of plain) if (!edits.isDeleted(key) && rowAt(view, key)) stuck.set(key, "ACCESS_DENIED");
  const marked = keys.filter((key) => edits.isDeleted(key));
  for (const key of marked) asked.add(key);
  if (marked.length > 0) await edits.saveAll("api", marked);
  for (const key of marked) if (edits.isDeleted(key)) stuck.set(key, edits.codeOf(key) ?? "NETWORK_ERROR");
  return [...stuck].map(([key, code]) => ({ key, code }));
}

export async function transferRows(from, to, keys, { move = false, map = null } = {}) {
  check(isGrid(from) && isGrid(to) && from !== to, "transferRows");
  check(Array.isArray(keys) && keys.every((key) => typeof key === "string"), "keys");
  check(typeof move === "boolean" && (map === null || isFunction(map)), "transferRows");
  const source = from[VIEW]();
  if (!source || !to[VIEW]()?.edits || (move && !source.edits)) throw new OmgrError("FEATURE_NOT_CONNECTED");
  const rule = source.egress("copy");
  if (!source.permitted.copy || !rule.allowed || source.access.blocks("copy") || !to[VIEW]().edits.mayAdd || (move && !source.permitted.delete)) throw new OmgrError("ACCESS_DENIED");
  if (keys.length > rule.max) throw new OmgrError("EXPORT_LIMIT");
  if (to[VIEW]().edits.offline || (move && source.edits.offline)) throw new OmgrError("NETWORK_ERROR");

  const { free, release } = hold(from, [...new Set(keys)]);
  const done = new Map();
  const failed = new Map();
  const left = new Map();
  /** 원본의 키 → 대상의 임시 키 */
  const sent = new Map();
  /** 보낼 때 읽은 원본의 값 */
  const seen = new Map();
  /** 원본에서 지우려 한 행 */
  const asked = new Set();

  /** 저장의 결과를 보고 원본을 지운다. 기다리는 사이 표를 다시 세울 수 있어 화면은 그때마다 얻는다. `agreed`면 그사이 원본이 바뀌었어도 지운다. */
  const settle = async (names, agreed = false) => {
    const edits = to[VIEW]()?.edits;
    const saved = [];
    for (const key of names) {
      const fresh = sent.get(key);
      left.delete(key);
      if (edits?.landed(fresh)) saved.push(key);
      // 답을 잃었거나 승인을 기다리거나 표를 떼었다. 반영됐을 수 있으므로 거두지 않는다.
      else if (!edits || edits.isPending(fresh) || !edits.isUnsaved(fresh)) left.set(key, edits?.isHeld(fresh) ? "SAVE_WAITING" : "SAVE_UNKNOWN");
      else {
        failed.set(key, edits.codeOf(fresh) ?? "VALUE_INVALID");
        edits.discard({ key: fresh }, "api");
        sent.delete(key);
      }
    }
    if (move && saved.length > 0) {
      const view = from[VIEW]();
      // 저장하는 사이 원본을 고쳤으면 그 값은 대상에 없다.
      const isNewer = (key) => {
        const { values } = view ? valuesOf(view, key, false) : {};
        return values !== undefined && JSON.stringify(values) !== seen.get(key);
      };
      const newer = agreed ? [] : saved.filter(isNewer);
      for (const key of newer) left.set(key, "ROW_CHANGED");
      const ready = saved.filter((key) => !newer.includes(key));
      if (ready.length > 0) for (const { key, code } of await removeFrom(view, ready, asked)) left.set(key, code);
    }
    for (const key of saved) {
      if (left.has(key)) continue;
      done.set(key, to[VIEW]()?.edits?.landed(sent.get(key)) ?? edits.landed(sent.get(key)));
      sent.delete(key);
    }
  };

  const report = () => {
    const inOrder = (found, make) => free.filter((key) => found.has(key)).map((key) => make(key, found.get(key)));
    const coded = (key, code) => ({ key, code });
    return {
      status: left.size > 0 || (failed.size > 0 && done.size > 0) ? "partial" : failed.size > 0 ? "failed" : "done",
      done: inOrder(done, (key, landed) => ({ from: key, to: landed })), failed: inOrder(failed, coded), left: inOrder(left, coded), retry,
    };
  };
  const finish = () => {
    const result = report();
    from[VIEW]()?.audit.record("transfer", result.status, { source: "api", count: done.size, scope: move ? "move" : "copy", targets: result.done.map(({ from: key }) => ({ key })) });
    return result;
  };

  async function retry() {
    if (sent.size === 0) return report();
    const again = hold(from, [...sent.keys()]);
    try {
      if (again.free.length < sent.size) return report();
      const edits = to[VIEW]()?.edits;
      const lost = [...sent.values()].filter((fresh) => edits?.isUnsaved(fresh));
      if (lost.length > 0) await edits.saveAll("api", lost);
      await settle([...sent.keys()], true);
    } finally {
      again.release();
    }
    return finish();
  }

  try {
    const rows = [];
    for (const key of free) {
      const { values, code } = valuesOf(source, key, move);
      if (code) {
        failed.set(key, code);
        continue;
      }
      seen.set(key, JSON.stringify(valuesOf(source, key, false).values));
      const given = map ? map({ ...values }) : values;
      check(typeof given === "object" && given !== null, "transferRows.map");
      rows.push([key, given]);
    }
    // 대상에 한 번에 둘 수 있는 새 행만큼 나눠 저장한다. 맨 앞에 넣으므로 뒤에서부터 보내야 순서가 그대로다.
    while (rows.length > 0) {
      let view = to[VIEW]();
      // 저장한 행은 다음 조회까지 새 행의 자리에 있다. 편집기를 열어 두면 조회가 미뤄지므로 기다리지 않는다.
      if (view?.edits?.mayAdd && view.edits.room === 0 && !view.edits.isOpen) {
        await view.refreshQuietly();
        view = to[VIEW]();
      }
      const room = view?.edits?.mayAdd ? view.edits.room : 0;
      const part = room > 0 ? rows.splice(-room) : [];
      const made = part.length > 0 ? view.edits.addRows(part.map(([, given]) => Object.fromEntries(Object.entries(given).filter(([name]) => view.columnsByKey.has(name)))), { place: "first", source: "api", action: "addRows" }) : null;
      if (!made) {
        for (const [key] of [...part, ...rows.splice(0)]) failed.set(key, view?.edits?.mayAdd ? "EDIT_LIMIT" : "ACCESS_DENIED");
        break;
      }
      const names = part.map(([key]) => key);
      names.forEach((key, index) => sent.set(key, made[index]));
      await view.edits.saveAll("api", made);
      await settle(names);
      // 답을 받지 못하는 동안 계속 보내지 않는다.
      if (names.some((key) => left.get(key) === "SAVE_UNKNOWN")) for (const [key] of rows.splice(0)) failed.set(key, "NETWORK_ERROR");
    }
    return finish();
  } finally {
    release();
  }
}
