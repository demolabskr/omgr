// 자료 연결. 배열과 loadRows는 브라우저에서 처리하고 loadPage는 서버에 맡긴다.

import { guard, OmgrError } from "./core.js";
import { Derived } from "./derived.js";
import { arrange } from "./move-model.js";
import { offsetsOf } from "./region.js";
import { flatten, parentsOf as branchesOf } from "./tree-source.js";

/** 검색, 정렬과 서식에 쓸 수 있는 값으로 바꾼다. 읽을 수 없는 값은 빈 값이다. */
export function plain(value) {
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const pad = (part, size = 2) => String(part).padStart(size, "0");
    const day = `${pad(value.getFullYear(), 4)}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
    return `${day}T${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
  }
  return null;
}

/** 핵심 로직에 넘길 셀의 값. 여러 값을 고른 셀은 글자의 배열로 넘긴다. 추이 그림의 숫자 배열은 찾거나 견줄 값이 아니다. */
export function cellValue(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : plain(value);
}

function parentsOf(options) {
  return Object.fromEntries((options ?? []).filter((option) => option.parent).map(({ value, parent }) => [value, parent]));
}

/** 브라우저 처리에서 한 번에 넘기는 행 수 */
export const CHUNK_ROWS = 20_000;

/** 모든 행의 키가 비어 있지 않은 문자열이고 서로 다른지 본다. */
function uniqueKeys(rows, rowKey) {
  const seen = new Set();
  return rows.every((row) => {
    const key = row[rowKey];
    if (typeof key !== "string" || key === "") return false;
    const size = seen.size;
    return seen.add(key).size > size;
  });
}

/** 브라우저 처리. 전체 행은 여기서만 갖고 화면에는 서버 처리와 같은 모양으로 한 쪽씩 준다. */
export class LocalSource {
  #options;
  #LocalTable;
  #rows;
  /** 앱이 setRows로 자료를 직접 줬다. 새로 고칠 때까지 loadRows를 부르지 않는다. */
  #given = false;
  #table = null;
  /** 표에 시간대를 알렸는지 */
  #zoned = false;
  #keysValid = true;
  #loading = null;
  #version = 0;
  #lastQuery = null;
  #lastRequest = null;
  /** 행 키 → 순번. 필요할 때 만든다. */
  #places = null;
  /** 값을 고친 뒤 아직 순서를 다시 정하지 않았다. */
  #stale = false;
  /** 더했지만 다시 조회하기 전이라 표에 없는 행 */
  #added = [];
  /** 옆에 둘 행이 정해진 새 행의 자리: 키 → `{ key, side }` */
  #nears = new Map();
  /** 중첩 배열에서 읽은 부모: 키 → 부모 키 */
  #parents;
  /** 부모를 적은 값이 바뀌어 관계를 다시 정해야 한다. */
  #uprooted = false;
  /** 조건에 맞는 모든 행의 수 */
  #matched = 0;
  /** 부모를 찾지 못해 최상위에 둔 행의 수 */
  broken = 0;
  /** 표에서 자료를 고쳤는지 */
  touched = false;
  /** 자료가 바뀐 횟수. 조건이나 정렬만 바꾸면 그대로다. */
  edition = 0;

  #mask;
  /** 앱의 함수로 정한 필터와 정렬 */
  #derived;
  /** 새로 받은 자료인지. 표에서 고친 것이면 수식을 다시 계산하지 않는다. */
  #fresh = true;
  /** 표로 만들기 직전에 수식을 계산한다: `(rows, fresh) => rows` */
  compute = null;

  /** `mask(rows)`는 가린 새 행을 돌려준다. `options.rows`는 이미 가린 것이다. `failed(error)`는 앱의 함수가 던졌을 때 부른다. */
  constructor(options, LocalTable, mask = (rows) => rows, failed = () => {}) {
    this.#derived = new Derived({ columns: options.columns, filters: options.filters ?? [] }, failed);
    this.#options = options;
    this.#LocalTable = LocalTable;
    this.#mask = mask;
    this.#rows = options.rows;
    this.#parents = options.treeParents ?? new Map();
  }

  /** 앱이 준 행을 펴고 가린다. */
  #take(rows) {
    const { tree, rowKey } = this.#options;
    if (tree?.form !== "children") return this.#mask(rows);
    const flat = flatten(rows, tree.field, rowKey);
    this.#parents = flat.parents;
    return this.#mask(flat.rows);
  }

  /** 다음 조회에서 자료를 다시 읽는다. */
  invalidate() {
    // 필터와 정렬 함수가 기대는 바깥의 값이 바뀌었을 수 있다.
    if (!this.#derived.isEmpty) this.#stale = true;
    if (!this.#options.loadRows) return;
    this.#drop();
    this.#rows = null;
    this.#given = false;
    this.#fresh = true;
  }

  /** `merged`면 지금 자료에 더하거나 뺀 것이다. 이미 편 행이므로 앞서 읽은 부모를 그대로 쓴다. */
  setRows(rows, { merged = false } = {}) {
    this.#drop();
    this.#rows = merged ? this.#mask(rows) : this.#take(rows);
    this.touched ||= merged;
    this.#given = true;
    this.#fresh = true;
  }

  #drop() {
    this.#places = null;
    this.#kin = null;
    this.#stale = false;
    this.#added = [];
    this.#table?.free();
    this.#table = null;
    this.#loading = null;
  }

  /** 지금 가진 모든 행. 아직 읽지 않았으면 비어 있다. */
  get known() {
    return this.#added.length === 0 ? this.#rows ?? [] : [...this.#rows, ...this.#added];
  }

  /** 화면에 있는 묶음의 줄: 키 → 표에서의 순번. 원본 행의 뒤에 이어진다. */
  #headings = new Map();

  /** 다음 조회부터 결과에 드는 새 행 */
  get pending() {
    return this.#added;
  }

  #placeOf(key) {
    const { rowKey } = this.#options;
    this.#places ??= new Map(this.known.map((row, index) => [row[rowKey], index]));
    return this.#places.get(key);
  }

  rowOf(key) {
    const at = this.#placeOf(key);
    const own = this.#rows?.length ?? 0;
    return at < own ? this.#rows[at] : this.#added[at - own];
  }

  /** 행의 값 일부를 바꾼다. 다시 조회할 때까지 순서는 그대로다. */
  patch(list) {
    const rows = [...this.#rows ?? []];
    const added = [...this.#added];
    for (const { key, values } of list) {
      const index = this.#placeOf(key);
      if (index === undefined) continue;
      this.touched = true;
      const { tree } = this.#options;
      if (tree && tree.form !== "children" && Object.hasOwn(values, tree.field)) {
        this.#uprooted = true;
        this.#kin = null;
      }
      if (index >= rows.length) {
        added[index - rows.length] = { ...added[index - rows.length], ...values };
        continue;
      }
      rows[index] = { ...rows[index], ...values };
      const read = Object.fromEntries(Object.entries(values).map(([name, value]) => [name, cellValue(value)]));
      if (this.#table) guard(() => this.#table.patch(index, JSON.stringify(read)));
      this.#stale = true;
    }
    this.#rows = rows;
    this.#added = added;
    this.edition += 1;
  }

  /** 새 행은 다음 조회에서 `near`의 옆이나 맨 앞, 맨 뒤(`place: "last"`)에 넣는다. 정렬한 표에서는 정렬한 자리에 보인다. */
  insert(rows, near = null, place = "first") {
    this.#rows ??= [];
    const { rowKey, tree } = this.#options;
    for (const row of rows) {
      this.#nears.set(row[rowKey], near ?? { last: place === "last" });
      // 중첩 배열의 상위 행은 행의 값에 없다.
      const parent = near && tree?.form === "children" ? this.#parents.get(near.key) : undefined;
      if (parent !== undefined) this.#parents.set(row[rowKey], parent);
    }
    // 새 행을 하나씩 많이 넣을 때 앞의 것을 되풀이해 옮기지 않는다.
    for (const row of rows) this.#added.push(row);
    this.#places = null;
    this.#kin = null;
    this.touched = true;
  }

  remove(keys) {
    const gone = new Set(this.below(keys));
    this.#change(this.known.filter((row) => !gone.has(row[this.#options.rowKey])));
  }

  /** 그 행들과 모든 하위 행의 키. 계층이 아니면 받은 키 그대로다. */
  below(keys) {
    if (!this.#options.tree || !this.#table) return keys;
    const places = keys.map((key) => this.#placeOf(key)).filter((at) => at !== undefined && at < this.#rows.length);
    const found = [...this.#table.treeBelow(Uint32Array.from(places))].map((at) => this.#rows[at][this.#options.rowKey]);
    return [...new Set([...keys, ...found])];
  }

  /** 부모와 하위 행의 관계. 옮길 때만 세운다. */
  #kin = null;

  get #family() {
    if (this.#kin) return this.#kin;
    const { tree, rowKey } = this.#options;
    const rows = this.known;
    const { keys, paths, separator } = branchesOf(rows, tree, this.#parents, rowKey);
    const known = new Map(rows.map((row, at) => [paths ? paths[at] : row[rowKey], row[rowKey]]));
    const above = (path) => {
      for (let end = path.lastIndexOf(separator); end >= 0; end = path.lastIndexOf(separator, end - 1)) {
        if (known.has(path.slice(0, end))) return known.get(path.slice(0, end));
        if (end === 0) break;
      }
      return null;
    };
    const parents = new Map();
    const children = new Map([[null, []]]);
    rows.forEach((row, at) => {
      const key = row[rowKey];
      const parent = paths ? above(paths[at]) : known.has(keys[at]) ? keys[at] : null;
      parents.set(key, parent);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(key);
    });
    this.#kin = { parents, children };
    return this.#kin;
  }

  parentOf(key) {
    return this.#family.parents.get(key) ?? null;
  }

  /** 받은 순서의 직속 하위 행. null이면 최상위다. */
  childrenOf(parent) {
    return this.#family.children.get(parent) ?? [];
  }

  /** 경로로 적은 계층에서 옮긴 자리에 같은 이름이 이미 있는지 */
  clashes(keys, parent) {
    const { tree } = this.#options;
    if (tree.form !== "path") return false;
    const taken = new Set(this.known.filter((row) => !keys.includes(row[this.#options.rowKey])).map((row) => row[tree.field]));
    const next = keys.map((key) => this.#pathUnder(key, parent));
    return new Set(next).size < next.length || next.some((path) => taken.has(path));
  }

  #pathUnder(key, parent) {
    const { separator, field } = this.#options.tree;
    const own = String(this.rowOf(key)[field]);
    const name = own.slice(own.lastIndexOf(separator) + (own.includes(separator) ? separator.length : 0));
    if (parent !== null) return `${this.rowOf(parent)[field]}${separator}${name}`;
    return own.startsWith(separator) ? `${separator}${name}` : name;
  }

  /** 행을 차례로 옮긴다. 하위 행은 부모를 따라간다. 아는 행이 아니면 건너뛴다. */
  move(moves) {
    for (const move of moves) this.#moveOne(move);
  }

  #moveOne({ key, parent, place, near }) {
    const { rowKey, tree } = this.#options;
    if (!this.rowOf(key) || (parent !== null && !this.rowOf(parent))) return;
    const { form, field, separator } = tree;
    const siblings = arrange(this.childrenOf(parent), [{ key, parent, place, near }], parent);
    let rows = this.#added.length > 0 ? this.#merged() : [...this.#rows];
    if (form === "children") {
      if (parent === null) this.#parents.delete(key);
      else this.#parents.set(key, parent);
    } else if (form === "parent") {
      // 숫자로 적은 부모는 숫자로 남긴다. 숫자로 바꾸면 달라지는 키는 글자 그대로 둔다.
      const numeric = parent !== null && String(Number(parent)) === parent && rows.some((row) => typeof row[field] === "number");
      rows = rows.map((row) => (row[rowKey] === key ? { ...row, [field]: numeric ? Number(parent) : parent } : row));
    } else {
      const from = String(this.rowOf(key)[field]);
      const to = this.#pathUnder(key, parent);
      rows = rows.map((row) => {
        const path = String(row[field]);
        return path === from || path.startsWith(`${from}${separator}`) ? { ...row, [field]: `${to}${path.slice(from.length)}` } : row;
      });
    }
    const [row] = rows.splice(rows.findIndex((other) => other[rowKey] === key), 1);
    const at = siblings.indexOf(key);
    const placeOf = (name) => rows.findIndex((other) => other[rowKey] === name);
    const spot = at > 0 ? placeOf(siblings[at - 1]) + 1 : siblings.length > 1 ? placeOf(siblings[1]) : parent === null ? rows.length : placeOf(parent) + 1;
    rows.splice(spot, 0, row);
    this.#change(rows);
  }

  #change(rows) {
    this.#drop();
    this.#rows = rows;
    this.touched = true;
    // 바꾼 자료를 `loadRows`의 앞선 결과로 되돌리지 않는다.
    this.#given = true;
  }

  /** 새 행을 제자리에 넣은 모든 행 */
  #merged() {
    const { rowKey } = this.#options;
    const nears = this.#nears;
    this.#nears = new Map();
    const rows = [...this.#rows];
    for (const row of this.#added) {
      const near = nears.get(row[rowKey]) ?? {};
      if (near.key === undefined) {
        if (near.last) rows.push(row);
        else rows.unshift(row);
        continue;
      }
      const at = rows.findIndex((other) => other[rowKey] === near.key);
      rows.splice(at < 0 ? 0 : near.side === "above" ? at : at + 1, 0, row);
    }
    return rows;
  }

  /** 새로 조회하기 전에 부른다. 고친 값으로 검색과 정렬을 다시 한다. */
  renew() {
    if (this.#added.length > 0) {
      this.#change(this.#merged());
      return;
    }
    if (!this.#stale) return;
    this.#stale = false;
    if (this.#uprooted) this.#plant(this.#table);
    this.#derived.forget();
    this.#table?.forget();
    this.#version += 1;
  }

  /** 앱의 함수로 정한 필터와 정렬을 핵심 로직의 열로 바꾼 요청 */
  #read(request) {
    this.#zone(request.condition);
    return JSON.stringify(this.#derived.read(request, this.#table, this.#rows));
  }

  /** 마지막 요청. 그사이 다른 조건으로 채운 열이 있으면 다시 채운다. */
  get #asked() {
    return this.#derived.isEmpty ? this.#lastRequest : this.#read(JSON.parse(this.#lastRequest));
  }

  /** 상위 행의 키. 표를 다시 세울 때 쓴다. */
  get parents() {
    return this.#parents;
  }

  /** 검색 결과의 집계. `keys`를 주면 그 행만, `excludedKeys`를 주면 그 행을 뺀다. */
  totals(wanted) {
    if (!this.#table || !this.#lastRequest || !this.#keysValid) return null;
    return JSON.parse(guard(() => this.#table.totals(this.#asked, JSON.stringify(wanted))));
  }

  dispose() {
    this.#drop();
    this.#rows = this.#options.rows;
    this.#given = false;
  }

  #plant(table) {
    const { tree, rowKey } = this.#options;
    this.#uprooted = false;
    if (table && tree && this.#keysValid) this.broken = guard(() => table.setTree(JSON.stringify(branchesOf(this.#rows, tree, this.#parents, rowKey))));
  }

  async #ready(context) {
    if (this.#table) return;
    if (this.#options.loadRows && !this.#given) {
      const loading = this.#options.loadRows(context);
      this.#loading = loading;
      const rows = await loading;
      if (context.signal.aborted || this.#loading !== loading) return;
      if (!Array.isArray(rows)) throw new OmgrError("RESPONSE_INVALID");
      this.#rows = this.#take(rows);
      this.#fresh = true;
    }
    this.#build();
  }

  /** 전체를 문자열 하나로 만들면 큰 자료에서 문자열 길이 한도를 넘으므로 나눠 넘긴다. */
  #build() {
    const { columns, rowKey } = this.#options;
    if (!this.#rows.every((row) => typeof row === "object" && row !== null)) throw new OmgrError("RESPONSE_INVALID");
    if (this.compute) this.#rows = this.compute(this.#rows, this.#fresh);
    this.#fresh = false;
    const rows = this.#rows;
    this.#keysValid = uniqueKeys(rows, rowKey);
    // 필터를 바꿀 권한이 없는 열도 개발자가 정한 처음 값으로는 거른다. 바꾸는 일은 핵심 로직이 막는다.
    const fields = columns.map(({ key, type, searchable, filterable, sortable, options, permissions, locked }) =>
      ({ key, type, searchable, filterable: filterable || permissions?.filter === false, sortable: sortable || Boolean(locked?.sort), parents: parentsOf(options) }));
    const extra = this.#derived.fields;
    fields.push(...extra);
    const table = guard(() => new this.#LocalTable(JSON.stringify(fields), rows.length));
    try {
      for (let from = 0; from < rows.length; from += CHUNK_ROWS) {
        const part = rows.slice(from, from + CHUNK_ROWS);
        // 키가 잘못된 자료도 보여 줄 수는 있도록 순번으로 구분한다.
        const names = this.#keysValid
          ? part.map((row) => row[rowKey])
          : part.map((_, index) => String(from + index).padStart(10, "0"));
        const values = [...columns.map(({ key }) => part.map((row) => cellValue(row[key]))), ...extra.map(() => part.map(() => null))];
        guard(() => table.append(JSON.stringify(names), JSON.stringify(values)));
      }
      table.finish();
      this.#plant(table);
    } catch (error) {
      table.free();
      throw error;
    }
    this.#table = table;
    this.#zoned = false;
    this.#derived.forget();
    this.#version += 1;
    this.edition += 1;
  }

  /** 날짜 조건을 처음 쓸 때 화면의 시간대를 알린다. 시간대가 적힌 일시를 화면에 보이는 날짜로 거른다. */
  #zone(condition) {
    if (!condition || this.#zoned || !this.#options.columns.some(({ type }) => type === "date")) return;
    this.#zoned = true;
    guard(() => this.#table.setCalendar(JSON.stringify({ offsets: offsetsOf(this.#options.region?.timeZone) })));
  }

  async loadPage(request, context) {
    await this.#ready(context);
    if (context.signal.aborted) return null;
    this.#zone(request.condition);
    const { page, pageSize, search, filters, condition, sort, pinnedKeys = [] } = request;
    const tree = this.#keysValid ? request.tree : undefined;
    const query = JSON.stringify({ search, filters, condition, sort, tree });
    if (query !== this.#lastQuery) {
      this.#lastQuery = query;
      this.#version += 1;
      // 묶음의 순번은 조건과 정렬에 따라 달라진다.
      this.#headings.clear();
    }
    this.#lastRequest = JSON.stringify({ ...request, tree });
    const asked = this.#asked;
    const result = JSON.parse(guard(() => (tree ? this.#table.treePage(asked) : this.#table.page(asked))));
    this.#matched = result.matched ?? result.total;
    const pinned = pinnedKeys.length === 0 || !this.#keysValid ? []
      : tree ? JSON.parse(guard(() => this.#table.treeFind(this.#asked, JSON.stringify(pinnedKeys)))).map(([, place, index]) => [place, index])
      : JSON.parse(guard(() => this.#table.find(this.#asked, JSON.stringify(pinnedKeys))));
    const { rowKey } = this.#options;
    const rows = result.rows.map((index, at) => {
      if (index < this.#rows.length) return this.#rows[index];
      const { key } = result.nodes[at].group;
      this.#headings.set(key, index);
      return { [rowKey]: key };
    });
    result.above?.forEach(([index, { group }]) => this.#headings.set(group.key, index));
    return {
      pinned: pinned.map(([, index]) => this.#rows[index]),
      pinnedAt: pinned.map(([place]) => place),
      rows,
      total: result.total,
      page,
      pageSize,
      resultId: `local-${this.#version}`,
      keysValid: this.#keysValid,
      ...(tree ? {
        nodes: result.nodes, ...(result.above ? { above: result.above.map(([, node]) => node) } : {}), matched: result.matched, broken: this.broken,
        ...(tree.page === "rows" ? {} : { roots: result.nodes.filter(({ parent }) => parent === null).length }),
      } : {}),
    };
  }

  /** 피벗의 집계. 표의 마지막 조회는 바꾸지 않는다. */
  async pivot({ query, plan }, context) {
    await this.#ready(context);
    if (context.signal.aborted) return null;
    return JSON.parse(guard(() => this.#table.pivot(this.#read(query), JSON.stringify(plan))));
  }

  /** 피벗의 한 자리에 든 원본 행 */
  async pivotRows({ query, plan, spot }, context) {
    await this.#ready(context);
    if (context.signal.aborted) return [];
    return JSON.parse(guard(() => this.#table.pivotRows(this.#read(query), JSON.stringify(plan), JSON.stringify(spot)))).map((index) => this.#rows[index]);
  }

  /** 값을 고친 뒤 그 행들의 소계. 순서는 그대로다. */
  renode(keys) {
    if (!this.#table || !this.#lastRequest || !JSON.parse(this.#lastRequest).tree) return null;
    const at = (key) => this.#headings.get(key) ?? this.#placeOf(key);
    const known = keys.filter((key) => this.#headings.has(key) || this.#placeOf(key) < this.#rows.length);
    const places = Uint32Array.from(known.map(at));
    return { keys: known, nodes: JSON.parse(guard(() => this.#table.treeNodes(this.#asked, places))) };
  }

  /** 그 행들 아래의 맨 아래 행. `keys`가 null이면 결과 전체다. */
  leafRows(keys) {
    return JSON.parse(guard(() => this.#table.treeLeaves(this.#asked, JSON.stringify(keys)))).map((index) => this.#rows[index]);
  }

  /** 그 가운데 펼쳐져 있어 보이는 행 */
  shownKeys(keys) {
    const found = JSON.parse(guard(() => this.#table.treeFind(this.#asked, JSON.stringify(keys))));
    return found.filter(([, place]) => place !== null).map(([key]) => key);
  }

  /** `shown`의 행마다 그 아래에서 고른 수 */
  picked(keys, shown) {
    if (!this.#table || !this.#lastRequest) return shown.map(() => 0);
    const places = Uint32Array.from(shown.map((key) => this.#headings.get(key) ?? this.#placeOf(key) ?? 0xffffffff));
    return [...guard(() => this.#table.treePicked(this.#asked, JSON.stringify(keys), places))];
  }

  /** 한도 안에서 펼칠 행 */
  openWithin(key, levels, limit) {
    return JSON.parse(guard(() => this.#table.treeOpen(this.#asked, key ?? undefined, levels ?? undefined, limit ?? undefined)));
  }

  /** 행마다의 단계. 목록에 없는 상위 행은 건너뛴다. */
  levelsOf(rows) {
    const places = rows.map((row) => this.#placeOf(row[this.#options.rowKey]) ?? 0);
    return [...this.#table.treeLevels(Uint32Array.from(places))];
  }

  /** 검색 결과 전체를 기준으로 한 서식 판정 가운데 그 쪽의 것. 자료를 바꾸는 중이면 null이다. */
  marks(key, test, page, pageSize) {
    if (!this.#table || !this.#lastRequest) return null;
    const request = JSON.stringify({ ...JSON.parse(this.#asked), page, pageSize });
    return JSON.parse(guard(() => this.#table.formatMarks(request, key, test)));
  }

  /** 검색 결과의 모든 행. 요약 행에 쓴다. */
  resultRows(total) {
    if (!this.#table || !this.#lastRequest || total === 0) return [];
    const request = JSON.stringify({ ...JSON.parse(this.#asked), page: 1, pageSize: Math.max(this.#matched, 1) });
    return JSON.parse(guard(() => this.#table.page(request))).rows.map((index) => this.#rows[index]);
  }

  /** 지금 자료의 식별자. 조건이나 자료가 바뀌면 달라진다. */
  get resultId() {
    return `local-${this.#version}`;
  }

  /** 조건과 관계없이 지금 가진 모든 행. 가져온 값과 견주는 데 쓴다. */
  async everyRow(context) {
    let waited = null;
    // 표의 조회가 먼저 읽고 있으면 그것을 기다린다. 겹쳐 읽으면 서로 버리게 된다.
    while (!this.#table) {
      if (this.#loading && this.#loading !== waited) {
        waited = this.#loading;
        await Promise.resolve(waited).catch(() => {});
      } else await this.#ready(context);
      if (context.signal.aborted) throw new DOMException("cancelled", "AbortError");
    }
    return this.known;
  }

  /** 조회에 더할 계층의 조건 */
  get #plan() {
    const { tree } = this.#options;
    if (!tree || !this.#keysValid) return {};
    const { match, sort, maxDepth } = tree;
    return { tree: { match, sort, maxDepth } };
  }

  /** 내보낼 행. 순서는 언제나 표의 정렬을 따른다. */
  exportRows({ query, keys, excludedKeys }) {
    if (!this.#table || !this.#keysValid) throw new OmgrError("EXPORT_SCOPE_CHANGED");
    // 직접 고른 행은 경로로 더한 행이어도 넣는다. 화면에서 고른 수와 파일의 행 수가 같아야 한다.
    const request = this.#read({ ...query, ...this.#plan, whole: Boolean(keys), page: 1, pageSize: Math.max(this.#rows.length, 1) });
    const rows = [...this.#added, ...JSON.parse(guard(() => this.#table.page(request))).rows.map((index) => this.#rows[index])];
    const { rowKey } = this.#options;
    if (keys) {
      const wanted = new Set(keys);
      return rows.filter((row) => wanted.has(row[rowKey]));
    }
    const excluded = new Set(excludedKeys);
    return excluded.size === 0 ? rows : rows.filter((row) => !excluded.has(row[rowKey]));
  }

  async verifySelection({ keys, query }) {
    return JSON.parse(guard(() => this.#table.keep(this.#read({ ...query, ...this.#plan }), JSON.stringify(keys))));
  }
}

const same = (one, other) => JSON.stringify(one ?? null) === JSON.stringify(other ?? null);

/** 서버 처리. 받은 행을 가린 뒤에만 화면과 저장소로 넘긴다. */
export class ServerSource {
  #load;
  #mask;
  #cache;
  #sign;
  #storable;

  /**
   * `mask(response)`는 행을 가린 응답을, `cache`는 RowCache나 null이다. `sign`은 가리는 규칙을 견줄 값이고
   * `storable(response)`는 규칙이 있는 열의 원문이 응답에 없는지 본다.
   */
  constructor({ loadPage, verifySelection }, { mask, cache = null, sign = null, storable = () => true }) {
    this.#load = loadPage;
    this.#mask = mask;
    this.#cache = cache;
    this.#sign = sign;
    this.#storable = storable;
    this.verifySelection = verifySelection;
  }

  invalidate() {}

  dispose() {}

  async loadPage(request, context) {
    if (!this.#cache) return this.#mask(await this.#load(request, context));
    const { requestId, ...query } = request;
    const name = JSON.stringify([this.#sign, query]);
    const kept = await this.#cache.read(name);
    if (context.signal.aborted) return null;
    let response = await this.#load(kept ? { ...request, cached: { resultId: kept.resultId } } : request, context);
    if (context.signal.aborted) return null;
    if (response?.unchanged === true && kept) {
      const { columns, permissions, masked = kept.masked, access = kept.access, resultId = kept.resultId } = response;
      // 하나라도 보관할 때와 다르면 보관한 행을 보여도 되는지 알 수 없다.
      if (resultId === kept.resultId && same(columns, kept.columns) && same(permissions, kept.permissions) && same(masked, kept.masked)) {
        // 가린 뒤에 보관한 것이다. 앱의 함수로 두 번 가리면 다른 글자가 될 수 있다.
        return { ...kept, access };
      }
      this.#cache.clear();
      response = await this.#load(request, context);
      if (context.signal.aborted) return null;
    }
    const covered = this.#mask(response);
    if (Array.isArray(covered?.rows) && covered.unchanged !== true && this.#storable(covered)) this.#cache.write(name, covered);
    return covered;
  }
}

export class RequestError extends Error {
  constructor(code, requestId = null, { columns, permissions } = {}) {
    super(code);
    this.code = code;
    this.requestId = requestId;
    this.columns = columns;
    this.permissions = permissions;
  }
}

const STATUS_CODE = { 401: "SESSION_EXPIRED", 403: "ACCESS_DENIED" };

export async function requestJson(url, init) {
  const response = await fetch(url, init);
  if (!response.ok) {
    const problem = await response.json().catch(() => null);
    throw new RequestError(problem?.code ?? STATUS_CODE[response.status] ?? "SERVER_ERROR", problem?.requestId, problem ?? undefined);
  }
  try {
    return await response.json();
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new RequestError("RESPONSE_INVALID");
  }
}

/** `loadRows`에 넣을 함수. 배열이나 `{ rows: [...] }` 형식의 JSON을 읽는다. */
export function fromJson(url, { headers } = {}) {
  return async ({ signal }) => {
    const body = await requestJson(url, { headers, signal });
    return Array.isArray(body) ? body : body?.rows;
  };
}

/** `loadPage`에 넣을 함수. 조회 요청을 JSON으로 보내고 같은 형식의 응답을 받는다. */
export function fromRest(url, { headers } = {}) {
  return (request, { signal }) =>
    requestJson(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(request),
      cache: "no-store",
      signal,
    });
}
