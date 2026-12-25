// 열의 너비, 이동, 묶음과 머리글. 계산은 핵심 로직이 하고 여기서는 재기, 끌기와 표시만 맡는다.

import { guard } from "./core.js";
import { lettersOf } from "./formula-layer.js";
import { button, h, setText } from "./dom.js";

const SORT_LABEL = { asc: "ascending", desc: "descending" };
/** 이만큼 끌기 전에는 누른 것으로 본다(px). */
const DRAG_DISTANCE = 5;
const EDGE = 32;
const SCROLL_STEP = 16;
/** 한 셀의 긴 글이 화면을 다 차지하지 않게 한다. */
const FIT_LIMIT = 800;

const itemOf = (cell) => ({ [cell.dataset.kind]: cell.dataset.item });

/** 열과 묶음의 배치. 없는 열이나 겹친 열을 묶었으면 던진다. 표를 만들기 전에 옵션을 확인할 때도 쓴다. */
export function createColumns(ColumnCore, { columns, columnGroups }) {
  return guard(() => new ColumnCore(
    JSON.stringify(columns.map(({ key, width, flex, minWidth, maxWidth, resizable, movable, hideable, hidden, pin }) =>
      ({ key, width, flex, minWidth, maxWidth, resizable, movable, hideable, hidden, pin }))),
    JSON.stringify(columnGroups.map(function plain({ key, children, representative, collapsed, collapsible }) {
      return { key, representative, collapsed, collapsible, children: children.map((child) => (typeof child === "string" ? child : plain(child))) };
    })),
  ));
}

export class ColumnLayer {
  #view;
  /** 핵심 로직과 바뀔 때마다 느는 수. 열 배치를 함께 쓰는 영역은 같은 것을 갖는다. */
  #shared;
  #main;
  #seen = -1;
  #snapshot = null;
  #widths = [];
  #positions = { starts: [0], leftWidth: 0, rightWidth: 0 };
  #available = -1;
  #drawn = "";
  /** 너비를 잰 조회 결과 */
  #measured = null;
  #drag = null;
  #observer;
  #justDragged = false;

  /** `main`을 주면 그 영역과 열 배치와 너비를 함께 쓴다. */
  constructor(view, ColumnCore, main = null) {
    this.#view = view;
    this.#main = main;
    this.#shared = main ? main.#shared : { core: createColumns(ColumnCore, view.options), turn: 0, users: 0, allowed: "" };
    this.#shared.users += 1;
    this.#observer = new ResizeObserver(() => this.#resized());
  }

  /** 나눈 영역은 하나만 넓어져도 고정할 열의 한도가 함께 바뀐다. */
  #resized() {
    if (this.#view.panes) this.#view.panes.relayout();
    else this.relayout();
  }

  get #core() {
    return this.#shared.core;
  }

  get snapshot() {
    if (this.#seen !== this.#shared.turn) {
      this.#seen = this.#shared.turn;
      this.#snapshot = JSON.parse(this.#call("snapshot"));
      this.#available = -1;
    }
    return this.#snapshot;
  }

  /** 화면을 새로 만들었다. */
  attach() {
    this.#observer.disconnect();
    this.#observer.observe(this.#view.scroll);
    this.#drawn = "";
    this.#available = -1;
    this.indicator = h("div", { className: "omgr-drop-line", hidden: "" });
    this.#view.scroll.append(this.indicator);
  }

  dispose() {
    this.#endDrag();
    this.#observer.disconnect();
    this.#shared.users -= 1;
    if (this.#shared.users === 0) this.#core.free();
  }

  #call(name, ...args) {
    return guard(() => this.#core[name](...args));
  }

  /** 배치가 바뀌었다. 함께 쓰는 영역도 다음에 쓸 때 다시 읽는다. */
  #touch() {
    this.#shared.turn += 1;
  }

  get visible() {
    return this.snapshot.visible;
  }

  /** 열마다의 시작 위치와 고정 영역의 너비(px). 체크박스 칸은 왼쪽 고정 영역에 든다. */
  get positions() {
    return this.#positions;
  }

  /** 화면에 놓은 차례. 숨긴 열도 들어 있다. */
  get order() {
    return this.snapshot.items.filter(({ kind }) => kind === "column").map(({ key }) => key);
  }

  /** 볼 수 있는 열이 바뀌었으면 배치에서 뺀다. 바뀌었는지 돌려준다. */
  allow(keys) {
    const allowed = JSON.stringify(keys);
    if (allowed === this.#shared.allowed) return false;
    this.#shared.allowed = allowed;
    this.#call("setAllowed", allowed);
    this.#touch();
    return true;
  }

  /** 앱과 저장소에 줄 상태. 볼 수 없는 열은 들어 있지 않다. */
  get state() {
    return JSON.parse(this.#call("shareable"));
  }

  /** 되돌릴 때 쓰는 전체 상태 */
  get backup() {
    return JSON.parse(this.#call("state"));
  }

  get allowed() {
    return this.#shared.allowed;
  }

  restore(state) {
    this.#call("restore", JSON.stringify(state));
    this.#touch();
  }

  // ── 배치 바꾸기 ───────────────────────────────────────────────

  /** 배치를 바꾸는 모든 동작. 실제로 바뀌었는지 돌려준다. */
  change(name, ...args) {
    const plain = args.map((arg) => (arg === null ? undefined : typeof arg === "object" ? JSON.stringify(arg) : arg));
    const changed = this.#call(name, ...plain) !== false;
    if (changed) this.#touch();
    return changed;
  }

  /** 고정을 접거나 펼쳤다. 다음에 그릴 때 다시 맞춘다. */
  refit() {
    this.#touch();
  }

  /** 한 열이나 여러 열을 지금 쪽의 내용에 맞춘다. */
  fit(keys = this.visible) {
    this.#view.rows.sample();
    const natural = this.#natural(keys);
    return natural !== null && this.change("fit", natural);
  }

  // ── 너비 ─────────────────────────────────────────────────────

  /** 내용의 너비를 잰다. 화면에 없으면 null이다. */
  #natural(keys) {
    const { table, scroll } = this.#view;
    if (scroll.clientWidth === 0) return null;
    table.classList.add("omgr-measuring");
    const cells = [...table.tHead.querySelectorAll('th[data-kind="column"]')].filter((cell) => keys.includes(cell.dataset.item));
    const limit = Math.max(FIT_LIMIT, 1);
    const natural = Object.fromEntries(cells.map((cell) => [cell.dataset.item, Math.min(Math.ceil(cell.getBoundingClientRect().width), limit)]));
    table.classList.remove("omgr-measuring");
    return natural;
  }

  isMeasured(result) {
    return result === this.#measured;
  }

  /** 새 결과를 그린 뒤에 부른다. 너비를 정하지 않은 열만 잰다. */
  measure(result) {
    // 카드로 놓인 셀에서는 열의 너비를 잴 수 없다. 표로 돌아온 다음에 잰다.
    if (this.isMeasured(result) || this.#view.cards?.on) return;
    if (this.#main) {
      // 먼저 그린 영역이 잰 너비를 함께 쓴다.
      this.#measured = result;
      return;
    }
    const open = this.visible.filter((key) => {
      const { width, flex } = this.#view.columnsByKey.get(key);
      return width === null && flex === null;
    });
    if (open.length > 0) {
      const natural = this.#natural(open);
      if (natural === null) return;
      this.#call("measure", JSON.stringify(natural));
    }
    this.#measured = result;
    this.#available = -1;
  }

  /** 화면 크기나 너비가 바뀌었다. 조회 결과가 그대로일 때 부른다. */
  relayout() {
    if (!this.#view.snapshot) return;
    // 화면을 돌리거나 창을 줄여 카드와 표를 오간다.
    if (this.#view.cards?.stale) {
      this.#view.commit();
      return;
    }
    if (this.#view.panes?.on && this.#view.panes.shared && !this.#view.panes.busy) {
      this.#view.panes.relayout();
      return;
    }
    if (this.arrange()) {
      this.#view.commit();
      return;
    }
    this.#view.rows.settle();
    this.#view.pinsFitted();
  }

  /** 너비를 나누고 고정할 열을 정한다. 보이는 고정이 바뀌어 머리글을 다시 만들어야 하면 true다. */
  arrange() {
    const { scroll, table } = this.#view;
    if (scroll.clientWidth === 0 || !table.tHead.rows.length) return false;
    if (this.#view.cards?.on) {
      scroll.style.minWidth = "";
      scroll.parentElement.classList.toggle("omgr-over", scroll.style.minHeight !== "");
      this.#available = -1;
      return false;
    }
    if (this.#measured === null) this.measure(this.#view.rows.store.result);
    const check = table.tHead.querySelector("th.omgr-check").getBoundingClientRect().width || this.#view.checkWidth;
    // 나누어도 열 너비는 나누기 전과 같다.
    const available = Math.max((this.#view.panes?.widthFor(scroll) ?? scroll.clientWidth) - check, 0);
    void this.snapshot;
    if (available === this.#available) return false;
    this.#available = available;
    const before = this.#widths.join();
    this.#widths = JSON.parse(this.#call("arrange", available));
    this.#snapshot = JSON.parse(this.#call("snapshot"));
    // 줄이 달라지기 전의 자리를 기억해야 하므로 너비를 바꾸기 전에 알린다.
    if (this.#widths.join() !== before) this.#view.rows.remeasure();
    const columns = [...this.cols.children].slice(1);
    let total = this.#view.checkWidth;
    this.#widths.forEach((width, index) => {
      total += width;
      if (columns[index]) columns[index].style.width = `${width}px`;
    });
    table.style.width = `${total}px`;
    this.#place();
    if (!this.#fitPins()) return false;
    this.#touch();
    return true;
  }

  /** 고정한 열이 멈출 자리를 알린다. */
  #place() {
    const { left, right } = this.snapshot;
    const { table, checkWidth, scroll } = this.#view;
    const widths = this.#widths;
    const starts = [checkWidth];
    widths.forEach((width, column) => starts.push(starts[column] + width));
    for (let column = 0; column < left; column += 1) table.style.setProperty(`--omgr-left-${column}`, `${starts[column]}px`);
    const end = starts.at(-1);
    for (let column = 0; column < right; column += 1) table.style.setProperty(`--omgr-right-${column}`, `${end - starts[widths.length - column]}px`);
    this.#positions = { starts, leftWidth: left > 0 ? starts[left] : 0, rightWidth: end - starts[widths.length - right] };
    // 필수 고정만으로 본문이 남지 않으면 표를 넓히고 바깥에서 움직이게 한다.
    const { leftWidth, rightWidth } = this.#positions;
    const least = leftWidth + rightWidth + this.#view.options.pinLimits.centerWidth;
    const over = left + right > 0 && least > scroll.parentElement.clientWidth;
    scroll.style.minWidth = over ? `${least}px` : "";
    scroll.parentElement.classList.toggle("omgr-over", over || scroll.style.minHeight !== "");
  }

  get #space() {
    const { scroll, checkWidth, options } = this.#view;
    const { width: ratio, centerWidth: center, columns } = options.pinLimits;
    return JSON.stringify({ total: this.#view.panes?.narrowest(scroll) ?? scroll.parentElement.clientWidth, check: checkWidth, ratio, center, columns });
  }

  #fitPins() {
    return this.#call("fitPins", this.#space, this.#view.rows.pins.collapsed);
  }

  /** 고정한 열이 한도를 넘는지. 화면에 없으면 개수만 본다. */
  get pinsOver() {
    return this.#call("pinsOver", this.#space);
  }

  // ── 머리글 ────────────────────────────────────────────────────

  /** 배치가 바뀌었으면 머리글을 다시 만든다. 바뀌었는지 돌려준다. */
  renderHead(pageCheck, known) {
    // 볼 수 있는 열을 모르는 동안에는 제목을 만들지 않는다.
    const { header, visible, left, right } = known ? this.snapshot : { header: [], visible: [], left: 0, right: 0 };
    const drawn = JSON.stringify([header, visible, left, right]);
    if (drawn === this.#drawn) return false;
    this.#drawn = drawn;
    const rows = header.length > 0 ? header : [[]];
    this.cols = h("colgroup", {}, h("col", { className: "omgr-check-col" }), ...visible.map(() => h("col")));
    this.cols.firstChild.style.width = `${this.#view.checkWidth}px`;
    this.#view.table.querySelector("colgroup")?.remove();
    this.#view.table.prepend(this.cols);
    this.#view.head.replaceChildren(...rows.map((cells, index) => h("tr", {},
      ...(index === 0 ? [h("th", { scope: "col", className: `omgr-check${left > 0 ? " omgr-pin-left" : ""}`, rowspan: String(rows.length) }, h("label", {}, pageCheck))] : []),
      ...cells.map((cell) => {
        const element = cell.kind === "group" ? this.#groupCell(cell) : this.#columnCell(cell);
        element.dataset.part = cell.start < left ? "left" : cell.start >= visible.length - right ? "right" : "center";
        this.#view.rows.pinCell(element, cell.start, cell.colspan);
        return element;
      }),
      ...(index === 0 && this.#view.cards && known ? [this.#view.cards.head()] : []))));
    this.#view.head.classList.toggle("omgr-head-groups", rows.length > 1);
    this.#measured = null;
    this.#available = -1;
    return true;
  }

  #groupCell({ key, colspan, rowspan, collapsed, collapsible }) {
    const { t } = this.#view;
    const { title } = this.#view.groupsByKey.get(key);
    const cell = h("th", { scope: "colgroup", className: "omgr-group", colspan, rowspan, "data-kind": "group", "data-item": key });
    if (collapsible) {
      const toggle = button("", () => this.#view.arrangeColumns("group", key, "setCollapsed", key, !collapsed), "omgr-group-toggle");
      toggle.dataset.focus = `group:${key}`;
      toggle.setAttribute("aria-expanded", String(!collapsed));
      toggle.setAttribute("aria-label", t(collapsed ? "groupExpand" : "groupCollapse", { title }));
      cell.append(toggle);
    }
    cell.append(h("span", { className: "omgr-head-text", text: title, title }));
    return cell;
  }

  #columnCell({ key, colspan, rowspan }) {
    const view = this.#view;
    const column = view.columnsByKey.get(key);
    const cell = h("th", { scope: "col", className: `omgr-${column.align}`, colspan, rowspan, "data-kind": "column", "data-item": key, "data-column": key });
    const text = h("span", { className: "omgr-head-text", text: column.title });
    if (view.options.formulas?.addresses) cell.dataset.letter = lettersOf(this.visible.indexOf(key));
    if (column.sortable) {
      const sort = button("", (event) => {
        if (!this.#justDragged) view.sort(key, event.shiftKey);
      }, "omgr-sort");
      sort.dataset.focus = `sort:${key}`;
      sort.title = view.options.maxSortKeys !== 1 ? `${column.title}\n${view.t("sortHint")}` : column.title;
      sort.append(text, h("span", { className: "omgr-sort-mark", "aria-hidden": "true" }), h("span", { className: "omgr-sort-order" }));
      cell.append(sort);
    } else {
      text.title = column.title;
      cell.append(text);
    }
    const { pin, pinRequired } = this.snapshot.items.find((item) => item.kind === "column" && item.key === key) ?? {};
    if (pin && !this.snapshot.released.includes(key)) {
      cell.classList.add("omgr-pinned");
      if (pinRequired || !view.options.settings?.pins) cell.append(h("span", { className: "omgr-pin-mark", title: view.t("pinned") }));
      else {
        const unpin = button("", () => view.pinColumns([key], null), "omgr-pin-mark omgr-unpin");
        unpin.dataset.focus = `unpin:${key}`;
        unpin.title = view.t("unpinColumn", { title: column.title });
        unpin.setAttribute("aria-label", unpin.title);
        cell.append(unpin);
      }
    }
    if (column.resizable) {
      cell.append(h("span", {
        className: "omgr-resizer", "aria-hidden": "true",
        on: { pointerdown: (event) => this.#startResize(event, key), dblclick: () => view.arrangeColumns("width", key, "fit", [key]) },
      }));
    }
    return cell;
  }

  renderSort(sort, allowed = true) {
    this.#view.cards?.renderSort(sort, allowed);
    for (const cell of this.#view.head.querySelectorAll("th[data-column]")) {
      const key = cell.dataset.column;
      if (!this.#view.columnsByKey.get(key).sortable) continue;
      cell.querySelector(".omgr-sort").disabled = !allowed;
      const at = sort.findIndex((item) => item.key === key);
      cell.setAttribute("aria-sort", at >= 0 ? SORT_LABEL[sort[at].direction] : "none");
      const order = cell.querySelector(".omgr-sort-order");
      const several = at >= 0 && sort.length > 1;
      setText(order, several ? String(at + 1) : "");
      if (several) order.setAttribute("aria-label", this.#view.t("sortOrder", { order: at + 1 }));
      else order.removeAttribute("aria-label");
    }
  }

  // ── 끌기 ─────────────────────────────────────────────────────

  #listen(drag) {
    this.#endDrag();
    this.#drag = drag;
    document.addEventListener("pointermove", this.#onMove);
    document.addEventListener("pointerup", this.#onDrop);
    document.addEventListener("pointercancel", this.#onCancel);
    document.addEventListener("keydown", this.#onEscape, true);
  }

  #endDrag() {
    if (!this.#drag) return;
    clearInterval(this.#drag.timer);
    this.#view.group?.clearAim();
    this.#drag.cell?.classList.remove("omgr-moving");
    this.#drag = null;
    this.indicator.hidden = true;
    this.#view.host.classList.remove("omgr-dragging", "omgr-resizing");
    document.removeEventListener("pointermove", this.#onMove);
    document.removeEventListener("pointerup", this.#onDrop);
    document.removeEventListener("pointercancel", this.#onCancel);
    document.removeEventListener("keydown", this.#onEscape, true);
  }

  #startResize(event, key) {
    if (event.button !== 0) return;
    // 정렬 단추와 열 옮기기로 이어지지 않게 한다.
    event.preventDefault();
    event.stopPropagation();
    // 확인을 기다리던 너비가 있으면 확정된 너비에서 시작한다.
    this.#view.settleLayout();
    const width = this.#widths[this.visible.indexOf(key)];
    if (width === undefined) return;
    this.#listen({ kind: "resize", key, x: event.clientX, width, before: this.backup, moved: false });
    this.#view.host.classList.add("omgr-resizing");
  }

  /** 머리글을 끌면 열이나 묶음을 옮긴다. 터치는 가로 스크롤에 쓰므로 설정 창에서 옮긴다. */
  onHeadPress(event) {
    this.#justDragged = false;
    const cell = event.target.closest("th[data-kind]");
    if (!cell || event.button !== 0 || event.pointerType === "touch" || event.target.closest(".omgr-group-toggle, .omgr-pin-mark")) return;
    this.#listen({ kind: "move", cell, x: event.clientX, y: event.clientY, moved: false, drop: null, timer: null });
  }

  #onMove = (event) => {
    const drag = this.#drag;
    if (event.buttons === 0) {
      this.#onCancel();
      return;
    }
    if (drag.kind === "resize") {
      const width = drag.width + (event.clientX - drag.x) * (this.#view.rtl ? -1 : 1);
      if (event.clientX !== drag.x) drag.moved = true;
      if (drag.moved && this.change("resize", drag.key, Math.max(width, 0))) this.relayout();
      return;
    }
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) <= DRAG_DISTANCE) return;
      drag.moved = true;
      drag.cell.classList.add("omgr-moving");
      this.#view.host.classList.add("omgr-dragging");
      document.getSelection()?.removeAllRanges();
      drag.timer = setInterval(() => this.#scroll(), 40);
    }
    drag.at = event.clientX;
    // 묶는 기준의 영역에 놓으면 그 열로 묶는다.
    drag.group = drag.cell.dataset.kind === "column" && this.#view.group?.mayGroup(drag.cell.dataset.item) ? this.#view.group.aim(event.clientX, event.clientY) : null;
    if (drag.group !== null) {
      drag.drop = null;
      this.indicator.hidden = true;
      return;
    }
    this.#aim();
  };

  /** 포인터 자리에서 놓을 수 있는 이웃을 찾아 선을 긋는다. */
  #aim() {
    const drag = this.#drag;
    const item = itemOf(drag.cell);
    drag.drop = null;
    for (const cell of this.#view.head.querySelectorAll("th[data-kind]")) {
      const box = cell.getBoundingClientRect();
      // 고정한 영역과 가운데는 서로 넘나들지 않는다.
      if (cell === drag.cell || cell.dataset.part !== drag.cell.dataset.part || drag.at < box.left || drag.at > box.right) continue;
      const { rtl } = this.#view;
      const after = drag.at > (box.left + box.right) / 2 !== rtl;
      if (!this.#call("canMove", JSON.stringify(item), JSON.stringify(itemOf(cell)), after)) continue;
      drag.drop = { target: itemOf(cell), after };
      const area = this.#view.scroll.getBoundingClientRect();
      this.indicator.style.left = `${(after !== rtl ? box.right : box.left) - area.left + this.#view.scroll.scrollLeft - 1}px`;
      this.indicator.style.height = `${this.#view.table.offsetHeight}px`;
      break;
    }
    this.indicator.hidden = drag.drop === null;
  }

  #scroll() {
    if ((this.#drag.group ?? null) !== null) return;
    const { scroll } = this.#view;
    const area = scroll.getBoundingClientRect();
    const { at } = this.#drag;
    const step = at < area.left + EDGE ? -SCROLL_STEP : at > area.right - EDGE ? SCROLL_STEP : 0;
    if (!step) return;
    scroll.scrollBy(step, 0);
    this.#aim();
  }

  #onDrop = () => {
    const drag = this.#drag;
    this.#endDrag();
    if (!drag.moved) return;
    // 끌고 난 뒤의 click은 정렬이 아니다.
    this.#justDragged = true;
    setTimeout(() => { this.#justDragged = false; });
    if (drag.kind === "resize") {
      const after = this.backup;
      const undo = () => { this.restore(drag.before); this.relayout(); };
      this.#view.confirmLayout("width", drag.key, () => this.restore(after), { undo });
    } else if ((drag.group ?? null) !== null) this.#view.group.add(drag.cell.dataset.item, drag.group);
    else if (drag.drop) {
      const item = itemOf(drag.cell);
      this.#view.arrangeColumns("move", drag.cell.dataset.item, "moveTo", item, drag.drop.target, drag.drop.after);
    }
  };

  /** 끌던 것을 멈추고 끌기 전으로 되돌린다. */
  cancelDrag() {
    this.#onCancel();
  }

  #onCancel = () => {
    const drag = this.#drag;
    this.#endDrag();
    if (drag?.kind === "resize" && drag.moved) {
      this.restore(drag.before);
      this.relayout();
    }
  };

  #onEscape = (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    this.#onCancel();
  };
}
