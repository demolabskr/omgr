// 행 묶기: 묶는 기준의 상태, 기준을 고르는 영역, 묶음과 소계의 줄.
// 묶음을 펼치고 고르는 일은 계층형 표(tree-layer.js)가 맡는다.

import { byItems } from "./by-menu.js";
import { button, h } from "./dom.js";
import { byText, groupText, isHeadingKey, measureText, pathOf, wireBy, wireCalendar } from "./group-text.js";
import { icon } from "./icons.js";
import { openMenu } from "./menu.js";
import { keepBy, MAX_LEVELS, readByList, sameBy, SUBTOTALS } from "./options-group.js";

const same = (one, other) => JSON.stringify(one) === JSON.stringify(other);
/** 이만큼 움직여야 끌기로 본다(px). */
const DRAG_DISTANCE = 4;

export class GroupLayer {
  #view;
  #by;
  #subtotal;
  #calendar;
  #sign = null;
  /** 끌어 옮기는 기준 */
  #drag = null;
  #dragged = false;

  constructor(view) {
    this.#view = view;
    const { group, region, initialGroup } = view.options;
    this.#by = group.by;
    this.#subtotal = group.subtotal;
    this.#calendar = wireCalendar(group.calendar, region);
    this.restore(initialGroup);
    this.list = h("div", { className: "omgr-group-list", role: "list" });
    this.tools = h("div", { className: "omgr-group-tools" });
    this.element = h("div", { className: "omgr-group-area", role: "group", "aria-label": view.t("groupArea"), hidden: "" }, this.list, this.tools);
    this.mark = h("span", { className: "omgr-group-drop", "aria-hidden": "true" });
  }

  dispose() {
    this.#endDrag();
  }

  // ── 상태 ─────────────────────────────────────────────────────

  get tree() {
    return this.#view.options.group.tree;
  }

  /** 지금 쓰는 기준. 볼 수 없게 된 열은 뺀다. */
  get by() {
    const { snapshot } = this.#view;
    const known = snapshot?.columns ?? [];
    return known.length === 0 ? this.#by : this.#by.filter(({ key }) => known.includes(key));
  }

  get active() {
    return this.by.length > 0;
  }

  get subtotal() {
    return this.#subtotal;
  }

  get state() {
    return { by: structuredClone(this.#by), subtotal: this.#subtotal };
  }

  get initial() {
    const { by, subtotal } = this.#view.options.group;
    return { by: structuredClone(by), subtotal };
  }

  /** 저장한 묶기를 되돌린다. 조회는 부르는 쪽이 한다. */
  restore(state) {
    if (typeof state !== "object" || state === null) return;
    this.#by = keepBy(state.by, this.#view.options.columns);
    if (SUBTOTALS.includes(state.subtotal)) this.#subtotal = state.subtotal;
  }

  reset() {
    this.restore(this.initial);
  }

  /** 기준을 바꾸고 다시 조회한다. 바뀐 것이 없으면 false다. */
  set(given, source = "user") {
    const view = this.#view;
    const by = readByList(given, view.options.columns, "by");
    if (same(by, this.#by)) return false;
    this.#by = by;
    view.regroup(source);
    view.say(by.length > 0 ? view.t("groupDone", { path: by.map((item) => byText(item, view)).join(" › ") }) : view.t("groupUndone"));
    return true;
  }

  setSubtotal(subtotal, source = "user") {
    if (subtotal === this.#subtotal || !SUBTOTALS.includes(subtotal)) return false;
    this.#subtotal = subtotal;
    this.#view.tree?.relabel();
    this.#view.commit();
    this.#view.rows.redraw();
    this.#view.rows.settleAll();
    this.#view.events.emit("group", { source, ...this.state });
    return true;
  }

  has(key) {
    return this.#by.some((by) => by.key === key);
  }

  mayGroup(key) {
    const column = this.#view.columnsByKey.get(key);
    return Boolean(column?.groupable) && this.#view.snapshot.columns.includes(key);
  }

  /** 그 열을 `at`번째 기준으로 넣는다. 이미 있으면 자리만 옮긴다. */
  add(key, at = this.#by.length, source = "user") {
    const kept = this.#by.findIndex((by) => by.key === key);
    if (kept >= 0) return this.move(kept, at > kept ? at - 1 : at, source);
    if (!this.mayGroup(key)) return false;
    if (this.#by.length >= MAX_LEVELS) {
      this.#view.say(this.#view.t("groupFull", { count: MAX_LEVELS }));
      return false;
    }
    return this.set([...this.#by.slice(0, at), key, ...this.#by.slice(at)], source);
  }

  remove(key, source = "user") {
    return this.set(this.#by.filter((by) => by.key !== key), source);
  }

  move(from, to, source = "user") {
    const next = [...this.#by];
    const [moved] = next.splice(from, 1);
    next.splice(Math.max(0, Math.min(to, next.length)), 0, moved);
    return this.set(next, source);
  }

  #change(at, patch) {
    const next = this.#by.map((by, place) => (place === at ? { ...by, ...patch } : by));
    // 연도와 월처럼 단위가 다르면 함께 쓰지만 같은 단위를 두 번 쓰지는 않는다.
    this.set(next.filter((by, place) => !next.slice(0, place).some((other) => sameBy(other, by))));
  }

  // ── 조회 ─────────────────────────────────────────────────────

  /** 조회 요청에 더할 묶기와 집계 */
  request(query) {
    const { sort } = query;
    // 묶은 열의 머리글로 정렬하면 묶음의 순서도 따라간다.
    const by = this.by.map((item) => {
      const sorted = sort.find(({ key }) => key === item.key);
      return wireBy(sorted ? { ...item, direction: sorted.direction } : item);
    });
    const measures = this.#measured.map(({ key, rollup: { kind } }) => ({ key, kind: typeof kind === "function" ? "values" : kind }));
    return { group: { by, calendar: this.#calendar }, measures };
  }

  /** 소계를 보일 열. 가린 열의 합계는 원래 값을 짐작하게 하므로 묻지도 않는다. */
  get #measured() {
    const { options, snapshot, access } = this.#view;
    const known = snapshot?.columns ?? [];
    return options.columns.filter(({ key, rollup }) => rollup && (known.length === 0 || known.includes(key)) && !access.masked(null, key));
  }

  // ── 줄 ───────────────────────────────────────────────────────

  /** 묶음의 이름. 셀에는 값만, 읽어 줄 때와 소계에는 경로를 쓴다. */
  nameOf(key) {
    const path = pathOf(key);
    return groupText(this.by[path.length - 1] ?? { key: "" }, path.at(-1), this.#view);
  }

  pathText(key) {
    return pathOf(key).map((token, level) => groupText(this.by[level] ?? { key: "" }, token, this.#view)).join(" › ");
  }

  /** 묶음의 줄에 소계를 보일지 */
  #onTop(node) {
    return this.#subtotal === "top" || this.#subtotal === "both" || (this.#subtotal !== "none" && node.open !== true);
  }

  get below() {
    return this.#subtotal === "bottom" || this.#subtotal === "both";
  }

  /** 묶음의 줄에 놓을 셀의 내용. 복사할 글자를 돌려준다. */
  dress(cell, node, column, first) {
    const { t } = this.#view;
    cell.classList.add("omgr-heading-cell");
    const parts = [];
    const texts = [];
    if (first) {
      const name = groupText(this.by[node.group.level] ?? { key: "" }, node.group.token, this.#view);
      const count = t("groupCount", { count: node.leaves ?? node.children });
      const title = this.#view.columnsByKey.get(this.by[node.group.level]?.key)?.title ?? "";
      parts.push(h("span", { className: "omgr-tree-text" }, h("span", { className: "omgr-heading-title", text: `${title} ` }), h("strong", { text: name })), h("span", { className: "omgr-heading-count", text: count }));
      cell.title = `${title} ${name} (${count})`;
      texts.push(`${title} ${name} (${count})`);
    }
    const measured = this.#onTop(node) ? this.#measure(cell, column, node, first) : null;
    if (measured) {
      parts.push(...measured.parts);
      texts.push(measured.text);
    }
    cell.replaceChildren(...parts);
    return texts.join(" ");
  }

  #measure(cell, column, node, tail = false) {
    const { rollup } = column;
    if (!rollup || !Object.hasOwn(node.rollup ?? {}, column.key) || this.#view.access.masked(null, column.key)) return null;
    const { t } = this.#view;
    const { kind } = rollup;
    const name = t(`groupKind.${typeof kind === "function" ? "custom" : kind}`);
    const value = this.valueOf(column, node);
    const text = measureText(column, kind, value, this.#view);
    const label = t("groupMeasure", { title: column.title, kind: name });
    if (!tail) cell.title = text === null ? `${label}\n${t("groupNoValue")}` : `${label}: ${text}`;
    const shown = h("span", { className: "omgr-heading-value", text: text ?? "–" });
    // 합계가 아닌 값을 합계로 읽지 않게 이름을 붙인다.
    return { text: text ?? "", value, parts: [kind !== "sum" && h("span", { className: "omgr-heading-kind", text: `${name} ` }), shown].filter(Boolean) };
  }

  /** 그 묶음의 집계값. 앱의 함수에는 원본 값의 배열을 넘긴다. */
  valueOf(column, node) {
    const given = node.rollup?.[column.key];
    const { kind } = column.rollup;
    if (typeof kind !== "function" || !Array.isArray(given)) return given ?? null;
    try {
      return kind(given, { key: node.group.key, row: {} }) ?? null;
    } catch (error) {
      this.#view.handlerFailed(error);
      return null;
    }
  }

  /** 묶음의 마지막 행 아래에 놓을 소계의 줄. 보일 것이 없으면 null이다. `layer`는 줄을 놓을 영역의 행이다. */
  subtotalRow(key, node, layer) {
    const view = this.#view;
    const { visible, left } = layer.layout;
    const columns = visible.map((name) => view.columnsByKey.get(name));
    if (!this.below || !columns.some(({ rollup, key: name }) => rollup && Object.hasOwn(node.rollup ?? {}, name))) return null;
    const check = h("td", { className: `omgr-check${left > 0 ? " omgr-pin-left" : ""}` });
    const row = h("tr", { className: "omgr-tree-end omgr-subtotal", "data-group": key }, check);
    columns.forEach((column, at) => {
      const cell = h("td", { className: `omgr-${column.align} omgr-nowrap omgr-heading-cell` });
      const measured = this.#measure(cell, column, node, at === 0);
      if (at === 0) {
        cell.classList.add("omgr-tree-cell");
        cell.style.setProperty("--omgr-depth", String(node.depth + 1));
        cell.append(h("span", { text: view.t("groupTotalOf", { name: this.nameOf(key) }) }));
      }
      if (measured) cell.append(...measured.parts);
      layer.pinCell(cell, at, 1);
      row.append(cell);
    });
    return row;
  }

  // ── 기준을 고르는 영역 ────────────────────────────────────────

  render() {
    const view = this.#view;
    const { group } = view.options;
    this.element.hidden = !group.area || view.snapshot.status === "denied" || (!this.active && !group.user);
    if (this.element.hidden) return;
    const by = this.by;
    const sign = JSON.stringify([by, this.#subtotal, by.map((item) => byText(item, view))]);
    if (sign === this.#sign || this.#drag?.moved) return;
    const focus = this.element.contains(view.host.getRootNode().activeElement) ? view.host.getRootNode().activeElement.dataset.focus : null;
    this.#sign = sign;
    this.element.setAttribute("aria-label", view.t("groupArea"));
    this.list.replaceChildren(...(by.length === 0 ? [h("span", { className: "omgr-group-hint", text: view.t("groupHint") })]
      : [h("span", { className: "omgr-chip-word", text: view.t("groupBy") }), ...by.map((item, at) => this.#chip(item, at))]));
    this.tools.replaceChildren(...(by.length === 0 ? [] : this.#toolList()));
    if (focus) (this.element.querySelector(`[data-focus="${CSS.escape(focus)}"]`) ?? this.element.querySelector("button"))?.focus({ preventScroll: true });
  }

  relabel() {
    this.#sign = null;
  }

  #chip(by, at) {
    const view = this.#view;
    const name = byText(by, view);
    const { user } = view.options.group;
    const label = user ? button(name, () => { if (!this.#dragged) this.#menu(label, by); }, "omgr-chip-text") : h("span", { className: "omgr-chip-text", text: name });
    const parts = [label];
    if (user) {
      label.dataset.focus = `group-by:${at}`;
      label.setAttribute("aria-label", view.t("groupChip", { name, at: at + 1 }));
      label.setAttribute("aria-haspopup", "menu");
      label.addEventListener("pointerdown", (event) => this.#press(event, at));
      const remove = button("×", () => this.set(this.#by.filter((other) => !sameBy(other, by))), "omgr-chip-remove");
      remove.setAttribute("aria-label", view.t("groupRemove", { name }));
      parts.push(remove);
    }
    return h("span", { className: "omgr-chip omgr-group-chip", role: "listitem" }, ...parts);
  }

  #toolList() {
    const view = this.#view;
    const { t } = view;
    const small = (name, run) => {
      const made = button("", run, "omgr-button omgr-icon-button");
      made.append(icon(name, view.options.icons));
      made.title = t(`command.${name}`);
      made.setAttribute("aria-label", made.title);
      return made;
    };
    const measured = view.options.columns.some(({ rollup }) => rollup);
    const subtotal = button(`${t("groupSubtotal")}: ${t(`groupSubtotal.${this.#subtotal}`)}`, () => openMenu({
      anchor: subtotal, label: t("groupSubtotal"), icons: view.options.icons, motion: view.appear,
      items: SUBTOTALS.map((name) => ({ label: t(`groupSubtotal.${name}`), checked: name === this.#subtotal, run: () => this.setSubtotal(name) })),
    }), "omgr-button omgr-link");
    subtotal.dataset.focus = "group-subtotal";
    subtotal.setAttribute("aria-haspopup", "menu");
    return [small("expandAll", () => view.tree?.expandAll()), small("collapseAll", () => view.tree?.collapseAll()), measured && subtotal,
      view.options.group.user && button(t("groupClear"), () => this.set([]), "omgr-button omgr-link")].filter(Boolean);
  }

  #menu(anchor, by) {
    const view = this.#view;
    const { t } = view;
    const at = this.#by.findIndex((other) => sameBy(other, by));
    if (at < 0) return;
    const items = [
      ...byItems(by, view, { change: (patch) => this.#change(at, patch) }), "|",
      { label: t("groupEarlier"), icon: "up", disabled: at === 0, run: () => this.move(at, at - 1) },
      { label: t("groupLater"), icon: "down", disabled: at === this.#by.length - 1, run: () => this.move(at, at + 1) }, "|",
      { label: t("groupUngroup"), icon: "reset", run: () => this.set(this.#by.filter((_, place) => place !== at)) },
    ];
    openMenu({ anchor, items, label: byText(by, view), icons: view.options.icons, motion: view.appear });
  }

  // ── 끌기 ─────────────────────────────────────────────────────

  /** 포인터 자리에 넣을 기준의 순번. 영역 밖이면 null이다. 자리를 표시한다. */
  aim(x, y) {
    const { user } = this.#view.options.group;
    const box = this.element.getBoundingClientRect();
    if (!user || this.element.hidden || x < box.left || x > box.right || y < box.top || y > box.bottom) {
      this.clearAim();
      return null;
    }
    const chips = [...this.list.querySelectorAll(".omgr-group-chip")];
    let at = chips.findIndex((chip) => {
      const place = chip.getBoundingClientRect();
      return y < place.bottom && x < (place.left + place.right) / 2 !== this.#view.rtl;
    });
    if (at < 0) at = chips.length;
    this.element.classList.add("omgr-group-over");
    if (chips.length > 0) this.list.insertBefore(this.mark, chips[at] ?? null);
    return at;
  }

  clearAim() {
    this.element.classList.remove("omgr-group-over");
    this.mark.remove();
  }

  #press(event, at) {
    this.#dragged = false;
    if (event.button !== 0 || event.pointerType === "touch") return;
    this.#endDrag();
    this.#drag = { at, x: event.clientX, y: event.clientY, moved: false, drop: null, chip: event.currentTarget.closest(".omgr-group-chip") };
    document.addEventListener("pointermove", this.#onMove);
    document.addEventListener("pointerup", this.#onDrop);
    document.addEventListener("pointercancel", this.#endDrag);
    document.addEventListener("keydown", this.#onKey, true);
  }

  #onMove = (event) => {
    const drag = this.#drag;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) <= DRAG_DISTANCE) return;
    drag.moved = true;
    drag.chip.classList.add("omgr-moving");
    drag.drop = this.aim(event.clientX, event.clientY);
  };

  #onDrop = () => {
    const { at, drop, moved } = this.#drag;
    this.#endDrag();
    if (!moved) return;
    this.#dragged = true;
    setTimeout(() => { this.#dragged = false; });
    if (drop !== null) this.move(at, drop > at ? drop - 1 : drop);
  };

  #onKey = (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    this.#endDrag();
  };

  #endDrag = () => {
    this.#drag?.chip.classList.remove("omgr-moving");
    this.#drag = null;
    this.clearAim();
    document.removeEventListener("pointermove", this.#onMove);
    document.removeEventListener("pointerup", this.#onDrop);
    document.removeEventListener("pointercancel", this.#endDrag);
    document.removeEventListener("keydown", this.#onKey, true);
  };
}

export { isHeadingKey };
