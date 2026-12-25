// createGrid 옵션 검사. 기본값을 채운 새 객체를 돌려주고 받은 객체는 바꾸지 않는다.

import { DIRECTIONS } from "./direction.js";
import { kindDefaults, readCell } from "./cell-kinds.js";
import { OmgrError } from "./core.js";
import { readEgress } from "./egress.js";
import { readFormats } from "./format-rules.js";
import { GRID_COMMANDS } from "./commands.js";
import { COMMANDS } from "./keys.js";
import { hasLocale, knownMessages, localeChain, messagesOf } from "./messages.js";
import { readCache, readColumnPermissions, readMask, readPermissions, readReveal } from "./options-access.js";
import { readAggregates, readColumnEditing, readEditing, readFind, readLive, readPresence, readStatusItems } from "./options-editing.js";
import { readColumnFormula, readFormulas } from "./options-formulas.js";
import { readColumnImport, readExporting, readPresets, readImporting, readJobs } from "./options-files.js";
import { readPrinting } from "./options-print.js";
import {
  arrangeScreen, readCommands, readComponents, readContextMenu, readIcons, readInteraction, readItems, readLayout, readPanel, readSize, readToolbar, readUserKeys, readViews, readCompare, readCards, readSplit,
} from "./options-screen.js";
import { readGrouping, readRowGroup } from "./options-group.js";
import { localizeLevels, readLevels } from "./levels.js";
import { readRollup, readTree } from "./options-tree.js";
import { readRegion, readValueFormat } from "./region.js";
import { readFunction } from "./registry.js";
import { LOADING_NAMES, STATE_NAMES } from "./states.js";
import { isSpinner } from "./spinners.js";
import { DENSITIES, themeDensity, THEMES } from "./themes.js";
import { readWatermark } from "./watermark.js";

/** 핵심이 32비트 수로 받는다. */
const MOST_SORTS = 2 ** 32 - 1;
const EXPORT_FUNCTIONS = ["prepareExport", "startExport", "getExportStatus", "downloadExport"];
const FUNCTIONS = [
  "loadPage", "loadRows", "openDetail", "detailHref", "renderExpanded", "detailGrid", "renderDetail", "verifySelection", "approveExport", "findCells",
  ...EXPORT_FUNCTIONS,
];
const TYPES = ["text", "number", "date", "select", "org", "user"];
const ROW_CLICKS = ["detail", "newTab", "select", "expand", "none"];
const PAGER_POSITIONS = ["top", "bottom", "both"];
const PAGINGS = ["pages", "infinite", "cursor", "all"];
/** 한 목록으로 볼 때의 기본 높이(px)와 한 번에 받는 행 수 */
const LIST_HEIGHT = 560;
const LIST_BLOCK = 100;
const ROW_HEIGHTS = [16, 400];
const DEFAULT_MIN_WIDTH = 48;

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";
const isSize = (value) => Number.isFinite(value) && value > 0;
/** 글자 하나이거나 언어마다의 글자 */
const isLabel = (value) => typeof value === "string"
  || (isObject(value) && Object.keys(value).length > 0 && Object.entries(value).every(([name, text]) => hasLocale(name) && typeof text === "string"));
const isCount = (value) => Number.isSafeInteger(value) && value > 0;

function flag(value, fallback, path) {
  check(value === undefined || typeof value === "boolean", path);
  return value ?? fallback;
}

function unique(items, pick, path) {
  const seen = new Set();
  items.forEach((item, index) => {
    const value = pick(item);
    check(!seen.has(value), path(index));
    seen.add(value);
  });
}

function readChoices(options, path) {
  check(Array.isArray(options), path);
  const result = options.map((option, at) => {
    check(isObject(option), `${path}[${at}]`);
    const { value, label, parent = null } = option;
    check(typeof value === "string", `${path}[${at}].value`);
    check(isLabel(label), `${path}[${at}].label`);
    check(parent === null || typeof parent === "string", `${path}[${at}].parent`);
    return parent === null ? { value, label } : { value, label, parent };
  });
  unique(result, (option) => option.value, (at) => `${path}[${at}].value`);
  return result;
}

function readColumns(columns, { grouped = false } = {}) {
  check(Array.isArray(columns) && columns.length > 0, "columns");
  const result = columns.map((column, index) => {
    const path = `columns[${index}]`;
    check(isObject(column), path);
    const { key, title, type = "text", width = null, flex = null, maxWidth = null } = column;
    check(TYPES.includes(type), `${path}.type`);
    // 켜고 끄는 열은 글자 대신 표시로 보여야 눌러서 바꿀 수 있다.
    const shape = column.cell ?? ((column.editor?.kind ?? column.editor) === "checkbox" ? "check" : null);
    const cell = shape === null ? null : readCell(shape, `${path}.cell`, { check, readFunction });
    const defaults = cell ? kindDefaults(cell, type) : {};
    const { align = defaults.align ?? (type === "number" ? "end" : "start") } = column;
    // 한계보다 좁게 정한 열은 그 너비까지 줄일 수 있다.
    const { minWidth = Math.min(DEFAULT_MIN_WIDTH, width ?? DEFAULT_MIN_WIDTH, maxWidth ?? DEFAULT_MIN_WIDTH) } = column;
    check(isText(key), `${path}.key`);
    check(isLabel(title), `${path}.title`);
    for (const [name, value] of Object.entries({ width, flex, maxWidth })) check(value === null || isSize(value), `${path}.${name}`);
    check(isSize(minWidth), `${path}.minWidth`);
    check(maxWidth === null || maxWidth >= minWidth, `${path}.maxWidth`);
    check(width === null || flex === null, `${path}.flex`);
    const hideable = flag(column.hideable, true, `${path}.hideable`);
    const hidden = flag(column.hidden, false, `${path}.hidden`);
    check(hideable || !hidden, `${path}.hidden`);
    check(["start", "center", "end"].includes(align), `${path}.align`);
    const format = isObject(column.format)
      ? readValueFormat(column.format, type, `${path}.format`)
      : readFunction(column.format, `${path}.format`);
    const searchOptions = readFunction(column.searchOptions, `${path}.searchOptions`);
    const options = column.options === undefined ? null : readChoices(column.options, `${path}.options`);
    // 고를 값이 없는 선택형은 조건을 만들 수 없다.
    const choosable = !["select", "org", "user"].includes(type) || Boolean(options || searchOptions);
    const permissions = readColumnPermissions(column.permissions, `${path}.permissions`);
    const allowed = (name) => permissions[name] !== false;
    const mask = readMask(column.mask, type, `${path}.mask`);
    const able = flag(column.filterable, defaults.filterable ?? choosable, `${path}.filterable`);
    check(!able || choosable, `${path}.options`);
    const filterable = able && allowed("filter");
    const searchable = flag(column.searchable, defaults.searchable ?? type === "text", `${path}.searchable`) && allowed("search");
    const orderable = flag(column.sortable, defaults.sortable ?? true, `${path}.sortable`);
    const sortable = orderable && allowed("sort");
    // 권한으로 막은 열도 개발자가 정한 처음 정렬과 조건에는 쓴다. 바꾸는 일은 핵심 로직이 막는다.
    const locked = { sort: orderable && !sortable, filter: able && !filterable };
    const exportable = flag(column.exportable, defaults.exportable ?? true, `${path}.exportable`) && allowed("export");
    // 따로 정하지 않았으면 파일로 내보내지 않는 열은 종이로도 내보내지 않는다.
    const printable = flag(column.printable, column.exportable ?? cell?.kind !== "actions", `${path}.printable`) && allowed("print");
    const resizable = flag(column.resizable, true, `${path}.resizable`);
    const movable = flag(column.movable, true, `${path}.movable`);
    const wrap = flag(column.wrap, true, `${path}.wrap`);
    const rollup = readRollup(column.rollup, type, `${path}.rollup`, { grouped });
    const compare = readFunction(column.compare, `${path}.compare`);
    const importing = readColumnImport(column.import, type, cell?.kind, `${path}.import`);
    const pin = readPin(column.pin ?? null, `${path}.pin`);
    const editing = readColumnEditing(column, { type, cell, format, options, searchOptions }, path);
    check(editing.editor === null || cell?.kind !== "actions", `${path}.editable`);
    return {
      ...editing, ...readGrouping(column.group ?? defaults.sortable !== false, type, `${path}.group`), ...readColumnFormula(column, editing, path), compare, rollup, wrap, pin, key, title, type, cell, width, flex, minWidth, maxWidth, align, format, options, searchOptions,
      permissions, mask, locked, import: importing, sortable, filterable, searchable, exportable, printable, resizable, movable, hideable, hidden,
    };
  });
  unique(result, (column) => column.key, (index) => `columns[${index}].key`);
  return result;
}

function readPin(pin, path) {
  if (pin === null) return null;
  const { side, required, priority = 0 } = typeof pin === "string" ? { side: pin } : pin;
  check(side === "left" || side === "right", path);
  check(Number.isFinite(priority), `${path}.priority`);
  return { side, required: flag(required, false, `${path}.required`), priority };
}

function readKeysList(keys, path) {
  check(Array.isArray(keys), path);
  keys.forEach((key, index) => check(isText(key), `${path}[${index}]`));
  return [...new Set(keys)];
}

function readPinnedRows(pinned) {
  check(isObject(pinned), "pinnedRows");
  const { top = [], bottom = [], required = [], scope = "all" } = pinned;
  check(scope === "all" || scope === "page", "pinnedRows.scope");
  const result = { top: readKeysList(top, "pinnedRows.top"), bottom: readKeysList(bottom, "pinnedRows.bottom"), required: readKeysList(required, "pinnedRows.required"), scope };
  result.bottom.forEach((key, index) => check(!result.top.includes(key), `pinnedRows.bottom[${index}]`));
  // 자리를 정하지 않은 필수 행은 위에 둔다.
  for (const key of result.required) if (!result.bottom.includes(key) && !result.top.includes(key)) result.top.push(key);
  return result;
}

function readSummaryRows(rows, local) {
  check(Array.isArray(rows), "summaryRows");
  const result = rows.map((row, index) => {
    const path = `summaryRows[${index}]`;
    check(isObject(row) && isText(row.id), `${path}.id`);
    const { id, label, position = "bottom" } = row;
    check(isLabel(label), `${path}.label`);
    check(position === "top" || position === "bottom", `${path}.position`);
    const cells = readFunction(row.cells, `${path}.cells`);
    check(!local || cells !== null, `${path}.cells`);
    return { id, label, position, cells };
  });
  unique(result, ({ id }) => id, (index) => `summaryRows[${index}].id`);
  return result;
}

function readPinLimits(limits) {
  check(isObject(limits), "pinLimits");
  const result = { width: 0.7, height: 0.6, centerWidth: 200, centerHeight: 100, columns: null, rows: null, ...limits };
  for (const name of ["width", "height"]) check(Number.isFinite(result[name]) && result[name] > 0 && result[name] <= 1, `pinLimits.${name}`);
  for (const name of ["centerWidth", "centerHeight"]) check(Number.isFinite(result[name]) && result[name] >= 0, `pinLimits.${name}`);
  for (const name of ["columns", "rows"]) check(result[name] === null || (Number.isSafeInteger(result[name]) && result[name] >= 0), `pinLimits.${name}`);
  return result;
}

/** 묶음의 모양만 본다. 열의 중복과 순환은 핵심 로직이 거절한다. */
function readGroups(groups, path = "columnGroups", depth = 0) {
  check(Array.isArray(groups) && depth < 64, path);
  return groups.map((group, index) => {
    const at = `${path}[${index}]`;
    check(isObject(group), at);
    return readGroup(group, at, depth);
  });
}

function readGroup({ key, title, children, representative = null, collapsed, collapsible }, path, depth) {
  check(isText(key), `${path}.key`);
  check(isLabel(title), `${path}.title`);
  check(Array.isArray(children) && children.length > 0 && depth < 64, `${path}.children`);
  check(representative === null || typeof representative === "string", `${path}.representative`);
  return {
    key, title, representative,
    children: children.map((child, index) => {
      if (typeof child === "string") return child;
      check(isObject(child), `${path}.children[${index}]`);
      return readGroup(child, `${path}.children[${index}]`, depth + 1);
    }),
    collapsed: flag(collapsed, false, `${path}.collapsed`),
    collapsible: flag(collapsible, true, `${path}.collapsible`),
  };
}

function readSettings(settings, commands) {
  if (settings === false) return null;
  check(isObject(settings), "settings");
  const { density = ["compact", "standard", "comfortable"], rowHeight = null, theme = [] } = settings;
  check(Array.isArray(density), "settings.density");
  density.forEach((name, index) => check(Object.hasOwn(DENSITIES, name), `settings.density[${index}]`));
  check(Array.isArray(theme), "settings.theme");
  theme.forEach((name, index) => check(THEMES.includes(name), `settings.theme[${index}]`));
  if (rowHeight !== null) {
    check(isObject(rowHeight), "settings.rowHeight");
    for (const name of ["min", "max"]) check(isHeight(rowHeight[name]), `settings.rowHeight.${name}`);
    check(rowHeight.min <= rowHeight.max, "settings.rowHeight.max");
  }
  return {
    columns: readColumnSettings(settings.columns),
    pins: flag(settings.pins, true, "settings.pins"),
    formats: flag(settings.formats, true, "settings.formats"),
    keys: readUserKeys(settings.keys, commands),
    density: [...density], theme: [...theme], rowHeight: rowHeight && { min: rowHeight.min, max: rowHeight.max },
  };
}

/** 설정 창의 열마다 보일 항목. 모두 끄면 열의 목록을 두지 않는다. */
function readColumnSettings(columns = true) {
  const names = ["visibility", "width", "order"];
  if (!isObject(columns)) return flag(columns, true, "settings.columns") ? Object.fromEntries(names.map((name) => [name, true])) : null;
  for (const name of Object.keys(columns)) check(names.includes(name), `settings.columns.${name}`);
  const result = Object.fromEntries(names.map((name) => [name, flag(columns[name], true, `settings.columns.${name}`)]));
  return names.some((name) => result[name]) ? result : null;
}

const isHeight = (value) => Number.isFinite(value) && value >= ROW_HEIGHTS[0] && value <= ROW_HEIGHTS[1];

export function readTheme(theme) {
  check(THEMES.includes(theme), "theme");
  return theme;
}

export function readDensity(density) {
  check(typeof density === "number" ? isHeight(density) : Object.hasOwn(DENSITIES, density), "density");
  return density;
}

export function readLocale(locale) {
  check(hasLocale(locale), "locale");
  return locale;
}

function readDirection(direction) {
  check(DIRECTIONS.includes(direction), "direction");
  return direction;
}

export function readMessages(messages) {
  check(isObject(messages), "messages");
  return knownMessages(messages, (key) => check(false, `messages.${key}`));
}

export const readRules = (rules, columns) => readFormats(rules, columns, { check });

function readFilters(filters) {
  check(Array.isArray(filters), "filters");
  const result = filters.map((filter, index) => {
    const path = `filters[${index}]`;
    check(isObject(filter), path);
    check(isText(filter.key), `${path}.key`);
    check(isLabel(filter.label), `${path}.label`);
    const options = readChoices(filter.options, `${path}.options`);
    const required = flag(filter.required, false, `${path}.required`);
    const test = readFunction(filter.test, `${path}.test`);
    const testAll = readFunction(filter.testAll, `${path}.testAll`);
    check(test === null || testAll === null, `${path}.testAll`);
    return { key: filter.key, label: filter.label, options, required, test, testAll };
  });
  unique(result, (filter) => filter.key, (index) => `filters[${index}].key`);
  return result;
}

/** 정렬 하나나 여러 개를 배열로 맞춘다. */
export function readSort(sort, path = "defaultSort") {
  if (sort === null) return [];
  const list = Array.isArray(sort) ? sort : [sort];
  return list.map((item, index) => {
    check(isObject(item) && typeof item.key === "string", `${path}[${index}].key`);
    check(item.direction === "asc" || item.direction === "desc", `${path}[${index}].direction`);
    return { key: item.key, direction: item.direction };
  });
}

function readPager(pager) {
  check(isObject(pager), "pager");
  const { position = "bottom", block = 5 } = pager;
  check(PAGER_POSITIONS.includes(position), "pager.position");
  check(block === 5 || block === 10, "pager.block");
  return { position, block };
}

function readLoading(loading) {
  check(isObject(loading), "loading");
  const { dimColor = null, dimOpacity = null } = loading;
  // 아는 모양이 아닌 글자는 등록한 함수의 이름이다.
  const spinner = isSpinner(loading.spinner) ? loading.spinner : readFunction(loading.spinner, "loading.spinner");
  check(dimColor === null || isText(dimColor), "loading.dimColor");
  check(dimOpacity === null || (Number.isFinite(dimOpacity) && dimOpacity >= 0 && dimOpacity <= 1), "loading.dimOpacity");
  const read = (name, fallback) => {
    const value = loading[name] ?? fallback;
    return LOADING_NAMES.includes(value) ? value : readFunction(value, `loading.${name}`);
  };
  return { initial: read("initial", "spinner"), refresh: read("refresh", "spinner"), spinner, dimColor, dimOpacity };
}

function readStates(states) {
  check(isObject(states), "states");
  return Object.fromEntries(Object.entries(states).map(([name, state]) => {
    const path = `states.${name}`;
    check(STATE_NAMES.includes(name) && isObject(state), path);
    const { icon, title, description, action = null } = state;
    for (const [key, text] of Object.entries({ icon, title, description })) {
      check(text === undefined || typeof text === "string", `${path}.${key}`);
    }
    check(action === null || (isObject(action) && isText(action.label)), `${path}.action`);
    const run = action && readFunction(action.run, `${path}.action.run`);
    check(action === null || run !== null, `${path}.action.run`);
    return [name, { icon, title, description, action: action && { label: action.label, run }, render: readFunction(state.render, `${path}.render`) }];
  }));
}

function readStorage(storage) {
  if (storage === null) return null;
  check(isObject(storage), "storage");
  check(isText(storage.user), "storage.user");
  check(isText(storage.menu), "storage.menu");
  return { user: storage.user, menu: storage.menu };
}

function readKeys(keys, commands) {
  check(isObject(keys), "keys");
  for (const [name, command] of Object.entries(keys)) {
    check(command === null || COMMANDS.includes(command) || GRID_COMMANDS.includes(command) || Object.hasOwn(commands, command), `keys.${name}`);
  }
  return { ...keys };
}

/** 상위 표가 정하는 조건. 화면의 필터로는 보이지 않는다. */
function readParent(parent) {
  if (parent === undefined || parent === null) return null;
  check(isObject(parent) && isText(parent.column), "parent.column");
  const { column, many, empty = null } = parent;
  check(empty === null || isLabel(empty), "parent.empty");
  return { column, many: flag(many, false, "parent.many"), empty };
}

function parentFilter({ column, many }) {
  const test = many ? (row, value) => JSON.parse(value).includes(row[column]) : (row, value) => String(row[column] ?? "") === value;
  return { key: column, label: "", options: [], required: true, test, outer: true };
}

export { readPermissions };

/** 플러그인이 더한 것이 없을 때 */
const NOTHING = { commands: {}, toolbar: [], menu: [], filters: [], files: [] };

/** `added`는 켠 플러그인이 더한 명령, 툴바와 메뉴의 항목, 필터다. */
export function readOptions(options, added = NOTHING) {
  check(isObject(options), "options");
  const {
    rowKey = "key",
    label = null,
    paging = "pages",
    pageSize = paging === "pages" ? 30 : LIST_BLOCK,
    pageSizes = [10, 20, 30, 50, 100, 200, 500],
    defaultSort = null,
    filters = [],
    defaultFilters = {},
    defaultCondition = null,
    initialState = null,
    rows = null,
    searchDelay = 300,
    pager = {},
    loading = {},
    states = {},
    storage = null,
    keys = {},
    permissions = {},
    pollInterval = 1000,
    locale = "ko",
    messages = {},
    region = null,
    direction = "auto",
    columnGroups = [],
    theme = "omgr-light",
    density = themeDensity(theme),
    rowSizing = "auto",
    height = paging === "pages" ? "auto" : LIST_HEIGHT,
    pinnedRows = {},
    summaryRows = [],
    pinLimits = {},
    formats = [],
    settings = {},
    motion = "auto",
  } = options;
  check(motion === "auto" || motion === "none", "motion");
  check(PAGINGS.includes(paging), "paging");
  const list = paging !== "pages";

  const columns = readColumns(options.columns, { grouped: Boolean(options.group) });
  const functions = Object.fromEntries(FUNCTIONS.map((name) => [name, readFunction(options[name], name)]));
  check(rows === null || Array.isArray(rows), "rows");
  const given = [rows, functions.loadRows, functions.loadPage].filter((source) => source !== null);
  check(given.length === 1, "loadPage");
  const local = functions.loadPage === null;
  // 커서는 서버가 준다. 계층과 묶음은 줄의 순번으로 쪽을 나누므로 함께 쓰지 못한다.
  check(paging !== "cursor" || (!local && !options.tree && !options.group), "paging");
  check(isText(rowKey), "rowKey");
  check(label === null || isLabel(label), "label");
  check(Array.isArray(pageSizes) && pageSizes.length > 0, "pageSizes");
  pageSizes.forEach((size, index) => check(isCount(size), `pageSizes[${index}]`));
  unique(pageSizes, (size) => size, (index) => `pageSizes[${index}]`);
  check(list ? isCount(pageSize) && pageSize <= 10_000 : pageSizes.includes(pageSize), "pageSize");
  check(initialState === null || isObject(initialState), "initialState");
  check(isObject(defaultFilters), "defaultFilters");
  for (const [key, value] of Object.entries(defaultFilters)) check(typeof value === "string", `defaultFilters.${key}`);
  check(defaultCondition === null || isObject(defaultCondition), "defaultCondition");
  check(Number.isFinite(searchDelay) && searchDelay >= 0, "searchDelay");
  const searchMode = options.searchMode ?? (local ? "instant" : "enter");
  check(searchMode === "instant" || searchMode === "enter", "searchMode");
  check(functions.renderExpanded === null || functions.detailGrid === null, "detailGrid");
  const expands = functions.renderExpanded !== null || functions.detailGrid !== null;
  const connected = Boolean(functions.openDetail || functions.detailHref);
  const rowClick = options.rowClick ?? (connected ? "detail" : "none");
  check(ROW_CLICKS.includes(rowClick), "rowClick");
  if (rowClick === "detail") check(connected, "openDetail");
  if (rowClick === "newTab") check(functions.detailHref !== null, "detailHref");
  if (rowClick === "expand") check(expands, "renderExpanded");
  const recentSearches = flag(options.recentSearches, false, "recentSearches");
  check(!recentSearches || storage !== null, "storage");
  check(Number.isFinite(pollInterval) && pollInterval > 0, "pollInterval");
  check(rowSizing === "auto" || rowSizing === "fixed", "rowSizing");
  check((height === "auto" && !list) || height === "parent" || height === "fill" || isSize(height), "height");
  const virtualScroll = flag(options.virtualScroll, true, "virtualScroll");
  check(virtualScroll || !list, "virtualScroll");
  // 펼침 단추와 행 번호는 체크박스와 같은 칸에 있다.
  const checkboxes = flag(options.checkboxes, true, "checkboxes");
  check(checkboxes || !expands, "checkboxes");
  const { maxSortKeys = null } = options;
  check(maxSortKeys === null || (Number.isSafeInteger(maxSortKeys) && maxSortKeys >= 1 && maxSortKeys <= MOST_SORTS), "maxSortKeys");
  const { layout = null, scroll = null, tree: opened = null, group: gathered = null, cell: left = null, ...query } = initialState ?? {};
  const tree = readTree(options.tree, { local, list, columns, rowKey, readSort });
  if (tree) tree.levels = readLevels(options.tree.levels, { raw: options.columns, columns, readColumns });
  const group = readRowGroup(options.group, { local, columns, tree });
  // 받은 순서를 지키는 계층에서는 머리글로 순서를 바꾸지 않는다.
  if (tree?.sort === "given") for (const column of columns) column.sortable = false;
  columns.forEach(({ rollup }, index) => check(rollup === null || tree !== null || group !== null, `columns[${index}].rollup`));
  // 하위 행은 따로 받으므로 쪽 단위의 보관과 맞지 않는다.
  check(tree === null || local || options.cache === undefined || options.cache === null, "cache");
  const commands = readCommands({ ...options.commands, ...added.commands });
  const parent = readParent(options.parent);
  const place = readStorage(storage);
  const views = readViews(options.views, place);
  const presets = readPresets(options.presets, place);
  const editing = readEditing(options.editing, { local, moving: Boolean(tree?.move) });
  const ownPanel = options.panel === undefined ? undefined : readPanel(options.panel);

  const result = {
    ...functions,
    columns,
    rows: rows && [...rows],
    local,
    rowKey,
    label,
    columnGroups: readGroups(columnGroups),
    theme: readTheme(theme),
    density: readDensity(density),
    motion,
    rowSizing,
    expands,
    height,
    formats: readRules(formats, columns),
    settings: readSettings(settings, commands),
    commands,
    toolbar: withItems(readToolbar(options.toolbar, commands, { views: views !== null, add: editing?.rows.add ?? false, tree: tree !== null || group?.area === false }), added.toolbar, commands),
    addedMenu: [...added.menu],
    addedFiles: [...added.files],
    icons: readIcons(options.icons),
    components: readComponents(options.components),
    ownPanel,
    ...arrangeScreen(readLayout(options.layout), ownPanel),
    ...readSize(options),
    contextMenu: readContextMenu(options.contextMenu),
    interaction: readInteraction(options.interaction),
    views,
    paging,
    virtualScroll,
    checkboxes,
    /** 화면에 행을 고르는 방법이 있는지. 없으면 Space와 메뉴로도 고르지 않는다. */
    picks: checkboxes || rowClick === "select",
    pinnedRows: readPinnedRows(pinnedRows),
    summaryRows: readSummaryRows(summaryRows, local),
    pinLimits: readPinLimits(pinLimits),
    pageSize,
    pageSizes: list ? [pageSize] : [...pageSizes],
    defaultSort: readSort(defaultSort),
    defaultFilters: { ...defaultFilters },
    defaultCondition: defaultCondition && structuredClone(defaultCondition),
    maxSortKeys: flag(options.multiSort, true, "multiSort") ? maxSortKeys : 1,
    advancedSearch: flag(options.advancedSearch, true, "advancedSearch"),
    searchMode,
    searchDelay,
    recentSearches,
    storage: place,
    pager: readPager(pager),
    rowClick,
    keys: readKeys(keys, commands),
    loading: readLoading(loading),
    states: readStates(states),
    filters: joinFilters(readFilters([...(Array.isArray(filters) ? filters : check(false, "filters")), ...added.filters]), parent),
    parent,
    initialState: initialState && structuredClone(query),
    /** 상세에서 돌아올 때의 열 배치와 표시 설정 */
    initialLayout: isObject(layout) ? structuredClone(layout) : null,
    /** 상세에서 돌아올 때의 펼침 */
    initialTree: isObject(opened) ? structuredClone(opened) : null,
    /** 상세에서 돌아올 때의 묶기 */
    initialGroup: isObject(gathered) ? structuredClone(gathered) : null,
    tree,
    group,
    /** 중첩 배열을 편 뒤에 남은 부모 관계. 표를 다시 붙일 때 쓴다. */
    treeParents: null,
    /** 처음 열 때 맨 위에 둘 행의 순번 */
    initialCell: isText(left?.key) && isText(left.column) ? { key: left.key, column: left.column } : null,
    initialRow: Number.isSafeInteger(scroll?.row) && scroll.row > 0 ? scroll.row : 0,
    permissions: readPermissions(permissions),
    can: readFunction(options.can, "can"),
    reveal: readReveal(options.reveal),
    audit: readFunction(options.audit, "audit"),
    auditTargets: flag(options.auditTargets, false, "auditTargets"),
    cache: readCache(options.cache, { storage: place, local }),
    egress: readEgress(options.egress, check),
    presets,
    exporting: readExporting(options.exporting, { local, list, columns, files: added.files }),
    watermark: readWatermark(options.watermark),
    printing: readPrinting(options.printing, { list, jobs: isObject(options.jobs), columns }),
    importing: readImporting(options.importing, { local, storage: place, rowKey, columns, files: added.files }),
    editing,
    formulas: readFormulas(options.formulas, columns, { rowKey, isLabel }),
    find: readFind(options.find),
    jobs: readJobs(options.jobs),
    aggregates: readAggregates(options.aggregates, columns, { list }),
    aggregate: readFunction(options.aggregate, "aggregate"),
    live: readLive(options.live),
    presence: readPresence(options.presence),
    split: readSplit(options.split),
    cards: readCards(options.cards, columns),
    compare: readCompare(options.compare, columns, readFunction),
    statusItems: readStatusItems(options.statusItems),
    auditValues: flag(options.auditValues, false, "auditValues"),
    pollInterval,
    locale: readLocale(locale),
    messages: readMessages(messages),
    region: readRegion(region),
    direction: readDirection(direction),
  };
  const served = EXPORT_FUNCTIONS.every((name) => result[name]);
  // 브라우저 처리 표는 연결 함수가 없어도 파일을 만든다. 있으면 큰 파일만 서버에 맡긴다.
  result.exportLocal = local && result.exporting !== null;
  result.exportServed = served;
  result.exportConnected = served || result.exportLocal;
  return result;
}

const withItems = (toolbar, names, commands) => ({ ...toolbar, items: [...toolbar.items, ...readItems(names, commands, "toolbar.items")] });

function joinFilters(filters, parent) {
  if (!parent) return filters;
  check(filters.every(({ key }) => key !== parent.column), "parent.column");
  return [...filters, parentFilter(parent)];
}

/** 지금 언어, 그 부모, 한국어 순으로 찾고 모두 없으면 처음 것을 쓴다. */
function pick(label, locale) {
  if (typeof label === "string") return label;
  const found = localeChain(locale).find((name) => Object.hasOwn(label, name));
  return found === undefined ? Object.values(label)[0] : label[found];
}

/** 툴바와 메뉴 항목의 이름을 지금 언어로 고른다. */
export function localizeItems(items, locale) {
  return items.map((item) => {
    if (typeof item === "string") return item;
    const next = { ...item };
    for (const name of ["menu", "label"]) if (item[name] !== undefined) next[name] = pick(item[name], locale);
    if (item.items) next.items = localizeItems(item.items, locale);
    return next;
  });
}

/** 언어마다 다른 이름과 문구를 지금 언어로 고른다. */
export function localize(options, locale = options.locale) {
  const choices = (list) => list && list.map((option) => ({ ...option, label: pick(option.label, locale) }));
  const inTongue = (column) => ({ ...column, title: pick(column.title, locale), options: choices(column.options) });
  const group = (item) => ({ ...item, title: pick(item.title, locale), children: item.children.map((child) => (typeof child === "string" ? child : group(child))) });
  const messages = { ...messagesOf(locale), ...options.messages };
  // 앱이 제목만 바꿨으면 내장 설명은 그 제목과 맞지 않거나 같은 말을 되풀이한다.
  for (const name of STATE_NAMES) if (Object.hasOwn(options.messages, `status.${name}`) && !Object.hasOwn(options.messages, `status.${name}.text`)) delete messages[`status.${name}.text`];
  // 등록한 테마는 설정 창에서 이름 그대로 보인다.
  for (const name of THEMES) messages[`theme.${name}`] ??= name;
  const named = (item, field) => (item[field] === undefined || item[field] === null ? item : { ...item, [field]: pick(item[field], locale) });
  return {
    ...options,
    locale,
    messages,
    label: options.label === null ? messages.label : pick(options.label, locale),
    columns: options.columns.map(inTongue),
    tree: options.tree && { ...options.tree, levels: localizeLevels(options.tree.levels, inTongue) },
    columnGroups: options.columnGroups.map(group),
    layout: named(named(options.layout, "title"), "description"),
    commands: Object.fromEntries(Object.entries(options.commands).map(([name, command]) => [name, named(command, "label")])),
    toolbar: { ...options.toolbar, items: localizeItems(options.toolbar.items, locale) },
    panel: options.panel && { ...options.panel, items: options.panel.items.map((item) => named(item, "title")) },
    jobs: options.jobs && { ...options.jobs, statuses: Object.fromEntries(Object.entries(options.jobs.statuses).map(([name, status]) => [name, named(status, "title")])) },
    views: options.views && { ...options.views, groups: choices(options.views.groups) },
    parent: options.parent && named(options.parent, "empty"),
    formulas: options.formulas && { ...options.formulas, errors: Object.fromEntries(Object.entries(options.formulas.errors).map(([code, error]) => [code, named(named(error, "title"), "help")])) },
    summaryRows: options.summaryRows.map((row) => ({ ...row, label: pick(row.label, locale) })),
    addedFiles: options.addedFiles.map((file) => ({ ...file, label: pick(file.label, locale) })),
    filters: options.filters.map((filter) => (filter.outer ? filter : { ...filter, label: pick(filter.label, locale), options: choices(filter.options) })),
  };
}
