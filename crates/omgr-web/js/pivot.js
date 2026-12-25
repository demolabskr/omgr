// <omgr-pivot> 요소. 구성을 바꾸면 핵심 로직이나 서버에 집계를 묻고 결과를 안쪽 표에 넣는다.
// 정렬, 복사, 고정과 내보내기는 안쪽 표(omgr-grid)가 한다.

import { createComponents } from "./components.js";
import { codeOf, isAccessCode, OmgrError } from "./core.js";
import { button, h, mark } from "./dom.js";
import { CHART, CHART_PIVOT } from "./link.js";
import { byText, wireCalendar } from "./group-text.js";
import { createTranslator, hasLocale, messagesOf } from "./messages.js";
import { dressLoading, hold } from "./veil.js";
import { appear, motionAllowed } from "./motion.js";
import { localize } from "./options.js";
import { readPivot, readPivotOptions, withCalculated } from "./options-pivot.js";
import { detailOptions, PivotDetail } from "./pivot-detail.js";
import { conditionOf, gridOf, isShut, NAME, planOf, rowKeyOf, spotInfo, spotText, TOTAL } from "./pivot-model.js";
import { PivotPanel } from "./pivot-panel.js";
import { formatValue } from "./region.js";
import { LocalSource } from "./sources.js";
import { ThemeLayer } from "./themes.js";
import { ViewList } from "./view-list.js";
import { ViewPanel } from "./view-panel.js";
import { LocalViewStore, withoutColors } from "./view-store.js";

const EVENTS = ["change", "detail", "view", "error"];
/** 별도 화면에서 돌아왔을 때 이어 볼 것을 두는 `history.state`의 이름 */
const KEPT = "omgrPivot";
const VERSION = 1;
const LISTED = 10_000;
/** 결과 표가 한 번에 그리는 묶음의 크기 */
const LINES = 100;
const FRAMES = 60;
const BLANK = { version: 2, search: "", filters: {}, sort: [], page: 1, pageSize: LINES, selection: { all: false, keys: [] } };

/** 앞서 본 결과와 같은지만 알면 되므로 값 대신 짧은 수를 남긴다. */
function digestOf({ rows, columns, cells }) {
  let sum = 0;
  for (const letter of JSON.stringify([rows, columns, cells])) sum = (sum * 31 + letter.codePointAt(0)) | 0;
  return sum;
}

/** 브라우저가 가진 원본 */
class LocalPivot {
  #source;

  constructor(options, { LocalTable }, failed) {
    this.#source = new LocalSource(options, LocalTable, (rows) => rows, failed);
  }

  pivot(request, context) {
    return this.#source.pivot(request, context);
  }

  rows(request) {
    return this.#source.pivotRows(request, { signal: new AbortController().signal });
  }

  setRows(rows) {
    this.#source.setRows(rows);
  }

  reload() {
    this.#source.invalidate();
  }

  dispose() {
    this.#source.dispose();
  }
}

class RemotePivot {
  #load;

  constructor(load) {
    this.#load = load;
  }

  async pivot(request, context) {
    const result = await this.#load(request, context);
    const lists = [result?.rows, result?.columns, result?.cells];
    const sound = lists.every(Array.isArray) && result.cells.length === result.rows.length && Number.isFinite(result.total)
      && [...result.rows, ...result.columns].every((heading) => Array.isArray(heading?.path));
    if (!sound) throw new OmgrError("RESPONSE_INVALID");
    return result;
  }

  reload() {}
  dispose() {}
}

export class OmgrPivotElement extends (globalThis.HTMLElement ?? class {}) {
  #settings = null;
  #kit = null;
  #options = null;
  #source = null;
  #state = null;
  #result = null;
  #shown = null;
  /** 서버가 알려 준 볼 수 있는 필드. 모르면 null이다. */
  #known = null;
  #grid = null;
  #making = null;
  /** 저장한 구성을 되돌릴 때마다 는다. 앞서 만들던 표는 버린다. */
  #age = 0;
  /** 원본을 여는 차례 */
  #opening = 0;
  #asking = null;
  #handlers = new Map();
  #panelOpen = false;
  /** 새로 만들 표에 줄 펼침과 정렬. 표가 있으면 그 표가 안다. */
  #open = null;
  #sort = [];
  #themes = null;
  #destroyed = false;
  #notice = "";
  #base = null;

  // 패널과 창이 쓰는 화면의 모양
  t = null;
  components = null;
  columnsByKey = new Map();
  cellContext = null;
  host = this;
  appear = appear;

  async configure(options, kit) {
    this.#settings = readPivotOptions(options);
    this.#kit = { ...kit, wasm: await kit.load() };
    const { base, local, loadPivot, pivot, panel, initial } = this.#settings;
    this.#translate();
    this.#source = local ? new LocalPivot(base, this.#kit.wasm, (error) => this.#failed(error)) : new RemotePivot(loadPivot);
    this.#state = pivot;
    this.components = createComponents(base.components, { icons: base.icons, failed: (error) => this.#failed(error) });
    this.#themes = new ThemeLayer(this);
    this.#panelOpen = panel === "open";
    this.#build();
    this.#restore(this.#returned() ?? initial);
    await this.#begin();
  }

  // ── 상태 ─────────────────────────────────────────────────────

  get options() {
    return this.#options;
  }

  get state() {
    return this.#state;
  }

  get calculated() {
    return this.#state.calculated;
  }

  /** 볼 수 있는 필드. 행마다 계산한 필드도 든다. */
  get columns() {
    const own = this.#options.columns.filter(({ key }) => this.#known === null || this.#known.has(key));
    return withCalculated(own, this.#state.calculated);
  }

  numberText(value) {
    return formatValue({ kind: "number", maximumFractionDigits: 10 }, value, this.#options) ?? String(value);
  }

  errorText(error) {
    return this.t.error(codeOf(error));
  }

  getState() {
    return { version: VERSION, ...structuredClone(this.#state), open: this.#deep ? this.#grid?.treeState() ?? this.#open : null, sort: this.#grid?.getState()?.sort ?? this.#sort };
  }

  /** 저장한 구성을 되돌린다. 지금 쓸 수 없는 것은 빼고 알린다. */
  setState(state) {
    if (!this.#restore(state)) throw new OmgrError("OPTION_INVALID", "state");
    return this.#calculate("api");
  }

  #restore(state) {
    if (typeof state !== "object" || state === null || state.version !== VERSION) return false;
    const lost = [];
    this.#state = readPivot(state, this.#visible, "state", lost);
    this.#open = state.open ?? null;
    this.#sort = Array.isArray(state.sort) ? state.sort.filter((item) => typeof item?.key === "string" && ["asc", "desc"].includes(item.direction)) : [];
    // 펼침은 표를 만들 때만 줄 수 있다.
    this.#dropGrid();
    this.#sync();
    this.#tellLost(lost);
    return true;
  }

  #dropGrid() {
    this.#age += 1;
    this.#making = null;
    this.#grid?.destroy();
    this.#grid = null;
  }

  get #visible() {
    return this.#settings.base.columns.filter(({ key }) => this.#known === null || this.#known.has(key));
  }

  #tellLost(lost) {
    if (lost.length === 0) return;
    const names = [...new Set(lost)].map((key) => this.#options.columns.find((column) => column.key === key)?.title ?? key).filter(Boolean);
    this.#say(this.t("pivotLost", { names: names.join(", ") }));
  }

  /** 구성을 바꾸고 다시 계산한다. */
  change(state, source = "user") {
    const before = JSON.stringify(this.#state);
    this.#state = readPivot(state, this.#visible, "pivot");
    if (JSON.stringify(this.#state) === before) return Promise.resolve();
    this.#sync();
    this.#notice = "";
    this.#emit("change", { source, state: this.getState() });
    return this.#calculate(source);
  }

  setPivot(pivot) {
    return this.change({ ...this.#state, ...pivot }, "api");
  }

  swap(source = "api") {
    const { rows, columns } = this.#state;
    return this.change({ ...this.#state, rows: columns, columns: rows }, source);
  }

  reset(source = "api") {
    return this.change(this.#settings.pivot, source);
  }

  setRows(rows) {
    if (!this.#settings.local || !Array.isArray(rows)) throw new OmgrError("OPTION_INVALID", "rows");
    this.#source.setRows([...rows]);
    return this.#calculate("api");
  }

  refresh() {
    this.#source.reload();
    return this.#calculate("api");
  }

  setLocale(locale) {
    this.#settings.base.locale = locale;
    this.#settings.shared.locale = locale;
    this.#translate();
    this.#sync();
    this.#build();
    this.#grid?.setLocale(locale);
    this.#show();
  }

  setTheme(theme) {
    this.#settings.shared.theme = theme;
    this.#themes.set(theme);
    this.#grid?.setTheme(theme);
  }

  on(name, handler) {
    if (!EVENTS.includes(name) || typeof handler !== "function") throw new OmgrError("OPTION_INVALID", `on.${String(name)}`);
    if (!this.#handlers.has(name)) this.#handlers.set(name, new Set());
    this.#handlers.get(name).add(handler);
    return () => this.#handlers.get(name).delete(handler);
  }

  #emit(name, detail) {
    for (const handler of this.#handlers.get(name) ?? []) {
      try {
        handler(detail);
      } catch (error) {
        this.#failed(error);
      }
    }
  }

  #failed(error) {
    console.error(error);
    if (this.#handlers.get("error")?.size) for (const handler of this.#handlers.get("error")) handler({ code: codeOf(error, "HANDLER_FAILED"), requestId: error?.requestId ?? null });
  }

  /** 피벗 없이 한 자리의 원본만 표로 만든다. 요소는 화면에 넣지 않는다. */
  async openAlone(container, options, { state, spot }, kit) {
    const settings = readPivotOptions(options);
    this.#settings = settings;
    if (!settings.permissions.detail || settings.detail === null) throw new OmgrError("ACCESS_DENIED");
    this.#translate();
    this.#state = readPivot(state, settings.base.columns, "state");
    this.#sync();
    this.#source = settings.local ? new LocalPivot(settings.base, await kit.load(), (error) => this.#failed(error)) : null;
    const label = this.t("pivotDetailTitle", { spot: spotText(this.#state, spot, this) });
    const made = await detailOptions({ settings, source: this.#source, label }, { ...this.#request().request, spot });
    return kit.createGrid(container, made);
  }

  destroy() {
    this.#destroyed = true;
    this[CHART]?.drop();
    this.#asking?.abort();
    this.detail?.close();
    this.panel?.dispose();
    this.list?.dispose();
    this.#grid?.destroy();
    this.#source?.dispose();
    this.#themes?.dispose?.();
    this.remove();
  }

  // ── 화면 ─────────────────────────────────────────────────────

  #translate() {
    const { base } = this.#settings;
    this.#options = localize(base);
    this.t = createTranslator(this.#options.messages, this.#options.locale);
    this.cellContext = {
      t: this.t, locale: this.#options.locale, region: this.#options.region, appear, failed: (error) => this.#failed(error),
      format: (column, value, row) => (typeof column.format === "object" ? formatValue(column.format, value, this.#options) ?? String(value ?? "") : column.format(value, row)),
    };
  }

  /** 이름을 찾는 표를 지금 구성에 맞춘다. */
  #sync() {
    this.columnsByKey = new Map(this.columns.map((column) => [column.key, column]));
  }

  #build() {
    const { t } = this;
    const { base, permissions } = this.#settings;
    this.#sync();
    this.classList.add("omgr-root", "omgr-pivot");
    this.lang = this.#options.locale;
    this.dataset.motion = base.motion;
    dressLoading(this, base.loading);
    this.dataset.density = typeof base.density === "string" ? base.density : "";
    this.#themes.set(base.theme);
    this.panel?.dispose();
    this.panel = new PivotPanel(this);
    this.panel.element.hidden = !this.#panelOpen;
    this.place = h("div", { className: "omgr-pivot-place" }, ...(this.#grid ? [this.#grid] : []));
    this.message = h("div", { className: "omgr-pivot-message", hidden: "" });
    this.note = h("p", { className: "omgr-pivot-note", role: "status" });
    this.detail ??= new PivotDetail(this, (place, options) => this.#kit.createGrid(place, options));
    this.board = h("div", { className: "omgr-pivot-board" }, h("div", { className: "omgr-pivot-body omgr-wait-inside" }, this.message, this.place), this.panel.element);
    this.viewsBox = this.#buildViews(permissions);
    this.main = h("div", { className: "omgr-pivot-main" }, this.note, ...(this.viewsBox ? [h("div", { className: "omgr-settings-place" }, this.viewsBox)] : []), this.board);
    this.setAttribute("role", "region");
    this.setAttribute("aria-label", this.#options.label === this.#options.messages.label ? t("pivot") : this.#options.label);
    this.replaceChildren(this.main, this.detail.element);
    this.#render();
    this[CHART]?.mount(this);
  }

  #say(text) {
    this.#notice = text;
    this.#render();
  }

  #render() {
    const { t } = this;
    this.panel.render();
    const { filters } = this.#state;
    const narrowed = filters.filter(({ values, from, to }) => values !== null || from !== null || to !== null).map((item) => this.panel.filterText(item));
    const parts = [
      this.#result && t("pivotSummary", { count: this.#result.total }),
      narrowed.length > 0 && t("pivotNarrow", { filters: narrowed.join(", ") }), this.#notice,
    ].filter(Boolean);
    this.note.replaceChildren(...parts.map((text) => h("span", { text })));
    this.#renderViews();
  }

  togglePanel(open = !this.#panelOpen) {
    this.#panelOpen = open;
    this.panel.element.hidden = !open;
    if (!open) return;
    appear(this.panel.element);
    this.panel.element.querySelector("button")?.focus({ preventScroll: true });
  }

  /** 원본을 같은 자리에 보이는 동안 피벗을 가린다. 없애지 않으므로 돌아오면 그대로다. */
  cover(on) {
    this.main.hidden = on;
  }

  // ── 차트 ─────────────────────────────────────────────────────

  /** 차트가 그릴 결과와 고른 자리. 차트를 붙이지 않으면 부르지 않는다. */
  [CHART_PIVOT]() {
    return {
      state: this.#state, result: this.#result?.exceeded ? null : this.#result, shown: this.#shown?.shown, spots: this.#shown?.spots, grid: this.#grid,
      message: this.message.hidden ? null : this.message.querySelector("p")?.textContent ?? null, stage: this.board, permissions: this.#settings.permissions,
      spot: () => {
        const cells = this.#grid?.getCells();
        return cells?.count === 1 ? this.#spotAt(cells.key, cells.column) : null;
      },
      mark: (items) => {
        this.#marked = items;
        this.#paintMarks();
      },
    };
  }

  /** 차트에서 고른 자리. 표에는 조건을 걸지 않고 그 행과 셀에 표시만 한다. */
  #marked = [];

  #paintMarks() {
    const rows = this.#marked.filter(({ column }) => column === null).map(({ row }) => rowKeyOf(row));
    const cells = this.#marked.filter(({ column }) => column !== null).map(({ row, column }) => JSON.stringify([row, column]));
    for (const line of this.place.querySelectorAll("tbody tr[data-key]")) {
      const { key } = line.dataset;
      mark(line, "data-charted", rows.includes(key));
      for (const cell of line.querySelectorAll("td[data-focus]")) {
        const spot = cells.length > 0 ? this.#spotAt(key, cell.dataset.focus.slice(`cell:${key}:`.length)) : null;
        mark(cell, "data-charted", spot !== null && cells.includes(JSON.stringify([spot.row, spot.column])));
      }
    }
  }

  /** 차트를 붙이거나 떼거나 여닫았다. */
  chartChanged() {
    this.#renderViews();
    const open = this[CHART]?.isOpen ?? null;
    if (open === this.#charted) return;
    this.#charted = open;
    if (this.#result && this.message.hidden) this.#show().catch((error) => this.#failed(error));
  }

  focusCommand() {
    this.place.querySelector('[data-command="pivotChart"]')?.focus();
  }

  #charted = null;

  // ── 계산 ─────────────────────────────────────────────────────

  #request(state = this.#state) {
    const { base, calendar, limits } = this.#settings;
    const { plan, ...rest } = planOf(state, { calendar: wireCalendar(calendar, base.region), limits });
    return { request: { query: { search: "", filters: {}, condition: conditionOf(state.filters, this.#settings.base.columns), sort: base.defaultSort ?? [] }, plan }, rest };
  }

  async #begin() {
    const { list } = this;
    if (list && !this.#returned() && !this.#settings.initial) {
      await list.loadLatest().then(() => (list.defaultId === null ? null : this.#apply(list.defaultId, "api")), () => {});
    }
    if (this.#result === null) await this.#calculate("api");
    const kept = this.#returned();
    if (!kept) return;
    this.#forgetReturn();
    if (kept.cell) await this.#focusAt(...kept.cell);
    if (this.#result && kept.digest !== digestOf(this.#result)) this.#say(this.t("pivotChanged"));
  }

  /** 답이 틀렸으면 그 까닭을 돌려준다. 계산 필드의 식을 적용하기 전에 본다. */
  async test(state) {
    try {
      await this.#source.pivot(this.#request(readPivot(state, this.#visible)).request, { signal: new AbortController().signal });
      return null;
    } catch (error) {
      const code = codeOf(error);
      return ["QUERY_INVALID", "OPTION_INVALID"].includes(code) ? this.t("pivotExprWrong") : this.t.error(code);
    }
  }

  /** 필터에서 고를 값. 다른 필터에 맞는 것만 센다. */
  async listValues(key, signal) {
    const state = { ...this.#state, rows: [{ key, unit: null, steps: null, direction: "asc", order: [] }], columns: [], values: [], calculated: [], filters: this.#state.filters.filter((other) => other.key !== key) };
    const { request } = this.#request(state);
    request.plan.limits = { ...request.plan.limits, rows: LISTED };
    const result = await this.#source.pivot(request, { signal });
    return result.rows.filter(({ path }) => path.length === 1).map(({ path }, at) => ({ value: path[0], count: Number(result.cells[at][0]?.[0] ?? 0) }));
  }

  async #calculate(source, { quiet = false } = {}) {
    this.#asking?.abort();
    const asking = new AbortController();
    this.#asking = asking;
    const { signal } = asking;
    if (isShut(this.#state.filters)) {
      this.#result = null;
      this.#tellMessage(this.t("pivotNone"));
      return;
    }
    const before = this.#result && digestOf(this.#result);
    this.board.setAttribute("aria-busy", "true");
    this.board.firstChild.toggleAttribute("data-first", !this.#result);
    try {
      const { request, rest } = this.#request();
      const result = await this.#source.pivot(request, { signal });
      if (signal.aborted || result === null || this.#destroyed) return;
      if (this.#learn(result.fields)) {
        await this.#calculate(source);
        return;
      }
      this.#result = result;
      this.#shown = rest;
      await this.#show();
      if (quiet && before !== digestOf(result)) this.#say(this.t("pivotChanged"));
      else if (source === "user") this.#say([...this.#state.rows, ...this.#state.columns].length > 0 ? this.t("pivotDone", { path: [...this.#state.rows, ...this.#state.columns].map((by) => byText(by, this)).join(" › ") }) : "");
    } catch (error) {
      if (signal.aborted || this.#destroyed) return;
      // 볼 수 없는 필드를 쓴 구성이면 서버가 볼 수 있는 필드를 함께 알린다.
      if (codeOf(error) === "QUERY_INVALID" && Array.isArray(error?.columns) && this.#learn(error.columns)) {
        await this.#calculate(source);
        return;
      }
      this.#refuse(error);
    } finally {
      if (this.#asking === asking) this.board.removeAttribute("aria-busy");
    }
  }

  /** 볼 수 있는 필드를 기억한다. 지금 구성에서 뺄 것이 있었으면 true다. */
  #learn(fields) {
    if (!Array.isArray(fields)) return false;
    this.#known = new Set(fields);
    const before = JSON.stringify(this.#state);
    const lost = [];
    this.#state = readPivot(this.#state, this.#visible, "pivot", lost);
    this.#sync();
    this.#tellLost(lost);
    return JSON.stringify(this.#state) !== before;
  }

  #refuse(error) {
    const code = codeOf(error);
    this.#result = null;
    this.#view = null;
    // 권한을 잃으면 앞서 받은 집계와 원본도 남기지 않는다.
    this.#opening += 1;
    this.detail.close();
    if (isAccessCode(code) || code === "SESSION_EXPIRED") {
      this.list?.clear();
      this.#dropGrid();
    }
    this.#tellMessage(code === "QUERY_INVALID" ? this.t("pivotUnread") : this.errorText(error), !isAccessCode(code) && code !== "QUERY_INVALID");
    this.#emit("error", { code, requestId: error?.requestId ?? null });
  }

  #tellMessage(text, again = false) {
    this.message.hidden = false;
    this.place.hidden = true;
    this.message.replaceChildren(h("p", { text }), ...(again ? [button(this.t("retry"), () => this.refresh())] : []), ...(this.#panelOpen ? [] : [button(this.t("pivotPanel"), () => this.togglePanel(true))]));
    this.#render();
    this[CHART]?.changed();
  }

  async #show() {
    if (!this.#result) return;
    const { rows, columns, values } = this.#state;
    const { exceeded } = this.#result;
    if (exceeded) {
      this.#tellMessage(this.t("pivotTooBig", { ...this.#settings.limits }));
      return;
    }
    if (rows.length + columns.length + values.length === 0) {
      this.#tellMessage(this.t("pivotNothing"));
      return;
    }
    if (this.#result.total === 0) {
      this.#tellMessage(this.t("pivotNone"));
      return;
    }
    const view = gridOf(this.#state, this.#result, this.#shown, this);
    this.#view = view;
    this.message.hidden = true;
    this.place.hidden = false;
    const options = this.#gridOptions(this.#view);
    if (this.#grid) await this.#grid.setOptions(options);
    else {
      if (this.#making === null) {
        this.#made = view;
        this.#making = this.#kit.createGrid(this.place, { ...options, initialState: { ...BLANK, sort: this.#sort.filter(({ key }) => options.columns.some((column) => column.key === key)), ...(this.#deep && this.#open ? { tree: this.#open } : {}) } });
      }
      const making = this.#making;
      const made = this.#made;
      const age = this.#age;
      let grid;
      try {
        grid = await making;
      } finally {
        if (this.#making === making) this.#making = null;
      }
      if (this.#destroyed || age !== this.#age) {
        grid.destroy();
        return;
      }
      this.#grid = grid;
      // 만드는 사이에 구성이 바뀌었으면 그것으로 다시 맞춘다.
      if (this.#view !== made) {
        await this.#show();
        return;
      }
    }
    this.place.toggleAttribute("data-detail", this.mayOpen);
    if (this.#marked.length > 0) this.#paintMarks();
    this.#render();
    this[CHART]?.changed();
  }

  #view = null;
  /** 만들고 있는 표에 넣은 결과 */
  #made = null;
  /** 안쪽 표가 접고 펼치는 표인지 */
  #deep = false;

  #gridOptions({ columns, columnGroups, rows }) {
    const { t } = this;
    const { shared, given, height, permissions, detail } = this.#settings;
    const { totals } = this.#state;
    const deep = this.#state.rows.length > 1;
    this.#deep = deep;
    const mayOpen = this.mayOpen;
    const total = rows.some(({ key }) => key === TOTAL) && this.#state.rows.length > 0;
    return {
      ...shared, columns, columnGroups, rows, rowKey: "key", label: this.getAttribute("aria-label"),
      tree: deep ? { parent: "parent", expanded: true, sort: "siblings", counts: false } : null,
      paging: "all", pageSize: LINES, height, rowClick: "none", checkboxes: false,
      permissions: { search: false, filter: false, select: false, copy: permissions.copy, export: permissions.export, print: permissions.print },
      pinnedRows: total && totals.rows ? { bottom: [TOTAL], required: [TOTAL] } : {},
      exporting: { fileName: this.getAttribute("aria-label"), ...given.exporting },
      ...(given.printing ? { printing: { title: this.getAttribute("aria-label"), ...(given.printing === true ? {} : given.printing) } } : {}),
      commands: {
        pivotPanel: { label: t("pivotPanel"), icon: "panel", readonly: true, run: () => this.togglePanel() },
        pivotSwap: { label: t("pivotSwap"), icon: "swap", readonly: true, run: () => this.swap("user") },
        pivotReset: { label: t("pivotReset"), icon: "reset", readonly: true, run: () => this.reset("user") },
        ...(this.viewsBox ? { pivotViews: { label: t("views"), icon: "bookmark", readonly: true, run: () => this.toggleViews() } } : {}),
        ...(this[CHART] ? { pivotChart: { label: t(this[CHART].isOpen ? "pivotChartHide" : "pivotChartShow"), icon: "chart", readonly: true, run: () => this[CHART]?.toggle() } } : {}),
        pivotDetail: { label: t("pivotDetail"), icon: "open", readonly: true, enabled: ({ key, column }) => mayOpen && this.#spotAt(key, column) !== null, run: ({ key, column }) => this.#openSpot(key, column) },
      },
      toolbar: { items: [...(given.panel === false ? [] : ["pivotPanel", "pivotSwap", "pivotReset"]), ...(this.viewsBox ? ["pivotViews"] : []), ...(this[CHART] ? ["pivotChart"] : []), ...(deep ? ["expandAll", "collapseAll"] : []), "settings", "export", ...(given.printing ? ["print"] : [])], show: "text" },
      contextMenu: ({ area, defaults }) => (area === "cell" && detail ? ["pivotDetail", "|", ...defaults] : defaults),
    };
  }

  // ── 원본 보기 ────────────────────────────────────────────────

  /** 집계를 볼 수 있어도 원본은 못 볼 수 있다. */
  get mayOpen() {
    const { detail, permissions } = this.#settings;
    return detail !== null && permissions.detail && this.#result?.detail !== false;
  }

  #spotAt(key, column) {
    return key === null || column === null || column === NAME ? null : this.#view?.spotOf(key, column) ?? null;
  }

  /** 누른 셀의 자리. 셀을 고르는 끌기나 메뉴 단추는 아니다. */
  #placeOf(target) {
    const cell = target.closest?.("td");
    if (!cell || !this.place.contains(cell) || target.closest("button, a, input")) return null;
    const { key } = cell.closest("tr").dataset;
    const column = cell.dataset.focus?.slice(`cell:${key}:`.length);
    return key !== undefined && column ? [key, column] : null;
  }

  connectedCallback() {
    this.addEventListener("click", this.#onClick);
    this.addEventListener("keydown", this.#onKey, true);
  }

  disconnectedCallback() {
    this.removeEventListener("click", this.#onClick);
    this.removeEventListener("keydown", this.#onKey, true);
  }

  #onClick = (event) => {
    const place = this.#placeOf(event.target);
    if (!place || event.shiftKey || event.detail > 1 || !document.getSelection()?.isCollapsed) return;
    // 끌어서 여러 셀을 고르는 중이면 열지 않는다.
    if (this.#grid?.getCells()?.count > 1) return;
    this.#openSpot(...place, { newTab: event.ctrlKey || event.metaKey });
  };

  #onKey = (event) => {
    if (event.key !== "Enter" || event.repeat || event.shiftKey || event.altKey) return;
    const place = event.target.matches?.("td") ? this.#placeOf(event.target) : null;
    if (!place || !this.#spotAt(...place)) return;
    event.preventDefault();
    event.stopPropagation();
    this.#openSpot(...place, { newTab: event.ctrlKey || event.metaKey });
  };

  async #openSpot(key, column, { newTab = false } = {}) {
    const spot = this.#spotAt(key, column);
    if (!spot || this.#settings.detail === null) return;
    // 이벤트로도 자리를 알리지 않는다. 앱이 그것으로 원본을 부를 수 있다.
    if (!this.mayOpen) {
      this.#say(this.t("pivotDetailDenied"));
      return;
    }
    const { open, href } = this.#settings.detail;
    const place = { row: spot.row, column: spot.column };
    const info = { ...spotInfo(this.#state, spot, this), spot: place, state: this.getState() };
    const title = this.t("pivotDetailTitle", { spot: spotText(this.#state, spot, this) });
    this.#emit("detail", { source: "user", ...info });
    if (open === "event") return;
    if (open === "page") {
      const url = href(info);
      if (newTab) globalThis.open(url, "_blank", "noopener");
      else {
        this.#keepReturn(key, column);
        globalThis.location.assign(url);
      }
      return;
    }
    const turn = (this.#opening += 1);
    try {
      const options = await detailOptions({ settings: this.#settings, source: this.#source, label: title }, { ...this.#request().request, spot: place });
      // 준비하는 사이에 권한을 잃었거나 다른 자리를 열었다.
      if (turn !== this.#opening || this.#destroyed) return;
      await this.detail.open(open, title, options);
    } catch (error) {
      if (!this.#destroyed && turn === this.#opening) {
        this.detail.close();
        this.#say(this.errorText(error));
        this.#emit("error", { code: codeOf(error), requestId: error?.requestId ?? null });
      }
    }
  }

  /** 원본을 보는 사이에 자료나 권한이 바뀌었을 수 있다. */
  detailClosed() {
    if (!this.#destroyed && !this.#settings.local && this.#result) this.#calculate("api", { quiet: true });
  }

  /** 그 셀이 그려질 때까지 잠시 기다린다. 자료가 바뀌어 없으면 그만둔다. */
  async #focusAt(key, column) {
    for (let turn = 0; turn < FRAMES && this.#grid; turn += 1) {
      const cell = this.#grid.querySelector(`td[data-focus="${CSS.escape(`cell:${key}:${column}`)}"]`);
      if (cell) {
        cell.focus();
        return;
      }
      this.#grid.scrollToKey(key);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }

  #returnKey = () => this.getAttribute("aria-label") ?? "";

  #returned() {
    const kept = globalThis.history?.state?.[KEPT];
    return kept && kept.id === this.#returnKey() ? kept.state : null;
  }

  #keepReturn(key, column) {
    const cell = [key, column];
    const { state } = globalThis.history;
    globalThis.history.replaceState({ ...state, [KEPT]: { id: this.#returnKey(), state: { ...this.getState(), digest: digestOf(this.#result), ...(cell ? { cell } : {}) } } }, "");
  }

  #forgetReturn() {
    const { [KEPT]: _, ...rest } = globalThis.history.state ?? {};
    globalThis.history.replaceState(rest, "");
  }

  // ── 보기 ─────────────────────────────────────────────────────

  #buildViews(permissions) {
    const { views, base } = this.#settings;
    if (!views) return null;
    this.list ??= new ViewList({
      // 같은 메뉴의 표와 모양이 다른 보기이므로 이름을 나눈다.
      store: views.store === "local" ? new LocalViewStore({ user: base.storage.user, menu: `${base.storage.menu}:pivot` }) : views.store, scopes: views.scopes,
      changed: () => this.#renderViews(), share: () => permissions.share,
      failed: (error) => this.#emit("error", { code: codeOf(error), requestId: error?.requestId ?? null }),
    });
    this.viewPanel?.dispose();
    this.viewPanel = new ViewPanel(this.list, {
      t: this.t, groups: this.#options.views?.groups ?? [],
      apply: (id) => this.#apply(id, "user"),
      saveAs: (input) => this.#save(() => this.list.saveAs(input, this.#settingsFor(input.scope ?? "private")), "save"),
      overwrite: (id, more) => this.#save(() => this.list.overwrite(id, this.#settingsFor(this.list.find(id)?.scope), more), "save"),
      resets: { all: () => { this.list.currentId = null; this.reset("user"); } },
    });
    const close = button("×", () => this.toggleViews(false), "omgr-settings-close");
    close.setAttribute("aria-label", this.t("panelClose"));
    return h("div", { className: "omgr-settings omgr-views-box", role: "dialog", "aria-label": this.t("views"), hidden: "", tabindex: "-1", on: { keydown: (event) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      this.toggleViews(false);
    } } }, h("div", { className: "omgr-settings-head" }, h("h2", { className: "omgr-settings-name", text: this.t("views") }), close), this.viewPanel.element);
  }

  /** 결과의 행과 값은 담지 않는다. 함께 쓰는 보기에는 접은 묶음의 이름도 뺀다. */
  #settingsFor(scope) {
    const state = this.getState();
    if (scope !== "private" && state.open) state.open = { depth: state.open.depth, except: [] };
    const chart = this[CHART]?.state;
    // 계열의 색은 자료의 값으로 이름 붙여 저장한다. 볼 수 없는 사람에게 그 값이 드러난다.
    return { version: VERSION, pivot: state, ...(chart ? { chart: scope === "private" ? chart : withoutColors(chart) } : {}) };
  }

  toggleViews(open = this.viewsBox.hidden) {
    this.viewsBox.hidden = !open;
    if (!open) {
      this.place.querySelector('[data-command="pivotViews"]')?.focus();
      return;
    }
    if (motionAllowed(this.viewsBox)) appear(this.viewsBox);
    this.#renderViews();
    this.list.load().catch(() => {});
    this.viewsBox.focus();
  }

  #renderViews() {
    if (!this.viewPanel || this.viewsBox?.hidden !== false) return;
    this.viewPanel.render({ dirty: this.list.currentId !== null && this.#base !== null && this.#base !== this.#sign() });
  }

  #sign() {
    return JSON.stringify([this.#state, this[CHART]?.state]);
  }

  async #save(run) {
    const sign = this.#sign();
    const saved = await run();
    if (saved && this.list.currentId === saved.id) this.#base = sign;
    if (saved) this.#emit("view", { source: "user", kind: "save", id: saved.id });
    this.#renderViews();
    return saved;
  }

  async #apply(id, source) {
    let used = false;
    const found = await this.list.read(id, ({ settings }) => {
      used = this.#restore(settings.pivot);
      if (used && settings.chart) this[CHART]?.restore(settings.chart);
    });
    if (!found) return false;
    if (!used) {
      this.#say(this.t("pivotUnread"));
      return false;
    }
    this.#base = this.#sign();
    await this.#calculate(source);
    this.#emit("view", { source, kind: "apply", id });
    return true;
  }
}

if (globalThis.customElements && !customElements.get("omgr-pivot")) customElements.define("omgr-pivot", OmgrPivotElement);

export async function openPivot(container, options, kit) {
  const element = new OmgrPivotElement();
  container.append(element);
  // 엔진을 내려받는 동안에도 자리가 비어 보이지 않게 한다. 피벗을 만들면 걷힌다.
  const release = hold(element, messagesOf(hasLocale(options?.locale) ? options.locale : "ko")["status.loading"], options?.loading);
  try {
    await element.configure(options, kit);
  } catch (error) {
    element.remove();
    throw error;
  } finally {
    release();
  }
  return element;
}

/** 별도 화면에서 피벗의 한 자리에 든 원본만 보인다. */
export function openPivotDetail(container, options, asked, kit) {
  return new OmgrPivotElement().openAlone(container, options, asked, kit);
}
