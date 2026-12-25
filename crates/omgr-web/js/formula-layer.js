// 수식의 계산과 표를 잇는다. 엔진에는 확정된 값만 두고, 저장하지 않은 변경은 넣어 본 결과를 화면에 겹친다.
// 확정된 결과는 원본 행에 적어 정렬, 필터, 합계, 복사와 내보내기가 다른 값처럼 쓴다.

import { isHeadingKey } from "./group-text.js";
import { engineCode, guard, OmgrError } from "./core.js";
import { LINK } from "./formula-links.js";
import { plain } from "./sources.js";
import { VERSION } from "./version.js";

/** 다시 계산하면 나을 수 있어 저장하지 않는 오류 */
const STOPPED = new Set(["#TIMEOUT!", "#LIMIT!"]);
const MISSING = "#N/A";
/** 배정밀도로 정확히 담을 수 있는 유효 숫자 */
const DIGITS = 15;
const CODES = {
  "#DIV/0!": "divide", "#VALUE!": "value", "#REF!": "reference", "#NAME?": "name", "#NUM!": "number",
  "#N/A": "missing", "#CIRC!": "circular", "#PERMISSION!": "permission", "#TIMEOUT!": "timeout", "#LIMIT!": "limit",
};

let api = null;

/** 수식을 쓰는 표가 처음 조회할 때만 내려받는다. */
function loadEngine() {
  api ??= import("./wasm/omgr_formula_web.js").then(async (module) => {
    await module.default();
    return module;
  }).catch((error) => {
    api = null;
    throw new OmgrError(engineCode(error), null, { cause: error });
  });
  return api;
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const same = (one, other) => JSON.stringify(one ?? null) === JSON.stringify(other ?? null);

/** 저장된 식 하나. 글자만 적은 것도 받는다. */
function entryOf(value) {
  if (typeof value === "string") return value.trim().startsWith("=") ? { text: value } : null;
  return isObject(value) && typeof value.text === "string" ? value : null;
}

const sameEntry = (one, other) => one?.text === other?.text && same(one?.refs, other?.refs);

function put(map, key, name, value) {
  if (!map.has(key)) map.set(key, new Map());
  map.get(key).set(name, value);
}

/** 엔진의 값을 행에 적을 값으로 바꾼다. 십진수의 유효 숫자가 배정밀도보다 많으면 정밀도를 잃는다. */
function readValue(value) {
  if (!isObject(value)) return { value };
  if (typeof value.error === "string") return { value: value.error, error: value.error };
  const text = value.decimal;
  return { value: Number(text), rough: text.replace(/^-?0*\.?0*/, "").replace(".", "").length > DIGITS && String(Number(text)) !== text };
}

export class FormulaLayer {
  #view;
  #engine = null;
  #sheet = null;
  /** 엔진에 넣은 행과 그 행의 식 */
  #rows = new Map();
  /** 모든 행을 받아 전체 열을 계산할 수 있는지 */
  #complete = false;
  /** 확정된 결과의 오류와 정밀도 표시: 키 → 열 → { error, rough } */
  #notes = new Map();
  /** 다시 계산해야 하는 확정된 셀: 키 → 열 */
  #late = new Map();
  /** 저장하지 않은 변경을 넣어 본 결과. null이면 다시 계산한다. */
  #over = null;
  /** 수동 계산에서 끝까지 계산하기로 한 변경 */
  #asked = null;
  /** 수동 계산에서 마지막으로 보인 결과. 다시 계산할 때까지 둔다. */
  #last = new Map();
  #changes = "[]";
  /** 마지막으로 화면에 그린 겹침 */
  #painted = new Map();
  #placed = null;
  /** 행의 번호(0부터) */
  #slots = new Map();
  #denied = "";
  /** 읽을 수 없는 계산 열: 열 → 오류 */
  #broken = new Map();
  /** 연결한 표: 이름 → { link, stop } */
  #joined = new Map();

  constructor(view) {
    this.#view = view;
  }

  get #option() {
    return this.#view.options.formulas;
  }

  /** 식을 저장하는 행의 칸 */
  get field() {
    return this.#option.field;
  }

  get ready() {
    return this.#sheet !== null;
  }

  get manual() {
    return this.#option.mode === "manual";
  }

  /** 엔진을 내려받는다. */
  async open() {
    this.#engine ??= await loadEngine();
  }

  dispose() {
    this.#sheet?.free();
    this.#sheet = null;
    this.#rows.clear();
  }

  /** 권한을 잃었다. 계산한 값도 남기지 않는다. */
  forget() {
    this.dispose();
    for (const kept of [this.#notes, this.#late, this.#painted, this.#last]) kept.clear();
    this.#over = null;
    this.#denied = "";
    this.#placed = null;
  }

  #call(name, ...args) {
    return guard(() => this.#sheet[name](...args));
  }

  #ask(name, ...args) {
    return JSON.parse(this.#call(name, ...args));
  }

  // ── 자료 ─────────────────────────────────────────────────────

  #columnsNow() {
    const { columns: { visible }, options } = this.#view;
    const rest = options.columns.map(({ key }) => key).filter((key) => !visible.includes(key));
    return [...visible, ...rest].map((key) => this.#view.columnsByKey.get(key)).map(({ key, title, numeric, formula }) => ({ key, title, ...(numeric ?? {}), ...(formula === null ? {} : { formula }) }));
  }

  get #inputs() {
    return this.#view.options.columns.filter(({ formula }) => formula === null).map(({ key }) => key);
  }

  #begin() {
    const { strict, coerce, extend, rounding, functions, limits } = this.#option;
    this.dispose();
    this.#notes.clear();
    this.#late.clear();
    this.#over = null;
    this.#denied = "";
    this.#placed = null;
    this.#slots = new Map();
    const { FormulaSheet } = this.#engine;
    this.#sheet = guard(() => new FormulaSheet(JSON.stringify({ strict, coerce, extend, rounding, functions, limits })));
    const broken = this.#ask("setColumns", JSON.stringify(this.#columnsNow()));
    const known = this.#broken.size;
    this.#broken = new Map(broken.map(({ column, problem }) => [column, problem.code]));
    if (known === 0) for (const { column } of broken) this.#view.report("FORMULA_INVALID", null, { path: `columns.${column}.formula` });
  }

  /** 엔진에 넘길 값. 앱이 정한 오류의 글자는 오류로 읽는다. */
  #input(value) {
    const given = plain(value);
    return typeof given === "string" && Object.hasOwn(this.#option.errors, given) ? { error: given } : given;
  }

  #mapOf(row) {
    const given = row?.[this.field];
    if (!isObject(given)) return {};
    return Object.fromEntries(Object.entries(given).map(([name, value]) => [name, entryOf(value)]).filter(([name, entry]) => entry && this.#view.columnsByKey.get(name)?.formula === null));
  }

  /** 처음 보는 행들을 엔진에 넣는다. `numbers`는 그 행들의 0부터 센 번호다. */
  #load(rows, numbers = null) {
    const { rowKey } = this.#view.options;
    const inputs = this.#inputs;
    const keys = rows.map((row) => row[rowKey]);
    const maps = rows.map((row) => this.#mapOf(row));
    const values = inputs.map((name) => rows.map((row, at) => (maps[at][name] ? null : this.#input(row[name]))));
    const formulas = maps.flatMap((map, at) => Object.entries(map).map(([name, { text, refs = null }]) => [at, name, text, refs]));
    const names = JSON.stringify(keys);
    this.#call("load", names, JSON.stringify(inputs), JSON.stringify(values), "[]");
    if (numbers !== null && keys.length > 0) {
      // 앞의 행을 받지 않았으면 식의 주소를 읽기 전에 행 번호부터 맞춘다.
      const next = [...this.#slots.values()].reduce((most, at) => Math.max(most, at + 1), 0);
      keys.forEach((key, at) => this.#slots.set(key, numbers[at]));
      if (numbers[0] !== next || numbers.at(-1) !== next + keys.length - 1) this.#number();
      this.#placed = null;
    }
    if (formulas.length > 0) this.#call("load", names, "[]", "[]", JSON.stringify(formulas));
    keys.forEach((key, at) => this.#rows.set(key, maps[at]));
  }

  /** 행 번호를 엔진에 알린다. */
  #number() {
    const placed = [...this.#slots].sort(([, one], [, other]) => one - other);
    this.#call("numberRows", JSON.stringify(placed.map(([key]) => key)), Uint32Array.from(placed.map(([, at]) => at)));
  }

  /** 이름을 지정한 범위의 행은 다 넣은 뒤에 찾을 수 있다. */
  #name() {
    if (this.#option.names.length > 0) this.#call("setNames", JSON.stringify(this.#option.names));
  }

  /** 연결한 표의 창구. 아직 없는 표는 null이다. */
  #linkOf(name) {
    const given = this.#option.grids[name];
    const grid = typeof given === "function" ? given() : given;
    return grid?.[LINK] ?? null;
  }

  /** 이 표의 식이 실제로 읽는 표의 창구 */
  links() {
    if (!this.#sheet) return [];
    return this.#ask("linkedNames").filter((name) => Object.hasOwn(this.#option.grids, name)).map((name) => this.#linkOf(name)).filter(Boolean);
  }

  /** 연결한 표의 지금 값을 엔진에 넣고 바뀌면 다시 넣게 한다. */
  #join() {
    const own = this.#view.host[LINK];
    let changed = false;
    for (const name of Object.keys(this.#option.grids)) {
      const link = this.#linkOf(name);
      const known = this.#joined.get(name);
      if (known?.link !== link) {
        known?.stop();
        this.#joined.set(name, { link, sent: null, stop: link?.watch(() => this.#rejoin()) ?? (() => {}) });
      }
      const joined = this.#joined.get(name);
      const text = link ? JSON.stringify(link.read(own)) : "";
      if (joined.sent === text) continue;
      joined.sent = text;
      changed = true;
      this.#call("setLink", name, text);
    }
    return changed;
  }

  /** 연결한 표가 바뀌었다. */
  #rejoin() {
    if (!this.#sheet || this.#view.disposed) return;
    if (!this.#join()) return;
    const { keys } = this.learn({ source: "link" });
    this.#view.rows.redraw(keys);
    this.#view.commit();
  }

  /** 볼 수 없는 값은 식에서도 쓰지 못한다. 달라졌으면 true다. */
  #permit(columns = null) {
    const { access, options } = this.#view;
    const hidden = options.columns.map(({ key }) => key).filter((key) => (columns !== null && !columns.includes(key)) || access.masked(null, key));
    const cells = access.maskedCells.filter(([, name]) => !hidden.includes(name));
    const sign = JSON.stringify([hidden, cells]);
    if (sign === this.#denied) return false;
    this.#denied = sign;
    this.#call("deny", JSON.stringify(hidden), JSON.stringify(cells));
    return true;
  }

  /** 엔진의 답을 행에 적을 값으로 옮긴다. `into`는 오류 표시와 다시 계산할 셀을 담을 곳이다. */
  #absorb(cells, rowOf, into) {
    const found = new Map();
    for (const [key, name, given, approximate] of cells) {
      const { value, error = null, rough = false } = readValue(given);
      const before = rowOf(key)?.[name];
      if (error === MISSING && !this.#complete && before !== undefined && before !== null && before !== MISSING) {
        // 받지 않은 행이 있어 여기서는 셀 수 없다. 서버가 준 결과를 둔다.
        if (into.over) put(into.late, key, name, true);
        continue;
      }
      if (error || rough || approximate) put(into.notes, key, name, { error, rough: rough || approximate });
      else into.notes.get(key)?.delete(name);
      into.late.get(key)?.delete(name);
      if (into.over || before !== value) {
        if (!found.has(key)) found.set(key, {});
        found.get(key)[name] = value;
      }
    }
    return found;
  }

  get #confirmed() {
    return { notes: this.#notes, late: this.#late };
  }

  /** 모든 행을 처음부터 계산해 결과를 적은 새 행을 돌려준다. */
  #calculate(rows, complete, columns = null, from = null) {
    const { rowKey } = this.#view.options;
    this.#begin();
    this.#complete = complete;
    // 식의 주소를 읽기 전에 알려야 받지 않은 행과 없는 행을 가른다.
    this.#call("setComplete", complete);
    this.#load(rows, from === null ? null : rows.map((row, at) => from + at));
    this.#name();
    // 새 엔진은 연결한 표를 모른다.
    for (const joined of this.#joined.values()) joined.sent = null;
    this.#join();
    this.#permit(columns);
    const byKey = new Map(rows.map((row) => [row[rowKey], row]));
    const found = this.#absorb(this.#ask("recalculate").cells, (key) => byKey.get(key), this.#confirmed);
    const broken = Object.fromEntries(this.#broken);
    for (const [name, error] of this.#broken) for (const key of byKey.keys()) put(this.#notes, key, name, { error, rough: false });
    return rows.map((row) => (found.has(row[rowKey]) || this.#broken.size > 0 ? { ...row, ...found.get(row[rowKey]), ...broken } : row));
  }

  #usable(rows) {
    const { rowKey } = this.#view.options;
    const keys = new Set(rows.map((row) => row?.[rowKey]));
    return keys.size === rows.length && [...keys].every((key) => typeof key === "string" && key !== "");
  }

  /** 브라우저 처리 표가 자료를 표로 만들기 직전에 부른다. `fresh`가 아니면 고친 것을 이미 반영했다. */
  compute(rows, fresh) {
    if (!this.#engine || (!fresh && this.#sheet)) return rows;
    if (!this.#usable(rows)) return rows;
    if (fresh) this.#recount(rows);
    return this.#calculate(rows, true);
  }

  /** 새 결과를 받았다. 서버 처리 표는 받은 행으로 처음부터 계산한다. */
  adopt(rows, snapshot) {
    return this.#beside(rows, (own) => this.#adopt(own, snapshot));
  }

  /** 묶음의 줄은 계산하지 않고 제자리에 둔다. */
  #beside(rows, run) {
    const { rowKey } = this.#view.options;
    const own = rows.filter((row) => !isHeadingKey(row?.[rowKey]));
    if (own.length === rows.length) return run(rows);
    const made = run(own)[Symbol.iterator]();
    return rows.map((row) => (isHeadingKey(row?.[rowKey]) ? row : made.next().value));
  }

  #adopt(rows, { columns, query, total, range }) {
    const { options, source, tree } = this.#view;
    if (!this.#engine) return rows;
    if (options.local) {
      if (!this.#sheet || !this.#permit(columns)) return rows;
      this.#over = null;
      this.#store(this.#absorb(this.#ask("recalculate").cells, (key) => source.rowOf(key), this.#confirmed));
      return rows.map((row) => source.rowOf(row[options.rowKey]) ?? row);
    }
    if (!this.#usable(rows)) {
      this.dispose();
      return rows;
    }
    this.#recount(rows);
    this.#filtered = query.search.trim() !== "" || Object.keys(query.filters).length > 0 || Boolean(query.condition);
    return this.#calculate(rows, !this.#filtered && rows.length === total, columns, tree ? null : (range?.from ?? 1) - 1);
  }

  #filtered = false;

  /** 이어 불러온 행을 더한다. 앞서 받은 행의 결과가 달라지면 함께 고친다. */
  more(rows, total, from) {
    return this.#beside(rows, (own) => this.#more(own, total, from));
  }

  #more(rows, total, from) {
    const { options } = this.#view;
    if (!this.#sheet || options.local || !this.#usable(rows)) return rows;
    const { rowKey } = options;
    this.#recount(rows);
    const byKey = new Map(rows.map((row) => [row[rowKey], row]));
    const fresh = rows.filter((row) => !this.#rows.has(row[rowKey]));
    this.#load(fresh, this.#view.tree ? null : fresh.map((row) => from + rows.indexOf(row)));
    this.#apply([...byKey.keys()].filter((key) => !fresh.includes(byKey.get(key))), (key) => byKey.get(key));
    this.#permit(this.#view.snapshot.columns);
    if (!this.#complete && !this.#filtered && this.#rows.size === total) {
      this.#complete = true;
      this.#call("setComplete", true);
    }
    this.#name();
    this.#over = null;
    const cells = [...this.#ask("recalculate").cells, ...this.#ask("results", JSON.stringify([...byKey.keys()]))];
    const found = this.#absorb(cells, (key) => byKey.get(key) ?? this.#view.rows.rowOf(key), this.#confirmed);
    const others = new Map([...found].filter(([key]) => !byKey.has(key)));
    this.#store(others);
    if (others.size > 0) queueMicrotask(() => { if (!this.#view.disposed) this.#view.rows.redraw([...others.keys()]); });
    return rows.map((row) => (found.has(row[rowKey]) ? { ...row, ...found.get(row[rowKey]) } : row));
  }

  /** 그 행들의 지금 값을 엔진에 맞춘다. 식이 새로 바뀐 셀을 돌려준다. */
  #apply(keys, rowOf) {
    const edits = [];
    const own = [];
    for (const key of keys) {
      const row = rowOf(key);
      if (!row) continue;
      const [before, map] = [this.#rows.get(key) ?? {}, this.#mapOf(row)];
      for (const name of this.#inputs) {
        if (map[name]) {
          if (sameEntry(before[name], map[name])) continue;
          edits.push({ key, column: name, text: map[name].text, refs: map[name].refs ?? null });
          own.push([key, name]);
        } else edits.push({ key, column: name, value: this.#input(row[name]) });
      }
      this.#rows.set(key, map);
    }
    if (edits.length > 0) this.#call("apply", JSON.stringify(edits));
    return own;
  }

  /** 계산한 값을 원본 행에 적는다. */
  #store(found) {
    if (found.size === 0) return;
    const { source, rows, edits, totals } = this.#view;
    source.patch?.([...found].map(([key, values]) => ({ key, values })));
    for (const [key, values] of found) {
      rows.patch(key, values);
      edits?.computed(key, values);
    }
    totals?.touch();
  }

  /**
   * 확정된 변경을 반영한다. `inserted`는 `{ key, near, place }`의 목록이다.
   * 결과가 달라진 행의 키와 열을 돌려준다.
   */
  learn({ patched = [], inserted = [], removed = [], source = "user" }) {
    const nothing = { keys: [], columns: new Set() };
    if (!this.#sheet) return nothing;
    const view = this.#view;
    const rowOf = (key) => view.source.rowOf?.(key) ?? view.edits?.rowFor(key) ?? view.rows.rowOf(key);
    this.#over = null;
    if (inserted.length > 0) this.#arrange();
    if (removed.length > 0) {
      this.#call("removeRows", JSON.stringify(removed));
      for (const key of removed) for (const kept of [this.#rows, this.#notes, this.#late]) kept.delete(key);
      this.#placed = null;
    }
    const grown = inserted.flatMap(({ key, near, place }) => this.#ask("insertRow", key, JSON.stringify(placeOf(near, place))));
    if (inserted.length > 0) this.#placed = null;
    const arrived = [...inserted.map(({ key }) => key), ...patched];
    const own = this.#apply(arrived, rowOf);
    // 새로 넣은 계산 열과 식은 수동 계산에서도 바로 보인다.
    const calculated = view.options.columns.filter(({ formula }) => formula !== null).map(({ key }) => key);
    const mine = [...own, ...inserted.flatMap(({ key }) => calculated.map((name) => [key, name]))];
    const done = this.manual ? this.#ask("recalculateOnly", JSON.stringify(mine)) : this.#ask("recalculate");
    // 저장한 답에는 서버의 앞선 결과가 들어 있을 수 있으므로 그 행의 결과를 다시 적는다.
    const found = this.#absorb([...done.cells, ...this.#ask("results", JSON.stringify(arrived))], rowOf, this.#confirmed);
    this.#store(found);
    const keys = new Set(found.keys());
    if (this.manual) {
      for (const [key] of this.#late) keys.add(key);
      this.#late = new Map();
      const shown = new Map();
      for (const [key, name] of this.#ask("pending")) {
        put(this.#late, key, name, true);
        // 저장하기 전에 보던 결과가 앞선 결과로 되돌아가 보이지 않게 한다.
        const last = this.#last.get(key);
        if (last && Object.hasOwn(last, name) && rowOf(key)?.[name] !== last[name]) shown.set(key, { ...shown.get(key), [name]: last[name] });
      }
      this.#store(shown);
      for (const [key] of this.#late) keys.add(key);
    }
    const formulas = this.#rewrite(grown, rowOf);
    for (const { key } of formulas) keys.add(key);
    this.#tell({ source, found, formulas, done });
    return { keys: [...keys], columns: new Set([...found.values()].flatMap((values) => Object.keys(values))) };
  }

  /** 끼워 넣은 행까지 넓어진 식을 저장된 자료에도 적는다. */
  #rewrite(cells, rowOf) {
    const found = new Map();
    const formulas = [];
    for (const [key, name] of cells) {
      const described = this.#call("describe", key, name);
      const row = rowOf(key);
      const entry = this.#mapOf(row)[name];
      if (described === undefined || !entry) continue;
      const { text, refs } = JSON.parse(described);
      const next = { ...entry, text, ...(entry.refs ? { refs } : {}) };
      if (!found.has(key)) found.set(key, { [this.field]: { ...row[this.field] } });
      found.get(key)[this.field][name] = next;
      this.#rows.set(key, { ...this.#rows.get(key), [name]: next });
      formulas.push({ key, column: name, text, refs });
    }
    this.#store(found);
    return formulas;
  }

  #tell({ source, found, formulas, done }) {
    const cells = [...found].flatMap(([key, values]) => Object.entries(values).map(([column, value]) => {
      const error = this.#notes.get(key)?.get(column)?.error ?? null;
      return { key, column, value: error ? null : value, error };
    }));
    if (cells.length === 0 && formulas.length === 0) return;
    this.#view.events.emit("calculate", { source, cells, formulas, elapsed: done.elapsed, stopped: done.stopped });
  }

  /** 미뤄 둔 계산을 모두 한다. 다시 계산한 셀의 수를 돌려준다. */
  recalculate(source = "user") {
    if (!this.#sheet) return 0;
    // 나중에 만든 표도 이때 찾는다.
    this.#join();
    const view = this.#view;
    const rowOf = (key) => view.source.rowOf?.(key) ?? view.rows.rowOf(key);
    const late = [...this.#late.keys()];
    // 시간이나 한도를 넘겨 멈춘 것도 다시 해 본다.
    if ([...this.#notes.values()].some((notes) => [...notes.values()].some(({ error }) => STOPPED.has(error)))) this.#call("invalidate");
    const done = this.#ask("recalculate");
    const found = this.#absorb(done.cells, rowOf, this.#confirmed);
    this.#late = new Map();
    this.#store(found);
    this.#asked = this.#changes;
    this.#over = null;
    if (this.manual) this.#last = new Map(this.#read().values);
    this.#tell({ source, found, formulas: [], done });
    this.#repay();
    view.rows.redraw([...new Set([...late, ...found.keys(), ...this.affected()])]);
    view.commit();
    return done.cells.length;
  }

  /** 다시 계산해야 하는 셀의 수. 저장하지 않은 변경 때문에 낡은 것도 센다. */
  get lateCount() {
    if (!this.manual || !this.#sheet) return 0;
    const over = this.#read();
    let count = 0;
    for (const names of over.late.values()) count += names.size;
    for (const [key, names] of this.#late) {
      const [now, late] = [over.values.get(key) ?? {}, over.late.get(key)];
      for (const name of names) if (!late?.has(name) && !Object.hasOwn(now, name)) count += 1;
    }
    return count;
  }

  // ── 저장하지 않은 변경 ─────────────────────────────────────────

  /** 변경이 달라졌다. 다음에 읽을 때 다시 넣어 본다. */
  expire() {
    this.#over = null;
  }

  /** 저장하지 않은 변경을 엔진에 넘길 모양으로 바꾼다. */
  #unsaved(but = null) {
    const { edits } = this.#view;
    const field = this.field;
    const inputs = new Set(this.#inputs);
    // 새 행은 화면에 놓인 순서대로 끼운다.
    const list = edits.newPlaces().map(({ key, near, place }) => ({ key, place: placeOf(near, place) }));
    for (const { key, kind, cells } of edits.rows) {
      const fresh = kind === "new";
      if (kind === "deleted" || (!fresh && !this.#rows.has(key))) continue;
      const live = Object.entries(cells).filter(([, cell]) => fresh || cell.state !== "waiting");
      const [stored, now] = [this.#rows.get(key) ?? {}, live.some(([name]) => name === field) ? this.#mapOf({ [field]: cells[field].value }) : this.#rows.get(key) ?? {}];
      for (const [name, { value }] of live) if (inputs.has(name) && !now[name]) list.push({ key, column: name, value: this.#input(value) });
      for (const name of new Set([...Object.keys(stored), ...Object.keys(now)])) {
        if (sameEntry(stored[name], now[name])) continue;
        if (now[name]) list.push({ key, column: name, text: now[name].text, refs: now[name].refs ?? null });
        else if (!live.some(([other]) => other === name)) list.push({ key, column: name, value: this.#input(edits.baseOf(key)?.[name]) });
      }
    }
    return but ? list.filter(({ key, column }) => key !== but.key || column !== but.column) : list;
  }

  #read() {
    if (this.#over) return this.#over;
    const { edits, source, rows } = this.#view;
    const over = { values: new Map(), notes: new Map(), late: new Map(), over: true };
    if (!this.#sheet || !edits) return over;
    this.#over = over;
    const list = this.#unsaved();
    this.#changes = JSON.stringify(list);
    if (list.length === 0) return over;
    if (list.some(({ place }) => place !== undefined)) this.#arrange();
    const own = this.manual && this.#asked !== this.#changes;
    // 읽을 수 없는 식은 그 셀만 오류로 두고 나머지를 계산한다.
    let result = this.#ask("preview", JSON.stringify(list), own);
    while (result.failed !== undefined) {
      const [{ key, column }] = list.splice(result.failed, 1);
      over.values.set(key, { ...over.values.get(key), [column]: result.problem.code });
      put(over.notes, key, column, { error: result.problem.code, rough: false });
      result = this.#ask("preview", JSON.stringify(list), own);
    }
    const found = this.#absorb(result.cells, (key) => source.rowOf?.(key) ?? rows.rowOf(key), over);
    for (const [key, values] of found) over.values.set(key, { ...over.values.get(key), ...values });
    for (const [key, name] of result.pending) {
      put(over.late, key, name, true);
      const last = this.#last.get(key);
      if (last && Object.hasOwn(last, name)) over.values.set(key, { ...over.values.get(key), [name]: last[name] });
    }
    return over;
  }

  /** 저장하지 않은 변경 때문에 달라진 그 행의 결과. 없으면 undefined다. */
  overlay(key) {
    return this.#read().values.get(key);
  }

  /** 마지막으로 그린 뒤에 겹침이 달라진 행 */
  affected() {
    const { values, late, notes } = this.#read();
    const now = new Map();
    for (const key of new Set([...values.keys(), ...late.keys()])) now.set(key, JSON.stringify([values.get(key), [...late.get(key)?.keys() ?? []], [...notes.get(key) ?? []]]));
    const keys = [...new Set([...now.keys(), ...this.#painted.keys()])].filter((key) => now.get(key) !== this.#painted.get(key));
    this.#painted = now;
    return keys;
  }

  // ── 식 ───────────────────────────────────────────────────────

  /** 그 행의 지금 식: 열 → { text, refs } */
  #entries(key, row = undefined) {
    const { edits, rows, source } = this.#view;
    const stored = row ?? edits?.rowFor(key) ?? rows.rowOf(key) ?? source.rowOf?.(key);
    return this.#mapOf(edits?.raw(key, stored) ?? stored);
  }

  /** 그 셀에 이미 같은 식이 있는지 */
  isSame(key, name, entry) {
    return sameEntry(this.#entries(key)[name], entry);
  }

  /** 셀에 적은 식이 있는지 */
  has(key, name, row) {
    return Object.hasOwn(this.#entries(key, row), name);
  }

  /** 계산한 결과가 들어 있는 셀인지 */
  isResult(key, name) {
    return this.#view.columnsByKey.get(name)?.formula != null || this.has(key, name);
  }

  #allows(rule, key, name, row) {
    if (typeof rule !== "function") return rule;
    try {
      return rule({ key, column: name, row: row && { ...row } }) === true;
    } catch (error) {
      this.#view.handlerFailed(error);
      return false;
    }
  }

  mayView(key, name) {
    const { edits, rows, access } = this.#view;
    return !access.masked(key, name) && this.#allows(this.#option.view, key, name, edits?.rowFor(key) ?? rows.rowOf(key));
  }

  /** 식을 적을 수 있는 열인지. 셀을 고칠 권한은 보지 않는다. */
  mayWrite(key, name, row = this.#view.edits?.rowFor(key)) {
    const rule = this.#view.columnsByKey.get(name)?.formulas ?? false;
    return rule !== false && this.#allows(rule, key, name, row) && this.#allows(this.#option.edit, key, name, row) && this.#allows(this.#option.view, key, name, row);
  }

  /** 식을 고칠 수 없으면 식이 든 셀에 다른 값도 넣지 못한다. */
  isLocked(key, name, row) {
    return this.has(key, name, row) && !this.mayWrite(key, name, row);
  }

  /** 지금 자리의 글자로 적은 식. 볼 수 없거나 식이 없으면 null이다. */
  textOf(key, name) {
    if (!this.#sheet || key === null || !this.mayView(key, name)) return null;
    const own = this.#view.columnsByKey.get(name)?.formula ?? null;
    const entry = own === null ? this.#entries(key)[name] : { text: own };
    if (!entry) return null;
    this.#arrange();
    if (own !== null) {
      // 열의 식에 적은 `A1`은 그 행의 주소로 보인다.
      const described = this.#call("describe", key, name);
      return described === undefined ? own : JSON.parse(described).text;
    }
    return this.#ask("express", entry.text, entry.refs ? JSON.stringify(entry.refs) : undefined, key).text ?? entry.text;
  }

  /** 친 글자를 저장할 식으로 바꾼다. 읽을 수 없으면 `{ problem }`이다. */
  read(text, key) {
    // 권한을 잃어 치운 뒤에는 읽을 수 없다.
    if (!this.#sheet) return { problem: { kind: "unexpected", detail: null, from: 0, to: text.length, code: "#NAME?" } };
    this.#arrange();
    const known = new Set(this.functions.map(({ name }) => name));
    const wrong = this.inspect(text, 0, key, []).tokens.map(([kind, from, to]) => ({ kind, from, to, name: text.slice(from, to).toUpperCase() })).find(({ kind, name }) => kind === "function" && !known.has(name));
    if (wrong) return { problem: { kind: "unknownFunction", detail: { function: wrong.name }, from: wrong.from, to: wrong.to, code: "#NAME?" } };
    return this.#ask("express", text, undefined, key);
  }

  /**
   * `from`의 식을 `to`에 둘 식으로 옮겨 적는다. 떨어진 거리는 화면의 행 번호와 열의 순서로 센다.
   * 새 행에는 번호가 없으므로 원래 행을 가리키던 참조만 그 행을 가리키게 한다.
   */
  moved(entry, from, to) {
    this.#arrange();
    const { visible } = this.#view.columns;
    const across = visible.indexOf(to.column) - visible.indexOf(from.column);
    const [first, last] = [this.#slots.get(from.key), this.#slots.get(to.key)];
    if (from.key === to.key || (first !== undefined && last !== undefined)) return this.#shift(entry, from.key === to.key ? 0 : last - first, across);
    const own = this.#onRow(entry, from.key);
    return own && this.#shift(own, 0, across);
  }

  #shift({ text, refs = null }, rows, columns) {
    const made = this.#ask("shift", text, refs ? JSON.stringify(refs) : undefined, rows, columns);
    return made.problem ? null : made;
  }

  /** `key` 행을 가리키는 참조를 «식이 있는 행»으로 바꾼다. */
  #onRow({ text, refs = null }, key) {
    const made = this.#ask("onOwnRow", text, refs ? JSON.stringify(refs) : undefined, key);
    return made.problem ? null : { text: made.text, refs: made.refs };
  }

  /** 클립보드에 함께 둘 식 */
  clip(key, name) {
    return key !== null && this.mayView(key, name) ? this.#entries(key)[name] ?? null : null;
  }

  /** 행을 복사해 만든 새 행에 둘 식. `rows`는 `{ from, to, near, place }`의 목록이다. */
  carried(rows) {
    if (!this.#sheet) return [];
    this.#arrange();
    const known = rows.filter(({ from }) => this.#rows.has(from));
    const made = this.#ask("carry", JSON.stringify(known.map(({ from, to, near, place }) => [from, to, placeOf(near, place)])));
    // 저장하면 새 행의 키가 바뀌므로 자기 행은 키로 적지 않는다.
    const stored = made.map(([at, column, text, refs]) => ({ key: known[at].to, from: known[at].from, column, formula: this.#onRow({ text, refs }, known[at].to) ?? { text, refs } }))
      .filter(({ from, column }) => sameEntry(this.#entries(from)[column], this.#rows.get(from)[column]));
    // 저장하지 않은 식은 엔진에 없으므로 자기 행을 가리키던 참조만 새 행으로 옮긴다.
    const unsaved = rows.flatMap(({ from, to }) => Object.entries(this.#entries(from)).filter(([column, entry]) => !sameEntry(entry, this.#rows.get(from)?.[column]))
      .map(([column, entry]) => ({ key: to, from, column, formula: this.#onRow(entry, from) ?? { text: entry.text, refs: entry.refs } })));
    return [...stored, ...unsaved]
      .filter(({ key, from, column }) => this.mayView(from, column) && this.mayWrite(key, column));
  }

  /**
   * 편집할 셀의 목록에서 식을 저장하는 칸으로 옮긴다. `formula`가 있으면 식을 적고,
   * 식이 있던 셀에 값을 넣으면 식을 지운다.
   */
  spell(cells) {
    const field = this.field;
    const { edits, options } = this.#view;
    const maps = new Map();
    const rest = [];
    for (const cell of cells) {
      const { key, column, formula } = cell;
      const row = edits.rowFor(key);
      if (!maps.has(key)) {
        const base = edits.raw(key, row)?.[field];
        maps.set(key, { base, next: isObject(base) ? { ...base } : {}, touched: false, seen: null });
      }
      const map = maps.get(key);
      const held = Object.hasOwn(map.next, column);
      // 식이 있던 셀의 값은 저절로 바뀌므로 다른 사람이 고친 것으로 보지 않는다.
      if (!formula) rest.push(held ? { ...cell, seen: null } : cell);
      // 앞서 적어 둔 값은 식의 결과로 바뀐다.
      else if (edits.hasValue(key, column)) rest.push({ key, column, value: edits.isUnsaved(key) || column === options.rowKey ? null : row?.[column] ?? null });
      if (!formula && !held) continue;
      map.touched = true;
      if (cell.seenFormulas !== undefined && !sameEntry(this.#mapOf({ [field]: cell.seenFormulas })[column], this.#mapOf(row)[column])) map.seen = JSON.stringify(cell.seenFormulas ?? null);
      const { text, refs } = formula ?? {};
      const kept = entryOf(map.next[column]);
      if (formula) map.next[column] = { text, refs, ...(this.#option.extras.includes("version") ? { version: sameEntry(kept, formula) ? kept.version : (kept?.version ?? 0) + 1 } : {}) };
      else delete map.next[column];
    }
    for (const [key, { base, next, touched, seen }] of maps) {
      if (!touched) continue;
      const names = Object.keys(next).sort();
      const stored = edits.rowFor(key)?.[field];
      const value = names.length > 0 ? Object.fromEntries(names.map((name) => [name, next[name]])) : isObject(stored) ? {} : null;
      if (!same(base, value)) rest.push({ key, column: field, value, seen });
    }
    return rest;
  }

  /** 저장하는 식의 칸인지 */
  isField(name) {
    return name === this.field;
  }

  /** 저장된 칸의 값에서 그 열의 식 */
  entryIn(stored, column) {
    return this.#mapOf({ [this.field]: stored })[column] ?? null;
  }

  /** 그 변경에서 식이 바뀐 열과 앞뒤의 식 */
  changesOf(edit) {
    const cell = edit?.cells[this.field];
    if (!cell) return [];
    const [before, now] = [this.#mapOf({ [this.field]: cell.before }), this.#mapOf({ [this.field]: cell.value })];
    return [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((name) => !sameEntry(before[name], now[name])).map((column) => ({ column, before: before[column] ?? null, now: now[column] ?? null, cell }));
  }

  /** 셀의 식만 저장된 것으로 되돌리는 편집 */
  undone(key, column) {
    const { edits } = this.#view;
    const row = edits.rowFor(key);
    const [stored, now] = [row?.[this.field], edits.raw(key, row)?.[this.field]];
    const next = { ...now };
    if (isObject(stored) && Object.hasOwn(stored, column)) next[column] = stored[column];
    else delete next[column];
    const value = Object.keys(next).length > 0 ? next : isObject(stored) ? {} : null;
    return [{ key, column, value: row?.[column] ?? null }, { key, column: this.field, value }];
  }

  /** 다른 사람이 같은 행의 다른 식을 바꿨으면 합친다. 같은 셀의 식을 바꿨으면 null이다. */
  merge({ before, value }, theirs) {
    const [was, mine, now] = [before, value, theirs].map((given) => this.#mapOf({ [this.field]: given }));
    const next = { ...(isObject(theirs) ? theirs : {}) };
    for (const name of new Set([...Object.keys(was), ...Object.keys(mine)])) {
      if (sameEntry(was[name], mine[name])) continue;
      if (!sameEntry(was[name], now[name]) && !sameEntry(mine[name], now[name])) return null;
      if (mine[name]) next[name] = value[name];
      else delete next[name];
    }
    return Object.keys(next).length > 0 ? next : isObject(theirs) ? {} : null;
  }

  /** 바꾼 셀의 목록에서 식을 저장하는 칸을 그 식이 든 셀로 푼다. */
  spread(cells) {
    const seen = new Set();
    return cells.flatMap((cell) => {
      if (cell.column !== this.field) return [cell];
      const [one, other] = [cell.before ?? cell.from, cell.after ?? cell.to].map((shot) => this.#mapOf({ [this.field]: shot?.value }));
      return [...new Set([...Object.keys(one), ...Object.keys(other)])].filter((column) => !sameEntry(one[column], other[column])).map((column) => ({ ...cell, column }));
    }).filter(({ key, column }) => {
      const id = JSON.stringify([key, column]);
      return !seen.has(id) && Boolean(seen.add(id));
    });
  }

  /** 볼 수 있는 식의 글자 */
  shownText(key, name, entry) {
    if (!entry) return null;
    if (!this.mayView(key, name)) return this.#view.t("formulaHidden");
    if (!this.#sheet) return entry.text;
    this.#arrange();
    return this.#ask("express", entry.text, entry.refs ? JSON.stringify(entry.refs) : undefined, key).text ?? entry.text;
  }

  // ── 저장 ─────────────────────────────────────────────────────

  /**
   * 처음 보낼 변경에 계산 결과와 저장할 정보를 더하고 저장하지 않을 것은 뺀다.
   * 계산하지 않아 빼고 보낸 결과 `[키, 열, 서버의 값]`을 돌려준다.
   */
  attach({ changes }) {
    const { edits } = this.#view;
    const field = this.field;
    const { store, extras } = this.#option;
    const left = [];
    for (const change of changes) {
      const { key, kind, values, before } = change;
      if (kind === "deleted") continue;
      const base = edits.rowFor(key) ?? {};
      const row = edits.shown(key, base);
      const map = this.#entries(key);
      if (values[field] != null) {
        const entries = Object.entries(values[field]).map(([name, given]) => {
          const { text, refs, version } = entryOf(given) ?? { text: "" };
          const { error = null } = this.noteOf(key, name) ?? {};
          const more = { refs, version, engine: VERSION, calculatedAt: new Date().toISOString(), error };
          return [name, { text, ...Object.fromEntries(extras.filter((extra) => more[extra] !== undefined && more[extra] !== null).map((extra) => [extra, more[extra]])) }];
        });
        values[field] = Object.fromEntries(entries);
      }
      const spelled = values[field];
      // 식을 지우고 결과를 값으로 남긴 셀은 서버가 그 값을 모를 수 있다.
      for (const { column, now } of this.changesOf(edits.editOf(key))) {
        if (now || Object.hasOwn(values, column) || kind === "new") continue;
        values[column] = row[column] ?? null;
        before[column] = base[column] ?? null;
      }
      if (store === "result") {
        delete values[field];
        delete before[field];
      }
      if (store === "source" || !this.#sheet) continue;
      const owed = edits.owed.get(key);
      const names = [...this.#view.options.columns.filter(({ formula }) => formula !== null).map((column) => column.key), ...Object.keys(map)];
      for (const name of names) {
        const { error = null } = this.noteOf(key, name) ?? {};
        // 끝까지 계산하지 않은 결과는 확정된 값이 아니다.
        if (this.isLateAt(key, name) || STOPPED.has(error)) {
          // 앞서 계산해 보내려던 결과도 그 뒤에 낡았으면 뺀다. 그것뿐인 행은 빈 변경이 되므로 그대로 보낸다.
          if (owed?.has(name) && Object.hasOwn(values, name) && Object.keys(values).length > 1) {
            delete values[name];
            delete before[name];
          }
          left.push([key, name, values[name] ?? (kind === "new" ? null : base[name] ?? null)]);
          continue;
        }
        const value = error ? null : row[name] ?? null;
        if (kind !== "new" && same(value, base[name]) && !Object.hasOwn(spelled ?? {}, name) && !owed?.has(name)) continue;
        values[name] = value;
        before[name] = owed?.has(name) ? owed.get(name) : this.#notes.get(key)?.get(name)?.error ? null : base[name] ?? null;
      }
    }
    return left;
  }

  /**
   * 빼고 보낸 결과를 적어 두었다가 계산한 뒤에 보낸다. 보낸 결과는 지운다.
   * `sent`는 실제로 보낸 `{ changes, left }`, `saved`는 저장한 행이고 `answers`는 서버의 답이다. 저장 함수가 없으면 표의 자료가 곧 저장된 자료다.
   */
  owe(sent, saved, answers) {
    const { edits, options } = this.#view;
    if (!options.editing.save) return;
    const told = new Map(answers.map(({ key, row }) => [key, row]));
    const values = new Map(sent.changes.map((change) => [change.key, change.values]));
    for (const { key, newKey, kind } of saved) {
      const id = newKey ?? key;
      const owed = edits.owed.get(id) ?? new Map();
      for (const name of Object.keys(values.get(key) ?? {})) owed.delete(name);
      if (kind === "deleted") owed.clear();
      else for (const [own, name, before] of sent.left) if (own === key && !owed.has(name)) owed.set(name, before);
      for (const name of owed.keys()) if (told.get(key)?.[name] !== undefined) owed.set(name, told.get(key)[name]);
      if (owed.size > 0) edits.owed.set(id, owed);
      else edits.owed.delete(id);
    }
  }

  /** 받은 행에 든 결과가 지금 서버의 값이다. 새로 받으면 모두 계산하므로 다르면 이어서 보낸다. */
  #recount(rows) {
    const { edits, options, disposed } = this.#view;
    if (!edits || edits.owed.size === 0 || disposed) return;
    for (const row of rows) {
      const owed = edits.owed.get(row[options.rowKey]);
      for (const name of owed?.keys() ?? []) if (row[name] !== undefined) owed.set(name, row[name]);
    }
    setTimeout(() => { if (!this.#view.disposed) this.#repay(); });
  }

  /** 빼고 보낸 결과를 이제 계산했으면 저장할 변경에 넣는다. */
  #repay() {
    const { edits, access } = this.#view;
    if (!this.#sheet || !edits) return;
    const cells = [];
    for (const [key, owed] of edits.owed) {
      const row = this.#rows.has(key) ? edits.rowFor(key) : undefined;
      if (!row) continue;
      for (const [name, before] of owed) {
        const { error = null } = this.#notes.get(key)?.get(name) ?? {};
        if (this.#late.get(key)?.has(name) || STOPPED.has(error) || access.masked(key, name) || !this.isResult(key, name)) continue;
        cells.push({ key, column: name, before, value: error ? null : row[name] ?? null });
      }
    }
    edits.repay(cells);
  }

  /** 서버가 행을 돌려주지 않았으면 보낸 것이 저장된 값이다. `asked`는 더하기 전의 값, `sent`는 보낸 값이다. */
  settled(answer, asked, sent) {
    const field = this.field;
    if (!asked || !sent || !Object.hasOwn(asked, field) || !same(answer[field], asked[field])) return answer;
    if (this.#option.store !== "result") return { ...answer, [field]: sent[field] ?? null };
    // 결과만 저장했으므로 식은 사라지고 값이 남는다.
    const results = Object.fromEntries(Object.keys(asked[field] ?? {}).filter((name) => Object.hasOwn(sent, name)).map((name) => [name, sent[name]]));
    return { ...answer, ...results, [field]: null };
  }

  // ── 자리와 편집 도움 ───────────────────────────────────────────

  /** 엔진의 행과 열의 자리를 화면과 맞춘다. 주소를 읽거나 적기 전에 부른다. */
  #arrange() {
    const { columns: { visible }, options, source, rows, tree, snapshot } = this.#view;
    const { store } = rows;
    const sign = JSON.stringify([visible, source.resultId ?? null, store.version, store.offset, this.#rows.size]);
    if (this.#placed === sign) return;
    this.#placed = sign;
    this.#call("orderColumns", JSON.stringify([...visible, ...options.columns.map(({ key }) => key).filter((key) => !visible.includes(key))]));
    const placed = options.local && !tree ? source.resultRows(snapshot?.total ?? 0).map((row, at) => [row[options.rowKey], at]) : rows.numbered().filter(([key]) => !isHeadingKey(key));
    this.#slots = options.local ? new Map(placed) : this.#renumbered(new Map(placed));
    this.#number();
  }

  /** 멀리 지나와 화면에서 치운 행의 번호는 남아 있는 이웃 행과 함께 옮긴다. */
  #renumbered(now) {
    const before = [...this.#slots].filter(([key]) => this.#rows.has(key)).sort(([, one], [, other]) => one - other);
    const taken = new Set(now.values());
    const known = before.find(([key]) => now.has(key));
    let moved = known ? now.get(known[0]) - known[1] : 0;
    for (const [key, at] of before) {
      if (now.has(key)) moved = now.get(key) - at;
      else if (at + moved >= 0 && !taken.has(at + moved)) {
        taken.add(at + moved);
        now.set(key, at + moved);
      }
    }
    return now;
  }

  /** `B2`처럼 적은 주소. 저장하지 않은 새 행이면 null이다. */
  address(key, name) {
    if (!this.#sheet || !this.#rows.has(key)) return null;
    this.#arrange();
    return this.#call("address", key, name) ?? null;
  }

  /** 적고 있는 글자를 읽는다. `drawn`은 그려 둔 행의 키다. */
  inspect(text, caret, key, drawn) {
    this.#arrange();
    return this.#ask("inspect", text, caret, key ?? undefined, JSON.stringify(drawn));
  }

  /** 적고 있는 식을 넣어 본 결과 `{ value, error }`. 다 적지 않았으면 null이다. */
  preview(text, { key, column }) {
    const list = this.#unsaved({ key, column });
    if (list.some(({ place }) => place !== undefined)) this.#arrange();
    const result = this.#ask("preview", JSON.stringify([...list, { key, column, text }]), true);
    if (result.failed !== undefined) return null;
    const cell = result.cells.find(([row, name]) => row === key && name === column);
    return cell ? readValue(cell[2]) : null;
  }

  get functions() {
    return this.#sheet ? this.#ask("functions") : [];
  }

  get names() {
    return this.#option.names.map(({ name }) => name);
  }

  /** 연결한 표의 볼 수 있는 열: `[표의 이름, 열의 제목]` */
  get linkedColumns() {
    const own = this.#view.host[LINK];
    return Object.keys(this.#option.grids).flatMap((name) => (this.#linkOf(name)?.read(own).columns ?? []).filter(({ values }) => values !== null).map(({ title }) => [name, title]));
  }

  /** 표를 떼었다. 연결한 표를 더 지켜보지 않는다. */
  leave() {
    this.dispose();
    for (const { stop } of this.#joined.values()) stop();
    this.#joined.clear();
  }

  /** 언어를 바꿔 열의 제목이 달라졌다. */
  relabel() {
    if (!this.#sheet) return;
    this.#call("setColumns", JSON.stringify(this.#columnsNow().map(({ formula, ...column }) => column)));
    this.#placed = null;
  }

  // ── 표시 ─────────────────────────────────────────────────────

  noteOf(key, name) {
    const over = this.#read();
    if (Object.hasOwn(over.values.get(key) ?? {}, name)) return over.notes.get(key)?.get(name) ?? null;
    return this.#notes.get(key)?.get(name) ?? null;
  }

  isLateAt(key, name) {
    const over = this.#read();
    if (over.late.get(key)?.has(name)) return true;
    return !Object.hasOwn(over.values.get(key) ?? {}, name) && Boolean(this.#late.get(key)?.has(name));
  }

  /** 오류의 이름과 고치는 방법 */
  errorText(code) {
    const { t } = this.#view;
    const own = this.#option.errors[code];
    if (own) return { title: own.title, help: own.help };
    const name = CODES[code];
    return name ? { title: t(`formulaError.${name}`), help: t(`formulaHelp.${name}`) } : { title: t("formulaError.other"), help: "" };
  }

  /** 셀에 오류, 다시 계산할 것과 식이 있다는 표시를 입힌다. */
  paint(cell, key, name) {
    if (key === undefined || !this.#sheet || !this.isResult(key, name)) return;
    const { t } = this.#view;
    const note = this.noteOf(key, name);
    const late = this.isLateAt(key, name);
    const own = this.has(key, name);
    cell.dataset.formula = note?.error ? "error" : late ? "late" : note?.rough ? "rough" : own ? "own" : "column";
    if (!note?.error && !late && !note?.rough) return;
    const parts = [];
    if (note?.error) {
      const { title, help } = this.errorText(note.error);
      cell.textContent = note.error;
      parts.push(`${title}${help ? `. ${help}` : ""}`);
    } else if (note?.rough) parts.push(t("formulaRough"));
    if (late) parts.push(t(this.manual ? "formulaLate" : "formulaServer"));
    cell.title = parts.join(" ");
    cell.setAttribute("aria-description", cell.title);
  }
}

/** 열의 순번을 `A`, `B`, …, `AA`로 적는다. */
export function lettersOf(index) {
  let text = "";
  for (let at = index + 1; at > 0; at = Math.floor((at - 1) / 26)) text = String.fromCharCode(65 + ((at - 1) % 26)) + text;
  return text;
}

/** 엔진이 읽는 새 행의 자리 */
function placeOf(near, place) {
  if (near) return { [near.side === "above" ? "before" : "after"]: near.key };
  return place === "last" ? "last" : "first";
}
