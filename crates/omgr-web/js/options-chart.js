// 차트의 구성과 옵션의 검사. 규약은 docs/charts.md다.

import { OmgrError } from "./core.js";
import { KINDS, kindFits, readBy } from "./options-group.js";
import { readFunction } from "./registry.js";
import { readValueFormat } from "./region.js";

export const TYPES = Object.freeze(["column", "bar", "line", "area", "combo", "scatter", "heatmap", "pie", "donut"]);
/** 막대와 영역을 쌓는 법: 나란히, 쌓기, 100%로 쌓기 */
export const STACKS = Object.freeze(["none", "stack", "full"]);
/** 마우스를 올렸을 때: 그 칸의 모든 계열, 짚은 것만, 보이지 않음 */
export const TIPS = Object.freeze(["all", "item", "none"]);
export const SHAPES = Object.freeze(["bar", "line"]);
export const SIDES = Object.freeze(["left", "right"]);
/** 표의 둘레에 붙는 자리 */
export const PLACES = Object.freeze(["top", "bottom", "left", "right"]);
/** 차트의 자료: 검색 결과, 표의 묶기, 고른 행, 셀 범위 */
export const DATA = Object.freeze(["result", "group", "selected", "cells"]);
export const LEGENDS = Object.freeze(["auto", "top", "bottom", "left", "right", "none"]);
export const PALETTES = Object.freeze(["basic", "tone"]);
export const ORDERS = Object.freeze(["name", "desc", "asc"]);
export const DATES = Object.freeze(["long", "short"]);
export const NUMBERS = Object.freeze(["column", "plain", "compact"]);
/** 색으로 나눌 수 있는 계열의 수. 이보다 많으면 색만으로 가리지 못한다. */
export const MAX_SERIES = 8;
export const MAX_VALUES = 4;
/** 히트맵의 세로 항목. 색은 값의 크기를 뜻하므로 여덟을 넘어도 가릴 수 있다. */
export const MAX_ROWS = 40;
/** 기준선의 수. 더 많으면 어느 선인지 읽을 수 없다. */
export const MAX_LINES = 4;
export const isRound = (type) => type === "pie" || type === "donut";
export const mayStack = (type) => ["column", "bar", "area"].includes(type);
/** 곧은 두 축이 있어 범위, 기준선과 추세선을 둘 수 있는 종류 */
export const isStraight = (type) => !isRound(type) && type !== "heatmap";
/** 더해도 뜻이 맞는 집계 */
export const ADDITIVE = Object.freeze(["sum", "count", "rows", "share"]);
export const adds = ({ kind }) => ADDITIVE.includes(kind);
/** 표 하나에 붙이는 차트의 수 */
export const MAX_CHARTS = 8;
export const LEAST = 160;
/** 같은 줄에서의 몫. 옆 차트의 다섯 배를 넘으면 옆 차트를 읽을 수 없다. */
export const SHARE = Object.freeze([0.2, 5]);

const COLOR = /^#[0-9a-f]{6}$/i;
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isColor = (value) => typeof value === "string" && COLOR.test(value);
const isText = (value) => value === null || typeof value === "string";
const isTexts = (value) => Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string" && item !== "");

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

/** 그 열을 축으로 쓸 수 있는지, 값으로 쓸 수 있는 집계는 무엇인지 */
export const isAxis = (column) => column.groupable !== false && !column.mask;
export const kindsFor = (column) => KINDS.filter((kind) => kindFits(kind, column.type) && !["first", "last"].includes(kind) && !(["min", "max"].includes(kind) && column.type !== "number"));
export const ROWS = Object.freeze({ key: null, kind: "rows", format: null });

function readValue(item, columns, path) {
  const given = typeof item === "string" ? { key: item } : item;
  check(isObject(given), path);
  const { key = null, format = null } = given;
  // 막대와 선을 함께 그릴 때의 모양과 축. 정하지 않으면 적지 않는다.
  const look = {};
  for (const [name, list] of [["shape", SHAPES], ["axis", SIDES]]) {
    if (given[name] === undefined) continue;
    check(list.includes(given[name]), `${path}.${name}`);
    look[name] = given[name];
  }
  if (key === null) {
    check(given.kind === undefined || given.kind === "rows", `${path}.kind`);
    return { ...ROWS, ...look };
  }
  const column = columns.find((other) => other.key === key);
  check(column !== undefined, `${path}.key`);
  const { kind = kindsFor(column)[0] } = given;
  check(kindsFor(column).includes(kind), `${path}.kind`);
  let shape = null;
  if (format !== null) {
    check(isObject(format), `${path}.format`);
    const { kind: _, ...rest } = format;
    shape = readValueFormat(rest, "number", `${path}.format`);
  }
  return { key, kind, format: shape, ...look };
}

/** `{ min, max }`. 비운 쪽은 자료에 맞춘다. 거꾸로 된 범위는 받지 않는다. */
export const isRange = (value) => value === null || (isObject(value) && [value.min ?? null, value.max ?? null].every((edge) => edge === null || Number.isFinite(edge)) && (value.min == null || value.max == null || value.min < value.max));
const isLine = (value) => isObject(value) && Number.isFinite(value.value) && isText(value.text ?? null) && [undefined, true, false].includes(value.goal) && [undefined, ...SIDES].includes(value.axis);

const one = (list) => (value) => list.includes(value);
const isFlag = (value) => typeof value === "boolean";
const RULES = {
  type: one(TYPES), title: isText, subtitle: isText, legend: one(LEGENDS), order: one(ORDERS), dates: one(DATES), numbers: one(NUMBERS), data: one(DATA),
  labels: (value) => value === null || typeof value === "boolean",
  palette: (value) => PALETTES.includes(value) || (Array.isArray(value) && value.length > 0 && value.length <= MAX_SERIES && value.every(isColor)),
  colors: (value) => isObject(value) && Object.values(value).every(isColor),
  open: isFlag,
  stack: one(STACKS), smooth: isFlag, trend: isFlag, motion: isFlag, tooltip: one(TIPS),
  range: isRange, rangeSecond: isRange,
  lines: (value) => Array.isArray(value) && value.length <= MAX_LINES && value.every(isLine),
  share: (value) => Number.isFinite(value) && value >= SHARE[0] && value <= SHARE[1],
  place: (value) => value === null || PLACES.includes(value),
  /** 표의 둘레에서는 차트의 두께, 앱이 정한 요소에서는 높이(px) */
  size: (value) => value === null || (Number.isFinite(value) && value >= 120 && value <= 4000),
  /** 피벗에서 그릴 값의 순번 */
  measure: (value) => Number.isSafeInteger(value) && value >= 0 && value < 20,
  cells: (value) => value === null || (isObject(value) && isTexts(value.keys) && isTexts(value.columns)),
};
const BLANK = {
  type: "column", title: null, subtitle: null, legend: "auto", order: "name", dates: "long", numbers: "column", data: "result", labels: null, palette: "basic", colors: {}, open: true, place: "top", size: null, cells: null, measure: 0,
  stack: "none", smooth: false, trend: false, motion: true, tooltip: "all", range: null, rangeSecond: null, lines: [], share: 1,
};

/**
 * 구성 하나를 읽는다. `columns`는 쓸 수 있는 열이다.
 * `lost`를 주면 읽지 못한 것을 던지는 대신 이름을 담고 `base`나 처음 값으로 둔다.
 */
export function readChart(given, columns, { base = BLANK, path = "chart", lost = null } = {}) {
  check(isObject(given), path);
  const read = (name, run, fallback) => {
    try {
      return run();
    } catch (error) {
      if (!lost) throw error;
      lost.push(name);
      return fallback;
    }
  };
  const next = {};
  for (const [name, fits] of Object.entries(RULES)) {
    next[name] = read(name, () => {
      if (given[name] === undefined) return structuredClone(base[name]);
      check(fits(given[name]), `${path}.${name}`);
      return structuredClone(given[name]);
    }, structuredClone(BLANK[name]));
  }
  const axis = (name) => read(name, () => {
    if (given[name] === undefined || given[name] === null) return null;
    const by = readBy(given[name], columns, `${path}.${name}`);
    check(isAxis(columns.find(({ key }) => key === by.key)), `${path}.${name}.key`);
    return by;
  }, null);
  next.x = axis("x");
  next.series = axis("series");
  next.values = read("values", () => {
    if (given.values === undefined) return [];
    check(Array.isArray(given.values) && given.values.length <= MAX_VALUES, `${path}.values`);
    return given.values.map((item, at) => readValue(item, columns, `${path}.values[${at}]`));
  }, []);
  // 한 차트에서 값마다 나누고 다시 계열로 나누면 색 하나가 무엇을 뜻하는지 알 수 없다.
  if (next.series && next.values.length > 1) {
    if (!lost) check(false, `${path}.series`);
    next.series = null;
  }
  if (next.data === "cells" && next.cells === null) next.data = "result";
  return next;
}

/** 축이나 값을 정하지 않았으면 표에서 가장 그럴듯한 것을 고른다. */
export function fillChart(chart, columns, group) {
  const usable = columns.filter(isAxis);
  const values = chart.values.length > 0 ? [...chart.values] : [ROWS];
  // 원형은 조각 하나가 축의 항목 하나다. 계열로 더 나누면 평균을 낼 수 없고 누른 조각의 조건도 달라진다.
  // 산점도와 조합은 값끼리 견주는 그림이라 계열로 나누지 않는다. 히트맵은 값 하나를 두 축으로 나눈다.
  const map = chart.type === "heatmap";
  const split = map || (!isRound(chart.type) && !["scatter", "combo"].includes(chart.type) && values.length === 1);
  if (map) values.splice(1);
  // 점의 자리에는 값이 둘 있어야 한다. 하나만 정했으면 건수를 가로에 둔다.
  if (chart.type === "scatter" && values.length === 1) values.unshift(ROWS);
  if (chart.data === "group" && group?.length > 0) {
    const open = group.filter(({ key }) => usable.some((column) => column.key === key));
    return { ...chart, x: open[0] ?? null, series: split ? open[1] ?? null : null, values };
  }
  const fits = (column) => ["select", "badge", "status"].includes(column.cell?.kind) || Boolean(column.options?.length);
  const second = (by) => {
    if (chart.series || !map) return chart.series;
    const other = usable.find((column) => fits(column) && column.key !== by?.key) ?? usable.find(({ key, type }) => type !== "number" && key !== by?.key);
    return other ? readBy(other.key, columns, "series") : null;
  };
  const first = usable.find(fits) ?? usable.find(({ type }) => type === "date") ?? usable.find(({ type }) => type !== "number") ?? usable[0];
  const x = chart.x ?? (first ? readBy(first.key, columns, "x") : null);
  return { ...chart, x, series: split ? second(x) : null, values };
}

/** 저장할 구성. 공유할 때는 자료의 값이 든 이름을 뺀다. */
export function saveChart({ cells: _, colors, ...chart }, { shared = false } = {}) {
  return structuredClone({ ...chart, data: chart.data === "cells" ? "result" : chart.data, colors: shared ? {} : colors });
}

/** `createChart`에 준 옵션 */
export function readChartOptions(options, columns, { local, pivot }) {
  check(isObject(options), "options");
  const { engine, id = null, place = "top", refresh = null, panel = true, limits = {}, messages = {}, load, ...given } = options;
  check(id === null || (typeof id === "string" && /^[A-Za-z0-9._-]{1,40}$/.test(id)), "id");
  check(typeof engine?.init === "function", "engine");
  const container = place?.nodeType === 1 ? place : null;
  check(container !== null || PLACES.includes(place), "place");
  check(refresh === null || (Number.isFinite(refresh) && refresh >= 1000), "refresh");
  check(typeof panel === "boolean", "panel");
  check(isObject(limits), "limits");
  const { items = 200, charts = 4 } = limits;
  check(Number.isSafeInteger(charts) && charts > 0 && charts <= MAX_CHARTS, "limits.charts");
  check(Number.isSafeInteger(items) && items > 0 && items <= 2000, "limits.items");
  check(isObject(messages) && Object.values(messages).every((text) => typeof text === "string"), "messages");
  const asked = readFunction(load, "load");
  // 서버가 자료를 가진 표에서는 받은 쪽만 집계하면 틀린 차트가 된다.
  check(local || pivot || asked !== null || given.data === "cells", "load");
  const chart = readChart({ ...given, place: container ? null : place }, columns);
  return { engine, id, container, refresh, panel, items, charts, messages, load: asked, chart };
}
