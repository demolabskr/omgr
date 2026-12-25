// 한 표를 둘이나 넷으로 나눈 영역. 자료, 고정, 선택과 편집은 함께 쓰고 스크롤과 그린 요소만 따로 갖는다.
// 표의 다른 부분은 마지막에 누른 «지금 영역»만 안다.

import { h } from "./dom.js";
import { ColumnLayer } from "./column-layer.js";
import { openMenu } from "./menu.js";
import { RowLayer } from "./row-layer.js";
import { veil } from "./veil.js";

export const DIRECTIONS = ["none", "rows", "columns", "both"];
/** 분할선을 이보다 끝으로 밀면 나누기를 푼다. */
const CLOSE = 0.06;
/** 화살표 키 한 번에 옮기는 비율 */
const STEP = 0.05;
/** 높이를 정하지 않은 표를 나눌 때의 가장 낮은 높이(px) */
export const SPLIT_HEIGHT = 360;

const clamp = (value) => Math.min(Math.max(value, 0.1), 0.9);
const ratio = (value, fallback) => (Number.isFinite(value) && value > 0 && value < 1 ? clamp(value) : fallback);
const spots = { none: [[0, 0]], rows: [[0, 0], [1, 0]], columns: [[0, 0], [0, 1]], both: [[0, 0], [0, 1], [1, 0], [1, 1]] };

/**
 * 영역이 보는 화면. 그 영역의 요소와 행, 열만 바꿔 보이고 나머지는 원래 화면의 것이다.
 * 비공개 필드를 쓰는 함수가 많아 원래 화면에 묶어 부른다.
 */
function frame(view, pane, own) {
  const bound = new Map();
  return new Proxy(view, {
    get(target, name) {
      if (Object.hasOwn(own, name)) return own[name](pane);
      const value = Reflect.get(target, name, target);
      if (typeof value !== "function") return value;
      if (bound.get(name)?.[0] !== value) bound.set(name, [value, value.bind(target)]);
      return bound.get(name)[1];
    },
    set(target, name, value) {
      return Reflect.set(target, name, value, target);
    },
  });
}

export class Panes {
  #view;
  #cores;
  #handles = {};
  #drag = null;
  /** 사용자가 지금 움직이는 영역. 함께 스크롤할 때 이 영역만 나머지를 이끈다. */
  #lead = null;
  list = [];
  /** 모든 영역의 너비를 맞추는 중이다. */
  busy = false;
  state;

  constructor(view, cores) {
    this.#view = view;
    this.#cores = cores;
    this.state = this.read(view.options.split);
    this.list.push(this.#create(null));
  }

  /** 앱이나 저장소가 준 값에서 쓸 수 있는 것만 받는다. */
  read(given, base = this.#view.options.split) {
    const { direction, x, y, scroll, columns } = given ?? {};
    return {
      direction: DIRECTIONS.includes(direction) ? direction : base.direction,
      x: ratio(x, base.x), y: ratio(y, base.y),
      scroll: ["each", "linked"].includes(scroll) ? scroll : base.scroll,
      columns: ["shared", "each"].includes(columns) ? columns : base.columns,
    };
  }

  /** 사용자가 나누고 합칠 수 있는지 */
  get user() {
    return this.#view.options.split.user;
  }

  get on() {
    return this.state.direction !== "none";
  }

  /** 열의 배치와 너비를 함께 쓰는지 */
  get shared() {
    return this.state.columns === "shared";
  }

  /** 앱과 저장소에 줄 상태 */
  get saved() {
    const others = this.shared ? [] : this.list.slice(1).map(({ columns }) => columns.state);
    return { ...this.state, ...(others.length > 0 ? { others } : {}) };
  }

  #create(main) {
    const { ColumnCore, ViewportCore, fitPins } = this.#cores;
    const pane = { row: 0, column: 0 };
    const quiet = { snapshot: { current: null, areas: [], count: 0 }, reset() {}, repaint: () => this.#view.cells.mirror(pane) };
    pane.view = frame(this.#view, pane, {
      scroll: () => pane.scroll, table: () => pane.table, head: () => pane.head, rows: () => pane.rows, columns: () => pane.columns,
      box: () => (this.on ? pane.box : null),
      cells: () => (this.#view.pane === pane ? this.#view.cells : quiet),
      loading: () => (this.on ? { far: (on) => { pane.far.hidden = !on; } } : this.#view.loading),
    });
    pane.columns = new ColumnLayer(pane.view, ColumnCore, main && this.shared ? main.columns : null);
    if (main && !this.shared) {
      pane.columns.allow(JSON.parse(main.columns.allowed || "[]"));
      pane.columns.restore(main.columns.backup);
    }
    pane.rows = new RowLayer(pane.view, { ViewportCore, fitPins }, main?.rows ?? null);
    return pane;
  }

  #remove(pane) {
    this.list.splice(this.list.indexOf(pane), 1);
    pane.rows.leave();
    pane.columns.dispose();
  }

  dispose() {
    this.#endDrag();
    for (const pane of this.list.slice(1)) pane.columns.dispose();
  }

  // ── 나누기 ───────────────────────────────────────────────────

  /** 방향에 맞게 영역을 만들거나 없앤다. 없앤 영역에서 보던 자리는 옆에 남은 영역이 이어받는다. */
  #fit() {
    const [main] = this.list;
    const active = this.#view.pane;
    const places = spots[this.state.direction];
    const at = (row, column) => this.list.find((pane) => pane.row === row && pane.column === column);
    const kept = places.map(([row, column]) => at(row, column)).filter(Boolean);
    if (active && !kept.includes(active)) {
      const next = kept.find(({ row }) => row === active.row) ?? kept.find(({ column }) => column === active.column) ?? main;
      next.rows.aim(active.rows.anchor);
      next.left = active.scroll?.scrollLeft ?? 0;
      this.activate(next);
    }
    for (const pane of [...this.list]) if (!kept.includes(pane)) this.#remove(pane);
    this.list = places.map(([row, column]) => {
      const pane = at(row, column) ?? this.#create(main);
      if (kept.includes(pane)) return pane;
      Object.assign(pane, { row, column, left: main.scroll?.scrollLeft ?? 0 });
      pane.rows.aim(main.rows.anchor);
      return pane;
    });
  }

  /** 다시 세우기 전에 영역마다의 가로 자리를 적어 둔다. 세로는 행이 기억한다. */
  hold() {
    for (const pane of this.list) if (pane.scroll) pane.left ??= pane.scroll.scrollLeft;
  }

  /** 다시 세운 뒤에 부른다. */
  resume() {
    for (const pane of this.list) {
      pane.scroll.scrollLeft = pane.left ?? 0;
      pane.left = null;
    }
  }

  /** 상태를 바꾼다. 바뀌었으면 true다. 화면은 부른 쪽이 다시 세운다. */
  change(given) {
    const before = this.state;
    const next = this.read(given, this.state);
    const lists = Array.isArray(given?.others) ? given.others : null;
    if (JSON.stringify(next) === JSON.stringify(before) && !lists) return false;
    if (next.columns !== this.state.columns) {
      // 열의 배치를 함께 쓰는 방식이 바뀌면 첫 영역만 남기고 다시 만든다.
      this.activate(this.list[0]);
      while (this.list.length > 1) this.#remove(this.list.at(-1));
    }
    this.state = next;
    this.#fit();
    if (lists && !this.shared) {
      this.list.slice(1).forEach((pane, at) => {
        try {
          if (lists[at]) pane.columns.restore(lists[at]);
        } catch {
          // 저장한 값이 깨졌으면 첫 영역의 배치로 둔다.
        }
      });
    }
    return true;
  }

  /** 요소를 만들고 표를 놓을 것을 돌려준다. `make(pane)`은 영역 하나의 표를 만든다. */
  build(make) {
    this.#endDrag();
    this.#fit();
    for (const pane of this.list) make(pane);
    if (!this.on) {
      for (const pane of this.list) pane.box = null;
      this.element = this.list[0].scroll;
      return this.element;
    }
    const { t, options } = this.#view;
    const cut = { x: ["columns", "both"].includes(this.state.direction), y: ["rows", "both"].includes(this.state.direction) };
    this.element = h("div", { className: "omgr-panes", "data-direction": this.state.direction });
    for (const pane of this.list) {
      pane.far = h("div", { className: "omgr-loading", "data-mode": "far", hidden: "" }, veil({ quiet: true, spinner: this.#view.options.loading.spinner }));
      const down = pane.row > 0 ? "Bottom" : cut.y ? "Top" : "";
      const side = pane.column > 0 ? "Right" : cut.x ? "Left" : "";
      pane.box = h("div", { className: "omgr-pane", role: "group", "aria-label": t("paneName", { label: options.label, place: [down, side].filter(Boolean).map((name) => t(`pane${name}`)).join(" ") }) }, pane.scroll, pane.far);
      Object.assign(pane.box.style, { gridRow: String(pane.row * 2 + 1), gridColumn: String(pane.column * 2 + 1) });
      const enter = () => this.activate(pane);
      // 표의 처리기보다 먼저 알아야 누른 셀이 이 영역의 것이 된다.
      for (const name of ["pointerdown", "mousedown", "focusin", "contextmenu"]) pane.box.addEventListener(name, enter, true);
      for (const name of ["wheel", "touchstart", "pointerdown", "keydown"]) pane.box.addEventListener(name, () => { this.#lead = pane; }, { capture: true, passive: true });
      this.element.append(pane.box);
    }
    this.#handles = {};
    if (cut.x) this.element.append(this.#handle("x"));
    if (cut.y) this.element.append(this.#handle("y"));
    this.#place();
    this.#mark();
    return this.element;
  }

  #mark() {
    for (const pane of this.list) pane.box?.toggleAttribute("data-active", this.on && pane === this.#view.pane);
  }

  // ── 지금 영역 ─────────────────────────────────────────────────

  /** 셀 이동, 찾기와 붙여넣기를 할 영역을 바꾼다. 고치던 값은 먼저 확정한다. */
  activate(pane) {
    const view = this.#view;
    if (view.pane === pane) return;
    view.edits?.close({ leave: true });
    // 열이 서로 다르면 같은 열의 자리로 옮긴다.
    const { column } = view.cells?.place ?? {};
    const current = view.cells?.snapshot.current;
    view.pane = pane;
    this.#lead = pane;
    this.#mark();
    if (!pane.scroll?.isConnected || !view.snapshot) return;
    if (view.fill) pane.scroll.append(view.fill.element);
    if (view.touch) pane.scroll.append(view.touch.element);
    if (this.shared) view.cells.repaint();
    else {
      const at = pane.columns.visible.indexOf(column);
      view.cells.reset({ rows: pane.rows.count, columns: pane.columns.visible.length, moved: current && { row: current.row, column: Math.max(at, 0) } });
      queueMicrotask(() => { if (!view.disposed) view.commit(); });
    }
  }

  /** 다음 영역의 현재 셀로 초점을 옮긴다. */
  step(by) {
    if (!this.on) return;
    const at = this.list.indexOf(this.#view.pane);
    this.activate(this.list[(at + by + this.list.length) % this.list.length]);
    const { cells, scroll } = this.#view;
    if (cells.snapshot.current) cells.refocus();
    else scroll.focus({ preventScroll: true });
  }

  // ── 스크롤 ───────────────────────────────────────────────────

  /** 좌우로 놓인 영역은 세로로, 위아래로 놓인 영역은 가로로 맞춘다. */
  scrolled(pane) {
    pane.rows.onScroll();
    if (!this.on || this.state.scroll !== "linked" || pane !== (this.#lead ?? this.#view.pane)) return;
    for (const other of this.list) {
      if (other === pane) continue;
      if (other.row === pane.row) other.rows.follow(pane.rows.anchor, pane.scroll.scrollTop);
      if (other.column === pane.column && other.scroll.scrollLeft !== pane.scroll.scrollLeft) other.scroll.scrollLeft = pane.scroll.scrollLeft;
    }
  }

  // ── 크기 ─────────────────────────────────────────────────────

  /** 열을 나눌 너비. 함께 쓰는 배치는 나누기 전의 너비로 정한다. */
  widthFor(scroll) {
    if (!this.on || !this.shared) return scroll.clientWidth;
    return this.element.clientWidth - (scroll.offsetWidth - scroll.clientWidth);
  }

  /** 고정한 열의 한도를 정할 너비. 가장 좁은 영역에서도 본문이 남아야 한다. */
  narrowest(scroll) {
    if (!this.on || !this.shared) return scroll.parentElement.clientWidth;
    return Math.min(...this.list.map(({ box }) => box.clientWidth));
  }

  /** 화면이나 열의 너비가 바뀌었다. 모든 영역의 너비를 맞춘다. */
  relayout() {
    const view = this.#view;
    if (!view.snapshot || this.busy) return;
    this.busy = true;
    let again = false;
    try {
      for (const pane of this.list) again = pane.columns.arrange() || again;
      if (!again) view.rows.settleAll();
    } finally {
      this.busy = false;
    }
    if (again) view.commit();
    else view.pinsFitted();
  }

  #place() {
    const { style } = this.element;
    for (const [track, name] of [["gridTemplateColumns", "x"], ["gridTemplateRows", "y"]]) {
      const value = this.state[name];
      style[track] = this.#handles[name] ? `minmax(0, ${value}fr) var(--omgr-pane-gap) minmax(0, ${1 - value}fr)` : "minmax(0, 1fr)";
      // 반 픽셀로 나뉘면 고정한 행 아래로 본문이 비친다. round()를 모르는 브라우저에서는 위의 값이 남는다.
      if (this.#handles[name]) style[track] = `minmax(0, round((100% - var(--omgr-pane-gap)) * ${value}, 1px)) var(--omgr-pane-gap) minmax(0, 1fr)`;
    }
    for (const [name, handle] of Object.entries(this.#handles)) handle.setAttribute("aria-valuenow", String(Math.round(this.state[name] * 100)));
  }

  #handle(name) {
    const { t } = this.#view;
    const handle = h("div", {
      className: "omgr-pane-handle", role: "separator", tabindex: "0", "data-axis": name, "data-focus": `pane:${name}`,
      "aria-orientation": name === "x" ? "vertical" : "horizontal", "aria-valuemin": "10", "aria-valuemax": "90", "aria-label": t(name === "x" ? "paneHandleX" : "paneHandleY"), title: t("paneHandleHint"),
      on: { pointerdown: (event) => this.#press(event, name), keydown: (event) => this.#key(event, name), dblclick: () => this.#close(name) },
    });
    this.#handles[name] = handle;
    return handle;
  }

  #move(name, value) {
    this.state = { ...this.state, [name]: clamp(value) };
    this.#place();
  }

  /** 그 분할선만 없앤다. */
  #close(name) {
    const { direction } = this.state;
    const next = direction !== "both" ? "none" : name === "x" ? "rows" : "columns";
    this.#view.setSplit({ direction: next, [name]: 0.5 }, "user");
  }

  #key(event, name) {
    const ahead = this.#view.rtl ? -STEP : STEP;
    const step = { x: { ArrowLeft: -ahead, ArrowRight: ahead }, y: { ArrowUp: -STEP, ArrowDown: STEP } }[name][event.key];
    if (step !== undefined) {
      this.#move(name, this.state[name] + step);
      this.#view.paneMoved("user");
    } else if (event.key === "Delete" || event.key === "Backspace") this.#close(name);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  #press(event, name) {
    // 다른 손가락으로 다른 분할선을 함께 끌지 않는다.
    if (event.button !== 0 || this.#drag) return;
    event.preventDefault();
    const handle = this.#handles[name];
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    this.#drag = { id: event.pointerId, name, before: this.state[name], at: this.state[name], moved: false, handle };
    handle.addEventListener("pointermove", this.#onMove);
    handle.addEventListener("pointerup", this.#onUp);
    handle.addEventListener("pointercancel", this.#onCancel);
    document.addEventListener("keydown", this.#onEscape, true);
  }

  #onMove = (event) => {
    const drag = this.#drag;
    if (event.pointerId !== drag.id) return;
    const box = this.element.getBoundingClientRect();
    drag.at = drag.name === "x" ? (this.#view.rtl ? box.right - event.clientX : event.clientX - box.left) / box.width : (event.clientY - box.top) / box.height;
    drag.moved = true;
    // 놓으면 사라질 자리임을 미리 보인다.
    drag.handle.toggleAttribute("data-closing", drag.at < CLOSE || drag.at > 1 - CLOSE);
    this.#move(drag.name, drag.at);
  };

  #endDrag() {
    const drag = this.#drag;
    if (!drag) return null;
    this.#drag = null;
    drag.handle.removeAttribute("data-closing");
    drag.handle.removeEventListener("pointermove", this.#onMove);
    drag.handle.removeEventListener("pointerup", this.#onUp);
    drag.handle.removeEventListener("pointercancel", this.#onCancel);
    document.removeEventListener("keydown", this.#onEscape, true);
    return drag;
  }

  #onUp = (event) => {
    if (event.pointerId !== this.#drag.id) return;
    const { name, at, moved } = this.#endDrag();
    if (!moved) return;
    if (at < CLOSE || at > 1 - CLOSE) this.#close(name);
    else this.#view.paneMoved("user");
  };

  #onCancel = (event) => {
    if (event && event.pointerId !== this.#drag.id) return;
    const { name, before } = this.#endDrag();
    this.#move(name, before);
  };

  #onEscape = (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    this.#onCancel();
  };

  // ── 메뉴 ─────────────────────────────────────────────────────

  /** 나누는 방향과 맞추는 방식을 고르는 메뉴 */
  choose() {
    const view = this.#view;
    const { t, options } = view;
    const button = view.bar?.button("split");
    const to = (change) => () => {
      view.setSplit(change, "user");
      view.bar?.focus("split");
    };
    const { direction, scroll, columns } = this.state;
    openMenu({
      anchor: button ?? view.scroll, label: t("command.split"), icons: options.icons, motion: view.appear,
      items: [
        ...DIRECTIONS.map((name) => ({ label: t(`split.${name}`), checked: direction === name, run: to({ direction: name }) })),
        ...(this.on ? ["|",
          { label: t("splitLinked"), checked: scroll === "linked", run: to({ scroll: scroll === "linked" ? "each" : "linked" }) },
          { label: t("splitOwnColumns"), checked: columns === "each", run: to({ columns: columns === "each" ? "shared" : "each" }) },
        ] : []),
      ],
    });
  }
}
