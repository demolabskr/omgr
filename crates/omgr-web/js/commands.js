// 툴바, 메뉴, 단축키와 API가 함께 쓰는 명령. 권한 검사와 실행 전 확인은 화면의 같은 함수가 맡는다.

import { opsOf, typeOf } from "./condition-model.js";
import { OmgrError } from "./core.js";
import { isHeadingKey } from "./group-text.js";
import { CHART } from "./link.js";

const itemOf = (view, key) => view.columns.snapshot.items.find((item) => item.kind === "column" && item.key === key);
/** 볼 수 있고 화면에 놓인 열 */
const shown = (view, { column }) => view.columns.visible.includes(column) && view.columnsByKey.get(column);
const sortOf = (view, { column }) => view.snapshot.query.sort.find(({ key }) => key === column)?.direction ?? null;
const pinOf = (view, key) => ["top", "bottom"].find((zone) => view.rows.pins[zone].includes(key)) ?? null;
const canPinRow = (view, { key }) => view.snapshot.status === "ready" && key !== null && !isHeadingKey(key) && view.rows.has(key) && !view.edits?.isNew(key);
const editable = (view) => view.edits && view.options.interaction !== "readonly";

/** 행을 다루는 명령의 대상. 자리를 짚었고 그 행을 고르지 않았으면 그 행만이다. */
function rowsAt(view, { key }, at) {
  const picked = view.pickedRows;
  if (picked.length > 0 && (!at || picked.includes(key))) return picked;
  return key === null || isHeadingKey(key) ? [] : [key];
}

const always = () => true;

const sorter = (icon, direction) => ({
  icon, needs: ["sort"],
  connected: (view) => view.options.columns.some(({ sortable }) => sortable),
  enabled: (view, at) => Boolean(shown(view, at)?.sortable) && sortOf(view, at) !== direction,
  run: (view, { column }, source) => view.change("sort", "setSort", [column, direction ?? undefined, false], { source }),
});

const columnPin = (side) => ({
  icon: "pin",
  connected: (view) => view.options.settings?.pins,
  enabled: (view, at) => {
    const item = shown(view, at) && itemOf(view, at.column);
    return Boolean(item) && (item.pin ?? null) !== side && !(side === null && item.pinRequired);
  },
  run: (view, { column }, source) => view.pinColumns([column], side, source),
});

const rowPin = (side) => ({
  icon: "pin",
  connected: (view) => view.options.settings?.pins,
  enabled: (view, at) => canPinRow(view, at) && pinOf(view, at.key) !== side,
  run: (view, { key }, source) => view.pinRows([key], side, source),
});

/** 지금 조건에 «이 값과 같은 것»을 더한다. 조건으로 만들 수 없는 값이면 null이다. */
export function valueRule(column, value) {
  const { key } = column;
  if (value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) return { key, op: "empty" };
  if (Array.isArray(value)) return opsOf(column).includes("in") && value.every((item) => typeof item === "string") ? { key, op: "in", values: [...value] } : null;
  const type = typeOf(column);
  if (type === "number") return Number.isFinite(value) ? { key, op: "equals", value } : null;
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (type === "date") {
    const day = /^\d{4}-\d{2}-\d{2}/.exec(String(value))?.[0];
    return day ? { key, op: "equals", value: day } : null;
  }
  if (opsOf(column)[0] === "in") return { key, op: "in", values: [String(value)] };
  return { key, op: "equals", value: String(value) };
}

function ruleAt(view, at) {
  const column = shown(view, at);
  const row = at.key === null || isHeadingKey(at.key) ? undefined : view.rows.rowOf(at.key);
  return column?.filterable && row ? valueRule(column, row[at.column]) : null;
}

const readable = (view) => view.snapshot.status !== "denied";

/** 고른 셀을 한꺼번에 바꾸는 명령 */
const ranged = (icon, run, { part = null, needs = [], ready = always, also = always } = {}) => ({
  icon, needs: ["edit", ...needs], connected: (view) => editable(view) && (part === null || view.options.editing[part]) && also(view),
  enabled: (view) => view.snapshot.status === "ready" && view.cells.place.key !== null && ready(view),
  run: (view, place, source) => { run(view, source); },
});

const history = (way) => ({
  icon: way, connected: (view) => editable(view) && view.options.editing.undo, enabled: (view) => view.edits.history.next[way] !== null,
  run: (view, place, source) => { view.edits.history.run(way, source); },
});

const grouping = (view) => view.group && view.options.group.user;

const adder = (side) => ({
  icon: "add", needs: ["create"], connected: (view) => editable(view) && view.options.editing.rows.add,
  enabled: (view, { key }) => key !== null && !isHeadingKey(key) && view.edits.mayAdd && view.rows.has(key) && !view.edits.isDeleted(key),
  run: (view, { key }, source) => { view.batch.insert(side, { key }, source); },
});

/** 고른 행을 `spot(view, keys, key)`로 옮기는 명령 */
const mover = (icon, spot, { keysOf = rowsAt, ready = always } = {}) => ({
  icon, connected: (view) => view.mover && view.options.interaction !== "readonly",
  enabled: (view, place, at) => {
    if (view.snapshot.status !== "ready" || !ready(view)) return false;
    const keys = keysOf(view, place, at);
    return view.mover.accepts(keys, spot(view.mover, keys, place.key));
  },
  run: (view, place, source, at) => {
    const keys = keysOf(view, place, at);
    // 일부만 옮기고 고른 것을 모두 옮긴 것처럼 보이지 않게 한다.
    if (keysOf === rowsAt && view.isPicked(keys[0]) && view.snapshot.selectedCount > keys.length) view.say(view.t("moveUnloaded"));
    else view.mover.move(keys, spot(view.mover, keys, place.key), source);
  },
});
const heldRows = { keysOf: (view) => view.mover.held, ready: (view) => view.mover.held.length > 0 };

const finder = (replace) => ({
  icon: replace ? "swap" : "search", needs: replace ? ["edit"] : [],
  connected: (view) => view.find && (!replace || (view.options.find.replace && editable(view))),
  enabled: (view) => view.snapshot.status !== "denied", run: (view) => { view.find.open({ replace }); },
});

/** 이름이 문구의 `command.이름`이다. */
const COMMANDS = {
  refresh: { icon: "refresh", enabled: readable, run: (view, at, source) => view.refresh(source) },
  focusSearch: {
    icon: "search", needs: ["search"], connected: (view) => view.areas.search, enabled: readable,
    run: (view) => { view.search.focus(); view.search.select(); },
  },
  resetQuery: { icon: "reset", enabled: (view) => view.canReset, run: (view, at, source) => view.reset(source) },
  conditions: {
    icon: "filter", needs: ["filter"], connected: (view) => view.conditions, enabled: readable,
    pressed: (view) => view.conditions.isOpen, run: (view) => view.toggleConditions(),
  },
  settings: {
    icon: "settings", connected: (view) => view.settings, enabled: (view) => view.snapshot.columns.length > 0,
    pressed: (view) => view.settings.isOpen, run: (view) => view.windows.toggle("settings"),
  },
  views: {
    icon: "bookmark", connected: (view) => view.views, enabled: readable,
    pressed: (view) => view.views.isOpen, run: (view) => view.windows.toggle("views"),
  },
  jobs: {
    icon: "jobs", connected: (view) => view.jobs, idle: (view) => view.jobs.size === 0, enabled: readable,
    pressed: (view) => view.jobPanel.isOpen, run: (view) => view.windows.toggle("jobs"),
  },
  chart: {
    icon: "chart", idle: (view) => !view.host[CHART], enabled: readable,
    pressed: (view) => Boolean(view.host[CHART]?.isOpen), run: (view) => view.host[CHART]?.toggle(),
  },
  help: { icon: "help", enabled: always, pressed: (view) => view.help.isOpen, run: (view) => view.help.toggle() },
  export: {
    icon: "download", needs: ["export"], connected: (view) => view.options.exportConnected && view.fileFormats.length > 0, enabled: (view) => view.snapshot.can.export,
    run: (view) => view.panel.open(),
  },
  print: {
    icon: "print", needs: ["print"], connected: (view) => view.options.printing && view.egress("print").allowed, enabled: (view) => view.snapshot.can.print,
    run: (view, at, source) => view.printer.open(source),
  },
  import: {
    icon: "upload", needs: ["import"], connected: (view) => view.options.importing && view.options.interaction !== "readonly", enabled: readable,
    run: (view) => view.importer.open(),
  },
  copy: {
    icon: "copy", needs: ["copy"], connected: (view) => view.egress("copy").allowed, enabled: (view) => view.snapshot.can.copy && view.cells.snapshot.count > 0,
    run: (view, at, source) => view.clipboard.copyCells({ source }),
  },
  copyWithTitles: {
    icon: "copy", needs: ["copy"], connected: (view) => view.egress("copy").allowed, enabled: (view) => view.snapshot.can.copy && view.cells.snapshot.count > 0,
    run: (view, at, source) => view.clipboard.copyCells({ titles: true, source }),
  },
  maximize: { icon: "maximize", enabled: always, pressed: (view) => view.size.maximized, run: (view) => view.size.toggleMaximized() },
  fullscreen: { icon: "maximize", enabled: always, pressed: (view) => view.size.full, run: (view) => view.size.toggleFullscreen() },
  split: { icon: "split", connected: (view) => view.panes?.user, enabled: readable, pressed: (view) => view.panes.on, run: (view) => view.panes.choose() },
  cards: { icon: "cards", connected: (view) => view.cards && !view.panes?.on, enabled: readable, run: (view, at, source) => view.setCards(view.cards.toggle(), source) },
  compare: { icon: "compare", connected: (view) => view.compare, enabled: readable, pressed: (view) => view.compare.isOpen, run: (view, at, source) => view.compare.toggle(source) },
  compareRow: {
    icon: "compare", connected: (view) => view.compare, enabled: (view, { key }) => key !== null && !isHeadingKey(key) && view.rows.has(key), pressed: (view, at) => view.compare.has(at?.key),
    run: (view, { key }, source) => (view.compare.has(key) ? view.compare.remove(key, source) : view.compare.add([key], source)),
  },
  nextPane: { icon: "split", connected: (view) => view.panes, enabled: (view) => view.panes.on, run: (view) => view.panes.step(1) },
  previousPane: { icon: "split", connected: (view) => view.panes, enabled: (view) => view.panes.on, run: (view) => view.panes.step(-1) },
  sortAscending: sorter("up", "asc"),
  sortDescending: sorter("down", "desc"),
  clearSort: sorter("reset", null),
  filterByValue: {
    icon: "filter", needs: ["filter"], connected: (view) => view.options.advancedSearch && view.options.columns.some(({ filterable }) => filterable),
    enabled: (view, at) => ruleAt(view, at) !== null,
    run: (view, at, source) => {
      const rule = ruleAt(view, at);
      const { condition } = view.snapshot.query;
      const next = !condition ? rule : condition.all ? { all: [...condition.all, rule] } : { all: [condition, rule] };
      view.change("condition", "setCondition", [JSON.stringify(next)], { source });
    },
  },
  pinColumnLeft: columnPin("left"),
  pinColumnRight: columnPin("right"),
  unpinColumn: columnPin(null),
  hideColumn: {
    icon: "hide", connected: (view) => view.options.settings?.columns,
    enabled: (view, at) => Boolean(shown(view, at)) && itemOf(view, at.column).hideable && view.columns.visible.length > 1,
    run: (view, { column }, source) => view.confirmLayout("hide", column, (columns) => columns.change("setHidden", column, true), { source }),
  },
  fitColumn: {
    icon: "width", connected: (view) => view.options.settings?.columns, enabled: (view, at) => Boolean(shown(view, at)?.resizable),
    run: (view, { column }, source) => view.confirmLayout("width", column, (columns) => columns.fit([column]), { source }),
  },
  resetColumn: {
    icon: "reset", connected: (view) => view.options.settings?.columns, enabled: (view, at) => Boolean(shown(view, at)),
    run: (view, { column }, source) => view.resetColumn(column, source),
  },
  pinRowTop: rowPin("top"),
  pinRowBottom: rowPin("bottom"),
  unpinRow: rowPin(null),
  revealCell: {
    icon: "show", needs: ["reveal"], connected: (view) => view.options.reveal,
    enabled: (view, { key, column }) => key !== null && column !== null && (view.reveals.isOpen(key, column) || view.reveals.covers(key, column)),
    run: (view, { key, column }, source) => view.reveals.toggle(key, column, source),
  },
  openDetail: {
    icon: "open", needs: ["detail"], connected: (view) => view.options.openDetail || view.options.detailHref,
    enabled: (view, { key }) => key !== null && view.rows.has(key) && view.mayOpen(key),
    run: (view, { key }, source) => view.openDetail(key, { source }),
  },
  copyLink: {
    icon: "link", needs: ["detail", "copy"], connected: (view) => view.options.detailHref,
    enabled: (view, { key }) => key !== null && view.mayOpen(key) && view.mayCopy(key) && view.href(key) !== null,
    run: (view, { key }, source) => view.clipboard.copyText(new URL(view.href(key), document.baseURI).href, source, key),
  },
  toggleRow: {
    icon: "check", enabled: (view, { key }) => key !== null && view.rows.has(key) && view.maySelect(key),
    run: (view, { key }, source) => view.toggleRowAt(view.rows.locate(key), false, source),
  },
  groupColumn: {
    icon: "group", connected: grouping, enabled: (view, { column }) => view.group.mayGroup(column) && !view.group.has(column),
    run: (view, { column }, source) => { view.group.add(column, undefined, source); },
  },
  ungroupColumn: {
    icon: "reset", connected: grouping, enabled: (view, { column }) => view.group.has(column),
    run: (view, { column }, source) => { view.group.remove(column, source); },
  },
  clearGroups: {
    icon: "reset", connected: grouping, enabled: (view) => view.group.active, run: (view, at, source) => { view.group.set([], source); },
  },
  expandAll: {
    icon: "expandAll", connected: (view) => view.tree, enabled: (view) => view.snapshot.status === "ready",
    run: (view, at, source) => { view.tree.expandAll({}, source); },
  },
  collapseAll: {
    icon: "collapseAll", connected: (view) => view.tree, enabled: (view) => view.snapshot.status === "ready",
    run: (view, at, source) => { view.tree.collapseAll(source); },
  },
  expandRow: {
    icon: "next", connected: (view) => view.tree, enabled: (view, { key }) => view.tree.node(key)?.open === false,
    run: (view, { key }, source) => { view.tree.expand(key, source); },
  },
  collapseRow: {
    icon: "up", connected: (view) => view.tree, enabled: (view, { key }) => view.tree.node(key)?.open === true,
    run: (view, { key }, source) => { view.tree.collapse(key, source); },
  },
  expandBranch: {
    icon: "expandAll", connected: (view) => view.tree, enabled: (view, { key }) => (view.tree.node(key)?.open ?? null) !== null,
    run: (view, { key }, source) => { view.tree.expandAll({ key }, source); },
  },
  collapseBranch: {
    icon: "collapseAll", connected: (view) => view.tree, enabled: (view, { key }) => view.tree.node(key)?.open === true,
    run: (view, { key }, source) => { view.tree.collapseBranch(key, source); },
  },
  moveRowsUp: mover("up", (move, keys) => move.stepSpot(keys, -1)),
  moveRowsDown: mover("down", (move, keys) => move.stepSpot(keys, 1)),
  indentRows: mover("next", (move, keys) => move.indentSpot(keys)),
  outdentRows: mover("reset", (move, keys) => move.outdentSpot(keys)),
  holdRows: {
    icon: "cut", connected: (view) => view.mover && view.options.interaction !== "readonly",
    enabled: (view, place, at) => { const keys = rowsAt(view, place, at); return keys.length > 0 && keys.every((key) => view.mover.mayMove(key)); },
    run: (view, place, source, at) => { view.mover.hold(rowsAt(view, place, at)); },
  },
  dropRowsInto: mover("next", (move, keys, key) => (key === null ? null : { parent: key, place: "last" }), heldRows),
  dropRowsAfter: mover("down", (move, keys, key) => (key === null ? null : { parent: move.parentOf(key), place: "after", near: key }), heldRows),
  editCell: {
    icon: "edit", connected: (view) => editable(view) && (view.options.columns.some((column) => column.editable !== false) || Boolean(view.levels?.editable)),
    enabled: (view, { key, column }) => key !== null && column !== null && view.edits.mayTry(key, column),
    run: (view, { key, column }, source) => view.edits.open(key, column, { source }),
  },
  saveChanges: {
    icon: "save", connected: editable, enabled: (view) => view.edits.isOpen || (view.edits.rows.length > 0 && !view.edits.saving),
    run: (view, place, source) => { view.edits.saveAll(source); },
  },
  discardChanges: {
    icon: "undo", connected: editable, enabled: (view) => view.edits.rows.length > 0 && !view.edits.saving,
    run: (view, place, source) => (source === "api" ? view.edits.discard({}, source) : view.edits.askDiscard()),
  },
  revertCell: {
    icon: "undo", connected: editable, enabled: (view, { key, column }) => key !== null && view.edits.hasChange(key, column),
    run: (view, { key, column }, source) => view.edits.discard({ key, column }, source),
  },
  addRow: {
    icon: "add", needs: ["create"], connected: (view) => editable(view) && view.options.editing.rows.add, enabled: (view) => view.edits.mayAdd,
    run: (view, place, source) => view.edits.addRow({}, { source }),
  },
  addRowAbove: adder("above"),
  addRowBelow: adder("below"),
  addRowLast: {
    icon: "add", needs: ["create"], connected: (view) => editable(view) && view.options.editing.rows.add, enabled: (view) => view.edits.mayAdd,
    run: (view, place, source) => { view.edits.addRow({}, { place: "last", source }); },
  },
  duplicateRows: {
    icon: "duplicate", needs: ["create"], connected: (view) => editable(view) && view.options.editing.rows.add,
    enabled: (view, place, at) => view.edits.mayAdd && rowsAt(view, place, at).some((key) => view.rows.has(key)),
    run: (view, place, source, at) => { view.batch.duplicate(rowsAt(view, place, at), source); },
  },
  cut: ranged("cut", (view, source) => view.batch.cut(source), { needs: ["copy"], ready: (view) => view.snapshot.can.copy && view.egress("copy").allowed }),
  paste: ranged("paste", (view, source) => view.batch.pasteFromClipboard(source), { part: "paste" }),
  pasteFormulas: ranged("paste", (view, source) => view.batch.pasteFormulas(source), { part: "paste", also: (view) => view.formulas, ready: (view) => view.batch.hasFormulas }),
  recalculate: {
    icon: "refresh", connected: (view) => view.formulas, enabled: (view) => view.formulas.ready && ["ready", "empty", "noMatch"].includes(view.snapshot.status),
    run: (view, place, source) => {
      const count = view.formulas.recalculate(source);
      if (source !== "api") view.say(view.t("formulaDone", { count }));
    },
  },
  clearCells: ranged("clear", (view, source) => view.batch.clear(source)),
  fillDown: ranged("fill", (view, source) => view.fill.copy("down", source), { part: "fill", ready: (view) => view.fill.mayCopy("down") }),
  fillRight: ranged("fill", (view, source) => view.fill.copy("right", source), { part: "fill", ready: (view) => view.fill.mayCopy("right") }),
  undo: history("undo"),
  redo: history("redo"),
  find: finder(false),
  replace: finder(true),
  deleteRows: {
    icon: "trash", needs: ["delete"], connected: (view) => editable(view) && view.options.editing.rows.remove,
    enabled: (view, place, at) => rowsAt(view, place, at).some((key) => view.edits.mayRemove(key)),
    run: (view, place, source, at) => {
      const keys = rowsAt(view, place, at);
      // 일부만 지우고 고른 것을 모두 지운 것처럼 보이지 않게 한다.
      if (view.isPicked(keys[0]) && view.snapshot.selectedCount > keys.length) view.say(view.t("editDeleteUnloaded"));
      else if (source === "api") view.edits.deleteRows(keys, source);
      else view.edits.askDelete(keys);
    },
  },
  restoreRows: {
    icon: "undo", connected: (view) => editable(view) && view.options.editing.rows.remove,
    enabled: (view, place, at) => rowsAt(view, place, at).some((key) => view.edits.isDeleted(key)),
    run: (view, place, source, at) => view.edits.restoreRows(rowsAt(view, place, at)),
  },
};

/** 거부한 시도를 감사 기록에 남길 때의 이름. 나머지는 `command`에 명령의 이름으로 남긴다. */
const AUDITED = { copy: "copy", copyWithTitles: "copy", copyLink: "copy", openDetail: "detail", export: "export", print: "print", import: "import", revealCell: "reveal", editCell: "edit.save", saveChanges: "edit.save", addRow: "edit.save", addRowAbove: "edit.save", addRowBelow: "edit.save", addRowLast: "edit.save", duplicateRows: "edit.batch", cut: "edit.batch", paste: "edit.batch", clearCells: "edit.batch", pasteFormulas: "edit.batch", fillDown: "edit.batch", fillRight: "edit.batch", replace: "edit.batch", deleteRows: "edit.save" };

export const GRID_COMMANDS = Object.freeze(Object.keys(COMMANDS));

export class Commands {
  #view;
  /** 끝나지 않은 사용자 명령 */
  #running = new Set();

  constructor(view) {
    this.#view = view;
  }

  get names() {
    return GRID_COMMANDS;
  }

  get #own() {
    return this.#view.options.commands;
  }

  /** 자리를 적지 않으면 현재 셀을 쓴다. */
  #place(at) {
    const current = this.#view.cells.place;
    return { key: at?.key ?? (at ? null : current.key), column: at?.column ?? (at ? null : current.column) };
  }

  /** 앱의 명령이 받는 값 */
  #context(at, source) {
    const { all, keys } = this.#view.core.json("state").selection;
    return { source, keys: all ? [] : [...keys], all, ...this.#place(at) };
  }

  /** 연결했고 쓸 권한도 있는 명령인지. 아니면 화면에 보이지 않는다. */
  connected(name) {
    return this.available(name) && this.#permitted(name);
  }

  #permitted(name) {
    const { access, permitted } = this.#view;
    if (access.blocks(name)) return false;
    return Object.hasOwn(this.#own, name) || (COMMANDS[name].needs ?? []).every((need) => permitted[need]);
  }

  /** 행이나 셀에 따라 갈리는 판정. 자리를 적지 않으면 고른 행, 고른 행이 없으면 현재 셀을 본다. */
  #accepts(name, at, context) {
    const { access, rows } = this.#view;
    const ask = (key, column) => access.allows(name, { key, column });
    if (at || (context.keys.length === 0 && !context.all)) return ask(context.key, context.column);
    const keys = context.all ? this.#view.pickedRows : context.keys;
    if (!keys.filter((key) => rows.has(key)).every((key) => ask(key, null))) return false;
    // 앞쪽에서 막힌 채 고른 행은 그때의 판정을 따른다. 받은 적이 없는 행은 서버가 판정한다.
    return !access.refusedAway(name, (key) => !rows.has(key) && this.#view.isPicked(key));
  }

  /** 권한이 없어서 하지 못한 시도를 남긴다. */
  refused(name, at = null, source = "user") {
    if (!this.available(name) || !this.#view.snapshot) return;
    const place = this.#place(at);
    const own = Object.hasOwn(this.#own, name);
    const action = own ? "command" : AUDITED[name];
    const { access } = this.#view;
    const { permitted } = this.#view;
    const denied = !this.#permitted(name) || (name === "editCell" && !own
      ? place.key !== null && (!permitted.edit || !access.allows("edit", place)) : own
      ? !this.#accepts(name, at, this.#context(at, source))
      : ["detail", "copy", "reveal"].includes(action) && place.key !== null && !access.allows(action, place));
    if (!denied) return;
    this.#view.audit.record(action ?? "command", "denied", {
      source, ...(action === undefined || own ? { scope: name } : {}), ...(place.key === null ? {} : { targets: [place] }),
    });
  }

  /** 이 화면에 연결된 명령인지. 권한은 보지 않는다. */
  available(name) {
    if (Object.hasOwn(this.#own, name)) return this.#view.options.interaction !== "readonly" || this.#own[name].readonly;
    const command = Object.hasOwn(COMMANDS, name) && COMMANDS[name];
    return Boolean(command && (!command.connected || command.connected(this.#view)));
  }

  enabled(name, at, source = "user") {
    if (!this.connected(name) || !this.#view.snapshot) return false;
    if (Object.hasOwn(COMMANDS, name)) return Boolean(COMMANDS[name].enabled(this.#view, this.#place(at), at ?? null));
    if (this.#running.has(name) || this.#view.snapshot.status === "denied") return false;
    const { enabled } = this.#own[name];
    const context = this.#context(at, source);
    if (!this.#accepts(name, at, context)) return false;
    if (!enabled) return true;
    try {
      return Boolean(enabled(context));
    } catch (error) {
      this.#view.handlerFailed(error);
      return false;
    }
  }

  label(name) {
    if (name === "maximize" && this.#view.size.maximized) return this.#view.t("restoreSize");
    // 누르면 나올 화면을 적는다.
    if (name === "cards" && this.#view.cards?.on) return this.#view.t("command.cardsOff");
    if (Object.hasOwn(this.#own, name)) return this.#own[name].label;
    // 여러 행에 걸쳐 골랐으면 그만큼 더하므로 수를 함께 적는다.
    const rows = ["addRowAbove", "addRowBelow"].includes(name) ? this.#view.cells.rowCount : 1;
    return rows > 1 ? this.#view.t(`many.${name}`, { count: rows }) : this.#view.t(`command.${name}`);
  }

  icon(name) {
    if (name === "maximize" && this.#view.size.maximized) return "restore";
    return Object.hasOwn(this.#own, name) ? this.#own[name].icon : COMMANDS[name].icon;
  }

  /** 켜고 끄는 명령이면 지금 켜졌는지, 아니면 undefined다. */
  pressed(name, at) {
    return Object.hasOwn(COMMANDS, name) ? COMMANDS[name].pressed?.(this.#view, at) : undefined;
  }

  /** 연결했지만 지금은 보일 것이 없는 명령 */
  idle(name) {
    return !Object.hasOwn(this.#own, name) && Boolean(COMMANDS[name]?.idle?.(this.#view));
  }

  isRunning(name) {
    return this.#running.has(name);
  }

  /** 실행했으면 true다. */
  run(name, at = null, source = "user") {
    if (!Object.hasOwn(COMMANDS, name) && !Object.hasOwn(this.#own, name)) throw new OmgrError("OPTION_INVALID", "command");
    if (!this.enabled(name, at, source)) {
      this.refused(name, at, source);
      return false;
    }
    if (Object.hasOwn(COMMANDS, name)) {
      const asked = this.#view.events.asked;
      COMMANDS[name].run(this.#view, this.#place(at), source, at);
      return !this.#view.events.waitsSince(asked);
    }
    this.#runOwn(name, this.#context(at, source));
    return true;
  }

  #runOwn(name, context) {
    const { keys, all, key, source } = context;
    const picked = keys.length > 0 ? keys.map((item) => ({ key: item })) : key === null ? [] : [{ key }];
    const record = (result) => this.#view.audit.record("command", result, {
      source, scope: name, count: all ? this.#view.snapshot.selectedCount : picked.length, targets: picked,
    });
    const failed = (error) => {
      record("failed");
      this.#view.handlerFailed(error);
      this.#view.say(this.#view.t("commandFailed", { label: this.label(name) }));
    };
    try {
      const result = this.#own[name].run(context);
      if (typeof result?.then !== "function") {
        record("done");
        return;
      }
      this.#running.add(name);
      if (!this.#view.disposed) this.#view.bar?.render();
      result.then(() => record("done"), failed).finally(() => {
        this.#running.delete(name);
        // 명령이 표의 옵션을 바꿨으면 새 화면이 이어받았다.
        if (!this.#view.disposed) this.#view.bar?.render();
      });
    } catch (error) {
      failed(error);
    }
  }
}
