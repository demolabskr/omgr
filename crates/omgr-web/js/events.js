// 이벤트 구독과 실행 전 확인. 처리기가 없으면 동작을 미루지 않고 바로 실행한다.

const NAMES = new Set([
  "beforeQuery", "query", "beforeSelect", "select", "beforeDetail", "detail",
  "beforeCopy", "copy", "beforeExport", "export", "beforePrint", "print", "beforeLayout", "layout", "beforeView", "view", "beforeImport", "import", "beforeSave", "save", "edit", "conflict", "beforeBatch", "batch", "cells", "job", "expand", "beforeMove", "move", "group", "compare", "scroll", "linked", "plugin", "calculate", "error",
]);

/** 개발 도구가 표에 붙는 자리 */
export const PROBE = Symbol.for("omgr.probe");

let grids = 0;

export class Events {
  #handlers = new Map();
  /** 같은 종류의 동작이 새로 오면 앞선 확인을 버린다. */
  #latest = new Map();
  #actions = 0;
  #held = 0;
  #failed;
  /** 붙인 개발 도구. 없으면 아무것도 재지 않는다. */
  probe = null;

  /** `failed(error)`는 처리기가 던진 오류를 알릴 곳이다. */
  constructor(failed) {
    this.gridId = `omgr-${(grids += 1)}`;
    this.#failed = failed;
  }

  static has(name) {
    return NAMES.has(name);
  }

  on(name, handler, once = false) {
    const entry = { handler, once };
    const list = this.#handlers.get(name) ?? [];
    this.#handlers.set(name, [...list, entry]);
    return () => this.#remove(name, entry);
  }

  #remove(name, entry) {
    this.#handlers.set(name, (this.#handlers.get(name) ?? []).filter((item) => item !== entry));
  }

  listens(name) {
    return (this.#handlers.get(name) ?? []).length > 0;
  }

  /** 이 이름으로 기다리던 확인만 버린다. */
  cancel(name) {
    this.#drop(name);
  }

  #drop(name) {
    const ticket = this.#latest.get(name);
    this.#latest.delete(name);
    ticket?.dropped?.();
  }

  /** 표를 떼면 기다리던 확인을 모두 버린다. 구독은 다시 붙일 때를 위해 남긴다. */
  cancelPending() {
    for (const name of [...this.#latest.keys()]) this.#drop(name);
  }

  clear() {
    this.cancelPending();
    this.#handlers.clear();
  }

  #event(name, detail) {
    return { name, gridId: this.gridId, actionId: (this.#actions += 1), source: "user", ...detail };
  }

  #call(entry, name, event) {
    if (entry.once) this.#remove(name, entry);
    return entry.handler(event);
  }

  /** 처리기가 던진 오류를 알린다. error 처리기의 오류를 다시 알리면 끝없이 되풀이된다. */
  #tell(name, error) {
    if (name !== "error") this.#failed(error);
  }

  /** 답을 기다리지 않는 처리기가 늦게 실패해도 바로 던진 것과 똑같이 알린다. */
  #watch(name, answer) {
    if (typeof answer?.then === "function") Promise.resolve(answer).catch((error) => this.#tell(name, error));
  }

  emit(name, detail) {
    const entries = this.#handlers.get(name) ?? [];
    const done = this.probe?.event(name, detail, entries.length);
    let outcome = "sent";
    for (const entry of entries) {
      try {
        this.#watch(name, this.#call(entry, name, this.#event(name, detail)));
      } catch (error) {
        outcome = "failed";
        this.#tell(name, error);
      }
    }
    done?.(outcome);
  }

  /**
   * `before…` 처리기에 묻고 모두 허용하면 `run`, 아니면 `stop`을 부른다.
   * 기다리는 사이 새 동작에 밀렸거나 표를 뗐으면 `dropped`를 부른다.
   * `sync`면 약속을 돌려준 처리기를 거절로 본다. 복사처럼 브라우저가 기다려 주지 않는 동작에 쓴다.
   */
  guard(name, detail, run, options) {
    let ran = false;
    const result = this.#guard(name, detail, () => {
      ran = true;
      return run();
    }, options);
    if (!ran) this.#held += 1;
    return result;
  }

  /** 바로 실행하지 않은 횟수. 명령이 실행됐는지 알려 줄 때 앞뒤를 견준다. */
  get asked() {
    return this.#held;
  }

  waitsSince(before) {
    return this.#held !== before;
  }

  #guard(name, detail, run, { stop = () => {}, dropped = null, sync = false } = {}) {
    const entries = this.#handlers.get(name) ?? [];
    const ticket = { dropped };
    this.#drop(name);
    this.#latest.set(name, ticket);
    if (entries.length === 0) {
      ticket.dropped = null;
      return run();
    }
    const done = this.probe?.event(name, detail, entries.length);
    const event = { ...this.#event(name, detail), cancelled: false, cancel: () => { event.cancelled = true; } };
    // 처리기가 새 동작을 시작했거나 표를 뗐으면 이 동작은 버린다.
    const isCurrent = () => this.#latest.get(name) === ticket;
    const refuse = (error) => {
      done?.("failed");
      if (!isCurrent()) return undefined;
      ticket.dropped = null;
      this.#failed(error);
      return stop();
    };
    let answer;
    try {
      answer = this.#ask(entries, name, event, sync, ticket);
    } catch (error) {
      return refuse(error);
    }
    const finish = (allowed, waited = true) => {
      done?.(!isCurrent() ? "replaced" : allowed ? "allowed" : "blocked", waited);
      if (!isCurrent()) return undefined;
      ticket.dropped = null;
      return allowed ? run() : stop();
    };
    return typeof answer === "boolean" ? finish(answer, false) : answer.then((allowed) => finish(allowed), refuse);
  }

  /** 차례로 물어 모두 허용했는지 돌려준다. 기다릴 처리기가 있으면 약속이다. */
  #ask(entries, name, event, sync, ticket) {
    for (const [at, entry] of entries.entries()) {
      if (this.#latest.get(name) !== ticket) return false;
      const answer = this.#call(entry, name, event);
      if (typeof answer?.then === "function") {
        if (sync) {
          this.#watch(name, answer);
          return false;
        }
        return Promise.resolve(answer).then((later) =>
          later !== false && !event.cancelled && this.#ask(entries.slice(at + 1), name, event, sync, ticket));
      }
      if (answer === false || event.cancelled) return false;
    }
    return true;
  }
}
