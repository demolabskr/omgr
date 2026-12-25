// 잘못되었거나 효과가 없는 옵션과 자주 하는 실수를 찾는다. 글이 아니라 코드와 위치를 돌려준다.

import { OmgrError } from "./core.js";
import { COLUMN_OPTIONS, DEPRECATED, OPTIONS } from "./devtools-names.js";
import { describeError, namesOf } from "./devtools-record.js";
import { MESSAGES } from "./messages.js";
import { readOptions } from "./options.js";
import { arrange, readPlugins } from "./plugins.js";

/** 높이를 정하지 않은 표가 이보다 많이 그리면 느려진다. */
const MANY_ROWS = 300;
/** `resultId`가 잇달아 이만큼 달라지면 자료가 바뀐 것이 아니라고 본다. */
const UNSTABLE = 3;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** 한 글자를 넣고 빼고 바꾸는 횟수 */
function distance(one, other) {
  let row = Array.from({ length: other.length + 1 }, (_, at) => at);
  for (let at = 1; at <= one.length; at += 1) {
    const next = [at];
    for (let to = 1; to <= other.length; to += 1) next.push(Math.min(row[to] + 1, next[to - 1] + 1, row[to - 1] + (one[at - 1] === other[to - 1] ? 0 : 1)));
    row = next;
  }
  return row.at(-1);
}

/** 잘못 적었을 법한 이름. 없으면 null이다. */
export function nearest(name, names) {
  const ranked = names.map((known) => [distance(name.toLowerCase(), known.toLowerCase()), known]).sort(([one], [other]) => one - other);
  return ranked[0][0] <= (name.length < 5 ? 1 : 2) ? ranked[0][1] : null;
}

function unknown(given, names, at) {
  return Object.keys(given).filter((name) => given[name] !== undefined && !names.includes(name)).map((name) => {
    const near = nearest(name, names);
    return { code: "OPTION_UNKNOWN", level: "warning", path: `${at}${name}`, ...(near ? { near } : {}) };
  });
}

/** 적었지만 다른 옵션 때문에 쓰지 않는 것. `given`은 앱이 준 옵션, `options`는 기본값을 채운 것이다. */
function idle(given, options) {
  const found = [];
  const none = (path, why) => found.push({ code: "OPTION_NO_EFFECT", level: "warning", path, why });
  const has = (name) => given[name] !== undefined && given[name] !== null && given[name] !== false;
  const list = options.paging !== "pages";
  if (has("searchDelay") && options.searchMode === "enter") none("searchDelay", "enter");
  if (has("bottomGap") && options.height !== "fill") none("bottomGap", "fill");
  for (const name of ["pageSizes", "pager"]) if (has(name) && list) none(name, "pages");
  if (has("virtualScroll") && options.height === "auto" && options.maxHeight === null && !options.resizableHeight) none("virtualScroll", "height");
  for (const name of ["auditTargets", "auditValues"]) if (has(name) && !options.audit) none(name, "audit");
  if (has("findCells") && !options.find) none("findCells", "find");
  if (has("renderDetail") && !options.panel?.items.some(({ id }) => id === "detail")) none("renderDetail", "detail");
  if (has("statusItems") && !options.areas.status) none("statusItems", "status");
  const columns = Array.isArray(given.columns) ? given.columns : [];
  columns.forEach((column, at) => {
    if (!isObject(column)) return;
    if (column.compare && !options.local) none(`columns[${at}].compare`, "server");
    if (column.editable && !options.editing) none(`columns[${at}].editable`, "editing");
  });
  if (!options.local && Array.isArray(given.filters)) given.filters.forEach((filter, at) => { for (const name of ["test", "testAll"]) if (filter?.[name]) none(`filters[${at}].${name}`, "server"); });
  return found;
}

/** 앱이 준 옵션에서 찾은 것 */
export function inspectOptions(given, options) {
  const found = unknown(given, OPTIONS, "");
  for (const [name, near] of Object.entries(DEPRECATED)) if (given[name] !== undefined) found.push({ code: "OPTION_DEPRECATED", level: "warning", path: name, near });
  if (Array.isArray(given.columns)) given.columns.forEach((column, at) => { if (isObject(column)) found.push(...unknown(column, COLUMN_OPTIONS, `columns[${at}].`)); });
  if (isObject(given.messages)) found.push(...unknown(given.messages, Object.keys(MESSAGES.ko), "messages."));
  return options ? [...found, ...idle(given, options)] : found;
}

/** 표를 만들지 않고 옵션을 본다. 잘못된 값이 있으면 첫 번째가 오류다. */
export function inspect(given) {
  if (!isObject(given)) return [{ code: "OPTION_INVALID", level: "error", path: "options" }];
  try {
    // 플러그인이 더하는 이름은 켜 보아야 안다. 여기서는 플러그인의 관계만 본다.
    if (given.plugins?.length > 0) {
      arrange(readPlugins(given.plugins).filter(({ enabled }) => enabled).map(({ plugin }) => plugin));
      return inspectOptions(given, null);
    }
    return inspectOptions(given, readOptions(given));
  } catch (error) {
    if (!(error instanceof OmgrError)) throw error;
    return [{ code: error.code, level: "error", path: error.path }, ...inspectOptions(given, null)];
  }
}

function wrongKeys({ options: { rowKey, local }, source, rows }) {
  const list = local ? source.known : rows.received();
  const keys = list.map((row) => row?.[rowKey]);
  const strange = keys.filter((key) => typeof key !== "string").length;
  if (strange > 0) return { code: "ROW_KEY_MISSING", level: "error", path: "rowKey", count: strange };
  const seen = new Set();
  const again = keys.filter((key) => key === "" || seen.size === seen.add(key).size).length;
  return { code: "ROW_KEY_DUPLICATE", level: "error", path: "rowKey", count: again };
}

/** 붙어 있는 표에서 찾은 것. `watched`는 기록하면서 본 것이다. */
export function inspectGrid(grid, inner, watched) {
  const { given, options, view, plugins } = inner;
  if (!options) return [];
  const found = inspectOptions(given, options);
  for (const [id, { status, failure }] of plugins?.known ?? []) {
    if (status === "failed") found.push({ level: "error", plugin: id, ...describeError(new OmgrError(failure.code, failure.path), namesOf(inner)) });
  }
  if (!view?.snapshot) return found;
  const { status } = view.snapshot;
  if (getComputedStyle(grid).getPropertyValue("--omgr-text") === "") found.push({ code: "STYLES_MISSING", level: "error" });
  // 숨긴 탭에 든 표는 높이가 없는 것이 맞다.
  const shown = grid.getClientRects().length > 0 && !view.scroll.hidden;
  // 본문의 최소 높이는 늘 지키므로 표가 차지한 자리로도 본다. 자리가 없으면 뒤의 내용과 겹친다.
  const room = Math.min(view.scroll.clientHeight, grid.getBoundingClientRect().height);
  if (shown && status === "ready" && room <= view.head.offsetHeight) found.push({ code: "HEIGHT_ZERO", level: "error", path: "height" });
  if (status === "invalidKeys") found.push(wrongKeys(view));
  const drawn = [...view.rows.drawn()].length;
  if (drawn > MANY_ROWS && !view.rows.virtual) found.push({ code: "ROWS_MANY", level: "warning", count: drawn });
  if (watched.ids.changes >= UNSTABLE) found.push({ code: "RESULT_ID_UNSTABLE", level: "warning", path: "loadPage" });
  for (const [name, ms] of watched.slow) found.push({ code: "HANDLER_SLOW", level: "warning", name, ms });
  return found;
}
