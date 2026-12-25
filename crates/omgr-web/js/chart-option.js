// 그릴 자료를 ECharts의 옵션으로 바꾼다. 화면과 파일이 같은 옵션을 쓴다.

import { isRound } from "./options-chart.js";
import { itemKey, OTHERS, stepAt, trendOf } from "./chart-model.js";
import { intl } from "./region.js";

/** 막대의 두께와 끝의 둥글기, 선의 굵기(px) */
const BAR = 28;
/** 쌓은 막대는 조각 안에 값을 적으므로 더 두껍다. */
const HEAP = 60;
const ROUND = 4;
/** 이보다 적으면 값을 바로 적는다. */
const LABELED = 12;

const parts = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
const luminance = (hex) => {
  const [r, g, b] = parts(hex).map((part) => part / 255).map((part) => (part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** 색을 칠한 면 위의 글자 */
export const inkOn = (hex) => (luminance(hex) > 0.36 ? "#191919" : "#ffffff");

const mix = (one, other, share) => {
  const [from, to] = [parts(one), parts(other)];
  return `#${from.map((part, at) => Math.round(part + (to[at] - part) * share).toString(16).padStart(2, "0")).join("")}`;
};
/** 여러 색을 지나는 줄에서 `share`(0~1)의 색 */
function along(list, share) {
  const spot = Math.min(Math.max(share, 0), 1) * (list.length - 1);
  const at = Math.min(Math.floor(spot), list.length - 2);
  return mix(list[at], list[at + 1], spot - at);
}

/** 히트맵의 구간마다의 색. 0은 바탕에 가깝고 값이 클수록 바탕에서 멀어진다. 음수가 섞이면 다른 색으로 갈린다. */
export function heatColors(steps, look) {
  const far = luminance(look.background) > 0.36 ? look.tones : look.tones.toReversed();
  const ups = steps.filter(({ from }) => from >= 0).length;
  const downs = steps.length - ups;
  if (downs === 0) return steps.map((_, at) => along(far, steps.length === 1 ? 0.6 : at / (steps.length - 1)));
  const red = [mix(look.background, look.series[7], 0.35), look.series[7]];
  // 양쪽의 진하기를 같은 자로 잰다. 작은 음수가 큰 양수만큼 진해 보이지 않는다.
  const span = Math.max(ups, downs, 2) - 1;
  return steps.map((_, at) => (at < downs ? along(red, (downs - 1 - at) / span) : along(far, (at - downs) / span)));
}

/** 축의 눈금. 큰 수는 줄여 적는다. */
export function ticks(max, locale) {
  const short = max >= 10_000;
  return (value) => intl(Intl.NumberFormat, locale, short ? { notation: "compact", maximumFractionDigits: 1 } : { maximumFractionDigits: 2 }).format(value);
}

/** 색을 나눌 대상: 원형은 조각, 산점도는 점, 나머지는 계열이다. 히트맵의 색은 값의 구간이다. */
export function colored({ type }, data) {
  if (type === "heatmap") return [];
  if (type === "scatter") return data.series.slice(1);
  return isRound(type) ? data.categories : data.series;
}
export const nameOf = (item) => (item.token === undefined ? item.text : item.token === null ? item.text : item.token);

/** 조합 차트에서 값을 그리는 모양과 붙는 축. 첫 값은 막대, 나머지는 선이다. */
export const shapeOf = (value, at) => value.shape ?? (at === 0 ? "bar" : "line");
export const sideOf = ({ type }, value) => (type === "combo" ? value.axis ?? "left" : "left");
export const isDual = (chart, { series }) => chart.type === "combo" && new Set(series.map(({ value }) => sideOf(chart, value))).size > 1;

/** 100%로 쌓을 때는 그 칸에서 차지하는 몫을 그린다. */
export function drawnOf({ series, stack }) {
  if (stack !== "full") return series.map(({ values }) => values);
  const totals = series[0].values.map((_, at) => series.reduce((sum, { values }) => sum + (values[at] ?? 0), 0));
  return series.map(({ values }) => values.map((value, at) => (value === null || totals[at] === 0 ? null : value / totals[at])));
}

const edges = (range) => ({ ...(range?.min == null ? {} : { min: range.min }), ...(range?.max == null ? {} : { max: range.max }) });

/**
 * `colors`는 계열이나 조각의 색, `look`은 화면의 글자와 선의 색이다.
 * `picked`는 차트에서 고른 항목, `linked`는 표에서 고른 행이 든 항목, `active`는 키보드로 짚은 항목이다.
 */
export function chartOption(chart, data, { colors, look, locale, numbers, words, width, height, rtl = false, picked = new Set(), linked = new Set(), active = null, animation = false }) {
  const { type } = chart;
  const { categories, series, split } = data;
  const dimmed = picked.size > 0;
  const keyAt = (at, item) => itemKey({ x: categories[at].token, series: split ? item.token : null });
  const styleOf = (key, own = {}) => ({
    ...own,
    ...(dimmed && !picked.has(key) ? { opacity: 0.28 } : {}),
    ...(key === active || linked.has(key) ? { borderColor: look.text, borderWidth: key === active ? 3 : 2 } : {}),
  });
  const text = { color: look.muted, fontFamily: look.font, fontSize: look.size };
  const base = { animation, animationDuration: 240, animationDurationUpdate: 240, textStyle: { fontFamily: look.font, fontSize: look.size }, color: colors };
  const stacked = (data.stack ?? "none") !== "none";
  const marks = categories.length * (stacked ? 1 : series.length);
  // 한글은 글자 크기만큼, 로마자와 숫자는 그 절반쯤 자리를 차지한다.
  const span = (name) => [...name].reduce((sum, letter) => sum + (letter > "\u2e7f" ? 1 : 0.58), 0) * look.size;
  const longest = isRound(type) ? 0 : series.flatMap((item) => item.texts ?? []).reduce((most, word) => Math.max(most, span(word)), 0);
  const roomy = type === "bar" ? height / Math.max(marks, 1) > look.size * 1.6 : (width - 60) / Math.max(marks, 1) > longest + 6;
  const labeled = chart.labels ?? (isRound(type) || (type !== "area" && marks <= LABELED && roomy && height > 110));
  const write = { fontFamily: look.font, fontSize: look.size };

  if (isRound(type)) {
    const [item] = series;
    const sum = item?.values.reduce((total, value) => total + value, 0) ?? 0;
    const share = (value) => intl(Intl.NumberFormat, locale, { style: "percent", maximumFractionDigits: 1 }).format(sum === 0 ? 0 : value / sum);
    const outer = Math.max(Math.min(width * 0.3, height / 2 - 26), 30);
    return {
      ...base,
      series: item ? [{
        type: "pie", radius: [type === "donut" ? outer * 0.58 : 0, outer], center: ["50%", "50%"], startAngle: 90, clockwise: !rtl, avoidLabelOverlap: true, minAngle: 1, selectedMode: false,
        emphasis: { scale: false, itemStyle: { color: "inherit", opacity: 0.85 } },
        label: { show: labeled, color: look.text, ...write, lineHeight: look.size * 1.4, width: Math.max(width * 0.17, 60), overflow: "truncate", formatter: ({ dataIndex }) => `${categories[dataIndex].text}\n${share(item.values[dataIndex])}` },
        labelLine: { show: labeled, length: 8, length2: 8, lineStyle: { color: look.line } },
        itemStyle: { borderColor: look.background, borderWidth: 2 },
        data: item.values.map((value, at) => {
          const key = keyAt(at, item);
          return { value, name: categories[at].text, itemStyle: styleOf(key, { color: colors[at], borderColor: look.background, borderWidth: 2 }) };
        }),
      }] : [],
    };
  }

  const flat = type === "bar";
  const room = Math.max(width / Math.max(categories.length, 1) - 12, 28);
  const tight = !flat && categories.some(({ text: name }) => span(name) > room);
  const written = categories.map(({ text: name, short }) => (tight ? short ?? name : name));
  // 짧은 날짜도 자리가 모자라면 자르지 않고 몇 개를 건너뛴다. 차례가 있어 건너뛴 것을 알 수 있다.
  const dated = categories.some(({ short, whole }) => short !== undefined && short !== whole);
  // 오른쪽에서 왼쪽으로 읽는 화면에서는 첫 항목이 오른쪽에 있다.
  const names = {
    type: "category", data: written, inverse: flat || rtl, axisTick: { show: false }, axisLine: { lineStyle: { color: look.line } }, ...(flat && rtl ? { position: "right" } : {}),
    axisLabel: { ...text, hideOverlap: true, ...(flat ? { width: Math.max(width * 0.28, 60), overflow: "truncate" } : categories.length <= 12 && !(dated && written.some((name) => span(name) > room)) ? { interval: 0, width: room, overflow: "truncate" } : {}) },
  };
  const frame = { left: 6, right: 14, top: 12, bottom: 4, outerBoundsMode: "same", outerBoundsContain: "axisLabel" };

  if (type === "heatmap") {
    const tall = height / Math.max(series.length, 1);
    const shown = chart.labels ?? (room > longest && tall > look.size * 1.8);
    const steps = data.steps ?? [];
    return {
      ...base, grid: frame, xAxis: { ...names, axisLine: { show: false } },
      yAxis: { type: "category", data: series.map((item) => item.text), inverse: true, axisTick: { show: false }, axisLine: { show: false }, ...(rtl ? { position: "right" } : {}), axisLabel: { ...text, hideOverlap: true, width: Math.max(width * 0.24, 60), overflow: "truncate" } },
      visualMap: { type: "piecewise", show: false, seriesIndex: 0, dimension: 2, pieces: steps.map(({ from, to }, at) => ({ gte: from, ...(at === steps.length - 1 ? { lte: to } : { lt: to }), color: colors[at] })) },
      series: [{
        type: "heatmap", emphasis: { itemStyle: { opacity: 0.85 } }, label: { show: shown, ...write, formatter: ({ dataIndex }) => series[Math.floor(dataIndex / categories.length)].texts[dataIndex % categories.length] },
        data: series.flatMap((item, order) => item.values.map((value, at) => {
          const color = value === null ? look.background : colors[stepAt(steps, value)];
          return { value: [at, order, value ?? "-"], label: { color: dimmed && !picked.has(keyAt(at, item)) ? look.text : inkOn(color) }, itemStyle: styleOf(keyAt(at, item), { borderColor: look.background, borderWidth: 2 }) };
        })),
      }],
    };
  }

  const drawn = drawnOf(data);
  const values = drawn.flat().filter((value) => value !== null);
  const totals = stacked ? categories.map((_, at) => drawn.reduce((sum, list) => sum + (list[at] ?? 0), 0)) : [];
  const max = [...values, ...totals].reduce((most, value) => Math.max(most, Math.abs(value)), 0);
  const percent = (value) => intl(Intl.NumberFormat, locale, { style: "percent", maximumFractionDigits: 1 }).format(value);
  const dual = isDual(chart, data);
  // 축이 하나면 그 축이 어느 쪽인지. 모든 값을 오른쪽에 붙였으면 오른쪽이다.
  const only = series.length > 0 && series.every(({ value }) => sideOf(chart, value) === "right") ? "right" : "left";
  const onSide = (side) => series.filter(({ value }) => sideOf(chart, value) === side);
  // 음수 막대 아래에 적은 값이 축의 이름과 겹치지 않게 자리를 남긴다.
  const below = labeled && !stacked && ["column", "bar", "combo"].includes(type) && values.some((value) => value < 0);
  const amounts = (range, { side = dual ? "left" : only, most = max, along: run = false } = {}) => {
    const lines = type === "scatter" && run ? [] : chart.lines.filter((line) => (dual ? line.axis ?? "left" : only) === side).map(({ value }) => value);
    const { lowest, highest } = { lowest: Math.min(...lines), highest: Math.max(...lines) };
    return {
      type: "value", ...(below ? { boundaryGap: ["12%", 0] } : {}), ...(data.stack === "full" ? { max: 1, interval: (flat ? width : height) > 220 ? 0.25 : 0.5 } : edges(range)),
      // 기준선이 자료보다 크거나 작아도 그림 밖으로 나가지 않는다.
      ...(lines.length > 0 && data.stack !== "full" ? { dataMin: lowest, dataMax: highest } : {}),
      axisLabel: { ...text, hideOverlap: true, formatter: data.stack === "full" ? percent : (dual ? null : numbers) ?? ticks(most, locale) }, splitLine: { show: side === "left" || !dual, lineStyle: { color: look.line, width: 1 } },
      splitNumber: flat || run ? Math.min(Math.max(Math.floor(width / 140), 2), 8) : Math.min(Math.max(Math.floor(height / 60), 2), 6),
    };
  };
  const ruled = (order, points) => {
    const first = series.findIndex(({ value }) => sideOf(chart, value) === (dual ? sideOf(chart, series[order].value) : only)) === order || type === "scatter";
    const own = first && data.stack !== "full" ? chart.lines.filter((line) => !dual || (line.axis ?? "left") === sideOf(chart, series[order].value)) : [];
    const ends = chart.trend && !stacked ? trendOf(points) : null;
    if (own.length === 0 && !ends) return {};
    return { markLine: {
      silent: true, symbol: "none", animation: false,
      data: [
        ...own.map(({ value, text: name = null, goal = false }) => ({ [flat ? "xAxis" : "yAxis"]: value, lineStyle: { color: goal ? look.text : look.muted, type: goal ? [6, 4] : "solid", width: goal ? 2 : 1 }, label: { ...write, color: look.text, textBorderColor: look.background, textBorderWidth: 3, position: flat ? "start" : rtl ? "insideStartTop" : "insideEndTop", ...(flat ? { rotate: 0 } : {}), formatter: `${name?.trim() || words.line(goal)} ${words.value(series[order].value, value)}` } })),
        ...(ends ? [ends.map(([x, y], at) => ({ coord: flat ? [y, x] : [x, y], ...(at === 0 ? { lineStyle: { color: type === "scatter" ? look.text : colors[order], type: [3, 3], width: 2 }, label: { show: false } } : {}) }))] : []),
      ],
    } };
  };

  if (type === "scatter") {
    const [across, up] = series;
    if (!up) return { ...base, series: [] };
    const top = (list) => list.reduce((most, value) => Math.max(most, Math.abs(value ?? 0)), 0);
    const title = { nameTextStyle: { ...text }, nameTruncate: { maxWidth: Math.max(width * 0.6, 80) } };
    const shown = chart.labels ?? (categories.length <= LABELED && height > 160);
    return {
      ...base, grid: { ...frame, top: 28, outerBoundsContain: "all" },
      xAxis: { ...amounts(chart.rangeSecond, { most: top(across.values), along: true }), ...title, name: across.text, nameLocation: "middle", nameGap: look.size * 2, inverse: rtl, scale: true },
      yAxis: { ...amounts(chart.range, { most: top(up.values) }), ...title, name: up.text, nameTextStyle: { ...text, align: rtl ? "right" : "left" }, ...(rtl ? { position: "right" } : {}), scale: true },
      series: [{
        type: "scatter", name: up.text, symbolSize: 11, emphasis: { scale: false, itemStyle: { color: "inherit" } }, labelLayout: { hideOverlap: true },
        label: { show: shown, position: "top", color: look.text, ...write, formatter: ({ dataIndex }) => categories[dataIndex].text },
        data: categories.map((_, at) => {
          const key = keyAt(at, up);
          const found = across.values[at] !== null && up.values[at] !== null;
          return { value: found ? [across.values[at], up.values[at]] : ["-", "-"], symbolSize: key === active || picked.has(key) || linked.has(key) ? 15 : 11, itemStyle: styleOf(key, { color: colors[0], opacity: 0.85, borderColor: look.background, borderWidth: 1 }) };
        }),
        ...ruled(1, categories.map((_, at) => [across.values[at], up.values[at]])),
      }],
    };
  }

  const most = (side) => onSide(side).flatMap((item) => item.values).reduce((top, value) => Math.max(top, Math.abs(value ?? 0)), 0);
  const titled = (side) => ({ name: onSide(side).map((item) => item.text).join(", "), nameTextStyle: { ...text, align: side === "left" ? "left" : "right" }, nameTruncate: { maxWidth: Math.max(width * 0.42, 60) } });
  const upright = dual
    ? [{ ...amounts(chart.range, { most: most("left") }), ...titled("left"), position: "left" }, { ...amounts(chart.rangeSecond, { side: "right", most: most("right") }), ...titled("right"), position: "right", alignTicks: true }]
    : { ...amounts(only === "right" ? chart.rangeSecond : chart.range), ...((rtl || only === "right") && !flat ? { position: "right" } : {}), ...(flat && rtl ? { inverse: true } : {}) };
  return {
    ...base,
    grid: { ...frame, right: flat && labeled && !stacked && !rtl ? longest + 12 : 14, left: flat && labeled && !stacked && rtl ? longest + 12 : 6, top: dual ? 34 : (labeled && !stacked) || (flat && chart.lines.length > 0) ? 24 : 12 },
    xAxis: flat ? upright : names,
    yAxis: flat ? names : upright,
    series: series.map((item, order) => {
      const list = drawn[order];
      const line = type === "line" || type === "area" || (type === "combo" && shapeOf(item.value, order) === "line");
      // 쌓은 막대에서는 조각이 글자보다 낮으면 적지 않는다.
      const thick = Math.min(HEAP, (flat ? height * 0.85 : width - 60) / Math.max(categories.length, 1) * 0.72);
      const long = (at) => Math.abs(list[at]) / Math.max(max, 1e-9) * (flat ? width * 0.7 : height * 0.75);
      const fits = (at) => !stacked || line || (long(at) > (flat ? span(item.texts[at]) + 6 : look.size * 1.4) && thick > (flat ? look.size * 1.2 : span(item.texts[at])));
      const label = { show: labeled, color: stacked && !line ? inkOn(colors[order]) : look.text, ...write, formatter: ({ dataIndex }) => (item.values[dataIndex] === null || !fits(dataIndex) ? "" : item.texts[dataIndex]) };
      const placed = { name: item.text, ...(dual && sideOf(chart, item.value) === "right" ? { yAxisIndex: 1 } : {}), ...(stacked ? { stack: "all" } : {}), labelLayout: { hideOverlap: true }, ...ruled(order, item.values.map((value, at) => [at, value ?? Number.NaN])) };
      if (line) {
        return {
          ...placed, type: "line", lineStyle: { width: 2, cap: "round", join: "round", ...(dimmed ? { opacity: 0.4 } : {}) }, itemStyle: { color: colors[order] }, connectNulls: false,
          ...(type === "area" ? { areaStyle: { color: colors[order], opacity: (stacked ? 0.55 : 0.14) * (dimmed ? 0.4 : 1) } } : {}), ...(chart.smooth ? { smooth: 0.4, smoothMonotone: "x" } : {}), ...(type === "combo" ? { z: 3 } : {}),
          symbol: "circle", showSymbol: true, showAllSymbol: marks <= 120, emphasis: { scale: false, itemStyle: { color: "inherit" } }, label: { ...label, position: "top" },
          data: list.map((value, at) => {
            const key = keyAt(at, item);
            const strong = key === active || picked.has(key) || linked.has(key);
            return { value, symbolSize: strong ? 12 : marks > 60 ? 4 : stacked ? 6 : 8, itemStyle: styleOf(key, { color: colors[order], borderColor: look.background, borderWidth: marks > 60 ? 0 : 2 }) };
          }),
        };
      }
      return {
        ...placed, type: "bar", barMaxWidth: stacked ? HEAP : BAR, barMinHeight: stacked ? 0 : 1, barGap: "8%", barCategoryGap: "28%", emphasis: { itemStyle: { color: "inherit", opacity: 0.85 } }, label: { ...label, position: stacked ? "inside" : flat ? (rtl ? "left" : "right") : "top" },
        data: list.map((value, at) => {
          const under = value !== null && value < 0;
          // 오른쪽에서 왼쪽으로 자라는 막대는 끝이 왼쪽이다.
          const back = flat && under !== rtl;
          const radius = stacked ? 0 : flat ? (back ? [ROUND, 0, 0, ROUND] : [0, ROUND, ROUND, 0]) : under ? [0, 0, ROUND, ROUND] : [ROUND, ROUND, 0, 0];
          return { value, ...(under && !stacked ? { label: { position: flat ? (rtl ? "right" : "left") : "bottom" } } : {}), itemStyle: styleOf(keyAt(at, item), { color: colors[order], borderRadius: radius, ...(stacked ? { borderColor: look.background, borderWidth: 1 } : {}) }) };
        }),
      };
    }),
  };
}

/** 고를 수 있는 항목. «기타»에는 여러 묶음이 들어 있어 표의 조건으로 바꾸지 않는다. */
export const pickable = (item) => item !== undefined && item.token !== OTHERS;
