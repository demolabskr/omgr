// 붙어 있는 표 하나의 화면. 떼면 버리고 다시 붙이면 새로 만든다.
// 상태는 핵심 로직의 snapshot()만 따르고, 여기서는 현재 페이지의 행과 DOM만 갖는다.

import { directionOf, isRtl } from "./direction.js";
import { GroupLayer, isHeadingKey } from "./group-layer.js";
import { isInner } from "./detail-grid.js";
import { TreeTrail } from "./tree-look.js";
import { dressLoading } from "./veil.js";
import { paintScreen } from "./watermark.js";
import { Levels } from "./levels.js";
import { TreeLayer } from "./tree-layer.js";
import { TreeMove } from "./tree-move.js";
import { flatten, RemoteTree } from "./tree-source.js";
import { accessDiffers, AccessLayer } from "./access.js";
import { closeActionMenu } from "./action-menu.js";
import { closeDialogs } from "./dialog.js";
import { QuietRefresh } from "./quiet-refresh.js";
import { Audit } from "./audit.js";
import { cellText, safeHref } from "./cell-kinds.js";
import { CellLayer, INTERACTIVE } from "./cell-layer.js";
import { GridClipboard } from "./clipboard.js";
import { BatchLayer } from "./batch-layer.js";
import { ConditionChips } from "./chips.js";
import { ColumnLayer } from "./column-layer.js";
import { Commands } from "./commands.js";
import { createComponents } from "./components.js";
import { ImportPanel } from "./import-panel.js";
import { JobNotices, JobPanel, jobTexts } from "./job-panel.js";
import { JobLayer } from "./jobs.js";
import { localExport } from "./local-export.js";
import { CardLayer } from "./cards.js";
import { forgetLabels, splitFixed } from "./condition-model.js";
import { ConditionPanel } from "./condition-panel.js";
import { ContextMenu } from "./context-menu.js";
import { codeOf, Core, isAccessCode, isLocked, OmgrError } from "./core.js";
import { button, h, isUsable, mark, setText, syncSelect } from "./dom.js";
import { EditBar } from "./edit-bar.js";
import { EditLayer } from "./edit-layer.js";
import { egressRule, FORMATS } from "./egress.js";
import { ExportPanel } from "./export-panel.js";
import { PrintLayer } from "./print-layer.js";
import { FillLayer } from "./fill-layer.js";
import { FormulaBar, LateBar } from "./formula-bar.js";
import { FormulaLayer } from "./formula-layer.js";
import { FindLayer } from "./find-layer.js";
import { FileEngine } from "./file-engine.js";
import { saveFormats } from "./format-rules.js";
import { chooseLayout, forDevice, formatsFor, forView, initialOf, layoutOf } from "./grid-state.js";
import { HelpDialog } from "./help.js";
import { COMMANDS } from "./keys.js";
import { Crowd } from "./crowd.js";
import { LiveLayer } from "./live.js";
import { maskRows, maskSign } from "./mask.js";
import { createTranslator } from "./messages.js";
import { localize, localizeItems } from "./options.js";
import { arrangeScreen, readItems } from "./options-screen.js";
import { appear } from "./motion.js";
import { Pager } from "./pager.js";
import { formatValue } from "./region.js";
import { RevealLayer } from "./reveal.js";
import { RowCache } from "./row-cache.js";
import { CHART, STREAM } from "./link.js";
import { CompareLayer } from "./compare.js";
import { PanelWindows } from "./panel-windows.js";
import { Panes } from "./panes.js";
import { RowLayer } from "./row-layer.js";
import { SearchBox } from "./search-box.js";
import { SettingsPanel } from "./settings-panel.js";
import { SidePanel } from "./side-panel.js";
import { sheetOf } from "./sheet-maker.js";
import { SizeLayer } from "./size.js";
import { LocalSource, ServerSource } from "./sources.js";
import { LoadingArea, StateArea } from "./states.js";
import { StatusBar } from "./status-bar.js";
import { Memory } from "./storage.js";
import { CommandBar } from "./toolbar.js";
import { Totals } from "./totals.js";
import { TouchHandle } from "./touch.js";
import { ViewLayer } from "./view-layer.js";
import { densityAllowed, rowHeight, ThemeLayer } from "./themes.js";

/** 조용한 갱신과 인쇄처럼 화면의 순번을 쓰지 않는 조회의 번호는 여기서부터 센다. */
const SIDE_REQUESTS = 2 ** 31;
const NEXT_SORT = { none: "asc", asc: "desc", desc: undefined };
/** 이 상태가 아니면 이전 행을 지운다. */
const ROWS_KEPT = new Set(["loading", "ready", "invalidKeys"]);
/** 서버가 볼 수 있는 열을 알려 준 상태 */
const ANSWERED = new Set(["ready", "empty", "noMatch", "invalidKeys"]);
/** 이보다 멀리 끌었다 놓으면 행을 누른 것으로 보지 않는다(px). */
const CLICK_DISTANCE = 5;
const TEXT_FIELD = "input:not([type=checkbox]):not([type=radio]), textarea";

/** 고른 셀에 초점이 있을 때만 듣는 명령 */
const RANGED = ["cut", "paste", "pasteFormulas", "clearCells", "fillDown", "fillRight"];
const HISTORY = ["undo", "redo"];
const PLACES = ["top", "bottom"];

const isId = (value) => typeof value === "number" || typeof value === "string";

function displayText(value) {
  return value === null || value === undefined ? "" : String(value);
}

/** 이 동작에 필요한 권한. 없는 동작은 언제나 할 수 있다. */
const NEEDS = { focus: "filter", search: "search", filter: "filter", condition: "filter", sort: "sort" };

const isMap = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

export class GridView {
  /** 요소가 보관하는 옵션. 다시 붙일 때도 이것을 쓴다. */
  #shared;
  #disposed = false;
  #paused = false;
  /** 조회를 시작한 횟수 */
  #loads = 0;
  #requests = {};
  /** 상세를 여는 요청 `{ key, controller, replaced }` */
  #opening = null;
  #notice = "";
  /** 일이 끝나면 지울 안내 */
  #tagged = null;
  /** 두 번 누르기의 첫 번에 누른 행의 키 */
  #clickedRow;
  #pressedAt = { x: 0, y: 0 };
  /** 다 그린 뒤에 알릴 실패의 코드 */
  #handlerFailed = null;
  /** 표시 함수가 실패한 횟수 */
  unshown = 0;
  /** 알린 선택 건수 */
  #saidCount = 0;
  #base;
  /** 새 결과를 그릴 때 맨 위에 둘 행 */
  #target = null;
  /** 마지막으로 체크한 행의 키. Shift를 누르고 체크하면 여기부터 고른다. */
  #anchorRow = null;
  #shiftCheck = false;
  /** 허용을 기다리며 미리 보여 준 배치를 되돌리는 함수 */
  #undoLayout = null;
  /** 볼 수 있는 열. 첫 응답 전에는 null이다. */
  #viewable = null;
  /** 옵션이 정한 열 배치. 보기와 초기화가 기준으로 쓴다. */
  #initialColumns;
  /** 마지막으로 자료를 받은 때 */
  loadedAt = null;
  /** 옵션과 마지막 응답의 권한. 조회하는 동안에는 앞선 값을 둔다. */
  permitted;
  /** 마지막으로 받은 응답의 조건과 결과 식별자 */
  answer = null;
  /** 다시 확인하기 전의 권한 */
  #seen = null;
  #maskValues;
  /** 앱이나 브라우저가 알린 연결 상태 */
  connection = "online";
  /** 표를 그리는 도중인지. 그리면서 다시 그리지 않게 한다. */
  rendering = false;
  /** 화면을 그대로 둔 채 다시 조회하는 일 */
  #quiet = new QuietRefresh({
    // 편집기가 열려 있거나 다른 조회가 진행 중이면 끝난 뒤에 한다.
    canStart: () => !this.#paused && !this.edits?.isOpen && this.snapshot.status !== "loading",
    // 실패했거나 조건이 비어 있는 화면은 조용히 고칠 것이 없다.
    run: (request) => !ANSWERED.has(this.snapshot.status) || this.#loadQuietly(request),
    // 받은 답을 반영하지 못했다. 보통의 조회가 같은 규칙으로 까닭을 알리게 한다.
    failed: () => this.reload(),
    idle: () => { if (!this.fetching) this.live.resume(); },
  });
  /** 마지막으로 알린 맨 위의 행과 알리기를 기다리는 중인지 */
  #topKey = null;
  #telling = false;
  /** 묶는 기준이 없어도 남아 있는 계층의 상태 */
  #tree = null;
  /** 옵션을 바꾸기 전에 보던 곳 */
  #place = null;

  /** 표가 덧쓴 방향과 그 전에 앱이 준 방향 */
  #turned = null;
  #ownDir = null;

  constructor(host, options, { GridCore, LocalTable, CellCore, ColumnCore, ViewportCore, fitPins, highlightAll, evaluateFormats, maskValues, EditCore, totalsOf, JobCore, SegmentCore, retryWait, placeOf, HistoryCore, fillSeries }, events) {
    this.host = host;
    this.wasm = { JobCore, SegmentCore, retryWait, placeOf, LocalTable };
    this.events = events;
    this.memory = new Memory(options.storage, () => this.#unstored());
    const { pageSize } = this.memory;
    this.#shared = options;
    // 찾은 이름의 기억이 다른 표나 다른 사용자의 표로 넘어가지 않도록 표마다 새 함수로 감싼다.
    options = { ...options, columns: options.columns.map((column) => (column.searchOptions
      ? { ...column, searchOptions: (...args) => column.searchOptions(...args) }
      : column)) };
    this.#base = options;
    this.#translate();
    this.evaluate = evaluateFormats;
    this.#maskValues = maskValues;
    this.access = new AccessLayer(this);
    this.audit = new Audit(() => this.options);
    const mask = (rows) => this.#maskAll(rows);
    if (options.rows) {
      // 요소가 보관하는 배열에도 원문을 남기지 않는다.
      const { tree } = options;
      const flat = tree?.form === "children" && !options.treeParents ? flatten(options.rows, tree.field, options.rowKey) : null;
      if (flat) {
        this.#shared.treeParents = flat.parents;
        options.treeParents = flat.parents;
      }
      const rows = mask(flat?.rows ?? options.rows);
      this.#shared.rows = rows;
      options.rows = rows;
    }
    this.cache = options.cache ? new RowCache(options.cache, options.storage) : null;
    const branched = !options.local && options.tree && options.tree.page !== "rows";
    this.source = options.local ? new LocalSource(options, LocalTable, mask, (error) => this.handlerFailed(error)) : branched ? new RemoteTree(options, { mask: (response) => this.#maskResponse(response) }) : new ServerSource(options, {
      mask: (response) => this.#maskResponse(response), cache: this.cache, sign: maskSign(options.columns), storable: (response) => this.#storable(response),
    });
    this.highlightAll = highlightAll;
    const remembered = options.pageSizes.includes(pageSize) ? { ...options, pageSize } : options;
    this.core = new Core(GridCore, remembered);
    // 떼었다 붙여도 앞서 받은 상위의 내역을 보인다.
    if (options.parent && this.#shared.parentValue) this.core.call("setOuter", options.parent.column, this.#shared.parentValue);
    this.snapshot = null;
    this.permitted = this.core.json("snapshot").permissions;
    this.commands = new Commands(this);
    this.components = createComponents(options.components, { icons: options.icons, failed: (error) => this.handlerFailed(error) });
    this.size = new SizeLayer(this);
    this.help = new HelpDialog(this);
    this.menu = new ContextMenu(this);
    this.views = options.views ? new ViewLayer(this) : null;
    this.files = new FileEngine();
    this.servedExports = options.exportServed ? this.#served(options) : null;
    if (options.exportLocal) {
      this.maker = localExport(this, this.servedExports);
      for (const name of ["prepareExport", "startExport", "getExportStatus", "downloadExport"]) this.#base[name] = (...args) => this.maker[name](...args);
      this.#translate();
    }
    this.group = options.group ? new GroupLayer(this) : null;
    this.#tree = options.tree || options.group ? new TreeLayer(this) : null;
    /** 계층에서 행을 옮긴다. */
    this.mover = options.tree?.move ? new TreeMove(this) : null;
    this.panel = new ExportPanel(this);
    this.printer = new PrintLayer(this);
    this.importer = new ImportPanel(this);
    this.reveals = new RevealLayer(this);
    this.cells = new CellLayer(this, CellCore);
    this.cards = options.cards ? new CardLayer(this) : null;
    if (options.split) this.panes = new Panes(this, { ColumnCore, ViewportCore, fitPins });
    const [pane] = this.panes?.list ?? [{ columns: new ColumnLayer(this, ColumnCore), rows: null }];
    this.pane = pane;
    pane.rows ??= new RowLayer(this, { ViewportCore, fitPins });
    this.trail = options.tree?.trail ? new TreeTrail(this) : null;
    this.levels = options.tree?.levels ? new Levels(this) : null;
    this.totals = new Totals(this, totalsOf);
    this.compare = options.compare ? new CompareLayer(this) : null;
    this.live = new LiveLayer(this);
    this.crowd = new Crowd(this);
    // 저장한 새 행이 받은 키. 표를 떼거나 다시 세워도 옮기기가 이어서 찾는다.
    this.landed = this.#shared.landed ??= new Map();
    this.formulas = options.formulas ? new FormulaLayer(this) : null;
    if (this.formulas && options.local) this.source.compute = (rows, fresh) => this.formulas.compute(rows, fresh);
    this.edits = options.editing ? new EditLayer(this, { EditCore, HistoryCore }, options.unsaved ?? null) : null;
    this.#shared.unsaved = null;
    this.batch = this.edits ? new BatchLayer(this) : null;
    this.fill = options.editing?.fill ? new FillLayer(this, fillSeries) : null;
    this.find = options.find ? new FindLayer(this) : null;
    this.jobs = options.jobs || options.exportConnected || options.importing ? new JobLayer(this, options.jobState ?? null) : null;
    this.#shared.jobState = null;
    this.themes = new ThemeLayer(host);
    this.#initialColumns = this.columns.state;
    this.#restoreLayout(options.initialLayout ?? this.memory.layout ?? {}, Boolean(options.initialLayout));
    this.#startAt(options);
    if (this.core.adjusted) this.#notice = this.t("stateAdjusted");
    this.#build();
    this.clipboard = this.#connectClipboard();
    globalThis.addEventListener("online", this.#onOnline);
    globalThis.addEventListener("offline", this.#onOffline);
    host.addEventListener("keydown", this.#onCommandKey);
    events.probe?.view(this);
  }

  get disposed() {
    return this.#disposed;
  }

  // 나눈 표에서는 마지막에 누른 영역의 것이다.
  get rows() {
    return this.pane.rows;
  }

  get columns() {
    return this.pane?.columns;
  }

  get scroll() {
    return this.pane?.scroll;
  }

  get table() {
    return this.pane?.table;
  }

  get head() {
    return this.pane?.head;
  }

  get pageCheck() {
    return this.pane.pageCheck;
  }

  /** 나눈 영역. 나누지 않았으면 하나다. */
  get #parts() {
    return this.panes?.list ?? [this.pane];
  }

  /** 앱이 준 내보내기 연결 함수 */
  #served({ prepareExport, startExport, getExportStatus, downloadExport }) {
    return { prepareExport, startExport, getExportStatus, downloadExport };
  }

  /** 첫 조회. 돌아온 상태가 없고 기본 보기를 쓸 수 있으면 그 보기로 연다. */
  start() {
    // 떼어 둔 동안 연결에 온 것은 이 화면이 받지 못했다.
    this.host[STREAM]?.rejoin();
    if (this.core.json("snapshot").status !== "denied") this.jobs?.start();
    if (!this.views || this.options.initialState || this.core.json("snapshot").status === "denied") {
      this.load();
      return;
    }
    this.commit();
    this.views.start();
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.host[CHART]?.leave();
    this.#abort();
    if (this.#turned !== null) {
      if (this.#ownDir === null) this.host.removeAttribute("dir");
      else this.host.setAttribute("dir", this.#ownDir);
    }
    // 다시 붙였을 때 저장하지 않은 입력과 표에서 고친 자료를 이어서 쓴다.
    this.#shared.unsaved = this.edits?.dispose() ?? null;
    this.#shared.jobState = this.jobs?.dispose() ?? null;
    this.jobPanel?.dispose();
    this.jobNotices?.clear();
    if (this.#shared.rows && this.source.touched) this.#shared.rows = [...this.source.known];
    this.live.dispose();
    this.crowd.dispose();
    this.find?.dispose();
    this.fill?.dispose();
    this.batch?.dispose();
    this.group?.dispose();
    this.#tree?.dispose();
    this.mover?.dispose();
    this.formulaBar?.dispose();
    this.formulas?.leave();
    this.totals.dispose();
    this.#quiet.dispose();
    this.events.cancelPending();
    this.reveals.dispose();
    this.panel.dispose();
    this.printer.dispose();
    this.importer.dispose();
    this.files.stop();
    closeDialogs(this.host);
    this.menu.dispose();
    for (const control of this.filterControls.values()) control.dispose?.();
    this.bar?.dispose();
    this.side?.dispose();
    this.compare?.dispose();
    this.views?.dispose();
    this.size.dispose();
    this.searchBox.dispose();
    this.conditions?.dispose();
    this.rows.dispose();
    this.cells.dispose();
    this.panes?.dispose();
    (this.panes?.list[0] ?? this.pane).columns.dispose();
    this.settings?.dispose();
    this.themes.dispose();
    this.source.dispose();
    this.clipboard.dispose();
    globalThis.removeEventListener("online", this.#onOnline);
    globalThis.removeEventListener("offline", this.#onOffline);
    this.host.removeEventListener("keydown", this.#onCommandKey);
    closeActionMenu(this.host);
    this.host.replaceChildren();
    delete this.host.dataset.status;
    delete this.host.dataset.copy;
    delete this.host.dataset.sizing;
    this.host.removeAttribute("data-unchecked");
    delete this.host.dataset.motion;
    delete this.host.dataset.edges;
    this.core.call("release");
    this.core.free();
  }

  // ── 반출 ─────────────────────────────────────────────────────

  /** 그 길로 내보낼 수 있는지와 한도. 옵션과 서버의 제한 가운데 좁은 쪽이다. */
  egress(name) {
    return egressRule(name, this.options.egress, this.access.egress);
  }

  /** 지금 만들 수 있는 파일의 형식. `exporting`이 없으면 XLSX 하나다. */
  get fileFormats() {
    return (this.options.exporting?.formats ?? FORMATS.slice(0, 1)).filter((name) => this.egress(name).allowed);
  }

  /** 화면에 보일 형식의 이름 */
  formatLabel(name) {
    const added = this.options.addedFiles.find(({ key }) => key === name);
    return added ? added.label : this.t(`format.${name}`);
  }

  /** 다른 표의 파일에 이 표를 시트로 넣는다. 이 표의 권한과 한도를 따른다. */
  async sheet({ values }) {
    const { status, columns, query, total } = this.snapshot;
    const rule = this.egress("xlsx");
    const keys = this.columns.visible.filter((key) => columns.includes(key) && this.columnsByKey.get(key).exportable);
    if (!this.options.local) throw new OmgrError("FEATURE_NOT_CONNECTED");
    if (!this.permitted.export || !rule.allowed || rule.reason === "required" || rule.approval || keys.length === 0) throw new OmgrError("EXPORT_DENIED");
    if (total > rule.max) throw new OmgrError("EXPORT_LIMIT");
    if (!["ready", "empty", "noMatch"].includes(status)) throw new OmgrError("EXPORT_SCOPE_CHANGED");
    this.audit.record("export", "done", { source: "api", count: total ?? 0, scope: "xlsx:all" });
    return (await sheetOf(this, { name: this.options.label, rows: total === 0 ? [] : this.source.exportRows({ query }), keys, values })).sheet;
  }

  // ── 가리기 ───────────────────────────────────────────────────

  #maskAll(rows, covers) {
    return maskRows(rows, this.options.columns, { maskValues: this.#maskValues, failed: (error) => this.handlerFailed(error), covers });
  }

  /** 저장한 답이나 갱신에서 볼 수 있는 값만 남기고, 표가 가리는 셀은 같은 규칙으로 가린다. */
  knownValues(values, key) {
    const { columns } = this.snapshot;
    const shown = Object.fromEntries(Object.entries(values).filter(([name]) => !this.columnsByKey.has(name) || columns.includes(name)));
    return this.#maskAll([shown], (row, column) => this.access.masked(key, column))[0];
  }

  /** 화면 밖에서 쓸 답의 행. 화면의 행과 같은 규칙으로 가린다. */
  maskedRows(response) {
    return this.#maskResponse(response).rows;
  }

  /** 그 행에 쓰는 열. 계층마다 다르게 정하지 않았으면 원래 열이다. */
  columnOf(key, name, row) {
    return this.levels?.columnOf(key, name, row) ?? this.columnsByKey.get(name);
  }

  valueText(column, value, row) {
    return cellText(column, value, row, this.cellContext);
  }

  /** 서버가 가린 셀을 알렸으면 그 셀만, 아니면 규칙이 있는 열을 모두 가린다. 이미 가린 값은 바뀌지 않는다. */
  #maskResponse(response) {
    if (!Array.isArray(response?.rows)) return response;
    const { rows, pinned } = response;
    const covers = this.#coversOf(response);
    return { ...response, rows: this.#maskAll(rows, covers), ...(Array.isArray(pinned) ? { pinned: this.#maskAll(pinned, covers) } : {}) };
  }

  /** 서버가 알린 가린 셀의 판정. 알리지 않았으면 undefined다. */
  #coversOf({ masked }) {
    const { rowKey } = this.options;
    if (Array.isArray(masked)) return (row, column) => masked.includes(column);
    if (isMap(masked)) return (row, column) => Array.isArray(masked[row[rowKey]]) && masked[row[rowKey]].includes(column);
    return undefined;
  }

  /** 가리는 규칙이 있는 열의 원문을 받은 응답은 기기에 보관하지 않는다. */
  #storable(response) {
    const covers = this.#coversOf(response);
    if (!covers) return true;
    const ruled = this.options.columns.filter(({ mask }) => mask !== null);
    const { rows, pinned } = response;
    return [...rows, ...(Array.isArray(pinned) ? pinned : [])].every((row) => ruled.every(({ key }) => !isMap(row) || row[key] === undefined || row[key] === null || row[key] === "" || covers(row, key)));
  }

  // ── 조회와 연결 함수 ──────────────────────────────────────────

  #begin(name) {
    this.#requests[name]?.abort();
    const controller = new AbortController();
    this.#requests[name] = controller;
    return controller.signal;
  }

  /** `replaced`면 앞선 일의 결과가 늦게 와도 쓰지 않는다. 잠시 멈춘 것이면 이미 연 상세는 연 것이다. */
  #abort({ replaced = true } = {}) {
    for (const controller of Object.values(this.#requests)) controller.abort();
    this.#quiet.supersede();
    this.#leaveDetail(replaced);
  }

  #leaveDetail(replaced) {
    const opening = this.#opening;
    if (!opening) return;
    this.#opening = null;
    opening.replaced = replaced;
    opening.controller.abort();
  }

  get paused() {
    return this.#paused;
  }

  get #list() {
    return this.options.paging !== "pages";
  }

  /** 처음 열 행의 위치. 한 목록이면 그 행이 든 구간부터 받는다. */
  #startAt({ initialRow, initialCell }) {
    if (initialCell) {
      // 상세를 열었던 셀로 한 번만 돌아간다.
      this.#place = { left: 0, ...initialCell, focused: true, nearest: true };
      this.#shared.initialCell = null;
    }
    if (!this.#list) {
      if (initialRow > 0) this.#target = { index: initialRow, offset: 0 };
      return;
    }
    const { page, pageSize } = this.core.json("state");
    const index = initialRow || (page - 1) * pageSize;
    this.#aim({ index, offset: 0 });
  }

  /** 다음 조회에서 그 행을 맨 위에 둔다. */
  #aim(target) {
    this.#target = target;
    if (this.#list) this.core.call("setPage", target ? this.#blockOf(target.index) : 1);
  }

  #blockOf(index) {
    return Math.floor(index / this.options.pageSize) + 1;
  }

  /** 보던 자리를 지키며 다시 조회한다. */
  reload({ drop = false } = {}) {
    this.#aim(this.rows.anchor);
    if (drop) this.rows.clear();
    return this.load();
  }

  /** 받은 행을 버리기 전에 고른 행의 판정을 남긴다. */
  keepRefusals() {
    this.access.remember(Object.keys(this.options.commands), this.snapshot ? this.pickedRows : [], (key) => this.isPicked(key));
  }

  async load() {
    if (this.#paused) {
      this.commit();
      return;
    }
    this.#loads += 1;
    this.keepRefusals();
    // 조건이나 쪽이 바뀌면 열어 둔 원문도 닫는다.
    this.reveals.hide();
    // 고치던 값은 확정하고 조회한다. 조건을 바꿔도 입력은 남는다.
    this.edits?.close({ leave: true });
    this.#quiet.supersede();
    const signal = this.#begin("load");
    this.rows.loader.reset();
    // 앞선 결과의 선택 확인은 새 결과에 쓸 수 없다. 조회를 마친 뒤 다시 확인한다.
    this.#requests.verify?.abort();
    let request;
    try {
      request = this.withCursor(this.core.json("beginLoad"));
    } catch (error) {
      // 권한 없음, 고치지 않은 조건이나 비어 있는 필수 조건이다. 요청하지 않고 지금 상태를 보여 준다.
      if (!(error instanceof OmgrError)) throw error;
      this.commit();
      if (this.snapshot?.status === "denied") this.audit.record("query", "denied", { source: this.#origin, code: this.snapshot.error });
      this.#quiet.resume();
      return;
    }
    let { requestId } = request;
    const pinnedKeys = this.rows.asked;
    if (pinnedKeys.length > 0) request.pinnedKeys = pinnedKeys;
    if (this.tree) request.tree = this.tree.request(request);
    this.commit();
    // 상태 이벤트를 받은 쪽에서 표를 떼거나 새로 조회했을 수 있다.
    if (signal.aborted) return;

    let answer;
    let code;
    let given = null;
    try {
      await this.formulas?.open();
      if (signal.aborted) return;
      this.source.renew?.();
      const progress = (value) => { if (!signal.aborted) this.loading.progress(value); };
      const response = await this.source.loadPage(request, { signal, progress });
      if (signal.aborted) return;
      given = response;
      answer = this.accept("acceptPage", requestId, response, request);
    } catch (error) {
      if (signal.aborted) return;
      code = codeOf(error);
      const { columns, permissions } = error ?? {};
      const known = Array.isArray(columns) && columns.every((key) => typeof key === "string");
      const outcome = this.core.call("failPage", requestId, code, known ? columns : undefined, isMap(permissions) ? JSON.stringify(permissions) : undefined);
      if (outcome !== "stale" && code === "QUERY_INVALID") this.access.adoptGlobal(permissions);
      answer = { outcome, accepted: false, path: error instanceof OmgrError ? error.path : null };
      // 서버의 기록을 찾을 수 있는 번호가 있으면 조회 순번보다 먼저 쓴다.
      if (isId(error?.requestId)) requestId = error.requestId;
    }
    if (answer.outcome === "reload") {
      // 볼 수 없게 된 열의 조건으로 찾은 행일 수 있다.
      this.rows.clear();
      await this.load();
      return;
    }
    if (answer.outcome !== "applied") return;
    if (answer.accepted) this.#adopt(given, { target: this.#target });
    // 쓸 수 없는 답의 행으로 편집과 수식을 바꾸지 않는다.
    else this.rows.load([], this.core.json("snapshot"), { target: this.#target });
    this.#target = null;
    this.#anchorRow = null;
    const source = this.#origin;
    this.commit({ requestId, code, path: answer.path });
    if (signal.aborted) return;
    this.#comeBack();
    if (this.snapshot.error) {
      const { error } = this.snapshot;
      this.audit.record("query", isAccessCode(error) ? "denied" : "failed", { source, code: code ?? error });
      this.#quiet.resume();
      return;
    }
    const { status, total, query } = this.snapshot;
    this.audit.record("query", "done", { source, count: total ?? undefined });
    this.events.emit("query", { source: this.#origin, status, total, page: query.page });
    this.#verify();
    this.tree?.locatePicked();
    this.#compareAccess();
    this.#resumeAll();
  }

  /** 받은 자료를 넣는다. `keep`이면 현재 셀과 펼친 행까지 지킨다. */
  #adopt(given, { target, keep = false }) {
    const { pinned, pinnedAt, summary, aggregates } = given;
    let { rows } = given;
    const all = [...rows, ...(Array.isArray(pinned) ? pinned : [])];
    const snapshot = this.core.json("snapshot");
    this.access.adopt(given, { rows: all });
    if (this.formulas) rows = this.formulas.adopt(rows, snapshot);
    this.tree?.adopt(given);
    this.edits?.adopt(all, snapshot);
    this.totals.adopt(aggregates);
    // 앱이 같은 배열을 고쳐 다시 줘도 새 응답으로 그린다.
    this.rows.load([...rows], snapshot, { pinned, pinnedAt, summary, target, keep });
    this.loadedAt = new Date();
    const { page: _, pageSize: __, ...asked } = this.asked;
    this.answer = { asked: JSON.stringify(asked), id: given.resultId ?? null };
    this.dropRefused();
    this.find?.stale({ fresh: true });
  }

  /** 찾기에서 받은 행을 가린다. 셀의 권한도 함께 받는다. */
  foundRows(rows, answer) {
    this.access.adopt({ access: answer.access ?? null, masked: answer.masked }, { fresh: false, rows });
    return this.#maskResponse({ ...answer, rows }).rows;
  }

  /** 새 자료를 받았으므로 미뤄 둔 저장과 갱신을 잇는다. */
  #resumeAll() {
    if (this.#disposed) return;
    this.edits?.resume();
    this.live.resume();
    this.#quiet.resume();
  }

  /** 답을 기다리는 조회가 있는지 */
  get fetching() {
    return this.#quiet.running || this.snapshot.status === "loading";
  }

  /** 화면을 비우거나 «불러오는 중»을 보이지 않고 다시 조회한다. 끝나면 이행한다. `reuse`면 받은 하위 행을 그대로 쓴다. */
  refreshQuietly({ reuse = false } = {}) {
    return this.#quiet.request({ reuse });
  }

  /** 실제로 조회하는 조건. 차트에서 고른 항목이 있으면 함께 든다. */
  get asked() {
    const { query, asked } = this.core.json("snapshot");
    return asked ?? query;
  }

  /** 다시 해야 하면 false다. */
  async #loadQuietly({ signal, reuse }) {
    if (this.#list) this.core.call("setPage", this.#blockOf(this.rows.anchor?.index ?? 0));
    const query = this.asked;
    const asked = JSON.stringify(query);
    const pinnedKeys = this.rows.asked;
    const extra = { ...this.withCursor({ cursor: this.core.call("cursorOf", query.page) }), ...(pinnedKeys.length > 0 ? { pinnedKeys } : {}), ...(this.tree ? { tree: this.tree.request(query, { reuse }) } : {}) };
    this.source.renew?.();
    let response;
    try {
      response = await this.source.loadPage({ requestId: this.sideRequest(), ...query, ...extra }, { signal, progress() {} });
    } catch (error) {
      if (signal.aborted) return true;
      const code = codeOf(error);
      // 권한이나 조건이 달라졌으면 보통의 조회가 화면을 고친다. 잠깐의 연결 문제로 보던 화면을 지우지 않는다.
      if (isAccessCode(code) || code === "QUERY_INVALID") this.reload();
      return true;
    }
    // 더 새로운 조회가 시작됐다.
    if (signal.aborted || this.#paused) return true;
    if (this.edits?.isOpen) return false;
    this.keepRefusals();
    const anchor = this.rows.anchor;
    if (this.#list) this.core.call("setPage", query.page);
    if (JSON.stringify(this.asked) !== asked) return false;
    const { requestId } = this.core.json("beginLoad");
    this.#requests.verify?.abort();
    const { outcome, accepted, path } = this.accept("acceptPage", requestId, response, query);
    if (outcome === "reload") {
      this.rows.clear();
      this.load();
      return true;
    }
    if (!accepted) {
      this.commit({ requestId, path });
      return true;
    }
    this.reveals.hide();
    this.#adopt(response, { target: anchor, keep: true });
    this.commit();
    if (signal.aborted) return true;
    this.#verify();
    this.tree?.locatePicked();
    this.edits?.resume();
    this.live.resume();
    return true;
  }

  /** 편집기를 닫았다. 미뤄 둔 조회를 잇는다. */
  editorClosed() {
    setTimeout(() => this.#quiet.resume());
  }

  /** `resumed`면 끊긴 동안의 변경을 이어 받았다. */
  setConnection(state, { resumed = false } = {}) {
    const before = this.connection;
    if (before === state) return;
    this.connection = state;
    // 끊긴 동안 만료된 잠금으로 고치거나, 지금 없는 사람을 보이지 않는다.
    if (state !== "online") {
      this.edits?.locks?.forget();
      this.crowd.drop();
      this.setLocks([]);
    }
    if (this.edits && this.options.editing.offline === "readonly") this.rows.redraw();
    this.live.connected(state);
    this.commit();
    if (state !== "online") return;
    if (!this.host[STREAM]) this.crowd.resend();
    // 끊긴 동안 권한과 자료가 바뀌었을 수 있으므로 다시 조회한 뒤 저장을 잇는다.
    if (this.snapshot.status === "failed") this.refresh("api");
    else if (!resumed || this.edits?.rows.length > 0 || this.edits?.offline) this.refreshQuietly();
  }

  /** 다른 사람이 가진 잠금 전부 */
  setLocks(locks) {
    if (!this.edits?.locks?.set(locks)) return;
    // 고칠 수 있는 셀의 모양이 달라진다.
    this.rows.redraw();
    this.crowd.repaint();
  }

  /**
   * 받은 답을 핵심 로직에 넘긴다. `name`은 그 메서드다. `accepted`일 때만 그 답의 행을 편집, 수식과 화면에 쓴다.
   * `asked`는 그 답의 조회 요청이다. `outcome`은 "applied", 그사이 새로 조회한 "stale", 다시 조회해야 하는 "reload"다. 답이 틀렸으면 `path`가 그 자리다.
   */
  accept(name, requestId, response, asked) {
    const outcome = this.core.call(name, requestId, this.#pageFacts(response, asked));
    const { status, error } = this.core.json("snapshot");
    // 키가 틀렸으면 행 동작만 막고 받은 행은 보인다.
    const refused = outcome === "invalid" || (outcome === "applied" && error !== null && status !== "invalidKeys");
    return { outcome, accepted: outcome === "applied" && !refused, path: refused ? this.#wrongAt(response, asked) : null };
  }

  #side = SIDE_REQUESTS;

  /** 화면의 조회 순번을 쓰지 않는 조회의 번호 */
  sideRequest() {
    this.#side += 1;
    return this.#side;
  }

  get #byCursor() {
    return this.options.paging === "cursor";
  }

  /** 커서로 이어 받는 표의 요청에는 첫 구간이라도 `cursor`를 적는다. */
  withCursor(request) {
    if (!this.#byCursor) {
      const { cursor: _, ...rest } = request;
      return rest;
    }
    return { ...request, cursor: request.cursor ?? null };
  }

  /** 지금 요청할 수 있는 구간인지 */
  canAsk(block) {
    return !this.#byCursor || block === 1 || this.core.call("cursorOf", block) !== undefined;
  }

  /** 그 구간 다음의 커서. 모르면 null이다. */
  cursorAfter(block) {
    return this.#byCursor ? this.core.call("cursorOf", block + 1) ?? null : null;
  }

  /** 커서로 이어 받는 중이라 전체 건수를 모르는지 */
  get uncounted() {
    return this.#byCursor && this.snapshot.total === null;
  }

  /** 행 값은 빼고 키와 건수만 넘긴다. */
  #pageFacts(response, asked) {
    const { rows, total, page, pageSize, resultId, next, columns = null, permissions = null, keysValid = true, roots, matched } = response ?? {};
    const readable = Array.isArray(rows) && rows.every((row) => typeof row === "object" && row !== null);
    const keys = readable ? rows.map((row) => (keysValid ? row[this.options.rowKey] : null) ?? null) : null;
    const strings = keys?.map((key) => (typeof key === "string" ? key : null)) ?? null;
    // 요청한 구간의 답이므로 쪽과 조회 번호는 적지 않아도 된다. `next`가 없으면 끝으로 보지 않고 틀린 답으로 본다.
    const place = this.#byCursor
      ? { page: page ?? asked.page, pageSize: pageSize ?? asked.pageSize, resultId: resultId ?? "", next: next === null || typeof next === "string" ? next : "" }
      : { page, pageSize, resultId };
    return JSON.stringify({ keys: strings, total, ...place, columns, permissions, ...(this.tree ? { roots, matched } : {}) });
  }

  /** 응답에서 처음 틀린 자리. 행의 값이나 키는 담지 않는다. */
  #wrongAt(response, asked) {
    const root = this.options.loadPage ? "loadPage" : "loadRows";
    if (!isMap(response)) return root;
    const { rows, total, page, pageSize, resultId, next, columns = null, permissions = null } = response;
    if (!Array.isArray(rows)) return `${root}.rows`;
    const at = rows.findIndex((row) => typeof row !== "object" || row === null);
    if (at >= 0) return `${root}.rows[${at}]`;
    const count = (value, least) => Number.isSafeInteger(value) && value >= least;
    const byCursor = this.#byCursor;
    const given = (value) => !byCursor || (value !== undefined && value !== null);
    const goesOn = next === null || (typeof next === "string" && next !== "" && next !== asked.cursor && rows.length === asked.pageSize);
    const wrong = Object.entries({
      total: !given(total) || count(total, 0), page: !given(page) || count(page, 1), pageSize: !given(pageSize) || count(pageSize, 1),
      resultId: !given(resultId) || typeof resultId === "string", next: !byCursor || goesOn,
      columns: columns === null || (Array.isArray(columns) && columns.every((key) => typeof key === "string")), permissions: permissions === null || isMap(permissions),
    }).find(([, right]) => !right);
    return wrong ? `${root}.${wrong[0]}` : null;
  }

  /** 복귀한 선택이 있으면 지금도 고를 수 있는지 확인한다. */
  async #verify() {
    const check = this.core.json("beginVerify");
    if (!check) return;
    const { requestId, keys, query } = check;
    const { verifySelection } = this.source;
    const signal = this.#begin("verify");
    let failure = null;
    if (!verifySelection) {
      this.core.call("failVerify", requestId);
    } else {
      try {
        const kept = await verifySelection.call(this.source, { keys, query }, { signal });
        if (signal.aborted) return;
        this.core.call("acceptVerified", requestId, JSON.stringify(kept ?? null));
      } catch (error) {
        if (signal.aborted) return;
        // 확인하는 사이 선택을 바꿔 쓸모없어진 요청이면 권한 오류라도 지금 화면에 적용하지 않는다.
        if (this.core.call("failVerify", requestId) !== "applied") return;
        failure = { code: codeOf(error), requestId: error?.requestId };
        if (isAccessCode(failure.code)) {
          this.loseAccess(failure.code, failure.requestId);
          return;
        }
      }
    }
    this.commit();
    if (failure) this.report(failure.code, failure.requestId);
  }

  #onOnline = () => {
    this.jobs?.resume();
    // 변경을 받는 연결이 있으면 그 연결이 이어졌을 때 알린다.
    if (this.host[STREAM]) return;
    if (this.connection === "offline") this.setConnection("online");
    else if (this.snapshot?.status === "failed" && this.snapshot.error === "NETWORK_ERROR") this.refresh();
    else if (this.edits?.offline) this.refreshQuietly();
  };

  #onOffline = () => this.setConnection("offline");

  // ── 행 동작 ───────────────────────────────────────────────────

  /** 그 행의 상세를 열 수 있는지. 받지 않은 행은 언제나 아니다. */
  mayOpen(key) {
    return this.snapshot.can.detail && !this.edits?.isUnsaved(key) && this.access.allows("detail", { key });
  }

  maySelect(key) {
    // 묶음의 줄은 그 아래의 행을 고르는 자리다. 행마다의 권한은 고를 때 본다.
    return this.snapshot.can.select && !this.edits?.isNew(key) && (isHeadingKey(key) ? this.tree !== null : this.access.allows("select", { key }));
  }

  mayCopy(key, column = null) {
    return this.snapshot.can.copy && this.access.allows("copy", { key, column });
  }

  /** 고를 수 없는 행이 선택에 들어 있으면 뺀다. 아직 받지 않은 행은 받을 때와 서버가 다시 본다. */
  dropRefused() {
    if (!this.access.varies("select")) return;
    const refused = this.pickedRows.filter((key) => !this.access.allows("select", { key }));
    if (refused.length > 0) this.core.call("selectRows", refused, false);
  }

  /** 지금 행을 누르면 할 일이 있는지 */
  canActivate() {
    const { can } = this.snapshot;
    switch (this.options.rowClick) {
      case "detail":
      case "newTab": return can.detail;
      case "select": return can.select;
      case "expand": return this.snapshot.status === "ready";
      default: return false;
    }
  }

  href(key) {
    if (!this.options.detailHref) return null;
    try {
      return safeHref(this.options.detailHref({ key }));
    } catch (error) {
      this.handlerFailed(error);
      return null;
    }
  }

  activateRow(number, event) {
    const key = this.rows.entry(number)?.key;
    if (key === undefined || !this.canActivate()) return;
    const { rowClick } = this.options;
    if (rowClick === "select") this.toggleRowAt(number, event.shiftKey);
    else if (rowClick === "expand") this.rows.toggleExpanded(key);
    else this.openDetail(key, { newTab: rowClick === "newTab" || event.ctrlKey || event.metaKey });
  }

  openDetail(key, { newTab = false, source = "user" } = {}) {
    if (!this.rows.has(key) || this.#opening?.key === key) return;
    if (!this.mayOpen(key)) {
      this.#refuseDetail(key, source);
      return;
    }
    this.events.guard("beforeDetail", { source, key }, () => this.#act(() => this.#openDetail(key, newTab, source)));
  }

  #refuseDetail(key, source, code) {
    // 조회하는 동안 잠시 열 수 없는 것은 거부가 아니다.
    if (code || !this.permitted.detail || !this.access.allows("detail", { key })) this.audit.record("detail", "denied", { source, code, targets: [{ key }] });
  }

  async #openDetail(key, newTab, source) {
    // 확인을 기다리는 사이 권한이나 목록이 바뀌었을 수 있다.
    if (!this.rows.has(key)) return;
    if (!this.mayOpen(key)) {
      this.#refuseDetail(key, source);
      return;
    }
    const done = () => {
      this.events.emit("detail", { source, key });
      this.audit.record("detail", "done", { source, targets: [{ key }] });
    };
    const href = this.href(key);
    if (newTab && href) {
      window.open(href, "_blank", "noopener");
      done();
      return;
    }
    if (!this.options.openDetail) {
      if (!href) return;
      done();
      location.assign(href);
      return;
    }
    this.#leaveDetail(true);
    const opening = { key, controller: new AbortController(), replaced: false };
    const { signal } = opening.controller;
    this.#opening = opening;
    try {
      await this.options.openDetail({ key, state: { ...this.readState(), cell: this.#openedAt(key) } }, { signal });
      if (!opening.replaced) done();
    } catch (error) {
      if (signal.aborted) return;
      const code = codeOf(error);
      if (isAccessCode(code) || code === "DETAIL_DENIED") this.#refuseDetail(key, source, code);
      else this.audit.record("detail", "failed", { source, code, targets: [{ key }] });
      if (isAccessCode(code)) {
        this.loseAccess(code, error?.requestId);
        return;
      }
      this.#notice = this.t("detailFailed");
      this.commit();
      this.report(code, error?.requestId);
    } finally {
      if (this.#opening === opening) this.#opening = null;
    }
  }

  /** 돌아왔을 때 초점을 둘 셀. 현재 셀이 다른 행에 있으면 그 행의 첫 셀이다. */
  #openedAt(key) {
    const { place } = this.cells;
    return { key, column: (place.key === key ? place.column : null) ?? this.columns.visible[0] };
  }

  // ── 열 배치와 화면 설정 ───────────────────────────────────────

  /** 체크박스와 펼침 단추가 있는 첫 칸의 너비 */
  get checkWidth() {
    if (!this.options.checkboxes) return 0;
    // 행 번호를 함께 적으면 그만큼 넓힌다.
    return (this.options.expands ? 72 : 40) + (this.options.formulas?.addresses ? 32 : 0);
  }

  /** 계층과 묶음을 맡는 부분. 묶는 기준이 하나도 없으면 여느 표와 같으므로 null이다. */
  get tree() {
    return this.group && !this.group.active ? null : this.#tree;
  }

  /** 묶는 기준이 바뀌었다. 첫 쪽부터 다시 조회한다. */
  regroup(source) {
    this.#tree.reset();
    this.#origin = source;
    this.core.call("setPage", 1);
    if (this.#list) this.#aim(null);
    this.load();
    this.events.emit("group", { source, ...this.group.state });
  }

  readState() {
    const row = this.rows.anchor?.index ?? this.#target?.index ?? 0;
    const state = this.core.json("state");
    const page = this.#list ? this.#blockOf(row) : state.page;
    // 보던 구간까지의 커서면 그 자리에서 열 수 있다.
    const cursors = state.cursors?.slice(0, page - 1);
    return { ...state, page, ...(cursors ? { cursors } : {}), scroll: { row }, layout: this.#layoutState(), ...(this.tree && this.snapshot?.status !== "denied" ? { tree: this.tree.state } : {}), ...(this.group && this.snapshot?.status !== "denied" ? { group: this.group.state } : {}) };
  }

  /** 보기에 저장하고 견줄 상태 */
  viewState() {
    return forView(this.readState(), { parent: this.options.parent, chart: this.host[CHART]?.state });
  }

  /** 차트를 붙이거나 떼거나 구성을 바꿨다. 단추와 보기의 «바뀜»을 맞춘다. */
  chartChanged() {
    if (this.#disposed || !this.snapshot) return;
    this.bar?.render();
    this.bar?.fit();
    this.views?.render();
  }

  /** 닫은 패널을 연 단추로 돌아간다. */
  focusCommand(name) {
    if (!this.bar?.focus(name)) this.scroll.focus({ preventScroll: true });
  }

  #layoutState() {
    return layoutOf({
      density: this.density, theme: this.theme, viewable: this.snapshot?.status === "denied" ? null : this.#viewable,
      columns: this.#parts[0].columns.state, pins: this.rows.savedPins, formats: this.formats, ownFormats: this.options.formats,
      split: this.panes?.saved, compare: this.compare?.state,
    });
  }

  #remember() {
    if (this.snapshot?.status === "denied") return;
    const layout = forDevice(this.#layoutState());
    this.memory.layout = this.#viewable === null ? { ...this.memory.layout, ...layout } : layout;
  }

  /** 서식 조건에는 자료의 값이 들어간다. 로그인만 풀린 때에는 기기의 설정을 남긴다. */
  #forgetFormats() {
    this.formats = this.options.formats;
    const { formats, ...layout } = this.memory.layout ?? {};
    if (formats && this.snapshot.error !== "SESSION_EXPIRED") this.memory.layout = layout;
  }

  /** 볼 수 있는 열의 서식만 돌려준다. */
  readFormats() {
    return formatsFor(this.formats, this.#viewable);
  }

  /** 남긴 배치를 화면에 옮긴다. `given`은 앱이 준 상태다. */
  #restoreLayout(saved, given = false) {
    const { options } = this;
    const { columns, pins, split, compare, density, theme, formats } = chooseLayout(saved, options, { given });
    this.rows.setPins(pins);
    try {
      if (columns) this.#parts[0].columns.restore(columns);
    } catch (error) {
      if (!(error instanceof OmgrError)) throw error;
    }
    if (this.panes) {
      this.panes.hold();
      if (this.panes.change(split ?? { ...options.split, others: [] }) && this.scroll?.isConnected) this.#rebuild();
    }
    this.compare?.restore(compare);
    Object.assign(this, { density, theme, formats });
  }

  /** 화면을 나누거나 합친다. 적지 않은 것은 그대로 둔다. */
  setSplit(split, source = "api") {
    const { panes } = this;
    this.confirmLayout("split", null, () => {
      const direction = panes.state.direction;
      this.rows.hold();
      panes.hold();
      if (!panes.change(split)) return false;
      if (direction !== panes.state.direction || split.columns !== undefined) this.#rebuild();
      return undefined;
    }, { source });
  }

  /** 카드와 표 가운데 보일 것을 정한다. `"auto"`면 화면의 너비를 따른다. */
  setCards(mode, source = "api") {
    if (!this.cards.set(mode)) return;
    this.commit();
    const { current } = this.cells.snapshot;
    if (current) this.rows.reveal(current.row, current.column);
    this.events.emit("layout", { source, kind: "cards" });
  }

  /** 분할선을 옮겼다. */
  paneMoved(source) {
    this.panes.relayout();
    this.#remember();
    this.events.emit("layout", { source, kind: "split" });
  }

  /** 비교를 열고 닫거나 대상, 기준과 보는 방법을 바꿨다. */
  compareChanged(source) {
    this.#remember();
    this.bar?.render();
    this.bar?.fit();
    this.views?.render();
    this.events.emit("compare", { source, ...this.compare.state });
  }

  /** 아직 허용받지 않은 미리 보기를 되돌린다. */
  settleLayout() {
    this.columns.cancelDrag();
    const undo = this.#undoLayout;
    this.#undoLayout = null;
    undo?.();
  }

  /**
   * 배치를 바꾸는 동작은 모두 여기를 거친다. `run`이 false를 돌려주면 바뀐 것이 없다.
   * `undo`는 허용받기 전에 미리 보여 준 모습을 되돌린다. `run`은 청할 때의 영역의 열을 받는다.
   */
  confirmLayout(kind, key, run, { undo = null, source = "user" } = {}) {
    this.settleLayout();
    this.#undoLayout = undo;
    // 확인을 기다리는 사이 나눈 표의 다른 영역을 눌러도 청한 영역을 바꾼다.
    const { pane } = this;
    const { columns } = pane;
    const { allowed } = columns;
    const detail = { source, kind, ...(key === null ? {} : { key }) };
    const stop = () => {
      this.settleLayout();
      this.commit();
    };
    this.events.guard("beforeLayout", detail, () => {
      // 확인을 기다리는 사이 볼 수 있는 열이 바뀌었으면 처음 보던 이웃과 다르다. 그 영역이 없어졌을 수도 있다.
      if ((allowed !== "" && allowed !== columns.allowed) || !this.#parts.includes(pane)) {
        stop();
        return;
      }
      this.#undoLayout = null;
      const changed = run(columns) !== false;
      if (changed) this.#remember();
      this.commit();
      if (changed) this.events.emit("layout", detail);
    }, { stop });
  }

  arrangeColumns(kind, key, name, ...args) {
    this.confirmLayout(kind, key, (columns) => this.#arrange(columns, name, args));
  }

  arrangeFromApi(kind, key, name, ...args) {
    this.confirmLayout(kind, key, (columns) => this.#arrange(columns, name, args), { source: "api" });
  }

  #arrange(columns, name, args) {
    return name === "fit" ? columns.fit(...args) : columns.change(name, ...args);
  }

  moveColumn(key, neighbor, after) {
    const item = (name) => {
      if (this.columnsByKey.has(name)) return { column: name };
      if (this.groupsByKey.has(name)) return { group: name };
      throw new OmgrError("OPTION_INVALID", "columns");
    };
    let moved = false;
    this.confirmLayout("move", key, (columns) => (moved = columns.change("moveTo", item(key), item(neighbor), after)), { source: "api" });
    return moved;
  }

  showAllColumns() {
    this.confirmLayout("hide", null, (columns) => {
      const hidden = columns.snapshot.items.filter((item) => item.kind === "column" && item.hidden);
      return hidden.map(({ key }) => columns.change("setHidden", key, false)).includes(true);
    });
  }

  setDensity(density, source = "user") {
    this.confirmLayout("density", null, () => {
      if (density === this.density) return false;
      this.density = density;
      return true;
    }, { source });
  }

  setTheme(theme, source = "user") {
    this.confirmLayout("theme", null, () => {
      if (theme === this.theme) return false;
      this.theme = theme;
      return true;
    }, { source });
  }

  setFormats(formats, source = "user") {
    this.confirmLayout("formats", null, () => { this.formats = formats; }, { source });
  }

  /** 열의 배치만 처음으로 돌린다. */
  resetColumns(source = "user") {
    this.confirmLayout("reset", null, (columns) => columns.change("reset"), { source });
  }

  resetColumn(key, source = "user") {
    let done = false;
    this.confirmLayout("reset", key, (columns) => (done = columns.change("resetColumn", key)), { source });
    return done;
  }

  /** 열, 조건, 단축키, 높이와 패널까지 처음으로 돌린다. 저장한 보기는 남는다. */
  resetAll(source = "user") {
    this.confirmLayout("reset", null, (columns) => {
      this.memory.clear();
      this.cache?.clear();
      columns.change("reset");
      this.#restoreLayout({});
      this.cells.readKeys();
      this.size.reset();
      this.side?.reset();
      this.views?.reset();
      this.#tree?.reset();
      this.group?.reset();
      // 기억할 것을 지운 뒤 다시 저장하지 않도록 조건은 다음 차례에 초기화한다.
      queueMicrotask(() => {
        if (this.#disposed) return;
        this.reset(source, { pageSize: true });
        // 조건이 처음과 같으면 다시 조회하지 않으므로 펼침만 따로 그린다.
        if (this.tree) this.refreshQuietly({ reuse: true });
      });
    }, { source });
  }

  /** 보기에 쓰는 상태. 응답을 받기 전에도 열의 배치를 담는다. */
  fullState() {
    const state = this.readState();
    return { ...state, layout: { ...state.layout, columns: this.#parts[0].columns.state, pins: this.rows.savedPins } };
  }

  /** 옵션의 처음 값. `readState()`와 모양이 같다. */
  initialSettings() {
    const chart = this.host[CHART];
    return initialOf(this.options, {
      columns: this.#initialColumns, split: this.panes?.read(this.options.split), compare: this.compare?.initial,
      ...(this.#tree ? { tree: this.#tree.initial } : {}), ...(this.group ? { group: this.group.initial } : {}), ...(chart ? { chart: chart.initial } : {}),
    });
  }

  /** 저장한 보기를 적용하고 첫 쪽부터 조회한다. */
  applyState({ search, filters, condition = null, sort, pageSize, layout, tree, group, chart, blocked = false }) {
    this.settleLayout();
    this.searchBox.dropped();
    this.group?.restore(group);
    this.#tree?.restore(tree);
    this.core.call("applyView", JSON.stringify({ version: 2, search, filters, condition, sort, page: 1, pageSize, selection: { all: false, keys: [] }, blocked }));
    // 지금 화면에서 고를 수 없는 행 높이는 옵션의 값으로 둔다.
    const { density: kept } = layout ?? {};
    const density = kept === this.density || densityAllowed(kept, this.options.settings, this.options.density) ? kept : this.options.density;
    this.#restoreLayout({ ...layout, density, theme: this.theme, formats: saveFormats(this.formats, this.options.columns.map(({ key }) => key), this.options.formats) }, true);
    this.#remember();
    this.#notice = "";
    if (this.#list) this.#aim(null);
    if (chart) this.host[CHART]?.restore(chart);
    this.load();
  }

  resetLayout(source = "user") {
    this.confirmLayout("reset", null, (columns) => {
      columns.change("reset");
      this.#restoreLayout({});
    }, { source });
  }

  // ── 고정 ─────────────────────────────────────────────────────

  /**
   * 고정을 바꾼다. `run`은 바뀐 것이 있는지 돌려준다. 한도를 넘으면 앞선 고정으로 되돌리고 알린다.
   * 실제로 바뀌었으면 true다. 확인을 기다리는 중이면 false다.
   */
  #pin(key, run, source, { adding = true, rows: byRow = false } = {}) {
    const loads = this.#loads;
    let done = false;
    this.confirmLayout("pin", key, (columns) => {
      // 확인을 기다리는 사이 다시 조회했으면 고정하려던 행이 아닐 수 있다.
      if (byRow && this.#loads !== loads) return false;
      const [placed, rows] = [columns.backup, this.rows.pins];
      const back = () => {
        columns.restore(placed);
        this.rows.setPins(rows);
      };
      // 접어 둔 채로 고정하면 아무 일도 없는 것처럼 보인다.
      if (adding && rows.collapsed) {
        this.rows.setPins({ ...rows, collapsed: false });
        columns.refit();
      }
      if (run(columns) === false) {
        back();
        return false;
      }
      if (adding && (columns.pinsOver || this.rows.pinsOver)) {
        back();
        this.#notice = this.t("pinLimit");
        return false;
      }
      this.#notice = "";
      done = true;
      return true;
    }, { source });
    return done;
  }

  /** `side`는 "left", "right"나 null(해제)이다. */
  pinColumns(keys, side, source = "user") {
    return this.#pin(keys.length === 1 ? keys[0] : null, (columns) => columns.change("pin", keys, side), source, { adding: side !== null });
  }

  /** `side`는 "top", "bottom"이나 null(해제)이다. 받은 행만 고정할 수 있다. */
  pinRows(keys, side, source = "user") {
    return this.#pin(keys.length === 1 ? keys[0] : null, () => this.#setPinnedRows(keys, side), source, { adding: side !== null, rows: side !== null });
  }

  #setPinnedRows(keys, side) {
    if (side !== null && !keys.every((key) => this.rows.has(key) && !this.edits?.isNew(key))) return false;
    const { pins } = this.rows;
    const rest = (zone) => pins[zone].filter((key) => !keys.includes(key));
    const next = { top: rest("top"), bottom: rest("bottom") };
    if (side !== null) next[side].push(...keys);
    this.rows.setPins(next);
    return JSON.stringify(pins) !== JSON.stringify(this.rows.pins);
  }

  /** 앞의 열과 위의 행을 그 수만큼만 고정한다. */
  pinFirst({ columns: count = 0, rows = 0 }, source = "user") {
    const keys = rows > 0 ? this.rows.keysBetween(0, Math.min(rows, this.rows.count) - 1) : [];
    if (keys === null) {
      this.#tell("rangeUnloaded");
      return false;
    }
    return this.#pin(null, (columns) => {
      const { visible, left } = columns.snapshot;
      const shown = visible.slice(0, count);
      const freed = visible.slice(0, left);
      const before = JSON.stringify([columns.backup, this.rows.pins]);
      if (freed.length > 0) columns.change("pin", freed, null);
      if (shown.length > 0) columns.change("pin", shown, "left");
      this.rows.setPins({ top: keys, bottom: this.rows.pins.bottom.filter((key) => !keys.includes(key)) });
      return JSON.stringify([columns.backup, this.rows.pins]) !== before;
    }, source, { rows: keys.length > 0 });
  }

  /** 현재 셀보다 왼쪽의 열과 위쪽의 행을 고정한다. */
  freezeAtCell(source = "user") {
    const { current } = this.cells.snapshot;
    if (!current) {
      this.#tell("pinNeedsCell");
      return false;
    }
    return this.pinFirst({ columns: current.column, rows: current.row }, source);
  }

  /** 필수 고정은 남는다. */
  unpinAll(source = "user") {
    return this.#pin(null, (columns) => {
      const pinned = columns.snapshot.items.filter(({ pin }) => pin).map(({ key }) => key);
      const freed = pinned.length > 0 && columns.change("pin", pinned, null);
      const before = JSON.stringify(this.rows.pins);
      this.rows.setPins({ top: [], bottom: [] });
      return freed || JSON.stringify(this.rows.pins) !== before;
    }, source, { adding: false });
  }

  /** 고정을 풀지 않고 잠시 원래 자리로 돌려보낸다. */
  setPinsCollapsed(collapsed, source = "user") {
    return this.#pin(null, (columns) => {
      if (this.rows.pins.collapsed === collapsed) return false;
      this.rows.setPins({ ...this.rows.pins, collapsed });
      columns.refit();
      return true;
    }, source, { adding: false });
  }

  /** 받은 행 가운데 고른 것 */
  get pickedRows() {
    const keys = [...this.rows.keys()];
    const flags = this.core.call("selected", keys);
    return keys.filter((_, index) => flags[index] === 1);
  }

  /** 받지 않은 행까지 골랐는지 */
  isPicked(key) {
    return this.core.call("selected", [key])[0] === 1;
  }

  #pinPicked() {
    const keys = this.pickedRows;
    const { top, bottom } = this.rows.pins;
    const pinned = keys.every((key) => top.includes(key) || bottom.includes(key));
    this.pinRows(keys, pinned ? null : "top");
  }

  /** 고정을 맞춘 뒤 행 계층이 부른다. */
  pinsFitted() {
    const { collapsed, top, bottom } = this.rows.pins;
    const { released, items } = this.columns.snapshot;
    const some = top.length + bottom.length > 0 || items.some(({ pin }) => pin);
    const count = released.length + this.rows.released.length;
    this.pinNote.hidden = !(some && collapsed) && count === 0;
    setText(this.pinText, collapsed ? this.t("pinsCollapsed") : count > 0 ? this.t("pinsReleased", { count }) : "");
    this.pinExpand.hidden = !collapsed;
  }

  // ── 이동 ─────────────────────────────────────────────────────

  scrollToRow(index) {
    return this.rows.scrollTo(index);
  }

  /** 받은 행만 찾는다. */
  scrollToKey(key) {
    return this.rows.scrollTo(this.rows.indexOf(key));
  }

  /** 도구 모음에서 여닫는 창. 옆 패널에도 같은 화면을 넣는다. */
  windows = new PanelWindows(this, {
    settings: { tab: "columns", now: () => this.settings },
    views: { tab: "views", now: () => this.views },
    jobs: { tab: "jobs", now: () => this.jobs && this.jobPanel },
  });

  /** 작업 목록과 알림이 함께 쓰는 글자 만들기 */
  get jobTexts() {
    return jobTexts(this);
  }

  /** 자료, 선택과 보던 자리를 두고 배치만 바꾼다. */
  setLayout(layout) {
    Object.assign(this.#base, arrangeScreen(layout, this.#base.ownPanel));
    this.#rebuild();
  }

  /** 표의 크기를 정하는 방식이 바뀌었다. 보던 행을 맨 위에 둔다. */
  resized(anchor) {
    for (const { rows } of this.#parts) rows.remeasure();
    this.commit();
    if (anchor) this.rows.scrollTo(anchor.index);
  }

  /** 줄이 오른쪽에서 시작하는지. 페이지의 방향을 이어받으므로 그때마다 읽는다. */
  get rtl() {
    return isRtl(this.host);
  }

  /** 앱이 표에 준 방향은 두고, 언어나 옵션으로 정한 방향만 덧쓴다. */
  #turn() {
    const { direction, locale } = this.options;
    const next = direction !== "auto" ? direction : directionOf(locale) === "rtl" ? "rtl" : null;
    if (next === this.#turned) return;
    if (this.#turned === null) this.#ownDir = this.host.getAttribute("dir");
    this.#turned = next;
    const value = next ?? this.#ownDir;
    if (value === null) this.host.removeAttribute("dir");
    else this.host.setAttribute("dir", value);
  }

  #translate() {
    this.options = localize(this.#base);
    this.#turn();
    this.t = createTranslator(this.options.messages, this.options.locale);
    this.cellContext = {
      t: this.t, locale: this.options.locale, region: this.options.region, format: (column, value, row) => this.format(column, value, row),
      failed: (error, path) => this.showFailed(error, path), appear: this.appear,
    };
    this.columnsByKey = new Map(this.options.columns.map((column) => [column.key, column]));
    this.groupsByKey = new Map();
    const collect = (groups) => groups.forEach((group) => {
      if (typeof group === "string") return;
      this.groupsByKey.set(group.key, group);
      collect(group.children);
    });
    collect(this.options.columnGroups);
  }

  /** 조건, 선택과 받은 행은 두고 화면만 새 언어로 다시 만든다. */
  setLocale({ locale, messages, region }) {
    Object.assign(this.#base, { locale, messages, region });
    this.#notice = "";
    this.#rebuild();
  }

  /** 화면을 다시 만든다. 열려 있던 창과 스크롤 위치를 되살린다. */
  #rebuild() {
    this.edits?.close({ leave: true });
    // 가져오던 일은 접어 두었다가 새 언어로 다시 연다. 나머지 창은 그만둔 것으로 하고 닫는다.
    const unfold = this.importer.fold();
    closeDialogs(this.host);
    const { opened } = this.windows;
    const side = this.side?.current ?? null;
    this.#translate();
    // 방향이 바뀌면 좌우 화살표의 뜻도 바뀐다.
    this.cells.readKeys();
    this.menu.dispose();
    for (const control of this.filterControls.values()) control.dispose?.();
    this.searchBox.dispose();
    this.conditions?.dispose();
    this.settings?.dispose();
    this.bar?.dispose();
    this.side?.dispose();
    this.panel.build();
    this.printer.dispose();
    this.formulas?.relabel();
    this.rows.collapseAll();
    this.#tree?.relabel();
    this.group?.relabel();
    this.rows.hold();
    const { scrollLeft } = this.scroll;
    this.panes?.hold();
    const active = this.host.getRootNode().activeElement;
    const inside = active !== this.host && this.host.contains(active);
    this.#build();
    this.windows.restore(opened);
    if (side) this.side?.open(side, { keep: false, focus: false });
    this.commit();
    if (this.panes) this.panes.resume();
    else this.scroll.scrollLeft = scrollLeft;
    if (inside && !this.host.contains(this.host.getRootNode().activeElement)) this.scroll.focus({ preventScroll: true });
    unfold();
  }

  // ── 상태 변경 ────────────────────────────────────────────────

  /** 마지막으로 조회를 일으킨 쪽 */
  #origin = "api";

  /** 조건을 바꾸고 필요할 때만 조회한다. `kind`는 처리기에 알릴 동작의 종류다. */
  change(kind, name, args, { source = "user", force = false, first = null } = {}) {
    const denied = (error) => {
      if (error.code === "ACCESS_DENIED") this.audit.record("query", "denied", { source, code: error.code, scope: kind });
      return error;
    };
    if (this.permitted[NEEDS[kind]] === false) throw denied(new OmgrError("ACCESS_DENIED"));
    // 새 동작은 확인을 기다리던 검색을 대신한다.
    if (kind !== "search") this.searchBox.dropped();
    const run = () => {
      this.#origin = source;
      const before = first?.() ?? false;
      let reload;
      try {
        reload = this.core.call(name, ...args) || before;
      } catch (error) {
        throw denied(error);
      }
      this.#notice = "";
      if (kind === "pageSize" && source === "user") this.memory.pageSize = args[0];
      if (reload || force) {
        // 조건이 바뀌었으면 처음부터 본다.
        if (this.#list) this.#aim(null);
        this.load();
      } else this.commit();
    };
    this.events.guard("beforeQuery", { source, kind }, source === "user" ? () => this.#act(run) : run, {
      stop: () => {
        this.searchBox.dropped();
        this.commit();
      },
    });
  }

  /** 상위 표에서 고른 행의 키를 받는다. 비었으면 결과를 지우고 기다린다. */
  setParent(keys) {
    const { parent } = this.options;
    if (!parent) throw new OmgrError("FEATURE_NOT_CONNECTED");
    const value = keys.length === 0 ? undefined : parent.many ? JSON.stringify(keys) : keys[0];
    if (this.core.json("state").filters[parent.column] === value) return false;
    // 새 상위의 이름 옆에 앞선 상위의 내역이 보이지 않게 한다.
    this.events.cancel("beforeQuery");
    this.searchBox.dropped();
    this.rows.clear();
    this.source.parentChanged?.();
    this.#origin = "api";
    this.core.call("setOuter", parent.column, value);
    this.#shared.parentValue = value;
    this.#notice = "";
    if (this.#list) this.#aim(null);
    this.load();
    return true;
  }

  goTo(page, source = "user") {
    if (!this.#list) this.change("page", "setPage", [page], { source });
    else if (Number.isSafeInteger(page) && page > 0) this.scrollToRow((page - 1) * this.options.pageSize);
    else throw new OmgrError("QUERY_INVALID");
  }

  refresh(source = "user") {
    this.events.guard("beforeQuery", { source, kind: "refresh" }, () => {
      this.#origin = source;
      this.#notice = "";
      this.compare?.renew();
      this.source.invalidate();
      this.reload();
    });
  }

  /** 브라우저 처리에서 자료 전체를 바꾼다. */
  setRows(rows, how) {
    if (!this.options.local) throw new OmgrError("FEATURE_NOT_CONNECTED");
    this.source.setRows(rows, how);
    this.#notice = "";
    this.reload();
  }

  /** 저장한 변경까지 반영한 행. 받지 않았으면 undefined다. */
  rowOf(key) {
    const row = this.rows.rowOf(key);
    return this.edits?.shown(key, row) ?? row;
  }

  /** 표를 다시 세우기 전에 가로 위치, 현재 셀과 초점을 적어 둔다. */
  leavePlace() {
    const active = this.host.getRootNode().activeElement;
    const { key, column } = this.cells.place;
    return { left: this.scroll.scrollLeft, key, column, focused: this.scroll.contains(active), list: this.views?.list ?? null };
  }

  returnTo(place) {
    this.#place = place;
    this.views?.reopen(place.list);
  }

  /** 첫 결과를 그린 뒤 한 번 돌아간다. */
  #comeBack() {
    const place = this.#place;
    this.#place = null;
    if (!place) return;
    this.scroll.scrollLeft = place.left;
    if (place.key === null || place.column === null) return;
    let [row, column] = [this.rows.locate(place.key), this.columns.visible.indexOf(place.column)];
    if (place.nearest && (row < 0 || column < 0)) {
      // 그사이 없어졌다. 긴 목록에서는 보던 자리를 지킨다.
      if (row < 0) row = this.#list ? this.rows.firstShown : 0;
      column = Math.max(column, 0);
      if (this.rows.entry(row) === undefined) return;
    }
    if (row < 0 || column < 0) return;
    // 그사이 다른 곳을 쓰고 있으면 초점을 뺏지 않는다.
    const free = [null, document.body].includes(document.activeElement);
    this.cells.resume({ row, column }, place.focused && free);
  }

  pause() {
    this.#paused = true;
    this.reveals.hide();
    this.#abort({ replaced: false });
    this.rows.loader.reset();
    this.panel.dispose();
    this.printer.dispose();
  }

  resume() {
    if (!this.#paused) return;
    this.#paused = false;
    this.jobs?.resume();
    this.reload();
  }

  /** 행 선택. `name`은 핵심 로직의 메서드다. */
  select(name, args = [], detail = {}, source = "user") {
    // 연동 선택에서는 상위 행이 아니라 맨 아래 행을 고른다.
    if (this.tree?.linked && ["selectAll", "togglePage"].includes(name)) {
      this.tree.pickAll(name === "selectAll" || args[0], { whole: name === "selectAll" }, source);
      return;
    }
    if (this.tree?.linked && name === "toggleRow" && this.tree.isBranch(args[0])) {
      this.tree.toggleBranch(args[0], source);
      return;
    }
    const listed = () => JSON.stringify([this.asked, this.#list ? this.rows.store.result : this.snapshot.pageKeys]);
    const target = listed();
    const run = () => {
      // 확인을 기다리는 사이 목록이 바뀌었으면 고르려던 행이 아니다. 해제는 그대로 한다.
      if (name !== "clearSelection" && listed() !== target) return;
      this.#notice = "";
      this.core.call(name, ...args);
      this.tree?.chosen(name, detail.keys);
      this.dropRefused();
      this.commit();
      this.events.emit("select", { source, ...detail, count: this.snapshot.selectedCount, all: this.snapshot.allSelected });
    };
    this.events.guard("beforeSelect", { source, ...detail }, source === "user" ? () => this.#act(run) : run, { stop: () => this.commit() });
  }

  /** 행 번호로 고른다. `range`면 마지막으로 고른 행부터 이 행까지다. */
  toggleRowAt(number, range = false, source = "user") {
    const key = this.rows.entry(number)?.key;
    if (key === undefined || !this.maySelect(key)) return;
    const anchor = this.#anchorRow;
    const from = anchor === null ? -1 : this.rows.locate(anchor);
    this.#anchorRow = key;
    if (!range || anchor === null) {
      this.select("toggleRow", [key], { keys: [key] }, source);
      return;
    }
    const keys = from < 0 ? null : this.rows.keysBetween(from, number);
    if (!keys) {
      this.#anchorRow = anchor;
      // 고르지 않은 행이 섞인 줄 모르고 쓰는 일을 막는다.
      this.#tell("rangeUnloaded");
      return;
    }
    const leaves = this.tree?.linked ? keys.filter((name) => !this.tree.isBranch(name)) : keys;
    this.select("selectRows", [leaves, this.core.call("selected", [key])[0] !== 1], { keys: leaves });
  }

  /** 고를 수 없는 행을 단축키나 API로 고르려 한 시도를 남긴다. */
  refusedSelect(key, source = "user") {
    if (key === undefined || !this.rows.has(key) || this.maySelect(key)) return;
    this.audit.record("command", "denied", { source, scope: "toggleRow", targets: [{ key }] });
  }

  #tell(name, values) {
    this.#notice = this.t(name, values);
    this.commit();
  }

  /** 머리글의 체크박스. 한 목록에서는 검색 결과 전체를 고르거나 푼다. */
  #toggleAll() {
    const { checked } = this.pageCheck;
    if (!this.#list || this.tree?.linked) this.select("togglePage", [checked], { keys: this.snapshot.pageKeys });
    else if (checked && this.snapshot.can.selectAll) this.select("selectAll", [], { all: true });
    else this.clearSelection();
  }

  clearSelection(source = "user") {
    this.select("clearSelection", [], { keys: [] }, source);
  }

  /** 앞선 권한으로 받은 것을 모두 버린다. 다시 조회해야 하면 true다. */
  #renewAccess(permissions) {
    this.edits?.close({ leave: true, quiet: true });
    this.edits?.dialog.close();
    // 기다리던 변경은 앞선 권한으로 받은 것이다. 다시 조회하면 새 값이 온다.
    this.live.drop();
    this.totals.forget();
    const reload = this.core.call("setPermissions", JSON.stringify(permissions));
    this.#abort();
    this.reveals.hide();
    this.cache?.clear();
    this.maker?.forget();
    this.jobs?.forget();
    this.help.close();
    closeActionMenu(this.host);
    this.side?.drop();
    this.compare?.drop();
    this.rows.clear();
    this.#notice = "";
    this.source.invalidate();
    this.audit.record("access", "done", { source: "api" });
    return reload;
  }

  setPermissions(permissions) {
    if (this.#renewAccess(permissions)) this.load();
    else this.commit({ quiet: true });
    this.jobs?.resume();
  }

  #look() {
    return { shown: JSON.stringify([this.snapshot.permissions, this.snapshot.columns]), access: this.access.capture(this.rows.keys()) };
  }

  /** 다시 확인한 답이 앞서 보던 것과 다르면 알린다. 답을 받지 못했으면 다음에 받은 답과 견준다. */
  #compareAccess() {
    const before = this.#seen;
    this.#seen = null;
    if (before === null || this.#disposed) return;
    const now = this.#look();
    if (before.shown !== now.shown || accessDiffers(before.access, now.access)) this.say(this.t("accessChanged"));
  }

  /** 서버의 권한이 바뀌었다는 통지. 보던 조건과 자리를 두고 모두 다시 받는다. */
  async recheckAccess({ notice = "" } = {}) {
    if (this.snapshot.status === "denied") return;
    // 통지가 잇달아 와도 처음 보던 권한과 견준다. 받기 전이면 견줄 것이 없다.
    if (ANSWERED.has(this.snapshot.status)) {
      this.#seen = this.#look();
      // 앞선 확인이 끝나지 않았으면 비운 화면 대신 처음에 정한 자리를 지킨다.
      if (this.#list) this.#aim(this.rows.anchor);
    }
    // 볼 수 있는지 다시 확인할 때까지 누가 어디에 있는지도 보이지 않는다.
    this.crowd.drop();
    this.setLocks([]);
    this.#renewAccess({});
    if (notice) {
      this.#seen = null;
      this.#notice = notice;
    }
    this.views?.recheck();
    this.#origin = "api";
    this.jobs?.resume();
    await this.load();
  }

  revokeAccess() {
    this.core.call("revoke", "ACCESS_DENIED");
    this.audit.record("access", "denied", { source: "api", code: "ACCESS_DENIED" });
    this.commit({ quiet: true });
  }

  restoreAccess() {
    if (this.snapshot.status !== "denied") return;
    this.core.call("restoreAccess");
    this.audit.record("access", "done", { source: "api" });
    this.options.permissions.read = true;
    this.load();
    this.jobs?.resume();
  }

  loseAccess(code, requestId) {
    this.core.call("revoke", code);
    this.audit.record("access", "denied", { code });
    this.commit({ requestId });
  }

  report(code, requestId, more = {}) {
    if (this.#disposed) return;
    const detail = { code, requestId: isId(requestId) ? requestId : null, ...more };
    this.#emit("omgr-error", detail);
    this.events.emit("error", detail);
  }

  /** 앱이 넣은 함수가 던졌다. 원본 문구는 전하지 않는다. */
  handlerFailed(error, path = null) {
    // 던진 것이 아니라 답의 모양이 틀렸으면 그렇게 알린다.
    const code = error instanceof OmgrError && error.code === "RESPONSE_INVALID" ? error.code : "HANDLER_FAILED";
    // 그리는 도중일 수 있으므로 다 그린 뒤에 한 번만 알린다.
    if (this.#handlerFailed !== null) {
      if (code === "RESPONSE_INVALID") this.#handlerFailed = { code, path };
      return;
    }
    this.#handlerFailed = { code, path };
    queueMicrotask(() => {
      const failed = this.#handlerFailed;
      this.#handlerFailed = null;
      this.report(failed.code, null, failed.path === null ? {} : { path: failed.path });
    });
  }

  /** 앱의 표시 함수가 셀에 보일 것을 만들지 못했다. 그리는 쪽이 `unshown`이 늘었는지로 안다. */
  showFailed(error, path) {
    this.unshown += 1;
    this.handlerFailed(error, path);
  }

  /** 저절로 기억하는 설정을 기기에 남기지 못했다. */
  #unstored() {
    if (this.#disposed) return;
    this.say(this.t.error("STORAGE_FAILED"));
    this.report("STORAGE_FAILED");
  }

  #emit(type, detail) {
    // 행 아래에 펼친 표의 일을 바깥 표의 일로 듣지 않게 한다.
    this.host.dispatchEvent(new CustomEvent(type, { bubbles: !this.host.closest(".omgr-expanded"), detail }));
  }

  /**
   * 핵심 로직의 상태를 읽어 다시 그리고, 바뀐 것만 이벤트로 알린다. `quiet`는 앱이 시킨 권한 해제다.
   * `code`는 연결 함수가 던진 코드다. 핵심 로직이 모르는 코드도 이벤트에는 그대로 전한다.
   */
  commit({ requestId, code: given, path = null, quiet = false } = {}) {
    if (this.#disposed) return;
    this.tree?.recheck();
    const before = this.snapshot;
    const next = this.core.json("snapshot");
    this.snapshot = next;
    // 조회를 시작하면 앞선 응답의 권한이 지워진다. 답을 받을 때까지 단추가 나타났다 사라지지 않게 한다.
    if (!["loading", "idle"].includes(next.status)) this.permitted = next.permissions;
    this.importer.check();
    if (!ROWS_KEPT.has(next.status)) this.rows.clear();
    if (next.status === "denied") {
      this.#abort();
      this.events.cancelPending();
      this.settleLayout();
      // 이전 권한으로 받은 자료와 이름을 다시 쓰지 않는다.
      this.reveals.hide();
      if (before?.status !== "denied") {
        this.edits?.forget();
        this.formulas?.forget();
        this.#tree?.forget();
        this.mover?.forget();
        this.edits?.locks?.forget();
        this.crowd.drop();
        this.live.drop();
        this.totals.forget();
      }
      this.access.clear();
      if (before?.status !== "denied") this.cache?.clear();
      this.source.invalidate();
      for (const { searchOptions } of this.options.columns) if (searchOptions) forgetLabels(searchOptions);
      this.#notice = "";
      this.#viewable = [];
      this.#forgetFormats();
      this.views?.forget();
      this.jobs?.forget();
      closeDialogs(this.host);
      closeActionMenu(this.host);
      this.rows.setPins({ ...this.options.pinnedRows, collapsed: this.rows.pins.collapsed });
      // 다시 붙였을 때 권한을 잃기 전의 검색어와 선택으로 돌아가지 않게 한다.
      this.#shared.initialState = null;
      this.#shared.initialLayout = null;
      this.options.permissions.read = false;
    }
    for (let code = this.core.call("takeNotice"); code; code = this.core.call("takeNotice")) {
      this.#notice = this.t(`notice.${code}`);
    }
    // 저장한 보기의 조건을 다 쓸 수 없어 조회를 멈췄다.
    if (next.status === "invalidQuery" && before?.status !== "invalidQuery" && this.views?.list.current) this.#notice = this.t("viewBlocked");
    this.#keepFocus(() => this.#render());
    this.host[CHART]?.changed();

    const errors = [];
    if (!quiet && next.error && next.error !== before?.error) errors.push([given ?? next.error, path]);
    if (next.export.error && next.export.error !== before?.export.error) errors.push([given ?? next.export.error, null]);
    const changed =
      before?.status !== next.status ||
      before.query.page !== next.query.page ||
      before.total !== next.total ||
      before.selectedCount !== next.selectedCount;
    for (const [code, place] of errors) this.report(code, requestId, place === null ? {} : { path: place });
    if (changed && !this.#disposed) {
      const { status, total, selectedCount } = next;
      this.#emit("omgr-statechange", { status, page: next.query.page, total, selectedCount });
    }
    // 서버의 대상이 바뀌어 화면의 목록이 낡았다. 실패한 조회는 ready가 아니므로 되풀이하지 않는다.
    if (!this.#disposed && this.snapshot === next && next.export.needsReload && next.status === "ready") this.reload();
  }

  // ── 화면 만들기 ───────────────────────────────────────────────

  #build() {
    const { t, options } = this;
    // 다시 만드는 동안 앞선 화면의 단추를 그리지 않게 한다.
    this.bar = null;
    this.side = null;
    this.touch = null;
    this.searchBox = new SearchBox({
      t, options, components: this.components, memory: this.memory,
      run: (text, force) => {
        // 버튼과 Enter는 같은 검색어여도 최신 자료를 다시 조회한다.
        if (force && !options.local) this.source.invalidate();
        this.change("search", "setSearch", [text], { force });
      },
    });
    this.search = this.searchBox.input;
    this.filterControls = new Map();
    const filters = options.filters.filter(({ outer }) => !outer);
    this.filters = new Map(filters.map((filter) => {
      if (options.components.select) {
        const first = { value: "", label: t(filter.required ? "filterChoose" : "filterAll") };
        const control = this.components.select({
          label: filter.label, value: "", options: [first, ...filter.options],
          change: (value) => this.change("filter", "setFilter", [filter.key, value === "" ? undefined : value]),
        });
        this.filterControls.set(filter.key, control);
        return [filter.key, control.element];
      }
      const all = h("option", { text: t(filter.required ? "filterChoose" : "filterAll") });
      const select = h("select", { className: "omgr-input", on: { change: () => this.#onFilter(filter) } }, all,
        ...filter.options.map(({ value, label }) => h("option", { value, text: label })));
      if (filter.required) select.required = true;
      return [filter.key, select];
    }));
    const filterable = options.columns.some((column) => column.filterable);
    const buttons = [];
    if (options.advancedSearch && filterable) {
      this.conditionButton = button(t("conditionOpen"), () => this.toggleConditions());
      this.conditionButton.setAttribute("aria-expanded", "false");
      this.conditions = new ConditionPanel({
        t, columns: options.columns, locale: options.locale,
        apply: (condition) => {
          if (this.side?.current !== "conditions") this.closeConditions();
          this.change("condition", "setCondition", [JSON.stringify(condition)]);
        },
        close: () => this.#conditionsClosed(true),
      });
      buttons.push(this.conditionButton);
    }
    this.toolbar = h("div", { className: "omgr-toolbar", role: "search", "aria-label": t("searchArea", { label: options.label }) },
      this.searchBox.element,
      ...filters.map((filter) =>
        h("label", { className: "omgr-field" }, h("span", { text: filter.required ? `${filter.label} *` : filter.label }), this.filters.get(filter.key))),
      ...buttons,
      button(t("reset"), () => this.reset()));
    this.chips = new ConditionChips({
      t, columns: options.columns, locale: options.locale,
      edit: (target) => this.#editCondition(target),
      remove: (target) => this.#removeCondition(target),
      clear: () => this.reset(),
    });

    this.count = h("p", { className: "omgr-count", role: "status" });
    this.selectedText = h("span");
    // 선택 줄은 고른 것이 없으면 숨으므로 알림은 따로 둔다.
    this.selectedSaid = h("p", { className: "omgr-unseen", role: "status" });
    this.selectAllButton = button("", () => this.select("selectAll", [], { all: true }), "omgr-button omgr-link");
    this.pinButton = button("", () => this.#pinPicked(), "omgr-button omgr-link");
    this.selection = h("div", { className: "omgr-selection" }, this.selectedText, this.selectAllButton, this.pinButton,
      button(t("clearSelection"), () => this.clearSelection(), "omgr-button omgr-link"));
    this.pinText = h("span", { role: "status" });
    this.pinExpand = button(t("pinsExpand"), () => this.setPinsCollapsed(false), "omgr-button omgr-link");
    this.pinNote = h("div", { className: "omgr-pin-note", hidden: "" }, this.pinText, this.pinExpand);
    this.pageSize = h("select", { className: "omgr-input", on: { change: () => this.change("pageSize", "setPageSize", [Number(this.pageSize.value)]) } },
      ...options.pageSizes.map((size) => h("option", { value: size, text: t("pageSizeOption", { count: size }) })));
    const { settings, areas, layout } = options;
    this.settings = null;
    if (settings) {
      this.settings = new SettingsPanel(this, {
        density: (density) => this.setDensity(density),
        theme: (theme) => this.setTheme(theme),
        formats: (formats) => this.setFormats(formats),
        reset: () => this.resetLayout(),
        close: () => this.windows.close("settings"),
      });
    }
    this.views?.build();
    if (this.jobs) {
      this.jobPanel?.dispose();
      if (this.jobPanel) this.jobPanel.build();
      else this.jobPanel = new JobPanel(this);
      this.jobNotices ??= new JobNotices(this);
    }
    this.bar = areas.toolbar ? new CommandBar(this) : null;
    const sizes = this.#list || !areas.pager || areas.pager === "auto" ? [] : [h("label", { className: "omgr-field" }, h("span", { text: t("pageSize") }), this.pageSize)];
    const low = areas.count === "bottom";
    const top = [...(low ? [] : sizes), ...(this.bar && areas.toolbar !== "bottom" ? [this.bar.element] : [])];
    this.status = areas.status ? new StatusBar(options.statusItems) : null;
    // 상태 표시줄이 없으면 고른 셀의 수를 위쪽에 보인다.
    this.cellCount = areas.status ? null : h("span", { className: "omgr-cell-count", role: "status" });
    this.summary = h("div", { className: "omgr-summary" }, ...(areas.count === "top" ? [this.count] : []), this.selectedSaid, this.selection,
      this.cellCount, this.pinNote, ...(top.length > 0 ? [h("div", { className: "omgr-summary-end" }, ...top)] : []));
    // 늘 보이는 것이 없으면 선택이나 고정 안내가 있을 때만 자리를 차지한다.
    this.summary.toggleAttribute("data-sparse", areas.count !== "top" && top.length === 0);
    const foot = [...(low ? [this.count] : []), ...(this.status?.elements ?? []),
      ...(low ? sizes : []), ...(this.bar && areas.toolbar === "bottom" ? [this.bar.element] : [])];
    this.foot = foot.length > 0 ? h("div", { className: "omgr-foot" }, ...foot) : null;
    this.title = areas.title && (layout.title || layout.description) ? h("div", { className: "omgr-title-area" },
      layout.title && h("h2", { className: "omgr-title", text: layout.title }), layout.description && h("p", { className: "omgr-description", text: layout.description })) : null;

    this.notice = h("p", { className: "omgr-notice", role: "status" });

    const area = this.panes ? this.panes.build((pane) => this.#buildPane(pane)) : this.#buildPane(this.pane);

    this.state = new StateArea({
      t, states: options.states,
      actions: {
        retry: () => this.refresh(),
        reset: () => this.reset(),
        fill: () => this.filters.get(this.snapshot.missing[0])?.focus(),
        failed: (error) => this.handlerFailed(error),
      },
    });
    this.loading = new LoadingArea({ t, loading: options.loading, columns: options.columns.length, failed: (error) => this.handlerFailed(error) });
    const { block } = options.pager;
    const position = PLACES.includes(areas.pager) ? areas.pager : options.pager.position;
    const places = this.#list || !areas.pager ? [] : position === "both" ? ["top", "bottom"] : [position];
    this.pagers = places.map((place) => new Pager({
      t, label: options.label, block, place,
      go: (page) => this.goTo(page),
    }));
    const at = (place) => this.pagers.filter((_, index) => places[index] === place).map((pager) => pager.element);

    this.host.classList.add("omgr-root");
    this.host.lang = options.locale;
    this.host.dataset.sizing = options.rowSizing;
    this.host.toggleAttribute("data-unchecked", !options.checkboxes);
    this.host.dataset.motion = options.motion;
    dressLoading(this.host, options.loading);
    this.host.dataset.layout = layout.preset;
    this.host.toggleAttribute("data-addresses", Boolean(options.formulas?.addresses));
    this.formulaBar?.dispose();
    this.formulaBar = this.formulas && options.formulas.bar ? new FormulaBar(this) : null;
    this.editBar = this.edits ? new EditBar(this) : null;
    this.lateBar = this.formulas ? new LateBar(this) : null;
    this.body = h("div", { className: "omgr-body" }, this.loading.element, this.live.element, area, this.state.element);
    this.side = options.panel ? new SidePanel(this, this.#panelSources()) : null;
    const inPanel = (name) => this.side?.has(name);
    const boxes = this.windows.elements;
    // 차트가 이 상자의 둘레에 붙는다.
    this.stage = this.side ? h("div", { className: "omgr-main" }, this.body, this.side.element) : this.body;
    this.host.replaceChildren(...[
      this.title, this.toolbar, this.conditions && !inPanel("conditions") && this.conditions.element, areas.chips && this.chips.element,
      this.summary, boxes.length > 0 && h("div", { className: "omgr-settings-place" }, ...boxes), this.panel.element, this.notice, this.crowd.element, this.jobNotices?.element, this.group?.element, this.trail?.element, this.#tree?.note, ...at("top"), this.find?.build(), this.formulaBar?.element,
      this.stage, this.live.cutBar, this.batch?.build(), this.lateBar?.element, this.editBar?.element, ...at("bottom"), this.compare?.element, this.foot,
    ].filter(Boolean));
    this.touch = new TouchHandle(this);
    for (const pane of this.#parts) {
      pane.columns.attach();
      this.touch.attach(pane.scroll);
    }
    this.scroll.append(this.touch.element);
    if (this.fill) this.scroll.append(this.fill.build());
    this.menu.attach(this.body);
    this.size.attach();
    this.side?.attach();
    this.bar?.fit();
    this.host[CHART]?.mount(this);
  }

  /** 행 아래에 펼친 다른 표에서 난 이벤트는 그 표가 맡는다. */
  #outer(handlers) {
    return Object.fromEntries(Object.entries(handlers).map(([name, run]) => [name, (event) => { if (!isInner(this.host, event.target)) run(event); }]));
  }

  /** 표 하나의 요소를 만든다. 나눈 표에서는 영역마다 부른다. */
  #buildPane(pane) {
    const { t, options } = this;
    pane.pageCheck = h("input", {
      type: "checkbox", "aria-label": t(this.#list ? "selectEvery" : "selectPage"),
      on: { click: (event) => this.#guardCheck(event), change: () => this.#toggleAll() },
    });
    pane.head = h("thead", { on: { pointerdown: (event) => this.columns.onHeadPress(event) } });
    const rows = pane.rows.attach(this.#outer({
      mousedown: (event) => {
        this.#pressedAt = { x: event.clientX, y: event.clientY };
        // 막지 않으면 가운데 단추가 자동 스크롤을 시작해 누른 것으로 치지 않는 브라우저가 있다.
        if (this.#middleKey(event) !== null) event.preventDefault();
        this.cells.onPress(event);
      },
      click: (event) => this.#onRowClick(event),
      // 묶음을 접으면 다른 행이 마우스 아래로 올라온다. 두 번 가운데 첫 번에 누른 행이 아니면 고치지 않는다.
      dblclick: (event) => {
        if (event.detail < 2 || event.target.closest("tr")?.dataset.key === this.#clickedRow) this.edits?.onDoubleClick(event);
      },
      focusout: (event) => this.#onLeave(event),
      auxclick: (event) => this.#onRowMiddleClick(event),
      keydown: (event) => this.cells.onKey(event),
      focusin: (event) => this.cells.onFocus(event),
      change: (event) => {
        if (event.target.matches(".omgr-check input")) this.toggleRowAt(this.rows.numberAt(event.target), this.#shiftCheck);
      },
    }));
    pane.table = h("table", { className: "omgr-table", role: this.tree ? "treegrid" : "grid", "aria-multiselectable": "true", "aria-label": options.label, ...(this.cells.leavable ? { "aria-description": t("keyLeaveHint") } : {}) }, pane.head, rows);
    pane.scroll = h("div", {
      className: "omgr-scroll", tabindex: "-1",
      on: {
        dragstart: (event) => this.clipboard.refuseDrag(event),
        scroll: () => {
          if (!this.snapshot) return;
          if (this.panes) this.panes.scrolled(pane);
          else pane.rows.onScroll();
          this.#tellScroll();
        },
        // 현재 셀이 화면 밖으로 나가 표가 초점을 맡고 있을 때만 여기서 듣는다.
        keydown: (event) => { if (event.target === pane.scroll) this.cells.onKey(event); },
      },
    }, pane.table);
    return pane.scroll;
  }

  /** 조건은 도구 모음의 창이 아니라 표의 위에 펼치므로 따로 넣는다. */
  #panelSources() {
    const { conditions } = this;
    return {
      ...this.windows.tabs,
      conditions: conditions && {
        element: conditions.element, show: () => conditions.open(splitFixed(this.snapshot?.query.condition ?? null, this.options.columns).rest), hide: () => conditions.close(),
      },
    };
  }

  #render() {
    const done = this.events.probe?.render();
    this.rendering = true;
    try {
      this.#renderAll();
    } finally {
      this.rendering = false;
      done?.();
    }
  }

  #renderAll() {
    const { status, can, query, total, matched, range, selectedCount, allSelected, pageSelection, pageKeys, columns, missing } = this.snapshot;
    const denied = status === "denied";
    const busy = status === "loading";
    this.#renderLook();
    // 조회 중에는 볼 수 있는 열을 모르므로 앞선 배치를 유지한다.
    const known = columns.length > 0;
    if (!denied && (known || ANSWERED.has(status))) this.#allowColumns(columns);
    this.host.dataset.status = status;
    // 조회 중에는 권한을 알 수 없으므로 앞선 값을 유지한다.
    if (!busy) this.host.dataset.copy = can.copy ? "on" : "off";

    // 필수 조건을 고르지 않았으면 숨긴 구성에서도 고를 수 있게 한다.
    const { permitted } = this;
    this.searchBox.element.hidden = !permitted.search;
    // 쓸 수 없게 된 검색의 흔적도 기기에 남기지 않는다.
    if (!denied && !permitted.search && this.memory.recent.length > 0) this.memory.forgetRecent();
    if (this.conditionButton) this.conditionButton.hidden = !permitted.filter;
    if (!permitted.filter && this.conditions?.isOpen) this.closeConditions();
    this.side?.permit("conditions", permitted.filter);
    const nothing = !permitted.search && !permitted.filter;
    this.toolbar.hidden = denied || nothing || (!this.areas.search && !missing.some((key) => this.filters.has(key)));
    if (this.foot) this.foot.hidden = denied;
    this.searchBox.render(query.search, denied || !permitted.search);
    for (const key of this.filters.keys()) {
      this.#renderFilter(key, query.filters[key]);
      // 볼 수 없는 열의 필터는 고를 수도 없다.
      this.filters.get(key).parentElement.hidden = !permitted.filter || isLocked(this.options, key) || (this.columnsByKey.has(key) && !columns.includes(key));
      mark(this.filters.get(key), "aria-invalid", status === "needsInput" && missing.includes(key));
    }
    this.#renderConditions(denied);

    const place = range ? "totalRange" : "total";
    // 최상위 행으로 쪽을 나누면 보이는 순번과 모든 행의 수가 다르다.
    const rooted = this.tree && this.tree.paging !== "rows" && matched !== total;
    // 펼친 행으로 나누면 순번은 보이는 행을 센 것이다.
    const lined = this.tree && !rooted && range && matched !== total;
    const text = rooted ? (range ? "treeTotalRange" : "treeTotal") : lined ? "treeRowsRange" : place;
    const loaded = this.uncounted && ["ready", "invalidKeys"].includes(status);
    setText(this.count, total === null ? (loaded ? this.t("loadedSoFar", { count: this.rows.store.reached }) : "") : this.t(text, { total: this.tree && !rooted && !lined ? matched : total, matched, from: range?.from, to: range?.to }));
    this.selection.hidden = selectedCount === 0;
    setText(this.selectedText, this.t(allSelected ? "selectedAll" : "selected", { count: selectedCount }));
    if (selectedCount !== this.#saidCount) {
      this.#saidCount = selectedCount;
      setText(this.selectedSaid, selectedCount === 0 ? this.t("selectedNone") : this.selectedText.textContent);
    }
    // 보이는 행을 모두 골랐을 때만 보이지 않는 행까지 고를지 묻는다.
    this.selectAllButton.hidden = this.#list || this.tree?.select === "shown" || !can.selectAll || this.#pageSelection(pageSelection) !== "all" || pageKeys.length === 0;
    setText(this.selectAllButton, this.tree?.linked ? this.t("treeSelectAll") : this.t("selectAll", { count: matched ?? 0 }));
    this.#renderPinButton();
    syncSelect(this.pageSize, String(query.pageSize));
    this.core.call("arrangeColumns", JSON.stringify(this.columns.order), JSON.stringify(columns.filter((key) => !this.columns.visible.includes(key))));
    this.panel.render();
    this.printer.refresh();
    paintScreen(this);
    this.#renderNotice();

    const parts = this.#parts;
    for (const pane of parts) {
      pane.scroll.hidden = denied || columns.length === 0 || pane.columns.visible.length === 0;
      pane.table.setAttribute("aria-busy", String(busy));
    }
    if (this.panes?.on) this.panes.element.hidden = this.scroll.hidden;
    // 현재 셀이 있는 영역이 먼저 바뀐 구성을 따라가야 셀이 제자리를 찾는다.
    this.cards?.follow();
    const ordered = [this.pane, ...parts.filter((pane) => pane !== this.pane)];
    // 자리가 모자라 고정을 풀었으면 머리글부터 한 번 더 만든다.
    for (let pass = 0; pass < 2; pass += 1) {
      for (const pane of ordered) {
        this.#renderHead(pane, known);
        pane.rows.prepare();
      }
      let again = false;
      for (const pane of parts) {
        pane.columns.measure(this.rows.store.result);
        again = pane.columns.arrange() || again;
      }
      if (!again) break;
    }
    this.rows.settleAll();
    this.pinsFitted();
    for (const pane of parts) pane.table.setAttribute("role", this.tree ? "treegrid" : "grid");
    this.group?.render();
    for (const { rows } of this.#parts) rows.stick({ fresh: true });
    this.trail?.render();
    if (this.tree) this.tree.render();
    else if (this.#tree) this.#tree.note.hidden = true;
    this.summary.hidden = denied || (this.summary.hasAttribute("data-sparse") && this.selection.hidden && this.pinNote.hidden);
    if (denied) this.windows.closeAll();
    this.settings?.render({
      items: known ? this.columns.snapshot.items : [], density: this.density, theme: this.theme, formats: this.formats, allowed: columns, collapsed: this.rows.pins.collapsed,
    });
    this.loading.render(busy, this.rows.store.empty);
    this.state.render(this.snapshot, { canReset: this.canReset, parent: this.options.parent && (this.options.parent.empty ?? "") });
    this.#renderPagers();
    this.status?.render(this);
    this.find?.render();
    this.formulaBar?.render();
    this.lateBar?.render();
    this.editBar?.render();
    this.live.render();
    this.crowd.render();
    this.views?.render();
    this.jobPanel?.render();
    this.bar?.render();
    this.side?.render();
    this.compare?.render();
    this.touch?.render();
  }

  /** 앱이 안내를 대신 보여도 화면 낭독기가 읽을 글은 표에 남긴다. */
  #renderNotice() {
    if (this.notice.textContent === this.#notice) return;
    setText(this.notice, this.#notice);
    const { toast } = this.components;
    this.notice.classList.toggle("omgr-unseen", Boolean(toast));
    if (toast && this.#notice) toast({ text: this.#notice, kind: "notice" });
  }

  #renderPinButton() {
    const { selectedCount, allSelected } = this.snapshot;
    const keys = this.options.settings?.pins && selectedCount > 0 && !allSelected ? this.pickedRows : [];
    const { top, bottom } = this.rows.pins;
    const pinned = keys.every((key) => top.includes(key) || bottom.includes(key));
    this.pinButton.hidden = keys.length === 0;
    setText(this.pinButton, this.t(pinned ? "unpinPicked" : "pinPicked", { count: keys.length }));
  }

  #allowColumns(columns) {
    const first = this.#viewable === null;
    // 미리 보여 준 너비와 기다리던 확인은 앞선 권한에서 한 것이다.
    if (!first && this.columns.allowed !== JSON.stringify(columns)) {
      this.events.cancel("beforeLayout");
      this.settleLayout();
    }
    this.#viewable = columns;
    // 저장해 둔 배치에서도 볼 수 없는 열을 바로 뺀다.
    let changed = false;
    for (const pane of this.#parts) changed = pane.columns.allow(columns) || changed;
    if (changed && this.memory.layout) this.#remember();
  }

  get areas() {
    return this.options.areas;
  }

  get canReset() {
    const { search, condition } = this.snapshot.query;
    const { filters } = this.viewState();
    // 볼 수 없는 조건 때문에 멈춘 보기는 남은 조건이 없어도 초기화로 빠져나온다.
    return this.snapshot.status === "invalidQuery" || search !== "" || Object.keys(filters).length > 0 || condition !== null || this.snapshot.focus !== null;
  }

  #renderConditions(denied) {
    const { query, columns, focus } = this.snapshot;
    this.conditions?.setColumns(columns);
    if (denied && this.conditions?.isOpen) this.closeConditions();
    const filters = this.options.filters.filter(({ key, outer }) => !outer && query.filters[key] !== undefined).map(({ key, label, options }) => {
      const value = query.filters[key];
      return { key, label, valueLabel: options.find((option) => option.value === value)?.label ?? value };
    });
    this.chips.render({ search: query.search, filters, condition: query.condition, focus, visible: columns, locked: { search: !this.permitted.search, filter: !this.permitted.filter, keys: filters.map(({ key }) => key).filter((key) => isLocked(this.options, key)), conditions: splitFixed(query.condition, this.options.columns).count } });
  }

  #renderFilter(key, value) {
    const control = this.filterControls.get(key);
    if (control) {
      control.set({ value: value ?? "" });
      return;
    }
    const select = this.filters.get(key);
    // 옵션에 없던 값은 조건으로 쓰는 동안에만 보여 준다.
    for (const extra of select.querySelectorAll("[data-extra]")) if (extra.value !== value) extra.remove();
    if (value === undefined) select.selectedIndex = 0;
    // '전체' 항목의 값과 겹치지 않도록 첫 항목은 빼고 맞춘다.
    else if (select.selectedIndex <= 0 || select.value !== value) {
      const index = [...select.options].findIndex((option, at) => at > 0 && option.value === value);
      if (index > 0) select.selectedIndex = index;
      else {
        select.append(h("option", { value, text: value, "data-extra": "" }));
        select.selectedIndex = select.options.length - 1;
      }
    }
  }

  /** 차트에서 고른 항목처럼 사용자의 조건과 따로 덧붙일 조건. 푸는 일은 거를 권한이 없어도 된다. */
  setFocus(focus, source = "user") {
    if (focus === null && !this.snapshot.focus) return;
    this.change("focus", "setFocus", [JSON.stringify(focus)], { source });
  }

  // ── 상세 조건 ─────────────────────────────────────────────────

  toggleConditions() {
    if (this.conditions.isOpen) this.closeConditions();
    else this.openConditions();
  }

  openConditions(path) {
    if (!this.conditions) throw new OmgrError("FEATURE_NOT_CONNECTED");
    if (this.side?.has("conditions") && this.side.current !== "conditions") this.side.open("conditions");
    // 막힌 조건은 고칠 수 없으므로 빼고 연다. 칩의 위치도 남은 조건의 것으로 맞춘다.
    const { count, rest } = splitFixed(this.snapshot.query.condition, this.options.columns);
    const at = !path || count === 0 ? path : rest?.all ? [path[0] - count, ...path.slice(1)] : path.slice(1);
    this.conditions.open(rest, at);
    this.conditionButton.setAttribute("aria-expanded", "true");
    this.bar?.render();
  }

  closeConditions() {
    if (this.side?.current === "conditions") {
      this.side.close();
      this.#conditionsClosed(false);
      return;
    }
    const inside = this.conditions.element.contains(this.host.getRootNode().activeElement);
    this.conditions.close();
    this.#conditionsClosed(inside);
  }

  #conditionsClosed(focus) {
    if (this.side?.current === "conditions") this.side.close();
    this.conditionButton.setAttribute("aria-expanded", "false");
    this.bar?.render();
    if (!focus) return;
    if (isUsable(this.conditionButton)) this.conditionButton.focus();
    else this.focusCommand("conditions");
  }

  #editCondition({ kind, key, path }) {
    if (kind === "search") this.search.select();
    else if (kind === "filter") this.filters.get(key).focus();
    else if (this.conditions) this.openConditions(path);
  }

  #removeCondition({ kind, key, path }) {
    if (kind === "search") this.change("search", "setSearch", [""]);
    else if (kind === "filter") this.change("filter", "setFilter", [key, undefined]);
    else if (kind === "focus") this.setFocus(null);
    else this.change("condition", "removeCondition", [Uint32Array.from(path)]);
  }

  // ── 표 그리기 ─────────────────────────────────────────────────

  /** 테마와 행 높이. 행 높이가 바뀌어도 보던 행을 제자리에 둔다. */
  #renderLook() {
    this.themes.set(this.theme);
    for (const { rows } of this.#parts) rows.dressDetails(this.theme);
    const height = `${rowHeight(this.density)}px`;
    if (this.host.style.getPropertyValue("--omgr-row-height") === height) return;
    const inner = this.options.height !== "auto" || Boolean(this.panes?.on);
    const first = inner ? null : this.rows.firstBelow(0);
    const before = first?.getBoundingClientRect().top;
    if (inner) for (const { rows } of this.#parts) rows.remeasure();
    this.host.style.setProperty("--omgr-row-height", height);
    // 표가 화면 위쪽에 다 보이면 움직일 필요가 없다.
    if (!first || (!first.previousElementSibling && before >= 0)) return;
    globalThis.scrollBy(0, first.getBoundingClientRect().top - before);
  }

  #renderHead({ columns, pageCheck }, known) {
    const { query, pageSelection, can, status } = this.snapshot;
    columns.renderHead(pageCheck, known);
    columns.renderSort(query.sort, this.permitted.sort);
    if (status !== "loading") {
      pageCheck.disabled = !can.select || (this.#list && !can.selectAll && this.snapshot.selectedCount === 0);
      const picked = this.#pageSelection(pageSelection);
      pageCheck.checked = picked === "all";
      pageCheck.indeterminate = picked === "some";
    }
  }

  /** 고를 수 없는 행은 세지 않는다. 세면 다 골라도 다 고른 것이 되지 않아 한 번에 풀 수 없다. */
  #pageSelection(given) {
    if (this.tree?.linked) return this.tree.pageState;
    if (given !== "some" || this.#list || !this.access.varies("select")) return given;
    const { pageKeys, pageSelected } = this.snapshot;
    return pageKeys.every((key, at) => pageSelected[at] || !this.access.allows("select", { key })) ? "all" : given;
  }

  /** 행을 그리는 쪽이 떼어 내 부르므로 `this`를 묶어 둔다. */
  format = (column, value, row) => {
    if (!column.format) return displayText(value);
    if (typeof column.format === "object") return formatValue(column.format, value, this.options) ?? displayText(value);
    try {
      return displayText(column.format(value, row));
    } catch (error) {
      // 원래 값을 대신 보여 주면 가리려던 값이 드러날 수 있다.
      this.showFailed(error, `columns.${column.key}.format`);
      return "";
    }
  };

  #renderPagers() {
    const { pageCount, query, status } = this.snapshot;
    const state = {
      page: query.page, pageCount, disabled: pageCount === 0,
      hidden: status === "denied" || pageCount === null || (this.areas.pager === "auto" && pageCount < 2),
    };
    for (const pager of this.pagers) pager.render(state);
  }

  /** 맨 위의 행이 바뀌었을 때만 한 번 알린다. */
  #tellScroll() {
    if (this.#telling || !this.events.listens("scroll")) return;
    this.#telling = true;
    requestAnimationFrame(() => {
      this.#telling = false;
      if (this.#disposed) return;
      const key = this.rows.topKey;
      if (key === null || key === this.#topKey) return;
      this.#topKey = key;
      this.events.emit("scroll", { key });
    });
  }

  cellsChanged({ count }) {
    if (this.cellCount) setText(this.cellCount, count > 1 ? this.t("cellsSelected", { count }) : "");
    this.events.emit("cells", { count, ...this.cells.place });
    // 그리는 도중에도 불리므로 다 그린 화면에서만 따라 그린다.
    if (!this.snapshot || !this.touch) return;
    this.trail?.render();
    this.status?.render(this);
    this.lateBar?.render();
    this.editBar?.render();
    this.crowd.touch();
    this.formulaBar?.render();
    this.bar?.render();
    this.side?.render();
    this.touch.render();
  }

  /** 다시 그리면서 초점이 있던 요소가 사라지면 같은 역할의 요소나 가까운 영역으로 옮긴다. */
  #keepFocus(render) {
    const active = this.host.getRootNode().activeElement;
    const inside = active && active !== this.host && this.host.contains(active) && !isInner(this.host, active);
    const pager = inside && this.pagers.find(({ element }) => element.contains(active));
    const inPanel = inside && this.panel.element.contains(active);
    const inTable = inside && this.scroll.contains(active);
    const inCells = inside && this.rows.contains(active);
    const inSettings = inside && this.settings?.element.contains(active);
    const inChips = inside && this.chips.element.contains(active);
    render();
    if (!inside) return;
    if (active === this.panel.element && isUsable(this.panel.primary)) {
      this.panel.primary.focus({ preventScroll: true });
      return;
    }
    if (isUsable(active)) return;
    const name = active.dataset.focus;
    const named = (scope) => name && [...scope.querySelectorAll("[data-focus]")].find((element) => element.dataset.focus === name);
    const candidates = [
      // 나눈 표에는 같은 셀이 여럿 있다. 쓰던 영역의 것을 먼저 찾는다.
      inTable && named(this.scroll),
      named(pager?.element ?? this.host),
      inCells && this.cells.element(),
      pager && pager.element.querySelector("[aria-current]"),
      inPanel && this.panel.element,
      inPanel && this.bar?.button("export"),
      inSettings && this.settings.fallback(name),
      inChips && this.chips.element.querySelector("button"),
      inChips && this.search,
      this.scroll,
      this.state.element,
    ];
    candidates.find((element) => element && isUsable(element))?.focus({ preventScroll: true });
  }

  // ── 입력 ─────────────────────────────────────────────────────

  act(run) {
    return this.#act(run);
  }

  /** 표 위쪽의 안내 */
  say(text, tag = null) {
    if (this.#disposed) return;
    this.#notice = text;
    this.#tagged = tag === null ? null : { tag, text };
    this.commit();
  }

  /** `tag`를 달아 적은 안내가 아직 보이면 지운다. 그사이 다른 안내로 바뀌었으면 그대로 둔다. */
  unsay(tag) {
    if (this.#disposed || this.#tagged?.tag !== tag || this.#tagged.text !== this.#notice) return;
    this.say("");
  }

  /** 다음에 그릴 때 보일 안내 */
  later(text) {
    this.#notice = text;
  }

  /** 앱이 메뉴에 직접 넣은 항목. 실패는 명령과 같게 알린다. */
  runItem({ label, run }) {
    const failed = (error) => {
      this.handlerFailed(error);
      this.say(this.t("commandFailed", { label }));
    };
    try {
      const result = run();
      if (typeof result?.then === "function") result.then(() => {}, failed);
    } catch (error) {
      failed(error);
    }
  }

  readItems(items) {
    return localizeItems(readItems(items, this.options.commands, "contextMenu", { menu: true }), this.options.locale);
  }

  /** 현재 셀이나 그것을 맡은 표에 초점이 있는지 */
  #onCells(target) {
    return target === this.scroll || (target instanceof Element && target.matches("td") && this.rows.contains(target));
  }

  /** 셀 이동과 관계없는 명령의 단축키. 글자를 넣는 칸에서는 조합 키만 듣는다. */
  #onCommandKey = (event) => {
    if (event.defaultPrevented || !this.snapshot || isInner(this.host, event.target)) return;
    const command = this.cells.keymap.find(event);
    if (!command || COMMANDS.includes(command)) return;
    if (event.target.matches?.(TEXT_FIELD) && !(event.ctrlKey || event.metaKey || event.altKey || /^F\d+$/.test(event.key))) return;
    // 글자를 고치는 칸의 잘라내기와 실행 취소는 브라우저에 맡긴다.
    if (HISTORY.includes(command) && (event.target.matches?.(TEXT_FIELD) || event.target.isContentEditable || this.edits?.isOpen)) return;
    if (RANGED.includes(command) && !this.#onCells(event.target)) return;
    // 다른 글자 칸에서는 브라우저의 찾기를 그대로 둔다.
    if (["find", "replace"].includes(command) && (this.edits?.isOpen || event.target.matches?.(TEXT_FIELD)) && !this.find?.element.contains(event.target)) return;
    // 기본 붙여넣기 키는 브라우저의 붙여넣기 이벤트로 처리해야 묻지 않고 읽을 수 있다.
    if (command === "paste" && (event.metaKey || event.ctrlKey) && event.code === "KeyV") return;
    if (!this.commands.enabled(command)) {
      if (!event.repeat) this.commands.refused(command);
      return;
    }
    event.preventDefault();
    if (!event.repeat || HISTORY.includes(command)) this.#act(() => this.commands.run(command));
  };

  /** 움직임을 껐으면 바로 보인다. */
  appear = (element) => appear(element);

  /** 화면에서 한 조작이 거절되면 던지지 않고 알린다. */
  #act(run) {
    try {
      return run();
    } catch (error) {
      if (!(error instanceof OmgrError)) throw error;
      this.#notice = this.t.error(error.code);
      this.commit();
      this.report(error.code);
      return undefined;
    }
  }

  #onFilter({ key }) {
    const select = this.filters.get(key);
    this.change("filter", "setFilter", [key, select.selectedIndex > 0 ? select.value : undefined]);
  }

  /** `pageSize`면 표시 개수도 옵션의 값으로 돌린다. */
  reset(source = "user", { pageSize = false } = {}) {
    this.searchBox.clear();
    this.change("reset", "resetQuery", [], { source, first: pageSize ? () => this.core.call("setPageSize", this.options.pageSize) : null });
  }

  sort(key, add) {
    const current = this.snapshot.query.sort.find((sort) => sort.key === key);
    const direction = NEXT_SORT[current?.direction ?? "none"];
    this.change("sort", "setSort", [key, direction, add && this.options.multiSort]);
  }

  onCheck(event) {
    this.#shiftCheck = event.shiftKey;
    this.#guardCheck(event);
  }

  #guardCheck(event) {
    if (!this.snapshot.can.select) event.preventDefault();
  }

  /** 표 밖으로 나갔다. 표의 단추와 창으로 간 것은 아직 그 행을 다루는 중으로 본다. */
  #onLeave({ relatedTarget }) {
    if (relatedTarget instanceof Node && !this.host.contains(relatedTarget)) this.edits?.moved(null);
  }

  #onRowClick(event) {
    if (event.detail < 2) this.#clickedRow = event.target.closest("tr")?.dataset.key;
    const link = event.target.closest(".omgr-detail-link");
    if (!link && !event.target.closest(INTERACTIVE) && this.edits?.onCellClick(event)) return;
    const newTab = event.ctrlKey || event.metaKey || event.shiftKey;
    if (link && !this.#linkOpens(event)) return;
    // 새 탭이나 새 창으로 여는 조작은 브라우저에 맡긴다. 실행 전 확인을 걸었으면 직접 묻고 연다.
    if (link && newTab && !this.events.listens("beforeDetail")) return;
    if (link) event.preventDefault();
    if (link && newTab) {
      this.openDetail(event.target.closest("tr").dataset.key, { newTab: true });
      return;
    }
    // 두 번째 클릭부터는 더블클릭이므로 상세를 다시 열지 않는다. 스프레드시트 방식은 링크도 두 번 눌러야 연다.
    const wanted = this.options.interaction === "spreadsheet" ? 2 : 1;
    if ((event.detail > 0 && event.detail !== wanted) || this.cells.dragged || (!link && event.target.closest(INTERACTIVE))) return;
    const number = this.rows.numberAt(event.target);
    if (number < 0) return;
    // 프로그램이나 보조 기술이 누르면 detail이 0이고 위치가 없다.
    const { x, y } = this.#pressedAt;
    const { key: pressed } = event.target.closest("tr").dataset;
    if (event.detail > 0 && Math.hypot(event.clientX - x, event.clientY - y) > CLICK_DISTANCE) return;
    const selection = document.getSelection();
    // 두 번 누르면 브라우저가 단어를 고른다.
    if (wanted === 1 && selection && !selection.isCollapsed && selection.toString() !== "" && selection.containsNode(this.table, true)) return;
    // 묶음의 줄은 어디를 눌러도 펼치고 접는다.
    if (isHeadingKey(pressed)) this.tree?.toggle(pressed);
    else this.activateRow(number, { shiftKey: event.shiftKey, ctrlKey: false, metaKey: false });
  }

  /** 링크를 그린 뒤에 권한이 바뀌었을 수 있다. 브라우저가 직접 열기 전에 다시 판정한다. */
  #linkOpens(event) {
    const { key } = event.target.closest("tr").dataset;
    if (this.permitted.detail && this.access.allows("detail", { key })) return true;
    event.preventDefault();
    this.#refuseDetail(key, "user");
    this.#tell("detailLimited");
    return false;
  }

  /** 가운데 단추로 새 탭에 열 행. 링크는 브라우저가 열게 두고, 열 것이 없으면 null이다. */
  #middleKey(event) {
    if (event.button !== 1 || !this.options.detailHref) return null;
    const link = event.target.closest(".omgr-detail-link");
    const taken = link ? !this.events.listens("beforeDetail") : event.target.closest(INTERACTIVE);
    if (taken || !(link || ["detail", "newTab"].includes(this.options.rowClick))) return null;
    return event.target.closest("tr")?.dataset.key ?? null;
  }

  /** 휠 클릭은 행 어디에서나 새 탭으로 연다. 링크 위에서는 브라우저가 직접 연다. */
  #onRowMiddleClick(event) {
    if (event.button === 1 && event.target.closest(".omgr-detail-link") && !this.#linkOpens(event)) return;
    const key = this.#middleKey(event);
    if (key === null) return;
    event.preventDefault();
    this.openDetail(key, { newTab: true });
  }

  // ── 복사 ─────────────────────────────────────────────────────

  /** 클립보드에 필요한 것만 이어 준다. 나눈 표에서는 누른 영역이 바뀌므로 자리는 부를 때마다 읽는다. */
  #connectClipboard() {
    const { access, audit, cells, events, host } = this;
    const onCells = (element) => element === this.scroll || (this.rows.contains(element) && element.matches("td"));
    return new GridClipboard({
      host, access,
      place: () => this.pane,
      boxes: () => [
        this.side?.holdsRows && { body: this.side.body, mayCopy: () => this.side.mayCopy(), fields: true },
        this.compare?.isOpen && { body: this.compare.body, mayCopy: () => this.compare.mayCopy(), fields: false },
      ].filter(Boolean),
      may: () => this.snapshot.can.copy,
      limited: () => ["ready", "invalidKeys"].includes(this.snapshot.status) && !this.snapshot.can.copy,
      rule: (name) => this.egress(name),
      cells: {
        refocus: () => cells.refocus(),
        take: (choice) => cells.take(choice),
        // 현재 셀이 화면 밖에 있으면 표가 초점을 맡는다.
        holds: (active) => onCells(active) && (active !== this.scroll || cells.snapshot.current !== null),
        takesPaste: (active) => Boolean(this.options.editing?.paste && this.snapshot && !this.edits.isOpen) && onCells(active),
      },
      guard: (source, run, { stop } = {}) => events.guard("beforeCopy", source === undefined ? {} : { source }, run, { sync: true, ...(stop ? { stop } : {}) }),
      settle: (source) => this.settleFormulas(source),
      paste: ({ text, html }) => {
        if (this.commands.enabled("paste")) this.batch.paste(text, "user", html);
        else {
          this.commands.refused("paste");
          if (this.commands.available("paste") && !this.commands.connected("paste")) this.say(this.t("pasteDenied"));
        }
      },
      tell: (name, values) => this.#tell(name, values),
      say: (name) => this.say(this.t(name)),
      refused: () => this.commands.refused("copy"),
      emit: (detail) => events.emit("copy", detail),
      record: (result, detail) => audit.record("copy", result, detail),
    });
  }

  /** 수동 계산에서 미뤄 둔 계산을 마친다. 낡은 결과를 표 밖으로 내보내지 않게 한다. 계산했으면 참이다. */
  settleFormulas(source = "user") {
    const count = this.formulas?.lateCount ?? 0;
    if (count === 0) return false;
    this.formulas.recalculate(source);
    this.say(this.t("formulaSettled", { count }));
    return true;
  }
}
