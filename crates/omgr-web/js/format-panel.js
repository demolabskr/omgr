// 설정 창의 조건부 서식 구역. 규칙 목록과 편집기를 그리고, 바뀐 목록 전체를 change로 넘긴다.
// 편집기는 목록과 따로 두어, 목록을 다시 그려도 고치던 값과 조합 중인 글자가 남는다.

import { describe } from "./chips.js";
import { labelOf, needsValue, opsOf, readRule, typeOf } from "./condition-model.js";
import { button, h, setText } from "./dom.js";
import { paintLook } from "./format-paint.js";
import { readFormats, TONES } from "./format-rules.js";

/** 순위와 평균처럼 기준 자료에 따라 결과가 달라지는 방식 */
const RANKED = ["top", "bottom", "above", "below"];
const NUMBER_KINDS = ["value", "top", "bottom", "above", "below", "duplicate", "unique", "scale", "bar", "arrows", "signals"];
const OTHER_KINDS = ["value", "duplicate", "unique"];
const SHOWS = ["scale", "bar", "arrows", "signals"];
let serial = 0;

const capital = (text) => text[0].toUpperCase() + text.slice(1);

function kindOf({ when, show }) {
  if (show) return show;
  if (typeof when === "function") return "function";
  if (typeof when === "string") return when;
  if ("op" in when) return "value";
  if ("average" in when) return when.average;
  return "top" in when ? "top" : "bottom";
}

/** 견본에 입힐 모양. 막대와 아이콘은 가운데쯤의 값으로 보인다. */
function sampleOf({ show, tone = "info", style }) {
  if (show === "scale") return { scale: { ratio: 0.7, tone } };
  if (show === "bar") return { bar: { from: 0, to: 0.6, tone } };
  if (show) return { icon: { set: show, step: 2 } };
  return style;
}

export class FormatPanel {
  #t;
  #columns;
  #locale;
  #scopeLabel;
  #change;
  #rules = [];
  #allowed = new Set();
  #draft = null;
  /** 편집기를 닫으면 초점이 돌아갈 곳 */
  #opener = "add";

  constructor({ t, columns, locale, scopeLabel, change }) {
    this.#t = t;
    this.#columns = columns;
    this.#locale = locale;
    this.#scopeLabel = scopeLabel;
    this.#change = change;
    this.list = h("ul", { className: "omgr-formats-list" });
    this.empty = h("p", { className: "omgr-formats-hint", text: t("formatEmpty") });
    this.add = button(t("formatAdd"), () => this.#open(null), "omgr-button omgr-formats-add");
    this.add.dataset.focus = "format:add";
    this.editor = h("div", { className: "omgr-formats-editor", role: "group", hidden: "", on: { keydown: (event) => this.#press(event) } });
    this.element = h(
      "section",
      { className: "omgr-formats", "aria-label": t("formatTitle") },
      h("p", { className: "omgr-formats-hint", text: t("formatPriority") }),
      this.list,
      this.empty,
      this.add,
      this.editor,
    );
  }

  render(rules, allowedKeys) {
    const allowed = new Set(allowedKeys);
    const changed = allowed.size !== this.#allowed.size || [...allowed].some((key) => !this.#allowed.has(key));
    this.#rules = [...rules];
    this.#allowed = allowed;
    this.#keepFocus(() => {
      this.#renderList();
      const draft = this.#draft;
      if (!draft) return;
      // 편집하는 사이 규칙이 없어졌거나 앱이 잠갔다.
      const gone = draft.id !== null
        && !this.#rules.some(({ id, locked, column }) => id === draft.id && !locked && allowed.has(column));
      if (gone || !allowed.has(draft.column)) this.#close();
      else if (changed) this.#renderEditor();
    });
  }

  dispose() {
    this.#draft = null;
    this.editor.replaceChildren();
    this.list.replaceChildren();
    this.element.remove();
  }

  // ── 목록 ─────────────────────────────────────────────────────

  #usable() {
    return this.#columns.filter(({ key }) => this.#allowed.has(key));
  }

  #visibleRules() {
    const keys = new Set(this.#usable().map(({ key }) => key));
    return this.#rules.filter((rule) => keys.has(rule.column));
  }

  /** 옮길 자리의 규칙. 볼 수 없는 규칙은 건너뛰고 잠긴 규칙은 건너가지 못한다. */
  #neighbor(rule, step) {
    if (rule.locked) return null;
    const shown = new Set(this.#visibleRules());
    for (let at = this.#rules.indexOf(rule) + step; this.#rules[at]; at += step) {
      const other = this.#rules[at];
      if (other.locked) return null;
      if (shown.has(other)) return other;
    }
    return null;
  }

  #sentence(rule) {
    const t = this.#t;
    const column = this.#columns.find(({ key }) => key === rule.column);
    const { title } = column;
    const kind = kindOf(rule);
    let what;
    if (kind === "value") what = describe({ key: rule.column, ...rule.when }, this.#columns, t, this.#locale);
    else if (kind === "function") what = t("formatFunctionText", { title, label: rule.label });
    else what = t(`format${capital(kind)}Text`, { title, count: rule.when?.[kind] });
    if (RANKED.includes(kind)) what = t("formatScoped", { text: what, scope: this.#scopeLabel });
    if (rule.show) return what;
    const { tone, bold, color, background } = rule.style;
    const names = [
      tone && t(`formatTone${capital(tone)}`),
      (color || background) && t("formatToneCustom"),
      bold && t("formatBold"),
    ].filter(Boolean);
    let look = names.join(", ");
    if (rule.target === "row") look = t("formatRowLook", { look });
    return look ? t("formatSentence", { what, look }) : what;
  }

  #swatch(rule, className = "omgr-formats-swatch") {
    const element = h("span", { className, text: this.#t("formatSample"), "aria-hidden": "true" });
    if (rule) paintLook(element, sampleOf(rule), this.#t);
    return element;
  }

  #renderList() {
    const t = this.#t;
    const rules = this.#visibleRules();
    this.empty.hidden = rules.length > 0;
    this.add.disabled = this.#usable().length === 0;
    this.list.replaceChildren(...rules.map((rule) => {
      const text = this.#sentence(rule);
      const fixed = rule.locked === true;
      const declared = typeof rule.when !== "function";
      const control = (element, name, label) => {
        element.dataset.focus = `format-${name}:${rule.id}`;
        element.setAttribute("aria-label", t(label, { text }));
        return element;
      };
      const toggle = control(h("input", {
        type: "checkbox",
        on: { change: () => this.#commit(this.#rules.map((item) => (item === rule ? { ...rule, enabled: toggle.checked } : item))) },
      }), "enabled", "formatEnabledName");
      toggle.checked = rule.enabled !== false;
      toggle.disabled = fixed;
      const actions = h("div", { className: "omgr-formats-actions" },
        h("label", { className: "omgr-choice" }, toggle, h("span", { text: t("formatEnabled") })));
      for (const [name, step] of [["up", -1], ["down", 1]]) {
        const move = control(button(t(`format${capital(name)}`), () => this.#move(rule, step)), name, `format${capital(name)}Name`);
        move.disabled = !this.#neighbor(rule, step);
        actions.append(move);
      }
      if (!fixed && declared) {
        actions.append(
          control(button(t("formatEdit"), () => this.#open(rule)), "edit", "formatEditName"),
          control(button(t("formatRemove"), () => this.#remove(rule)), "remove", "formatRemoveName"),
        );
      }
      const note = fixed ? "formatLocked" : declared ? null : "formatFunction";
      return h("li", { className: "omgr-formats-item", "data-id": rule.id },
        this.#swatch(rule),
        h("div", { className: "omgr-formats-text" },
          h("span", { text }),
          ...(note ? [h("span", { className: "omgr-formats-note", text: t(note) })] : [])),
        actions);
    }));
  }

  #commit(rules) {
    // 허용받은 뒤에 화면이 render()로 새 목록을 준다.
    this.#change(rules);
  }

  #move(rule, step) {
    const other = this.#neighbor(rule, step);
    if (!other) return;
    const rules = this.#rules.filter((item) => item !== rule);
    rules.splice(rules.indexOf(other) + (step > 0 ? 1 : 0), 0, rule);
    this.#commit(rules);
  }

  #remove(rule) {
    const shown = this.#visibleRules();
    const at = shown.indexOf(rule);
    const next = shown[at + 1] ?? shown[at - 1];
    this.#commit(this.#rules.filter((item) => item !== rule));
    this.#focus(next ? [`format-remove:${next.id}`, `format-enabled:${next.id}`, "format:add"] : ["format:add"]);
  }

  /** 다시 그려 사라진 요소의 초점을 같은 이름의 요소로 옮긴다. */
  #keepFocus(render) {
    const active = this.element.getRootNode().activeElement;
    const name = active && this.element.contains(active) ? active.dataset.focus : null;
    render();
    if (!name) return;
    const [, id] = name.split(/:(.*)/);
    // 끝까지 옮기면 그 단추는 꺼진다. 반대 단추로 가면 Enter를 거듭 누를 때 되돌아가므로 켜기로 간다.
    this.#focus([name, `format-enabled:${id}`, "format:add"]);
  }

  #focus(names) {
    const all = [...this.element.querySelectorAll("[data-focus]")];
    for (const name of names) {
      const element = all.find((item) => item.dataset.focus === name && !item.disabled);
      if (!element) continue;
      element.focus({ preventScroll: true });
      return;
    }
  }

  // ── 편집 ─────────────────────────────────────────────────────

  #open(rule) {
    const column = rule?.column ?? this.#usable()[0]?.key;
    if (!column) return;
    const when = rule && kindOf(rule) === "value" ? rule.when : {};
    const text = (value) => (value === undefined || value === null ? "" : String(value));
    this.#opener = rule ? `format-edit:${rule.id}` : "format:add";
    this.#draft = {
      id: rule?.id ?? null,
      column,
      kind: rule ? kindOf(rule) : "value",
      op: when.op ?? "",
      value: text(when.value),
      to: text(when.to),
      values: [...(when.values ?? [])],
      includeChildren: when.includeChildren === true,
      count: text(rule?.when?.top ?? rule?.when?.bottom ?? 10),
      tone: rule ? (rule.style ? rule.style.tone ?? "" : rule.tone ?? "info") : "warning",
      // 앱이 정한 색은 색을 새로 고르기 전까지 지킨다.
      custom: rule?.style && { color: rule.style.color, background: rule.style.background },
      bold: rule?.style?.bold === true,
      target: rule?.target ?? "cell",
    };
    this.#renderEditor();
    this.#focus(["format-field:column"]);
  }

  #close() {
    this.#draft = null;
    this.editor.hidden = true;
    this.editor.replaceChildren();
  }

  #cancel() {
    this.#close();
    this.#focus([this.#opener, "format:add"]);
  }

  #press(event) {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    if (event.key === "Escape") {
      // 설정 창까지 닫지 않는다.
      event.preventDefault();
      event.stopPropagation();
      this.#cancel();
    } else if (event.key === "Enter" && event.target.matches("input")) {
      event.preventDefault();
      if (!event.repeat) this.#apply();
    }
  }

  /** 고른 열에서 쓸 수 없는 방식은 첫 방식으로 바꾼다. */
  #settle(column) {
    const draft = this.#draft;
    const kinds = (typeOf(column) === "number" ? NUMBER_KINDS : OTHER_KINDS);
    if (!kinds.includes(draft.kind)) draft.kind = "value";
    // 이름으로 찾아 고르는 열은 이 창에 고를 목록이 없다. 이미 고른 값이 있으면 빼거나 둘 수 있다.
    const ops = opsOf(column).filter((op) => op !== "in" || column.options || draft.values.length > 0);
    if (!ops.includes(draft.op)) draft.op = ops[0];
    return { kinds, ops };
  }

  #select(name, label, choices, value, change) {
    const select = h("select", {
      className: "omgr-input", "aria-label": label, "data-focus": `format-field:${name}`,
      on: { change: () => change(select.value) },
    }, ...choices.map(([key, text]) => h("option", { value: key, text })));
    select.value = value;
    return select;
  }

  #input(field, type, label) {
    const input = h("input", {
      className: "omgr-input", type: type === "date" ? "date" : "text", autocomplete: "off", size: "10",
      "aria-label": label, "data-focus": `format-field:${field}`,
      ...(type === "date" && { max: "9999-12-31" }),
      ...(field === "count" && { inputmode: "numeric" }),
      on: {
        input: () => {
          this.#draft[field] = input.value;
          this.#fail(null);
        },
      },
    });
    input.value = this.#draft[field];
    return input;
  }

  #check(name, text, checked, change, type = "checkbox", group = null) {
    const input = h("input", {
      type, "data-focus": `format-field:${name}`,
      ...(group && { name: group }),
      on: { change: () => change(input.checked) },
    });
    input.checked = checked;
    return h("label", { className: "omgr-choice" }, input, h("span", { text }));
  }

  #row(label, ...children) {
    return h("div", { className: "omgr-formats-row" }, h("span", { className: "omgr-formats-label", text: label }), ...children);
  }

  #renderValue(column, ops) {
    const t = this.#t;
    const draft = this.#draft;
    const type = typeOf(column);
    const names = ops.map((op) => {
      const special = type === "date" && ["between", "equals"].includes(op);
      return [op, t(special ? `op.date.${op}` : `op.${op}`)];
    });
    const rows = [this.#row(t("formatOp"), this.#select("op", t("formatOp"), names, draft.op, (op) => {
      draft.op = op;
      this.#redraw();
    }))];
    if (!needsValue(draft.op)) return rows;
    if (draft.op === "between") {
      rows.push(this.#row(t("formatValue"),
        this.#input("value", type, t("conditionFrom")),
        h("span", { text: "~", "aria-hidden": "true" }),
        this.#input("to", type, t("conditionTo"))));
    } else if (draft.op === "in") {
      const known = (column.options ?? []).filter(({ value }) => value !== "");
      const missing = draft.values.filter((value) => !known.some((option) => option.value === value));
      const choices = [...known.map(({ value }) => value), ...missing];
      const list = h("div", { className: "omgr-formats-choices", role: "group", "aria-label": t("formatValue") },
        ...choices.map((value) => this.#check(`values:${value}`, labelOf(column, value), draft.values.includes(value), (checked) => {
          const rest = draft.values.filter((item) => item !== value);
          draft.values = checked ? [...rest, value] : rest;
          this.#fail(null);
        })));
      rows.push(this.#row(t("formatValue"), list));
      if (type === "org") {
        rows.push(this.#row("", this.#check("children", t("conditionChildren"), draft.includeChildren, (checked) => {
          draft.includeChildren = checked;
        })));
      }
    } else {
      rows.push(this.#row(t("formatValue"), this.#input("value", type, t("conditionValue"))));
    }
    return rows;
  }

  #renderLook() {
    const t = this.#t;
    const draft = this.#draft;
    const show = SHOWS.includes(draft.kind);
    if (draft.kind === "arrows" || draft.kind === "signals") return [];
    const tones = show ? [...TONES] : ["", ...TONES];
    if (show && !draft.tone) draft.tone = "info";
    const group = `omgr-format-tone-${(serial += 1)}`;
    const choices = tones.map((tone) => {
      const custom = tone === "" && (draft.custom?.color || draft.custom?.background);
      const name = t(tone ? `formatTone${capital(tone)}` : custom ? "formatToneCustom" : "formatToneNone");
      const label = this.#check(`tone:${tone}`, name, draft.tone === tone, () => {
        draft.tone = tone;
        draft.custom = null;
        this.#preview();
      }, "radio", group);
      if (tone) paintLook(label.lastChild, { tone }, t);
      label.lastChild.classList.add("omgr-formats-tone");
      return label;
    });
    const rows = [this.#row(t("formatTone"),
      h("div", { className: "omgr-formats-choices", role: "radiogroup", "aria-label": t("formatTone") }, ...choices))];
    if (show) return rows;
    rows.push(this.#row(t("formatLook"), this.#check("bold", t("formatBold"), draft.bold, (checked) => {
      draft.bold = checked;
      this.#preview();
    })));
    const targets = [["cell", t("formatTargetCell")], ["row", t("formatTargetRow")]];
    rows.push(this.#row(t("formatTarget"), this.#select("target", t("formatTarget"), targets, draft.target, (target) => {
      draft.target = target;
    })));
    return rows;
  }

  /** 편집기의 모양이 달라질 때만 다시 만든다. */
  #redraw() {
    this.#keepFocus(() => this.#renderEditor());
  }

  #renderEditor() {
    const t = this.#t;
    const draft = this.#draft;
    const columns = this.#usable();
    const column = columns.find(({ key }) => key === draft.column);
    const { kinds, ops } = this.#settle(column);
    const name = t(draft.id === null ? "formatEditorNew" : "formatEditorEdit");
    const rows = [
      h("p", { className: "omgr-formats-title", text: name }),
      this.#row(t("formatColumn"), this.#select("column", t("formatColumn"), columns.map(({ key, title }) => [key, title]), draft.column, (key) => {
        const previous = typeOf(column);
        draft.column = key;
        const next = typeOf(columns.find((item) => item.key === key));
        // 자료형이 다르면 넣은 값은 뜻이 없다.
        if (next !== previous) Object.assign(draft, { value: "", to: "" });
        Object.assign(draft, { values: [], includeChildren: false });
        this.#redraw();
      })),
      this.#row(t("formatKind"), this.#select("kind", t("formatKind"), kinds.map((kind) => [kind, t(`formatKind${capital(kind)}`)]), draft.kind, (kind) => {
        draft.kind = kind;
        this.#redraw();
      })),
    ];
    if (RANKED.includes(draft.kind)) {
      const scope = h("span", { className: "omgr-formats-hint", text: this.#scopeLabel });
      if (draft.kind === "top" || draft.kind === "bottom") {
        rows.push(this.#row(t("formatCount"), this.#input("count", "number", t("formatCount")), scope));
      } else {
        rows.push(this.#row("", scope));
      }
    }
    if (draft.kind === "value") rows.push(...this.#renderValue(column, ops));
    rows.push(...this.#renderLook());
    this.sample = this.#swatch(null);
    this.error = h("p", { className: "omgr-error", role: "alert", hidden: "" });
    const apply = button(t("formatApply"), () => this.#apply(), "omgr-button omgr-primary");
    apply.dataset.focus = "format-field:apply";
    rows.push(
      this.#row(t("formatPreview"), this.sample),
      this.error,
      this.#row("", apply, button(t("formatCancel"), () => this.#cancel())),
    );
    this.editor.setAttribute("aria-label", name);
    this.editor.replaceChildren(...rows);
    this.editor.hidden = false;
    this.#preview();
  }

  #style() {
    const { tone, custom, bold } = this.#draft;
    return {
      ...(tone && { tone }),
      ...(custom?.color && { color: custom.color }),
      ...(custom?.background && { background: custom.background }),
      ...(bold && { bold: true }),
    };
  }

  #preview() {
    const { kind, tone } = this.#draft;
    const show = SHOWS.includes(kind);
    paintLook(this.sample, sampleOf(show ? { show: kind, tone: tone || "info" } : { style: this.#style() }), this.#t);
    this.#fail(null);
  }

  #fail(message) {
    this.error.hidden = !message;
    setText(this.error, message ?? "");
  }

  /** 편집 값을 규칙의 조건으로 바꾼다. 잘못됐으면 안내하고 null이다. */
  #when(column) {
    const draft = this.#draft;
    const { kind } = draft;
    if (kind === "duplicate" || kind === "unique") return kind;
    if (kind === "above" || kind === "below") return { average: kind };
    if (kind === "top" || kind === "bottom") {
      const count = Number(draft.count.normalize("NFKC").trim());
      if (Number.isSafeInteger(count) && count > 0 && count <= 0xffffffff) return { [kind]: count };
      this.#fail(this.#t("formatErrorCount"));
      this.#focus(["format-field:count"]);
      return null;
    }
    const { rule, error } = readRule({ ...draft, key: column.key }, column);
    if (error) {
      this.#fail(this.#t(`conditionError.${error.code}`));
      this.#focus([`format-field:${error.field}`]);
      return null;
    }
    const { key, ...when } = rule;
    return when;
  }

  #newId() {
    const used = new Set(this.#rules.map(({ id }) => id));
    let number = this.#rules.length + 1;
    while (used.has(`user-${number}`)) number += 1;
    // 지운 규칙의 저장값과 겹치지 않도록 시각을 붙인다.
    return `user-${Date.now().toString(36)}-${number}`;
  }

  #apply() {
    const draft = this.#draft;
    const column = this.#usable().find(({ key }) => key === draft.column);
    const before = this.#rules.find(({ id }) => id === draft.id);
    const base = { id: before?.id ?? this.#newId(), column: column.key, enabled: before?.enabled !== false };
    let rule;
    if (SHOWS.includes(draft.kind)) {
      const toned = draft.kind === "scale" || draft.kind === "bar";
      rule = { ...base, show: draft.kind, ...(toned && { tone: draft.tone || "info" }) };
    } else {
      const when = this.#when(column);
      if (when === null) return;
      const style = this.#style();
      if (Object.keys(style).length === 0) {
        this.#fail(this.#t("formatErrorStyle"));
        return;
      }
      rule = { ...base, target: draft.target, when, style };
    }
    [rule] = readFormats([rule], this.#columns);
    this.#close();
    this.#commit(before ? this.#rules.map((item) => (item === before ? rule : item)) : [...this.#rules, rule]);
    this.#focus([`format-edit:${rule.id}`]);
  }
}
