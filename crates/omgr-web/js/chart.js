// 표나 피벗에 붙는 차트 하나. 집계는 핵심 로직이나 서버가 하고 여기서는 그 결과를 그린다.
// 표를 다시 세워도 이 객체는 남아 새 화면에 다시 붙는다. 놓이는 자리는 `ChartBoard`가 정한다.

import { autoTitle, canNarrow, chartData, chartPlan, finish, fixSteps, focusOf, itemKey, picksOf, readKey, signOf, Slots, stepAt, stepsOf } from "./chart-model.js";
import { chartOption, colored, drawnOf, heatColors, nameOf, pickable, shapeOf, sideOf, isDual } from "./chart-option.js";
import { COMPOSED, composeSvg, toBitmap } from "./chart-image.js";
import { openStage, STAGES } from "./chart-stage.js";
import { ChartPanel } from "./chart-panel.js";
import { codeOf, OmgrError } from "./core.js";
import { button, h, saveBlob, setText } from "./dom.js";
import { wireCalendar } from "./group-text.js";
import { icon } from "./icons.js";
import { CHART_PIVOT, VIEW } from "./link.js";
import { openMenu } from "./menu.js";
import { chartMessages } from "./messages-charts.js";
import { createTranslator } from "./messages.js";
import { motionAllowed } from "./motion.js";
import { readCalendar } from "./options-group.js";
import { adds, fillChart, isAxis, isRound, LEAST, MAX_CHARTS, MAX_SERIES, MAX_VALUES, readChart, readChartOptions, saveChart } from "./options-chart.js";
import { cellText, pathText, valueText } from "./pivot-model.js";
import { formatValue } from "./region.js";
import { LocalSource } from "./sources.js";

const EVENTS = ["select", "change", "render", "error"];
const ANSWERED = ["ready", "empty", "noMatch"];
const STEP = 24;
const SETUP = 460;
const COVERED = 620;
const TONES = 4;
/** 밀려온 변경 뒤에 다시 집계하기까지(ms) */
const FOLLOW = 1000;
const SVG = "svg";

/** 그림의 형식과 MIME. JPEG는 투명을 모르므로 바탕을 칠한 그림을 그대로 쓴다. */
const IMAGES = { svg: "image/svg+xml", png: "image/png", jpeg: "image/jpeg" };
/** 값이 둘이어야 하거나 두 축으로 나눠야 해서, 새로 세기 전에는 그릴 수 없는 종류 */
const SHAPED = ["scatter", "heatmap"];
/** 모양과 축은 세는 일과 관계없다. */
const counted = (values) => values.map(({ key, kind, format }) => ({ key, kind, format }));

const same = (one, other) => JSON.stringify(one) === JSON.stringify(other);

export class Chart {
  #grid;
  #settings;
  #chart;
  #initial;
  #view = null;
  #say;
  #handlers = new Map(EVENTS.map((name) => [name, new Set()]));
  #offs = [];
  #slots = new Slots();
  /** 그린 결과와 그때의 구성 */
  #result = null;
  #used = null;
  #data = null;
  #sign = null;
  #asking = null;
  #queued = false;
  /** 서버 자료가 바뀐 횟수. 같은 조건의 결과 식별자가 달라지면 오른다. */
  #edition = 0;
  #answer = null;
  /** 마지막 응답이 볼 수 있다고 알린 열. 아직 받지 못했으면 null이다. */
  #seen = null;
  /** 볼 수 없게 된 값을 지운 횟수 */
  #erased = 0;
  #picked = [];
  /** 표에 보낸 고른 항목. 표가 받아들이면 `#picked`가 된다. */
  #pending = null;
  #focus = null;
  #linked = new Set();
  #linkSign = null;
  #engine = null;
  #canvas = null;
  #observer;
  #themed;
  /** 마지막으로 칠한 색과 글꼴 */
  #painted = null;
  #timer = null;
  #paused = false;
  #tabled = false;
  #message = null;
  #lost = false;
  /** 마지막으로 그리다가 실패했다. 구성을 바꾸면 자료부터 다시 받는다. */
  #broken = false;
  #destroyed = false;
  #inner = null;

  #board;
  #options;
  /** 창, 전체 화면이나 새 창에 크게 보이는 자리 */
  #stage = null;

  constructor(grid, options, board, { id, from }) {
    this.#grid = grid;
    this.#board = board;
    this.#options = options;
    this.id = id;
    this.from = from;
    this.pivot = board.pivot;
    const view = this.#source();
    if (!view) throw new OmgrError("OPTION_INVALID", "grid");
    const local = !this.pivot && view.options.local;
    this.#settings = readChartOptions(options, this.pivot ? [] : view.options.columns, { local, pivot: this.pivot });
    this.#initial = this.#settings.chart;
    this.#chart = structuredClone(this.#initial);
    this.#view = view;
    this.#build();
    this.#observer = new ResizeObserver(() => this.fit());
    this.#observer.observe(this.root);
    // 고른 항목의 줄이 생기면 차트의 크기는 그대로인데 그림의 자리만 줄어든다.
    this.#observer.observe(this.plot);
  }

  /** 판에 오른 뒤에 그리기 시작한다. */
  start(state = null) {
    const grid = this.#grid;
    if (state) this.#chart = readChart(state, this.columns, { base: this.#initial, lost: [] });
    if (this.#settings.container) this.#chart.place = null;
    else this.#chart.place ??= "top";
    this.mount(this.#view);
    this.#board.layout();
    this.#themed = new MutationObserver(() => this.#restyle());
    this.#themed.observe(grid, { attributes: true, attributeFilter: ["data-omgr-theme", "data-omgr-theme-name", "style"] });
    for (const name of ["save", "batch", "import"]) if (!this.pivot) this.#offs.push(grid.on(name, () => this.#stale()));
    if (this.#settings.refresh) this.#timer = setInterval(() => this.#tick(), this.#settings.refresh);
  }

  /** 같은 엔진과 조회를 쓰는 차트를 하나 더 붙인다. */
  copy(id = null) {
    const { place: _, id: __, ...options } = this.#options;
    return this.#board.add({ ...options, place: this.#settings.container ? "top" : this.#chart.place }, { from: this.from ?? this.id, id, state: { ...this.getState(), ...(this.#chart.data === "cells" ? { data: "cells", cells: structuredClone(this.#chart.cells) } : {}) } });
  }

  get view() {
    return this.#view;
  }

  // ── 공개 메서드 ───────────────────────────────────────────────

  get element() {
    return this.root;
  }

  getState() {
    return saveChart(this.#chart);
  }

  /** 구성의 일부를 바꾼다. 적지 않은 것은 그대로다. */
  update(patch, source = "api") {
    this.#check();
    const next = readChart({ ...this.#chart, ...patch }, this.columns);
    if (this.#settings.container) next.place = null;
    else if (next.place === null) next.place = this.#chart.place;
    if (same(next, this.#chart)) return false;
    const before = this.#chart;
    this.#chart = next;
    this.#lost = false;
    if (this.#broken) this.#sign = null;
    // 축이 달라지면 앞서 고른 항목을 새 차트에서 찾을 수 없다.
    const spots = ({ x, series, data, type }) => [x, isRound(type) ? null : series, data];
    if (!same(spots(before), spots(next))) {
      this.clearSelection(source);
      this.#slots.clear();
    }
    if (before.open !== next.open) this.#board.turned(this, next.open);
    if (["place", "open", "size", "share"].some((name) => before[name] !== next[name])) this.#place();
    this.changed();
    this.#draw();
    this.#emit("change", { source, state: this.getState() });
    this.#view?.chartChanged?.();
    return true;
  }

  reset(source = "api") {
    return this.update({ ...this.#initial, open: this.#chart.open }, source);
  }

  show() {
    this.update({ open: true });
  }

  hide() {
    this.collapse();
    this.update({ open: false });
  }

  open() {
    this.update({ open: true }, "user");
  }

  close() {
    this.collapse();
    this.update({ open: false }, "user");
  }

  // ── 크게 보기 ─────────────────────────────────────────────────

  /** 크게 보고 있는 방식. 표의 둘레나 앱의 요소에 있으면 null이다. */
  get staged() {
    return this.#stage?.mode ?? null;
  }

  /** `"dialog"`, `"full"`이나 `"window"`. 보기에 저장하지 않는다. 새 창이 막혔으면 `false`다. */
  expand(mode = "dialog") {
    this.#check();
    if (!STAGES.includes(mode)) throw new OmgrError("OPTION_INVALID", "mode");
    if (this.#stage?.mode === mode) return true;
    this.collapse();
    this.#dropEngine();
    // 닫혀 있던 차트를 크게 보면 볼 때만 열린다.
    this.#shut = !this.#chart.open;
    if (this.#shut) this.#chart = { ...this.#chart, open: true };
    const home = this.root.parentNode;
    const stage = openStage(mode, { root: this.root, title: this.#titleNow(), closed: () => this.collapse() });
    if (!stage) {
      if (this.#shut) this.#chart = { ...this.#chart, open: false };
      this.#shut = false;
      this.#place();
      this.#note(this.#say("chartWindowBlocked"));
      this.#paint(true);
      return false;
    }
    this.#stage = stage;
    this.#home = home;
    this.root.hidden = false;
    this.root.classList.add("omgr-root");
    this.root.dataset.place = "wide";
    this.#syncTheme();
    if (mode === "window") {
      // 다른 창의 요소는 그 창의 관찰자만 제때 알린다.
      this.#watcher = new (this.#page.ResizeObserver)(() => this.fit());
      this.#watcher.observe(this.root);
      this.#watcher.observe(this.plot);
    }
    this.#board.layout();
    if (this.#shut) this.changed();
    this.#paint(true);
    this.focusFirst();
    return true;
  }

  #watcher = null;

  /** 원래 자리로 되돌린다. */
  collapse() {
    if (!this.#stage) return;
    const stage = this.#stage;
    this.#stage = null;
    this.#watcher?.disconnect();
    this.#watcher = null;
    this.#dropEngine();
    if (this.#shut) this.#chart = { ...this.#chart, open: false };
    this.#shut = false;
    const { container } = this.#settings;
    // 새 창이 사라지기 전에 먼저 옮긴다.
    if (container) container.append(this.root);
    else {
      this.root.classList.remove("omgr-root");
      for (const name of [...this.root.style].filter((item) => item.startsWith("--omgr-"))) this.root.style.removeProperty(name);
      delete this.root.dataset.omgrTheme;
      if (this.#home?.isConnected) this.#home.append(this.root);
      else this.root.remove();
    }
    stage.close();
    if (this.#destroyed) return;
    this.#place();
    this.#paint(true);
    if (this.#chart.open) this.tool.more?.focus({ preventScroll: true });
    else this.#view?.focusCommand?.("chart");
  }

  #shut = false;
  #home = null;

  /** 차트가 놓인 창. 새 창에 있으면 이 창이 가려져도 그린다. */
  get #page() {
    return this.root.ownerDocument.defaultView ?? window;
  }

  /** 표에서 고른 셀 범위로 그린다. 범위를 바꿔도 다시 부를 때까지 그대로다. */
  fromCells(source = "api") {
    this.#check();
    const found = this.pivot || !this.#view ? null : this.#cellRange();
    if (!found) return false;
    const picked = found.columns.map((key) => this.columns.find((column) => column.key === key));
    // 범위 안의 이름 열이 축이고 숫자 열이 값이다. 이름 열이 없으면 표의 첫 열로 나눈다.
    const x = picked.find((column) => column.type !== "number" && isAxis(column)) ?? this.columns.find((column) => column.type !== "number" && isAxis(column));
    const values = picked.filter(({ type }) => type === "number").slice(0, MAX_VALUES).map(({ key }) => ({ key, kind: "sum" }));
    return this.update({ data: "cells", cells: found, x: x ? { key: x.key } : null, values, series: null, open: true }, source);
  }

  /** 자료를 다시 받는다. 표도 함께 새로 받아 둘의 값이 어긋나지 않는다. */
  async refresh() {
    this.#check();
    if (this.pivot) {
      await this.#grid.refresh();
      return;
    }
    const view = this.#view;
    if (!view || view.disposed) return;
    if (view.options.local) view.source.invalidate();
    this.#held = null;
    this.#stale();
    await view.refreshQuietly();
  }

  /** 밀려온 변경과 주기적인 갱신을 그리지 않는다. 표의 조건을 바꾸면 그 조건으로는 다시 그린다. */
  pause() {
    this.#paused = true;
  }

  async resume() {
    if (!this.#paused) return;
    this.#paused = false;
    // 멈춘 동안의 변경은 하나씩 잇지 않고 지금 값을 한 번에 받는다.
    this.#held = null;
    if (this.#settings.refresh) await this.refresh();
    else this.#sync();
  }

  /** 멈춘 동안 그대로 두는 자료의 차례 */
  #held = null;

  get selection() {
    return this.#picked.map(readKey);
  }

  /** `{ x, series }`의 목록. 표를 그 항목으로 좁힌다. */
  select(items, source = "api") {
    this.#check();
    if (!Array.isArray(items) || !items.every((item) => typeof item === "object" && item !== null && (item.x === null || typeof item.x === "string"))) throw new OmgrError("OPTION_INVALID", "items");
    const keys = [...new Set(items.map((item) => itemKey(item)))];
    // 차트에 없는 항목이나 «기타»로 좁히면 고른 표시 없이 표만 달라진다.
    if (keys.length > 0 && !(this.#data && keys.every((key) => this.#mayPick(key)))) throw new OmgrError("QUERY_INVALID", "items");
    this.#pick(keys, source);
  }

  clearSelection(source = "api") {
    if (this.#picked.length === 0 && this.#pending === null) return;
    this.#pick([], source);
  }

  on(name, handler) {
    this.#check();
    if (!this.#handlers.has(name) || typeof handler !== "function") throw new OmgrError("OPTION_INVALID", name);
    this.#handlers.get(name).add(handler);
    return () => this.#handlers.get(name).delete(handler);
  }

  /** `"svg"`, `"png"`나 `"jpeg"`의 Blob */
  async toImage(format = SVG) {
    this.#check();
    if (!Object.hasOwn(IMAGES, format)) throw new OmgrError("OPTION_INVALID", "format");
    if (!this.#maySave) throw new OmgrError("ACCESS_DENIED");
    if (!this.#data || this.#message || this.#waiting) throw new OmgrError("CHART_IMAGE_FAILED");
    const image = this.#compose();
    if (format === SVG) return new Blob([image.text], { type: IMAGES.svg });
    const erased = this.#erased;
    const blob = await toBitmap(image, IMAGES[format]);
    this.#check();
    // 그림을 만드는 사이에 권한을 잃었으면 내보내지 않는다.
    if (!this.#maySave || erased !== this.#erased) throw new OmgrError("ACCESS_DENIED");
    return blob;
  }

  /** 표에 건 조건도 푼다. */
  destroy() {
    if (this.#destroyed) return;
    // 다른 차트도 같은 항목을 골라 보이고 있으면 표를 좁힌 채 둔다.
    if (!this.#board.list.some((chart) => chart !== this && chart.selection.length > 0)) this.clearSelection();
    this.drop();
  }

  /** 표가 사라져 함께 사라진다. 표를 다시 조회하지 않는다. */
  drop() {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.collapse();
    clearInterval(this.#timer);
    clearTimeout(this.#following);
    this.#asking?.abort();
    for (const off of this.#offs.splice(0)) off();
    this.#inner?.off();
    this.#observer.disconnect();
    this.#themed.disconnect();
    this.#dropEngine();
    this.panel.dispose();
    this.root.remove();
    this.#erase();
    this.#view = null;
    for (const handlers of this.#handlers.values()) handlers.clear();
    this.#board.forget(this);
  }

  #check() {
    if (this.#destroyed) throw new OmgrError("PLUGIN_CLOSED", "chart");
  }

  // ── 표가 부르는 것 ─────────────────────────────────────────────

  get isOpen() {
    return this.#chart.open;
  }

  get initial() {
    return saveChart(this.#initial);
  }

  /** 저장한 보기의 구성을 쓴다. 볼 수 없는 열을 쓴 것은 처음 구성으로 둔다. */
  restore(state) {
    const lost = [];
    const next = readChart(typeof state === "object" && state !== null ? state : this.#initial, this.columns, { base: this.#initial, lost });
    if (this.#settings.container) next.place = null;
    else next.place ??= this.#initial.place ?? "top";
    if (lost.some((name) => name === "x" || name === "series")) next.colors = {};
    if (!next.open) this.collapse();
    this.#chart = next;
    this.#lost = lost.length > 0;
    this.#picked = [];
    this.#slots.clear();
    this.#shut = false;
    // 판이 모든 차트를 되돌린 뒤 한 번에 놓는다.
    this.root.hidden = !next.open && !this.#stage;
    this.changed();
    this.#draw();
  }

  /** 새로 세운 화면에 붙는다. */
  mount(view) {
    this.#view = view;
    this.#translate();
    this.root.hidden = !this.#chart.open;
    this.changed();
    this.#draw();
  }

  /** 화면이 사라졌다. 받은 결과는 다음 화면이 확인한 뒤에 쓴다. */
  leave() {
    this.#asking?.abort();
    this.#asking = null;
    this.#sign = null;
    this.#linkSign = null;
    this.#seen = null;
    this.#view = null;
  }

  /** 표의 상태가 바뀌었다. 다시 셀 일이 있는지 견준다. */
  changed() {
    if (this.#destroyed || this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      if (!this.#destroyed) this.#sync();
    });
  }

  // ── 자료 ─────────────────────────────────────────────────────

  #source() {
    return this.pivot ? this.#grid : this.#grid[VIEW]?.();
  }

  /** 쓸 수 있는 열. 응답이 볼 수 있다고 알린 열만이다. */
  get columns() {
    if (this.pivot || !this.#view) return [];
    const { options, snapshot } = this.#view;
    const seen = ANSWERED.includes(snapshot?.status) ? snapshot.columns : this.#seen;
    // 가린 열은 묶음의 이름이나 가장 큰 값으로 원문이 드러난다.
    return options.columns.filter(({ key }) => (seen === null || seen.includes(key)) && !this.#view.access.masked(null, key));
  }

  get chart() {
    return this.#chart;
  }

  /** 정하지 않은 축과 값을 채운 구성 */
  get filled() {
    return this.pivot ? this.#chart : fillChart(this.#chart, this.columns, this.#view?.group?.by);
  }

  get text() {
    const { options, columnsByKey, cellContext } = this.#view;
    return { t: this.#view.t, say: this.#say, options, columnsByKey, cellContext, calculated: this.#view.calculated ?? [] };
  }

  get say() {
    return this.#say;
  }

  /** 앱이 처음에 정한 구성 */
  get given() {
    return this.#initial;
  }

  /** 앱이 정한 요소 안에 있는지 */
  get own() {
    return this.#settings.container !== null;
  }

  /** 피벗에 놓은 값 */
  get shown() {
    return this.#result?.shown ?? [];
  }

  /** 받지 않은 행까지 집계할 수 있는지 */
  get maySum() {
    return Boolean(this.#view?.options.local) || this.#settings.load !== null;
  }

  get mayGroup() {
    return Boolean(this.#view?.group);
  }

  get mayCells() {
    return this.#cellRange() !== null;
  }

  /** 표가 밀려온 변경을 그렸다. 서버에 집계를 묻는 차트는 변경마다 묻지 않는다. */
  followed() {
    if (this.#view?.options.local || this.#following !== null || !this.#chart.open) return;
    this.#following = setTimeout(() => {
      this.#following = null;
      if (!this.#destroyed && !this.#paused) this.#stale();
    }, FOLLOW);
  }

  #following = null;

  #stale() {
    this.#edition += 1;
    this.changed();
  }

  #sync() {
    const view = this.#view;
    if (!view) return;
    this.#syncTheme();
    if (this.pivot) {
      this.#fromPivot();
      return;
    }
    const { snapshot } = view;
    if (!snapshot) return;
    if (snapshot.status === "denied" || snapshot.error === "SESSION_EXPIRED") {
      this.#forget(snapshot.error ?? "ACCESS_DENIED");
      return;
    }
    this.#syncFocus(snapshot.focus);
    // 조회하는 동안에는 앞서 그린 것을 그대로 둔다.
    if (!ANSWERED.includes(snapshot.status)) return;
    this.#seen = snapshot.columns;
    this.#keepColumns();
    const { search, filters, condition, sort } = snapshot.query;
    const query = { search, filters, condition, sort };
    if (view.answer) {
      const { asked, id } = view.answer;
      if (this.#answer?.asked === asked && this.#answer.id !== id) this.#edition += 1;
      this.#answer = { asked, id };
    }
    if (!this.#chart.open) return;
    const chart = this.filled;
    if (!this.#paused || !this.#held) this.#held = [view.options.local ? view.source.edition : 0, this.#edition];
    const sign = JSON.stringify([query, this.#held, chart.x, chart.series, counted(chart.values), chart.type === "heatmap" && !chart.series, chart.data, chart.cells, chart.data === "selected" ? this.#selected() : null, snapshot.columns]);
    if (sign !== this.#sign) {
      this.#sign = sign;
      this.#calculate(chart, query);
    }
    this.#emphasize();
  }

  /** 볼 수 있는 열이 줄었으면 그 열을 쓴 것을 뺀다. */
  #keepColumns() {
    const { columns } = this;
    // 새로 집계하는 동안에도, 차트를 닫아 두어도 볼 수 없게 된 값은 남기지 않는다.
    if (this.#result && this.#isGone(this.#used)) {
      this.#erase();
      this.#tell(this.#say("chartLoading"));
    }
    const lost = [];
    const next = readChart(this.#chart, columns, { base: this.#initial, lost });
    if (lost.length === 0) return;
    next.place = this.#chart.place;
    // 색은 자료의 값으로 이름 붙인다. 볼 수 없게 된 축의 값이 구성에 남지 않게 한다.
    if (lost.some((name) => name === "x" || name === "series")) next.colors = {};
    this.#chart = next;
    this.#lost = true;
  }

  /** 구성이 쓰는 열 가운데 볼 수 없게 된 것이 있는지 */
  #isGone({ x = null, series = null, values = [] } = {}) {
    const { columns } = this;
    return [x, series, ...values].some((item) => item?.key && !columns.some(({ key }) => key === item.key));
  }

  #selected() {
    return this.#view.core.json("state").selection;
  }

  #erase() {
    this.#erased += 1;
    this.#asking?.abort();
    this.#sign = null;
    this.#linkSign = null;
    this.#result = null;
    this.#used = null;
    this.#data = null;
    this.#picked = [];
    this.#pending = null;
    this.#linked = new Set();
    this.#slots.clear();
    this.#renderPicks();
  }

  #forget(code) {
    this.#erase();
    this.#tell(this.#view.t.error(code));
  }

  #tick() {
    const view = this.#view;
    if (this.#paused || !this.#chart.open || this.#page.document.hidden || !view) return;
    if (!this.pivot && (!ANSWERED.includes(view.snapshot?.status))) return;
    this.refresh().catch(() => {});
  }

  async #calculate(chart, query) {
    this.#asking?.abort();
    const asking = new AbortController();
    this.#asking = asking;
    const { signal } = asking;
    const view = this.#view;
    const { say } = this;
    if (!chart.x) {
      this.#tell(say("chartNoAxis"));
      return;
    }
    if (chart.type === "heatmap" && !chart.series) {
      this.#tell(say("chartNeedSplit"));
      return;
    }
    if (chart.data === "group" && !view.group?.by?.length) {
      this.#tell(say("chartNoGroup"));
      return;
    }
    const selection = chart.data === "selected" ? this.#selected() : null;
    if (selection && !selection.all && selection.keys.length === 0) {
      this.#tell(say("chartPickRows"));
      return;
    }
    for (const element of [this.root, this.area]) element.setAttribute("aria-busy", "true");
    // 앞선 그림이 있으면 금방 끝나는 계산에서 깜빡이지 않게 조금 뒤에 덮는다.
    this.area.toggleAttribute("data-first", this.#result === null);
    const { calendar } = this.#calendar;
    const plan = chartPlan(chart, { calendar: wireCalendar(calendar, view.options.region), items: this.#settings.items });
    try {
      const result = await this.#ask({ query, plan, chart, selection }, { signal });
      if (signal.aborted || !result) return;
      if (!this.pivot && this.#isGone(chart)) {
        this.#sign = null;
        return;
      }
      const sound = [result.rows, result.columns, result.cells].every(Array.isArray) && (result.exceeded || result.cells.length === result.rows.length);
      if (!sound) throw new OmgrError("RESPONSE_INVALID");
      this.#result = result;
      this.#broken = false;
      this.#used = chart;
      this.#linkSign = null;
      if (result.exceeded) this.#tell(say("chartTooMany", { limit: this.#settings.items }));
      else {
        this.#message = null;
        this.#drawn();
        this.#emphasize();
      }
    } catch (error) {
      if (signal.aborted || this.#destroyed) return;
      const code = codeOf(error);
      // 다음에 상태가 바뀔 때까지 같은 요청을 되풀이하지 않는다.
      this.#result = null;
      this.#data = null;
      this.#tell(say("chartFailed", { reason: view.t.error(code) }), true);
      this.#emit("error", { code, requestId: error?.requestId ?? null });
    } finally {
      if (this.#asking === asking) for (const element of [this.root, this.area]) element.removeAttribute("aria-busy");
    }
  }

  /** 새로 받은 답을 그리고, 그렸으면 알린다. */
  #drawn() {
    if (this.#draw() && this.#data) this.#emit("render", { categories: this.#data.categories.length, series: this.#data.series.length });
  }

  /**
   * 그리는 일은 모두 여기를 지난다. 그림 도구나 앱이 준 형식이 던진 오류를 부른 쪽으로 넘기지 않고 차트 자리에 알린다.
   * 자료를 받지 못한 것과 섞이지 않게 `HANDLER_FAILED`로 적는다. 그렸으면 참이다.
   */
  #safely(draw) {
    try {
      draw();
      return true;
    } catch {
      if (this.#destroyed || !this.#view) return false;
      this.#broken = true;
      this.#result = null;
      this.#tell(this.#say("chartFailed", { reason: this.#view.t.error("HANDLER_FAILED") }), true);
      this.#emit("error", { code: "HANDLER_FAILED", requestId: null });
      return false;
    }
  }

  #draw() {
    return this.#safely(() => this.#drawNow());
  }

  #paint(fresh = false) {
    return this.#safely(() => this.#paintNow(fresh));
  }

  get #calendar() {
    return { calendar: this.#view.options.group?.calendar ?? readCalendar({}, "chart") };
  }

  #ask({ query, plan, chart, selection }, context) {
    const view = this.#view;
    const { options, source } = view;
    if (chart.data === "cells") return this.#count(chart.cells.keys.map((key) => (options.local ? source.rowOf(key) : view.rows.rowOf(key))).filter(Boolean), plan, context);
    if (options.local) {
      if (!selection) return source.pivot({ query, plan }, context);
      const { search, filters, condition } = query;
      return this.#count(source.exportRows({ query: { search, filters, condition, sort: [] }, ...(selection.all ? { excludedKeys: selection.keys } : { keys: selection.keys }) }), plan, context);
    }
    const { load } = this.#settings;
    if (!load) throw new OmgrError("FEATURE_NOT_CONNECTED", "load");
    return load({ query, plan, ...(selection ? { selection } : {}) }, context);
  }

  /** 가진 행 몇 개만 센다. */
  async #count(rows, plan, context) {
    const { options, wasm: { LocalTable } } = this.#view;
    const part = new LocalSource({ columns: options.columns, filters: [], rows, rowKey: options.rowKey, tree: null }, LocalTable);
    try {
      return await part.pivot({ query: { search: "", filters: {}, condition: null, sort: [] }, plan }, context);
    } finally {
      part.dispose();
    }
  }

  /** 고른 셀 범위의 행과 열 */
  #cellRange() {
    const { cells } = this.#view;
    // 셀 하나로는 그릴 것이 없다.
    if (!(cells?.snapshot.count > 1)) return null;
    const { keys, columns } = cells.spread();
    if (keys === null) return null;
    const known = columns.filter((key) => this.columns.some((column) => column.key === key));
    return keys.length > 0 && known.length > 0 ? { keys, columns: known } : null;
  }

  // ── 피벗 ─────────────────────────────────────────────────────

  #fromPivot() {
    const given = this.#grid[CHART_PIVOT]?.();
    if (!given) return;
    const { state, result, shown, spots, grid, message } = given;
    if (grid && this.#inner?.grid !== grid) {
      this.#inner?.off();
      this.#inner = { grid, off: grid.on("cells", () => this.#emphasizePivot()) };
    }
    if (!this.#chart.open) return;
    if (!result || message) {
      this.#sign = null;
      this.#data = null;
      this.#tell(message ?? this.#say("chartEmpty"));
      return;
    }
    const sign = JSON.stringify([state, result]);
    if (sign !== this.#sign) {
      this.#sign = sign;
      const axes = JSON.stringify([state.rows, state.columns]);
      if (this.#answer !== axes) this.#pick([], "api");
      this.#answer = axes;
      this.#result = { state, result, shown, spots };
      this.#message = null;
      this.#broken = false;
      this.#drawn();
    }
    this.#emphasizePivot();
  }

  #pivotData() {
    const { state, result, shown, spots } = this.#result;
    const view = this.text;
    const rows = result.rows.map((heading, at) => ({ ...heading, at })).filter(({ leaf, path }) => leaf && (path.length > 0 || state.rows.length === 0));
    const across = result.columns.map((heading, at) => ({ ...heading, at }));
    const leaves = across.filter(({ leaf, path }) => leaf && path.length > 0);
    const whole = across.find(({ path }) => path.length === 0) ?? across[0];
    const measure = Math.min(this.#chart.measure, shown.length - 1);
    const pick = (row, column, at) => result.cells[row]?.[column]?.[spots[at]] ?? null;
    let categories = rows.map(({ path, at }) => ({ token: JSON.stringify(path), text: pathText(state.rows, path, view) || valueText(shown[measure], view), whole: null, at }));
    const { type } = this.#chart;
    // 평균처럼 더할 수 없는 값의 원형에는 계열을 더하는 대신 피벗이 센 행 전체의 값을 쓴다.
    const split = leaves.length > 0 && !["scatter", "combo"].includes(type) && !(isRound(type) && !adds(shown[measure]));
    const used = split ? leaves.map(({ path, at }) => ({ token: JSON.stringify(path), text: pathText(state.columns, path, view), value: shown[measure], from: at, spot: measure }))
      : (isRound(type) || type === "heatmap" ? [measure] : type === "scatter" ? [shown.findIndex((_, at) => at !== measure), measure].filter((at) => at >= 0) : [...shown.keys()].slice(0, MAX_SERIES)).map((at) => ({ token: null, text: valueText(shown[at], view), value: shown[at], from: whole?.at ?? 0, spot: at }));
    if (this.#chart.order !== "name") {
      const total = ({ at }) => used.reduce((sum, { from, spot }) => sum + (pick(at, from, spot) ?? 0), 0);
      categories = categories.sort((one, other) => (this.#chart.order === "desc" ? total(other) - total(one) : total(one) - total(other)));
    }
    const omitted = Math.max(categories.length - this.#settings.items, 0);
    categories = categories.slice(0, this.#settings.items);
    const made = finish(this.#chart, { categories, split, series: used.map(({ from, spot, ...item }) => ({ ...item, values: categories.map(({ at }) => pick(at, from, spot)) })) }, view);
    made.omitted.categories += omitted;
    return made;
  }

  /** 피벗에서 짚은 셀이 든 항목 */
  #emphasizePivot() {
    const spot = this.#grid[CHART_PIVOT]?.()?.spot?.() ?? null;
    const next = new Set();
    if (spot && this.#data) next.add(itemKey({ x: JSON.stringify(spot.row), series: this.#data.split ? JSON.stringify(spot.column) : null }));
    if (same([...next], [...this.#linked])) return;
    this.#linked = next;
    this.#paint();
  }

  // ── 고르기 ───────────────────────────────────────────────────

  /** 표가 받아들인 조건에 맞춰 고른 항목을 정한다. 칩을 지우거나 초기화해도 여기로 온다. */
  #syncFocus(focus) {
    const sign = JSON.stringify(focus ?? null);
    const pending = this.#pending?.sign === signOf(focus ?? null) ? this.#pending : null;
    if (pending) this.#pending = null;
    if (sign === this.#focus) return;
    const before = this.#picked;
    this.#focus = sign;
    this.#picked = pending?.keys ?? [];
    const source = pending?.source ?? "user";
    // 앱이 정한 조건이나 앞선 조건이면 그 조건을 만든 항목을 찾는다.
    if (!pending && this.#data && this.#used) this.#findPicks();
    if (same(before, this.#picked)) return;
    this.#paint();
    this.#renderPicks();
    this.#emit("select", { source, items: this.selection });
  }

  /** 되돌아온 화면에는 표의 조건만 남아 있다. 그 조건을 만든 항목을 찾는다. */
  #findPicks() {
    if (this.pivot || this.#picked.length > 0 || this.#focus === "null" || this.#focus === null) return;
    const { categories, series, split } = this.#data;
    const keys = categories.flatMap(({ token: x }) => (split ? series.map(({ token }) => itemKey({ x, series: token })) : [itemKey({ x })])).filter((key) => this.#mayPick(key));
    this.#picked = picksOf(JSON.parse(this.#focus), keys, this.#used, { columnsByKey: this.#view.columnsByKey, calendar: this.#calendar.calendar });
  }

  /** 고른 항목으로 표를 좁힐 수 없는 까닭. 좁힐 수 있으면 null이다. */
  #fixed(key = null) {
    if (key && (!this.#data || !this.#mayPick(key))) return "chartOthersFixed";
    if (this.pivot) return null;
    const chart = this.#used;
    if (!chart) return "chartFixed";
    const { columnsByKey, permitted } = this.#view;
    // 원형으로 바꾼 뒤 새 집계를 받기 전이다.
    if (chart.series && !this.#data?.split) return "chartFixed";
    const fits = (by) => by === null || (canNarrow(by, columnsByKey.get(by.key)) && this.columns.some((column) => column.key === by.key));
    // 고른 행이나 셀로 그린 차트로 표를 좁히면 그 행이 사라져 차트도 함께 바뀐다.
    return permitted.filter && ["result", "group"].includes(chart.data) && fits(chart.x) && fits(chart.series) ? null : "chartFixed";
  }

  #mayPick(key) {
    const { x, series } = readKey(key);
    const { categories, series: list, split } = this.#data;
    return pickable(categories.find(({ token }) => token === x)) && (!split || pickable(list.find(({ token }) => token === series)));
  }

  toggleItem(key) {
    const reason = this.#fixed(key);
    if (reason) {
      this.#note(this.#say(reason));
      return;
    }
    this.#pick(this.#picked.includes(key) ? this.#picked.filter((other) => other !== key) : [...this.#picked, key], "user");
  }

  #pick(keys, source) {
    if (this.pivot) {
      const before = this.#picked;
      this.#picked = keys;
      this.#grid[CHART_PIVOT]?.()?.mark(keys.map(readKey).map(({ x, series }) => ({ row: JSON.parse(x), column: series === null ? null : JSON.parse(series) })));
      this.#paint();
      this.#renderPicks();
      if (!same(before, keys)) this.#emit("select", { source, items: this.selection });
      return;
    }
    const view = this.#view;
    if (!view?.snapshot) return;
    const focus = keys.length === 0 ? null : focusOf(keys, this.#used, { columnsByKey: view.columnsByKey, calendar: this.#calendar.calendar });
    if (keys.length > 0 && (focus === null || this.#fixed())) {
      if (source !== "user") throw new OmgrError("QUERY_INVALID", "items");
      this.#note(this.#say("chartFixed"));
      return;
    }
    this.#pending = { keys, source, sign: signOf(focus) };
    try {
      view.setFocus(focus, source);
    } catch (error) {
      this.#pending = null;
      if (source !== "user") throw error;
      this.#note(this.#say(codeOf(error) === "QUERY_INVALID" ? "chartTooManyPicked" : "chartFixed"));
    }
  }

  /** 표에서 고른 행이 든 항목을 찾는다. 받은 행만 본다. */
  async #emphasize() {
    const view = this.#view;
    const chart = this.#used;
    if (!chart || !this.#data || !this.#result || this.#message) return;
    const { all, keys } = this.#selected();
    // 모두 골랐으면 가려 보일 것이 없다.
    const wanted = all || chart.data === "selected" ? [] : keys;
    const sign = JSON.stringify([wanted, this.#sign]);
    if (sign === this.#linkSign) return;
    this.#linkSign = sign;
    const rows = wanted.map((key) => (view.options.local ? view.source.rowOf(key) : view.rows.rowOf(key))).filter(Boolean);
    let next = new Set();
    if (rows.length > 0) {
      const tokens = (list) => list.map(({ path }) => path[0]).filter((token) => typeof token === "string");
      const fixed = { ...chart, x: fixSteps(chart.x, tokens(this.#result.rows)), series: fixSteps(chart.series, tokens(this.#result.columns)), values: [{ key: null, kind: "rows" }] };
      const plan = chartPlan(fixed, { calendar: wireCalendar(this.#calendar.calendar, view.options.region), items: this.#settings.items });
      const found = await this.#count(rows, plan, { signal: new AbortController().signal }).catch(() => null);
      if (this.#linkSign !== sign || !found || view !== this.#view) return;
      const across = found.columns.map(({ path }, at) => ({ path, at }));
      next = new Set(found.rows.flatMap(({ path }, row) => (path.length !== 1 ? [] : chart.series
        ? across.filter(({ path: column, at }) => column.length === 1 && found.cells[row][at].length > 0).map(({ path: column }) => itemKey({ x: path[0], series: column[0] }))
        : [itemKey({ x: path[0] })])));
    }
    if (same([...next], [...this.#linked])) return;
    this.#linked = next;
    this.#paint();
  }

  // ── 화면 ─────────────────────────────────────────────────────

  #build() {
    this.divider = h("div", { className: "omgr-chart-divider", role: "separator", tabindex: "0", hidden: "", on: { pointerdown: (event) => this.#onDivide(event), keydown: (event) => this.#onDivideKey(event), dblclick: () => this.#board.divide(this, 0.5) } });
    this.title = h("h3", { className: "omgr-chart-title" });
    this.subtitle = h("p", { className: "omgr-chart-subtitle", hidden: "" });
    this.picks = h("div", { className: "omgr-chart-picks", hidden: "" });
    this.actions = h("div", { className: "omgr-chart-actions" });
    this.legend = h("ul", { className: "omgr-chart-legend", hidden: "" });
    this.band = h("div", { className: "omgr-chart-band", hidden: "" });
    this.tip = h("div", { className: "omgr-chart-tip", hidden: "" });
    this.plot = h("div", {
      className: "omgr-chart-plot", tabindex: "0", role: "application",
      on: { pointermove: (event) => this.#onMove(event), pointerleave: () => this.#hideTip(), click: (event) => this.#onClick(event), keydown: (event) => this.#onKey(event), blur: () => this.#activate(null) },
    });
    this.frame = h("div", { className: "omgr-chart-frame" }, this.band, this.plot, this.tip);
    this.table = h("div", { className: "omgr-chart-table", hidden: "", tabindex: "0" });
    this.message = h("div", { className: "omgr-chart-message", hidden: "" });
    this.panel = new ChartPanel(this);
    this.live = h("p", { className: "omgr-unseen", role: "status" });
    this.foot = h("p", { className: "omgr-chart-note", hidden: "" });
    this.handle = h("div", { className: "omgr-chart-handle", role: "separator", tabindex: "0", on: { pointerdown: (event) => this.#onGrab(event), keydown: (event) => this.#onHandleKey(event), dblclick: () => this.update({ size: null }, "user") } });
    this.area = h("div", { className: "omgr-chart-area omgr-wait" }, this.legend, this.frame, this.table, this.message);
    this.root = h("section", { className: "omgr-chart" },
      h("div", { className: "omgr-chart-head" }, h("div", { className: "omgr-chart-names" }, this.title, this.subtitle), this.picks, this.actions),
      h("div", { className: "omgr-chart-body" }, this.area, this.panel.element), this.foot, this.live, this.handle, this.divider);
    if (this.#settings.container) {
      this.root.classList.add("omgr-root");
      this.#settings.container.append(this.root);
    }
  }

  #translate() {
    const { options } = this.#view;
    const { locale } = options;
    const own = { ...(chartMessages[locale] ?? chartMessages[locale.split("-")[0]] ?? chartMessages.en), ...this.#settings.messages };
    const said = createTranslator(own, locale);
    this.#say = Object.assign((key, values) => (Object.hasOwn(own, key) ? said(key, values) : this.#view.t(key, values)), { error: (code) => this.#view.t.error(code), optional: (key) => this.#view.t.optional(key) });
    this.root.lang = locale;
    this.plot.setAttribute("aria-roledescription", this.#say("chartRole"));
    this.#labelArea();
    this.handle.setAttribute("aria-label", this.#say("chartSize"));
    this.divider.setAttribute("aria-label", this.#say("chartShare"));
    this.tool = {};
    const make = (name, shape, run, wide = false) => {
      const element = button("", run, `omgr-button omgr-chart-tool${wide ? " omgr-chart-wide" : ""}`);
      element.append(icon(shape, options.icons ?? {}));
      element.dataset.focus = `chart:${name}`;
      this.tool[name] = element;
      return element;
    };
    this.actions.replaceChildren(...[
      make("table", "table", () => this.showTable(!this.#tabled)),
      make("save", "download", () => this.#openSave()),
      this.#settings.panel && make("settings", "settings", () => this.panel.toggle()),
      make("more", "more", () => this.#openMore()),
      make("close", "close", () => {
        if (this.#stage) {
          this.collapse();
          return;
        }
        this.close();
        this.#view?.focusCommand?.("chart");
      }),
    ].filter(Boolean));
    for (const [name, key] of [["save", "chartSave"], ["settings", "chartSettings"], ["more", "chartMore"], ["close", "chartClose"]]) this.#name(this.tool[name], this.#say(key));
    for (const name of ["save", "more"]) this.tool[name]?.setAttribute("aria-haspopup", "menu");
    this.clear = button(this.#say("chartClear"), () => { this.clearSelection("user"); this.plot.focus({ preventScroll: true }); }, "omgr-button omgr-link");
    this.pickText = h("span", { role: "status" });
    this.picks.replaceChildren(this.pickText, this.clear);
    this.panel.build();
  }

  #name(element, text) {
    if (!element) return;
    element.setAttribute("aria-label", text);
    element.title = text;
  }

  #place() {
    const { container } = this.#settings;
    const { place, open } = this.#chart;
    this.root.hidden = !open;
    if (!open) this.#dropEngine();
    if (!this.#stage) this.root.dataset.place = container ? "own" : place;
    this.#board.layout();
  }

  /** 설정을 여닫았다. */
  panelChanged() {
    this.fit();
  }

  /** 좁으면 옆에 두지 않고 위아래로 쌓는다. */
  fit() {
    // 아직 놓이지 않았으면 놓일 때 다시 부른다.
    if (this.#destroyed || !this.#chart.open || !(this.own || this.#stage || this.#board.stage)) return;
    if (!this.#stage) this.root.dataset.place = this.own ? "own" : this.#chart.place;
    const { size, share } = this.#chart;
    const { stage } = this.#board;
    const beside = this.#board.isBeside(this);
    this.root.toggleAttribute("data-beside", beside);
    // 휴대폰처럼 좁고 낮으면 차트와 설정이 둘 다 읽을 수 없이 작아진다. 설정하는 동안 차트를 가린다.
    this.root.toggleAttribute("data-cover", this.panel.isOpen && !beside && this.root.clientWidth < COVERED);
    this.handle.hidden = this.#stage !== null;
    this.handle.setAttribute("aria-orientation", beside ? "vertical" : "horizontal");
    this.divider.setAttribute("aria-orientation", beside ? "horizontal" : "vertical");
    const most = this.#most(beside);
    // 설정을 여는 동안에는 항목을 여러 개 볼 수 있을 만큼 높인다. 저장하는 크기는 그대로다.
    const least = this.panel.isOpen && !beside ? SETUP : LEAST;
    const inside = !this.own && this.#grid.hasAttribute("data-height") && stage;
    const wanted = Math.min(Math.max(size ?? (beside ? Math.min(stage.clientWidth * 0.42, 560) : inside ? Math.min(stage.clientHeight * 0.55, 300) : 300), least), most);
    this.root.style.setProperty("--omgr-chart-size", `${Math.round(wanted)}px`);
    this.root.style.setProperty("--omgr-chart-share", String(share));
    this.handle.setAttribute("aria-valuenow", String(Math.round(wanted)));
    this.handle.setAttribute("aria-valuemin", String(LEAST));
    this.handle.setAttribute("aria-valuemax", String(Math.round(most)));
    if (!this.divider.hidden) {
      const { share: part } = this.#board.between(this, beside) ?? { share: 0.5 };
      for (const [name, value] of [["now", part * 100], ["min", 0], ["max", 100]]) this.divider.setAttribute(`aria-value${name}`, String(Math.round(value)));
    }
    this.#unframe();
    const page = this.#page;
    const frame = page.requestAnimationFrame(() => {
      if (this.#destroyed) return;
      const { clientWidth: width, clientHeight: height } = this.plot;
      if (width === 0 || height === 0) return;
      if (!this.#engine) {
        // 새 창처럼 스타일이 늦게 오면 자리가 생긴 뒤에 처음 그린다.
        this.#paint(true);
        return;
      }
      if ((width === this.#engine.getWidth() && height === this.#engine.getHeight())) return;
      this.#safely(() => {
        this.#engine.resize({ width, height });
        this.#paintNow();
      });
    });
    // 새 창의 차례를 이 창에서 취소하면 다른 일이 취소된다.
    this.#unframe = () => page.cancelAnimationFrame(frame);
  }

  #unframe = () => {};

  #most(beside) {
    return this.own ? 1200 : this.#board.most(beside);
  }

  #syncTheme() {
    if (!this.#settings.container && !this.#stage) return;
    const { dataset, style } = this.#grid;
    const { root } = this;
    if (root.dataset.omgrTheme !== dataset.omgrTheme) root.dataset.omgrTheme = dataset.omgrTheme ?? "";
    // 등록한 테마의 변수는 표의 요소에 직접 들어 있다.
    for (const name of [...style].filter((item) => item.startsWith("--omgr-"))) root.style.setProperty(name, style.getPropertyValue(name));
  }

  /** 테마가 바뀌었으면 같은 값을 새 색으로 그린다. 행 높이처럼 색과 관계없는 변화는 넘긴다. */
  #restyle() {
    this.#syncTheme();
    if (this.#painted === null || JSON.stringify(this.#look()) === this.#painted) return;
    this.#paint(true);
    this.panel.render();
  }

  /** 화면의 색과 글꼴. 테마 변수는 다른 변수를 가리킬 수 있어 실제로 칠해진 색을 읽는다. */
  #look() {
    const probe = h("span", { className: "omgr-unseen" });
    this.root.append(probe);
    const canvas = document.createElement("canvas").getContext("2d");
    const color = (name) => {
      probe.style.color = `var(${name})`;
      canvas.fillStyle = "#000000";
      canvas.fillStyle = getComputedStyle(probe).color;
      return canvas.fillStyle;
    };
    const names = ["text", "muted", "border", "surface"].map((name) => color(`--omgr-${name}`));
    const series = Array.from({ length: MAX_SERIES }, (_, at) => color(`--omgr-chart-${at + 1}`));
    const tones = Array.from({ length: TONES }, (_, at) => color(`--omgr-chart-tone-${at + 1}`));
    const style = getComputedStyle(this.root);
    probe.remove();
    return { text: names[0], muted: names[1], line: names[2], background: /^#/.test(names[3]) ? names[3] : "#ffffff", series, tones,
      // 엔진이 글꼴 이름을 SVG 속성에 그대로 적으므로 큰따옴표가 있으면 파일이 깨진다.
      font: style.fontFamily.replaceAll('"', "'").replace(/[<>&]/g, ""), size: Math.max(Math.round(Number.parseFloat(style.fontSize) * 0.86), 10) };
  }

  #colors(look) {
    if (this.#chart.type === "heatmap") return heatColors(this.#data.steps, look);
    const items = colored(this.#chart, this.#data);
    const { palette, colors, type } = this.#chart;
    const slots = this.#slots.assign(items.map((item) => String(nameOf(item))));
    const list = Array.isArray(palette) ? palette : palette === "tone" && items.length <= TONES ? look.tones : look.series;
    return items.map((item, at) => {
      if (Object.hasOwn(colors, String(nameOf(item)))) return colors[String(nameOf(item))];
      if (item.token === "\u0000others") return look.muted;
      // 짙기는 이름이 아니라 순서를 뜻한다.
      return list[(palette === "tone" ? (isRound(type) ? items.length - 1 - at : at) : slots[at]) % list.length];
    });
  }

  /** 계열이나 조각의 이름과 색. 설정 패널이 쓴다. */
  get swatches() {
    if (!this.#data) return [];
    return colored(this.#chart, this.#data).map((item, at) => ({ name: String(nameOf(item)), text: item.text, color: this.#shades[at] })).filter(({ name }) => name !== "\u0000others");
  }

  #shades = [];

  get autoTitle() {
    if (!this.pivot) return autoTitle(this.filled, this.text);
    if (!this.#result) return this.#say("chart");
    const { state, shown } = this.#result;
    const { measure } = this.#chart;
    const names = state.columns.length > 0 ? [shown[Math.min(measure, shown.length - 1)]] : shown;
    return autoTitle({ x: state.rows[0] ?? null, series: state.columns[0] ?? null, values: names }, this.text);
  }

  /** 영역의 이름. 한 표에 차트가 여럿이면 제목으로 가른다. */
  #labelArea() {
    const name = this.#say("chartArea", { label: this.#view.options.label ?? this.#grid.getAttribute("aria-label") ?? "" }).trim();
    this.root.setAttribute("aria-label", this.#data && this.#board.list.length > 1 ? `${name}, ${this.#titleNow()}` : name);
  }

  #titleNow() {
    return this.#chart.title?.trim() || this.autoTitle;
  }

  get #maySave() {
    const view = this.#view;
    if (this.pivot) return this.#grid[CHART_PIVOT]?.()?.permissions.export !== false;
    return Boolean(view?.permitted.export) && !view.access.blocks("export");
  }

  #drawNow() {
    if (this.#destroyed || !this.#view) return;
    setText(this.title, this.#titleNow());
    this.subtitle.hidden = !this.#chart.subtitle?.trim();
    setText(this.subtitle, this.#chart.subtitle?.trim() ?? "");
    if (this.tool.save) this.tool.save.hidden = !this.#maySave || !this.#data;
    this.panel.render();
    if (!this.#result || this.#message || (!this.pivot && this.#result.exceeded)) return;
    const { filled } = this;
    // 새 종류에 맞는 값을 아직 받지 못했다. 앞의 그림을 둔 채 기다린다.
    if (!this.pivot && [filled.type, this.#used.type].some((type) => SHAPED.includes(type)) && !same([filled.x, filled.series, counted(filled.values)], [this.#used.x, this.#used.series, counted(this.#used.values)])) {
      this.#waiting = true;
      return;
    }
    this.#waiting = false;
    if (this.pivot) {
      const { state, shown } = this.#result;
      const missing = filled.type === "scatter" && shown.length < 2 ? "chartNeedTwo" : filled.type === "heatmap" && state.columns.length === 0 ? "chartNeedSplit" : null;
      if (missing) {
        this.#showMessage(this.#say(missing));
        return;
      }
    }
    // 표시만 바꾼 것은 다시 묻지 않고 받은 결과로 그린다.
    const chart = this.pivot ? this.#chart : { ...this.#used, ...Object.fromEntries(["type", "stack", "order", "dates", "palette", "colors", "labels", "legend", "numbers"].map((name) => [name, this.#chart[name]])), values: this.#used.values.map((value, at) => {
      const now = filled.values[at];
      return now?.key === value.key && now.kind === value.kind ? now : value;
    }) };
    this.#data = this.pivot ? this.#pivotData() : chartData(chart, this.#result, this.text);
    this.#rewrite();
    this.#keepSpot();
    if (this.#data.categories.length === 0 || this.#data.series.length === 0) {
      this.#showMessage(this.#say("chartEmpty"));
      return;
    }
    this.message.hidden = true;
    this.#findPicks();
    this.#paintNow(true);
    this.#renderTable();
    this.#renderPicks();
    this.panel.render();
    if (this.tool.save) this.tool.save.hidden = !this.#maySave;
    this.#name(this.plot, this.#say("chartPlot", { title: this.#titleNow() }));
    this.plot.removeAttribute("title");
    const { omitted, unstacked } = this.#data;
    const notes = [this.#lost && this.#say("chartLost"), unstacked && this.#say(unstacked), this.#isCut && this.#say("chartCutAxis"), omitted.series > 0 && this.#say("chartOmittedSeries", { count: omitted.series }), omitted.categories > 0 && this.#say("chartOmittedSlices", { count: omitted.categories }), omitted.negative > 0 && this.#say("chartNegative", { count: omitted.negative })].filter(Boolean);
    this.#standing = notes.join(" ");
    this.#note(this.#standing);
  }

  #standing = "";

  /** 고른 구성과 받아 둔 값의 모양이 달라 앞의 그림을 둔 채 기다리는지 */
  #waiting = false;

  /** 막대의 축이 0을 지나지 않으면 길이가 값의 크기를 뜻하지 않는다. */
  get #isCut() {
    const { type, range } = this.#chart;
    if (!["column", "bar", "combo"].includes(type) || this.#data.stack === "full") return false;
    return (range?.min ?? 0) > 0 || (range?.max ?? 0) < 0;
  }

  /** 고른 형식으로 값을 적는다. */
  #write(value, given) {
    const { numbers } = this.#chart;
    if (given === null) return "–";
    if (numbers === "column" || ["share", "shareParent"].includes(value.kind)) return cellText(value, given, this.text);
    const { options } = this.#view;
    if (numbers === "compact") return new Intl.NumberFormat(options.region?.number ?? options.locale, { notation: "compact", maximumFractionDigits: 1 }).format(given);
    return formatValue({ kind: "number", maximumFractionDigits: 10 }, given, options) ?? String(given);
  }

  #rewrite() {
    const { series } = this.#data;
    if (this.#chart.numbers !== "column") for (const item of series) item.texts = item.values.map((value) => this.#write(item.value, value));
    if (this.#chart.type === "heatmap") this.#data.steps = stepsOf(series.flatMap(({ values }) => values));
  }

  #engineOptions({ width, height, picked = new Set(this.#picked), linked = this.#linked, active = this.#active, look = this.#look(), animation = false }) {
    const { options } = this.#view;
    const locale = options.region?.number ?? options.locale;
    const [first] = this.#data.series;
    const share = first && ["share", "shareParent"].includes(first.value.kind);
    this.#shades = this.#colors(look);
    this.#painted = JSON.stringify(look);
    return chartOption(this.#chart, this.#data, {
      colors: this.#shades, look: { ...look }, locale, width, height, picked, linked, active, animation, rtl: this.#isRtl,
      words: { line: (goal) => this.#say(goal ? "chartGoal" : "chartBase"), value: (value, given) => this.#write(value, given) },
      numbers: share ? (value) => new Intl.NumberFormat(locale, { style: "percent" }).format(value) : this.#chart.numbers === "plain" ? (value) => new Intl.NumberFormat(locale).format(value) : null,
    });
  }

  get #isRtl() {
    return this.root.isConnected && getComputedStyle(this.root).direction === "rtl";
  }

  #paintNow(fresh = false) {
    if (!this.#data || this.#message || this.#waiting || !this.#chart.open || !this.root.isConnected) return;
    if (this.#data.categories.length === 0) return;
    const { clientWidth: width, clientHeight: height } = this.plot;
    this.frame.hidden = this.#tabled;
    if (!this.#tabled) {
      if (width === 0 || height === 0) {
        this.fit();
        return;
      }
      if (!this.#engine) {
        // 엔진이 만든 것을 치울 때 우리 요소까지 지우지 않도록 안쪽에 따로 둔다.
        this.#canvas = h("div", { className: "omgr-chart-canvas" });
        this.plot.replaceChildren(this.#canvas);
        this.#engine = this.#settings.engine.init(this.#canvas, null, { renderer: SVG, width, height });
        this.#engine.on("mouseover", (event) => { this.#over = event.componentType === "series" ? this.#spotOf(event) : null; });
        this.#engine.on("mouseout", () => { this.#over = null; });
        fresh = true;
      }
      const animation = fresh && this.#chart.motion && motionAllowed(this.root);
      this.#engine.setOption(this.#engineOptions({ width, height, animation }), { notMerge: fresh, silent: true });
    } else this.#shades = this.#colors(this.#look());
    this.#renderLegend();
    this.#markTable();
  }

  #dropEngine() {
    this.#engine?.dispose();
    this.#engine = null;
    this.#canvas?.remove();
    this.#over = null;
  }

  /** 엔진이 알린 순번을 항목과 계열의 순번으로 바꾼다. */
  #spotOf({ dataIndex, seriesIndex }) {
    const { length } = this.#data.categories;
    if (this.#chart.type === "heatmap") return { at: dataIndex % length, order: Math.floor(dataIndex / length) };
    return { at: dataIndex, order: this.#chart.type === "scatter" ? 1 : seriesIndex };
  }

  /** 범례에 적을 것: 계열이나 조각, 히트맵의 값의 구간과 추세선 */
  #legendItems() {
    const { type, trend } = this.#chart;
    if (type === "heatmap") {
      const [first] = this.#data.series;
      const write = (value) => this.#write(first.value, value);
      return this.#data.steps.map(({ from, to }, at) => ({ text: from === to ? write(from) : `${write(from)}~${write(to)}`, color: this.#shades[at] }));
    }
    const dual = isDual(this.#chart, this.#data);
    const items = colored(this.#chart, this.#data).map((item, at) => ({
      text: dual && sideOf(this.#chart, item.value) === "right" ? this.#say("chartOnRight", { name: item.text }) : item.text, title: item.whole ?? item.text, color: this.#shades[at],
      line: type === "combo" && shapeOf(item.value, at) === "line",
    }));
    const drawn = trend && !isRound(type) && this.#data.stack === "none" && this.#data.categories.length > 2;
    return drawn ? [...items, { text: this.#say("chartTrend"), color: this.#painted ? JSON.parse(this.#painted).muted : "#777777", line: true, dashed: true }] : items;
  }

  /** 조각마다 이름을 적은 원형에는 범례가 같은 말을 되풀이한다. */
  #legendShown(items) {
    const { legend, labels, type } = this.#chart;
    if (legend === "auto") return (items.length > 1 || type === "heatmap") && !(isRound(type) && labels !== false);
    return legend !== "none";
  }

  #renderLegend() {
    const items = this.#legendItems();
    const { legend } = this.#chart;
    const shown = this.#legendShown(items);
    this.legend.hidden = !shown;
    this.area.dataset.legend = legend === "auto" ? "top" : legend;
    if (!shown) return;
    this.legend.replaceChildren(...items.map(({ text, title = text, color, line = false, dashed = false }) => {
      const swatch = h("span", { className: "omgr-chart-swatch", "aria-hidden": "true", ...(line ? { "data-line": dashed ? "dashed" : "" } : {}) });
      swatch.style.setProperty("--omgr-chart-shade", color);
      return h("li", {}, swatch, h("span", { text, title }));
    }));
  }

  #renderPicks() {
    const count = this.#picked.length;
    this.picks.hidden = count === 0;
    // 누른 뒤에도 마우스가 그 자리에 있으면 «고름»을 지금 상태로 맞춘다.
    if (!this.tip.hidden && this.#tipAt[0] < this.#data?.categories.length) this.#showTip(...this.#tipAt);
    setText(this.pickText, count === 0 ? "" : this.#say("chartPicked", { count }));
  }

  // ── 표로 보기 ────────────────────────────────────────────────

  showTable(on) {
    this.#tabled = on;
    this.#hideTip();
    this.#name(this.tool.table, this.#say(on ? "chartPlotShow" : "chartTable"));
    this.tool.table.setAttribute("aria-pressed", String(on));
    this.table.hidden = !on || this.#message !== null;
    this.frame.hidden = on;
    if (on) this.#dropEngine();
    this.#paint(true);
  }

  #cellKey(at, order) {
    const { categories, series, split } = this.#data;
    return itemKey({ x: categories[at].token, series: split ? series[order].token : null });
  }

  /** 색과 모양을 볼 수 없어도 같은 값을 읽고 고를 수 있다. */
  #renderTable() {
    const { categories, series, split } = this.#data;
    const fixed = this.#fixed() !== null;
    const pick = (key, text) => {
      if (fixed || !this.#mayPick(key)) return text;
      const element = button(text, () => this.toggleItem(key), "omgr-button omgr-link");
      element.dataset.item = key;
      element.dataset.focus = `chart-item:${key}`;
      return element;
    };
    const { activeElement } = this.root.ownerDocument;
    const active = this.table.contains(activeElement) ? activeElement.dataset.item : null;
    this.table.setAttribute("aria-label", this.#titleNow());
    this.#labelArea();
    this.table.replaceChildren(h("table", {}, h("thead", {}, h("tr", {}, h("th", { scope: "col", text: this.#axisName() }), ...series.map(({ text }) => h("th", { scope: "col", text })))),
      h("tbody", {}, ...categories.map((category, at) => h("tr", {}, h("th", { scope: "row" }, split ? category.whole ?? category.text : pick(this.#cellKey(at, 0), category.whole ?? category.text)),
        ...series.map(({ texts, values }, order) => h("td", {}, split && values[at] !== null ? pick(this.#cellKey(at, order), texts[at]) : texts[at])))))));
    if (active) this.table.querySelector(`[data-item="${CSS.escape(active)}"]`)?.focus({ preventScroll: true });
    this.table.hidden = !this.#tabled;
    if (!this.tool.table.title) this.showTable(this.#tabled);
  }

  #axisName() {
    const { state } = this.pivot ? this.#result : {};
    const by = this.pivot ? state.rows[0] : this.#used.x;
    return by ? this.text.columnsByKey.get(by.key)?.title ?? by.key : "";
  }

  #markTable() {
    for (const element of this.table.querySelectorAll("[data-item]")) {
      element.setAttribute("aria-pressed", String(this.#picked.includes(element.dataset.item)));
      element.toggleAttribute("data-linked", this.#linked.has(element.dataset.item));
    }
  }

  // ── 마우스와 키보드 ───────────────────────────────────────────

  /** 마우스를 올린 막대, 점이나 조각 */
  #over = null;

  #categoryAt(event) {
    if (!this.#engine || !this.#data || isRound(this.#chart.type) || SHAPED.includes(this.#chart.type)) return null;
    const box = this.plot.getBoundingClientRect();
    const found = this.#engine.convertFromPixel({ seriesIndex: 0 }, [event.clientX - box.left, event.clientY - box.top]);
    const at = found?.[this.#chart.type === "bar" ? 1 : 0];
    return Number.isInteger(at) && at >= 0 && at < this.#data.categories.length ? at : null;
  }

  #onMove(event) {
    if (event.pointerType === "touch") return;
    const at = this.#over?.at ?? this.#categoryAt(event);
    this.#pointing = false;
    if (at === null || at === undefined) {
      this.#hideTip();
      return;
    }
    const box = this.frame.getBoundingClientRect();
    this.#showTip(at, this.#over?.order ?? null, { x: event.clientX - box.left, y: event.clientY - box.top });
    this.plot.toggleAttribute("data-over", this.#itemAt(event) !== null && this.#fixed() === null);
  }

  /** 누른 자리의 항목. 계열이 하나면 막대가 아니라 그 칸 어디를 눌러도 된다. */
  #itemAt(event) {
    if (this.#over) return { at: this.#over.at, order: this.#over.order };
    if (this.#data?.split || isRound(this.#chart.type)) return null;
    const at = this.#categoryAt(event);
    return at === null ? null : { at, order: 0 };
  }

  #onClick(event) {
    if (!this.#data || this.#message) return;
    const item = this.#itemAt(event);
    if (item) this.toggleItem(this.#cellKey(item.at, item.order));
  }

  #onKey(event) {
    if (!this.#data || this.#message || event.altKey || event.ctrlKey || event.metaKey) return;
    const { categories, series, split } = this.#data;
    const place = this.#spot ?? null;
    const scattered = this.#chart.type === "scatter";
    const flat = this.#chart.type === "bar";
    const [back, ahead, less, more] = flat ? ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] : this.#isRtl ? ["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
    const many = !scattered && (split || series.length > 1);
    const move = (at, order) => this.#activate({ at: Math.min(Math.max(at, 0), categories.length - 1), order: Math.min(Math.max(order, 0), series.length - 1) });
    const at = place?.at ?? -1;
    const order = scattered ? 1 : place?.order ?? 0;
    switch (event.key) {
      case back: move(at < 0 ? categories.length - 1 : at - 1, order); break;
      case ahead: move(at + 1, order); break;
      case less: move(Math.max(at, 0), many ? order - 1 : order); break;
      case more: move(Math.max(at, 0), many ? order + 1 : order); break;
      case "Home": move(0, order); break;
      case "End": move(categories.length - 1, order); break;
      case "Enter":
      case " ": if (place) this.toggleItem(this.#cellKey(place.at, place.order)); break;
      case "Escape":
        if (!place) return;
        this.#activate(null);
        break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  /** 키보드로 짚은 항목 `{ at, order, key }`. 마우스를 움직이면 강조(`#pointing`)만 지우고 자리는 남긴다. */
  #spot = null;
  #pointing = false;

  /** 도드라지게 그릴 항목 */
  get #active() {
    return this.#pointing ? this.#spot?.key ?? null : null;
  }

  /** 다시 받은 자료에서도 짚던 항목을 짚는다. 사라졌으면 놓는다. */
  #keepSpot() {
    const { categories, series, split } = this.#data;
    const fits = ({ at, order }) => at < categories.length && order < series.length;
    if (this.#over && !fits(this.#over)) this.#over = null;
    if (!this.tip.hidden && !fits({ at: this.#tipAt[0], order: this.#tipAt[1] ?? 0 })) this.#hideTip();
    if (!this.#spot) return;
    const { x, series: name } = readKey(this.#spot.key);
    const next = { at: categories.findIndex(({ token }) => token === x), order: split ? series.findIndex(({ token }) => token === name) : Math.min(this.#spot.order, series.length - 1) };
    if (next.at >= 0 && next.order >= 0) this.#spot = { ...next, key: this.#spot.key };
    else {
      this.#spot = null;
      this.#hideTip();
    }
  }

  #activate(spot) {
    if (!spot && !this.#spot) return;
    const key = spot && this.#data ? this.#cellKey(spot.at, spot.order) : null;
    this.#spot = spot && { ...spot, key };
    this.#pointing = spot !== null;
    if (!this.#paint()) return;
    if (!spot) {
      this.#hideTip();
      return;
    }
    const { categories, series, split } = this.#data;
    this.#showTip(spot.at, spot.order, this.#pointOf(spot));
    const values = { x: categories[spot.at].whole ?? categories[spot.at].text, series: series[spot.order].text, value: this.#chart.type === "scatter" ? series.map((item) => `${item.text} ${item.texts[spot.at]}`).join(", ") : series[spot.order].texts[spot.at] };
    const marks = [this.#picked.includes(this.#active) && this.#say("chartPickedMark"), this.#linked.has(this.#active) && this.#say("chartLinked")].filter(Boolean);
    setText(this.live, [this.#say(this.#chart.type !== "scatter" && (split || series.length > 1) ? "chartPointSplit" : "chartPoint", values), ...marks].join(", "));
  }

  #pointOf({ at, order }) {
    const { clientWidth, clientHeight } = this.plot;
    if (isRound(this.#chart.type)) return { x: clientWidth / 2, y: clientHeight / 2 };
    const { type } = this.#chart;
    const { series, stack } = this.#data;
    const drawn = drawnOf(this.#data);
    // 쌓은 것은 아래에 깔린 만큼 높은 자리에 있다.
    const value = stack === "none" ? drawn[order][at] ?? 0 : drawn.slice(0, order + 1).reduce((sum, list) => sum + (list[at] ?? 0), 0);
    const spot = type === "scatter" ? series.map(({ values }) => values[at] ?? 0) : type === "heatmap" ? [at, order] : type === "bar" ? [value, at] : [at, value];
    const [x, y] = this.#engine?.convertToPixel({ seriesIndex: SHAPED.includes(type) ? 0 : order }, spot) ?? [0, 0];
    return { x, y };
  }

  #tipAt = null;

  #showTip(at, order, { x, y }) {
    this.#tipAt = [at, order, { x, y }];
    const { categories, series, stack } = this.#data;
    const { type, tooltip } = this.#chart;
    // 칸 하나가 값 하나인 히트맵에서는 짚은 칸만 보인다.
    const alone = type === "heatmap" || (tooltip === "item" && series.length > 1 && type !== "scatter");
    if (tooltip === "none" || (alone && order === null)) {
      this.tip.hidden = true;
      return;
    }
    const round = isRound(type);
    const heaped = stack !== "none";
    const total = round ? series[0].values.reduce((sum, value) => sum + value, 0) : heaped ? series.reduce((sum, { values }) => sum + (values[at] ?? 0), 0) : 0;
    const key = (index) => this.#cellKey(at, index);
    // `replaceChildren`은 `false`를 글자로 적으므로 빈 것을 거른다.
    this.tip.replaceChildren(...[h("strong", { text: categories[at].whole ?? categories[at].text }), ...series.map((item, index) => {
      if (alone && index !== order) return null;
      const swatch = type === "scatter" ? null : h("span", { className: "omgr-chart-swatch", "aria-hidden": "true" });
      swatch?.style.setProperty("--omgr-chart-shade", type === "heatmap" ? this.#shades[stepAt(this.#data.steps ?? [], item.values[at])] ?? "transparent" : this.#shades[round ? at : index]);
      const share = (round || stack === "full") && total > 0 && item.values[at] !== null ? ` (${new Intl.NumberFormat(this.#view.options.locale, { style: "percent", maximumFractionDigits: 1 }).format(item.values[at] / total)})` : "";
      const marks = [this.#picked.includes(key(index)) && this.#say("chartPickedMark"), this.#linked.has(key(index)) && this.#say("chartLinked")].filter(Boolean);
      return h("span", { className: "omgr-chart-tip-line", ...(index === order && series.length > 1 ? { "data-strong": "" } : {}) }, swatch, h("span", { text: item.text }), h("b", { text: `${item.texts[at]}${share}` }), marks.length > 0 && h("small", { text: marks.join(", ") }));
    }), heaped && !alone && h("span", { className: "omgr-chart-tip-line", "data-strong": "" }, h("span", { text: this.#say("chartTotal") }), h("b", { text: this.#write(series[0].value, total) }))].filter(Boolean));
    this.tip.hidden = false;
    const { offsetWidth: width, offsetHeight: height } = this.tip;
    const left = x + 14 + width > this.frame.clientWidth ? x - 14 - width : x + 14;
    this.tip.style.left = `${Math.max(left, 0)}px`;
    this.tip.style.top = `${Math.min(Math.max(y - height - 10, 0), Math.max(this.frame.clientHeight - height, 0))}px`;
    this.#showBand(at);
  }

  #showBand(at) {
    const flat = this.#chart.type === "bar";
    const { length } = this.#data.categories;
    this.band.hidden = isRound(this.#chart.type) || SHAPED.includes(this.#chart.type) || !this.#engine;
    if (this.band.hidden) return;
    const place = (index) => this.#engine.convertToPixel({ seriesIndex: 0 }, flat ? [0, index] : [index, 0])?.[flat ? 1 : 0] ?? 0;
    const span = length > 1 ? Math.abs(place(1) - place(0)) : (flat ? this.plot.clientHeight : this.plot.clientWidth) * 0.8;
    // 선은 칸이 아니라 점의 자리를 가리킨다.
    const line = ["line", "area"].includes(this.#chart.type);
    const wide = line ? 1 : span;
    this.band.toggleAttribute("data-line", line);
    const from = `${Math.round(place(at) - wide / 2)}px`;
    Object.assign(this.band.style, flat ? { left: "0", right: "0", top: from, bottom: "auto", height: `${wide}px`, width: "auto" } : { top: "0", bottom: "0", left: from, right: "auto", width: `${wide}px`, height: "auto" });
  }

  #hideTip() {
    this.tip.hidden = true;
    this.band.hidden = true;
    this.plot.removeAttribute("data-over");
  }

  #onGrab(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    const beside = this.root.hasAttribute("data-beside");
    const from = beside ? event.clientX : event.clientY;
    const start = beside ? this.root.offsetWidth : this.root.offsetHeight;
    const back = this.#back(beside);
    let size = start;
    const move = (next) => {
      size = Math.min(Math.max(start + ((beside ? next.clientX : next.clientY) - from) * back, LEAST), this.#most(beside));
      this.root.style.setProperty("--omgr-chart-size", `${Math.round(size)}px`);
    };
    const stop = () => {
      this.handle.removeEventListener("pointermove", move);
      this.handle.removeEventListener("pointerup", stop);
      this.handle.removeEventListener("pointercancel", stop);
      this.#resize(size);
    };
    this.handle.setPointerCapture(event.pointerId);
    this.handle.addEventListener("pointermove", move);
    this.handle.addEventListener("pointerup", stop);
    this.handle.addEventListener("pointercancel", stop);
  }

  #resize(size) {
    const beside = this.root.hasAttribute("data-beside");
    this.#board.thicken(this, Math.round(Math.min(Math.max(size, LEAST), this.#most(beside))));
    this.fit();
  }

  /** 끄는 쪽으로 커지는지. 본문의 뒤에 놓인 차트는 거꾸로다. */
  #back(beside) {
    const { place } = this.#chart;
    const after = place === "right" || place === "bottom";
    return after !== (beside && this.#isRtl) ? -1 : 1;
  }

  // ── 옆 차트와의 사이 ───────────────────────────────────────────

  #onDivide(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    const upright = this.root.hasAttribute("data-beside");
    const from = upright ? event.clientY : event.clientX;
    const start = this.#board.between(this, upright);
    if (!start) return;
    const turn = !upright && this.#isRtl ? -1 : 1;
    const drag = (next) => this.#board.divide(this, start.share + ((upright ? next.clientY : next.clientX) - from) * turn / start.length);
    const stop = () => {
      this.divider.removeEventListener("pointermove", drag);
      for (const name of ["pointerup", "pointercancel"]) this.divider.removeEventListener(name, stop);
    };
    this.divider.setPointerCapture(event.pointerId);
    this.divider.addEventListener("pointermove", drag);
    for (const name of ["pointerup", "pointercancel"]) this.divider.addEventListener(name, stop);
  }

  #onDivideKey(event) {
    const upright = this.root.hasAttribute("data-beside");
    const step = upright ? { ArrowDown: 1, ArrowUp: -1 }[event.key] : { ArrowRight: 1, ArrowLeft: -1 }[event.key] * (this.#isRtl ? -1 : 1);
    if (!step) return;
    event.preventDefault();
    const now = this.#board.between(this, upright);
    if (now) this.#board.divide(this, now.share + step * 0.05);
  }

  #onHandleKey(event) {
    const beside = this.root.hasAttribute("data-beside");
    const back = this.#back(beside);
    const step = { [beside ? "ArrowRight" : "ArrowDown"]: STEP * back, [beside ? "ArrowLeft" : "ArrowUp"]: -STEP * back }[event.key];
    if (!step) return;
    event.preventDefault();
    this.#resize((beside ? this.root.offsetWidth : this.root.offsetHeight) + step);
  }

  focusFirst() {
    this.#page.requestAnimationFrame(() => (this.#tabled ? this.table : this.plot).focus({ preventScroll: true }));
  }

  // ── 알림과 파일 ───────────────────────────────────────────────

  #tell(text, again = false) {
    this.#message = text;
    this.#data = null;
    this.#showMessage(text, again);
    this.panel.render();
    if (this.tool.save) this.tool.save.hidden = true;
    setText(this.title, this.#view ? this.#titleNow() : "");
  }

  #showMessage(text, again = false) {
    this.message.hidden = false;
    this.frame.hidden = true;
    this.table.hidden = true;
    this.legend.hidden = true;
    this.#dropEngine();
    this.#hideTip();
    // 앞서 그린 값이 화면 밖의 요소에 남지 않게 한다.
    for (const element of [this.table, this.legend, this.tip, this.live]) element.replaceChildren();
    this.#spot = null;
    this.#tipAt = null;
    this.message.replaceChildren(h("p", { text, role: "status" }), ...(again ? [button(this.#say("chartRetry"), () => this.#stale())] : []));
    this.#note("");
  }

  #note(text) {
    this.foot.hidden = !text;
    setText(this.foot, text);
    if (text && text !== this.#standing) setText(this.live, text);
  }

  /** 인쇄할 수 있는지. 그림을 저장할 수 있는 사람만 인쇄한다. */
  get printable() {
    return !this.#destroyed && this.#maySave && Boolean(this.#data) && !this.#message && !this.#waiting;
  }

  /** 그린 내용. 견주어 바뀌었는지 안다. */
  get edition() {
    return JSON.stringify([this.#chart, this.#data, this.#titleNow()]);
  }

  /** 흰 종이에 맞춘 그림 `{ src, width, height }`. 화면의 어두운 테마를 따르지 않는다. */
  figure() {
    // 그림을 만들며 정한 색이 화면의 색을 바꾸지 않게 되돌린다.
    const [shades, painted] = [this.#shades, this.#painted];
    const { text, width, height } = this.#compose({ text: "#111111", muted: "#555555", line: "#bbbbbb", background: "#ffffff" });
    [this.#shades, this.#painted] = [shades, painted];
    return { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`, width, height };
  }

  #compose(paper = {}) {
    const { clientWidth, clientHeight } = this.#tabled ? this.area : this.plot;
    const width = Math.max(clientWidth, 480);
    const height = Math.max(clientHeight, 240);
    const look = { ...this.#look(), ...paper };
    // 색은 그림을 그릴 때 정해지므로 범례보다 먼저 그린다.
    const wide = width - COMPOSED;
    const drawing = this.#svg(wide, height, look);
    const items = this.#legendItems();
    const shown = this.#legendShown(items);
    return composeSvg({
      title: this.#titleNow(), subtitle: this.#chart.subtitle?.trim() || null, note: this.#standing || null, look, width, height,
      legend: shown ? items : [], draw: () => drawing,
    });
  }

  #svg(width, height, look) {
    const engine = this.#settings.engine.init(null, null, { renderer: SVG, ssr: true, width, height });
    try {
      engine.setOption(this.#engineOptions({ width, height, linked: new Set(), active: null, look }));
      return engine.renderToSVGString();
    } finally {
      engine.dispose();
    }
  }

  #openSave() {
    const run = (format) => () => this.saveImage(format, "user").catch(() => {});
    const formats = [["chartSavePng", "png"], ["chartSaveJpeg", "jpeg"], ["chartSaveSvg", SVG]].map(([key, format]) => ({ label: this.#say(key), icon: "download", run: run(format) }));
    // 보안 연결이 아니면 브라우저가 그림을 클립보드에 넣지 못하게 한다.
    const copies = this.mayCopy ? ["|", { label: this.#say("chartCopy"), icon: "copy", run: () => this.copyImage("user").catch(() => {}) }] : [];
    openMenu({ anchor: this.tool.save, label: this.#say("chartSave"), items: [...formats, ...copies], icons: this.#view.options.icons ?? {} });
  }

  /** 크게 보기, 더하고 옮기기. 자주 쓰지 않아 메뉴 하나에 모은다. */
  #openMore() {
    const say = this.#say;
    const board = this.#board;
    const { staged } = this;
    const beside = this.root.hasAttribute("data-beside");
    const stages = [["dialog", "maximize"], ["full", "maximize"], ["window", "open"]].filter(([mode]) => mode !== staged).map(([mode, shape]) => ({ label: say(`chartStage.${mode}`), icon: shape, run: () => this.expand(mode) }));
    const edits = this.#settings.panel && !staged ? [
      { label: say("chartCopyChart"), icon: "duplicate", disabled: board.list.length >= Math.min(this.#settings.charts, MAX_CHARTS), run: () => this.copy().focusFirst() },
      ...(board.mayMove(this, -1) || board.mayMove(this, 1) ? [[-1, beside ? "up" : "back"], [1, beside ? "down" : "next"]].map(([step, shape]) => ({ label: say(step < 0 ? "chartMoveBack" : "chartMoveAhead"), icon: shape, disabled: !board.mayMove(this, step), run: () => { if (board.move(this, step)) this.tool.more.focus({ preventScroll: true }); } })) : []),
      ...(this.from ? [{ label: say("chartRemove"), icon: "trash", danger: true, run: () => { this.destroy(); board.list.find((chart) => chart.isOpen)?.focusFirst(); } }] : []),
    ] : [];
    const closed = board.closed.map((chart) => ({ label: say("chartOpenClosed", { title: chart.name }), icon: "chart", run: () => { chart.open(); chart.focusFirst(); } }));
    openMenu({ anchor: this.tool.more, label: say("chartMore"), items: [...(staged ? [{ label: say("chartStageBack"), icon: "restore", run: () => this.collapse() }] : []), ...stages, "|", ...edits, "|", ...closed], icons: this.#view.options.icons ?? {} });
  }

  get name() {
    return this.#titleNow();
  }

  /** 그린 값의 가운데쯤. 기준선을 더할 때 처음 놓는 자리다. */
  get middle() {
    const values = (this.#data?.series.at(this.#chart.type === "scatter" ? -1 : 0)?.values ?? []).filter((value) => value !== null);
    if (values.length === 0) return 0;
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    return mean === 0 ? 0 : Number(mean.toPrecision(2));
  }

  // ── 클립보드 ─────────────────────────────────────────────────

  /** 브라우저가 그림을 복사하게 하고, 복사와 내보내기가 모두 허용되는지 */
  get mayCopy() {
    const page = this.#page;
    const copies = this.pivot ? this.#grid[CHART_PIVOT]?.()?.permissions.copy !== false : Boolean(this.#view?.permitted.copy) && !this.#view.access.blocks("copy");
    return copies && this.#maySave && page.isSecureContext && typeof page.ClipboardItem === "function" && Boolean(page.navigator.clipboard?.write);
  }

  /** 그림을 클립보드에 넣는다. 문서나 메신저에 바로 붙일 수 있다. */
  async copyImage(source = "api") {
    this.#check();
    const page = this.#page;
    if (!this.mayCopy) throw new OmgrError(this.#maySave && !(page.isSecureContext && typeof page.ClipboardItem === "function") ? "CHART_IMAGE_FAILED" : "ACCESS_DENIED");
    await this.#sent("chart.copy", "clipboard", source, async () => {
      const draw = async () => {
        const blob = await this.toImage("png");
        // 그리는 사이에 복사 권한만 잃을 수도 있다.
        if (!this.mayCopy) throw new OmgrError("ACCESS_DENIED");
        return blob;
      };
      // 누른 순간에 청해야 하므로 그림이 되기를 기다리지 않고 약속을 넘긴다.
      await page.navigator.clipboard.write([new page.ClipboardItem({ [IMAGES.png]: draw() })]).catch((error) => { throw error instanceof OmgrError ? error : new OmgrError("CHART_IMAGE_FAILED", null, { cause: error }); });
      return this.#say("chartCopied");
    });
  }

  /** 내보낸 일을 기록하고, 결과를 차트 아래에 알린다. */
  async #sent(action, scope, source, run) {
    const audit = this.pivot ? null : this.#view?.audit;
    try {
      const text = await run();
      audit?.record(action, "done", { source, scope });
      setText(this.live, text);
      this.#note(action === "chart.copy" ? text : this.#standing);
    } catch (error) {
      const code = codeOf(error);
      audit?.record(action, code === "ACCESS_DENIED" ? "denied" : "failed", { source, scope, code });
      this.#note(code === "ACCESS_DENIED" ? this.#say.error(code) : this.#say(action === "chart.copy" ? "chartCopyFailed" : "chartImageFailed"));
      this.#emit("error", { code, requestId: null });
      throw error;
    }
  }

  async saveImage(format = "png", source = "api") {
    await this.#sent("chart.save", format, source, async () => {
      const blob = await this.toImage(format);
      const name = `${this.#titleNow().replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "chart"}.${format === "jpeg" ? "jpg" : format}`;
      saveBlob(blob, name);
      return this.#say("chartImageDone", { name });
    });
  }

  #emit(name, detail) {
    for (const handler of [...this.#handlers.get(name)]) {
      try {
        handler(detail);
      } catch (error) {
        // 앱의 처리기가 던져도 차트는 이어서 그린다.
        this.#view?.handlerFailed?.(error);
      }
    }
  }
}
