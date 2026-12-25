// 편집, 집계, 자료 갱신과 상태 표시줄의 옵션 검사

import { OmgrError } from "./core.js";
import { readFunction } from "./registry.js";
import { STATUS_ITEMS } from "./status-bar.js";

export const EDITORS = Object.freeze([
  "text", "textarea", "number", "currency", "percent", "date", "datetime", "time", "checkbox", "select", "multiselect", "autocomplete", "color", "custom",
]);
export const STARTS = ["doubleClick", "F2", "type", "enter", "click"];
export const TOTALS = Object.freeze(["sum", "avg", "min", "max", "count"]);
const WHEN = ["cell", "row", "manual", "auto"];
const RULES = ["required", "minLength", "maxLength", "min", "max", "pattern", "unique", "validate", "messages"];
const RULE_NAMES = RULES.filter((name) => name !== "messages");
const SCOPES = ["all", "result", "loaded", "page", "selected"];
const DATE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?$|^\d{2}:\d{2}(:\d{2})?$/;

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isName = (value) => typeof value === "string" && value !== "";
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

function flag(value, fallback, path) {
  check(value === undefined || typeof value === "boolean", path);
  return value ?? fallback;
}

// ── 열 ───────────────────────────────────────────────────────

/** 편집기를 적지 않은 열은 자료형과 표현에서 정한다. */
function naturalEditor({ type, cell, format, options, searchOptions }) {
  if (cell?.kind === "check") return "checkbox";
  if (options) return "select";
  if (searchOptions) return "autocomplete";
  if (type === "number") {
    if (cell?.kind === "money" || format?.style === "currency") return "currency";
    return format?.style === "percent" ? "percent" : "number";
  }
  if (type === "date") return cell?.kind === "datetime" || (isObject(format) && format.time) ? "datetime" : "date";
  return "text";
}

function readEditor(editor, column, path) {
  const given = editor === undefined || editor === null ? { kind: naturalEditor(column) } : typeof editor === "string" ? { kind: editor } : editor;
  check(isObject(given) && EDITORS.includes(given.kind), typeof editor === "string" ? path : `${path}.kind`);
  const { kind } = given;
  if (kind === "custom") {
    const open = readFunction(given.open, `${path}.open`);
    check(open !== null, `${path}.open`);
    return { kind, open, parse: readFunction(given.parse, `${path}.parse`) };
  }
  if (["select", "multiselect"].includes(kind)) check(column.options || column.searchOptions, `${path}.kind`);
  const result = { kind };
  if (["number", "currency", "percent"].includes(kind)) {
    const { step = null, stored = "ratio" } = given;
    check(step === null || (Number.isFinite(step) && step > 0), `${path}.step`);
    check(stored === "ratio" || stored === "number", `${path}.stored`);
    Object.assign(result, { step, stored });
  }
  if (kind === "autocomplete") {
    result.free = flag(given.free, false, `${path}.free`);
    check(column.options || column.searchOptions || result.free, `${path}.kind`);
  }
  return result;
}

function readPattern(pattern, path) {
  if (pattern === undefined || pattern === null) return null;
  check(pattern instanceof RegExp || typeof pattern === "string", path);
  try {
    const flags = pattern instanceof RegExp ? pattern.flags.replace(/[gy]/g, "") : "u";
    return new RegExp(`^(?:${pattern instanceof RegExp ? pattern.source : pattern})$`, flags);
  } catch {
    return check(false, path);
  }
}

function readRules(rules, path) {
  if (rules === undefined || rules === null) return {};
  check(isObject(rules), path);
  for (const name of Object.keys(rules)) check(RULES.includes(name), `${path}.${name}`);
  const { minLength, maxLength, min, max, messages = {} } = rules;
  for (const [name, value] of Object.entries({ minLength, maxLength })) check(value === undefined || isCount(value), `${path}.${name}`);
  for (const [name, value] of Object.entries({ min, max })) check(value === undefined || Number.isFinite(value) || (typeof value === "string" && DATE.test(value)), `${path}.${name}`);
  check(isObject(messages) && Object.entries(messages).every(([name, text]) => RULE_NAMES.includes(name) && isName(text)), `${path}.messages`);
  return {
    required: flag(rules.required, false, `${path}.required`), unique: flag(rules.unique, false, `${path}.unique`),
    minLength, maxLength, min, max, pattern: readPattern(rules.pattern, `${path}.pattern`), validate: readFunction(rules.validate, `${path}.validate`), messages: { ...messages },
  };
}

/** 열의 `editable`, `editor`, `rules`와 `duplicate` */
export function readColumnEditing(column, result, path) {
  check(column.duplicate === undefined || typeof column.duplicate === "boolean", `${path}.duplicate`);
  return { ...readEditable(column, result, path), duplicate: column.duplicate ?? null };
}

function readEditable(column, result, path) {
  const editable = typeof column.editable === "boolean" ? column.editable : readFunction(column.editable, `${path}.editable`) ?? false;
  if (editable === false && column.editor === undefined && column.rules === undefined) return { editable, editor: null, rules: {} };
  return { editable, editor: readEditor(column.editor, result, `${path}.editor`), rules: readRules(column.rules, `${path}.rules`) };
}

// ── 표 ───────────────────────────────────────────────────────

export function readEditing(editing, { local, moving = false }) {
  const off = editing === undefined || editing === null || editing === false;
  if (off && !moving) return null;
  // 고치지 않는 표에서도 옮긴 행은 되돌릴 수 있어야 한다.
  const given = off ? { paste: false, fill: false } : editing === true ? {} : editing;
  check(isObject(given), "editing");
  const { when = "cell", delay = 1500, start = ["doubleClick", "F2", "type"], version = null, offline = "queue", rows = {}, sheet = "auto", timeout = 30_000 } = given;
  check(WHEN.includes(when), "editing.when");
  check(Number.isFinite(delay) && delay >= 0, "editing.delay");
  check(Array.isArray(start), "editing.start");
  start.forEach((name, index) => check(STARTS.includes(name), `editing.start[${index}]`));
  check(version === null || isName(version), "editing.version");
  check(offline === "queue" || offline === "readonly", "editing.offline");
  check(isObject(rows), "editing.rows");
  // 더 긴 시간은 브라우저의 타이머가 곧바로 끝낸다.
  check(Number.isFinite(timeout) && timeout >= 0 && timeout < 2 ** 31, "editing.timeout");
  check(sheet === "auto" || typeof sheet === "boolean", "editing.sheet");
  const save = readFunction(given.save, "editing.save");
  const [paste, fill, undo] = [["paste", { max: 10_000 }], ["fill", { rule: null }], ["undo", { limit: 100, saved: true }]].map(([name, base]) => readPart(given[name], base, `editing.${name}`));
  if (paste) check(isCount(paste.max) && paste.max > 0, "editing.paste.max");
  if (fill) fill.rule = readFunction(fill.rule, "editing.fill.rule");
  if (undo) {
    check(isCount(undo.limit) && undo.limit > 0 && undo.limit <= 1000, "editing.undo.limit");
    check(typeof undo.saved === "boolean", "editing.undo.saved");
  }
  // 서버에 있는 자료를 화면에서만 바꾸면 저장된 것처럼 보인다.
  check(local || save !== null || off, "editing.save");
  const lock = readLocking(given.lock);
  // 저장하는 서버가 잠금을 확인하지 않으면 남의 변경을 덮는다.
  check(lock === null || save !== null, "editing.save");
  return {
    when, delay, start: [...start], sheet, version, offline, timeout, save, lock, paste, fill, undo,
    /** 한 번에 바꾸는 셀의 수. 붙여넣기를 꺼도 지우기와 채우기에 쓴다. */
    max: paste?.max ?? 10_000,
    check: readFunction(given.check, "editing.check"), validate: readFunction(given.validate, "editing.validate"),
    rows: { add: flag(rows.add, false, "editing.rows.add"), remove: flag(rows.remove, false, "editing.rows.remove"), defaults: readFunction(rows.defaults, "editing.rows.defaults") },
  };
}

const LOCK_SCOPES = ["cell", "row", "grid"];

/** 다른 사람이 함께 고치지 못하게 하는 잠금. 적지 않으면 저장할 때의 충돌만 본다. */
function readLocking(lock) {
  if (lock === undefined || lock === null || lock === false) return null;
  check(isObject(lock), "editing.lock");
  for (const name of Object.keys(lock)) check(["scope", "acquire", "renew", "release", "idle"].includes(name), `editing.lock.${name}`);
  const { scope = "row", idle = 300_000 } = lock;
  check(LOCK_SCOPES.includes(scope) || typeof scope === "function", "editing.lock.scope");
  check(Number.isFinite(idle) && idle >= 0, "editing.lock.idle");
  const calls = Object.fromEntries(["acquire", "renew", "release"].map((name) => [name, readFunction(lock[name], `editing.lock.${name}`)]));
  for (const [name, run] of Object.entries(calls)) check(run !== null, `editing.lock.${name}`);
  return { scope, idle, ...calls };
}

const PRESENCE = { show: ["count", "list", "cell", "editing", "range", "name", "image"], share: ["cell", "editing", "range"] };

/** 함께 보는 사람의 표시. 적지 않으면 받아도 보이지 않는다. */
export function readPresence(presence) {
  if (presence === undefined || presence === null || presence === false) return null;
  const given = presence === true ? {} : presence;
  check(isObject(given), "presence");
  for (const name of Object.keys(given)) check(["me", "show", "share", "send"].includes(name), `presence.${name}`);
  const { me = null, show = PRESENCE.show, share = [] } = given;
  check(me === null || isName(me), "presence.me");
  for (const [name, list] of Object.entries({ show, share })) {
    check(Array.isArray(list), `presence.${name}`);
    list.forEach((item, index) => check(PRESENCE[name].includes(item), `presence.${name}[${index}]`));
  }
  const send = readFunction(given.send, "presence.send");
  check(share.length === 0 || send !== null, "presence.send");
  return { me, show: [...show], share: [...share], send };
}

/** 켜고 끄거나(`true`, `false`) 자세히 정하는 기능. 끄면 null이다. */
function readPart(value, base, path) {
  if (value === false || value === null) return null;
  if (value === undefined || value === true) return { ...base };
  check(isObject(value), path);
  for (const name of Object.keys(value)) check(Object.hasOwn(base, name), `${path}.${name}`);
  return { ...base, ...Object.fromEntries(Object.entries(value).filter(([, given]) => given !== undefined)) };
}

const FIND_SCOPES = ["selection", "page", "all"];

export function readFind(find) {
  const result = readPart(find ?? false, { replace: true, regex: true, scopes: FIND_SCOPES, max: 1000 }, "find");
  if (!result) return null;
  for (const name of ["replace", "regex"]) check(typeof result[name] === "boolean", `find.${name}`);
  check(isCount(result.max) && result.max > 0, "find.max");
  check(Array.isArray(result.scopes) && result.scopes.length > 0, "find.scopes");
  result.scopes.forEach((name, index) => check(FIND_SCOPES.includes(name), `find.scopes[${index}]`));
  return { ...result, scopes: FIND_SCOPES.filter((name) => result.scopes.includes(name)) };
}

export function readAggregates(aggregates, columns, { list = false } = {}) {
  if (aggregates === undefined || aggregates === null) return null;
  check(isObject(aggregates) && isObject(aggregates.columns), "aggregates.columns");
  const { scopes = ["result"], position = "bottom", currencyKey = null } = aggregates;
  const given = Object.entries(aggregates.columns);
  check(given.length > 0, "aggregates.columns");
  for (const [key, names] of given) {
    const column = columns.find((item) => item.key === key);
    // 번호처럼 생긴 식별자는 더해도 뜻이 없다.
    check(column?.type === "number" && !column.import?.rule.identifier, `aggregates.columns.${key}`);
    check(Array.isArray(names) && names.length > 0 && names.every((name) => TOTALS.includes(name)), `aggregates.columns.${key}`);
  }
  check(Array.isArray(scopes) && scopes.length > 0 && scopes.every((name) => SCOPES.includes(name)), "aggregates.scopes");
  // 한 목록으로 보는 표에는 쪽이 없다.
  check(!list || !scopes.includes("page"), "aggregates.scopes");
  check(position === "top" || position === "bottom", "aggregates.position");
  check(currencyKey === null || isName(currencyKey), "aggregates.currencyKey");
  return { columns: Object.fromEntries(given.map(([key, names]) => [key, [...names]])), scopes: SCOPES.filter((name) => scopes.includes(name)), position, currencyKey };
}

export function readLive(live) {
  if (live === undefined || live === null) return readLive({});
  check(isObject(live), "live");
  const { apply = "now", interval = 1000, highlight = {}, duration = 2000, pace = 100, background = 5000, limit = 10_000 } = live;
  check(["now", "batch", "manual"].includes(apply), "live.apply");
  check(Number.isFinite(interval) && interval >= 0, "live.interval");
  check(Number.isFinite(duration) && duration >= 0, "live.duration");
  for (const [name, value] of Object.entries({ pace, background })) check(Number.isFinite(value) && value >= 0, `live.${name}`);
  check(isCount(limit) && limit > 0, "live.limit");
  check(isObject(highlight), "live.highlight");
  const shown = { cells: true, added: true, removed: true, before: false, at: false, by: false };
  for (const name of Object.keys(highlight)) {
    check(Object.hasOwn(shown, name), `live.highlight.${name}`);
    shown[name] = flag(highlight[name], shown[name], `live.highlight.${name}`);
  }
  return { apply, interval, duration, pace, background, limit, highlight: shown, follow: flag(live.follow, false, "live.follow"), animate: readFunction(live.animate, "live.animate") };
}

export function readStatusItems(items = ["selected", "cells", "stats", "changes", "loadedAt", "connection"]) {
  check(Array.isArray(items), "statusItems");
  items.forEach((name, index) => check(Object.hasOwn(STATUS_ITEMS, name), `statusItems[${index}]`));
  return [...new Set(items)];
}

// ── 메서드의 값 ───────────────────────────────────────────────

export function readChanges(changes) {
  check(Array.isArray(changes), "changes");
  return changes.map((change, index) => {
    const path = `changes[${index}]`;
    check(isObject(change), path);
    const { type, key, values = {}, version = null, at = null, by = null } = change;
    check(["update", "add", "remove"].includes(type), `${path}.type`);
    check(isName(key), `${path}.key`);
    check(isObject(values), `${path}.values`);
    return { type, key, values: { ...values }, version, at, by };
  });
}
