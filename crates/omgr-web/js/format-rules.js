// 조건부 서식 규칙의 검사, 적용과 저장 형식. DOM을 모른다.
// 판정은 evaluateFormats(WebAssembly)가 하고, 어느 규칙의 모양을 쓸지만 여기서 정한다.

import { opsOf, readRule, typeOf } from "./condition-model.js";
import { OmgrError } from "./core.js";
import { cellValue } from "./sources.js";

export const TONES = ["neutral", "info", "success", "warning", "danger"];
/** 열 전체의 값을 기준으로 삼는 방식 */
const SCOPED = ["top", "bottom", "average", "duplicate", "unique", "scale", "bar", "steps"];
const SHOWS = ["scale", "bar", "arrows", "signals"];
const MAX_COUNT = 0xffffffff;

function reject(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";

/* 검사 */

/** 값 비교 조건. 자료형에 맞는 값만 받고 쓰지 않는 값이 있으면 거절한다. */
function readCompare(when, column, check, path) {
  const type = typeOf(column);
  const { op } = when;
  check(opsOf(column).includes(op), `${path}.op`);
  const result = { op };
  const has = (name) => when[name] !== undefined && when[name] !== null;
  const single = !["in", "empty", "notEmpty"].includes(op);
  check(single || !has("value"), `${path}.value`);
  check(op === "between" || !has("to"), `${path}.to`);
  check(op === "in" || !has("values"), `${path}.values`);
  check(!when.includeChildren || (op === "in" && type === "org"), `${path}.includeChildren`);
  if (op === "in") {
    check(Array.isArray(when.values) && when.values.length > 0 && when.values.every(isText), `${path}.values`);
    result.values = [...when.values];
    if (when.includeChildren) result.includeChildren = true;
  } else if (single) {
    for (const name of op === "between" ? ["value", "to"] : ["value"]) {
      const value = when[name];
      check(typeof value === (type === "number" ? "number" : "string") && (type !== "number" || Number.isFinite(value)), `${path}.${name}`);
      result[name] = value;
    }
    const { error } = readRule({ key: column.key, op, value: String(result.value), to: String(result.to) }, column);
    check(!error, `${path}.${error?.field}`);
  }
  return result;
}

function readWhen(when, column, check, path) {
  if (typeof when === "function") return when;
  if (when === "duplicate" || when === "unique") return when;
  check(isObject(when), path);
  const kinds = ["op", "top", "bottom", "average"].filter((name) => when[name] !== undefined);
  check(kinds.length === 1, path);
  const [kind] = kinds;
  if (kind === "op") return readCompare(when, column, check, path);
  check(typeOf(column) === "number", `${path}.${kind}`);
  const value = when[kind];
  const valid = kind === "average"
    ? value === "above" || value === "below"
    : Number.isSafeInteger(value) && value > 0 && value <= MAX_COUNT;
  check(valid, `${path}.${kind}`);
  return { [kind]: value };
}

function readStyle(style, check, path) {
  check(isObject(style), path);
  const result = {};
  const { tone, bold, color, background } = style;
  if (tone !== undefined) {
    check(TONES.includes(tone), `${path}.tone`);
    result.tone = tone;
  }
  if (bold !== undefined) {
    check(typeof bold === "boolean", `${path}.bold`);
    result.bold = bold;
  }
  for (const [name, value] of Object.entries({ color, background })) {
    if (value === undefined) continue;
    check(isText(value), `${path}.${name}`);
    result[name] = value;
  }
  return result;
}

function readFormat(rule, byKey, check, path) {
  check(isObject(rule), path);
  const { id, column: key, target = "cell", enabled = true, locked = false, when, show, style, tone, label } = rule;
  check(isText(id), `${path}.id`);
  const column = byKey.get(key);
  check(column, `${path}.column`);
  check(target === "cell" || target === "row", `${path}.target`);
  check(typeof enabled === "boolean", `${path}.enabled`);
  check(typeof locked === "boolean", `${path}.locked`);
  const result = { id, column: key, target, enabled, locked };
  check((when === undefined) !== (show === undefined), `${path}.when`);
  if (show !== undefined) {
    check(SHOWS.includes(show) && typeOf(column) === "number", `${path}.show`);
    // 농도, 막대와 아이콘은 그 열의 값을 그리므로 행 전체에 쓸 수 없다.
    check(target === "cell", `${path}.target`);
    result.show = show;
    if (tone !== undefined) {
      check((show === "scale" || show === "bar") && TONES.includes(tone), `${path}.tone`);
      result.tone = tone;
    }
    return result;
  }
  result.when = readWhen(when, column, check, `${path}.when`);
  if (typeof when === "function") {
    check(isText(label), `${path}.label`);
    result.label = label;
  }
  result.style = readStyle(style, check, `${path}.style`);
  return result;
}

/** 검사를 마친 새 배열을 돌려준다. 빠진 `target`, `enabled`, `locked`는 채운다. */
export function readFormats(rules, columns, { check = reject, path = "formats" } = {}) {
  check(Array.isArray(rules), path);
  const byKey = new Map(columns.map((column) => [column.key, column]));
  const ids = new Set();
  return rules.map((rule, index) => {
    const result = readFormat(rule, byKey, check, `${path}[${index}]`);
    check(!ids.has(result.id), `${path}[${index}].id`);
    ids.add(result.id);
    return result;
  });
}

/* 적용 */

function fieldOf(column) {
  const type = typeOf(column);
  const parents = type === "org"
    ? Object.fromEntries((column.options ?? []).filter(({ parent }) => parent).map(({ value, parent }) => [value, parent]))
    : {};
  return { key: column.key, type, searchable: false, filterable: true, sortable: false, parents };
}

function testOf({ when, show }) {
  if (show) return show === "arrows" || show === "signals" ? "steps" : show;
  if (typeof when === "string") return when;
  return "op" in when ? { rule: when } : when;
}

const nameOf = (test) => (typeof test === "string" ? test : Object.keys(test)[0]);

/** 셀 하나가 아니라 여러 행을 견주어 정하는 규칙인지 */
export const isScoped = (rule) => typeof rule.when !== "function" && SCOPED.includes(nameOf(testOf(rule)));

/** 선언한 규칙의 판정을 한 번에 구한다. 함수 규칙의 자리는 비워 둔다. */
function judge(rules, { columnsByKey, rows, scopeOf, marksOf, evaluate }) {
  // 같은 열의 값은 규칙이 여럿이어도 한 번만 글자로 바꾼다.
  const cells = new Map();
  const scopes = new Map();
  const cellsOf = (key) => {
    if (!cells.has(key)) cells.set(key, JSON.stringify(rows.map((row) => cellValue(row[key]))));
    return cells.get(key);
  };
  const scopeJson = (key) => {
    if (!scopes.has(key)) scopes.set(key, JSON.stringify(scopeOf(key)?.map(cellValue) ?? null));
    return scopes.get(key);
  };
  const judged = new Map();
  const declared = rules.filter((rule) => {
    if (typeof rule.when === "function") return false;
    // 자료를 가진 쪽이 전체를 기준으로 이미 판정했으면 그것을 쓴다.
    const marks = marksOf && isScoped(rule) ? marksOf(rule.column, JSON.stringify(testOf(rule))) : null;
    if (marks) judged.set(rule, marks);
    return !marks;
  });
  if (declared.length === 0) return judged;
  const requests = declared.map((rule) => {
    const test = testOf(rule);
    const scope = isScoped(rule) ? scopeJson(rule.column) : "null";
    const field = JSON.stringify(fieldOf(columnsByKey.get(rule.column)));
    return `{"field":${field},"test":${JSON.stringify(test)},"scope":${scope},"cells":${cellsOf(rule.column)}}`;
  });
  const results = JSON.parse(evaluate(`[${requests.join(",")}]`));
  declared.forEach((rule, index) => judged.set(rule, results[index]));
  return judged;
}

/** 함수 조건. 던진 셀은 맞지 않은 것으로 보고 규칙마다 한 번만 알린다. */
function call(rule, rows, failed) {
  let reported = false;
  return rows.map((row) => {
    try {
      return rule.when(row[rule.column], row) === true ? true : null;
    } catch (error) {
      if (!reported) failed(error);
      reported = true;
      return null;
    }
  });
}

/** 규칙 하나가 맞은 셀에 내놓는 모양 */
function lookOf(rule, mark) {
  if (rule.show === "scale") return { scale: { ratio: mark, tone: rule.tone ?? "info" } };
  if (rule.show === "bar") return { bar: { from: mark[0], to: mark[1], tone: rule.tone ?? "info" } };
  if (rule.show) return { icon: { set: rule.show, step: mark.step } };
  return rule.style;
}

/** 비어 있는 자리만 채운다. 바탕, 글자색, 굵기, 막대와 아이콘은 서로 다른 자리다. */
function claim(taken, { tone, background, scale, color, bold, bar, icon }) {
  const added = {};
  if (!taken.fill && (tone !== undefined || background !== undefined || scale !== undefined)) {
    taken.fill = true;
    if (tone !== undefined) added.tone = tone;
    if (background !== undefined) added.background = background;
    if (scale !== undefined) added.scale = scale;
  }
  for (const [name, value] of Object.entries({ color, bold: bold || undefined, bar, icon })) {
    if (value === undefined || taken[name]) continue;
    taken[name] = true;
    added[name] = value;
  }
  return added;
}

/**
 * 행마다 `{ row: Look | null, cells: Map<열 키, Look> }`를 돌려준다.
 * `columns`는 보이는 열, `allowed`는 볼 수 있는 열의 키다. 숨긴 열의 규칙도 행 전체에는 쓴다.
 */
export function applyFormats({ rules, columns, allowed, columnsByKey, rows, scopeOf, marksOf = null, evaluate, failed }) {
  const shown = new Set(columns);
  const viewable = new Set(allowed);
  const active = rules.filter((rule) => rule.enabled !== false
    && viewable.has(rule.column)
    && columnsByKey.has(rule.column)
    && (rule.target === "row" || shown.has(rule.column)));
  const result = rows.map(() => ({ row: null, cells: new Map() }));
  if (rows.length === 0 || active.length === 0) return result;

  let judged = new Map();
  try {
    judged = judge(active, { columnsByKey, rows, scopeOf, marksOf, evaluate });
  } catch (error) {
    failed(error);
  }
  const marks = active.map((rule) => (typeof rule.when === "function" ? call(rule, rows, failed) : judged.get(rule)));

  result.forEach((item, index) => {
    const rowTaken = {};
    const cellTaken = new Map();
    active.forEach((rule, at) => {
      const mark = marks[at]?.[index];
      if (mark === null || mark === undefined) return;
      if (rule.target === "row") {
        const added = claim(rowTaken, rule.style);
        if (Object.keys(added).length > 0) item.row = { ...item.row, ...added };
        return;
      }
      if (!cellTaken.has(rule.column)) cellTaken.set(rule.column, {});
      const taken = cellTaken.get(rule.column);
      // 앞선 행 규칙이 차지한 자리는 셀에서 덮어쓰지 않는다.
      for (const name of Object.keys(rowTaken)) taken[name] = true;
      const added = claim(taken, lookOf(rule, mark));
      if (Object.keys(added).length > 0) item.cells.set(rule.column, { ...item.cells.get(rule.column), ...added });
    });
  });
  return result;
}

/* 저장 */

/**
 * 함수 규칙과 잠긴 규칙은 순서와 켬 여부만 남긴다. 정의는 옵션에서 되찾는다.
 * `allowed`를 주면 볼 수 없는 열의 조건은 남기지 않는다. 옵션에 있던 규칙은 이름만 남겨 되찾게 한다.
 */
export function saveFormats(rules, allowed = null, initial = []) {
  const known = new Set(initial.map(({ id }) => id));
  return rules.flatMap((rule) => {
    const brief = { id: rule.id, enabled: rule.enabled !== false };
    if (allowed && !allowed.includes(rule.column)) return known.has(rule.id) ? [brief] : [];
    return [typeof rule.when === "function" || rule.locked ? brief : structuredClone(rule)];
  });
}

/** 저장한 항목 하나를 규칙으로 되돌린다. 쓸 수 없으면 null이다. */
function revive(entry, original, columns) {
  if (original?.locked) return original;
  const declared = entry.when !== undefined || entry.show !== undefined;
  if (typeof original?.when === "function" || !declared) {
    return original && { ...original, enabled: typeof entry.enabled === "boolean" ? entry.enabled : original.enabled };
  }
  try {
    return readFormats([{ ...entry, locked: false }], columns)[0];
  } catch {
    // 저장값이 깨졌으면 옵션의 규칙을 쓴다.
    return original ?? null;
  }
}

/**
 * 저장한 순서대로 규칙을 되살린다. `initial`은 옵션의 검사를 마친 규칙이다.
 * 잠긴 규칙은 사이를 건너갈 수 없는 벽이다. 처음부터 있던 규칙은 벽의 같은 쪽에 남고 새로 만든 규칙은 마지막 구간에 둔다.
 */
export function restoreFormats(saved, initial, columns) {
  if (!Array.isArray(saved)) return [...initial];
  const originals = new Map(initial.map((rule) => [rule.id, rule]));
  const walls = initial.filter((rule) => rule.locked);
  const sections = new Map();
  let count = 0;
  for (const rule of initial) {
    if (rule.locked) count += 1;
    else sections.set(rule.id, count);
  }

  const seen = new Set();
  const parts = Array.from({ length: walls.length + 1 }, () => []);
  for (const entry of saved) {
    if (!isObject(entry) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    const original = originals.get(entry.id);
    if (original?.locked) continue;
    const rule = revive(entry, original, columns);
    if (rule) parts[sections.get(rule.id) ?? walls.length].push(rule);
  }

  // 함수 규칙은 사용자가 지울 수 없으므로 저장값에 없어도 앞 규칙의 뒤에 넣는다.
  initial.forEach((rule, index) => {
    if (rule.locked || typeof rule.when !== "function" || seen.has(rule.id)) return;
    const part = parts[sections.get(rule.id)];
    const before = new Set(initial.slice(0, index).map(({ id }) => id));
    part.splice(part.findLastIndex(({ id }) => before.has(id)) + 1, 0, rule);
  });
  return parts.flatMap((part, index) => (index < walls.length ? [...part, walls[index]] : part));
}
