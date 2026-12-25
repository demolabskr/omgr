// <omgr-grid> 요소. 붙고 떨어지는 때를 관리하고 공개 메서드를 화면에 전달한다.

import { CARD_MODES } from "./cards.js";
import { createColumns } from "./column-layer.js";
import { Core, OmgrError } from "./core.js";
import { Events, PROBE } from "./events.js";
import { readDensity, readLocale, readMessages, readOptions, readPermissions, readRules, readSort, readTheme } from "./options.js";
import { arrangeScreen, readLayout, readSplit } from "./options-screen.js";
import { GridLink, LINK } from "./formula-links.js";
import { JOBS } from "./job-center.js";
import { SHEET } from "./sheet-maker.js";
import { CHART, LINKED, VIEW } from "./link.js";
import { readRegion } from "./region.js";
import { PLACES } from "./move-model.js";
import { SUBTOTALS } from "./options-group.js";
import { readChanges } from "./options-editing.js";
import { compile, Plugins } from "./plugins.js";
import { withFunctions } from "./registry.js";
import { carryState, mergeOptions, settleState } from "./renew.js";
import { KEEP, openDetailGrid } from "./detail-grid.js";
import { GridView } from "./view.js";

let configure;
/** 마크업만으로 만든 표의 옵션을 읽는 함수. 진입점이 넣는다. */
let declare = null;

function requireText(value) {
  if (typeof value !== "string") throw new OmgrError("QUERY_INVALID");
  return value;
}

function requireKeys(keys) {
  if (!Array.isArray(keys)) throw new OmgrError("OPTION_INVALID", "keys");
  return [...new Set(keys.map(requireText))];
}

function requireSide(side, sides) {
  if (!sides.includes(side)) throw new OmgrError("OPTION_INVALID", "side");
  return side;
}

/** 기본 정렬, 복귀 상태나 열 묶음의 오류를 표를 붙이거나 갈기 전에 알 수 있도록 한 번 만들어 본다. */
function verify({ GridCore, ColumnCore }, options) {
  new Core(GridCore, options).free();
  createColumns(ColumnCore, options).free();
}

const API = { source: "api" };

/**
 * 떼어 둔 동안 다시 붙일 때 쓰려고 보관하던 편집, 이력과 작업을 버린다. 엔진의 메모리는 스스로 비워지지 않는다.
 * 표를 없애거나, 권한을 잃거나, 그 기능을 껐을 때 부른다.
 */
function releaseKept(options, { edits = true, jobs = true } = {}) {
  if (edits) {
    options.unsaved?.history?.core.free();
    options.unsaved?.core.free();
    options.unsaved = null;
    options.landed = null;
  }
  if (jobs) {
    options.jobState?.board.free();
    options.jobState = null;
  }
}

// 브라우저가 아닌 곳에서도 모듈을 읽을 수는 있게 한다.
export class OmgrGridElement extends (globalThis.HTMLElement ?? class {}) {
  #options = null;
  #wasm = null;
  #view = null;
  #waiting = false;
  #declaring = false;
  #events = new Events((error) => this.#view?.handlerFailed(error));

  /** 앱이 준 옵션. 자료의 원문은 남기지 않는다. */
  #given = {};
  #plugins = null;
  /** `setLayout()`으로 바꾼 구성 */
  #layout = null;
  #destroyed = false;

  static {
    configure = async (element, options, load) => {
      const plugins = element.#connect(options);
      try {
        // 플러그인이 없으면 엔진을 받기 전에 잘못된 옵션을 알린다.
        if (options?.plugins !== undefined && options.plugins !== null) await plugins.start(options.plugins);
        const checked = element.#compile(options);
        const wasm = await load();
        verify(wasm, checked);
        element.#options = checked;
        element.#wasm = wasm;
      } catch (error) {
        plugins.close();
        element.#events.clear();
        throw error;
      }
      if (element.isConnected) element.connectedCallback();
    };
  }

  #connect(options) {
    const { rows: _, plugins: __, ...given } = options ?? {};
    this.#given = given;
    this.#plugins = new Plugins({
      grid: this,
      on: (name, handler) => this.on(name, handler),
      renew: () => this.#renew({}),
      failed: (error, id) => this.#pluginFailed(error, id),
      uses: () => this.#given,
    });
    return this.#plugins;
  }

  /** 켠 플러그인이 더한 것으로 이름을 풀어 옵션을 읽는다. */
  #compile(options) {
    if (typeof options !== "object" || options === null) return readOptions(options);
    const { options: next, functions, added } = compile(options, this.#plugins.active, this.#plugins.known);
    return withFunctions(functions, () => readOptions(next, added));
  }

  #pluginFailed(error, id) {
    // 만드는 중이면 앱이 구독할 수 있을 때까지 미룬다.
    if (!this.#view) this.#failures.push(id);
    else this.#view.report("PLUGIN_FAILED", null, { plugin: id });
  }

  /** 표를 만들기 전에 실패한 플러그인 */
  #failures = [];

  static useDeclaration(read) {
    declare = read;
  }

  connectedCallback() {
    if (!this.#options) {
      if (declare && !this.#declaring) {
        this.#declaring = true;
        declare(this).finally(() => { this.#declaring = false; });
      }
      return;
    }
    if (this.#view && this[KEEP]) {
      this[KEEP].returned();
      return;
    }
    // 같은 틱에서 여러 번 옮겨도 마지막 위치에서 한 번만 시작한다.
    this.#waiting = true;
    queueMicrotask(() => this.#start());
  }

  disconnectedCallback() {
    this.#waiting = false;
    if (this.#view && this[KEEP]) return;
    this.#close();
  }

  /** 화면을 치운다. 떼어 둔 표는 연결이 끊겼다는 알림이 다시 오지 않으므로 없앨 때도 부른다. */
  #close() {
    this.#view?.dispose();
    this.#view = null;
  }

  #start() {
    if (!this.#waiting) return;
    this.#waiting = false;
    // 첫 상태 이벤트에서 표를 떼어도 정리할 수 있도록 화면을 등록한 뒤에 조회를 시작한다.
    this.#view = new GridView(this, this.#options, this.#wasm, this.#events);
    this.#view.openDetailGrid = this.#openDetailGrid;
    this.#view.start();
    this.#tellFailures();
  }

  /** 행 아래에 펼칠 표. 엔진은 이 표가 받은 것을 함께 쓴다. */
  #openDetailGrid = (request, context) => openDetailGrid(this.#view, request, context, async (options) => {
    const grid = new OmgrGridElement();
    await configure(grid, options, async () => this.#wasm);
    return { grid, isDirty: () => (grid.#view?.edits?.rows.length ?? 0) > 0 };
  });

  /** 펼친 행의 상세 그리드. 펼치지 않았거나 아직 만드는 중이면 null이다. */
  getDetailGrid(key) {
    return this.#live()?.rows.detailOf(requireText(key)) ?? null;
  }

  #tellFailures() {
    if (this.#failures.length === 0) return;
    // `createGrid`를 기다린 앱이 `on("error")`를 건 뒤에 알린다.
    setTimeout(() => {
      if (this.#view) for (const id of this.#failures.splice(0)) this.#view.report("PLUGIN_FAILED", null, { plugin: id });
    });
  }

  /**
   * 바꾼 옵션으로 표를 다시 세운다. 조건, 선택, 배치, 보던 자리와 저장하지 않은 변경은 남는다.
   * 옵션이 틀리면 던지고 앞선 표를 그대로 둔다.
   */
  async #renew(patch) {
    if (!this.#options) return;
    this.#check();
    // 보내는 중인 저장을 끊으면 서버가 처리했는지 알 수 없게 된다.
    while (this.#live()?.edits?.saving) await this.#view.edits.settled();
    this.#check();
    const view = this.#live();
    const before = this.#options;
    const merged = mergeOptions(this.#given, patch);
    const sourced = ["rows", "loadRows", "loadPage"].some((name) => patch[name] !== undefined && patch[name] !== null);
    const keepRows = !sourced && before.rows !== null;
    if (keepRows) merged.rows = view ? [...view.source.known] : before.rows;
    delete merged.plugins;
    delete merged.initialState;
    const next = this.#compile(merged);
    if (keepRows && next.tree?.form === "children") next.treeParents = view?.source.parents ?? before.treeParents;
    for (const name of ["locale", "messages", "region"]) if (!Object.hasOwn(patch, name)) next[name] = before[name];
    if (!Object.hasOwn(patch, "permissions")) next.permissions = before.permissions;
    // 잃은 조회 권한은 restoreAccess()로만 푼다.
    if (before.permissions.read === false) next.permissions.read = false;
    // 옵션이 틀려 던지면 바꾼 구성도 그대로 남아야 한다.
    const layout = Object.hasOwn(patch, "layout") ? null : this.#layout;
    if (layout) Object.assign(next, arrangeScreen(layout, next.ownPanel));
    const works = (initialState) => {
      try {
        const core = new Core(this.#wasm.GridCore, { ...next, initialState });
        // 쓸 수 없는 것을 핵심 로직이 대신 빼거나 조회를 멈추기 전에 여기서 고른다.
        const fits = !core.adjusted && core.json("snapshot").status !== "invalidQuery";
        core.free();
        return fits;
      } catch {
        return false;
      }
    };
    if (view && next.permissions.read !== false) {
      Object.assign(next, carryState(view.readState(), before, next, patch));
      next.initialState = settleState(next.initialState, works);
    } else for (const name of ["initialState", "initialLayout", "initialRow", "initialTree", "initialGroup"]) next[name] = before[name];
    verify(this.#wasm, next);
    this.#layout = layout;

    const { rows: _, plugins: __, initialState: ___, ...given } = merged;
    this.#given = given;
    this.#options = next;
    if (!view) {
      Object.assign(next, { unsaved: before.unsaved, jobState: before.jobState, landed: before.landed });
      this.#dropUnused(next);
      return;
    }
    const place = view.leavePlace();
    view.dispose();
    Object.assign(next, { unsaved: before.unsaved, jobState: before.jobState, landed: before.landed });
    // 치우는 동안 마지막으로 반영한 자료
    if (keepRows && before.rows) next.rows = before.rows;
    this.#dropUnused(next);
    this.#view = new GridView(this, next, this.#wasm, this.#events);
    this.#view.openDetailGrid = this.#openDetailGrid;
    this.#view.returnTo(place);
    this.#view.start();
  }

  /** 새 옵션에서 이어서 쓸 기능이 없으면 보관하던 것을 버린다. */
  #dropUnused(options) {
    releaseKept(options, { edits: !options.editing, jobs: !(options.jobs || options.exportConnected || options.importing) });
  }

  #check() {
    if (this.#destroyed) throw new OmgrError("PLUGIN_CLOSED", "grid");
  }

  /** 붙인 직후에 메서드를 불러도 되도록 미뤄 둔 시작을 먼저 끝낸다. 떼어 낸 뒤에는 null이다. */
  #live() {
    this.#start();
    return this.#view;
  }

  // ── 옵션과 플러그인 ────────────────────────────────────────────

  /** 적은 옵션만 바꾼다. 다시 그리기를 시작하면 이행한다. */
  setOptions(patch) {
    if (typeof patch !== "object" || patch === null || Object.hasOwn(patch, "plugins") || Object.hasOwn(patch, "initialState")) {
      return Promise.reject(new OmgrError("OPTION_INVALID", "setOptions"));
    }
    return this.#manage().run(() => this.#renew({ ...patch }));
  }

  #manage() {
    if (!this.#plugins || this.#destroyed) throw new OmgrError("OPTION_INVALID", "plugins");
    return this.#plugins;
  }

  /** 켰으면 `true`, 시작하다 실패했으면 `false`다. 함께 쓸 수 없으면 거절한다. */
  use(plugin, settings) {
    return this.#told("use", plugin?.id, this.#manage().use(plugin, settings));
  }

  disablePlugin(id) {
    return this.#told("disable", id, this.#manage().disable(requireText(id)));
  }

  enablePlugin(id) {
    return this.#told("enable", id, this.#manage().enable(requireText(id)));
  }

  /** 옵션에 그 플러그인의 이름이 남아 있으면 끄기만 하고 `false`다. */
  removePlugin(id) {
    return this.#told("remove", id, this.#manage().disable(requireText(id), { forget: true }));
  }

  configurePlugin(id, settings) {
    return this.#told("configure", id, this.#manage().configure(requireText(id), settings));
  }

  async #told(kind, id, work) {
    const done = await work;
    const status = this.#plugins.known.get(id)?.status ?? "removed";
    if (!this.#destroyed) this.#events.emit("plugin", { source: "api", kind, id, status });
    return done;
  }

  getPlugins() {
    return this.#plugins?.list() ?? [];
  }

  // ── 표 사이의 연동 ────────────────────────────────────────────

  /** 받은 행의 값. 가린 값은 가린 채이고 저장하지 않은 변경을 반영한다. 받지 않은 행이면 `null`이다. */
  getRow(key) {
    return structuredClone(this.#live()?.rowOf(requireText(key)) ?? null);
  }

  /** 상위 표에서 고른 행. `null`이거나 비었으면 비우고 기다린다. 이미 같으면 `false`다. */
  setParent(parent) {
    const keys = parent === null ? [] : requireKeys(Array.isArray(parent) ? parent : parent?.keys);
    if (this.#options && !this.#options.parent?.many && keys.length > 1) throw new OmgrError("OPTION_INVALID", "parent.many");
    if (!this.#options?.parent) throw new OmgrError("FEATURE_NOT_CONNECTED");
    return this.#live()?.setParent(keys) ?? false;
  }

  [VIEW]() {
    return this.#live();
  }

  /** 개발 도구를 붙이거나(`null`이면 뗀다) 표의 안쪽을 읽게 한다. */
  [PROBE](probe = this.#events.probe) {
    if (probe !== this.#events.probe) {
      this.#events.probe = probe;
      if (this.#view) probe?.view(this.#view);
    }
    return { id: this.#events.gridId, given: this.#given, options: this.#options, plugins: this.#plugins, view: this.#view };
  }

  /** 이어 둔 상대 표에서 일어난 일을 이 표의 처리기에 알린다. */
  [LINKED](from, event) {
    this.#events.emit("linked", { source: "api", from, event });
  }

  // ── 이벤트 ───────────────────────────────────────────────────

  on(name, handler) {
    return this.#subscribe(name, handler, false);
  }

  once(name, handler) {
    return this.#subscribe(name, handler, true);
  }

  #subscribe(name, handler, once) {
    if (!Events.has(name) || typeof handler !== "function") throw new OmgrError("OPTION_INVALID", `on.${String(name)}`);
    return this.#events.on(name, handler, once);
  }

  // ── 조회 ─────────────────────────────────────────────────────

  getState() {
    return this.#live()?.readState() ?? null;
  }

  refresh() {
    this.#live()?.refresh("api");
  }

  /** 브라우저 처리에서 자료 전체를 바꾼다. */
  setRows(rows) {
    if (!Array.isArray(rows)) throw new OmgrError("OPTION_INVALID", "rows");
    this.#live()?.setRows([...rows]);
  }

  setSearch(text) {
    this.#live()?.change("search", "setSearch", [requireText(text)], API);
  }

  setFilter(key, value) {
    this.#live()?.change("filter", "setFilter", [requireText(key), value === null ? undefined : requireText(value)], API);
  }

  /** `null`이면 상세 조건을 지운다. */
  setCondition(condition) {
    this.#live()?.change("condition", "setCondition", [JSON.stringify(condition ?? null)], API);
  }

  resetQuery() {
    this.#live()?.reset("api");
  }

  /** 한 열만 정렬한다. `{ add: true }`면 다른 열의 정렬을 남긴다. */
  setSort(key, direction, { add = false } = {}) {
    this.#live()?.change("sort", "setSort", [requireText(key), direction === null ? undefined : requireText(direction), add], API);
  }

  setSorts(sorts) {
    this.#live()?.change("sort", "setSorts", [JSON.stringify(readSort(sorts, "sort"))], API);
  }

  /** 한 목록으로 보는 방식에서는 그 구간의 첫 행으로 간다. */
  setPage(page) {
    this.#live()?.goTo(page, "api");
  }

  setPageSize(pageSize) {
    this.#live()?.change("pageSize", "setPageSize", [pageSize], API);
  }

  openConditions() {
    this.#live()?.openConditions();
  }

  // ── 행과 셀 ───────────────────────────────────────────────────

  /** 지금 쪽에 있는 행을 고르거나 해제한다. */
  toggleRow(key) {
    const view = this.#live();
    view?.select("toggleRow", [requireText(key)], { keys: [key] }, "api");
    if (view && !view.maySelect(key)) view.refusedSelect(key, "api");
  }

  /** 검색 결과 전체를 고른다. */
  selectAll() {
    this.#live()?.select("selectAll", [], { all: true }, "api");
  }

  #tree() {
    const view = this.#live();
    if (view && !view.tree) throw new OmgrError("FEATURE_NOT_CONNECTED");
    return view?.tree;
  }

  /** 하위 행을 펼친다. 이미 펼쳤거나 펼칠 것이 없으면 `false`다. */
  expandRow(key) {
    return this.#tree()?.expand(requireText(key), "api") ?? Promise.resolve(false);
  }

  collapseRow(key) {
    return this.#tree()?.collapse(requireText(key), "api") ?? Promise.resolve(false);
  }

  /** `depth`단계까지(없으면 모두) 펼친다. `key`를 주면 그 행 아래만이다. */
  expandAll({ depth = null, key = null } = {}) {
    if (depth !== null && !(Number.isSafeInteger(depth) && depth > 0)) throw new OmgrError("OPTION_INVALID", "depth");
    if (key !== null) requireText(key);
    return this.#tree()?.expandAll({ depth, key }, "api") ?? Promise.resolve(false);
  }

  collapseAll() {
    return this.#tree()?.collapseAll("api") ?? Promise.resolve(false);
  }

  /** 계층에서 행을 옮긴다. 확인 창은 띄우지 않는다. 옮기지 못했으면 `false`다. */
  moveRows(keys, { parent = null, place = "last", near = null } = {}) {
    const mover = this.#live()?.mover;
    if (!mover) throw new OmgrError("FEATURE_NOT_CONNECTED");
    if (!Array.isArray(keys) || keys.length === 0) throw new OmgrError("OPTION_INVALID", "keys");
    keys.forEach(requireText);
    if (parent !== null) requireText(parent);
    if (!PLACES.includes(place) || (["before", "after"].includes(place) !== (near !== null))) throw new OmgrError("OPTION_INVALID", "place");
    if (near !== null) requireText(near);
    return mover.move(keys, { parent, place, near }, "api");
  }

  treeState() {
    return this.#tree()?.state ?? null;
  }

  /** 묶는 기준을 통째로 바꾼다. 빈 배열이면 푼다. 바뀌었으면 `true`다. */
  setGroup(by, { subtotal } = {}) {
    const group = this.#group();
    if (subtotal !== undefined && !SUBTOTALS.includes(subtotal)) throw new OmgrError("OPTION_INVALID", "subtotal");
    if (!group) return false;
    const changed = group.set(by, "api");
    return (subtotal !== undefined && group.setSubtotal(subtotal, "api")) || changed;
  }

  getGroup() {
    return this.#group()?.state ?? null;
  }

  #group() {
    const view = this.#live();
    if (view && !view.group) throw new OmgrError("FEATURE_NOT_CONNECTED");
    return view?.group;
  }

  clearSelection() {
    this.#live()?.clearSelection("api");
  }

  // ── 편집과 자료 갱신 ───────────────────────────────────────────

  #edits() {
    const view = this.#live();
    if (view && !view.edits) throw new OmgrError("FEATURE_NOT_CONNECTED");
    return view?.edits;
  }

  /** 열었거나 켜고 끄는 값을 바꿨으면 `true`다. 고칠 수 없는 셀이면 `false`다. */
  editCell(key, column) {
    return this.#edits()?.open(requireText(key), requireText(column), API) ?? false;
  }

  /** 여러 셀을 한꺼번에 고친다. 화면에서 고칠 때와 같은 권한과 검증을 거친다. */
  setCells(cells) {
    if (!Array.isArray(cells)) throw new OmgrError("OPTION_INVALID", "cells");
    const given = cells.map((cell) => ({ key: requireText(cell?.key), column: requireText(cell?.column), value: cell.value, ...(cell.formula === undefined || cell.formula === null ? {} : { formula: requireText(cell.formula) }) }));
    return this.#edits()?.setCells(given) ?? { accepted: 0, refused: given.map(({ key, column }) => ({ key, column })) };
  }

  /** 지금 자리의 주소로 적은 식. 식이 없거나 볼 수 없으면 `null`이다. */
  getFormula(key, column) {
    return this.#live()?.formulas?.textOf(requireText(key), requireText(column)) ?? null;
  }

  /** 셀에 식을 적는다. 읽을 수 없거나 고칠 수 없으면 `false`다. 값을 넣으려면 `setCells`를 쓴다. */
  setFormula(key, column, formula) {
    return this.setCells([{ key, column, formula: requireText(formula) }]).accepted === 1;
  }

  /** 미뤄 둔 식을 모두 다시 계산하고 계산한 셀의 수를 돌려준다. */
  recalculate() {
    return this.#live()?.formulas?.recalculate("api") ?? 0;
  }

  /** 새 행의 임시 키를 돌려준다. 더할 수 없으면 `null`이다. */
  addRow(values = {}, { place = "first" } = {}) {
    if (typeof values !== "object" || values === null) throw new OmgrError("OPTION_INVALID", "values");
    if (!["first", "last"].includes(place)) throw new OmgrError("OPTION_INVALID", "place");
    return this.#edits()?.addRow(values, { place, ...API }) ?? null;
  }

  /** 여러 새 행의 임시 키를 돌려준다. 모두 더할 수 없으면 하나도 더하지 않고 `null`이다. */
  addRows(rows, { place = "first", near = null } = {}) {
    if (!Array.isArray(rows) || rows.length === 0 || !rows.every((row) => typeof row === "object" && row !== null)) throw new OmgrError("OPTION_INVALID", "rows");
    if (!["first", "last"].includes(place)) throw new OmgrError("OPTION_INVALID", "place");
    if (near !== null && !(typeof near?.key === "string" && ["above", "below"].includes(near.side))) throw new OmgrError("OPTION_INVALID", "near");
    return this.#edits()?.addRows(rows, { place, near: near && { key: near.key, side: near.side }, ...API }) ?? null;
  }

  /** 받은 행을 복제해 그 아래에 둔다. 새 행의 임시 키를 돌려준다. */
  duplicateRows(keys) {
    const given = requireKeys(keys);
    return this.#edits() ? this.#live().batch.duplicate(given, "api") : null;
  }

  /** 글자를 현재 셀부터 넣는다. 바꾼 셀의 수로 이행한다. 넣을 수 없는 셀이 있으면 사용자에게 묻는다. */
  async paste(text) {
    requireText(text);
    return this.#edits()?.may("paste") ? this.#live().batch.paste(text, "api") : 0;
  }

  /** 고른 범위의 첫 행이나 첫 열을 나머지에 복사한다. */
  async fillCells(direction) {
    if (!["down", "right"].includes(direction)) throw new OmgrError("OPTION_INVALID", "direction");
    return this.#edits()?.may("fill") ? this.#live().fill.copy(direction, "api") : 0;
  }

  /** 되돌린 것이 있으면 `true`다. */
  undo() {
    return this.#edits()?.history.run("undo", "api") ?? false;
  }

  redo() {
    return this.#edits()?.history.run("redo", "api") ?? false;
  }

  /** 다음에 되돌리거나 다시 할 작업의 이름 */
  getHistory() {
    return { ...(this.#edits()?.history.next ?? { undo: null, redo: null }) };
  }

  openFind({ replace = false, text = null } = {}) {
    if (text !== null) requireText(text);
    const view = this.#live();
    if (view && !view.find) throw new OmgrError("FEATURE_NOT_CONNECTED");
    view?.find.open({ replace: Boolean(replace), text });
  }

  closeFind() {
    this.#live()?.find?.close();
  }

  /** 지운 행의 수. 확인 창 없이 지운다. */
  deleteRows(keys) {
    return this.#edits()?.deleteRows(requireKeys(keys), "api") ?? 0;
  }

  restoreRows(keys) {
    return this.#edits()?.restoreRows(requireKeys(keys)) ?? 0;
  }

  /** 모두 저장했으면 `true`로 이행한다. */
  async saveChanges() {
    return (await this.#edits()?.saveAll("api")) ?? false;
  }

  /** `key`를 주지 않으면 모든 변경을 취소한다. */
  discardChanges({ key = null, column = null } = {}) {
    if (key !== null) requireText(key);
    if (column !== null) requireText(column);
    if (key === null && column !== null) throw new OmgrError("OPTION_INVALID", "key");
    return this.#edits()?.discard({ key, column }, "api") ?? false;
  }

  /** 저장하지 않은 변경 */
  getChanges() {
    return structuredClone(this.#edits()?.changes() ?? []);
  }

  /** 앱이 서버와의 연결 상태를 알린다. 이어지면 다시 조회한 뒤 보관한 변경을 저장한다. */
  setConnection(state, { resumed = false } = {}) {
    if (!["online", "reconnecting", "offline"].includes(state)) throw new OmgrError("OPTION_INVALID", "connection");
    this.#live()?.setConnection(state, { resumed: Boolean(resumed) });
  }

  /** 다른 사람이 가진 잠금 전부를 바꾼다. */
  setLocks(locks) {
    if (!Array.isArray(locks)) throw new OmgrError("OPTION_INVALID", "locks");
    this.#live()?.setLocks(locks);
  }

  /** 함께 보는 사람을 바꾼다. `null`이면 모두 지운다. */
  setPresence(presence) {
    if (presence !== null && typeof presence !== "object") throw new OmgrError("OPTION_INVALID", "presence");
    this.#live()?.crowd.set(presence);
  }

  /** 표를 나누거나 합친다. 적지 않은 것은 그대로 둔다. */
  setSplit(split) {
    if (split === null || typeof split !== "object") throw new OmgrError("OPTION_INVALID", "split");
    readSplit({ ...split, user: true });
    const view = this.#live();
    if (view && !view.panes) throw new OmgrError("OPTION_INVALID", "split");
    view?.setSplit(split);
  }

  /** 카드로 볼지 표로 볼지 정한다. `"auto"`면 화면의 너비를 따른다. */
  setCards(mode) {
    if (!CARD_MODES.includes(mode)) throw new OmgrError("OPTION_INVALID", "cards");
    const view = this.#live();
    if (view && !view.cards) throw new OmgrError("OPTION_INVALID", "cards");
    view?.setCards(mode);
  }

  /** 고른 방식과 지금 카드로 보이는지. 카드를 쓰지 않는 표에서는 null이다. */
  getCards() {
    const cards = this[VIEW]()?.cards;
    return cards ? { mode: cards.mode, on: cards.on } : null;
  }

  /** 지금 나눈 방향과 비율. 나누기를 쓰지 않는 표에서는 null이다. */
  getSplit() {
    return this.#live()?.panes?.saved ?? null;
  }

  /** 행을 비교한다. 키를 주지 않으면 고른 행이다. */
  openCompare(keys) {
    if (keys !== undefined && !(Array.isArray(keys) && keys.every((key) => typeof key === "string"))) throw new OmgrError("OPTION_INVALID", "keys");
    this.#compare()?.open(keys, "api");
  }

  closeCompare() {
    this.#compare()?.close("api");
  }

  /** 대상, 기준과 보는 방법을 바꾼다. 적지 않은 것은 그대로 둔다. */
  setCompare(change) {
    if (change === null || typeof change !== "object") throw new OmgrError("OPTION_INVALID", "compare");
    this.#compare()?.set(change, "api");
  }

  /** 지금의 비교와 계산 결과. 막은 값은 들어 있지 않다. */
  getCompare() {
    return this.#compare()?.result ?? null;
  }

  printCompare() {
    return this.#compare()?.print("api") ?? Promise.resolve(null);
  }

  exportCompare(format = "xlsx") {
    return this.#compare()?.export(format, "api") ?? Promise.resolve(null);
  }

  #compare() {
    const view = this.#live();
    if (view && !view.compare) throw new OmgrError("FEATURE_NOT_CONNECTED");
    return view?.compare;
  }

  /** 받은 변경과 그린 횟수, 걸린 시간 */
  getLive() {
    return this.#live()?.live.stats ?? null;
  }

  /** 다른 사용자의 변경을 반영한다. 이미 받은 `id`이면 `false`다. */
  applyChanges(changes, { id = null } = {}) {
    if (id !== null) requireText(id);
    return this.#live()?.live.push(readChanges(changes), id) ?? false;
  }

  openDetail(key) {
    this.#live()?.openDetail(requireText(key), API);
  }

  toggleExpanded(key) {
    this.#live()?.rows.toggleExpanded(requireText(key));
  }

  focusCell(row, column) {
    this.#live()?.cells.focus({ row, column });
  }

  /** 지금 쪽에서의 현재 셀과 고른 범위 */
  getCells() {
    const cells = this.#live()?.cells;
    return cells ? { ...structuredClone(cells.snapshot), ...cells.place } : null;
  }

  /** 이 표에서 쓰는 키와 명령 */
  getKeys() {
    return this.#live()?.cells.keys ?? [];
  }

  setLoading(key, loading, columnKey) {
    this.#live()?.rows.setLoading(requireText(key), Boolean(loading), columnKey ?? null);
  }

  /** 0부터 세는 순번의 행을 맨 위에 둔다. */
  scrollToRow(row) {
    if (!Number.isSafeInteger(row) || row < 0) throw new OmgrError("OPTION_INVALID", "row");
    return this.#live()?.scrollToRow(row) ?? false;
  }

  /** 받은 행만 찾는다. 없으면 `false`다. */
  scrollToKey(key) {
    return this.#live()?.scrollToKey(requireText(key)) ?? false;
  }

  // ── 고정 ─────────────────────────────────────────────────────

  /** `side`는 `"left"`, `"right"`나 해제하는 `null`이다. 바뀐 것이 없으면 `false`다. */
  pinColumns(keys, side) {
    return this.#live()?.pinColumns(requireKeys(keys), requireSide(side, ["left", "right", null]), "api") ?? false;
  }

  /** `side`는 `"top"`, `"bottom"`이나 해제하는 `null`이다. 받은 행만 고정한다. */
  pinRows(keys, side) {
    return this.#live()?.pinRows(requireKeys(keys), requireSide(side, ["top", "bottom", null]), "api") ?? false;
  }

  pinFirst({ columns = 0, rows = 0 } = {}) {
    for (const [name, count] of Object.entries({ columns, rows })) {
      if (!Number.isSafeInteger(count) || count < 0) throw new OmgrError("OPTION_INVALID", name);
    }
    return this.#live()?.pinFirst({ columns, rows }, "api") ?? false;
  }

  /** 현재 셀보다 왼쪽의 열과 위쪽의 행을 고정한다. */
  freezeAtCell() {
    return this.#live()?.freezeAtCell("api") ?? false;
  }

  unpinAll() {
    return this.#live()?.unpinAll("api") ?? false;
  }

  /** 고정을 풀지 않고 잠시 원래 자리로 돌려보낸다. */
  setPinsCollapsed(collapsed) {
    return this.#live()?.setPinsCollapsed(Boolean(collapsed), "api") ?? false;
  }

  // ── 열과 화면 ─────────────────────────────────────────────────

  /** `before`나 `after`에 이웃 열이나 묶음의 키를 준다. 제한에 걸리면 `false`다. */
  moveColumn(key, { before, after } = {}) {
    return this.#live()?.moveColumn(requireText(key), requireText(before ?? after), before === undefined) ?? false;
  }

  setColumnHidden(key, hidden) {
    this.#live()?.arrangeFromApi("hide", key, "setHidden", requireText(key), Boolean(hidden));
  }

  setColumnWidth(key, width) {
    if (!Number.isFinite(width) || width <= 0) throw new OmgrError("OPTION_INVALID", "width");
    this.#live()?.arrangeFromApi("width", key, "resize", requireText(key), width);
  }

  /** 지금 쪽의 내용에 맞춘다. 키를 주지 않으면 보이는 열 모두다. */
  fitColumns(keys) {
    this.#live()?.arrangeFromApi("width", null, "fit", keys);
  }

  setGroupCollapsed(key, collapsed) {
    this.#live()?.arrangeFromApi("group", key, "setCollapsed", requireText(key), Boolean(collapsed));
  }

  /** 열, 밀도, 테마와 서식을 옵션의 처음 값으로 되돌린다. */
  resetLayout() {
    this.#live()?.resetLayout("api");
  }

  setTheme(theme) {
    this.#live()?.setTheme(readTheme(theme), "api");
  }

  setDensity(density) {
    this.#live()?.setDensity(readDensity(density), "api");
  }

  /** 조건, 선택과 쪽은 그대로 두고 언어를 바꾼다. */
  setLocale(locale, { messages } = {}) {
    readLocale(locale);
    if (!this.#options) return;
    this.#options.locale = locale;
    if (messages !== undefined) this.#options.messages = readMessages(messages);
    this.#live()?.setLocale(this.#options);
  }

  /** 지역 설정 전체를 바꾼다. 언어를 바꿀 때처럼 조건과 선택은 남는다. */
  setRegion(region) {
    const next = readRegion(region);
    if (!this.#options) return;
    this.#options.region = next;
    this.#live()?.setLocale(this.#options);
  }

  setFormats(rules) {
    if (!this.#options) return;
    this.#live()?.setFormats(readRules(rules, this.#options.columns), "api");
  }

  getFormats() {
    return this.#live()?.readFormats() ?? [];
  }

  // ── 명령, 화면 구성과 보기 ─────────────────────────────────────

  /** 실행했으면 `true`다. 확인을 기다리거나 쓸 수 없으면 `false`다. */
  runCommand(name, { key, column } = {}) {
    if (key !== undefined) requireText(key);
    if (column !== undefined) requireText(column);
    const at = key === undefined && column === undefined ? null : { key, column };
    return this.#live()?.commands.run(requireText(name), at, "api") ?? false;
  }

  setLayout(layout) {
    const next = readLayout(layout);
    if (!this.#options) return;
    this.#layout = next;
    Object.assign(this.#options, arrangeScreen(next, this.#options.ownPanel));
    this.#live()?.setLayout(next);
  }

  /** 없는 탭이면 `false`다. */
  openPanel(id) {
    return this.#live()?.side?.open(requireText(id)) ?? false;
  }

  closePanel() {
    this.#live()?.side?.close();
  }

  getViews() {
    const list = this.#live()?.views?.list;
    return { views: structuredClone(list?.views ?? []), currentId: list?.currentId ?? null, defaultId: list?.defaultId ?? null };
  }

  /** 적용했으면 `true`로 이행한다. */
  async applyView(id) {
    return this.#views()?.apply(requireText(id), "api") ?? false;
  }

  async saveView({ name, scope = "private", groups } = {}) {
    return this.#views()?.saveAs({ name: requireText(name), scope, ...(groups ? { groups: requireKeys(groups) } : {}) }, "api") ?? null;
  }

  #views() {
    const view = this.#live();
    if (view && !view.views) throw new OmgrError("FEATURE_NOT_CONNECTED");
    return view?.views;
  }

  resetColumn(key) {
    return this.#live()?.resetColumn(requireText(key), "api") ?? false;
  }

  resetColumns() {
    this.#live()?.resetColumns("api");
  }

  /** 열, 조건과 기기에 기억한 개인 설정을 처음으로 돌린다. 저장한 보기는 남는다. */
  resetAll() {
    this.#live()?.resetAll("api");
  }

  openSettings() {
    this.#live()?.windows.open("settings");
  }

  /** `files`는 `File`, `Blob`이나 행 배열의 목록이다. 없으면 고르는 화면부터 연다. */
  openImport(files = []) {
    const given = [...files];
    if (!given.every((file) => file instanceof Blob || Array.isArray(file))) throw new OmgrError("OPTION_INVALID", "files");
    this.#live()?.importer.openWith(given);
  }

  /** 전체 작업 내역이 모아 볼 작업 */
  [JOBS]() {
    return this.#live()?.jobs ?? null;
  }

  /** 다른 표의 `exporting.sheets`가 부른다. */
  [SHEET](given) {
    const view = this.#live();
    if (!view) throw new OmgrError("EXPORT_SCOPE_CHANGED");
    return view.sheet(given);
  }

  /** 다른 표의 `formulas.grids`가 부른다. */
  [LINK] = new GridLink(() => this.#live());

  openJobs() {
    this.#live()?.windows.open("jobs");
  }

  /** 앱이 작업을 시작했거나 끝난 것을 알았을 때 부른다. 목록을 다시 받는다. */
  refreshJobs() {
    return this.#live()?.jobs?.refresh() ?? Promise.resolve();
  }

  openExport() {
    this.#live()?.panel.open("api");
  }

  /** 범위와 용지를 고르는 창을 연다. */
  openPrint() {
    this.#live()?.printer.open("api");
  }

  /** 창 없이 인쇄한다. 할 수 없으면 까닭이 든 `OmgrError`로 거절한다. */
  async print(options = {}) {
    const view = this.#live();
    if (!view) throw new OmgrError("PRINT_SCOPE_CHANGED");
    return view.printer.print(options);
  }

  // ── 권한과 생명주기 ───────────────────────────────────────────

  setPermissions(permissions) {
    const given = readPermissions(permissions);
    // 떼었다가 다시 붙여도 바뀐 권한이 처음 옵션으로 돌아가지 않게 한다. 잃은 조회 권한은 restoreAccess()로만 푼다.
    if (this.#options) {
      const { permissions } = this.#options;
      const lost = permissions.read === false || given.read === false;
      // 빠진 명령은 지금 값을 유지한다.
      if (given.commands) given.commands = { ...permissions.commands, ...given.commands };
      Object.assign(permissions, given);
      if (lost) this.#forget();
    }
    this.#live()?.setPermissions(given);
  }

  /** 서버의 권한이 바뀌었다는 통지를 받았을 때 부른다. 받은 자료를 지우고 다시 확인한다. */
  recheckAccess() {
    return this.#live()?.recheckAccess() ?? Promise.resolve();
  }

  /** 가린 셀의 원문을 청한다. 하나라도 열었으면 `true`다. */
  reveal(cells, { reason } = {}) {
    if (!Array.isArray(cells)) throw new OmgrError("OPTION_INVALID", "cells");
    const targets = cells.map((cell) => ({ key: requireText(cell?.key), column: requireText(cell?.column) }));
    if (!this.#options?.reveal) throw new OmgrError("FEATURE_NOT_CONNECTED");
    return this.#live()?.reveals.ask(targets, { reason, source: "api" }) ?? Promise.resolve(false);
  }

  /** 열어 둔 원문을 모두 가린다. */
  hideRevealed() {
    this.#view?.reveals.hide();
  }

  revokeAccess() {
    if (this.#options) this.#forget();
    this.#live()?.revokeAccess();
  }

  /** 권한을 잃기 전의 조건과 선택으로 돌아가지 않게 한다. */
  #forget() {
    this.#options.permissions.read = false;
    this.#options.initialState = null;
    this.#options.initialLayout = null;
    releaseKept(this.#options);
  }

  restoreAccess() {
    const view = this.#live();
    if (view) view.restoreAccess();
    else if (this.#options) this.#options.permissions.read = true;
  }

  /** 요청과 상태 확인을 멈춘다. 화면은 그대로 둔다. */
  pause() {
    this.#live()?.pause();
  }

  resume() {
    this.#live()?.resume();
  }

  destroy() {
    this.remove();
    this.#close();
    if (this.#options) releaseKept(this.#options);
    this[CHART]?.drop();
    this.#destroyed = true;
    this.#plugins?.close();
    this.#events.clear();
    this[LINK].changed();
  }
}

export { configure };
