// 집계한 결과를 그릴 자료로 바꾸고, 고른 항목을 표의 조건으로 바꾼다. DOM과 차트 엔진은 모른다.

import { byText, groupText, wireBy } from "./group-text.js";
import { adds, isRound, MAX_ROWS, MAX_SERIES, mayStack } from "./options-chart.js";
import { cellText, valueText } from "./pivot-model.js";

/** 묶음을 다른 묶음과 가르는 이름. 표에서 온 값이므로 화면에는 그대로 보이지 않는다. */
export const OTHERS = "\u0000others";

export const itemKey = ({ x, series = null }) => JSON.stringify([x, series]);
export const readKey = (key) => {
  const [x, series] = JSON.parse(key);
  return { x, series };
};

/** 핵심 로직이나 서버에 물을 계획 */
export function chartPlan({ x, series, values }, { calendar, items }) {
  return {
    rows: x ? [wireBy(x)] : [], columns: series ? [wireBy(series)] : [], values: values.map(({ key, kind }) => (key === null ? { kind } : { key, kind })),
    calculated: [], after: [], calendar, limits: { rows: items, columns: 100 },
  };
}

function shortDate(by, token, view) {
  if (token === null) return null;
  const [year, rest, day] = token.split("-");
  const short = `${year.slice(2)}.`;
  if (by.unit === "month") return `${short}${Number(rest)}`;
  if (by.unit === "day" || by.unit === "week") return `${Number(rest)}.${Number(day)}`;
  if (by.unit === "quarter") return `${short}${rest}`;
  return groupText(by, token, view);
}

/**
 * `{ categories: [{ token, text }], series: [{ token, text, value, values, texts }] }`로 바꾼다.
 * 많은 계열과 조각은 «기타»로 모은다. 더할 수 없는 집계면 넘친 것을 빼고 `omitted`로 알린다.
 */
export function chartData(chart, result, view) {
  const { x, values, dates } = chart;
  const over = result.columns.findIndex(({ path }) => path.length === 0);
  // 더할 수 없는 값의 원형에는 계열을 더하는 대신 전체의 값을 쓴다.
  const split = isRound(chart.type) && !adds(values[0]) && over >= 0 ? null : chart.series;
  const text = (by, token) => {
    const whole = groupText(by, token, view);
    const short = by.unit ? shortDate(by, token, view) ?? whole : whole;
    // 축에 다 적을 자리가 없으면 그리는 쪽이 `short`를 쓴다.
    return { token, text: dates === "short" ? short : whole, short, whole };
  };
  const rows = result.rows.map(({ path }, at) => ({ path, at })).filter(({ path }) => path.length === 1);
  const columns = result.columns.map(({ path }, at) => ({ path, at }));
  const categories = rows.map(({ path, at }) => ({ ...text(x, path[0]), at }));
  const cell = (row, column, spot) => result.cells[row]?.[column]?.[spot] ?? null;
  let series;
  if (split) {
    series = columns.filter(({ path }) => path.length === 1).map(({ path, at }) => ({ ...text(split, path[0]), value: values[0], pick: (row) => cell(row, at, 0) }));
  } else {
    const whole = columns.find(({ path }) => path.length === 0)?.at ?? 0;
    const used = isRound(chart.type) ? values.slice(0, 1) : values;
    series = used.map((value, spot) => ({ token: null, text: valueText(value, view), value, pick: (row) => cell(row, whole, spot) }));
  }
  const total = (row) => series.reduce((sum, { pick }) => sum + (pick(row) ?? 0), 0);
  if (chart.order !== "name") categories.sort((one, other) => (chart.order === "desc" ? total(other.at) - total(one.at) : total(one.at) - total(other.at)));
  return finish(chart, { categories, series: series.map(({ pick, ...rest }) => ({ ...rest, values: categories.map(({ at }) => pick(at)) })), split: Boolean(split) }, view);
}

/** 이미 센 값(피벗의 결과)이나 위에서 센 값을 그릴 수 있게 다듬는다. */
export function finish(chart, { categories, series, split, texts = null }, view) {
  const omitted = { series: 0, categories: 0, negative: 0 };
  const sum = (list) => (list.every((value) => value === null) ? null : list.reduce((total, value) => total + (value ?? 0), 0));
  const most = chart.type === "heatmap" ? MAX_ROWS : MAX_SERIES;
  if (isRound(chart.type)) {
    // 조각의 크기는 합에서 차지하는 몫이므로 계열을 모두 더하고, 음수는 그릴 수 없다.
    const [first] = series;
    let values = series.length > 1 && split && adds(first.value) ? categories.map((_, at) => sum(series.map((item) => item.values[at]))) : first?.values ?? [];
    const kept = categories.map((item, at) => ({ item, value: values[at] }));
    omitted.negative = kept.filter(({ value }) => value !== null && value < 0).length;
    let slices = kept.filter(({ value }) => value !== null && value > 0);
    if (slices.length > MAX_SERIES) {
      const order = [...slices].sort((one, other) => other.value - one.value);
      const large = new Set(order.slice(0, MAX_SERIES - 1));
      const rest = order.slice(MAX_SERIES - 1);
      const others = view.say("chartOthers", { count: rest.length });
      slices = slices.filter((slice) => large.has(slice));
      if (adds(first.value)) slices.push({ item: { token: OTHERS, text: others, whole: others }, value: sum(rest.map(({ value }) => value)) });
      else omitted.categories = rest.length;
    }
    categories = slices.map(({ item }) => item);
    values = slices.map(({ value }) => value);
    series = first ? [{ ...first, token: null, text: split ? valueText(first.value, view) : first.text, values }] : [];
  } else if (series.length > most) {
    const rest = series.slice(most - (split && adds(series[0].value) ? 1 : 0));
    if (split && adds(series[0].value)) {
      series = [...series.slice(0, most - 1), { ...rest[0], token: OTHERS, text: view.say("chartOthers", { count: rest.length }), whole: null, values: categories.map((_, at) => sum(rest.map((item) => item.values[at]))) }];
    } else {
      series = series.slice(0, most);
      omitted.series = rest.length;
    }
  }
  const write = texts ?? ((value, given) => cellText(value, given, view));
  for (const item of series) item.texts = item.values.map((given) => write(item.value, given));
  return { categories, series, split: split && !isRound(chart.type), omitted, ...stackOf(chart, series) };
}

/** 실제로 쌓을 방법과, 고른 대로 쌓지 못했으면 그 까닭. 평균은 더할 수 없고 음수에는 100%가 없다. */
function stackOf({ type, stack }, series) {
  if (!mayStack(type) || stack === "none" || series.length < 2) return { stack: "none", unstacked: null };
  if (!series.every(({ value }) => adds(value))) return { stack: "none", unstacked: "chartNoStack" };
  if (stack === "full" && series.some(({ values }) => values.some((value) => value < 0))) return { stack: "stack", unstacked: "chartNoFull" };
  return { stack, unstacked: null };
}

/** 가장 잘 맞는 곧은 선의 두 끝 `[[x, y], [x, y]]`. 점이 셋보다 적으면 null이다. */
export function trendOf(points) {
  const list = points.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  if (list.length < 3) return null;
  const mean = (at) => list.reduce((sum, point) => sum + point[at], 0) / list.length;
  const [mx, my] = [mean(0), mean(1)];
  const spread = list.reduce((sum, [x]) => sum + (x - mx) ** 2, 0);
  if (spread === 0) return null;
  const slope = list.reduce((sum, [x, y]) => sum + (x - mx) * (y - my), 0) / spread;
  const from = Math.min(...list.map(([x]) => x));
  const to = Math.max(...list.map(([x]) => x));
  return [from, to].map((x) => [x, my + slope * (x - mx)]);
}

/** 값의 크기를 나누는 보기 좋은 경계. 양수와 음수가 함께 있으면 0에서 나뉜다. */
export function stepsOf(values, parts = 5) {
  const list = values.filter((value) => value !== null);
  if (list.length === 0) return [];
  const [low, high] = [Math.min(...list), Math.max(...list)];
  if (low === high) return [{ from: low, to: high }];
  const raw = (high - low) / parts;
  const unit = 10 ** Math.floor(Math.log10(raw));
  const size = [1, 2, 2.5, 5, 10].map((times) => times * unit).find((step) => step >= raw - unit * 1e-9);
  const steps = [];
  const start = Math.floor(low / size + 1e-9);
  // 아주 큰 수에서는 1을 더해도 같은 수일 수 있으므로 횟수를 정해 돈다. `size`가 간격의 1배에서 2.5배라 `parts`개면 끝에 닿는다.
  for (let at = 0; at <= parts && ((start + at) * size < high - size * 1e-9 || at === 0); at += 1) steps.push([(start + at) * size, (start + at + 1) * size]);
  const neat = steps.map((ends) => ends.map((end) => Number(end.toPrecision(12))));
  // 큰 수를 줄여 적으면 서로 다른 경계가 같아진다.
  const chosen = neat.every(([from, to]) => from < to) ? neat : steps.filter(([from, to]) => from < to);
  return chosen.length > 0 ? chosen.map(([from, to]) => ({ from, to })) : [{ from: low, to: high }];
}
/** 마지막 구간만 위 끝을 넣는다. 끝을 반올림해 적으므로 가장 큰 값이 살짝 넘을 수 있다. */
export const stepAt = (steps, value) => (value === null ? -1 : (steps.length === 0 ? -1 : Math.max(steps.findLastIndex(({ from }) => value >= from), 0)));

/** 차트의 이름: `지역별 금액 합계` */
export function autoTitle({ x, series, values }, view) {
  const what = values.map((value) => valueText(value, view)).join(", ");
  if (!x) return what;
  return view.say(series ? "chartTitleSplit" : "chartTitle", { x: byText(x, view), series: series ? byText(series, view) : null, value: what });
}

// ── 고른 항목 → 조건 ────────────────────────────────────────────

const iso = (date) => date.toISOString().slice(0, 10);
const day = (year, month, date) => new Date(Date.UTC(year, month - 1, date));
const PARTS = { half: 6, quarter: 3, month: 1 };

/** 날짜 묶음의 처음과 마지막 날. 요일과 시는 한 기간이 아니므로 null이다. */
export function periodOf(unit, token, { fiscalMonth = 1, fiscalDay = 1 } = {}) {
  const [year, rest, date] = token.split("-");
  const first = Number(year);
  if (unit === "year") return [iso(day(first, 1, 1)), iso(day(first, 12, 31))];
  if (unit === "fiscal") return [iso(day(first, fiscalMonth, fiscalDay)), iso(day(first + 1, fiscalMonth, fiscalDay - 1))];
  if (Object.hasOwn(PARTS, unit)) {
    const size = PARTS[unit];
    const from = (Number(rest.replace(/^\D/, "")) - 1) * size + 1;
    return [iso(day(first, from, 1)), iso(day(first, from + size, 0))];
  }
  if (unit === "day") return [token, token];
  if (unit === "week") return [token, iso(day(first, Number(rest), Number(date) + 6))];
  return null;
}

/** 묶음 하나와 같은 뜻의 조건들. 조건으로 적을 수 없으면 null이다. */
function rulesOf(by, token, column, calendar) {
  const { key } = by;
  if (token === OTHERS) return null;
  if (token === null) return [{ key, op: "empty" }];
  if (by.unit) {
    const period = periodOf(by.unit, token, calendar);
    return period && [period[0] === period[1] ? { key, op: "equals", value: period[0] } : { key, op: "between", value: period[0], to: period[1] }];
  }
  if (by.steps) {
    const [from, to] = token.split("..");
    const rules = [...(from === "" ? [] : [{ key, op: "gte", value: Number(from) }]), ...(to === "" ? [] : [{ key, op: "lt", value: Number(to) }])];
    return rules.length > 0 ? rules : [{ key, op: "notEmpty" }];
  }
  if (column.type === "number") return [{ key, op: "equals", value: Number(token) }];
  return [{ key, op: "in", values: [token] }];
}

/** 그 축의 항목으로 표를 좁힐 수 있는지 */
export function canNarrow(by, column) {
  return Boolean(column) && column.filterable !== false && !["weekday", "hour"].includes(by?.unit);
}

const both = (rules) => (rules.length === 1 ? rules[0] : { all: rules });
/** 같은 열의 값을 고르는 조건은 하나로 모은다. 조건의 개수에 한도가 있다. */
function either(list) {
  const named = list.filter((rule) => rule.op === "in");
  const merged = named.length > 1 ? [{ ...named[0], values: named.flatMap(({ values }) => values) }, ...list.filter((rule) => rule.op !== "in")] : list;
  return merged.length === 1 ? merged[0] : { any: merged };
}

/** 고른 항목의 합집합. 하나라도 조건으로 적을 수 없으면 null이다. */
export function focusOf(keys, { x, series }, { columnsByKey, calendar }) {
  if (keys.length === 0) return null;
  const read = (by, token) => {
    const rules = by && rulesOf(by, token, columnsByKey.get(by.key), calendar);
    return rules && both(rules);
  };
  const picked = keys.map(readKey);
  if (!series) {
    const list = picked.map((item) => read(x, item.x));
    return list.includes(null) ? null : either(list);
  }
  const byX = new Map();
  for (const item of picked) {
    const name = JSON.stringify(item.x);
    byX.set(name, [...byX.get(name) ?? [], item]);
  }
  const list = [...byX.values()].map((items) => {
    const parts = [read(x, items[0].x), ...[items.map((item) => read(series, item.series))].map((rules) => (rules.includes(null) ? null : either(rules)))];
    return parts.includes(null) ? null : { all: parts };
  });
  return list.includes(null) ? null : list.length === 1 ? list[0] : { any: list };
}

/** 견주기 위해 이름과 순서를 맞춘 글자 */
export function signOf(rule) {
  if (Array.isArray(rule)) return `[${rule.map(signOf).sort().join()}]`;
  if (typeof rule !== "object" || rule === null) return JSON.stringify(rule);
  return `{${Object.keys(rule).filter((name) => rule[name] !== undefined && rule[name] !== null).sort().map((name) => `${name}:${signOf(rule[name])}`).join()}}`;
}

/** `focusOf`를 거꾸로 푼다. `keys`의 일부로 그 조건을 만들 수 없으면 빈 배열이다. */
export function picksOf(focus, keys, chart, context) {
  const parts = (focus.any ?? [focus]).flatMap((part) => (part.op === "in" ? part.values.map((value) => ({ ...part, values: [value] })) : [part]));
  const wanted = new Set(parts.flatMap((part) => {
    const rules = chart.series && part.all;
    if (!rules) return [part];
    const [x, ...rest] = rules;
    const [last] = rest;
    const each = (last?.any ?? [last]).flatMap((rule) => (rule?.op === "in" ? rule.values.map((value) => ({ ...rule, values: [value] })) : [rule]));
    return each.map((rule) => ({ all: [x, rule] }));
  }).map(signOf));
  const found = keys.filter((key) => wanted.has(signOf(focusOf([key], chart, context))));
  return found.length > 0 && signOf(focusOf(found, chart, context)) === signOf(focus) ? found : [];
}

/** 자동으로 나눈 구간을 이미 나온 경계로 고정한다. 일부 행만 다시 셀 때 같은 묶음에 들게 한다. */
export function fixSteps(by, tokens) {
  if (!by?.steps) return by;
  const edges = [...new Set(tokens.filter(Boolean).flatMap((token) => token.split("..")).filter((edge) => edge !== "").map(Number))].sort((one, other) => one - other);
  return edges.length === 0 ? by : { ...by, steps: { edges } };
}

/** 이름마다 색의 자리를 하나씩 준다. 걸러서 계열이 줄어도 남은 계열의 색은 그대로다. */
export class Slots {
  #slots = new Map();

  assign(names) {
    const used = new Set(names.filter((name) => this.#slots.has(name)).map((name) => this.#slots.get(name)));
    for (const name of names) {
      if (this.#slots.has(name)) continue;
      const free = Array.from({ length: MAX_SERIES }, (_, at) => at).find((at) => !used.has(at)) ?? 0;
      // 보이지 않는 계열이 갖던 자리를 넘겨받으면 다시 나타났을 때 새 자리를 준다.
      for (const [other, at] of this.#slots) if (at === free) this.#slots.delete(other);
      this.#slots.set(name, free);
      used.add(free);
    }
    return names.map((name) => this.#slots.get(name));
  }

  clear() {
    this.#slots.clear();
  }
}
