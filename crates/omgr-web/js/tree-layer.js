// 계층형 표의 펼침, 연동 선택과 표시. 행을 펴는 일은 자료 연결이, 그리는 일은 행 계층이 맡는다.

import { button, h } from "./dom.js";
import { icon as drawIcon } from "./icons.js";
import { drawLines } from "./tree-look.js";
import { codeOf, isAccessCode, OmgrError } from "./core.js";

const same = (one, other) => JSON.stringify(one) === JSON.stringify(other);

/** 찾는 동안에는 찾은 행이 보이도록 모두 펼치고 시작한다. */
const wide = () => ({ depth: null, except: new Set() });

export class TreeLayer {
  #view;
  /** 화면에 있는 행: 키 → 계층 정보 */
  #nodes = new Map();
  /** 펼친 행. `depth`단계까지 펼치되 `except`는 반대다. */
  #open;
  /** 검색하는 동안의 펼침. 검색을 바꾸면 버린다. */
  #sought = wide();
  /** 펼침을 통째로 바꿀 때마다 는다. 그 전에 시작한 펼치기는 뜻을 잃는다. */
  #turn = 0;
  #seeking = "";
  /** 부모마다 보고 있는 하위 행의 쪽 */
  #pages = new Map();
  /** 하위 행을 받고 있는 부모 */
  #busy = new Set();
  #stopped = false;
  /** 한도 때문에 멈춘 한 가지 펼치기. 이어서 펼칠 때 쓴다. */
  #halted = null;
  #broken = 0;
  /** 행 아래에 끼우는 줄: 영역 → 행 키 → 요소 */
  #tails = new Map();
  /** 고른 맨 아래 행의 수: 키 → 수 */
  #picked = new Map();
  #pickedSign = null;

  constructor(view) {
    this.#view = view;
    this.reset();
    this.restore(view.options.initialTree);
    this.note = h("div", { className: "omgr-tree-note", role: "status", hidden: "" });
  }

  get #options() {
    return this.#view.options.tree ?? this.#view.group.tree;
  }

  /** 쪽을 나누는 기준과 연동 선택의 방식 */
  get paging() {
    return this.#options.page;
  }

  get select() {
    return this.#options.select;
  }

  /** 옵션에 정한 처음 펼침 */
  get initial() {
    return { depth: this.#options.expanded, except: [] };
  }

  /** 자료의 상하 관계가 아니라 값으로 묶었으면 묶기의 상태다. */
  get #group() {
    return this.#view.options.tree ? null : this.#view.group;
  }

  /** 묶음의 줄이면 그 묶음 */
  heading(key) {
    return this.#nodes.get(key)?.group ?? null;
  }

  get #local() {
    return this.#view.options.local;
  }

  /** 쪽을 넘기지 않는 한 목록인지 */
  get #list() {
    return this.#view.options.paging !== "pages";
  }

  /** 하위 행을 하나씩 받아 합치는 연결. 없으면 null이다. */
  get #remote() {
    return this.#view.source.prime ? this.#view.source : null;
  }

  // ── 상태 ─────────────────────────────────────────────────────

  reset() {
    this.#open = { depth: this.#options.expanded, except: new Set() };
    this.#sought = wide();
    this.#pages.clear();
    this.#turn += 1;
  }

  restore(state) {
    if (!state) return;
    const { depth, except } = state;
    const valid = depth === null || (Number.isSafeInteger(depth) && depth >= 0);
    if (valid) this.#open = { depth, except: new Set(Array.isArray(except) ? except.filter((key) => typeof key === "string") : []) };
    this.#sought = wide();
    this.#turn += 1;
  }

  /** 검색하느라 연 경로는 담지 않는다. */
  get state() {
    return { depth: this.#open.depth, except: [...this.#open.except] };
  }

  /** 지금 화면에 쓰는 펼침 */
  get #current() {
    return this.#seeking ? this.#sought : this.#open;
  }

  dispose() {
    this.#asking.abort();
  }

  /** 권한을 잃으면 행의 키도 남기지 않는다. */
  forget() {
    this.reset();
    this.#nodes.clear();
    this.#above.clear();
    this.#kids = null;
    this.#asking.abort();
    this.#asking = new AbortController();
    this.#paths.clear();
    this.#knownLeaves.clear();
    this.recheck();
    this.#dropTails();
  }

  /** 사용자가 찾고 있는지. 화면에 늘 걸려 있는 필수 필터는 찾는 것이 아니다. */
  #isSeeking({ search, filters, condition }) {
    // 묶어 볼 때는 조건을 바꿔도 펼침을 지킨다. 찾는 말을 적었을 때만 찾은 행을 펴 보인다.
    if (this.#group) return search.trim() !== "";
    const { defaultFilters, defaultCondition, filters: shown } = this.#view.options;
    const required = new Set(shown.filter((filter) => filter.required).map(({ key }) => key));
    return search.trim() !== "" || (condition !== null && condition !== undefined && !same(condition, defaultCondition))
      || Object.entries(filters).some(([key, value]) => !required.has(key) && defaultFilters[key] !== value);
  }

  /** 조회 요청에 더할 계층의 조건 */
  request(query, { reuse = null } = {}) {
    const { match, sort, page, childPageSize, maxDepth } = this.#options;
    const { search, filters, condition } = query;
    const seeking = this.#isSeeking(query) ? JSON.stringify([search, filters, condition]) : "";
    if (seeking !== this.#seeking) {
      this.#seeking = seeking;
      this.#sought = wide();
      this.#pages.clear();
      this.#turn += 1;
    }
    const { depth, except } = this.#current;
    const open = { depth, except: [...except] };
    this.#reused = reuse === true;
    if (this.#group) return { match, sort, page, open, ...this.#group.request(query) };
    const tree = { match, sort, page };
    if (page === "rows" && !this.#local) return { ...tree, open, maxDepth };
    const rollups = this.#view.options.columns.filter(({ rollup }) => rollup)
      .map(({ key, rollup: { kind, scope, own } }) => ({ key, scope, own, raw: typeof kind === "function" }));
    return {
      ...tree, open, childPageSize, childPages: Object.fromEntries(this.#pages),
      ...(this.#local ? { maxDepth, rollups } : { reuse: reuse ?? "branches" }),
    };
  }

  /** 받은 행의 계층 정보를 넣는다. `fresh`가 아니면 한 목록의 다른 구간이다. */
  adopt({ rows, nodes, above = [], stopped = false, broken = 0 }, { fresh = true } = {}) {
    const { rowKey } = this.#view.options;
    this.recheck();
    if (fresh) {
      const generation = this.#remote?.generation;
      if (this.#remote ? generation !== this.#generation : !this.#reused) {
        // 그 사이 부모나 하위 행이 바뀌었을 수 있다.
        this.#generation = generation;
        this.#knownLeaves.clear();
        this.#pathsOld = true;
      }
      this.#nodes.clear();
      this.#above.clear();
      this.#kids = null;
      this.#stopped = stopped;
      this.#halted = null;
      this.#broken = broken;
      this.#dropTails();
    }
    if (Array.isArray(rows) && Array.isArray(nodes)) this.#put(rows.map((row) => row?.[rowKey]), nodes);
    if (this.#group && Array.isArray(above)) this.#put(above.map((node) => node?.group?.key), above, this.#above);
  }

  /** 앞쪽에서 이어지는 묶음. 이 쪽에 줄은 없지만 소계는 이 쪽에서 끝날 수 있다. */
  #above = new Map();

  /** 앞선 조회에서 받은 하위 행을 그대로 썼는지 */
  #reused = false;
  #generation = 0;

  /** 화면에 있는 하위 행: 부모 키 → 키. 마지막 하위 행의 키는 `last`다. */
  #kids = null;

  get #children() {
    if (this.#kids) return this.#kids;
    this.#kids = new Map();
    for (const [key, { parent }] of this.#nodes) {
      if (parent === null) continue;
      if (!this.#kids.has(parent)) this.#kids.set(parent, []);
      const siblings = this.#kids.get(parent);
      siblings.push(key);
      if (siblings.length === 1 || (this.#nodes.get(key).at ?? 0) >= (this.#nodes.get(siblings.last).at ?? 0)) siblings.last = key;
    }
    return this.#kids;
  }

  #put(keys, nodes, into = this.#nodes) {
    this.#kids = null;
    this.#seen = null;
    keys.forEach((key, at) => {
      const given = nodes[at];
      if (typeof key !== "string" || typeof given !== "object" || given === null) return;
      const { maxDepth } = this.#options;
      const depth = given.depth ?? 0;
      const openable = given.children !== 0 && (maxDepth === null || depth + 1 < maxDepth);
      into.set(key, { parent: null, matched: true, ...given, depth, open: openable ? given.open ?? false : null });
    });
  }

  /** 값이 바뀌어 소계를 다시 세야 한다. */
  #stale = false;

  soil(values) {
    this.#stale ||= this.#view.options.columns.some(({ key, rollup }) => rollup && Object.hasOwn(values, key));
  }

  /** 값을 고친 뒤 소계를 다시 센다. 서버가 센 것은 조용히 다시 조회해 받는다. */
  recount() {
    if (!this.#stale) return;
    this.#stale = false;
    if (!this.#local) {
      this.#view.refreshQuietly();
      return;
    }
    const given = this.#view.source.renode([...this.#nodes.keys(), ...this.#above.keys()]);
    if (!given) return;
    const changed = given.keys.filter((key, at) => !same(this.#held(key)?.rollup, given.nodes[at].rollup));
    given.keys.forEach((key, at) => this.#put([key], [given.nodes[at]], this.#nodes.has(key) ? this.#nodes : this.#above));
    if (changed.length === 0) return;
    if (this.#group) this.#repaintSubtotals(new Set(changed));
    this.#view.rows.redraw(changed);
  }

  /** 묶음 아래에 끼운 소계를 다시 만든다. */
  #repaintSubtotals(changed) {
    for (const [layer, { lists }] of this.#tails) {
      for (const list of lists.values()) {
        list.forEach((element, at) => {
          const key = element.dataset.group;
          if (!changed.has(key)) return;
          const made = this.#group.subtotalRow(key, this.#held(key), layer);
          if (!made) return;
          element.replaceWith(made);
          list[at] = made;
        });
      }
    }
  }

  /** 화면에 있는 직속 하위 행을 순서대로. null이면 최상위다. */
  siblings(parent) {
    const found = parent === null ? [...this.#nodes].filter(([, node]) => node.parent === null).map(([key]) => key) : [...this.#children.get(parent) ?? []];
    const place = (key) => this.#nodes.get(key).at ?? 0;
    return found.sort((one, other) => place(one) - place(other));
  }

  /** 옮긴 가지의 펼침을 새 단계에서도 지키고 새 부모를 펼친다. */
  carry(moves) {
    const depths = new Map();
    const open = [];
    for (const { key, parent } of moves) {
      const node = this.#nodes.get(key);
      const under = parent === null ? -1 : depths.get(parent) ?? this.#nodes.get(parent)?.depth;
      if (under === undefined) continue;
      depths.set(key, under + 1);
      if (!node) continue;
      for (const name of [key, ...this.#below(key)]) {
        const { open: shown, depth } = this.#nodes.get(name);
        if (shown !== null) open.push([name, depth - node.depth + under + 1, shown]);
      }
      if (parent !== null) open.push([parent, under, true]);
    }
    for (const [key, depth, shown] of open) {
      if (shown) this.#remote?.grant(key);
      this.#set(key, depth, shown);
    }
  }

  node(key) {
    return this.#nodes.get(key);
  }

  #held(key) {
    return this.#nodes.get(key) ?? this.#above.get(key);
  }

  // ── 펼치기와 접기 ─────────────────────────────────────────────

  #set(key, depth, open) {
    const { depth: base, except } = this.#current;
    if (open === (base === null || depth < base)) except.delete(key);
    else except.add(key);
  }

  #emit(source, key, open) {
    this.#view.events.emit("expand", { source, key, open });
  }

  toggle(key, source = "user") {
    const node = this.#nodes.get(key);
    return node?.open === true ? this.collapse(key, source) : this.expand(key, source);
  }

  async expand(key, source = "user") {
    const node = this.#nodes.get(key);
    if (!node || node.open !== false) return false;
    this.#remote?.grant(key);
    const turn = this.#turn;
    if (!await this.#fetch(key, () => this.#remote.prime(key, this.#pages.get(key) ?? 1))) return false;
    // 받는 사이에 모두 접었거나 다른 것을 찾기 시작했다.
    if (turn !== this.#turn) return false;
    this.#set(key, node.depth, true);
    if (this.#options.accordion) {
      for (const [other, { parent, open, depth }] of this.#nodes) if (other !== key && open && parent === node.parent) this.#set(other, depth, false);
    }
    await this.#apply();
    this.#emit(source, key, true);
    return true;
  }

  async collapse(key, source = "user") {
    const node = this.#nodes.get(key);
    if (node?.open !== true) return false;
    this.#set(key, node.depth, false);
    await this.#apply();
    this.#emit(source, key, false);
    return true;
  }

  /** `depth`단계까지(없으면 모두) 펼친다. `key`를 주면 그 행 아래만이다. */
  async expandAll({ depth = null, key = null } = {}, source = "user") {
    const { expandLimit } = this.#options;
    const start = key === null ? null : this.#nodes.get(key);
    if (start === undefined) return false;
    let stopped = false;
    if (key !== null && !this.#local && !this.#remote) stopped = await this.#openShown(key, depth);
    else if (key !== null) {
      const opened = this.#local ? this.#view.source.openWithin(key, depth, expandLimit) : await this.#openBranch(key, start.depth, depth);
      if (!opened) return false;
      opened.keys.forEach((name, at) => this.#set(name, opened.depths[at], true));
      ({ stopped } = opened);
    } else if (this.#local && expandLimit !== null) {
      const opened = this.#view.source.openWithin(null, depth, expandLimit);
      this.#sweep({ depth: 0, keys: opened.keys });
      ({ stopped } = opened);
    } else this.#sweep({ depth, keys: [] });
    await this.#apply();
    if (stopped) {
      this.#stopped = true;
      this.#halted = key === null ? null : { key, depth };
      this.render();
    }
    this.#emit(source, key, true);
    return true;
  }

  #sweep({ depth, keys }) {
    Object.assign(this.#current, { depth, except: new Set(keys) });
    this.#turn += 1;
  }

  /** 하위 행을 위에서부터 받으며 한도까지 펼친다. */
  async #openBranch(key, depth, levels) {
    const remote = this.#remote;
    const turn = this.#turn;
    const { page, childPageSize: size } = this.#options;
    const keys = [];
    const depths = [];
    const most = this.#options.expandLimit ?? Infinity;
    let left = most;
    let level = [key];
    for (let step = 0; level.length > 0 && (levels === null || step < levels); step += 1) {
      const next = [];
      for (const name of level) {
        const { maxDepth } = this.#options;
        if (maxDepth !== null && depth + step + 1 >= maxDepth) continue;
        // 앞서 받은 행은 다시 받지 않으므로 한도에서 빼지 않는다. 그래야 이어서 펼칠 때 나아간다.
        const before = remote.childrenOf(name).length;
        if (before === 0 && left <= 0) return { keys, depths, stopped: true };
        // 쪽은 나눠 받지 않는다. 남은 한도보다 크면 펼치지 않는다. 사용자가 가리킨 행의 첫 쪽은 언제나 연다.
        if (before === 0 && page === "children" && size > left && left < most) return { keys, depths, stopped: true };
        remote.grant(name);
        const got = await this.#fetch(name, () => remote.prime(name, 1, { limit: Math.max(left, 1) }));
        if (turn !== this.#turn) return null;
        if (!got) return keys.length > 0 ? { keys, depths, stopped: true } : null;
        const children = remote.childrenOf(name);
        if (children.length === 0) continue;
        left -= children.length - before;
        keys.push(name);
        depths.push(depth + step);
        next.push(...remote.branchesOf(name));
      }
      level = next;
    }
    return { keys, depths, stopped: false };
  }

  /** 서버가 펴 주는 목록에서는 받은 행부터 한 단계씩 연다. 한도 때문에 멈췄으면 true다. */
  async #openShown(key, levels) {
    const base = this.#nodes.get(key).depth;
    const turn = this.#turn;
    const tried = new Set();
    let left = this.#options.expandLimit ?? Infinity;
    for (;;) {
      let stopped = false;
      const opening = [];
      for (const name of [key, ...this.#below(key)]) {
        const { open, depth, children } = this.#nodes.get(name) ?? {};
        if (open !== false || tried.has(name) || (levels !== null && depth - base >= levels)) continue;
        stopped = (children ?? 1) > left;
        if (stopped) break;
        left -= children ?? 1;
        opening.push([name, depth]);
      }
      if (opening.length === 0) return stopped;
      for (const [name, depth] of opening) {
        tried.add(name);
        this.#set(name, depth, true);
      }
      await this.#apply();
      if (stopped || turn !== this.#turn || this.#view.disposed) return stopped;
    }
  }

  async collapseAll(source = "user") {
    this.#sweep({ depth: 0, keys: [] });
    await this.#apply();
    this.#emit(source, null, false);
    return true;
  }

  async collapseBranch(key, source = "user") {
    const start = this.#nodes.get(key);
    if (start?.open !== true) return false;
    this.#set(key, start.depth, false);
    for (const [name, depth] of this.#branchesBelow(key, start.depth)) this.#set(name, depth, false);
    await this.#apply();
    this.#emit(source, key, false);
    return true;
  }

  /** 그 아래에서 펼칠 수 있는 행의 키와 단계. 접었거나 다른 쪽에 있어 화면에 없는 행도 넣는다. */
  #branchesBelow(key, base) {
    if (this.#local) {
      const { keys, depths } = this.#view.source.openWithin(key, null, null);
      return keys.map((name, at) => [name, depths[at]]);
    }
    if (!this.#remote) return this.#below(key).map((name) => [name, this.#nodes.get(name)]).filter(([, { open }]) => open !== null).map(([name, { depth }]) => [name, depth]);
    const found = [];
    const waiting = [[key, base]];
    while (waiting.length > 0) {
      const [name, depth] = waiting.pop();
      for (const child of this.#remote.branchesOf(name)) {
        found.push([child, depth + 1]);
        waiting.push([child, depth + 1]);
      }
    }
    return found;
  }

  /** 화면에 있는 모든 하위 행의 키 */
  #below(key) {
    // 한 목록에서는 하위 행을 부모보다 먼저 받기도 한다.
    const inside = [];
    const waiting = [key];
    while (waiting.length > 0) {
      const children = this.#children.get(waiting.pop()) ?? [];
      inside.push(...children);
      waiting.push(...children);
    }
    return inside;
  }

  /** 하위 행을 이어 받는다. */
  async more(key) {
    if (!await this.#fetch(key, () => this.#remote.prime(key, 1, { more: true }))) return;
    await this.#apply();
  }

  /** 그 부모의 하위 행만 쪽을 바꾼다. */
  async goTo(key, page) {
    const turn = this.#turn;
    if (!await this.#fetch(key, () => this.#remote?.prime(key, page)) || turn !== this.#turn) return;
    this.#pages.set(key, page);
    await this.#apply();
  }

  /** 단추에만 기다림을 보이고 받는다. 받지 못했으면 false다. */
  async #fetch(key, run) {
    if (!this.#remote) return true;
    if (this.#busy.has(key)) return false;
    this.#busy.add(key);
    this.#paintBusy(key);
    try {
      await run();
    } catch (error) {
      const code = codeOf(error);
      if (isAccessCode(code)) this.#view.loseAccess(code, error?.requestId);
      else this.#view.report(code, error?.requestId);
      return false;
    } finally {
      this.#busy.delete(key);
      this.#paintBusy(key);
    }
    if (this.#view.disposed) return false;
    const failure = this.#remote.failed.get(key);
    if (failure === undefined) return true;
    this.#dropTails();
    this.#view.commit({ quiet: true });
    return false;
  }

  #paintBusy(key) {
    for (const [, info] of this.#view.rows.drawn()) {
      if (info.key !== key) continue;
      const twisty = info.element.querySelector(".omgr-twisty");
      twisty?.classList.toggle("omgr-spin", this.#busy.has(key));
      twisty?.setAttribute("aria-busy", String(this.#busy.has(key)));
    }
  }

  /** 받은 것을 그대로 두고 펼침만 다시 그린다. */
  #apply() {
    return this.#view.refreshQuietly({ reuse: true });
  }

  // ── 그리기 ───────────────────────────────────────────────────

  /** 계층을 보일 열의 키 */
  get column() {
    const { visible } = this.#view.columns;
    const { column } = this.#options;
    return visible.includes(column) ? column : visible[0];
  }

  /** 소계를 겹친 행. 원래 행은 바꾸지 않는다. */
  shown(key, row) {
    const node = this.#nodes.get(key);
    if (node?.group) {
      const { columns } = this.#view.options;
      return { ...row, ...Object.fromEntries(columns.filter(({ key: name, rollup }) => rollup && Object.hasOwn(node.rollup ?? {}, name)).map((column) => [column.key, this.#group.valueOf(column, node)])) };
    }
    const values = this.#rollups(key, row);
    return values ? { ...row, ...values } : row;
  }

  /** 쪽에 있지만 조건에는 맞지 않고 길을 보이려고 놓은 상위 행의 수 */
  pathCount(keys) {
    return this.#group ? 0 : keys.filter((key) => this.#nodes.get(key)?.matched === false).length;
  }

  /** 그 열들에 계산한 소계가 보이는지 */
  hasRollup(columns) {
    return !this.#group && [...this.#nodes.values()].some(({ rollup }) => rollup && columns.some((name) => Object.hasOwn(rollup, name)));
  }

  /** 화면처럼 소계를 겹친 행을 주는 함수. 아직 그리지 않은 행의 소계는 이때 센다. */
  dressed(rows) {
    const { columns, rowKey } = this.#view.options;
    if (this.#group || !columns.some(({ rollup }) => rollup)) return (row) => row;
    const nodes = new Map();
    if (this.#local) {
      const given = this.#view.source.renode(rows.map((row) => row[rowKey]).filter((key) => !this.#nodes.has(key)));
      given?.keys.forEach((key, at) => nodes.set(key, given.nodes[at]));
    }
    return (row) => {
      const values = this.#rollups(row[rowKey], row, this.#nodes.get(row[rowKey]) ?? nodes.get(row[rowKey]));
      return values ? { ...row, ...values } : row;
    };
  }

  #rollups(key, row, node = this.#nodes.get(key)) {
    if (!node?.rollup) return null;
    const values = {};
    for (const { key: name, rollup } of this.#view.options.columns) {
      const given = node.rollup[name];
      // 가린 값은 합쳐도 원래 값을 짐작하게 한다.
      if (!rollup || given === undefined || this.#view.access.masked(key, name)) continue;
      const { kind } = rollup;
      if (typeof kind !== "function") values[name] = typeof given === "object" && given !== null ? given[kind] : given;
      else if (!Array.isArray(given)) values[name] = given;
      else {
        try {
          values[name] = kind(given, { key, row: { ...row } });
        } catch (error) {
          this.#view.handlerFailed(error);
          values[name] = null;
        }
      }
    }
    return values;
  }

  /** 그 셀에 계산한 소계가 보이는지 */
  isRollup(key, column) {
    return this.#nodes.get(key)?.rollup?.[column] !== undefined && Boolean(this.#view.columnsByKey.get(column)?.rollup) && !this.#view.access.masked(key, column);
  }

  /** 묶음의 줄에 놓을 셀을 채우고 복사할 글자를 돌려준다. */
  dressHeading(cell, key, column) {
    const node = this.#nodes.get(key);
    const first = column.key === this.column;
    const text = this.#group.dress(cell, node, column, first);
    if (first) this.#indent(cell, key, node);
    return text;
  }

  #indent(cell, key, node) {
    cell.classList.add("omgr-tree-cell");
    cell.style.setProperty("--omgr-depth", String(node.depth));
    if (node.open !== null) cell.prepend(this.#twisty(key, node));
    // 묶음 안의 원본 행은 펼칠 일이 없어 단추 자리를 비우지 않는다.
    else if (this.#group) cell.classList.add("omgr-tree-leaf");
  }

  #twisty(key, node) {
    const twisty = button("", (event) => {
      event.stopPropagation();
      this.toggle(key);
    }, `omgr-twisty${this.#busy.has(key) ? " omgr-spin" : ""}`);
    twisty.tabIndex = -1;
    twisty.dataset.focus = `tree:${key}`;
    twisty.setAttribute("aria-expanded", String(node.open));
    twisty.setAttribute("aria-label", this.#view.t(node.open ? "treeCollapse" : "treeExpand"));
    return twisty;
  }

  /** 맨 위 단계부터 바로 위까지의 키 */
  chainOf(key) {
    const { source } = this.#view;
    const chain = [];
    const above = (name) => this.#nodes.get(name)?.parent ?? source.parentOf?.(name) ?? null;
    for (let at = above(key); at !== null && !chain.includes(at); at = above(at)) chain.unshift(at);
    return chain;
  }

  /** 계층 열에 보이는 그 행의 이름 */
  nameOf(key) {
    const view = this.#view;
    const row = view.rows.rowOf(key) ?? view.source.rowOf?.(key);
    return (row && view.valueText(view.columnOf(key, this.column, row), row[this.column], row)) || "…";
  }

  /** 그 행으로 가서 계층 열의 셀에 선다. */
  show(key) {
    const { rows, cells, columns } = this.#view;
    const row = rows.locate(key);
    if (row < 0) return;
    cells.focus({ row, column: Math.max(columns.visible.indexOf(this.column), 0) });
    cells.refocus();
  }

  #isLast(key) {
    const { at, of } = this.#nodes.get(key) ?? {};
    return Number.isInteger(at) && Number.isInteger(of) && at === of - 1;
  }

  dress(cell, { key, row }, column) {
    const node = key === undefined ? undefined : this.#nodes.get(key);
    if (!node) return;
    if (this.isRollup(key, column.key)) {
      cell.classList.add("omgr-rollup");
      const own = row[column.key];
      if (!column.rollup.own && own !== null && own !== undefined && own !== "") cell.title = `${cell.title ? `${cell.title}\n` : ""}${this.#view.t("treeOwn", { value: this.#view.format(column, own, row) })}`;
    }
    if (column.key !== this.column) return;
    const { mover } = this.#view;
    if (column.cell?.kind !== "custom") cell.replaceChildren(h("span", { className: "omgr-tree-text" }, ...cell.childNodes));
    const icon = this.#icon(key, row, node);
    if (icon) cell.prepend(icon);
    this.#indent(cell, key, node);
    if (this.#options.lines && node.depth > 0) cell.prepend(drawLines([...this.chainOf(key), key].map((name) => ({ last: this.#isLast(name) }))));
    if (mover?.mayMove(key)) cell.prepend(mover.grip(key));
    if (this.#options.counts && node.children > 0) {
      const limited = node.open === null;
      cell.append(h("span", {
        className: "omgr-tree-count", text: String(node.children),
        title: this.#view.t(limited ? "treeLimited" : "treeCount", { count: node.children, depth: this.#options.maxDepth }),
      }));
    }
  }

  #icon(key, row, { depth, open, children }) {
    const { icon } = this.#options;
    if (!icon) return null;
    if (icon === "folder") {
      const name = open === null && !(children > 0) ? "file" : open ? "folderOpen" : "folder";
      return h("span", { className: "omgr-tree-icon", "aria-hidden": "true", "data-kind": name }, drawIcon(name, this.#view.options.icons));
    }
    try {
      const made = icon({ key, row: { ...row }, depth, open: open === true, count: children ?? null });
      if (made === null || made === undefined || made === "") return null;
      return h("span", { className: "omgr-tree-icon", "aria-hidden": "true" }, made instanceof Node ? made : String(made));
    } catch (error) {
      this.#view.handlerFailed(error);
      return null;
    }
  }

  /** 행에 단계와 펼침을 적는다. */
  mark(element, key) {
    const node = this.#nodes.get(key);
    if (!node) return;
    element.setAttribute("aria-level", String(node.depth + 1));
    element.dataset.level = String(Math.min(node.depth + 1, 3));
    if (node.open !== null) element.setAttribute("aria-expanded", String(node.open));
    element.classList.toggle("omgr-row-moving", this.#view.mover?.isMoving(key) === true);
    if (Number.isInteger(node.at)) element.setAttribute("aria-posinset", String(node.at + 1));
    if (Number.isInteger(node.of)) element.setAttribute("aria-setsize", String(node.of));
    element.classList.toggle("omgr-tree-path", node.matched === false && !node.group);
  }

  /** 언어가 바뀌었다. 끼운 줄과 안내를 새로 만든다. */
  relabel() {
    this.#dropTails();
    delete this.note.dataset.sign;
  }

  #dropTails() {
    for (const layer of [...this.#tails.keys()]) this.forgetTails(layer);
  }

  /** 그 영역에 끼운 줄을 버린다. */
  forgetTails(layer) {
    for (const list of this.#tails.get(layer)?.lists.values() ?? []) for (const element of list) element.remove();
    this.#tails.delete(layer);
  }

  /** 그 행 바로 아래에 끼울 줄. 하위 행을 더 보거나 쪽을 넘기는 자리다. */
  tails(key, layer) {
    if (key === undefined || !this.#nodes.has(key)) return [];
    // 열의 배치가 바뀌면 소계의 셀도 새로 놓는다.
    const { visible, left, right } = layer.layout;
    const placed = this.#group ? JSON.stringify([visible, left, right]) : "";
    if (this.#tails.get(layer)?.placed !== placed) {
      this.forgetTails(layer);
      this.#tails.set(layer, { placed, lists: new Map() });
    }
    const { lists } = this.#tails.get(layer);
    if (!lists.has(key)) lists.set(key, this.#makeTails(key, layer));
    return lists.get(key);
  }

  #makeTails(key, layer) {
    const made = [];
    const node = this.#nodes.get(key);
    if (this.#group) {
      // 묶음의 마지막 줄 아래에 소계를 놓는다. 다음 쪽으로 이어지면 놓지 않는다.
      for (let line = node.open === true ? null : node; line?.parent && line.at + 1 === line.of; line = this.#held(line.parent)) {
        const holder = this.#held(line.parent);
        if (holder) made.push(this.#group.subtotalRow(line.parent, holder, layer));
      }
      return made.filter(Boolean);
    }
    if (this.#remote?.failed.has(key) && !node.open) made.push(this.#failedTail(key, node, layer));
    if (node.open === true) {
      // 펼쳤는데 보이는 하위 행이 없으면 바로 아래가 끝이다.
      if (this.#childrenShown(key) === 0) made.push(this.#endOf(key, layer));
      return made.filter(Boolean);
    }
    // 마지막 하위 행이면 그 부모와, 부모도 마지막이면 그 위까지 이어진다.
    for (let name = key; ;) {
      const { parent } = this.#nodes.get(name) ?? {};
      if (!parent || !this.#nodes.has(parent) || this.#lastChild(parent) !== name) break;
      made.push(this.#endOf(parent, layer));
      name = parent;
    }
    return made.filter(Boolean);
  }

  #childrenShown(key) {
    return this.#children.get(key)?.length ?? 0;
  }

  #lastChild(key) {
    return this.#children.get(key)?.last ?? null;
  }

  #tail(layer, depth, ...content) {
    const cell = h("td", { colspan: String(layer.layout.visible.length + 1) }, h("div", { className: "omgr-tree-tail" }, ...content));
    cell.style.setProperty("--omgr-depth", String(depth));
    return h("tr", { className: "omgr-tree-end" }, cell);
  }

  #endOf(key, layer) {
    const { t } = this.#view;
    const node = this.#nodes.get(key);
    if (node.more > 0) {
      const next = button(t("treeMore", { count: node.more }), () => this.more(key), "omgr-button omgr-link");
      next.dataset.focus = `more:${key}`;
      return this.#tail(layer, node.depth + 1, next, this.#remote?.failed.has(key) && h("span", { className: "omgr-tree-failed", text: t("treeFailed") }));
    }
    const { page: by, childPageSize: size } = this.#options;
    if (by !== "children" || !Number.isInteger(node.page) || !(node.children > size)) return null;
    const last = Math.ceil(node.children / size);
    const step = (to, name) => {
      const made = button(t(name), () => this.goTo(key, to), "omgr-button omgr-link");
      made.disabled = to < 1 || to > last;
      made.dataset.focus = `${name}:${key}`;
      return made;
    };
    return this.#tail(layer, node.depth + 1, step(node.page - 1, "treePrevious"), h("span", { text: t("treePage", { page: node.page, last, count: node.children }) }), step(node.page + 1, "treeNext"));
  }

  #failedTail(key, { depth }, layer) {
    const { t } = this.#view;
    const again = button(t("retry"), () => this.expand(key), "omgr-button omgr-link");
    again.dataset.focus = `again:${key}`;
    return this.#tail(layer, depth + 1, h("span", { className: "omgr-tree-failed", text: t("treeFailed") }), again);
  }

  /** 표 위의 안내. 자료가 잘못됐거나 다 펼치지 못했을 때만 보인다. */
  render() {
    const { t, snapshot } = this.#view;
    const parts = [];
    if (snapshot.status === "ready") {
      const [first] = this.#nodes.values();
      // 쪽이 묶음 가운데에서 시작하면 무엇의 아래인지 보이지 않는다.
      if (this.#group && !this.#list && first?.parent && !this.#nodes.has(first.parent)) parts.push(h("span", { text: t("groupContinued", { path: this.#group.pathText(first.parent) }) }));
      if (this.#broken > 0) parts.push(h("span", { text: t("treeBroken", { count: this.#broken }) }));
      if (this.#stopped) {
        parts.push(h("span", { text: t("treeStopped", { count: this.#options.expandLimit }) }));
        if (this.#remote) parts.push(button(t("treeContinue"), () => {
          if (this.#halted) {
            this.expandAll(this.#halted);
            return;
          }
          this.#remote.grant();
          this.#apply();
        }, "omgr-button omgr-link"));
      }
    }
    this.note.hidden = parts.length === 0;
    const sign = parts.map(({ textContent }) => textContent).join("\n");
    if (this.note.dataset.sign === sign) return;
    this.note.dataset.sign = sign;
    this.note.replaceChildren(...parts);
  }

  // ── 키 ───────────────────────────────────────────────────────

  /** 첫 열에서 좌우 화살표로 펼치고 접는다. 처리했으면 true다. */
  arrow(command, { key, column }) {
    if (key === null || column !== this.column || column !== this.#view.columns.visible[0]) return false;
    const node = this.#nodes.get(key);
    if (!node) return false;
    if (command === "moveRight" && node.open === false) {
      this.expand(key);
      return true;
    }
    if (command !== "moveLeft") return false;
    if (node.open === true) this.collapse(key);
    else if (node.parent !== null && this.#view.rows.has(node.parent)) this.#view.cells.focus({ row: this.#view.rows.locate(node.parent), column: 0 });
    else return false;
    return true;
  }

  // ── 연동 선택 ─────────────────────────────────────────────────

  get linked() {
    return this.#options.select !== "single";
  }

  /** 하위 행의 상태로 체크박스를 보일 행인지 */
  isBranch(key) {
    const node = this.#nodes.get(key);
    return Boolean(this.linked && node && node.children !== 0);
  }

  /** 지금 선택. 그리는 동안 행마다 다시 읽지 않는다. */
  #chosen = null;

  /** 선택이나 자료가 바뀌었을 수 있다. */
  recheck() {
    this.#chosen = null;
    this.#pickedSign = null;
  }

  get #selection() {
    this.#chosen ??= this.#view.core.json("state").selection;
    return this.#chosen;
  }

  /** 고른 맨 아래 행을 상위 행마다 센다. 한 번 그릴 때 한 번만 센다. */
  #count() {
    if (this.#pickedSign !== null) return;
    const { all, keys } = this.#selection;
    this.#pickedSign = true;
    this.#picked = all || keys.length === 0 ? new Map() : this.#tally(keys);
    if (this.#options.select !== "shown") return;
    const chosen = new Set(keys);
    this.#pickedShown = all || keys.length === 0 ? new Map() : this.#tally(this.#visible.leaves.filter((key) => chosen.has(key)));
  }

  /** 맨 아래 행들을 상위 행마다 센다. */
  #tally(keys) {
    if (this.#local) {
      const shown = [...this.#nodes.keys()];
      const counts = this.#view.source.picked(keys, shown);
      return new Map(shown.map((key, at) => [key, counts[at]]));
    }
    const counts = new Map();
    for (const key of keys) for (const parent of this.#pathOf(key) ?? []) counts.set(parent, (counts.get(parent) ?? 0) + 1);
    return counts;
  }

  /** 보이는 하위 행 가운데 고른 수: 키 → 수 */
  #pickedShown = new Map();
  #seen = null;

  /** 보이는 맨 아래 행과 상위 행마다의 수. 펼침이나 자료가 바뀔 때만 다시 센다. */
  get #visible() {
    if (!this.#seen) {
      const leaves = this.#shownLeaves();
      this.#seen = { leaves, counts: this.#tally(leaves) };
    }
    return this.#seen;
  }

  /** 화면에 없는 맨 아래 행의 상위 키. 서버가 알려 준 것이다. */
  #paths = new Map();
  /** 다시 조회해 부모가 바뀌었을 수 있다. 다시 물을 때까지는 그대로 쓴다. */
  #pathsOld = false;
  /** 맨 아래 행을 묻는 중의 요청 */
  #asking = new AbortController();

  /** 아직 받지 않은 하위 행까지 맨 아래 행의 키를 서버에 묻는다. 그 사이 조건이 바뀌었으면 null이다. */
  async #leaves(asked) {
    const { signal } = this.#asking;
    const query = () => {
      const { search, filters, condition, sort } = this.#view.asked;
      return { search, filters, condition, sort };
    };
    const before = query();
    const answer = await this.#options.loadLeaves({ ...asked, match: this.#options.match, query: before }, { signal });
    if (signal.aborted || this.#view.disposed || !same(before, query())) return null;
    if (!Array.isArray(answer?.leaves) || !answer.leaves.every((leaf) => typeof leaf?.key === "string" && Array.isArray(leaf.parents))) throw new OmgrError("RESPONSE_INVALID");
    for (const { key, parents } of answer.leaves) this.#paths.set(key, parents);
    return answer.leaves.map(({ key }) => key);
  }

  /** 상위 행의 키. 모르는 행이면 null이다. */
  #pathOf(key) {
    return this.#pathShown(key) ?? this.#paths.get(key) ?? null;
  }

  /** 받은 자료에서 찾은 상위 행의 키 */
  #pathShown(key) {
    if (this.#remote) return this.#remote.pathOf(key);
    const path = [];
    let node = this.#nodes.get(key);
    for (; node?.parent; node = this.#nodes.get(node.parent)) path.push(node.parent);
    // 한 목록에서 중간 구간을 아직 받지 않았으면 위까지 이어지지 않는다.
    return node ? path : null;
  }

  /** `none`, `some`이나 `all` */
  stateOf(key) {
    this.#count();
    if (this.#selection.all) return "all";
    const picked = this.#picked.get(key) ?? 0;
    const { select } = this.#options;
    if (select === "shown") {
      const shown = this.#visible.counts.get(key) ?? 0;
      if (shown > 0 && this.#pickedShown.get(key) === shown) return "all";
      return picked > 0 ? "some" : "none";
    }
    if (picked === 0) return "none";
    const leaves = this.#nodes.get(key)?.leaves ?? this.#knownLeaves.get(key);
    return leaves !== undefined && picked >= leaves ? "all" : "some";
  }

  /** 서버가 알려 준, 고를 수 있는 맨 아래 행의 수 */
  #knownLeaves = new Map();

  /** 화면에 있는 고를 수 있는 맨 아래 행 */
  #shownLeaves(key = null) {
    const { source, options } = this.#view;
    if (this.#local && this.#list) {
      // 한 목록에서는 아직 그리지 않은 행도 펼쳐져 있으면 보이는 행이다.
      const found = source.leafRows(key === null ? null : [key]).filter((row) => this.#view.access.allows("select", { key: row[options.rowKey], row }));
      return source.shownKeys(found.map((row) => row[options.rowKey]));
    }
    const keys = key === null ? [...this.#nodes.keys()] : this.#below(key);
    return keys.filter((name) => this.#nodes.get(name).children === 0 && this.#view.maySelect(name));
  }

  /** 상위 행의 체크박스를 눌렀다. 모두 골랐으면 풀고 아니면 모두 고른다. */
  async toggleBranch(key, source = "user") {
    const on = this.stateOf(key) !== "all";
    if (this.#options.select === "shown") {
      // 접힌 행을 고르면 무엇을 골랐는지 보이도록 펼친다.
      const pick = this.#startPick();
      const ready = !on || this.#nodes.get(key)?.open !== false || await this.expand(key, source);
      this.#picking.delete(pick);
      if (!ready || pick.dropped) {
        if (!this.#view.disposed) this.#view.commit({ quiet: true });
        return;
      }
      const keys = this.#shownLeaves(key).filter((name) => !pick.since.has(name));
      if (keys.length === 0) this.#view.say(this.#view.t("treePickNone"));
      else this.#view.select("selectKnown", [keys, on], { keys }, source);
      this.#view.commit();
      return;
    }
    await this.#pickLeaves([key], on, source);
  }

  /** 머리글의 체크박스나 «전체 선택». `keys`가 null이면 조건에 맞는 전체다. */
  async pickAll(on, { whole = false } = {}, source = "user") {
    if (this.#options.select === "shown") {
      const keys = this.#shownLeaves();
      this.#view.select("selectKnown", [keys, on], { keys }, source);
      return;
    }
    if (this.#list) whole = true;
    const roots = [...this.#nodes].filter(([, { parent }]) => parent === null || !this.#nodes.has(parent)).map(([key]) => key);
    await this.#pickLeaves(whole ? null : roots, on, source);
  }

  /** 하위 행의 키를 기다리는 선택 */
  #picking = new Set();

  /** 기다리는 사이에 사용자가 선택을 바꿨다. 나중에 한 일이 남아야 한다. */
  chosen(name, keys = []) {
    if (name === "selectKnown") return;
    for (const pick of this.#picking) {
      if (name === "toggleRow" || name === "selectRows") for (const key of keys) pick.since.add(key);
      else pick.dropped = true;
    }
  }

  #startPick() {
    const pick = { since: new Set(), dropped: false };
    this.#picking.add(pick);
    return pick;
  }

  async #pickLeaves(parentKeys, on, source) {
    const view = this.#view;
    const { rowKey } = view.options;
    let keys;
    if (this.#local) keys = view.source.leafRows(parentKeys).filter((row) => view.access.allows("select", { key: row[rowKey], row })).map((row) => row[rowKey]);
    else {
      const [name] = parentKeys ?? [""];
      if (this.#busy.has(name)) return;
      if (parentKeys?.length !== 1) this.chosen("selectAll");
      this.#busy.add(name);
      this.#paintBusy(name);
      const pick = this.#startPick();
      const earlier = [...this.#picking].filter((other) => other !== pick);
      try {
        keys = await this.#leaves({ parentKeys });
      } catch (error) {
        const code = codeOf(error);
        if (isAccessCode(code)) view.loseAccess(code, error?.requestId);
        else {
          view.say(view.t("treePickFailed"));
          view.report(code, error?.requestId);
        }
        return;
      } finally {
        this.#picking.delete(pick);
        this.#busy.delete(name);
        this.#paintBusy(name);
      }
      if (keys === null || pick.dropped) {
        if (!view.disposed) view.commit({ quiet: true });
        return;
      }
      if (parentKeys?.length === 1) this.#knownLeaves.set(name, keys.length);
      if (pick.since.size > 0) keys = keys.filter((key) => !pick.since.has(key));
      // 먼저 시작한 선택이 늦게 끝나도 이 행들은 그대로 둔다.
      for (const other of earlier) for (const key of keys) other.since.add(key);
    }
    if (keys.length === 0) {
      view.say(view.t("treePickNone"));
      view.commit();
      return;
    }
    view.select("selectKnown", [keys, on], { keys }, source);
  }

  /** 지금 화면을 얼마나 골랐는지 */
  get pageState() {
    if (this.#options.select === "shown") {
      // 접힌 행은 아직 고를 것이 보이지 않으므로 세지 않는다.
      const { leaves } = this.#visible;
      const { all, keys } = this.#selection;
      const chosen = new Set(keys);
      const count = all ? leaves.length : leaves.filter((key) => chosen.has(key)).length;
      return count === 0 ? "none" : count === leaves.length ? "all" : "some";
    }
    const states = [...this.#nodes].filter(([key]) => this.isBranch(key) || this.#view.maySelect(key))
      .map(([key]) => (this.isBranch(key) ? this.stateOf(key) : this.#view.isPicked(key) ? "all" : "none"));
    if (states.length === 0 || states.every((state) => state === "none")) return "none";
    return states.every((state) => state === "all") ? "all" : "some";
  }

  /** 돌아온 선택 가운데 어디에 있는지 모르는 행을 서버에 묻는다. */
  async locatePicked() {
    if (this.#options.select !== "all" || this.#local) return;
    const { all, keys } = this.#selection;
    const unknown = all ? [] : keys.filter((key) => this.#pathShown(key) === null && (this.#pathsOld || !this.#paths.has(key)));
    this.#pathsOld = false;
    if (unknown.length === 0) return;
    try {
      const found = await this.#leaves({ keys: unknown });
      if (found === null) return;
      // 서버가 모른다고 한 행을 다시 묻지 않는다.
      const known = new Set(found);
      const gone = unknown.filter((key) => !known.has(key));
      for (const key of gone) this.#paths.set(key, []);
      // 그 사이 지워졌거나 고를 수 없게 된 행이 건수에 남으면 화면과 파일이 어긋난다.
      if (gone.length > 0) this.#view.select("selectKnown", [gone, false], { keys: gone }, "api");
    } catch (error) {
      if (isAccessCode(codeOf(error))) this.#view.loseAccess(codeOf(error), error?.requestId);
      return;
    }
    if (this.#view.disposed) return;
    this.#view.commit({ quiet: true });
  }

  /** API에서 받은 키를 확인한다. */
  need(key) {
    if (!this.#nodes.has(key)) throw new OmgrError("ROW_KEY_INVALID");
    return key;
  }
}

/** 파일에 계층을 넣을 때의 단계. 계층이 아니면 undefined다. */
export const levelsFor = (view, rows) => (view.options.tree && view.options.tree.sort !== "flat" ? view.source.levelsOf?.(rows) : undefined);
