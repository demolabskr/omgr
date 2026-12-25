// 고치는 동안 서버에서 받는 잠금과 다른 사람이 가진 잠금. 줄지 말지는 서버가 정하고 여기서는 청하고, 이어 가고, 놓는다.

import { randomKey } from "./core.js";

/** 같은 행에서 셀을 옮겨 다닐 때 놓았다 다시 받지 않도록 기다리는 시간(ms) */
const GRACE = 400;
/** 놓는 요청의 답을 기다리는 한도(ms). 답이 없어도 다음 청이 멈추지 않게 한다. */
const LEAVE = 2_000;
/** 서버가 남은 시간을 주지 않았을 때(ms) */
const TTL = 30_000;
const LONGEST_TIMER = 2_000_000_000;

const nameOf = ({ key, column, name }) => JSON.stringify(name === null ? [key, column] : [name]);
const isText = (value) => typeof value === "string" && value !== "";
const isTexts = (value) => Array.isArray(value) && value.every(isText);
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** 받은 잠금에서 쓸 것만 남긴다. 읽을 수 없으면 null이다. */
export function readLock(lock) {
  if (!isObject(lock) || !isText(lock.id)) return null;
  const { id, key = null, column = null, name = null, keys = null, columns = null, ttl = null, by = null } = lock;
  if (![key, column, name].every((value) => value === null || isText(value)) || ![keys, columns].every((value) => value === null || isTexts(value))) return null;
  return {
    id, key, column, name, ttl: Number.isFinite(ttl) && ttl >= 0 ? ttl : null, by: isObject(by) && isText(by.name) ? by.name : null,
    rows: keys ? new Set(keys) : key === null ? null : new Set([key]), cells: columns ? new Set(columns) : column === null ? null : new Set([column]),
  };
}

/** 그 잠금이 셀을 덮는지. `column`이 null이면 그 행의 셀 하나라도 덮는지다. */
export const covers = ({ rows, cells }, key, column) => (rows === null || rows.has(key)) && (column === null || cells === null || cells.has(column));

export class Locks {
  #view;
  #edits;
  #mine = new Map();
  #others = [];
  #asking = new Map();
  /** 놓는 요청. 뒤이은 청이 앞질러 도착해 새 잠금까지 놓이지 않게 한다. */
  #leaving = Promise.resolve();
  #settler = null;
  #renewer = null;
  #idler = null;
  #disposed = false;

  constructor(view, edits) {
    this.#view = view;
    this.#edits = edits;
    for (const name of ["pointerdown", "keydown"]) view.host.addEventListener(name, this.#onUse, { capture: true, passive: true });
  }

  dispose() {
    this.#disposed = true;
    for (const name of ["pointerdown", "keydown"]) this.#view.host.removeEventListener(name, this.#onUse, { capture: true });
    clearTimeout(this.#settler);
    clearTimeout(this.#idler);
    this.#release([...this.#mine.keys()]);
    clearTimeout(this.#renewer);
  }

  get #option() {
    return this.#view.options.editing.lock;
  }

  /** 저장할 때 함께 보낼 식별자 */
  get ids() {
    return [...this.#mine.values()].map(({ id }) => id);
  }

  /** 다른 사람이 가진 잠금 */
  get others() {
    return this.#others;
  }

  /** 그 셀을 덮은 다른 사람의 잠금. 없으면 null이다. */
  blocker(key, column = null) {
    return this.#others.find((lock) => covers(lock, key, column)) ?? null;
  }

  text(by) {
    return by ? this.#view.t("lockedBy", { name: by }) : this.#view.t("lockedBySomeone");
  }

  #targetOf({ key, column }) {
    const { scope } = this.#option;
    // 지울 때는 정한 범위가 일부 열뿐이어도 행 전체를 잠근다.
    if (column === null && scope !== "grid") return { key, column: null, name: null };
    if (typeof scope === "function") {
      let name = null;
      try {
        name = scope({ key, column, row: { ...this.#edits.rowFor(key) } });
      } catch (error) {
        this.#view.handlerFailed(error);
      }
      // 범위를 알 수 없으면 행으로 좁힌다.
      return isText(name) ? { key: null, column: null, name } : { key, column: null, name: null };
    }
    return { key: scope === "grid" ? null : key, column: scope === "cell" ? column : null, name: null };
  }

  /** 만료된 것은 가진 것으로 보지 않는다. */
  #has(name) {
    const lock = this.#mine.get(name);
    if (lock && lock.until <= performance.now()) this.#mine.delete(name);
    return this.#mine.has(name);
  }

  /** 아직 받지 않은 잠금이 있는지 */
  lacks(cells) {
    return cells.some((cell) => !this.#has(nameOf(this.#targetOf(cell))));
  }

  /** 셀마다의 잠금을 받는다. 거절당한 `{ key, column, by }`를 돌려준다. 물어보지 못했으면 던진다. */
  async secure(cells) {
    const targets = new Map(cells.map((cell) => [cell, this.#targetOf(cell)]));
    const needed = new Map([...targets.values()].map((target) => [nameOf(target), target]).filter(([name]) => !this.#has(name) && !this.#asking.has(name)));
    if (needed.size > 0) {
      const asked = this.#ask([...needed.values()]);
      for (const name of needed.keys()) this.#asking.set(name, asked);
      const done = () => { for (const name of needed.keys()) if (this.#asking.get(name) === asked) this.#asking.delete(name); };
      asked.then(done, done);
    }
    const refused = new Map();
    // 답이 오면 `#asking`에서 빠지므로 먼저 모아 둔다.
    const answers = [...new Set([...targets.values()].map(nameOf))].map((name) => [name, this.#asking.get(name)]);
    for (const [name, asked] of answers) {
      const answer = await asked;
      if (answer?.has(name)) refused.set(name, answer.get(name));
    }
    return [...targets].filter(([, target]) => refused.has(nameOf(target))).map(([cell, target]) => ({ ...cell, by: refused.get(nameOf(target)) }));
  }

  /** 거절당한 대상의 이름과 가진 사람 */
  async #ask(targets) {
    const view = this.#view;
    const controller = new AbortController();
    this.#stops.add(controller);
    try {
      await this.#leaving;
      const answer = await this.#option.acquire({ requestId: randomKey(), targets }, { signal: controller.signal });
      const locks = (Array.isArray(answer?.locks) ? answer.locks : []).map(readLock).filter(Boolean);
      const turned = new Map((Array.isArray(answer?.refused) ? answer.refused : []).filter((item) => isObject(item?.target)).map(({ target: { key = null, column = null, name = null }, by }) => [nameOf({ key, column, name }), isObject(by) && isText(by.name) ? by.name : null]));
      const refused = new Map();
      const late = [];
      for (const target of targets) {
        const name = nameOf(target);
        // 하나만 청했으면 대상을 되돌려 적지 않은 답도 받는다.
        const lock = locks.find((item) => nameOf(item) === name) ?? (targets.length === 1 && locks.length === 1 ? locks[0] : undefined);
        if (!lock || turned.has(name)) refused.set(name, turned.get(name) ?? null);
        // 끊겼다 이어졌거나 표를 떼었으면 앞의 청으로 받은 것을 쓰지 않는다.
        else if (controller.signal.aborted || this.#disposed) late.push(lock.id);
        else this.#keep(name, lock);
      }
      // 다시 청해 같은 잠금을 받았으면 놓지 않는다.
      this.#leave(late.filter((id) => !this.ids.includes(id)));
      if (controller.signal.aborted) throw new DOMException("cancelled", "AbortError");
      if (refused.size > 0) view.live.render();
      this.settle();
      this.#plan();
      return refused;
    } finally {
      this.#stops.delete(controller);
    }
  }

  #stops = new Set();

  #keep(name, lock) {
    const ttl = lock.ttl ?? TTL;
    this.#mine.set(name, { id: lock.id, ttl, until: performance.now() + ttl, renewing: false });
    this.#onUse();
  }

  /** 편집기를 열었다. 확인되기 전에도 칠 수 있고, 거절당하면 편집기를 닫는다. */
  hold(key, column) {
    if (this.#view.connection !== "online" || this.#edits.isUnsaved(key)) return;
    this.secure([{ key, column }]).then((refused) => {
      if (!this.#disposed && refused.length > 0) this.#edits.turnedAway(refused[0]);
    }, () => { /* 묻지 못했으면 저장할 때 다시 묻는다. */ });
  }

  /** 더는 쓰지 않는 잠금을 놓는다. */
  settle() {
    if (this.#settler !== null || this.#mine.size === 0) return;
    this.#settler = setTimeout(() => {
      this.#settler = null;
      if (this.#disposed) return;
      const used = new Set(this.#edits.lockable().map((cell) => nameOf(this.#targetOf(cell))));
      this.#release([...this.#mine.keys()].filter((name) => !used.has(name) && !this.#asking.has(name)));
    }, GRACE);
  }

  #release(names) {
    const ids = names.map((name) => this.#mine.get(name)?.id).filter(Boolean);
    for (const name of names) this.#mine.delete(name);
    this.#leave(ids);
  }

  #leave(ids) {
    if (ids.length === 0) return;
    const before = this.#leaving;
    // 놓지 못한 잠금은 서버에서 만료된다.
    const sent = before.then(() => this.#option.release({ ids })).catch(() => {});
    this.#leaving = before.then(() => Promise.race([sent, new Promise((done) => { setTimeout(done, LEAVE); })]));
  }

  /** 절반이 지나면 이어 간다. */
  #plan() {
    clearTimeout(this.#renewer);
    if (this.#mine.size === 0 || this.#disposed) return;
    const next = Math.min(...[...this.#mine.values()].map(({ until, ttl }) => until - ttl / 2));
    this.#renewer = setTimeout(() => this.#renew(), Math.min(Math.max(next - performance.now(), 50), LONGEST_TIMER));
  }

  async #renew() {
    const now = performance.now();
    for (const [name, { until }] of [...this.#mine]) if (until <= now) this.#mine.delete(name);
    const held = [...this.#mine];
    if (held.length === 0) return;
    const controller = new AbortController();
    this.#stops.add(controller);
    let answer = null;
    try {
      answer = await this.#option.renew({ ids: held.map(([, { id }]) => id) }, { signal: controller.signal });
    } catch {
      // 만료될 때까지 다시 해 본다.
    } finally {
      this.#stops.delete(controller);
    }
    if (this.#disposed || controller.signal.aborted) return;
    if (Array.isArray(answer?.locks)) {
      const kept = new Map(answer.locks.map(readLock).filter(Boolean).map((lock) => [lock.id, lock]));
      for (const [name, lock] of held) {
        if (this.#mine.get(name) !== lock) continue;
        const next = kept.get(lock.id);
        if (next) Object.assign(lock, { ttl: next.ttl ?? lock.ttl, until: performance.now() + (next.ttl ?? lock.ttl) });
        else this.#mine.delete(name);
      }
      this.#plan();
      return;
    }
    clearTimeout(this.#renewer);
    this.#renewer = setTimeout(() => this.#renew(), Math.max(Math.min(...held.map(([, { ttl }]) => ttl)) / 6, 200));
  }

  /** 자리를 비운 사람이 남을 막지 않게 한다. */
  #onUse = () => {
    const { idle } = this.#option;
    clearTimeout(this.#idler);
    if (idle === 0 || this.#mine.size === 0) return;
    this.#idler = setTimeout(() => {
      if (this.#disposed || this.#mine.size === 0) return;
      // 저장하는 중에는 놓지 않는다.
      if (this.#edits.saving) {
        this.#onUse();
        return;
      }
      this.#edits.close({ leave: true });
      this.#release([...this.#mine.keys()]);
      if (this.#edits.rows.length > 0) this.#view.say(this.#view.t("lockIdle"));
    }, Math.min(idle, LONGEST_TIMER));
  };

  /** 연결이 끊겼다. 끊긴 동안 만료됐을 수 있으므로 앞의 잠금을 쓰지 않는다. */
  forget() {
    for (const stop of this.#stops) stop.abort();
    this.#stops.clear();
    this.#asking.clear();
    this.#mine.clear();
    clearTimeout(this.#renewer);
  }

  /** 다른 사람이 가진 잠금 전부를 바꾼다. 달라졌으면 true다. */
  set(locks) {
    const mine = new Set(this.ids);
    const next = locks.map(readLock).filter((lock) => lock && !mine.has(lock.id));
    const signOf = (list) => JSON.stringify(list.map(({ id, by, rows, cells }) => [id, by, rows && [...rows], cells && [...cells]]).sort());
    if (signOf(next) === signOf(this.#others)) return false;
    this.#others = next;
    return true;
  }
}
