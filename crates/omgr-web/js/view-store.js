// 보기에 담는 설정의 모양과 이 기기의 보기 저장소. DOM은 모른다.

import { OmgrError, randomKey } from "./core.js";
import { densityValid } from "./themes.js";

const VERSION = 1;
/** 열 묶음을 겹칠 수 있는 깊이. 핵심 로직의 한계와 같다. */
const MAX_DEPTH = 64;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isKey = (value) => typeof value === "string" && value !== "";
const keyList = (value) => (Array.isArray(value) && value.every(isKey) ? [...new Set(value)] : undefined);
const enabled = (save, name) => save?.[name] !== false;

function orderList(value, depth = 0) {
  const valid = (node) => isKey(node)
    || (isObject(node) && isKey(node.key) && depth < MAX_DEPTH && orderList(node.children, depth + 1) !== undefined);
  return Array.isArray(value) && value.every(valid) ? value : undefined;
}

/** 순서 목록에 든 열 키와 묶음 키 */
function keysIn(order, columns = [], groups = []) {
  for (const node of order) {
    if (typeof node === "string") columns.push(node);
    else {
      groups.push(node.key);
      keysIn(node.children, columns, groups);
    }
  }
  return { columns, groups };
}

const widthMap = (value) =>
  (isObject(value) && Object.values(value).every((width) => Number.isFinite(width) && width > 0) ? value : undefined);
const pinList = (value) =>
  (Array.isArray(value) && value.every((pin) => isObject(pin) && isKey(pin.key) && (pin.side === "left" || pin.side === "right")) ? value : undefined);
const sortList = (value) =>
  (Array.isArray(value) && value.every((sort) => isObject(sort) && isKey(sort.key) && (sort.direction === "asc" || sort.direction === "desc")) ? value : undefined);
const searchText = (value) => (typeof value === "string" ? value : undefined);
const filterMap = (value) => (isObject(value) && Object.values(value).every((item) => typeof item === "string") ? value : undefined);
const conditionTree = (value) => (value === null || isObject(value) ? value : undefined);

/**
 * 표의 상태(`getState()`)에서 저장을 켠 항목만 담는다.
 * 행 값, 선택, 쪽 번호, 스크롤 위치, 테마와 서식은 담지 않는다. `shared`면 고정하거나 펼친 행의 키를 뺀다.
 */
export function pickSettings(state, save = {}, { shared = false } = {}) {
  const settings = { version: VERSION };
  const { columns, pins: rows } = state.layout ?? {};
  if (columns) {
    const known = keysIn(columns.order);
    if (["widths", "visibility", "pins"].some((name) => enabled(save, name))) settings.columns = known.columns;
    if (enabled(save, "widths")) settings.widths = { order: columns.order, widths: columns.widths };
    if (enabled(save, "visibility")) settings.visibility = { hidden: columns.hidden };
    if (enabled(save, "groups")) settings.groups = { collapsed: columns.collapsed, known: known.groups };
  }
  if (enabled(save, "pins") && (columns?.pins || rows)) {
    settings.pins = {
      ...(columns?.pins ? { columns: columns.pins } : {}),
      ...(rows ? { rows: { top: rows.top ?? [], bottom: rows.bottom ?? [], collapsed: rows.collapsed === true } } : {}),
    };
  }
  if (enabled(save, "sort")) settings.sort = state.sort;
  if (enabled(save, "query")) settings.query = { search: state.search, filters: state.filters, condition: state.condition ?? null };
  if (enabled(save, "pageSize")) settings.pageSize = state.pageSize;
  if (enabled(save, "density") && state.layout?.density !== undefined) settings.density = state.layout.density;
  if (enabled(save, "tree") && state.tree) settings.tree = state.tree;
  if (enabled(save, "grouping") && state.group) settings.grouping = state.group;
  if (enabled(save, "chart") && state.chart) settings.chart = state.chart;
  if (enabled(save, "split") && state.layout?.split) settings.split = state.layout.split;
  if (enabled(save, "compare") && state.layout?.compare) settings.compare = state.layout.compare;
  return trimSettings(settings, save, { shared });
}

/**
 * 읽은 설정을 쓸 수 있는지 확인한다. 조건을 읽지 못한 채 기본 조건으로 열면 보려던 것보다 넓은 결과가 나온다.
 * 배치처럼 결과를 바꾸지 않는 항목은 깨졌어도 기본값으로 둔다.
 */
export function readableSettings(settings, save = {}) {
  if (!isObject(settings) || settings.version !== VERSION) return false;
  if (!enabled(save, "query") || settings.query === undefined) return true;
  const { search, filters, condition } = isObject(settings.query) ? settings.query : {};
  return searchText(search) !== undefined && filterMap(filters) !== undefined && conditionTree(condition ?? null) !== undefined;
}

/** 차트의 구성에서 자료의 값으로 이름 붙인 색을 뺀다. 차트가 여럿이면 저마다 뺀다. */
export const withoutColors = (chart) => (Array.isArray(chart.charts) ? { charts: chart.charts.filter(isObject).map((item) => ({ ...item, colors: {} })) } : { ...chart, colors: {} });

/** 저장을 끈 항목을 뺀 사본. `shared`면 고정하거나 펼친 행의 키도 뺀다. */
export function trimSettings(settings, save = {}, { shared = false } = {}) {
  const copy = structuredClone(settings);
  for (const name of ["widths", "visibility", "pins", "sort", "query", "pageSize", "density", "groups", "tree", "grouping", "chart", "split", "compare"]) {
    if (!enabled(save, name)) delete copy[name];
  }
  if (shared && isObject(copy.tree)) copy.tree = { depth: copy.tree.depth, except: [] };
  // 계열의 색은 자료의 값으로 이름 붙여 저장한다. 볼 수 없는 사람에게 그 값이 드러난다.
  if (shared && isObject(copy.chart)) copy.chart = withoutColors(copy.chart);
  if (shared && isObject(copy.pins?.rows)) copy.pins.rows = { collapsed: copy.pins.rows.collapsed === true };
  return copy;
}

/**
 * 저장한 값을 지금 상태에 덮은 새 상태를 만든다. 첫 쪽으로 가고 선택을 푼다.
 * `defaults`는 옵션의 처음 값을 `getState()`와 같은 모양으로 준 것이다. `pageSizes`를 주면 그 밖의 표시 개수는 받지 않는다.
 */
export function applySettings(state, settings, save = {}, defaults = {}) {
  const next = structuredClone(state);
  const base = structuredClone(defaults ?? {});
  const saved = isObject(settings) && settings.version === VERSION ? structuredClone(settings) : {};
  /** 저장한 값, 옵션의 값, 지금 값의 순서로 쓴다. */
  const choose = (value, initial, current) => value ?? initial ?? current;
  const put = (target, name, value) => {
    if (value !== undefined) target[name] = value;
  };
  if (enabled(save, "sort")) put(next, "sort", choose(sortList(saved.sort), base.sort, next.sort));
  if (enabled(save, "query")) {
    const query = isObject(saved.query) ? saved.query : {};
    put(next, "search", choose(searchText(query.search), base.search, next.search));
    put(next, "filters", choose(filterMap(query.filters), base.filters, next.filters));
    const condition = conditionTree(query.condition);
    // null은 «조건 없음»이라는 저장한 값이다.
    put(next, "condition", condition !== undefined ? condition : base.condition !== undefined ? base.condition : next.condition);
  }
  if (enabled(save, "pageSize")) {
    const size = saved.pageSize;
    const usable = Number.isSafeInteger(size) && size > 0 && (base.pageSizes?.includes(size) ?? true);
    put(next, "pageSize", choose(usable ? size : undefined, base.pageSize, next.pageSize));
  }
  if (enabled(save, "tree") && next.tree) put(next, "tree", choose(isObject(saved.tree) ? saved.tree : undefined, base.tree, next.tree));
  if (enabled(save, "grouping") && (next.group || base.group)) put(next, "group", choose(isObject(saved.grouping) ? saved.grouping : undefined, base.group, next.group));
  if (enabled(save, "chart") && (next.chart || base.chart)) put(next, "chart", choose(isObject(saved.chart) ? saved.chart : undefined, base.chart, next.chart));
  next.layout = next.layout ?? {};
  if (enabled(save, "density")) {
    put(next.layout, "density", choose(densityValid(saved.density) ? saved.density : undefined, base.layout?.density, next.layout.density));
  }
  if (enabled(save, "compare") && (next.layout.compare || base.layout?.compare)) put(next.layout, "compare", choose(isObject(saved.compare) ? saved.compare : undefined, base.layout?.compare, next.layout.compare));
  if (enabled(save, "split") && (next.layout.split || base.layout?.split)) put(next.layout, "split", choose(isObject(saved.split) ? saved.split : undefined, base.layout?.split, next.layout.split));
  applyColumns(next.layout, saved, save, base.layout ?? {});
  if (enabled(save, "pins")) applyRows(next.layout, saved.pins?.rows, base.layout?.pins);
  return { ...next, page: 1, selection: { all: false, keys: [] }, scroll: { row: 0 } };
}

function applyColumns(layout, saved, save, base) {
  const current = layout.columns;
  const initial = base.columns;
  const parts = {
    order: enabled(save, "widths") ? orderList(saved.widths?.order) : undefined,
    widths: enabled(save, "widths") ? widthMap(saved.widths?.widths) : undefined,
    hidden: enabled(save, "visibility") ? keyList(saved.visibility?.hidden) : undefined,
    pins: enabled(save, "pins") ? pinList(saved.pins?.columns) : undefined,
    collapsed: enabled(save, "groups") ? keyList(saved.groups?.collapsed) : undefined,
  };
  if (!current && !initial && Object.values(parts).every((value) => value === undefined)) return;
  const columns = { order: [], hidden: [], collapsed: [], widths: {}, ...current };
  const item = { order: "widths", widths: "widths", hidden: "visibility", pins: "pins", collapsed: "groups" };
  for (const [name, value] of Object.entries(parts)) {
    const chosen = value ?? initial?.[name];
    if (enabled(save, item[name]) && chosen !== undefined) columns[name] = chosen;
  }
  // 저장할 때 없던 열과 묶음은 옵션의 값을 따른다.
  const known = keyList(saved.columns);
  const groups = keyList(saved.groups?.known);
  const present = keysIn(orderList(columns.order) ?? []);
  const merge = (list, keys, initialList, keyOf = (entry) => entry) => [
    ...list.filter((entry) => !keys.has(keyOf(entry))),
    ...(initialList ?? []).filter((entry) => keys.has(keyOf(entry))),
  ];
  if (known) {
    const added = new Set(present.columns.filter((key) => !known.includes(key)));
    if (parts.hidden) columns.hidden = merge(columns.hidden, added, initial?.hidden);
    if (parts.pins) columns.pins = merge(columns.pins, added, initial?.pins, (pin) => pin.key);
  }
  if (groups && parts.collapsed) {
    columns.collapsed = merge(columns.collapsed, new Set(present.groups.filter((key) => !groups.includes(key))), initial?.collapsed);
  }
  layout.columns = columns;
}

function applyRows(layout, saved, initial) {
  const rows = {};
  for (const name of ["top", "bottom"]) {
    const value = keyList(saved?.[name]) ?? initial?.[name];
    if (value !== undefined) rows[name] = value;
  }
  rows.collapsed = typeof saved?.collapsed === "boolean" ? saved.collapsed : initial?.collapsed === true;
  // 빠진 top과 bottom은 표가 옵션의 고정 행으로 채운다.
  layout.pins = rows;
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (!isObject(value)) return JSON.stringify(value) ?? "null";
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
}

/** 두 쪽이 모두 아는 키만 남기는 판정. 한쪽에 목록이 없으면 모두 남긴다. */
function common(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return () => true;
  const both = new Set(a.filter((key) => b.includes(key)));
  return (key) => both.has(key);
}

function comparable(settings, column, group) {
  // 행을 펼치고 접을 때마다 보기가 바뀌었다고 하지 않는다.
  const { columns, tree, ...copy } = structuredClone(settings);
  const prune = (order) => order.flatMap((node) => {
    if (typeof node === "string") return column(node) ? [node] : [];
    return group(node.key) ? [{ key: node.key, children: prune(node.children) }] : prune(node.children);
  });
  if (orderList(copy.widths?.order)) copy.widths.order = prune(copy.widths.order);
  if (isObject(copy.widths?.widths)) {
    copy.widths.widths = Object.fromEntries(Object.entries(copy.widths.widths).filter(([key]) => column(key)));
  }
  if (keyList(copy.visibility?.hidden)) copy.visibility.hidden = keyList(copy.visibility.hidden).filter(column).sort();
  if (pinList(copy.pins?.columns)) copy.pins.columns = copy.pins.columns.filter(({ key }) => column(key));
  if (copy.groups) copy.groups = { collapsed: (keyList(copy.groups.collapsed) ?? []).filter(group).sort() };
  if (isObject(copy.query?.filters)) {
    copy.query.filters = Object.fromEntries(Object.entries(copy.query.filters).filter(([, value]) => value !== ""));
  }
  return copy;
}

/** 순서에 뜻이 없는 것을 무시하고 비교한다. 한쪽만 아는 열과 묶음은 보지 않는다. */
export function sameSettings(a, b) {
  if (!isObject(a) || !isObject(b)) return a === b;
  const column = common(a.columns, b.columns);
  const group = common(a.groups?.known, b.groups?.known);
  return stable(comparable(a, column, group)) === stable(comparable(b, column, group));
}

/** 이 기기의 개인 보기. `ViewStore`와 같은 모양이다. */
export class LocalViewStore {
  #key;
  /** 읽거나 저장한 때의 판. 다른 창에서 그 뒤에 고쳤으면 덮어쓰지 않는다. */
  #seen = new Map();

  constructor({ user, menu } = {}) {
    if (!isKey(user) || !isKey(menu)) throw new OmgrError("OPTION_INVALID", "storage");
    this.#key = `omgr:1:views:${encodeURIComponent(user)}:${encodeURIComponent(menu)}`;
  }

  /** 읽지 못하면 비었다고 보지 않는다. 그 위에 쓰면 저장해 둔 보기를 잃는다. */
  #read() {
    try {
      const text = globalThis.localStorage.getItem(this.#key);
      if (text === null) return { defaultId: null, views: [] };
      const { defaultId, views } = JSON.parse(text);
      if (!Array.isArray(views)) throw new TypeError("views");
      return { defaultId: isKey(defaultId) ? defaultId : null, views };
    } catch (error) {
      throw new OmgrError("STORAGE_FAILED", null, { cause: error });
    }
  }

  #write(data) {
    try {
      globalThis.localStorage.setItem(this.#key, JSON.stringify(data));
    } catch (error) {
      throw new OmgrError("STORAGE_FAILED", null, { cause: error });
    }
  }

  static #valid(view) {
    return isObject(view) && isKey(view.id) && isKey(view.name) && isObject(view.settings);
  }

  static #info({ id, name }) {
    return { id, name, scope: "private", editable: true };
  }

  async list() {
    const { defaultId, views } = this.#read();
    // 목록을 다시 받았다고 읽어 둔 판을 올리지 않는다.
    for (const { id, revision = 0 } of views.filter(LocalViewStore.#valid)) if (!this.#seen.has(id)) this.#seen.set(id, revision);
    return { views: views.filter(LocalViewStore.#valid).map(LocalViewStore.#info), defaultId };
  }

  async read({ id }) {
    const found = this.#read().views.find((view) => LocalViewStore.#valid(view) && view.id === id);
    if (!found) throw new OmgrError("ACCESS_DENIED");
    this.#seen.set(id, found.revision ?? 0);
    return { view: LocalViewStore.#info(found), settings: found.settings };
  }

  async save({ id, name, scope, settings }) {
    if (scope !== "private") throw new OmgrError("FEATURE_NOT_CONNECTED");
    const data = this.#read();
    const at = data.views.findIndex((other) => other?.id === id);
    const { revision = 0 } = data.views[at] ?? {};
    // 다른 창에서 지운 보기를 되살리거나 고친 것을 덮어쓰지 않는다.
    if (id !== null && (at < 0 || this.#seen.get(id) !== revision)) throw new OmgrError("CONFLICT");
    const view = { id: id ?? `local-${randomKey()}`, name, settings, revision: revision + 1 };
    if (at < 0) data.views.push(view);
    else data.views[at] = view;
    this.#write(data);
    this.#seen.set(view.id, view.revision);
    return LocalViewStore.#info(view);
  }

  async remove({ id }) {
    const { defaultId, views } = this.#read();
    this.#write({ defaultId: defaultId === id ? null : defaultId, views: views.filter((view) => view?.id !== id) });
  }

  async setDefault({ id }) {
    const data = this.#read();
    if (id !== null && !data.views.some((view) => view?.id === id)) throw new OmgrError("ACCESS_DENIED");
    this.#write({ ...data, defaultId: id });
  }
}
