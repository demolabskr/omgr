// 피벗의 옵션과 구성의 검사. 규약은 docs/grouping.md다.

import { OmgrError } from "./core.js";
import { KINDS, kindFits, readBy, readCalendar, sameBy } from "./options-group.js";
import { readOptions } from "./options.js";
import { readFunction } from "./registry.js";
import { readViews } from "./options-screen.js";
import { readValueFormat } from "./region.js";

/** 원본을 보이는 방법 */
export const DETAILS = ["modal", "page", "replace", "below", "event"];
export const AREAS = ["rows", "columns", "values", "filters"];
/** 원본 행의 수를 세는 값. 열이 없다. */
export const ROWS = Object.freeze({ key: null, kind: "rows" });
/** 계산 필드의 키 앞부분 */
const CALCULATED = "calc:";
const MAX_CALCULATED = 20;
const MAX_VALUES = 20;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";
/** 저장한 형식에는 읽을 때 붙인 `kind`가 있다. */
const readFormat = (format, path) => {
  if (format === null || format === undefined) return null;
  check(isObject(format), path);
  const { kind: _, ...given } = format;
  return readValueFormat(given, "number", path);
};
const isEdge = (value) => value === null || typeof value === "string" || Number.isFinite(value);

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

export const calculatedKey = (id) => `${CALCULATED}${id}`;
export const isCalculated = (key) => typeof key === "string" && key.startsWith(CALCULATED);

/** 행마다 계산한 필드는 여느 숫자 열처럼 쓴다. */
export function withCalculated(columns, calculated) {
  const made = calculated.filter(({ mode }) => mode === "row").map(({ id, title, format }) => ({
    key: calculatedKey(id), title, type: "number", format, cell: null, options: null, groupable: true, grouping: {}, calculated: true, pivot: null,
  }));
  return [...columns, ...made];
}

function readCalculated(list, path) {
  if (list === undefined) return [];
  check(Array.isArray(list) && list.length <= MAX_CALCULATED, path);
  const read = list.map((item, at) => {
    const here = `${path}[${at}]`;
    check(isObject(item), here);
    const { id = `c${at + 1}`, title, expr, mode = "after", format = null } = item;
    check(isText(id), `${here}.id`);
    check(isText(title), `${here}.title`);
    check(isText(expr), `${here}.expr`);
    check(mode === "row" || mode === "after", `${here}.mode`);
    return { id, title, expr, mode, format: readFormat(format, `${here}.format`) };
  });
  read.forEach(({ id }, at) => check(!read.slice(0, at).some((other) => other.id === id), `${path}[${at}].id`));
  return read;
}

function readValue(item, columns, calculated, path) {
  const given = typeof item === "string" ? { key: item } : item;
  check(isObject(given), path);
  const { key = null, format = null } = given;
  const shape = readFormat(format, `${path}.format`);
  const after = calculated.find(({ id, mode }) => mode === "after" && calculatedKey(id) === key);
  if (after) return { key, kind: "after", format: shape };
  if (key === null) {
    check(given.kind === undefined || given.kind === "rows", `${path}.kind`);
    return { ...ROWS, format: shape };
  }
  const column = columns.find((other) => other.key === key);
  check(column !== undefined && allows(column, "values"), `${path}.key`);
  const { kind = kindsOf(column)[0] } = given;
  check(KINDS.includes(kind) && kindsOf(column).includes(kind), `${path}.kind`);
  return { key, kind, format: shape };
}

function readFilter(item, columns, path) {
  check(isObject(item), path);
  const { key, values = null, from = null, to = null } = item;
  const column = columns.find((other) => other.key === key);
  check(column !== undefined && column.filterable && allows(column, "filters"), `${path}.key`);
  check(values === null || (Array.isArray(values) && values.every((value) => value === null || typeof value === "string")), `${path}.values`);
  check(isEdge(from) && isEdge(to), path);
  const ranged = isRanged(column);
  return ranged ? { key, values: null, from, to } : { key, values: values && [...new Set(values)], from: null, to: null };
}

/** 값을 고르는 대신 범위를 적는 열 */
export const isRanged = ({ type }) => type === "number" || type === "date";

/** 그 필드에 쓸 수 있는 집계. 첫째가 기본이다. */
export function kindsOf(column) {
  const allowed = column.pivot?.kinds ?? KINDS;
  const fit = allowed.filter((kind) => kindFits(kind, column.type));
  return column.pivot?.kinds || column.type === "number" ? fit : ["count", ...fit.filter((kind) => kind !== "count")];
}

/** 그 필드를 그 영역에 놓을 수 있는지 */
export function allows(column, area) {
  if (column.pivot?.areas && !column.pivot.areas.includes(area)) return false;
  if (area === "filters") return !column.calculated && column.filterable;
  return area === "values" ? kindsOf(column).length > 0 : column.groupable !== false;
}

/** `lost`를 주면 읽지 못한 것을 던지는 대신 그 키를 담고 뺀다. */
export function readPivot(given, base, path = "pivot", lost = null) {
  check(isObject(given), path);
  const pick = (list, read, name) => {
    if (list === undefined) return [];
    check(Array.isArray(list), `${path}.${name}`);
    return list.flatMap((item, at) => {
      if (!lost) return [read(item, `${path}.${name}[${at}]`)];
      try {
        return [read(item, `${path}.${name}[${at}]`)];
      } catch {
        lost.push(typeof item === "string" ? item : item?.key ?? null);
        return [];
      }
    });
  };
  let calculated;
  try {
    calculated = readCalculated(given.calculated, `${path}.calculated`);
  } catch (error) {
    if (!lost) throw error;
    calculated = [];
  }
  // 볼 수 없는 필드로 계산한 값은 낼 수 없다.
  if (lost) {
    calculated = calculated.filter(({ title, expr, mode }) => {
      const usable = namesIn(expr).every((name) => known(name, mode, base));
      if (!usable) lost.push(title);
      return usable;
    });
  }
  const columns = withCalculated(base, calculated);
  const axis = (item, at) => {
    const by = readBy(item, columns, at);
    check(allows(columns.find(({ key }) => key === by.key), "rows"), `${at}.key`);
    return by;
  };
  const rows = pick(given.rows, axis, "rows");
  const across = pick(given.columns, axis, "columns");
  const all = [...rows, ...across];
  // 같은 기준을 두 번 쓰면 늘 같은 자리만 찬다.
  all.forEach((by, at) => check(!all.slice(0, at).some((other) => sameBy(other, by)), `${path}.${at < rows.length ? `rows[${at}]` : `columns[${at - rows.length}]`}.key`));
  const values = pick(given.values, (item, at) => readValue(item, columns, calculated, at), "values");
  check(values.length <= MAX_VALUES, `${path}.values`);
  const filters = pick(given.filters, (item, at) => readFilter(item, columns, at), "filters");
  filters.forEach(({ key }, at) => check(!filters.slice(0, at).some((other) => other.key === key), `${path}.filters[${at}].key`));
  const totals = readTotals(given.totals, `${path}.totals`);
  return { rows, columns: across, values, filters, calculated, totals };
}

function readTotals(totals, path) {
  if (totals === undefined || totals === true) return { rows: true, columns: true };
  if (totals === false) return { rows: false, columns: false };
  check(isObject(totals), path);
  const { rows = true, columns = true } = totals;
  check(typeof rows === "boolean" && typeof columns === "boolean", path);
  return { rows, columns };
}

/** 식에 든 이름 */
export const namesIn = (expr) => [...expr.matchAll(/\[([^\]]*)\]/g)].map(([, name]) => name.trim());

/** 집계한 값의 이름: `열:집계`. 원본 행의 수는 `:rows`다. */
export const valueName = ({ key, kind }) => `${key ?? ""}:${kind}`;
export function readValueName(name) {
  const at = name.lastIndexOf(":");
  return at < 0 ? null : { key: name.slice(0, at) || null, kind: name.slice(at + 1) };
}

function known(name, mode, columns) {
  if (mode === "row") return columns.some(({ key, type }) => key === name && type === "number");
  const value = readValueName(name);
  if (value === null) return false;
  if (value.key === null) return value.kind === "rows";
  const column = columns.find(({ key }) => key === value.key);
  // 행마다 계산한 필드도 집계해서 쓸 수 있다.
  return isCalculated(value.key) ? NUMBERS.includes(value.kind) : column !== undefined && kindsOf(column).includes(value.kind);
}
const NUMBERS = KINDS.filter((kind) => kindFits(kind, "number"));

function readDetail(detail, { local, loadDetail }) {
  if (detail === null || detail === false) return null;
  const given = typeof detail === "string" ? { open: detail } : detail ?? { open: "modal" };
  check(isObject(given), "detail");
  const { open = "modal", grid = {} } = given;
  check(DETAILS.includes(open), "detail.open");
  check(isObject(grid), "detail.grid");
  const href = readFunction(given.href, "detail.href");
  check(open !== "page" || href !== null, "detail.href");
  // 이벤트만 보내는 피벗은 원본을 받을 길이 없어도 된다.
  if (open !== "event" && !local && loadDetail === null) {
    check(detail === undefined, "loadDetail");
    return null;
  }
  return { open, href, grid };
}

const GRID = ["theme", "density", "locale", "messages", "region", "components", "icons", "motion", "audit", "watermark"];

/** `createPivot`에 준 옵션 */
export function readPivotOptions(options) {
  check(isObject(options), "options");
  const { fields, rows = null, rowKey = "id", label = null, storage = null, panel = true, limits = {}, permissions = {}, height = 560 } = options;
  check(Array.isArray(fields) && fields.length > 0, "fields");
  const loadPivot = readFunction(options.loadPivot, "loadPivot");
  const loadDetail = readFunction(options.loadDetail, "loadDetail");
  const loadRows = readFunction(options.loadRows, "loadRows");
  check([rows, loadPivot, loadRows].filter((source) => source !== null).length === 1, "loadPivot");
  const local = loadPivot === null;
  const shared = Object.fromEntries(GRID.filter((name) => options[name] !== undefined).map((name) => [name, options[name]]));
  const source = local ? { ...(rows ? { rows } : { loadRows }) } : { loadPage: async () => ({ rows: [], total: 0, page: 1, pageSize: 30, resultId: "" }) };
  // 필드의 규칙은 표의 열과 같다.
  const base = readOptions({ ...shared, ...source, columns: fields.map(({ pivot: _, ...column }) => column), rowKey, label, storage, group: true });
  base.columns.forEach((column, at) => {
    const { pivot = null } = fields[at];
    check(pivot === null || pivot === false || isObject(pivot), `fields[${at}].pivot`);
    if (isObject(pivot)) {
      check(pivot.areas === undefined || (Array.isArray(pivot.areas) && pivot.areas.every((area) => AREAS.includes(area))), `fields[${at}].pivot.areas`);
      check(pivot.kinds === undefined || (Array.isArray(pivot.kinds) && pivot.kinds.length > 0 && pivot.kinds.every((kind) => KINDS.includes(kind) && kindFits(kind, column.type))), `fields[${at}].pivot.kinds`);
    }
    // `rows`와 `columns`는 언제나 함께 쓴다.
    column.pivot = pivot === false ? { areas: [] } : pivot && { ...pivot, ...(pivot.areas ? { areas: pivot.areas.flatMap((area) => (area === "columns" ? ["rows"] : [area])) } : {}) };
  });
  check(["open", true, false].includes(panel), "panel");
  check(isObject(limits), "limits");
  const most = { rows: 5_000, columns: 200, ...limits };
  for (const name of ["rows", "columns"]) check(Number.isSafeInteger(most[name]) && most[name] > 0, `limits.${name}`);
  check(isObject(permissions), "permissions");
  for (const [name, value] of Object.entries(permissions)) check(["detail", "copy", "export", "print", "share"].includes(name) && typeof value === "boolean", `permissions.${name}`);
  check(options.initialState === undefined || options.initialState === null || isObject(options.initialState), "initialState");
  return {
    base, local, loadPivot, loadDetail, given: options, shared, panel, limits: most, height,
    calendar: readCalendar(options, "options"),
    pivot: readPivot(options.pivot ?? {}, base.columns),
    initial: options.initialState ?? null,
    detail: readDetail(options.detail, { local, loadDetail }),
    permissions: { detail: true, copy: true, export: true, print: true, share: true, ...permissions },
    views: readViews(options.views, base.storage),
  };
}
