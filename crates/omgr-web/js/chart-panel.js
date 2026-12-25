// 차트의 설정 패널. 바꾼 것은 바로 차트에 보이고, 되돌리려면 «처음 구성으로»를 누른다.

import { byItems } from "./by-menu.js";
import { button, h } from "./dom.js";
import { byText } from "./group-text.js";
import { icon } from "./icons.js";
import { openMenu } from "./menu.js";
import { shapeOf, sideOf } from "./chart-option.js";
import { adds, DATA, DATES, isAxis, isRange, isRound, isStraight, kindsFor, LEGENDS, MAX_LINES, MAX_VALUES, mayStack, NUMBERS, ORDERS, PALETTES, PLACES, ROWS, SHAPES as FORMS, SIDES, STACKS, TIPS, TYPES } from "./options-chart.js";
import { valueText } from "./pivot-model.js";

/** 종류마다의 작은 그림 */
const SHAPES = { column: "chartColumn", bar: "chartBar", line: "chartLine", area: "chartArea", combo: "chartCombo", scatter: "chartScatter", heatmap: "chartHeatmap", pie: "chartPie", donut: "chartDonut" };
const NONE = "";
/** 글자를 치는 동안 차트를 다시 그리지 않고 기다리는 시간(ms) */
const TYPING = 250;

export class ChartPanel {
  #chart;
  #open = false;
  #timer = null;

  constructor(chart) {
    this.#chart = chart;
    this.element = h("aside", { className: "omgr-chart-panel", hidden: "", on: { keydown: (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      this.toggle(false);
    } } });
  }

  get isOpen() {
    return this.#open;
  }

  dispose() {
    clearTimeout(this.#timer);
  }

  build() {
    this.element.setAttribute("aria-label", this.#chart.say("chartSettings"));
    this.element.replaceChildren();
    this.render();
  }

  toggle(open = !this.#open) {
    this.#open = open;
    this.element.hidden = !open;
    this.#chart.panelChanged();
    const { settings } = this.#chart.tool;
    settings?.setAttribute("aria-expanded", String(open));
    if (open) {
      this.render();
      (this.element.querySelector("input:checked") ?? this.element.querySelector("select"))?.focus({ preventScroll: true });
    } else settings?.focus({ preventScroll: true });
  }

  #update(patch) {
    this.#chart.update(patch, "user");
  }

  render() {
    const { tool } = this.#chart;
    if (!tool) return;
    tool.settings?.setAttribute("aria-expanded", String(this.#open));
    if (!this.#open) return;
    // 다시 그려도 쓰던 칸과 글자의 자리를 잃지 않는다.
    const { activeElement: active } = this.element.ownerDocument;
    const focus = this.element.contains(active) ? active.dataset.focus : null;
    const caret = focus && ["text"].includes(active.type) ? [active.value, active.selectionStart, active.selectionEnd] : null;
    const { scrollTop } = this.element;
    this.element.replaceChildren(...this.#parts());
    this.element.scrollTop = scrollTop;
    if (!focus) return;
    const next = this.element.querySelector(`[data-focus="${CSS.escape(focus)}"]`);
    next?.focus({ preventScroll: true });
    if (next && caret) {
      [next.value] = caret;
      next.setSelectionRange(caret[1], caret[2]);
    }
  }

  // ── 칸 ───────────────────────────────────────────────────────

  #field(label, control, ...after) {
    return h("div", { className: "omgr-chart-field" }, h("label", {}, h("span", { text: label }), control), ...after);
  }

  #select(name, items, value, change) {
    const element = h("select", { className: "omgr-input", "data-focus": `chart-${name}`, on: { change: () => change(element.value) } }, ...items.map(([id, text, disabled]) => h("option", { value: id, text, ...(disabled ? { disabled: "" } : {}) })));
    element.value = value;
    return element;
  }

  #choices(name, label, prefix, list, value) {
    const { say } = this.#chart;
    return this.#field(say(label), this.#select(name, list.map((id) => [id, say(`${prefix}.${id}`)]), value, (next) => this.#update({ [name]: next })));
  }

  #input(name, value, placeholder = "") {
    const element = h("input", { className: "omgr-input", type: "text", maxlength: "200", placeholder, "data-focus": `chart-${name}`, on: {
      input: () => {
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => this.#update({ [name]: element.value.trim() === "" ? null : element.value }), TYPING);
      },
    } });
    element.value = value ?? "";
    return element;
  }

  #types() {
    const { chart, say, text } = this.#chart;
    return h("fieldset", { className: "omgr-chart-types" }, h("legend", { text: say("chartType") }), ...TYPES.map((type) => {
      const input = h("input", { type: "radio", name: `chart-type-${this.#id}`, value: type, "data-focus": `chart-type-${type}`, ...(chart.type === type ? { checked: "" } : {}), on: { change: () => this.#update({ type }) } });
      return h("label", {}, input, icon(SHAPES[type], text.options.icons ?? {}), h("span", { text: say(`chartType.${type}`) }));
    }));
  }

  #id = Math.random().toString(36).slice(2, 8);

  /** 축으로 쓸 열과, 날짜 단위나 숫자 구간을 바꾸는 단추 */
  #axis(name, label, by, none) {
    const { columns, text, say } = this.#chart;
    const list = columns.filter(isAxis).map(({ key, title }) => [key, title]);
    const select = this.#select(name, none ? [[NONE, say("chartSeriesNone")], ...list] : list, by?.key ?? NONE, (key) => this.#update({ [name]: key === NONE ? null : { key }, ...(this.#chart.chart.data === "group" ? this.#own(name) : {}) }));
    const column = by && text.columnsByKey.get(by.key);
    const cut = column && (column.type === "date" || column.type === "number");
    const more = cut && button(column.type === "date" ? text.t(`groupUnit.${by.unit ?? "day"}`) : byText(by, text) === column.title ? say("chartStepsNone") : byText(by, text).slice(column.title.length).replace(/^ \((.*)\)$/, "$1"), () => openMenu({
      anchor: more, label: say(column.type === "date" ? "chartUnit" : "chartSteps"), items: byItems(by, text, { change: (patch) => this.#update({ [name]: { ...by, ...patch }, ...(this.#chart.chart.data === "group" ? this.#own(name) : {}) }) }).flatMap((item) => item.items ?? item),
    }), "omgr-button");
    if (more) {
      more.dataset.focus = `chart-${name}-unit`;
      more.setAttribute("aria-haspopup", "menu");
      more.setAttribute("aria-label", `${label}: ${byText(by, text)}`);
    }
    return this.#field(label, select, more);
  }

  /** 표의 묶음을 따르던 차트에서 축을 바꾸면 그때부터 따로 정한 것이 된다. */
  #own(name) {
    const { x, series, values } = this.#chart.filled;
    const kept = { x, series, values };
    delete kept[name];
    return { ...kept, data: "result" };
  }

  #check(name, label, on, change) {
    const input = h("input", { type: "checkbox", "data-focus": `chart-${name}`, ...(on ? { checked: "" } : {}), on: { change: () => change(input.checked) } });
    return h("label", { className: "omgr-chart-check" }, input, h("span", { text: label }));
  }

  #number(name, label, value, change) {
    const input = h("input", { className: "omgr-input", type: "text", inputmode: "decimal", placeholder: label, "aria-label": label, "data-focus": `chart-${name}`, on: { change: () => change(input.value.trim() === "" ? null : Number(input.value.replaceAll(",", ""))) } });
    input.value = value ?? "";
    return input;
  }

  /** 거꾸로 되거나 숫자가 아닌 범위는 차트에 넘기지 않고 그 자리에서 알린다. */
  #range(name, label) {
    const { say, chart } = this.#chart;
    const now = this.#wrong[name] ?? chart[name] ?? { min: null, max: null };
    const set = (part) => {
      const next = { min: now.min ?? null, max: now.max ?? null, ...part };
      const fits = isRange(next);
      this.#wrong[name] = fits ? null : next;
      if (fits) this.#update({ [name]: next.min === null && next.max === null ? null : next });
      this.render();
    };
    const wrong = Boolean(this.#wrong[name]);
    const shown = (value) => (Number.isNaN(value) ? "" : value);
    const inputs = [this.#number(`${name}-min`, say("chartMin"), shown(now.min), (min) => set({ min })), this.#number(`${name}-max`, say("chartMax"), shown(now.max), (max) => set({ max }))];
    const note = wrong && h("p", { className: "omgr-chart-wrong", id: `chart-${this.#id}-${name}`, role: "alert", text: say("chartRangeWrong") });
    if (wrong) for (const input of inputs) for (const [key, value] of [["aria-invalid", "true"], ["aria-describedby", note.id]]) input.setAttribute(key, value);
    return h("div", { className: "omgr-chart-field", role: "group", "aria-label": label }, h("span", { className: "omgr-chart-pair" }, h("span", { text: label }), ...inputs), note);
  }

  #wrong = {};

  #lines() {
    const { say, chart: { lines, type }, filled } = this.#chart;
    const set = (at, patch) => this.#update({ lines: lines.with(at, { ...lines[at], ...patch }) });
    const dual = type === "combo" && filled.values.some((value) => sideOf(filled, value) === "right");
    const rows = lines.map((line, at) => {
      const name = line.text?.trim() || say(line.goal ? "chartGoal" : "chartBase");
      const value = this.#number(`line-${at}`, say("chartLineValue"), line.value, (next) => { if (Number.isFinite(next)) set(at, { value: next }); else this.render(); });
      const text = h("input", { className: "omgr-input", type: "text", maxlength: "40", placeholder: say("chartLineText"), "aria-label": say("chartLineText"), "data-focus": `chart-line-text-${at}`, on: { change: () => set(at, { text: text.value.trim() || null }) } });
      text.value = line.text ?? "";
      const remove = button("×", () => this.#update({ lines: lines.toSpliced(at, 1) }), "omgr-chart-remove");
      remove.setAttribute("aria-label", say("chartLineRemove", { name }));
      remove.dataset.focus = `chart-line-remove-${at}`;
      const kind = this.#select(`line-kind-${at}`, [["base", say("chartBase")], ["goal", say("chartGoal")]], line.goal ? "goal" : "base", (next) => set(at, { goal: next === "goal" }));
      const side = dual && this.#select(`line-axis-${at}`, SIDES.map((id) => [id, say(`chartAxis.${id}`)]), line.axis ?? "left", (axis) => set(at, { axis }));
      kind.setAttribute("aria-label", say("chartType"));
      if (side) side.setAttribute("aria-label", say("chartAxis"));
      return h("div", { className: "omgr-chart-field omgr-chart-line", role: "group", "aria-label": name }, h("span", { className: "omgr-chart-looks" }, kind, value), remove, h("span", { className: "omgr-chart-looks" }, text, side));
    });
    const add = lines.length < MAX_LINES && button(say("chartLineAdd"), () => {
      // 처음에는 지금 값의 가운데쯤에 두어 바로 보이게 한다.
      this.#update({ lines: [...lines, { value: this.#chart.middle, text: null, goal: lines.length > 0 && !lines.some(({ goal }) => goal) }] });
      this.element.querySelector(`[data-focus="chart-line-${lines.length}"]`)?.select();
    }, "omgr-button omgr-link");
    if (add) add.dataset.focus = "chart-line-add";
    return [...rows, add];
  }

  #axes() {
    const { say, chart: now, filled } = this.#chart;
    if (!isStraight(now.type)) return [];
    const dual = now.type === "combo" && filled.values.some((value) => sideOf(filled, value) === "right");
    const full = now.stack === "full" && mayStack(now.type);
    const second = now.type === "scatter" ? "chartRangeAcross" : dual ? "chartRangeRight" : null;
    return [!full && this.#range("range", say("chartRange")), second && this.#range("rangeSecond", say(second)), ...(full ? [] : this.#lines()), !(now.stack !== "none" && mayStack(now.type)) && this.#check("trend", say("chartTrend"), now.trend, (trend) => this.#update({ trend }))];
  }

  #values() {
    const { columns, say, text, filled: { values, series, type } } = this.#chart;
    const scattered = type === "scatter";
    const single = isRound(type) || type === "heatmap";
    const least = scattered ? 2 : 1;
    const names = [[NONE, say("chartRows")], ...columns.map(({ key, title }) => [key, title])];
    const set = (at, value) => this.#update({ values: values.with(at, value), ...(this.#chart.chart.data === "group" ? this.#own("values") : {}) });
    const rows = (single ? values.slice(0, 1) : scattered ? values.slice(0, 2) : values).map((value, at) => {
      const column = columns.find(({ key }) => key === value.key);
      const kinds = column && this.#select(`kind-${at}`, kindsFor(column).map((kind) => [kind, text.t(`groupKind.${kind}`)]), value.kind, (kind) => set(at, { ...value, kind }));
      kinds?.setAttribute("aria-label", say("chartKind"));
      const remove = values.length > least && !single && !scattered && button("×", () => this.#update({ values: values.toSpliced(at, 1) }), "omgr-chart-remove");
      if (remove) {
        remove.setAttribute("aria-label", say("chartValueRemove", { name: valueText(value, text) }));
        remove.dataset.focus = `chart-remove-${at}`;
      }
      const pick = this.#select(`value-${at}`, names, value.key ?? NONE, (key) => set(at, key === NONE ? ROWS : { key }));
      const looks = type === "combo" ? [["shape", FORMS, shapeOf(value, at)], ["axis", SIDES, sideOf({ type }, value)]].map(([name, list, now]) => {
        const label = `chart${name[0].toUpperCase()}${name.slice(1)}`;
        const select = this.#select(`${name}-${at}`, list.map((id) => [id, say(`${label}.${id}`)]), now, (next) => set(at, { ...value, [name]: next }));
        select.setAttribute("aria-label", `${valueText(value, text)}: ${say(label)}`);
        return select;
      }) : [];
      return this.#field(scattered ? say(at === 0 ? "chartAcross" : "chartUp") : at === 0 ? say("chartValue") : `${say("chartValue")} ${at + 1}`, pick, kinds, remove, looks.length > 0 && h("span", { className: "omgr-chart-looks" }, ...looks));
    });
    const add = !single && !scattered && !series && values.length < MAX_VALUES && button(say("chartValueAdd"), () => {
      const free = columns.find((column) => column.type === "number" && !values.some(({ key }) => key === column.key));
      this.#update({ values: [...values, free ? { key: free.key } : ROWS] });
    }, "omgr-button omgr-link");
    if (add) add.dataset.focus = "chart-add";
    return [...rows, add];
  }

  #data() {
    const chart = this.#chart;
    const { say, filled, columns } = chart;
    if (chart.pivot) {
      const { shown } = chart;
      return shown.length > 1 ? [this.#field(say("chartValue"), this.#select("measure", shown.map((value, at) => [String(at), valueText(value, chart.text)]), String(Math.min(chart.chart.measure, shown.length - 1)), (at) => this.#update({ measure: Number(at) })))] : [];
    }
    const { type } = filled;
    const round = isRound(type);
    const usable = DATA.filter((name) => (name !== "group" || chart.mayGroup) && (name !== "cells" || chart.chart.cells !== null || chart.mayCells) && (name === "cells" || chart.maySum));
    const source = this.#field(say("chartData"), this.#select("data", usable.map((name) => [name, say(`chartData.${name}`)]), chart.chart.data, (data) => (data === "cells" ? chart.fromCells("user") : this.#update({ data }))));
    return [
      usable.length > 1 && source,
      columns.some(isAxis) && this.#axis("x", say(round ? "chartXRound" : type === "scatter" ? "chartPoints" : "chartX"), filled.x, false),
      ...this.#values(),
      type === "heatmap" ? this.#axis("series", say("chartHeatSeries"), filled.series, filled.series === null) : !round && !["scatter", "combo"].includes(type) && filled.values.length < 2 && this.#axis("series", say("chartSeries"), filled.series, true),
      this.#choices("order", "chartOrder", "chartOrder", ORDERS, filled.order),
    ];
  }

  #looks() {
    const chart = this.#chart;
    const { say, chart: now, swatches } = chart;
    const palettes = [...PALETTES.map((name) => [name, say(`chartPalette.${name}`)]), ...(Array.isArray(chart.given.palette) ? [["own", say("chartPalette.own")]] : [])];
    const heat = now.type === "heatmap";
    const curves = ["line", "area"].includes(now.type) || (now.type === "combo" && chart.filled.values.some((value, at) => shapeOf(value, at) === "line"));
    // 더할 수 없는 값은 고를 수 없게 하되, 무엇이 있는지는 보인다.
    const heaps = !chart.pivot && !chart.filled.values.every(adds);
    return [
      mayStack(now.type) && this.#field(say("chartStack"), this.#select("stack", STACKS.map((id) => [id, say(`chartStack.${id}`), heaps && id !== "none"]), now.stack, (stack) => this.#update({ stack }))),
      !heat && this.#field(say("chartPalette"), this.#select("palette", palettes, Array.isArray(now.palette) ? "own" : now.palette, (name) => this.#update({ palette: name === "own" ? chart.given.palette : name, colors: {} }))),
      swatches.length > 0 && h("div", { className: "omgr-chart-colors" }, ...swatches.map(({ name, text, color }) => {
        const input = h("input", { type: "color", "aria-label": say("chartColorOf", { name: text }), "data-focus": `chart-color:${name}`, on: { change: () => this.#update({ colors: { ...now.colors, [name]: input.value } }) } });
        input.value = color;
        return h("label", {}, input, h("span", { text, title: text }));
      })),
      this.#choices("legend", "chartLegend", "chartLegend", LEGENDS, now.legend),
      this.#choices("tooltip", "chartTooltip", "chartTooltip", TIPS, now.tooltip),
      curves && this.#check("smooth", say("chartSmooth"), now.smooth, (smooth) => this.#update({ smooth })),
      this.#check("motion", say("chartMotion"), now.motion, (motion) => this.#update({ motion })),
      !chart.own && this.#choices("place", "chartPlace", "chartPlace", PLACES, now.place),
    ];
  }

  #parts() {
    const chart = this.#chart;
    const { say, chart: now } = chart;
    const part = (title, ...children) => (children.some(Boolean) ? h("section", {}, h("h4", { text: title }), ...children) : null);
    const labels = this.#select("labels", [["auto", say("chartLabels.auto")], ["on", say("chartLabels.on")], ["off", say("chartLabels.off")]], now.labels === null ? "auto" : now.labels ? "on" : "off", (value) => this.#update({ labels: value === "auto" ? null : value === "on" }));
    const dated = chart.pivot || [chart.filled.x, chart.filled.series].some((by) => by?.unit);
    const reset = button(say("chartReset"), () => chart.reset("user"), "omgr-button");
    reset.dataset.focus = "chart-reset";
    const close = button("×", () => this.toggle(false), "omgr-settings-close");
    close.setAttribute("aria-label", say("chartDone"));
    close.dataset.focus = "chart-panel-close";
    return [
      h("div", { className: "omgr-settings-head" }, h("h3", { className: "omgr-settings-name", text: say("chartSettings") }), close),
      this.#types(),
      part(say("chartSectionData"), ...this.#data()),
      part(say("chartSectionText"),
        this.#field(say("chartTitleField"), this.#input("title", now.title, say("chartTitleAuto", { title: chart.autoTitle }))),
        this.#field(say("chartSubtitle"), this.#input("subtitle", now.subtitle)),
        this.#field(say("chartLabels"), labels),
        this.#choices("numbers", "chartNumbers", "chartNumbers", NUMBERS, now.numbers),
        dated && !chart.pivot && this.#choices("dates", "chartDates", "chartDates", DATES, now.dates)),
      part(say("chartSectionAxis"), ...this.#axes()),
      part(say("chartSectionLook"), ...this.#looks()),
      h("div", { className: "omgr-chart-panel-foot" }, reset),
    ].filter(Boolean);
  }
}
