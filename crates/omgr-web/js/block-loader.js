// 한 목록으로 보는 방식에서 화면에 필요한 구간만 요청한다.

import { codeOf, isAccessCode } from "./core.js";

/** 스크롤이 이만큼 멈추면 요청한다. 계속 움직여도 이보다 오래 미루지는 않는다(ms). */
const PAUSE = 60;
const LONGEST = 240;

export class BlockLoader {
  #view;
  #store;
  /** 영역마다 화면에 필요한 범위. 나누지 않은 표에서는 하나다. */
  #wanted = new Map();
  #timer = null;
  #since = 0;
  #loading = new Map();
  #failed = new Set();

  constructor(view, store) {
    this.#view = view;
    this.#store = store;
  }

  /** 새로 조회하거나 표를 뗄 때 부른다. */
  reset() {
    clearTimeout(this.#timer);
    this.#timer = null;
    for (const controller of this.#loading.values()) controller.abort();
    this.#loading.clear();
    this.#failed.clear();
  }

  failed(index) {
    return this.#failed.has(this.#store.blockOf(index));
  }

  /** 연결이 끊기면 여러 구간이 함께 실패하므로 한 번에 모두 다시 받는다. */
  retry() {
    this.#failed.clear();
    this.#start();
  }

  /** 없앤 영역이 보던 범위는 더 받지 않는다. */
  leave(owner) {
    this.#wanted.delete(owner);
  }

  /** `first`부터 `end` 앞까지의 행이 `owner`의 화면에 필요하다. */
  want(first, end, owner = null) {
    this.#wanted.set(owner, [first, end]);
    if (this.#missing().length === 0) return;
    const now = performance.now();
    if (this.#timer === null) this.#since = now;
    clearTimeout(this.#timer);
    const wait = this.#view.options.local ? 0 : Math.max(Math.min(PAUSE, this.#since + LONGEST - now), 0);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#start();
    }, wait);
  }

  #needed() {
    const blocks = new Set();
    for (const [first, end] of this.#wanted.values()) {
      if (end <= first) continue;
      for (let block = this.#store.blockOf(first); block <= this.#store.blockOf(end - 1); block += 1) blocks.add(block);
    }
    return [...blocks];
  }

  #missing() {
    // 커서로 받으면 앞 구간의 답이 와야 다음 구간을 요청할 수 있다.
    return this.#needed().filter((block) => this.#view.canAsk(block) && !this.#store.has(block) && !this.#loading.has(block) && !this.#failed.has(block));
  }

  #start() {
    const needed = new Set(this.#needed());
    for (const [block, controller] of this.#loading) {
      if (needed.has(block)) continue;
      controller.abort();
      this.#loading.delete(block);
    }
    for (const block of this.#missing()) this.#load(block);
  }

  async #load(block) {
    const view = this.#view;
    if (view.paused || !["ready", "invalidKeys"].includes(view.snapshot.status)) return;
    const controller = new AbortController();
    const { signal } = controller;
    this.#loading.set(block, controller);
    let answer;
    let failure = null;
    let rows = [];
    const { requestId, ...request } = view.withCursor(view.core.json("beginBlock", block));
    const after = view.cursorAfter(block);
    try {
      const response = await view.source.loadPage({ requestId, ...request, ...(view.tree ? { tree: view.tree.request(request) } : {}) }, { signal, progress() {} });
      if (signal.aborted) return;
      if (Array.isArray(response?.rows)) rows = response.rows;
      answer = view.accept("acceptBlock", requestId, response, request);
      if (answer.accepted) {
        view.access.adopt(response, { fresh: false, rows });
        if (view.formulas) rows = view.formulas.more(rows, view.core.json("snapshot").total, this.#store.offset + (block - 1) * this.#store.size);
        view.tree?.adopt(response, { fresh: false });
        view.edits?.adopt(rows);
      }
    } catch (error) {
      if (signal.aborted) return;
      failure = { code: codeOf(error), requestId: error?.requestId };
      answer = { outcome: view.core.call("failBlock", requestId, failure.code), accepted: false, path: null };
    }
    this.#loading.delete(block);
    const { outcome, accepted, path } = answer;
    if (outcome === "invalid") failure = { code: "RESPONSE_INVALID" };
    // 그사이 새로 조회했으면 쓸 수 없는 응답이다.
    if (outcome === "stale") return;
    if (outcome === "reload") {
      // 권한이 달라졌을 수도 있으므로 앞서 받은 값은 새 응답이 오기 전에 지운다.
      view.reload({ drop: true });
      return;
    }
    if (failure && isAccessCode(failure.code)) {
      view.commit(failure);
      return;
    }
    if (failure) {
      this.#failed.add(block);
      view.report(failure.code, failure.requestId, path === null ? {} : { path });
    } else if (accepted) {
      const { reach } = view.core.json("snapshot");
      if (reach !== undefined) this.#store.extend(reach, after !== null && after !== view.cursorAfter(block) ? block : null);
      this.#store.put(block, [...rows]);
      view.dropRefused();
      // 버리는 구간에서 고른 행의 판정은 남긴다.
      view.keepRefusals();
      for (const far of this.#store.trim(this.#needed())) view.core.call("forgetBlock", far);
    }
    // 권한을 잃었거나 앞선 구간과 맞지 않는 답이면 핵심 로직이 이미 화면의 상태를 바꿨다.
    view.commit({ requestId, path });
  }
}
