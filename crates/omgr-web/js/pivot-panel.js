// 피벗의 구성 패널: 필드 목록과 행, 열, 값, 필터의 네 영역. 구성은 바꾼 사본을 `change`로 넘긴다.

import { isRtl } from "./direction.js";
import { byItems } from "./by-menu.js";
import { button, h } from "./dom.js";
import { openDialog } from "./dialog.js";
import { byText, groupText } from "./group-text.js";
import { icon } from "./icons.js";
import { openMenu } from "./menu.js";
import { readBy, sameBy } from "./options-group.js";
import { allows, AREAS, calculatedKey, isCalculated, isRanged, kindsOf, ROWS } from "./options-pivot.js";
import { exprOf, exprText, namesFor, valueText } from "./pivot-model.js";

const DRAG_DISTANCE = 4;
/** 필터에서 한 번에 보이는 값 */
const LISTED = 200;
const FORMATS = {
  own: null, plain: { style: "decimal", maximumFractionDigits: 0 }, decimal: { style: "decimal", minimumFractionDigits: 2, maximumFractionDigits: 2 },
  percent: { style: "percent", maximumFractionDigits: 1 }, compact: { style: "decimal", notation: "compact", maximumFractionDigits: 1 },
};
const same = (one, other) => JSON.stringify(one) === JSON.stringify(other);
const formatName = (format) => Object.keys(FORMATS).find((name) => {
  if (name === "own" || format === null) return name === "own" && format === null;
  const { kind: _, ...given } = format;
  return same(Object.entries(given).sort(), Object.entries(FORMATS[name]).sort());
});

export class PivotPanel {
  #view;
  #drag = null;
  #dragged = false;
  #sign = null;

  /**
   * `view`는 `{ t, options, columnsByKey, components, host, appear, calculated }`이고 여기서 쓰는 일은
   * `state`, `columns`, `change(state)`, `listValues(key, signal)`, `test(state)`다.
   */
  constructor(view) {
    this.#view = view;
    this.fields = h("div", { className: "omgr-pivot-fields", role: "group" });
    this.zones = new Map(AREAS.map((area) => [area, h("div", { className: "omgr-pivot-zone", role: "list", "data-area": area })]));
    this.heads = new Map(AREAS.map((area) => [area, h("h3", {})]));
    this.title = h("h2", { className: "omgr-pivot-title" });
    this.hint = h("p", { className: "omgr-pivot-hint" });
    this.element = h("aside", { className: "omgr-pivot-panel" }, this.title, this.hint, this.fields,
      h("div", { className: "omgr-pivot-zones" }, ...AREAS.map((area) => h("div", { className: "omgr-pivot-area" }, this.heads.get(area), this.zones.get(area)))));
  }

  dispose() {
    this.#endDrag();
  }

  // ── 그리기 ───────────────────────────────────────────────────

  render() {
    const view = this.#view;
    const { t, state } = view;
    const sign = JSON.stringify([state, view.columns.map(({ key, title }) => [key, title]), view.options.locale]);
    if (sign === this.#sign || this.#drag?.moved) return;
    this.#sign = sign;
    const active = this.element.getRootNode().activeElement;
    const focus = this.element.contains(active) ? active.dataset.focus : null;
    this.element.setAttribute("aria-label", t("pivotPanel"));
    this.title.textContent = t("pivotFields");
    this.hint.textContent = t("pivotFieldsHint");
    this.fields.setAttribute("aria-label", t("pivotFields"));
    const used = new Set(AREAS.flatMap((area) => state[area].map(({ key }) => key)));
    const after = state.calculated.filter(({ mode }) => mode === "after").map(({ id, title }) => ({ key: calculatedKey(id), title, after: true }));
    const listed = [{ key: null, title: t("pivotCount") }, ...view.columns.filter((column) => AREAS.some((area) => allows(column, area))), ...after];
    this.fields.replaceChildren(...listed.map((field) => this.#field(field, used.has(field.key))), this.#adder());
    for (const area of AREAS) {
      this.heads.get(area).textContent = t(`pivotArea.${area}`);
      this.zones.get(area).setAttribute("aria-label", t(`pivotArea.${area}`));
      const items = state[area].map((item, at) => this.#chip(area, item, at));
      this.zones.get(area).replaceChildren(...(items.length > 0 ? items : [h("span", { className: "omgr-pivot-drop", text: t("pivotDrop") })]));
    }
    if (focus) (this.element.querySelector(`[data-focus="${CSS.escape(focus)}"]`) ?? this.fields.querySelector("button"))?.focus({ preventScroll: true });
  }

  #adder() {
    const add = button("", () => this.#ask(null), "omgr-button omgr-link omgr-pivot-add");
    add.append(icon("add", this.#view.options.icons), h("span", { text: this.#view.t("pivotAdd") }));
    add.dataset.focus = "add";
    return add;
  }

  #field(field, used) {
    const made = button(field.title, () => { if (!this.#dragged) this.#fieldMenu(made, field); }, "omgr-pivot-field");
    made.dataset.focus = `field:${field.key}`;
    made.dataset.used = String(used);
    if (isCalculated(field.key)) made.prepend(h("span", { className: "omgr-pivot-fx", "aria-hidden": "true", text: "fx" }));
    made.setAttribute("aria-haspopup", "menu");
    made.addEventListener("pointerdown", (event) => this.#press(event, { field, from: null, at: -1 }));
    return made;
  }

  /** 영역에 놓은 것의 이름 */
  text(area, item) {
    const view = this.#view;
    if (area === "values") return valueText(item, view);
    return area === "filters" ? this.filterText(item) : byText(item, view);
  }

  filterText({ key, values, from, to }) {
    const view = this.#view;
    const { t } = view;
    const column = view.columnsByKey.get(key);
    const shown = (value) => (column.type === "number" ? view.numberText(Number(value)) : value);
    const has = (value) => value !== null && value !== "";
    let text = t("pivotFilterAll");
    if (has(from) && has(to)) text = t("pivotFilterBetween", { from: shown(from), to: shown(to) });
    else if (has(from)) text = t("pivotFilterFrom", { from: shown(from) });
    else if (has(to)) text = t("pivotFilterTo", { to: shown(to) });
    else if (values?.length === 0) text = t("pivotFilterNone");
    else if (values) {
      const first = groupText({ key }, values[0], view);
      text = values.length === 1 ? first : t("pivotFilterMany", { first, count: values.length - 1 });
    }
    return `${column.title}: ${text}`;
  }

  #chip(area, item, at) {
    const { t } = this.#view;
    const name = this.text(area, item);
    const open = button(name, () => { if (!this.#dragged) this.#itemMenu(open, area, at); }, "omgr-chip-text");
    open.dataset.focus = `${area}:${at}`;
    open.setAttribute("aria-label", t("pivotItem", { name, area: t(`pivotArea.${area}`) }));
    open.setAttribute("aria-haspopup", area === "filters" ? "dialog" : "menu");
    open.addEventListener("pointerdown", (event) => this.#press(event, { field: this.#fieldOf(item.key), from: area, at }));
    const remove = button("×", () => this.#remove(area, at), "omgr-chip-remove");
    remove.setAttribute("aria-label", t("pivotRemoveNamed", { name }));
    return h("span", { className: "omgr-chip omgr-pivot-chip", role: "listitem" }, open, remove);
  }

  // ── 구성 바꾸기 ──────────────────────────────────────────────

  #fieldOf(key) {
    const { columns, state, t } = this.#view;
    if (key === null) return { key: null, title: t("pivotCount") };
    const after = state.calculated.find(({ id, mode }) => mode === "after" && calculatedKey(id) === key);
    return after ? { key, title: after.title, after: true } : columns.find((column) => column.key === key);
  }

  #fits(field, area) {
    if (field.key === null || field.after) return area === "values";
    return allows(field, area);
  }

  /** 그 필드를 영역에 놓을 때의 모양 */
  #made(field, area, item = null) {
    if (area === "values") {
      if (field.key === null) return { ...ROWS, format: null };
      return { key: field.key, kind: field.after ? "after" : item?.kind && kindsOf(field).includes(item.kind) ? item.kind : kindsOf(field)[0], format: null };
    }
    if (area === "filters") return { key: field.key, values: null, from: null, to: null };
    // 행과 열 사이를 옮기면 단위와 구간을 지킨다.
    return item?.direction ? item : readBy(field.key, this.#view.columns, "by");
  }

  /** `from` 영역의 `at`번째를 `area`의 `to`번째로 옮기거나, 필드를 새로 넣는다. */
  put(field, area, to = null, from = null, at = -1) {
    if (!this.#fits(field, area)) return;
    const next = structuredClone(this.#view.state);
    const [item] = from ? next[from].splice(at, 1) : [null];
    const place = to === null ? next[area].length : from === area && to > at ? to - 1 : to;
    const made = from === area ? item : this.#made(field, area, item);
    if (from !== area) {
      const axes = area === "rows" || area === "columns";
      // 축에는 같은 기준을 한 번만 두고 나중에 놓은 자리를 따른다.
      if (axes) for (const name of ["rows", "columns"]) next[name] = next[name].filter((other) => !sameBy(other, made));
      if (area === "filters") next.filters = next.filters.filter(({ key }) => key !== made.key);
    }
    next[area].splice(Math.min(place, next[area].length), 0, made);
    this.#view.change(next);
    if (area === "filters" && from !== area) this.#filter(next.filters.findIndex(({ key }) => key === made.key));
  }

  #remove(area, at) {
    const next = structuredClone(this.#view.state);
    next[area].splice(at, 1);
    this.#view.change(next);
  }

  #patch(area, at, patch) {
    const next = structuredClone(this.#view.state);
    const item = { ...next[area][at], ...patch };
    const axes = area === "rows" || area === "columns";
    next[area][at] = item;
    // 단위를 바꿔 다른 자리와 같아졌으면 그 자리를 뺀다.
    if (axes) for (const name of ["rows", "columns"]) next[name] = next[name].filter((other) => other === item || !sameBy(other, item));
    this.#view.change(next);
  }

  #fieldMenu(anchor, field) {
    const { t, state, options } = this.#view;
    const calculated = isCalculated(field.key) ? state.calculated.find(({ id }) => calculatedKey(id) === field.key) : null;
    openMenu({
      anchor, label: field.title, icons: options.icons, motion: this.#view.appear,
      items: [
        ...AREAS.filter((area) => this.#fits(field, area)).map((area) => ({ label: t("pivotPut", { area: t(`pivotArea.${area}`) }), run: () => this.put(field, area) })),
        ...(calculated ? ["|", { label: t("pivotEdit"), icon: "edit", run: () => this.#ask(calculated) }, { label: t("pivotDelete"), icon: "trash", danger: true, run: () => this.#drop(calculated) }] : []),
      ],
    });
  }

  #itemMenu(anchor, area, at) {
    const view = this.#view;
    const { t, state } = view;
    if (area === "filters") {
      this.#filter(at);
      return;
    }
    const item = state[area][at];
    const field = this.#fieldOf(item.key);
    const own = area === "values" ? [
      item.kind !== "after" && item.key !== null && { label: t("pivotKindMenu"), items: kindsOf(field).map((kind) => ({ label: t(`groupKind.${kind}`), checked: kind === item.kind, run: () => this.#patch(area, at, { kind }) })) },
      { label: t("pivotFormatMenu"), items: Object.entries(FORMATS).map(([name, format]) => ({ label: t(`pivotFormat.${name}`), checked: formatName(item.format) === name, run: () => this.#patch(area, at, { format: format && { ...format, kind: "number" } }) })) },
    ].filter(Boolean) : byItems(item, view, { change: (patch) => this.#patch(area, at, patch) });
    openMenu({
      anchor, label: this.text(area, item), icons: view.options.icons, motion: view.appear,
      items: [
        ...own, "|",
        { label: t("pivotEarlier"), icon: "up", disabled: at === 0, run: () => this.put(field, area, at - 1, area, at) },
        { label: t("pivotLater"), icon: "down", disabled: at === state[area].length - 1, run: () => this.put(field, area, at + 2, area, at) },
        ...AREAS.filter((other) => other !== area && this.#fits(field, other)).map((other) => ({ label: t("pivotMove", { area: t(`pivotArea.${other}`) }), run: () => this.put(field, other, null, area, at) })), "|",
        { label: t("pivotRemove"), icon: "trash", run: () => this.#remove(area, at) },
      ],
    });
  }

  // ── 필터 ─────────────────────────────────────────────────────

  #filter(at) {
    const view = this.#view;
    const { t } = view;
    const item = view.state.filters[at];
    if (!item) return;
    const column = view.columnsByKey.get(item.key);
    const problem = h("p", { className: "omgr-tree-failed", role: "alert" });
    const controller = new AbortController();
    const body = isRanged(column) ? this.#range(column, item) : this.#choices(item, controller.signal);
    const form = h("form", { className: "omgr-pivot-form", on: { submit: (event) => {
      event.preventDefault();
      const patch = body.read();
      if (typeof patch === "string") {
        problem.textContent = patch;
        return;
      }
      close();
      // 여는 사이에 자리가 바뀌었을 수 있다.
      const place = view.state.filters.findIndex(({ key }) => key === item.key);
      if (place >= 0) this.#patch("filters", place, patch);
    } } }, body.element, problem, h("div", { className: "omgr-reason-actions" }, h("button", { type: "submit", className: "omgr-button omgr-primary", text: t("pivotSave") })));
    const { close } = openDialog(view, { label: t("pivotFilterTitle", { name: column.title }), content: form, closed: () => controller.abort() });
    body.focus();
  }

  #range({ type }, { from, to }) {
    const { t } = this.#view;
    const input = (value, label) => h("label", {}, h("span", { text: t(label) }), h("input", { className: "omgr-input", type: type === "date" ? "date" : "number", step: "any", value: value ?? "" }));
    const [first, last] = [input(from, "pivotFromLabel"), input(to, "pivotToLabel")];
    const read = (label) => {
      const { value } = label.querySelector("input");
      return value === "" ? null : type === "number" ? Number(value) : value;
    };
    return {
      element: h("div", { className: "omgr-pivot-range" }, first, last), focus: () => first.querySelector("input").focus(),
      read: () => {
        const [low, high] = [read(first), read(last)];
        return low !== null && high !== null && low > high ? t("pivotRangeWrong") : { from: low, to: high };
      },
    };
  }

  #choices(item, signal) {
    const view = this.#view;
    const { t } = view;
    const search = h("input", { className: "omgr-input", type: "search", placeholder: t("pivotFilterSearch"), "aria-label": t("pivotFilterSearch"), autocomplete: "off" });
    const list = h("div", { className: "omgr-pivot-choices", role: "group", "aria-label": view.columnsByKey.get(item.key).title });
    const note = h("p", { className: "omgr-pivot-hint", role: "status", text: t("pivotBusy") });
    let known = null;
    // 빈 값의 표기는 null이다. 처음에는 모두 고른 것으로 본다.
    let chosen = item.values === null ? null : new Set(item.values);
    const picked = (value) => chosen === null || chosen.has(value);
    const hits = () => known.filter(({ text }) => text.toLowerCase().includes(search.value.trim().toLowerCase()));
    const draw = () => {
      if (!known) return;
      const found = hits();
      list.replaceChildren(...found.slice(0, LISTED).map(({ value, text, count }) => {
        const input = h("input", { type: "checkbox", on: { change: () => {
          chosen ??= new Set(known.map((other) => other.value));
          if (input.checked) chosen.add(value);
          else chosen.delete(value);
        } } });
        input.checked = picked(value);
        return h("label", {}, input, h("span", { text }), count !== null && h("span", { className: "omgr-pivot-times", text: view.numberText(count) }));
      }));
      note.textContent = found.length > LISTED ? t("pivotFilterMost", { count: LISTED }) : found.length === 0 ? t("pivotNone") : "";
    };
    const all = (on) => {
      if (!known) return;
      chosen ??= new Set(known.map(({ value }) => value));
      // 찾은 값이 있으면 그 값만 고르거나 푼다.
      for (const { value } of hits()) {
        if (on) chosen.add(value);
        else chosen.delete(value);
      }
      draw();
    };
    search.addEventListener("input", draw);
    search.addEventListener("keydown", (event) => { if (event.key === "Enter") event.preventDefault(); });
    view.listValues(item.key, signal).then((values) => {
      if (signal.aborted) return;
      // 이미 고른 값은 지금 자료에 없어도 풀 수 있게 남긴다.
      const gone = (item.values ?? []).filter((value) => !values.some((other) => other.value === value));
      known = [...values, ...gone.map((value) => ({ value, count: 0 }))].map((other) => ({ ...other, text: groupText({ key: item.key }, other.value, view) }));
      draw();
    }, (error) => { if (!signal.aborted) note.textContent = view.errorText(error); });
    return {
      element: h("div", { className: "omgr-pivot-pick" }, search, h("div", { className: "omgr-pivot-marks" },
        button(t("pivotFilterSelectAll"), () => all(true), "omgr-button omgr-link"), button(t("pivotFilterClear"), () => all(false), "omgr-button omgr-link")), list, note),
      focus: () => search.focus(),
      read: () => {
        if (!known) return { values: item.values };
        const values = chosen === null ? null : known.map(({ value }) => value).filter((value) => chosen.has(value));
        return { values: values === null || values.length === known.length ? null : values };
      },
    };
  }

  // ── 계산 필드 ────────────────────────────────────────────────

  #drop(item) {
    const next = structuredClone(this.#view.state);
    const key = calculatedKey(item.id);
    next.calculated = next.calculated.filter(({ id, expr }) => id !== item.id && !expr.includes(`[${key}:`));
    const left = new Set(next.calculated.map(({ id }) => calculatedKey(id)));
    for (const area of AREAS) next[area] = next[area].filter((other) => !isCalculated(other.key) || left.has(other.key));
    this.#view.change(next);
  }

  /** 계산 필드를 만들거나 고친다. */
  #ask(item) {
    const view = this.#view;
    const { t } = view;
    // 행마다 계산한 필드를 식에 다시 쓰면 서로를 가리킬 수 있다. 자기 자신은 뺀다.
    const columns = view.columns.filter(({ key }) => item === null || key !== calculatedKey(item.id));
    const namesOf = (mode) => namesFor(mode, columns, kindsOf, view);
    const name = h("input", { className: "omgr-input", type: "text", maxlength: "60", autocomplete: "off", value: item?.title ?? "" });
    const mode = (value, on) => h("input", { type: "radio", name: "omgr-pivot-mode", value, ...(on ? { checked: "" } : {}), on: { change: () => show() } });
    const [row, after] = [mode("row", item?.mode === "row"), mode("after", item?.mode !== "row")];
    const expr = h("textarea", { className: "omgr-input", rows: "3", spellcheck: "false" });
    const insert = h("select", { className: "omgr-input", "aria-label": t("pivotInsert") });
    const hint = h("p", { className: "omgr-pivot-hint" });
    const problem = h("p", { className: "omgr-tree-failed", role: "alert" });
    const current = () => (row.checked ? "row" : "after");
    expr.value = item ? exprText(item.expr, namesOf(item.mode)) : "";
    // 이미 어딘가에 쓴 필드의 방식을 바꾸면 놓은 영역과 맞지 않게 된다.
    if (item) for (const input of [row, after]) input.disabled = true;
    const show = () => {
      hint.textContent = t(row.checked ? "pivotModeRowHint" : "pivotModeAfterHint");
      const names = [...namesOf(current()).values()];
      insert.replaceChildren(h("option", { value: "", text: t("pivotInsert") }), ...names.map((text) => h("option", { value: text, text })));
    };
    insert.addEventListener("change", () => {
      if (insert.value === "") return;
      expr.setRangeText(`[${insert.value}]`, expr.selectionStart, expr.selectionEnd, "end");
      insert.value = "";
      expr.focus();
    });
    const form = h("form", { className: "omgr-pivot-form", on: { submit: async (event) => {
      event.preventDefault();
      const title = name.value.trim();
      const taken = [...view.columns.map((column) => column.title), ...view.state.calculated.map((other) => other.title)].filter((other) => other !== item?.title);
      if (title === "" || taken.includes(title)) {
        problem.textContent = t(title === "" ? "pivotNameNeeded" : "pivotNameTaken");
        name.focus();
        return;
      }
      const next = structuredClone(view.state);
      const ids = new Set(next.calculated.map(({ id }) => id));
      let number = 1;
      while (ids.has(`c${number}`)) number += 1;
      const made = { id: item?.id ?? `c${number}`, title, mode: current(), expr: exprOf(expr.value.trim(), namesOf(current())), format: item?.format ?? null };
      const place = next.calculated.findIndex(({ id }) => id === made.id);
      if (place >= 0) next.calculated[place] = made;
      else {
        next.calculated.push(made);
        next.values.push({ key: calculatedKey(made.id), kind: made.mode === "after" ? "after" : "sum", format: null });
      }
      problem.textContent = "";
      const wrong = await view.test(next);
      if (!form.isConnected) return;
      if (wrong) {
        problem.textContent = wrong;
        expr.focus();
        return;
      }
      close();
      view.change(next);
    } } },
    h("label", {}, h("span", { text: t("pivotName") }), name),
    h("div", { className: "omgr-group-choice", role: "radiogroup" }, h("label", {}, after, ` ${t("pivotModeAfter")}`), h("label", {}, row, ` ${t("pivotModeRow")}`)),
    hint, h("label", {}, h("span", { text: t("pivotExpr") }), expr), insert, h("p", { className: "omgr-pivot-hint", text: t("pivotExprHint") }), problem,
    h("div", { className: "omgr-reason-actions" }, h("button", { type: "submit", className: "omgr-button omgr-primary", text: t("pivotSave") })));
    const { close } = openDialog(view, { label: t(item ? "pivotEdit" : "pivotAdd"), content: form, closed: () => {} });
    show();
    name.focus();
  }

  // ── 끌기 ─────────────────────────────────────────────────────

  #press(event, { field, from, at }) {
    this.#dragged = false;
    if (event.button !== 0 || event.pointerType === "touch") return;
    this.#endDrag();
    this.#drag = { field, from, at, x: event.clientX, y: event.clientY, moved: false, drop: null, source: event.currentTarget, ghost: null };
    document.addEventListener("pointermove", this.#onMove);
    document.addEventListener("pointerup", this.#onDrop);
    document.addEventListener("pointercancel", this.#endDrag);
    document.addEventListener("keydown", this.#onKey, true);
  }

  #onMove = (event) => {
    const drag = this.#drag;
    const { clientX: x, clientY: y } = event;
    if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) <= DRAG_DISTANCE) return;
    if (!drag.moved) {
      drag.moved = true;
      drag.ghost = h("span", { className: "omgr-pivot-ghost", "aria-hidden": "true", text: drag.source.textContent });
      this.element.append(drag.ghost);
      drag.source.classList.add("omgr-moving");
      for (const [area, zone] of this.zones) zone.dataset.fits = String(this.#fits(drag.field, area));
    }
    const box = this.element.getBoundingClientRect();
    drag.ghost.style.translate = `${x - box.left + 8}px ${y - box.top + this.element.scrollTop + 8}px`;
    drag.drop = this.#aim(x, y);
  };

  #mark = h("span", { className: "omgr-group-drop", "aria-hidden": "true" });

  #aim(x, y) {
    this.#mark.remove();
    for (const [area, zone] of this.zones) {
      const box = zone.closest(".omgr-pivot-area").getBoundingClientRect();
      const over = x >= box.left && x <= box.right && y >= box.top && y <= box.bottom && this.#fits(this.#drag.field, area);
      zone.classList.toggle("omgr-group-over", over);
      if (!over) continue;
      for (const [other, rest] of this.zones) if (other !== area) rest.classList.remove("omgr-group-over");
      const chips = [...zone.querySelectorAll(".omgr-pivot-chip")];
      const next = chips.findIndex((chip) => {
        const place = chip.getBoundingClientRect();
        return y < place.top || (y < place.bottom && x < (place.left + place.right) / 2 !== isRtl(this.element));
      });
      const at = next < 0 ? chips.length : next;
      if (chips.length > 0) zone.insertBefore(this.#mark, chips[at] ?? null);
      return { area, at };
    }
    return null;
  }

  #onDrop = () => {
    const { field, from, at, drop, moved } = this.#drag;
    this.#endDrag();
    if (!moved) return;
    this.#dragged = true;
    setTimeout(() => { this.#dragged = false; });
    if (drop) this.put(field, drop.area, drop.at, from, at);
    // 영역에 있던 것을 밖에 놓으면 뺀다.
    else if (from) this.#remove(from, at);
  };

  #onKey = (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    this.#endDrag();
  };

  #endDrag = () => {
    if (this.#drag) {
      this.#drag.ghost?.remove();
      this.#drag.source.classList.remove("omgr-moving");
    }
    this.#drag = null;
    this.#mark.remove();
    for (const zone of this.zones.values()) {
      zone.classList.remove("omgr-group-over");
      delete zone.dataset.fits;
    }
    document.removeEventListener("pointermove", this.#onMove);
    document.removeEventListener("pointerup", this.#onDrop);
    document.removeEventListener("pointercancel", this.#endDrag);
    document.removeEventListener("keydown", this.#onKey, true);
  };
}
