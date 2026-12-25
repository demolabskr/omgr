// 적용한 조건 표시줄. 괄호와 그리고/또는까지 글자로 보여 실제 논리식과 같게 읽힌다.

import { labelOf, normalize, typeOf } from "./condition-model.js";
import { button, h } from "./dom.js";

function formatValue(value, type, locale) {
  const number = type === "number" && String(value ?? "").trim() !== "" ? Number(value) : NaN;
  if (Number.isFinite(number)) return new Intl.NumberFormat(locale, { maximumFractionDigits: 20 }).format(number);
  return String(value ?? "");
}

/** 조건 하나를 문장으로 바꾼다. columns에 없는 열은 제목과 값을 드러내지 않는다. */
export function describe(rule, columns, t, locale) {
  const column = columns.find(({ key }) => key === rule.key);
  if (!column) return t("conditionHidden");
  const type = typeOf(column);
  const { title } = column;
  if (rule.op === "in") {
    const value = (rule.values ?? []).map((item) => labelOf(column, item)).join(", ");
    return t(rule.includeChildren ? "rule.inChildren" : "rule.in", { title, value });
  }
  const special = type === "date" && ["equals", "between"].includes(rule.op);
  const name = special ? `date.${rule.op}` : type === "number" && rule.op === "equals" ? "number.equals" : rule.op;
  return t(`rule.${name}`, {
    title,
    value: formatValue(rule.value, type, locale),
    to: formatValue(rule.to, type, locale),
  });
}

/** 차트에서 고른 항목. 여럿이면 개수만 적는다. */
function focusText(focus, columns, t, locale) {
  if (focus.any) return t("chipFocusMany", { count: focus.any.length });
  if (focus.op === "in" && focus.values.length > 1) return t("chipFocusMany", { count: focus.values.length });
  const value = (focus.all ?? [focus]).map((rule) => describe(rule, columns, t, locale)).join(", ");
  return t("chipFocus", { value });
}

/**
 * 표시할 칩을 순서대로 만든다. join은 앞 칩과 잇는 말("all" | "any" | null),
 * open과 close는 칩의 앞뒤에 붙는 괄호 수, target은 누른 칩을 알리는 값이다.
 */
export function chipsOf({ search, filters = [], condition, focus = null, visible }, columns, t, locale) {
  const shown = new Set(visible ?? columns.map(({ key }) => key));
  const usable = columns.filter(({ key }) => shown.has(key));
  const isHidden = (key) => !shown.has(key) && columns.some((column) => column.key === key);
  const chips = [];
  if (search?.trim()) {
    chips.push({ target: { kind: "search" }, text: t("chipSearch", { value: search.trim() }), hidden: false });
  }
  for (const { key, label, valueLabel } of filters) {
    const hidden = isHidden(key);
    const text = hidden ? t("conditionHidden") : t("chipFilter", { label, value: valueLabel });
    chips.push({ target: { kind: "filter", key }, text, hidden });
  }
  for (const chip of chips) Object.assign(chip, { join: "all", open: 0, close: 0 });

  const add = (node, path, join) => {
    const name = ["all", "any"].find((item) => Array.isArray(node[item]));
    if (!name) {
      const hidden = !shown.has(node.key);
      const text = describe(node, usable, t, locale);
      chips.push({ target: { kind: "condition", path }, text, hidden, join, open: 0, close: 0 });
      return;
    }
    const first = chips.length;
    node[name].forEach((item, index) => add(item, [...path, index], index === 0 ? join : name));
    // 맨 위의 '모두 만족'은 검색어, 필터와 같은 줄에 이어지므로 괄호가 필요 없다.
    if (path.length > 0 || (name === "any" && first > 0)) {
      chips[first].open += 1;
      chips.at(-1).close += 1;
    }
  };
  const tree = normalize(condition);
  if (tree) add(tree, [], "all");
  if (focus) chips.push({ target: { kind: "focus" }, text: focusText(focus, usable, t, locale), hidden: false, fixed: true, join: "all", open: 0, close: 0 });
  if (chips.length > 0) chips[0].join = null;
  return chips;
}

export class ConditionChips {
  #options;
  #shown = "";

  constructor(options) {
    this.#options = options;
    const { t, clear } = options;
    this.list = h("div", { className: "omgr-chip-list" });
    this.clearButton = button(t("chipClear"), () => clear(), "omgr-button omgr-link");
    this.clearButton.dataset.focus = "chip:clear";
    this.element = h(
      "div",
      { className: "omgr-chips", role: "group", "aria-label": t("chipArea"), hidden: "" },
      this.list,
      this.clearButton,
    );
  }

  /** 지금 조건을 이은 글자. 볼 수 없는 조건은 있다는 것만 적는다. */
  text = "";

  render(query) {
    const { t, columns, locale } = this.#options;
    const chips = chipsOf(query, columns, t, locale);
    this.text = chips.map(({ text, join, open, close }) => `${join ? `${t(join === "all" ? "conditionAnd" : "conditionOr")} ` : ""}${"(".repeat(open)}${text}${")".repeat(close)}`).join(" ");
    const { locked = {} } = query;
    for (const chip of chips) chip.locked = Boolean(locked[chip.target.kind === "search" ? "search" : "filter"]) || Boolean(locked.keys?.includes(chip.target.key))
      || (chip.target.kind === "condition" && (chip.target.path[0] ?? 0) < (locked.conditions ?? 0));
    const next = JSON.stringify(chips);
    if (next === this.#shown) return;
    this.#shown = next;

    // 칩을 지우면 같은 자리의 다음 칩으로 초점을 옮긴다.
    const active = document.activeElement;
    const kind = ["omgr-chip-remove", "omgr-chip-text"].find((name) => active?.classList.contains(name));
    const index = kind && this.list.contains(active)
      ? [...this.list.children].findIndex((unit) => unit.contains(active))
      : -1;
    this.element.hidden = chips.length === 0;
    this.list.replaceChildren(...chips.map((chip) => this.#unit(chip)));
    if (index < 0 || chips.length === 0) return;
    const unit = this.list.children[Math.min(index, chips.length - 1)];
    (unit.querySelector(`button.${kind}`) ?? unit.querySelector("button")).focus({ preventScroll: true });
  }

  /** 줄이 바뀌어도 잇는 말과 괄호가 칩에서 떨어지지 않게 한 덩어리로 묶는다. */
  #unit({ target, text, hidden, locked, fixed, join, open, close }) {
    const { t, edit, remove } = this.#options;
    const name = `${target.kind}:${target.key ?? target.path?.join(".") ?? ""}`;
    const word = (value) => h("span", { className: "omgr-chip-word", text: value });
    let label;
    if (hidden || locked || fixed) {
      label = h("span", { className: "omgr-chip-text", text });
    } else {
      label = button(text, () => edit(target), "omgr-chip-text");
      label.title = text;
      label.setAttribute("aria-label", t("chipEdit", { text }));
      label.dataset.focus = `chip-edit:${name}`;
    }
    const cross = button("×", () => remove(target), "omgr-chip-remove");
    cross.setAttribute("aria-label", t("chipRemove", { text }));
    cross.dataset.focus = `chip-remove:${name}`;
    const unit = h("span", { className: "omgr-chip-unit" });
    if (join) unit.append(word(t(join === "all" ? "conditionAnd" : "conditionOr")));
    if (open) unit.append(word("(".repeat(open)));
    unit.append(h("span", { className: `omgr-chip${hidden ? " omgr-chip-hidden" : ""}${locked ? " omgr-chip-locked" : ""}` }, label, locked ? null : cross));
    if (close) unit.append(word(")".repeat(close)));
    return unit;
  }
}
