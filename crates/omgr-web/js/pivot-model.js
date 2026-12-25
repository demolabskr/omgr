// 피벗의 구성에서 요청을 만들고 결과를 표의 행과 열로 바꾼다. DOM은 모른다.

import { byText, groupText, measureText, wireBy } from "./group-text.js";
import { calculatedKey, isRanged, readValueName, ROWS, valueName } from "./options-pivot.js";
import { formatValue } from "./region.js";

/** 결과 표의 맨 앞 열과 전체 합계의 행 */
export const NAME = "name";
export const TOTAL = "total";
const isObject = (value) => typeof value === "object" && value !== null;

/** 그 값의 이름. 식에서도 이 이름을 쓴다. */
export function valueText({ key, kind }, view) {
  if (key === null) return view.t("pivotCount");
  const after = kind === "after" ? view.calculated.find(({ id }) => calculatedKey(id) === key) : null;
  if (after) return after.title;
  return view.t("groupMeasure", { title: view.columnsByKey.get(key)?.title ?? key, kind: view.t(`groupKind.${kind}`) });
}

/** 식의 이름을 화면의 이름으로, 화면의 이름을 식의 이름으로 바꾼다. 모르는 이름은 그대로 둔다. */
const swapNames = (expr, find) => expr.replace(/\[([^\]]*)\]/g, (whole, name) => {
  const found = find(name.trim());
  return found === undefined ? whole : `[${found}]`;
});

/** 식에 쓸 수 있는 이름: 식의 이름 → 화면의 이름 */
export function namesFor(mode, columns, kindsOf, view) {
  const numbers = columns.filter(({ type }) => type === "number");
  if (mode === "row") return new Map(numbers.filter(({ calculated }) => !calculated).map(({ key, title }) => [key, title]));
  return new Map([[valueName(ROWS), valueText(ROWS, view)], ...columns.flatMap((column) => kindsOf(column).filter((kind) => !["min", "max", "first", "last"].includes(kind) || column.type === "number")
    .map((kind) => [valueName({ key: column.key, kind }), valueText({ key: column.key, kind }, view)]))]);
}
export const exprText = (expr, names) => swapNames(expr, (name) => names.get(name));
export const exprOf = (text, names) => swapNames(text, (name) => [...names].find(([, shown]) => shown === name)?.[0]);

/** 필터 영역을 조회 조건으로 바꾼다. */
export function conditionOf(filters, columns) {
  const list = filters.flatMap(({ key, values, from, to }) => {
    const column = columns.find((other) => other.key === key);
    if (isRanged(column)) {
      const [has, ends] = [from !== null && from !== "", to !== null && to !== ""];
      if (!has && !ends) return [];
      if (has && ends) return [{ key, op: "between", value: from, to }];
      if (column.type === "date") return [{ key, op: has ? "onOrAfter" : "onOrBefore", value: has ? from : to }];
      return [{ key, op: has ? "gte" : "lte", value: has ? from : to }];
    }
    if (values === null) return [];
    const named = values.filter((value) => value !== null);
    const parts = [...(named.length > 0 ? [{ key, op: "in", values: named }] : []), ...(values.includes(null) ? [{ key, op: "empty" }] : [])];
    return parts.length === 1 ? parts : [{ any: parts }];
  });
  return list.length === 0 ? null : list.length === 1 ? list[0] : { all: list };
}

/** 고른 값이 하나도 없는 필터가 있으면 보일 것이 없다. */
export const isShut = (filters) => filters.some(({ values }) => values !== null && values.length === 0);

/** 핵심 로직이나 서버에 보낼 계획. 식에만 쓰는 집계도 함께 센다. */
export function planOf({ rows, columns, values, calculated }, { calendar, limits }) {
  const shown = values.length > 0 ? values : [ROWS];
  const measures = [];
  const place = ({ key, kind }) => {
    const at = measures.findIndex((other) => other.key === key && other.kind === kind);
    return at < 0 ? measures.push({ key, kind }) - 1 : at;
  };
  for (const value of shown) if (value.kind !== "after") place(value);
  const after = [];
  const spots = shown.map((value) => {
    if (value.kind !== "after") return place(value);
    const { expr } = calculated.find(({ id }) => calculatedKey(id) === value.key);
    after.push(swapNames(expr, (name) => {
      const wanted = readValueName(name);
      return wanted ? place(wanted) : undefined;
    }));
    return -after.length;
  });
  const used = new Set([...rows, ...columns, ...measures].map(({ key }) => key));
  return {
    plan: {
      rows: rows.map(wireBy), columns: columns.map(wireBy), values: measures.map(({ key, kind }) => (key === null ? { kind } : { key, kind })),
      calculated: calculated.filter(({ id, mode }) => mode === "row" && used.has(calculatedKey(id))).map(({ id, expr }) => ({ key: calculatedKey(id), expr })), after, calendar, limits,
    },
    /** 화면의 값마다 셀에서의 순번 */
    spots: spots.map((at) => (at < 0 ? measures.length - at - 1 : at)),
    shown,
  };
}

/** 값의 표시 형식. 적어 둔 것이 없으면 열의 형식을 따른다. */
function formatOf(value, view) {
  const { key, kind } = value;
  const after = kind === "after" ? view.calculated.find(({ id }) => calculatedKey(id) === key) : null;
  const own = value.format ?? after?.format ?? null;
  if (own) return own;
  if (after) return { kind: "number", maximumFractionDigits: 2 };
  if (["share", "shareParent"].includes(kind)) return { kind: "number", style: "percent", maximumFractionDigits: 1 };
  if (["rows", "count", "distinct", "duplicates"].includes(kind)) return { kind: "number", maximumFractionDigits: 0 };
  const column = view.columnsByKey.get(key);
  const whole = ["sum", "min", "max", "first", "last"].includes(kind);
  // 표시 형식이 없는 숫자 열도 집계는 자릿점을 찍는다.
  if (column?.type === "number" && !column.format) return { kind: "number", maximumFractionDigits: whole ? 10 : 2 };
  if (!isObject(column?.format) || column.format.kind !== "number") return null;
  return whole ? column.format : { ...column.format, maximumFractionDigits: Math.max(2, column.format.maximumFractionDigits ?? 0) };
}

/** 집계한 값의 글자. 계산할 수 없으면 줄표다. */
export function cellText(value, given, view) {
  if (given === null || given === undefined || given === "") return "–";
  const format = formatOf(value, view);
  if (format) return formatValue(format, given, view.options) ?? String(given);
  return measureText(view.columnsByKey.get(value.key) ?? { key: value.key }, value.kind, given, view) ?? "–";
}

const keyOf = (path) => JSON.stringify(path);
export const rowKeyOf = (path) => (path.length === 0 ? TOTAL : `r:${keyOf(path)}`);
const columnKeyOf = (path, at) => `v:${keyOf(path)}:${at}`;

/** 한 자리의 이름: `서울 › 도서` */
export function pathText(by, path, view) {
  return path.map((token, level) => groupText(by[level], token, view)).join(" › ");
}

/** 머리글이 잘리지 않을 만큼. 한글은 영문과 숫자보다 넓다. */
function widthOf(title, value, view) {
  const text = [...title].reduce((sum, letter) => sum + (letter.codePointAt(0) > 0x2e80 ? 14 : 8), 0);
  const money = isObject(formatOf(value, view)) && formatOf(value, view).style === "currency";
  return Math.min(Math.max(text + 56, money ? 140 : 100), 260);
}

/** 결과를 표의 옵션으로 바꾼다. `spotOf(행 키, 열 키)`는 그 셀의 자리를 돌려준다. */
export function gridOf(state, result, { shown, spots }, view) {
  const { t } = view;
  const { rows: down, columns: across, totals } = state;
  const wide = (path) => path.length > 0 || totals.columns || across.length === 0;
  // 상위 묶음은 하위의 뒤에 소계로 놓는다.
  const list = result.columns.map((heading, at) => ({ ...heading, at }));
  const cellsOf = new Map();
  const places = new Map(result.columns.map(({ path }, at) => [keyOf(path), at]));
  const column = (path, at, title) => {
    const key = columnKeyOf(path, at);
    const value = shown[at];
    const place = places.get(keyOf(path)) ?? -1;
    cellsOf.set(key, { path, at, place, value });
    return { key, title };
  };
  const columns = [];
  const add = (made) => { columns.push(made); return made.key; };
  const single = shown.length === 1;
  const under = (path, text) => (single ? [add(column(path, 0, text))]
    : [{ key: `g:${keyOf(path)}:v`, title: text, collapsible: false, children: shown.map((value, at) => add(column(path, at, valueText(value, view)))) }]);
  const branch = (parent) => list.filter(({ path }) => path.length === parent.length + 1 && parent.every((token, level) => token === path[level])).flatMap(({ path, leaf }) => {
    const text = groupText(across[path.length - 1], path.at(-1), view);
    if (leaf) return under(path, text);
    const inside = branch(path);
    return [{ key: `g:${keyOf(path)}`, title: text, children: [...inside, ...(totals.columns ? under(path, t("pivotSubtotal")) : [])] }];
  });
  let groups = [];
  if (across.length === 0) shown.forEach((value, at) => add(column([], at, valueText(value, view))));
  else {
    const inside = branch([]);
    const title = [across.map((by) => byText(by, view)).join(" › "), single ? valueText(shown[0], view) : null].filter(Boolean).join(" · ");
    const total = totals.columns ? under([], t("pivotTotal")) : [];
    // 조건에 맞는 행이 없으면 묶을 열도 없다.
    if (inside.length > 0) groups = [{ key: "axis", title, collapsible: false, children: inside }, ...total.filter(isObject)];
  }
  const made = result.rows.flatMap(({ path, leaf }, row) => {
    if (path.length === 0 && !(totals.rows || down.length === 0)) return [];
    const cells = result.cells[row] ?? [];
    const values = Object.fromEntries([...cellsOf].map(([key, { place, at }]) => [key, cells[place]?.[spots[at]] ?? null]));
    return [{
      key: rowKeyOf(path), parent: path.length > 1 ? rowKeyOf(path.slice(0, -1)) : null,
      [NAME]: path.length === 0 ? t("pivotTotal") : groupText(down[path.length - 1], path.at(-1), view), leaf, ...values,
    }];
  });
  const numbers = columns.filter(({ key }) => wide(cellsOf.get(key).path)).map(({ key, title }) => {
    const { value } = cellsOf.get(key);
    const format = formatOf(value, view);
    return {
      key, title, type: "number", width: widthOf(title, value, view), align: "end", filterable: false,
      // 고른 열의 값이 숫자가 아니면 그 열의 규칙으로 적는다.
      format: format ? plainFormat(format) : (given) => (given === null ? "" : cellText(value, given, view)),
    };
  });
  return {
    columns: [{ key: NAME, title: down.length > 0 ? down.map((by) => byText(by, view)).join(" › ") : t("pivotAll"), width: 240, pin: "left", hideable: false, movable: false, searchable: false, filterable: false }, ...numbers],
    columnGroups: groups,
    rows: made,
    spotOf(key, name) {
      const row = result.rows.find(({ path }) => rowKeyOf(path) === key);
      const cell = cellsOf.get(name);
      if (!row || !cell) return null;
      const given = result.cells[result.rows.indexOf(row)]?.[cell.place] ?? [];
      return given.length === 0 ? null : { row: row.path, column: cell.path, value: cell.value, given: given[spots[cell.at]] ?? null };
    },
  };
}

/** 표가 받는 모양의 형식 */
const plainFormat = ({ kind: _, ...format }) => format;

/** 바깥에 알리는 자리의 내용. 원본 행도 그 키도 담지 않는다. */
export function spotInfo(state, spot, view) {
  const axis = (by, path) => path.map((token, level) => ({ key: by[level].key, unit: by[level].unit, value: token, text: groupText(by[level], token, view) }));
  return {
    row: axis(state.rows, spot.row), column: axis(state.columns, spot.column),
    value: { key: spot.value.key, kind: spot.value.kind, title: valueText(spot.value, view), text: cellText(spot.value, spot.given, view) },
  };
}

/** 자리의 이름: `서울 › 도서` 또는 `전체` */
export function spotText(state, spot, view) {
  return [pathText(state.rows, spot.row, view), pathText(state.columns, spot.column, view)].filter(Boolean).join(" · ") || view.t("pivotAll");
}
