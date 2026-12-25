// 개발 도구의 기록. 값, 검색어와 행 키를 담지 않도록 아는 이름만 옮기고 나머지는 종류와 개수로 줄인다.

import { codeOf, OmgrError } from "./core.js";
import { ARGUMENTS, COUNTED, COUNTS, FIELDS, FLAGS, OPTIONS, PATHS } from "./devtools-names.js";
import { Events } from "./events.js";
import { hasLocale } from "./messages.js";
import { THEMES } from "./themes.js";

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const round = (value) => Math.round(value * 10) / 10;
const NO_NAMES = { columns: new Set(), commands: new Set(), panels: new Set(), plugins: () => false };

/** 그 표를 만든 개발자가 정한 이름. `inner`는 표의 안쪽(`grid[PROBE]()`)이다. */
export function namesOf({ options, plugins }) {
  if (!options) return NO_NAMES;
  return {
    columns: new Set([...options.columns, ...options.filters].map(({ key }) => key)),
    commands: new Set(Object.keys(options.commands)),
    panels: new Set((options.panel?.items ?? []).map(({ id }) => id)),
    plugins: (id) => plugins?.known.has(id) ?? false,
  };
}

// ── 줄이기 ───────────────────────────────────────────────────

/** 자리마다 아는 이름인지. 앱이 넣은 글자를 이름으로 오해하지 않게 형식이 아니라 목록으로 본다. */
const TESTS = {
  column: (value, names) => names.columns.has(value),
  command: (value, names) => names.commands.has(value),
  panel: (value, names) => names.panels.has(value) || ["detail", "columns", "conditions", "views", "jobs"].includes(value),
  plugin: (value, names) => names.plugins(value),
  event: (value) => Events.has(value),
  theme: (value) => THEMES.includes(value),
  locale: (value) => hasLocale(value),
};

/** 이름을 남겨도 되는 자리면 이름을 담는다. 아니면 null이다. */
function named(value, rule, names) {
  if (rule === "flag") return typeof value === "boolean" ? { type: "flag", name: String(value) } : null;
  if (rule === "number") return Number.isFinite(value) ? { type: "number", name: String(value) } : null;
  if (rule === "options" && isObject(value)) return { type: "options", names: Object.keys(value).filter((name) => OPTIONS.includes(name)), count: Object.keys(value).length };
  if (rule === "columns" && Array.isArray(value)) return { type: "columns", names: value.filter((key) => names.columns.has(key)), count: value.length };
  if (typeof value !== "string") return null;
  if (Array.isArray(rule)) return rule.includes(value) ? { type: "word", name: value } : null;
  return TESTS[rule]?.(value, names) ? { type: rule, name: value } : null;
}

/** 인수 하나를 종류와 개수로 줄인다. */
export function describe(value, rule = null, names = NO_NAMES) {
  const known = rule === null ? null : named(value, rule, names);
  if (known) return known;
  if (value === null) return { type: "null" };
  switch (typeof value) {
    case "string": return { type: "text", count: [...value].length };
    case "number":
    case "bigint": return { type: "number" };
    case "boolean": return { type: "flag" };
    case "function": return { type: "function" };
    case "object": return Array.isArray(value) ? { type: "list", count: value.length } : { type: "object", count: Object.keys(value).length };
    default: return { type: "none" };
  }
}

export function describeCall(name, args, names) {
  const rules = Object.hasOwn(ARGUMENTS, name) ? ARGUMENTS[name] : [];
  return args.map((value, at) => describe(value, rules[at] ?? null, names));
}

/** 이벤트에서 낱말, 건수와 열 이름만 옮긴다. */
export function describeEvent(name, detail, names) {
  const result = {};
  for (const [field, words] of Object.entries(FIELDS)) if (words.includes(detail[field])) result[field] = detail[field];
  for (const field of COUNTS) {
    const value = detail[field];
    if (Array.isArray(value)) result[field] = value.length;
    else if (Number.isFinite(value)) result[field] = round(value);
  }
  for (const field of FLAGS) if (typeof detail[field] === "boolean") result[field] = detail[field];
  // 배치의 `key`는 열이고 나머지 이벤트의 `key`는 행이다.
  const column = /^(beforeLayout|layout)$/.test(name) ? detail.key : detail.column;
  if (names.columns.has(column)) result.column = column;
  const plugin = name === "plugin" ? detail.id : detail.plugin;
  if (typeof plugin === "string" && names.plugins(plugin)) result.plugin = plugin;
  if (name === "linked" && Events.has(detail.event?.name)) result.event = detail.event.name;
  return result;
}

/** 옵션의 위치에서 아는 이름과 순번만 남긴다. 나머지는 `…`이다. */
export function safePath(path, names = NO_NAMES) {
  if (typeof path !== "string" || path === "") return null;
  // 플러그인의 이름에는 점이 들어간다.
  if (names.plugins(path)) return path;
  const plugin = path.slice(0, Math.max(path.indexOf(": "), 0));
  if (names.plugins(plugin)) return `${plugin}: …`;
  const parts = path.split(".");
  const end = parts[0] === "plugins" ? parts.findIndex((_, at) => at > 1 && names.plugins(parts.slice(1, at).join("."))) : -1;
  if (end > 0) return `${parts.slice(0, end).join(".")}.${safePath(parts.slice(end).join("."), names)}`;
  return parts.map((part) => {
    const [, name, at] = /^([^[\]]*)((?:\[\d+\])*)$/.exec(part) ?? [null, "", ""];
    return `${PATHS.has(name) || names.columns.has(name) || names.plugins(name) ? name : "…"}${at}`;
  }).join(".").replace(/…(\.…)+/g, "…");
}

/** 오류에서 코드와 위치만 꺼낸다. */
export function describeError(error, names, fallback = "UNKNOWN") {
  const path = error instanceof OmgrError ? safePath(error.path, names) : null;
  return { code: codeOf(error, fallback), ...(path === null ? {} : { path }) };
}

/** 견주기만 할 글자를 원문 대신 수로 갖는다. */
function hash(text) {
  let value = 5381;
  for (let at = 0; at < text.length; at += 1) value = (Math.imul(value, 33) ^ text.charCodeAt(at)) >>> 0;
  return value;
}

function signOf({ search, filters, condition, sort }) {
  try {
    return hash(JSON.stringify([search, filters, condition, sort]) ?? "");
  } catch {
    return null;
  }
}

// ── 모으기 ───────────────────────────────────────────────────

/** 처리기가 이보다 오래 걸리면 화면이 멈춘 것으로 느낀다(ms). */
export const SLOW_HANDLER = 50;

/** 잇달아 되풀이하면 한 줄로 합치는 것. 스크롤이나 상태를 묻는 호출이 기록을 밀어내지 않게 한다. */
const isFrequent = ({ kind, name }) => (kind === "event" ? ["scroll", "cells"].includes(name) : kind === "call" && name.startsWith("get"));

export class Recorder {
  #limit;
  #changed;
  #entries = [];
  #draws = [];
  #seq = 0;
  #start = performance.now();
  /** 코드 → `{ code, path, grid, kind, name }`. 기록에서 밀려나도 남는다. */
  #errors = new Map();
  /** 표마다 `{ slow: Map(이벤트 → ms), ids: { sign, id, changes } }` */
  #watched = new Map();

  /** `changed()`는 기록이 바뀔 때마다 부른다. */
  constructor(limit, changed = () => {}) {
    this.#limit = limit;
    this.#changed = changed;
  }

  /** 기록의 사본. 시간순이다. */
  get list() {
    return structuredClone([...this.#entries, ...this.#draws].sort((one, other) => one.seq - other.seq));
  }

  /** 호출, 이벤트와 조회. 화면이 바로 읽는 원본이다. */
  get entries() {
    return this.#entries;
  }

  get draws() {
    return this.#draws;
  }

  get errors() {
    return [...this.#errors.values()];
  }

  watched(grid) {
    if (!this.#watched.has(grid)) this.#watched.set(grid, { slow: new Map(), ids: { sign: null, id: null, changes: 0 } });
    return this.#watched.get(grid);
  }

  clear() {
    this.#entries = [];
    this.#draws = [];
    this.#errors.clear();
    this.#watched.clear();
    this.#changed();
  }

  #open(given) {
    const list = this.#entries;
    const from = performance.now();
    const last = list.at(-1);
    let entry;
    if (last && isFrequent(given) && last.outcome !== "running" && !last.code && ["grid", "kind", "name"].every((field) => last[field] === given[field]) && JSON.stringify([last.args, last.detail?.column]) === JSON.stringify([given.args, given.detail?.column])) {
      entry = Object.assign(last, given, { times: (last.times ?? 1) + 1 });
    } else {
      entry = { seq: (this.#seq += 1), at: round(from - this.#start), ...given, outcome: "running", ms: null };
      list.push(entry);
      if (list.length > this.#limit) list.shift();
    }
    /** `rev`는 화면이 바뀐 줄만 고치게 한다. */
    entry.rev = (entry.rev ?? 0) + 1;
    this.#changed();
    return (outcome, more = {}) => {
      Object.assign(entry, more, { outcome, ms: round(performance.now() - from), rev: entry.rev + 1 });
      if (entry.code) this.#errors.set(entry.code, { code: entry.code, path: entry.path ?? null, grid: entry.grid, kind: entry.kind, name: entry.name });
      this.#changed();
      return entry;
    };
  }

  call(grid, name, args, names) {
    const done = this.#open({ grid, kind: "call", name, args: describeCall(name, args, names) });
    return {
      done: (value) => done("done", typeof value === "boolean" || (typeof value === "number" && COUNTED.includes(name)) ? { result: value } : {}),
      failed: (error) => done("failed", describeError(error, names)),
    };
  }

  event(grid, name, detail, handlers, names) {
    const code = name === "error" || detail?.code ? codeOf(detail, "UNKNOWN") : null;
    const done = this.#open({ grid, kind: "event", name, handlers, detail: describeEvent(name, detail ?? {}, names), ...(code ? { code } : {}) });
    return (outcome, waited = false) => {
      const { ms } = done(outcome, waited ? { waited } : {});
      // 사용자에게 묻고 기다린 시간은 화면을 멈추지 않는다.
      if (waited || ms < SLOW_HANDLER) return;
      const { slow } = this.watched(grid);
      slow.set(name, Math.max(slow.get(name) ?? 0, Math.round(ms)));
    };
  }

  /** `run()`은 조회의 답으로 이행한다. `local`이면 브라우저에서 처리한다. */
  async query(grid, name, request, signal, run, { local }) {
    const { page, pageSize } = request;
    const done = this.#open({ grid, kind: "query", name, detail: { ...(Number.isFinite(page) ? { page } : {}), ...(Number.isFinite(pageSize) ? { pageSize } : {}) } });
    try {
      const answer = await run();
      if (signal?.aborted) done("aborted");
      else {
        done("done", { rows: Array.isArray(answer?.rows) ? answer.rows.length : null, total: Number.isFinite(answer?.total) ? answer.total : null });
        if (!local) this.#compare(grid, signOf(request), answer?.resultId);
      }
      return answer;
    } catch (error) {
      if (signal?.aborted) done("aborted");
      else done("failed", { code: codeOf(error) });
      throw error;
    }
  }

  /** 조건이 같은데 답마다 `resultId`가 다른지 본다. */
  #compare(grid, sign, resultId) {
    const { ids } = this.watched(grid);
    const id = hash(String(resultId));
    if (sign === null || ids.sign !== sign) Object.assign(ids, { sign, changes: 0 });
    else ids.changes = ids.id === id ? 0 : ids.changes + 1;
    ids.id = id;
  }

  /** 렌더링은 끝난 뒤에만 적는다. 그린 것이 없으면 돌려준 함수를 부르지 않는다. `rows`는 그려 둔 행 수다. */
  draw(grid, name) {
    const from = performance.now();
    return (rows) => {
      this.#draws.push({ seq: (this.#seq += 1), at: round(from - this.#start), grid, kind: "draw", name, outcome: "done", ms: round(performance.now() - from), rows, rev: 1 });
      if (this.#draws.length > this.#limit) this.#draws.shift();
      this.#changed();
    };
  }
}

// ── 요약 ─────────────────────────────────────────────────────

/** 걸린 시간의 횟수, 최근 값, 중앙값, 95%와 최댓값 */
export function summarize(entries) {
  const list = entries.filter(({ ms, outcome }) => ms !== null && !["running", "aborted"].includes(outcome));
  if (list.length === 0) return null;
  const sorted = list.map(({ ms }) => ms).sort((one, other) => one - other);
  const at = (share) => sorted[Math.min(Math.ceil(sorted.length * share), sorted.length) - 1];
  return { count: list.length, last: list.at(-1).ms, median: at(0.5), high: at(0.95), most: sorted.at(-1), rows: list.at(-1).rows ?? null };
}
