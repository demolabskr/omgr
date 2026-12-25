// 묶음의 이름과 집계한 값의 글자. 묶은 표와 피벗이 함께 쓴다. DOM은 모른다.

import { cellText } from "./cell-kinds.js";
import { intl, offsetsOf } from "./region.js";
import { totalText } from "./totals.js";

/** 묶음의 줄에 쓰는 행 키의 앞부분. 핵심 로직과 같다. */
const HEADING = "omgr:group:";
/** `omgr-query`가 여러 값의 묶음을 적는 표시 */
const LIST_MARK = "\u001F";
export const isHeadingKey = (key) => typeof key === "string" && key.startsWith(HEADING);

/** 키에 담긴 묶음의 표기. 맨 위부터다. */
export function pathOf(key) {
  try {
    const path = JSON.parse(key.slice(HEADING.length));
    return Array.isArray(path) ? path : [];
  } catch {
    return [];
  }
}

const COUNTS = ["count", "rows", "distinct", "duplicates"];
const SPREAD = ["avg", "median", "stdev", "variance", "stdevAll", "varianceAll"];

const utc = (year, month, day) => new Date(Date.UTC(year, month - 1, day));
const dated = (locale, options, date) => intl(Intl.DateTimeFormat, locale, { ...options, timeZone: "UTC" }).format(date);
const numberOf = (view, value) => intl(Intl.NumberFormat, view.options.region?.number ?? view.options.locale, { maximumFractionDigits: 10 }).format(value);

function unitText(unit, token, { t, options: { locale } }) {
  const [year, rest, day] = token.split("-");
  switch (unit) {
    case "year": return dated(locale, { year: "numeric" }, utc(Number(year), 1, 1));
    case "half": return t(rest === "H1" ? "groupHalf1" : "groupHalf2", { year });
    case "quarter": return t("groupQuarter", { year, quarter: rest.slice(1) });
    case "month": return dated(locale, { year: "numeric", month: "long" }, utc(Number(year), Number(rest), 1));
    case "week": {
      const from = utc(Number(year), Number(rest), Number(day));
      const to = new Date(from.getTime() + 6 * 86_400_000);
      return intl(Intl.DateTimeFormat, locale, { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }).formatRange(from, to);
    }
    case "day": return dated(locale, { year: "numeric", month: "long", day: "numeric" }, utc(Number(year), Number(rest), Number(day)));
    // 2024-01-01은 월요일이다.
    case "weekday": return dated(locale, { weekday: "long" }, utc(2024, 1, Number(token)));
    case "hour": return t("groupHour", { hour: Number(token) });
    default: return t("groupFiscal", { year });
  }
}

function stepText(column, token, view) {
  const [from, to] = token.split("..").map((edge) => (edge === "" ? null : numberText(column, Number(edge), view)));
  if (from === null && to === null) return view.t("groupStepAll");
  if (from === null) return view.t("groupStepUnder", { to });
  return to === null ? view.t("groupStepOver", { from }) : view.t("groupStep", { from, to });
}

/** 경계는 열의 표시 형식으로 적는다. 형식이 행에 기대거나 자릿수를 줄이면 숫자를 그대로 적는다. */
function numberText(column, value, view) {
  const text = Number.isInteger(value) && column.cell?.kind !== "progress" ? textOf(column, value, view) : "";
  return text === "" ? numberOf(view, value) : text;
}

function textOf(column, value, view) {
  try {
    return cellText(column, value, { [column.key]: value }, view.cellContext);
  } catch {
    return String(value);
  }
}

/** 묶음 하나의 이름. `token`이 없으면 빈 값이다. */
export function groupText(by, token, view) {
  const column = view.columnsByKey.get(by.key);
  if (token === null || token === undefined) return view.t("groupEmpty");
  if (by.unit) return unitText(by.unit, token, view);
  if (!column) return token;
  // 여러 값을 고른 셀의 묶음은 값마다 앞에 표시가 붙어 있다.
  if (token.startsWith(LIST_MARK)) return textOf(column, token.slice(1).split(LIST_MARK), view);
  if (by.steps) return stepText(column, token, view);
  const value = column.type === "number" ? Number(token) : token === "true" ? true : token === "false" ? false : token;
  return textOf(column, value, view) || token;
}

/** 집계한 값의 글자. 계산하지 못했으면 null이다. */
export function measureText(column, kind, value, view) {
  if (value === null || value === undefined) return null;
  if (typeof kind === "function") return textOf(column, value, view);
  if (COUNTS.includes(kind)) return numberOf(view, value);
  if (kind === "share" || kind === "shareParent") {
    return intl(Intl.NumberFormat, view.options.region?.number ?? view.options.locale, { style: "percent", maximumFractionDigits: 1 }).format(value);
  }
  if (SPREAD.includes(kind)) return totalText(column, "avg", value, { [column.key]: value }, view);
  return textOf(column, value, view);
}

/** 열 이름 뒤에 붙일 기준의 이름: `주문일(월)` */
export function byText(by, view) {
  const title = view.columnsByKey.get(by.key)?.title ?? by.key;
  const { unit, steps } = by;
  const part = unit ? view.t(`groupUnit.${unit}`)
    : !steps ? null
    : steps.percentile ? view.t("groupPercentile", { count: steps.percentile })
    : steps.parts ? view.t("groupAuto")
    : steps.size ? view.t("groupSize", { size: numberOf(view, steps.size) }) : view.t("groupEdges");
  return part ? `${title} (${part})` : title;
}

/** 요청에 싣는 기준. 핵심 로직과 서버가 같은 것을 받는다. */
export function wireBy({ key, unit, steps, direction, order }) {
  const cut = steps && (steps.parts ? { auto: steps.parts } : steps.percentile ? { percentile: steps.percentile } : steps.edges ? { edges: steps.edges } : { every: { size: steps.size, from: steps.from } });
  return { key, ...(unit ? { unit } : {}), ...(cut ? { steps: cut } : {}), descending: direction === "desc", ...(order.length > 0 ? { order } : {}) };
}

/** 요청에 싣는 달력. 날짜를 화면에 보일 때와 같은 시간대를 쓴다. */
export const wireCalendar = (calendar, region) => ({
  ...calendar, offsets: offsetsOf(region?.timeZone),
});
