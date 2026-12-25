// 계층 자료의 준비. 중첩 배열을 펴고, 서버가 조금씩 준 하위 행을 하나의 목록으로 합친다.

import { codeOf, isAccessCode, OmgrError } from "./core.js";

/** 하위 행을 함께 요청하는 수 */
const TOGETHER = 6;

/** 중첩 배열을 펴고 부모의 키를 따로 적는다. 하위 배열은 행에 남기지 않는다. */
export function flatten(rows, field, rowKey) {
  const flat = [];
  const parents = new Map();
  // 같은 객체가 여러 자리에 있어도 한 번만 넣는다. 자기를 품은 자료에서도 멈춘다.
  const seen = new Set();
  const waiting = rows.map((row) => [row, null]).reverse();
  while (waiting.length > 0) {
    const [row, parent] = waiting.pop();
    if (typeof row !== "object" || row === null) throw new OmgrError("RESPONSE_INVALID");
    if (seen.has(row)) continue;
    seen.add(row);
    const { [field]: children, ...own } = row;
    flat.push(own);
    if (parent !== null) parents.set(own[rowKey], parent);
    if (Array.isArray(children)) for (const child of [...children].reverse()) waiting.push([child, own[rowKey]]);
  }
  return { rows: flat, parents };
}

const keyText = (value) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : null);

/** 핵심 로직에 넘길 부모의 표기 */
export function parentsOf(rows, { form, field, separator }, parents, rowKey) {
  if (form === "path") return { paths: rows.map((row) => keyText(row[field]) ?? ""), separator };
  return { keys: rows.map((row) => (form === "parent" ? keyText(row[field]) : parents.get(row[rowKey]) ?? null)) };
}

/** 행별 판정과 가린 열을 합친다. */
function join(into, given) {
  if (given.access) into.access = { ...into.access, ...given.access };
  if (given.masked === undefined) return;
  if (into.masked === undefined || (Array.isArray(into.masked) && Array.isArray(given.masked))) {
    into.masked = Array.isArray(given.masked) ? [...new Set([...(into.masked ?? []), ...given.masked])] : { ...given.masked };
    return;
  }
  const spread = ({ masked, rows = [] }, rowKey) => (Array.isArray(masked) ? Object.fromEntries(rows.map((row) => [row[rowKey], masked])) : masked);
  into.masked = { ...spread(into, given.rowKey), ...spread(given, given.rowKey) };
}

const sameAccess = (one, other) => ["columns", "permissions"].every((name) =>
  other[name] === undefined || other[name] === null || JSON.stringify(other[name]) === JSON.stringify(one[name] ?? other[name]));

/** 받는 사이에 권한이나 조건이 바뀌어 처음부터 다시 받아야 한다. */
const RESTART = Symbol("restart");

/**
 * 최상위 행은 `loadPage`로, 하위 행은 `loadChildren`으로 받아 펼친 순서대로 편다.
 * 화면은 브라우저 처리와 같은 모양(`rows`와 `nodes`)만 받는다.
 */
export class RemoteTree {
  #options;
  #mask;
  #roots = null;
  /** 부모 키 → { total, rows, nodes }. 받지 않은 자리는 비어 있다. */
  #branches = new Map();
  #sign = null;
  #query = null;
  #controller = new AbortController();
  /** 진행 중인 요청: 이름 → 약속 */
  #asking = new Map();
  /** 받지 못한 부모 키 → 오류 코드 */
  failed = new Map();
  /** 한도를 넘겨도 받기로 한 부모 */
  #granted = new Set();
  #budget;
  /** 하위 행 키 → 부모 키 */
  #parents = new Map();
  #version = 0;

  constructor(options, { mask }) {
    this.#options = options;
    this.#mask = mask;
    this.#budget = options.tree.expandLimit ?? Infinity;
    this.verifySelection = options.verifySelection;
  }

  get resultId() {
    return `tree-${this.#version}`;
  }

  /** 다음 조회에서 모두 다시 받는다. */
  invalidate() {
    this.#forget();
  }

  dispose() {
    this.#forget();
  }

  /** 받은 것을 버릴 때마다 는다. */
  generation = 0;

  #forget() {
    this.generation += 1;
    this.#dirty = false;
    this.#controller.abort();
    this.#controller = new AbortController();
    if (this.#sign !== null) {
      this.#wanted = new Map([...this.#branches].map(([key, { rows }]) => [key, rows.reduce((count) => count + 1, 0)]));
      this.#before = this.#sign;
    }
    this.#asking.clear();
    this.#branches.clear();
    this.failed.clear();
    this.#granted.clear();
    this.#parents.clear();
    this.#roots = null;
    this.#sign = null;
    this.#budget = this.#options.tree.expandLimit ?? Infinity;
  }

  /** 표에 새 행이 생겨 받아 둔 하위 행이 옛것이다. */
  #dirty = false;

  insert() {
    this.#dirty = true;
  }

  /** 옮긴 뒤에는 두 부모의 하위 행과 개수가 모두 옛것이다. */
  move() {
    this.#dirty = true;
  }

  parentOf(key) {
    return this.#parents.get(key) ?? null;
  }

  /** 저장했거나 실시간으로 받은 값을 받아 둔 행에도 적는다. 접었다 펼쳐도 앞선 값으로 돌아가지 않는다. */
  patch(list) {
    for (const { key, values } of list) {
      const part = this.#parents.has(key) ? this.#branches.get(this.#parents.get(key)) : this.#roots;
      const at = part ? part.rows.findIndex((row) => row && this.#keyOf(row) === key) : -1;
      if (at >= 0) part.rows[at] = { ...part.rows[at], ...values };
    }
  }

  #keyOf(row) {
    const key = row?.[this.#options.rowKey];
    if (typeof key !== "string" || key === "") throw new OmgrError("ROW_KEY_INVALID");
    return key;
  }

  /** 함께 받은 하위 행을 부모마다 나눠 넣고 최상위 행만 돌려준다. */
  #plant(rows, nodes, under = null) {
    const own = { rows: [], nodes: [] };
    const nested = new Map();
    rows.forEach((row, at) => {
      const node = typeof nodes?.[at] === "object" && nodes[at] !== null ? nodes[at] : {};
      const parent = typeof node.parent === "string" ? node.parent : under;
      const key = this.#keyOf(row);
      if (parent !== null) this.#parents.set(key, parent);
      if (parent === under) {
        own.rows.push(row);
        own.nodes.push(node);
        return;
      }
      if (!nested.has(parent)) nested.set(parent, { rows: [], nodes: [] });
      nested.get(parent).rows.push(row);
      nested.get(parent).nodes.push(node);
    });
    const counts = new Map(rows.map((row, at) => [this.#keyOf(row), nodes?.[at]?.children]));
    for (const [parent, part] of nested) {
      if (!this.#branches.has(parent)) this.#branches.set(parent, { total: counts.get(parent) ?? part.rows.length, ...part });
    }
    return own;
  }

  /** `request.tree`는 화면 계층이 만든다. `reuse`면 받은 것을 그대로 쓰고 없는 것만 받는다. */
  async loadPage(request, context) {
    const { reuse = false, ...tree } = request.tree;
    const { requestId, page, pageSize, pinnedKeys, tree: _, ...query } = request;
    const sign = JSON.stringify([query, tree.match, tree.sort]);
    if (sign !== this.#sign || reuse === false || this.#dirty) {
      this.#forget();
      this.#sign = sign;
      // 앞서 이어 받은 만큼은 다시 받아야 보던 자리가 남는다.
      if (sign !== this.#before) this.#wanted.clear();
      this.#budget = Math.max(this.#budget, [...this.#wanted.values()].reduce((sum, count) => sum + count, 0));
    }
    this.#query = query;
    for (let turn = 0; ; turn += 1) {
      try {
        return await this.#compose({ requestId, page, pageSize, pinnedKeys, ...query }, tree, context, reuse === true);
      } catch (error) {
        if (error !== RESTART) throw error;
        if (turn > 0) throw new OmgrError("RESPONSE_INVALID");
        this.#forget();
        this.#sign = sign;
      }
    }
  }

  /** 다시 조회할 때 부모마다 받아야 할 수와, 그 수를 센 조건 */
  #wanted = new Map();
  #before = null;

  async #compose(request, tree, context, reuse) {
    const { load, page: by } = this.#options.tree;
    const name = JSON.stringify([request.page, request.pageSize]);
    if (!reuse || this.#roots?.name !== name) {
      const depth = load === "all" ? null : load === "expand" ? 1 : load;
      const asked = { ...request, tree: { page: by, depth, match: tree.match, sort: tree.sort } };
      const response = this.#mask(await this.#options.loadPage(asked, context));
      if (context.signal.aborted) return null;
      if (!Array.isArray(response?.rows)) throw new OmgrError("RESPONSE_INVALID");
      this.#roots = { name, response, ...this.#plant(response.rows, response.nodes) };
      this.#version += 1;
    }
    const roots = this.#roots;
    const shown = await this.#walk(roots, tree, context);
    if (context.signal.aborted) return null;
    if (roots !== this.#roots) throw RESTART;
    const { rows, nodes, columns, permissions, access, masked, ...rest } = roots.response;
    const answer = { ...rest, columns, permissions, access, masked, rows: roots.response.rows };
    for (const { given } of this.#branches.values()) if (given) join(answer, { ...given, rowKey: this.#options.rowKey });
    return { ...answer, ...shown, roots: roots.rows.length, resultId: `${rest.resultId}#${JSON.stringify([tree.open, tree.childPages])}` };
  }

  /** 펼친 순서대로 편다. 아직 받지 않은 하위 행은 단계마다 함께 받는다. */
  async #walk(roots, tree, context) {
    let stopped = false;
    for (;;) {
      const missing = [];
      const rows = [];
      const nodes = [];
      stopped = false;
      const waiting = [];
      const push = (part, parent, depth, from, of) => {
        for (let at = part.rows.length - 1; at >= 0; at -= 1) waiting.push({ row: part.rows[at], node: part.nodes[at], parent, depth, at: from + at, of });
      };
      push(roots, null, 0, 0, roots.rows.length);
      while (waiting.length > 0) {
        const { row, node, parent, depth, at, of } = waiting.pop();
        const key = this.#keyOf(row);
        const branch = this.#branches.get(key);
        const children = branch?.total ?? (Number.isSafeInteger(node.children) ? node.children : null);
        const { maxDepth } = this.#options.tree;
        const openable = children !== 0 && (maxDepth === null || depth + 1 < maxDepth);
        const asked = openable && (tree.open.depth === null || depth < tree.open.depth) !== tree.open.except.includes(key);
        const part = asked ? this.#part(key, branch, tree) : null;
        const need = this.#need(children);
        let open = openable ? false : null;
        if (asked && part) open = true;
        else if (asked && !this.failed.has(key)) {
          if (this.#granted.has(key) || this.#budget >= need) missing.push({ key, children, need, page: this.#pageOf(key, branch, tree) });
          else stopped = true;
        }
        rows.push(row);
        nodes.push({
          parent, depth, children, leaves: node.leaves, open, matched: node.matched !== false, at, of, rollup: node.rollup,
          ...(open ? { page: part.page, more: part.more } : {}),
        });
        if (open) push(part, key, depth + 1, part.from, branch.total);
      }
      if (missing.length === 0) return { rows, nodes, stopped };
      const generation = this.#controller;
      for (let at = 0; at < missing.length; at += TOGETHER) {
        await Promise.all(missing.slice(at, at + TOGETHER).map(({ key, children, need, page }) => {
          // 앞의 요청이 한도를 다 맡았으면 그 답을 보고 다시 정한다.
          if (this.#budget < need && !this.#granted.has(key)) return null;
          return this.prime(key, page, { children });
        }));
        if (context.signal.aborted) return null;
        if (generation !== this.#controller) throw RESTART;
      }
    }
  }

  /** 저절로 펼치려면 남아 있어야 할 한도. 쪽은 나눠 받지 않는다. */
  #need(children) {
    const { page, childPageSize: size } = this.#options.tree;
    return page === "children" ? Math.min(children ?? size, size) : 1;
  }

  /** 볼 쪽. 자료가 줄었으면 마지막 쪽이다. */
  #pageOf(key, branch, { childPages = {} }) {
    const page = childPages[key] ?? 1;
    return branch ? Math.min(page, Math.max(Math.ceil(branch.total / this.#options.tree.childPageSize), 1)) : page;
  }

  /** 지금 보일 하위 행의 구간. 받지 않았으면 null이다. */
  #part(key, branch, tree) {
    if (!branch) return null;
    const { page, childPageSize: size } = this.#options.tree;
    if (page !== "children") return branch.rows.length === 0 && branch.total > 0 ? null : { ...branch, from: 0, more: Math.max(branch.total - branch.rows.length, 0) };
    const number = this.#pageOf(key, branch, tree);
    const from = (number - 1) * size;
    const end = Math.min(from + size, branch.total);
    for (let at = from; at < end; at += 1) if (branch.rows[at] === undefined) return null;
    return { rows: branch.rows.slice(from, end), nodes: branch.nodes.slice(from, end), from, page: branch.total > size ? number : undefined };
  }

  /** 받지 않은 하위 행을 `limit`건까지 받아 둔다. 실패하면 까닭을 적는다. 이어 받으려면 `more`를 준다. */
  async prime(key, page = 1, { more = false, children = null, limit = Infinity } = {}) {
    const { childPageSize: size, page: by } = this.#options.tree;
    const branch = this.#branches.get(key);
    const paged = by === "children";
    const offset = paged ? (page - 1) * size : more ? branch?.rows.length ?? 0 : 0;
    if (!more && branch && this.#part(key, branch, { childPages: { [key]: page } })) return;
    const name = `${key} ${offset}`;
    let asking = this.#asking.get(name);
    if (!asking) {
      const most = paged ? size : Math.min(Math.max(size, more ? 0 : this.#wanted.get(key) ?? 0), limit);
      const known = children ?? branch?.total ?? null;
      const wanted = known === null ? most : Math.max(Math.min(most, known - offset), 1);
      const allowed = more || this.#granted.has(key) || paged ? wanted : Math.min(wanted, Math.max(this.#budget, 1));
      asking = this.#ask(key, offset, allowed).finally(() => { if (this.#asking.get(name) === asking) this.#asking.delete(name); });
      this.#asking.set(name, asking);
    }
    await asking;
  }

  async #ask(parentKey, offset, limit) {
    const { signal } = this.#controller;
    const { loadChildren, load, match, sort } = this.#options.tree;
    const reserved = Number.isFinite(this.#budget) ? limit : 0;
    this.#budget -= reserved;
    this.failed.delete(parentKey);
    try {
      const depth = load === "all" ? null : 1;
      const answer = this.#mask(await loadChildren({ parentKey, offset, limit, depth, query: this.#query, match, sort }, { signal }));
      if (signal.aborted) return;
      if (!Array.isArray(answer?.rows)) throw new OmgrError("RESPONSE_INVALID");
      if (this.#roots && !sameAccess(this.#roots.response, answer)) {
        // 볼 수 있는 열이 달라졌다. 앞서 받은 행도 믿을 수 없다.
        this.#forget();
        return;
      }
      const { rows, nodes } = this.#plant(answer.rows, answer.nodes, parentKey);
      if (reserved > 0) this.#budget += Math.max(reserved - rows.length, 0);
      const branch = this.#branches.get(parentKey) ?? { total: 0, rows: [], nodes: [] };
      rows.forEach((row, at) => {
        branch.rows[offset + at] = row;
        branch.nodes[offset + at] = nodes[at];
      });
      const total = Number.isSafeInteger(answer.total) ? answer.total : branch.rows.length;
      // 있다고 한 행을 주지 않았으면 준 것까지만 있는 것으로 본다. 같은 자리를 되풀이해 묻지 않는다.
      const due = Math.min(limit, total - offset);
      const short = rows.length < due && (rows.length === 0 || this.#options.tree.page === "children");
      branch.total = short ? offset + rows.length : total;
      if (branch.rows.length > branch.total) branch.rows.length = branch.total;
      const { access, masked } = answer;
      if (access || masked) {
        const given = { ...branch.given, rows };
        join(given, { access, masked, rows, rowKey: this.#options.rowKey });
        branch.given = given;
      }
      this.#branches.set(parentKey, branch);
    } catch (error) {
      if (signal.aborted) return;
      this.#budget += reserved;
      const code = codeOf(error);
      if (isAccessCode(code)) throw error;
      this.failed.set(parentKey, code);
    }
  }

  /** 한도 때문에 접어 둔 행을 사용자가 직접 펼쳤다. 키가 없으면 한도만큼 더 받는다. */
  grant(key = null) {
    if (key !== null) this.#granted.add(key);
    else this.#budget = Math.max(this.#budget, 0) + (this.#options.tree.expandLimit ?? Infinity);
  }

  /** 받은 하위 행의 키 */
  childrenOf(key) {
    return (this.#branches.get(key)?.rows ?? []).filter(Boolean).map((row) => this.#keyOf(row));
  }

  /** 받은 하위 행 가운데 더 펼칠 것이 있을 수 있는 행의 키 */
  branchesOf(key) {
    const { rows = [], nodes = [] } = this.#branches.get(key) ?? {};
    return rows.map((row, at) => (nodes[at].children === 0 ? null : this.#keyOf(row))).filter((name) => typeof name === "string");
  }

  /** 상위 행의 키. 가까운 것부터다. 모르면 null이다. */
  pathOf(key) {
    if (!this.#parents.has(key)) return this.#roots?.rows.some((row) => this.#keyOf(row) === key) ? [] : null;
    const path = [];
    for (let parent = this.#parents.get(key); parent !== undefined && !path.includes(parent); parent = this.#parents.get(parent)) path.push(parent);
    return path;
  }
}
