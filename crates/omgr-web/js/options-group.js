// 행 묶기의 옵션과 보기에 저장한 묶기의 검사. 규약은 docs/grouping.md다.

import { OmgrError } from "./core.js";
import { readFunction } from "./registry.js";

/** 날짜를 묶는 단위 */
export const UNITS = Object.freeze(["year", "half", "quarter", "month", "week", "day", "weekday", "hour", "fiscal"]);
/** 소계를 보일 자리 */
export const SUBTOTALS = Object.freeze(["top", "bottom", "both", "collapsed", "none"]);
/** 숫자 열에만 쓰는 집계 */
const NUMERIC = ["sum", "avg", "median", "stdev", "variance", "stdevAll", "varianceAll", "share", "shareParent"];
export const KINDS = Object.freeze([...NUMERIC, "min", "max", "count", "rows", "distinct", "duplicates", "first", "last"]);
/** 한꺼번에 묶을 수 있는 단계. 핵심 로직의 한계와 같다. */
export const MAX_LEVELS = 8;
const MAX_PARTS = 100;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isParts = (value) => Number.isSafeInteger(value) && value >= 2 && value <= MAX_PARTS;

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

/** 그 열에 쓸 수 있는 집계인지 */
export function kindFits(kind, type) {
  if (typeof kind === "function") return true;
  if (NUMERIC.includes(kind)) return type === "number";
  if (kind === "min" || kind === "max") return type === "number" || type === "date";
  return KINDS.includes(kind);
}

/** 숫자 구간: `"auto"`, `{ size, from }`, `{ edges }`, `{ parts }`나 `{ percentile }` */
function readSteps(steps, path) {
  if (steps === undefined || steps === null) return null;
  if (steps === "auto") return { parts: 5 };
  check(isObject(steps), path);
  const { size, from = 0, edges, parts, percentile } = steps;
  check([size, edges, parts, percentile].filter((value) => value !== undefined).length === 1, path);
  if (size !== undefined) {
    check(Number.isFinite(size) && size > 0, `${path}.size`);
    check(Number.isFinite(from), `${path}.from`);
    return { size, from };
  }
  if (edges !== undefined) {
    // 겹치거나 뒤바뀐 구간은 한 값이 두 묶음에 들게 한다.
    const ordered = Array.isArray(edges) && edges.length > 0 && edges.every((edge, at) => Number.isFinite(edge) && (at === 0 || edges[at - 1] < edge));
    check(ordered, `${path}.edges`);
    return { edges: [...edges] };
  }
  check(isParts(parts ?? percentile), `${path}.${parts === undefined ? "percentile" : "parts"}`);
  return parts === undefined ? { percentile } : { parts };
}

/** 묶는 기준 하나. 글자만 적으면 열의 `group`에 정한 단위나 구간을 쓴다. */
export function readBy(item, columns, path) {
  const given = typeof item === "string" ? { key: item } : item;
  check(isObject(given), path);
  const column = columns.find(({ key }) => key === given.key);
  check(column !== undefined && column.groupable !== false, `${path}.key`);
  const { type, grouping = {} } = column;
  const unit = given.unit !== undefined ? given.unit : type === "date" ? grouping.unit ?? "month" : null;
  check(unit === null || (type === "date" && UNITS.includes(unit)), `${path}.unit`);
  const steps = readSteps(given.steps !== undefined ? given.steps : grouping.steps, `${path}.steps`);
  check(steps === null || type === "number", `${path}.steps`);
  const { direction = "asc", order = grouping.order ?? [] } = given;
  check(direction === "asc" || direction === "desc", `${path}.direction`);
  check(Array.isArray(order) && order.every((value) => ["string", "number", "boolean"].includes(typeof value)), `${path}.order`);
  return { key: given.key, unit, steps, direction, order: order.map(String) };
}

/** 같은 열은 단위가 다를 때만 두 번 쓴다. */
export const sameBy = (one, other) => one.key === other.key && one.unit === other.unit;

export function readByList(list, columns, path) {
  check(Array.isArray(list) && list.length <= MAX_LEVELS, path);
  const read = list.map((item, at) => readBy(item, columns, `${path}[${at}]`));
  read.forEach((by, at) => check(!read.slice(0, at).some((other) => sameBy(other, by)), `${path}[${at}].key`));
  return read;
}

/** 저장한 묶기에서 지금 쓸 수 있는 것만 남긴다. 열이 없어졌거나 볼 수 없게 됐을 수 있다. */
export function keepBy(list, columns) {
  const kept = [];
  for (const item of Array.isArray(list) ? list.slice(0, MAX_LEVELS) : []) {
    try {
      const by = readBy(item, columns, "by");
      if (!kept.some((other) => sameBy(other, by))) kept.push(by);
    } catch {
      // 읽을 수 없는 기준은 건너뛴다.
    }
  }
  return kept;
}

/** 열의 `group`: 그 열로 묶을 때의 처음 단위, 구간이나 값의 순서 */
export function readGrouping(group, type, path) {
  if (group === undefined || group === true) return { groupable: true, grouping: {} };
  if (group === false) return { groupable: false, grouping: {} };
  check(isObject(group), path);
  const { unit, steps, order } = group;
  check(unit === undefined || (type === "date" && (unit === null || UNITS.includes(unit))), `${path}.unit`);
  check(steps === undefined || type === "number", `${path}.steps`);
  check(order === undefined || Array.isArray(order), `${path}.order`);
  return { groupable: true, grouping: { ...(unit === undefined ? {} : { unit }), ...(steps === undefined ? {} : { steps: readSteps(steps, `${path}.steps`) }), ...(order === undefined ? {} : { order }) } };
}

/** `{ weekStart: 1~7, fiscalStart: "MM-DD" }` */
export function readCalendar({ weekStart = 1, fiscalStart = "01-01" }, path) {
  check(Number.isInteger(weekStart) && weekStart >= 1 && weekStart <= 7, `${path}.weekStart`);
  const [, month, day] = /^(\d{2})-(\d{2})$/.exec(fiscalStart) ?? [];
  // 해마다 있는 날이어야 한다.
  check(Number(month) >= 1 && Number(month) <= 12 && Number(day) >= 1 && Number(day) <= 28, `${path}.fiscalStart`);
  return { weekStart, fiscalMonth: Number(month), fiscalDay: Number(day) };
}

export function readRowGroup(group, { local, columns, tree }) {
  if (group === undefined || group === null || group === false) return null;
  const given = group === true ? {} : Array.isArray(group) ? { by: group } : group;
  check(isObject(given), "group");
  // 자료에 이미 상하 관계가 있으면 어느 쪽으로 펼칠지 알 수 없다.
  check(tree === null, "group");
  const { by = [], subtotal = "top", expanded = 0, area = true, user = true, accordion = false } = given;
  check(SUBTOTALS.includes(subtotal), "group.subtotal");
  check(typeof expanded === "boolean" || (Number.isSafeInteger(expanded) && expanded >= 0), "group.expanded");
  for (const [name, value] of Object.entries({ area, user, accordion })) check(typeof value === "boolean", `group.${name}`);
  const loadLeaves = readFunction(given.loadLeaves, "group.loadLeaves");
  const select = given.select ?? (local || loadLeaves ? "all" : "shown");
  check(select === "all" || select === "shown", "group.select");
  check(local || select !== "all" || loadLeaves !== null, "group.loadLeaves");
  return {
    by: readByList(by, columns, "group.by"), subtotal, area, user, calendar: readCalendar(given, "group"),
    /** 계층 표에 넘길 설정 */
    tree: {
      form: null, field: null, separator: "/", column: null, load: "all", page: "rows", childPageSize: 50, maxDepth: null, expandLimit: null,
      expanded: expanded === true ? null : Number(expanded), accordion, match: "only", sort: "siblings", select, counts: false, icon: null, loadChildren: null, loadLeaves,
    },
  };
}
