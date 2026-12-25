// 셀 이동, 범위 선택과 복사. 계산은 핵심 로직이 하고 여기서는 DOM 입력과 표시만 맡는다.

import { TARGET_LIMIT } from "./audit.js";
import { areasOf } from "./clip.js";
import { GRID_COMMANDS } from "./commands.js";
import { isHeadingKey } from "./group-text.js";
import { randomKey } from "./core.js";
import { COPY_LIMIT, toHtml, toTsv } from "./copy.js";
import { COMMANDS, createKeymap } from "./keys.js";

export const mac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
/** 드래그가 가장자리를 넘었을 때 한 번에 움직이는 거리(px) */
const SCROLL_STEP = 24;
/** 바뀐 셀을 고를 때 나누는 범위의 수 */
const AREAS_MOST = 50;
export const INTERACTIVE = ".omgr-check, .omgr-editor, a, button, input, select, textarea, label";

export class CellLayer {
  #view;
  #core;
  keymap;
  #marked = new Set();
  /** 나눈 표의 다른 영역에 입힌 표시: 영역 → 셀 */
  #mirrors = new Map();
  #tabStop = null;
  #drag = null;
  #leaving = false;
  /** 옮겨 갈 셀이 아직 그려지지 않았다. */
  #waiting = false;
  #size = 0;
  snapshot = { current: null, areas: [], count: 0 };

  constructor(view, CellCore) {
    this.#view = view;
    this.#core = new CellCore();
    this.readKeys();
  }

  /** Tab이 셀 사이를 옮겨 다녀서 표 밖으로 나가려면 Esc를 먼저 눌러야 하는지 */
  get leavable() {
    return this.keymap.commandOf("Tab") === "moveNext" && this.keymap.commandOf("Escape") === "clear";
  }

  /** 사용자가 키를 바꿨으면 다시 부른다. */
  readKeys() {
    const { rowClick, keys, interaction, settings, commands, editing, picks } = this.#view.options;
    const own = settings?.keys ? this.#view.memory.keys : {};
    const allowed = Array.isArray(settings?.keys) ? Object.fromEntries(Object.entries(own).filter(([name]) => settings.keys.includes(name))) : own;
    this.keymap = createKeymap(keys, {
      rtl: this.#view.rtl, mac, picks, enterOpensDetail: rowClick !== "none" && rowClick !== "select", interaction, reveal: Boolean(this.#view.options.reveal),
      editing: [...(editing?.start.includes("F2") ? ["edit"] : []), ...(["manual", "row"].includes(editing?.when) ? ["save"] : []), ...(editing ? ["range"] : []), ...["paste", "fill", "undo"].filter((name) => editing?.[name])], find: this.#view.options.find !== null, tree: Boolean(this.#view.options.tree || this.#view.options.group), move: Boolean(this.#view.options.tree?.move), formulas: this.#view.options.formulas !== null, split: this.#view.options.split !== null, extra: [...GRID_COMMANDS, ...Object.keys(commands)], personal: allowed,
    });
  }

  get keys() {
    return this.keymap.list();
  }

  /** 사용자나 앱이 셀을 고른 적이 있는지. 처음에는 Tab으로 들어올 자리로 첫 셀을 잡아 둘 뿐이다. */
  #chosen = false;

  /** 고른 셀의 행과 열. 아직 고르지 않았으면 둘 다 null이다. */
  get place() {
    return this.placeOf(this.#chosen ? this.snapshot.current : null);
  }

  placeOf(cell) {
    if (!cell) return { key: null, column: null };
    return { key: this.#view.rows.entry(cell.row)?.key ?? null, column: this.#view.columns.visible[cell.column] ?? null };
  }

  locate(element) {
    return this.#place(element);
  }

  /** 고른 범위의 안쪽이거나 고른 행의 셀인지 */
  includes({ row, column }) {
    const { current, areas } = this.snapshot;
    if (current?.row === row && current.column === column) return true;
    return areas.some(({ top, left, bottom, right }) => row >= top && row <= bottom && column >= left && column <= right);
  }

  /** 현재 셀에 초점을 돌려준다. */
  refocus() {
    if (this.snapshot.current) (this.element() ?? this.#view.scroll).focus({ preventScroll: true });
  }

  dispose() {
    this.stopDrag();
    this.#core.free();
  }

  // ── 표시 ─────────────────────────────────────────────────────

  /** 행이나 열의 구성이 바뀌었다. 현재 셀의 위치는 남기고 범위는 지운다. `moved`는 현재 셀이 옮겨 간 자리다. `same`이면 같은 자료라 범위도 남긴다. `inserted`는 이어 불러와 행이 끼어든 자리다. */
  reset({ rows, columns, moved = null, same = false, inserted = null }) {
    if (!same) this.stopDrag();
    if (inserted) this.#core.insertRows(inserted.at, inserted.count);
    this.#core.resize(rows, columns);
    if (!same) this.#core.clear();
    this.#size = rows * columns;
    if (moved && !same) this.#core.focus(moved.row, moved.column);
    this.#paint();
  }

  /** 스크롤하며 새로 그린 셀에 표시를 입힌다. */
  repaint() {
    this.#paint();
  }

  /** 화면에 그려 두지 않은 셀은 null이다. */
  element(cell = this.snapshot.current) {
    return cell ? this.#view.rows.cell(cell.row, cell.column) : null;
  }

  #place(element) {
    return this.#view.rows.placeOf(element);
  }

  #paint(chosen = this.#chosen) {
    const before = this.snapshot;
    this.snapshot = JSON.parse(this.#core.snapshot());
    const { areas, count } = this.snapshot;
    const marked = new Set();
    // 셀 하나만 고른 상태는 초점 테두리로 충분하다.
    if (count > 1) {
      for (const [row, { cells }] of this.#view.rows.own()) {
        for (const { top, left, bottom, right } of areas) {
          if (row >= top && row <= bottom) cells.forEach((cell, column) => { if (column >= left && column <= right) marked.add(cell); });
        }
      }
    }
    for (const cell of this.#marked) if (!marked.has(cell)) this.#mark(cell, false);
    for (const cell of marked) if (!this.#marked.has(cell)) this.#mark(cell, true);
    this.#marked = marked;
    if (this.#view.panes?.on) for (const pane of this.#view.panes.list) this.mirror(pane);

    // 현재 셀이 화면 밖에 있으면 표가 초점을 받아 그 셀로 돌려보낸다.
    const stop = this.snapshot.current && this.#size > 0 ? this.element() ?? this.#view.scroll : null;
    if (stop !== this.#tabStop) {
      if (this.#tabStop) this.#tabStop.tabIndex = -1;
      if (stop) stop.tabIndex = 0;
      this.#tabStop = stop;
    }
    if (this.#waiting && this.element()) {
      this.#waiting = false;
      if (this.#view.host.getRootNode().activeElement === this.#view.scroll) this.element().focus({ preventScroll: true });
    }
    this.#view.edits?.moved(this.place.key);
    if (before.count !== count || this.#chosen !== chosen || JSON.stringify(before.areas) !== JSON.stringify(areas)) this.#view.cellsChanged(this.snapshot);
    this.#view.fill?.render();
    this.#view.edits?.decorate();
  }

  /** 고른 범위와 현재 셀을 다른 영역의 같은 셀에도 보인다. 열이 다를 수 있어 열 키로 찾는다. */
  mirror(pane) {
    const { panes, columns: { visible } } = this.#view;
    const before = this.#mirrors.get(pane) ?? new Set();
    const marked = new Set();
    let here = null;
    if (panes.list.includes(pane) && pane !== this.#view.pane && this.#chosen) {
      const { areas, count, current } = this.snapshot;
      const wide = count > 1 ? areas.map(({ top, bottom, left, right }) => ({ top, bottom, names: new Set(visible.slice(left, right + 1)) })) : [];
      for (const [row, { cells, names }] of pane.rows.own()) {
        if (current?.row === row) here = cells[names?.indexOf(visible[current.column])] ?? null;
        for (const { top, bottom, names: chosen } of wide) {
          if (row >= top && row <= bottom) cells.forEach((cell, at) => { if (chosen.has(names[at])) marked.add(cell); });
        }
      }
    }
    for (const cell of before) if (!marked.has(cell)) this.#mark(cell, false);
    for (const cell of marked) if (!before.has(cell)) this.#mark(cell, true);
    if (panes.list.includes(pane)) this.#mirrors.set(pane, marked);
    else this.#mirrors.delete(pane);
    if (pane.here !== here) {
      pane.here?.classList.remove("omgr-cell-here");
      here?.classList.add("omgr-cell-here");
      pane.here = here;
    }
  }

  #mark(cell, on) {
    cell.classList.toggle("omgr-cell-selected", on);
    if (on) cell.setAttribute("aria-selected", "true");
    else cell.removeAttribute("aria-selected");
  }

  #reveal() {
    const { current } = this.snapshot;
    if (!current) return;
    const cell = this.#view.rows.reveal(current.row, current.column);
    this.#paint();
    // 받지 않은 행이면 도착할 때까지 표가 초점을 맡는다.
    this.#waiting = cell === null;
    (cell ?? this.#view.scroll).focus({ preventScroll: true });
  }

  /** 다른 일을 한 뒤에 부른다. `run`은 핵심 로직을 바꾼다. */
  #change(run) {
    run(this.#core);
    const before = this.#chosen;
    this.#chosen = true;
    this.#paint(before);
  }

  focus(cell) {
    if (cell.row >= this.#view.rows.count) return;
    this.#change((core) => core.focus(cell.row, cell.column));
    this.#reveal();
  }

  /** 표를 다시 세운 뒤 앞선 현재 셀로 돌아간다. 스크롤은 옮기지 않는다. */
  resume(cell, focused) {
    this.#change((core) => core.focus(cell.row, cell.column));
    if (focused) (this.element() ?? this.#view.scroll).focus({ preventScroll: true });
  }

  /** 범위들을 고르고 첫 범위의 왼쪽 위를 보인다. */
  select(...areas) {
    if (this.#size === 0) return;
    this.#change((core) => {
      areas.toReversed().forEach(({ top, left, bottom, right }, at) => {
        if (at === 0) core.focus(bottom, right);
        else core.add(bottom, right);
        core.extend(top, left);
      });
    });
    this.#reveal();
  }

  /** `{ key, column }`인 셀만 고른다. `column`이 null이면 행 전체다. 화면에 없는 것은 뺀다. */
  show(cells) {
    const { rows, columns: { visible } } = this.#view;
    const places = new Map();
    const numberOf = (key) => places.get(key) ?? places.set(key, rows.locate(key)).get(key);
    const spots = cells.flatMap(({ key, column }) => {
      const row = numberOf(key);
      const at = column === null ? visible.map((_, place) => place) : [visible.indexOf(column)].filter((place) => place >= 0);
      return row < 0 ? [] : at.map((place) => ({ row, column: place }));
    });
    if (spots.length === 0) return;
    const areas = areasOf(spots);
    // 너무 잘게 떨어졌으면 첫 셀만 보인다.
    if (areas.length > AREAS_MOST) this.focus(spots[0]);
    else this.select(...areas);
  }

  /** 고른 범위. 고르지 않았으면 현재 셀이다. */
  get areas() {
    const { current, areas } = this.snapshot;
    if (areas.length > 0 || !current) return areas;
    return [{ top: current.row, bottom: current.row, left: current.column, right: current.column }];
  }

  /** 고른 범위에 걸친 행의 수. 행마다 보지 않고 센다. */
  get rowCount() {
    const { areas } = this;
    if (areas.length > 1) return this.spread().rows;
    return areas.length === 0 ? 0 : areas[0].bottom - areas[0].top + 1;
  }

  /** 방향이나 «Next»처럼 이름으로 옮긴다. */
  move(name) {
    return this.#step(name, false);
  }

  clear() {
    this.#change((core) => core.clear());
  }

  // ── 키보드 ───────────────────────────────────────────────────

  onFocus(event) {
    const cell = this.#place(event.target);
    if (!cell || !event.target.matches("td")) return;
    const { current } = this.snapshot;
    if (!this.#chosen || current?.row !== cell.row || current.column !== cell.column) this.#change((core) => core.focus(cell.row, cell.column));
  }

  onKey(event) {
    // 묶음의 줄에는 열 상세도 고칠 값도 없다.
    if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && event.target.matches("td") && isHeadingKey(this.place.key)) {
      event.preventDefault();
      if (!event.repeat) this.#view.tree?.toggle(this.place.key);
      return;
    }
    if (this.#view.edits?.onCellKey(event)) return;
    if (event.target === this.#view.scroll) {
      // 스크롤해서 현재 셀이 화면 밖으로 나갔다. 돌아온 뒤에 누른 키를 처리한다.
      if (!this.snapshot.current || event.key === "Tab" || !this.keymap.find(event)) return;
      this.#reveal();
    } else if (!event.target.matches("td")) {
      // 작업 단추에 초점이 있으면 이동 키로 셀에 돌아간다.
      const inside = event.target.matches(".omgr-cell-action") && !["Enter", " ", "Tab"].includes(event.key);
      if (!inside || !this.keymap.find(event)) return;
      event.target.closest("td").focus({ preventScroll: true });
      if (event.key === "Escape") {
        event.preventDefault();
        return;
      }
    }
    if (event.key !== "Tab" && event.key !== "Shift") this.#leaving = false;
    // 링크, 파일과 작업 메뉴가 있는 셀에서는 Enter가 그 일을 한다.
    const action = event.key === "Enter" && !event.shiftKey && this.element()?.querySelector(".omgr-cell-action:not(:disabled)");
    if (action) {
      event.preventDefault();
      if (!event.repeat) action.click();
      return;
    }
    const command = this.keymap.find(event);
    // 셀과 관계없는 명령은 표 전체에서 처리한다.
    if (!command || !COMMANDS.includes(command)) return;
    // 최대화한 표에서는 고른 범위를 푼 다음 Esc가 원래 크기로 돌린다.
    if (command === "clear" && this.#view.size.maximized && this.snapshot.count <= 1) return;
    // 기본 복사 키는 브라우저의 복사 이벤트로 처리해야 보안 연결이 아니어도 클립보드에 쓸 수 있다.
    if (command === "copy" && (event.metaKey || event.ctrlKey) && event.code === "KeyC") return;
    if (event.key === "Tab" && this.#leaving) return;
    const handled = this.#view.tree?.arrow(command, this.place) || this.#execute(command, event);
    if (handled || event.key !== "Tab") event.preventDefault();
  }

  #execute(command, event) {
    const { current, areas } = this.snapshot;
    const view = this.#view;
    if (!current) return false;
    if (["toggleRow", "openDetail"].includes(command) && view.access.blocks(command)) {
      if (!event.repeat) view.commands.refused(command);
      return true;
    }
    const last = areas.at(-1) ?? { top: current.row, bottom: current.row, left: current.column, right: current.column };
    switch (command) {
      case "selectAll":
        this.#change((core) => core.selectAll());
        return true;
      case "selectRow":
        this.#change((core) => core.selectRows(last.top, last.bottom, false));
        return true;
      case "selectColumn":
        this.#change((core) => core.selectColumns(last.left, last.right, false));
        return true;
      case "copy":
        document.execCommand("copy");
        return true;
      case "clear":
        this.clear();
        this.#leaving = true;
        return true;
      case "toggleRow":
        if (event.repeat) return true;
        view.toggleRowAt(current.row, event.shiftKey);
        view.refusedSelect(view.rows.entry(current.row)?.key);
        return true;
      case "openDetail":
        // 행을 눌러도 상세가 열리지 않는 화면에서 앱이나 사용자가 직접 정한 키다.
        if (["none", "select"].includes(view.options.rowClick)) {
          if (!event.repeat) view.commands.run("openDetail");
          return true;
        }
        if (view.canActivate()) {
          if (!event.repeat) view.activateRow(current.row, event);
          return true;
        }
        return this.#step(event.shiftKey ? "Up" : "Down", false);
      default: {
        const extend = command.startsWith("extend");
        return this.#step(command.slice(extend ? 6 : 4), extend);
      }
    }
  }

  #step(name, extend) {
    const { rows } = this.#view;
    const empty = name.startsWith("Edge") ? rows.empties(this.snapshot.current, name === "EdgeUp" || name === "EdgeDown") : new Uint32Array();
    let moved = false;
    this.#change((core) => { moved = core.step(name, extend, rows.screenful, empty); });
    if (moved) this.#reveal();
    return moved;
  }

  // ── 마우스 ───────────────────────────────────────────────────

  /** 끌어서 범위를 고른 직후의 click은 행을 누른 것이 아니다. */
  dragged = false;

  onPress(event) {
    this.dragged = false;
    // macOS의 Ctrl+클릭은 우클릭이다. 초점이 옮겨 가며 고른 범위가 풀리지 않게 한다.
    if (event.button === 2 || (mac && event.ctrlKey && event.button === 0)) {
      if (this.#place(event.target) && !event.target.closest(INTERACTIVE)) event.preventDefault();
      return;
    }
    if (event.button === 0 && this.#view.edits?.onPress(event)) {
      this.dragged = true;
      return;
    }
    if (event.button !== 0 || event.target.closest(INTERACTIVE) || this.#view.fill?.onPress(event)) return;
    const cell = this.#place(event.target);
    if (!cell) return;
    // 고치던 값은 현재 셀을 옮기기 전에 확정한다.
    this.#view.edits?.close({ leave: true });
    const add = mac ? event.metaKey : event.ctrlKey;
    if (event.shiftKey || add) {
      // 브라우저의 글자 선택 대신 셀 범위를 고른다.
      event.preventDefault();
      this.#change((core) => (event.shiftKey ? core.extend(cell.row, cell.column) : core.add(cell.row, cell.column)));
      this.element()?.focus({ preventScroll: true });
      this.dragged = true;
    } else {
      this.#change((core) => core.focus(cell.row, cell.column));
    }
    this.#drag = { cell, x: event.clientX, y: event.clientY, moved: event.shiftKey || add, timer: null };
    document.addEventListener("mousemove", this.#onMove);
    document.addEventListener("mouseup", this.#endDrag);
  }

  /** 범위를 고르는 대신 지나는 셀을 `over`로 알린다. 놓으면 `done`, 놓기 전에 그만두면 `stopped`를 부른다. */
  track(event, cell, { over, done, stopped }) {
    this.#drag = { cell, x: event.clientX, y: event.clientY, moved: true, timer: null, over, done, stopped };
    document.addEventListener("mousemove", this.#onMove);
    document.addEventListener("mouseup", this.#endDrag);
  }

  /** 끌던 것을 그만둔다. */
  stopDrag() {
    if (this.#drag) this.#drag.done = this.#drag.stopped ?? null;
    this.#endDrag();
  }

  /** 터치 손잡이로 범위를 넓힌다. */
  beginDrag({ clientX, clientY }) {
    const { current, areas } = this.snapshot;
    const last = areas.at(-1);
    this.#drag = { cell: last ? { row: last.bottom, column: last.right } : { ...current }, x: clientX, y: clientY, moved: true, timer: null };
  }

  dragTo({ clientX, clientY }) {
    if (!this.#drag) return;
    Object.assign(this.#drag, { x: clientX, y: clientY });
    this.#follow();
    this.#drag.timer ??= setInterval(() => this.#scroll(), 50);
  }

  finishDrag() {
    this.#endDrag();
  }

  #onMove = (event) => {
    if (event.buttons === 0) {
      this.#endDrag();
      return;
    }
    Object.assign(this.#drag, { x: event.clientX, y: event.clientY });
    this.#follow();
    this.#drag.timer ??= setInterval(() => this.#scroll(), 50);
  };

  /** 포인터가 표 밖이면 가장 가까운 셀로 늘린다. */
  #follow() {
    const drag = this.#drag;
    const area = this.#view.scroll.getBoundingClientRect();
    const first = this.#view.head.getBoundingClientRect().bottom;
    const final = this.#view.table.getBoundingClientRect().bottom;
    const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
    const [low, high] = this.#sides(area);
    const x = clamp(drag.x, low + 2, high - 3);
    const y = clamp(drag.y, Math.max(area.top, first, 0) + 2, Math.min(area.bottom, final, globalThis.innerHeight) - 3);
    const target = this.#view.host.getRootNode().elementFromPoint(x, y);
    const row = this.#view.rows.numberAt(target);
    const cell = this.#place(target) ?? (row >= 0 ? { row, column: 0 } : null);
    if (!cell || (cell.row === drag.cell.row && cell.column === drag.cell.column)) return;
    drag.cell = cell;
    if (drag.over) {
      this.dragged = true;
      drag.over(cell);
      return;
    }
    if (!drag.moved) {
      // 한 셀 안에서는 글자를 고를 수 있고 다른 셀로 넘어가면 셀 범위로 바꾼다.
      drag.moved = true;
      document.getSelection()?.removeAllRanges();
      this.element()?.focus({ preventScroll: true });
    }
    this.dragged = true;
    this.#view.host.classList.add("omgr-dragging");
    this.#change((core) => core.extend(cell.row, cell.column));
  }

  /** 포인터가 표의 왼쪽이나 오른쪽을 벗어났을 때 가장 가까운 셀이 있는 곳. 더 스크롤할 수 있으면 고정한 열의 안쪽이다. */
  #sides(area) {
    const { scroll, head } = this.#view;
    const [left, right] = [Math.max(area.left, 0), Math.min(area.right, globalThis.innerWidth)];
    const { x } = this.#drag;
    const room = scroll.scrollWidth - scroll.clientWidth;
    const pinned = (side) => [...head.querySelectorAll(`.omgr-pin-${side}`)].map((cell) => cell.getBoundingClientRect());
    const { rtl } = this.#view;
    const [least, most] = rtl ? [-room, 0] : [0, room];
    if (x > right && scroll.scrollLeft < most - 1) return [left, Math.min(right, ...pinned(rtl ? "left" : "right").map((box) => box.left))];
    if (x < left && scroll.scrollLeft > least + 1) return [Math.max(left, ...pinned(rtl ? "right" : "left").map((box) => box.right)), right];
    return [left, right];
  }

  #scroll() {
    const { x, y } = this.#drag;
    const { scroll } = this.#view;
    const area = scroll.getBoundingClientRect();
    const beyond = (value, low, high) => (value < low ? -SCROLL_STEP : value > high ? SCROLL_STEP : 0);
    const right = beyond(x, Math.max(area.left, 0), Math.min(area.right, globalThis.innerWidth - 1));
    const inside = beyond(y, area.top, area.bottom);
    const down = beyond(y, 8, globalThis.innerHeight - 8);
    if (!right && !inside && !down) return;
    scroll.scrollBy(right, inside);
    if (down) globalThis.scrollBy(0, down);
    this.#follow();
  }

  #endDrag = () => {
    if (!this.#drag) return;
    clearInterval(this.#drag.timer);
    const { done } = this.#drag;
    this.#drag = null;
    this.#view.host.classList.remove("omgr-dragging");
    document.removeEventListener("mousemove", this.#onMove);
    document.removeEventListener("mouseup", this.#endDrag);
    done?.();
  };

  /** 고른 범위에 걸친 행과 열. 떨어진 범위는 행과 열을 각각 모은다. 아직 받지 않은 행이 있으면 `keys`가 null이다. */
  spread() {
    const { areas } = this.snapshot;
    const { columns: { visible }, rows } = this.#view;
    const across = (from, to) => [...new Set(areas.flatMap((area) => Array.from({ length: area[to] - area[from] + 1 }, (_, at) => area[from] + at)))].sort((a, b) => a - b);
    const numbers = across("top", "bottom");
    const keys = numbers.map((number) => rows.entry(number)?.key);
    return { rows: numbers.length, keys: keys.includes(undefined) ? null : keys, columns: across("left", "right").map((at) => visible[at]) };
  }

  // ── 복사 ─────────────────────────────────────────────────────

  /**
   * 고른 셀을 클립보드에 넣을 `{ count, blocked, targets, plain, html, original }`로 만든다. 넣을 수 없으면 `reason`이 까닭이다.
   * `blocked`는 권한이 없어 뺀 셀의 수, `targets`는 넣은 셀, `original`은 이 표에 붙여 넣을 때 쓸 원래 값이다.
   */
  take({ titles = false, whole = false, max = COPY_LIMIT } = {}) {
    const { access, edits, columns: { visible }, columnsByKey, rows: list } = this.#view;
    const limited = access.varies("copy");
    if (this.snapshot.count > max || this.#core.copySize() > COPY_LIMIT) return { count: this.snapshot.count, reason: "copyTooMany" };
    const grid = JSON.parse(this.#core.copyGrid());
    const taken = { count: 0, blocked: 0, targets: [] };
    if (!grid) return taken;
    const rows = grid.rows.map((row, at) => grid.columns.map((column, index) => {
      if (!grid.selected[at][index]) return { text: "", numeric: false };
      const { key = null, row: value } = list.entry(row) ?? {};
      if (limited && !access.allows("copy", { key, column: visible[column], row: value })) {
        taken.blocked += 1;
        return { text: "", numeric: false };
      }
      taken.count += 1;
      if (key !== null && taken.targets.length < TARGET_LIMIT) taken.targets.push({ key, column: visible[column] });
      return list.text(row, column);
    }));
    const { count, blocked } = taken;
    // 일부만 복사된 줄 모르고 쓰는 일을 막는다.
    if (rows.some((row) => row.includes(null))) return { count, reason: "copyUnloaded" };
    if (count === 0) return taken;
    if (whole && blocked > 0) return { count, reason: "cutLimited" };
    if (titles) rows.unshift(grid.columns.map((column) => ({ text: columnsByKey.get(visible[column]).title, numeric: false })));
    // 한 셀은 다른 곳에 글자로 붙일 때가 많아 원문 그대로 둔다. 엑셀은 텍스트 서식이 있는 HTML을 읽는다.
    const plain = count === 1 && blocked === 0 && !titles ? rows[0][0].text : toTsv(rows);
    // 글자가 같아도 다른 곳에서 복사한 것일 수 있으므로 표시로 알아본다.
    const original = edits && !titles && blocked === 0 ? { mark: randomKey(), text: plain, cells: this.#originals(grid) } : null;
    return { ...taken, plain, html: toHtml(rows, original?.mark ?? null), original };
  }

  #originals(grid) {
    const { columns: { visible }, edits, formulas, rows } = this.#view;
    return grid.rows.map((row, at) => grid.columns.map((column, index) => {
      if (!grid.selected[at][index]) return null;
      const { key, row: value } = rows.entry(row);
      const name = visible[column];
      return { key, column: name, value: this.#view.columnOf(key, name, value).blank ? null : edits.shown(key, value)[name] ?? null, formula: formulas?.clip(key ?? null, name) ?? null };
    }));
  }
}
