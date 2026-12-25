// 수식의 옵션 검사

import { OmgrError } from "./core.js";
import { readFunction } from "./registry.js";

/** 정확히 중간인 값과 방향을 다루는 여섯 가지 방식 */
export const ROUNDINGS = Object.freeze(["halfUp", "halfEven", "up", "down", "ceiling", "floor"]);
/** 식과 함께 저장할 수 있는 정보 */
export const FORMULA_EXTRAS = Object.freeze(["refs", "error", "calculatedAt", "version", "engine"]);
/** 식을 적을 수 있는 편집기 */
const WRITABLE = ["text", "number", "currency", "percent"];
const STORES = ["both", "source", "result"];
const LIMITS = ["length", "depth", "arguments", "cells", "operations", "formulaTime", "totalTime"];
const DIGITS_MOST = 28;

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isName = (value) => typeof value === "string" && value !== "";

function flag(value, fallback, path) {
  check(value === undefined || typeof value === "boolean", path);
  return value ?? fallback;
}

/** 참거짓이나 셀마다 답하는 함수 */
function rule(value, fallback, path) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "boolean") return value;
  return readFunction(value, path);
}

function readNumeric(numeric, path) {
  if (numeric === undefined || numeric === null) return null;
  check(isObject(numeric), path);
  const { digits = null, rounding = "halfUp" } = numeric;
  check(digits === null || (Number.isSafeInteger(digits) && Math.abs(digits) <= DIGITS_MOST), `${path}.digits`);
  check(ROUNDINGS.includes(rounding), `${path}.rounding`);
  return { decimal: flag(numeric.decimal, false, `${path}.decimal`), digits, rounding };
}

/** 열의 `formula`, `formulas`와 `numeric`. `result`는 앞서 읽은 열이다. */
export function readColumnFormula(column, result, path) {
  const { formula = null } = column;
  check(formula === null || (isName(formula) && formula.trim().startsWith("=")), `${path}.formula`);
  // 계산 열은 값을 따로 적지 않는다.
  check(formula === null || (result.editable === false && column.formulas === undefined), `${path}.editable`);
  const formulas = rule(column.formulas, false, `${path}.formulas`);
  check(formulas === false || (result.editable !== false && WRITABLE.includes(result.editor?.kind)), `${path}.formulas`);
  return { formula, formulas, numeric: readNumeric(column.numeric, `${path}.numeric`) };
}

function readNames(names, columns) {
  check(isObject(names), "formulas.names");
  return Object.entries(names).map(([name, target]) => {
    const path = `formulas.names.${name}`;
    check(/^[\p{L}_][\p{L}\p{N}_.]*$/u.test(name) && isObject(target), path);
    const { columns: keys, rows = null } = target;
    check(Array.isArray(keys) && keys.length > 0 && keys.every((key) => columns.some((column) => column.key === key)), `${path}.columns`);
    check(rows === null || (Array.isArray(rows) && rows.length > 0 && rows.every(isName)), `${path}.rows`);
    return { name, columns: [...keys], rows: rows && [...rows] };
  });
}

/** 표나 표를 돌려주는 함수. 나중에 만들 표는 함수로 잇는다. */
function readGrids(grids) {
  check(isObject(grids), "formulas.grids");
  for (const [name, grid] of Object.entries(grids)) {
    const path = `formulas.grids.${name}`;
    check(/^[\p{L}_][\p{L}\p{N}_.]*$/u.test(name) && (typeof grid === "function" || typeof grid?.getState === "function"), path);
  }
  return { ...grids };
}

function readErrors(errors, isLabel) {
  check(isObject(errors), "formulas.errors");
  return Object.fromEntries(Object.entries(errors).map(([code, error]) => {
    const path = `formulas.errors.${code}`;
    check(/^#[A-Z0-9_/]+[!?]$/.test(code) && isObject(error), path);
    check(isLabel(error.title), `${path}.title`);
    check(error.help === undefined || isLabel(error.help), `${path}.help`);
    return [code, { title: error.title, help: error.help ?? "" }];
  }));
}

function readLimits(limits) {
  check(isObject(limits), "formulas.limits");
  for (const [name, value] of Object.entries(limits)) {
    check(LIMITS.includes(name), `formulas.limits.${name}`);
    check(name.endsWith("Time") ? Number.isFinite(value) && value >= 0 : Number.isSafeInteger(value) && value > 0, `formulas.limits.${name}`);
  }
  return { ...limits };
}

/** 수식을 쓰는 열이 없으면 null이다. 그러면 수식 엔진을 내려받지 않는다. */
export function readFormulas(formulas, columns, { rowKey, isLabel }) {
  const used = columns.some((column) => column.formula !== null || column.formulas !== false);
  if (formulas === undefined || formulas === null || formulas === false) {
    if (!used) return null;
    formulas = {};
  }
  check(isObject(formulas), "formulas");
  check(used, "formulas");
  const { field = "formulas", store = "both", extras = ["refs", "error"], mode = "auto", rounding = "halfUp", functions = null, names = {}, grids = {}, limits = {}, errors = {} } = formulas;
  check(isName(field) && field !== rowKey && !columns.some(({ key }) => key === field), "formulas.field");
  check(STORES.includes(store), "formulas.store");
  check(Array.isArray(extras), "formulas.extras");
  extras.forEach((name, index) => check(FORMULA_EXTRAS.includes(name), `formulas.extras[${index}]`));
  check(mode === "auto" || mode === "manual", "formulas.mode");
  check(ROUNDINGS.includes(rounding), "formulas.rounding");
  check(functions === null || (Array.isArray(functions) && functions.every(isName)), "formulas.functions");
  return {
    field, store, extras: [...new Set(extras)], mode, rounding, functions: functions && [...functions],
    strict: flag(formulas.strict, false, "formulas.strict"), coerce: flag(formulas.coerce, false, "formulas.coerce"), extend: flag(formulas.extend, false, "formulas.extend"),
    names: readNames(names, columns), grids: readGrids(grids), limits: readLimits(limits), errors: readErrors(errors, isLabel),
    bar: flag(formulas.bar, true, "formulas.bar"), addresses: flag(formulas.addresses, true, "formulas.addresses"),
    view: rule(formulas.view, true, "formulas.view"), edit: rule(formulas.edit, true, "formulas.edit"),
  };
}
