// 상세 조건 편집기. 조건을 줄로 고치고 '적용'을 누를 때만 조건 전체를 넘긴다.
// 나무와 변환은 condition-model.js가 맡고, 여기서는 줄마다 한 번 만든 요소를 계속 써서 초점과 한글 조합을 지킨다.

import {
  MAX_DEPTH,
  MAX_RULES,
  blankRule,
  changeColumn,
  isBlank,
  labelOf,
  needsValue,
  opsOf,
  rememberLabels,
  removeNode,
  ruleAt,
  rulesOf,
  toCondition,
  toTree,
  typeOf,
} from "./condition-model.js";
import { button, focusPressed, h, setText } from "./dom.js";

const SEARCH_DELAY = 250;
let serial = 0;
const nextId = () => `omgr-condition-${(serial += 1)}`;

/** 한글 조합을 끝내는 Enter와 Esc는 명령이 아니다. */
const isComposing = (event) => event.isComposing || event.keyCode === 229;

/** 남는 요소는 떼지 않고 차례만 맞춘다. 떼면 초점과 조합 중인 글자를 잃는다. */
function syncChildren(parent, elements) {
  for (const child of [...parent.children]) if (!elements.includes(child)) child.remove();
  elements.forEach((element, index) => {
    if (parent.children[index] !== element) parent.insertBefore(element, parent.children[index] ?? null);
  });
}

/** 상위 항목이 있는 선택값은 나무 순서로 늘어놓고 깊이를 붙인다. */
function outline(options) {
  const values = new Set(options.map(({ value }) => value));
  const result = [];
  const seen = new Set();
  const visit = (option, depth) => {
    if (seen.has(option)) return;
    seen.add(option);
    result.push({ option, depth });
    for (const child of options) if (child.parent === option.value) visit(child, depth + 1);
  };
  for (const option of options) if (!values.has(option.parent)) visit(option, 0);
  // 서로를 상위로 가리키는 잘못된 자료도 빠뜨리지 않는다.
  for (const option of options) visit(option, 0);
  return result;
}

/** 입력하며 찾아 여러 개를 고르는 목록. rule.values를 직접 고친다. */
class Picker {
  #t;
  #column;
  #rule;
  #changed;
  #options = [];
  #active = -1;
  #timer = null;
  #controller = null;

  constructor({ t, column, rule, label, changed }) {
    this.#t = t;
    this.#column = column;
    this.#rule = rule;
    this.#changed = changed;
    const listId = nextId();
    this.tags = h("div", { className: "omgr-picker-tags" });
    this.input = h("input", {
      className: "omgr-input omgr-picker-input",
      type: "text",
      role: "combobox",
      autocomplete: "off",
      spellcheck: "false",
      placeholder: t("pickerPlaceholder"),
      "aria-label": label,
      "aria-autocomplete": "list",
      "aria-controls": listId,
      "aria-expanded": "false",
      on: {
        input: () => this.#search(SEARCH_DELAY),
        click: () => { if (this.popup.hidden) this.#search(0); },
        keydown: (event) => this.#press(event),
      },
    });
    this.list = h("ul", {
      className: "omgr-picker-list",
      id: listId,
      role: "listbox",
      "aria-multiselectable": "true",
      "aria-label": t("pickerList", { title: column.title }),
    });
    this.status = h("p", { className: "omgr-picker-status", role: "status" });
    this.retry = button(t("pickerRetry"), () => {
      this.input.focus();
      this.#search(0);
    });
    this.retry.hidden = true;
    this.popup = h("div", { className: "omgr-picker-popup", hidden: "" }, this.list, this.status, this.retry);
    this.element = h(
      "div",
      {
        className: "omgr-picker",
        on: { focusout: (event) => { if (!this.element.contains(event.relatedTarget)) this.close(); } },
      },
      this.tags,
      h("div", { className: "omgr-picker-field" }, this.input, this.popup),
    );
    focusPressed(this.element);
    this.#renderTags();
  }

  close() {
    this.#cancel();
    this.popup.hidden = true;
    this.input.setAttribute("aria-expanded", "false");
    this.#activate(-1);
  }

  #cancel() {
    clearTimeout(this.#timer);
    this.#timer = null;
    this.#controller?.abort();
    this.#controller = null;
  }

  /** 새로 찾으면 기다리던 요청을 끊는다. 끊긴 요청의 응답은 늦게 와도 쓰지 않는다. */
  #search(delay) {
    this.#cancel();
    this.#activate(-1);
    this.popup.hidden = false;
    this.input.setAttribute("aria-expanded", "true");
    this.retry.hidden = true;
    setText(this.status, this.#t("pickerLoading"));
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#load(this.input.value.trim());
    }, delay);
  }

  async #load(text) {
    const controller = new AbortController();
    this.#controller = controller;
    let options = null;
    try {
      const response = await this.#column.searchOptions(text, { signal: controller.signal });
      const valid = Array.isArray(response)
        && response.every((item) => typeof item?.value === "string" && typeof item.label === "string");
      if (valid) options = response.filter(({ value }) => value !== "");
    } catch {
      // 이유와 관계없이 아래에서 같은 안내와 다시 시도를 보인다.
    }
    if (controller.signal.aborted) return;
    this.#controller = null;
    if (options) rememberLabels(this.#column, options);
    this.#options = options ?? [];
    this.#renderList();
    this.retry.hidden = options !== null;
    setText(this.status, options === null ? this.#t("pickerFailed") : options.length === 0 ? this.#t("pickerEmpty") : "");
    // 낱말을 넣고 찾았으면 Enter로 첫 결과를 바로 고른다.
    this.#activate(text && this.#options.length > 0 ? 0 : -1);
  }

  #press(event) {
    if (isComposing(event)) return;
    const open = !this.popup.hidden;
    const handle = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      handle();
      const count = this.#options.length;
      if (!open) this.#search(0);
      else if (count > 0) {
        const step = event.key === "ArrowDown" ? 1 : -1;
        this.#activate(this.#active < 0 ? (step > 0 ? 0 : count - 1) : (this.#active + step + count) % count);
      }
    } else if (event.key === "Escape" && open) {
      handle();
      this.close();
    } else if (event.key === "Enter" && open) {
      const pending = this.#timer !== null || this.#controller !== null;
      if (this.#active >= 0) {
        handle();
        if (event.repeat) return;
        this.#toggle(this.#options[this.#active].value);
        // 다음 Enter가 방금 고른 값을 다시 빼지 않고 적용으로 이어지게 한다.
        this.input.value = "";
        this.close();
      } else if (pending && this.input.value.trim()) {
        handle();
      }
    }
  }

  #activate(index) {
    this.#active = index;
    [...this.list.children].forEach((item, at) => item.classList.toggle("omgr-active", at === index));
    const item = this.list.children[index];
    if (item) {
      this.input.setAttribute("aria-activedescendant", item.id);
      item.scrollIntoView({ block: "nearest" });
    } else {
      this.input.removeAttribute("aria-activedescendant");
    }
  }

  #toggle(value) {
    const { values } = this.#rule;
    this.#rule.values = values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
    this.#renderTags();
    this.#markSelected();
    this.#changed();
  }

  #renderList() {
    this.list.replaceChildren(...this.#options.map(({ value, label }) => h("li", {
      className: "omgr-picker-option",
      id: nextId(),
      role: "option",
      text: label,
      on: {
        // 목록을 눌러도 초점은 입력란에 남긴다.
        mousedown: (event) => event.preventDefault(),
        click: () => this.#toggle(value),
      },
    })));
    this.#markSelected();
  }

  #markSelected() {
    this.#options.forEach(({ value }, index) => {
      this.list.children[index].setAttribute("aria-selected", String(this.#rule.values.includes(value)));
    });
  }

  #renderTags() {
    const { values } = this.#rule;
    this.tags.hidden = values.length === 0;
    this.tags.replaceChildren(...values.map((value) => {
      const label = labelOf(this.#column, value);
      const cross = button("×", () => {
        this.#toggle(value);
        this.input.focus();
      }, "omgr-chip-remove");
      cross.setAttribute("aria-label", this.#t("pickerRemove", { label }));
      return h("span", { className: "omgr-chip" }, h("span", { className: "omgr-chip-text", text: label, title: label }), cross);
    }));
  }
}

/** 조건 한 줄 */
class RuleView {
  #panel;
  #rule;
  #picker = null;
  #shape = null;
  /** 오류를 표시하고 초점을 보낼 입력란. 이름은 오류의 field와 같다. */
  #fields = {};
  #errorId = nextId();

  constructor(panel, rule) {
    this.#panel = panel;
    this.#rule = rule;
    const { t } = panel;
    this.word = h("span", { className: "omgr-condition-word" });
    this.column = h("select", {
      className: "omgr-input omgr-condition-column",
      "aria-label": t("conditionColumn"),
      on: { change: () => this.#chooseColumn() },
    });
    this.op = h("select", {
      className: "omgr-input omgr-condition-op",
      "aria-label": t("conditionOp"),
      on: {
        change: () => {
          rule.op = this.op.value;
          this.#renderFields();
        },
      },
    });
    this.value = h("div", { className: "omgr-condition-value" });
    this.remove = button(t("conditionRemove"), () => panel.remove(rule), "omgr-button omgr-link omgr-condition-remove");
    this.error = h("p", { className: "omgr-condition-error omgr-error", id: this.#errorId, hidden: "" });
    this.element = h(
      "div",
      { className: "omgr-condition-row", role: "group" },
      this.word, this.column, this.op, this.value, this.remove, this.error,
    );
    this.syncColumns();
    this.#renderFields();
  }

  /** 줄의 위치가 바뀔 때마다 부른다. join은 앞줄과 잇는 말이다. */
  sync(join, index) {
    const { t } = this.#panel;
    setText(this.word, join);
    this.element.setAttribute("aria-label", t("conditionRow", { index }));
    this.remove.setAttribute("aria-label", t("conditionRemoveRow", { index }));
  }

  syncColumns() {
    const { t, usable } = this.#panel;
    const pick = isBlank(this.#rule) ? [h("option", { value: "", text: t("conditionColumnPick") })] : [];
    const options = [...usable.values()].map(({ key, title }) => h("option", { value: key, text: title }));
    this.column.replaceChildren(...pick, ...options);
    this.column.value = this.#rule.key;
  }

  #chooseColumn() {
    const { usable } = this.#panel;
    const previous = usable.get(this.#rule.key);
    changeColumn(this.#rule, usable.get(this.column.value), previous);
    if (!previous) this.syncColumns();
    this.#shape = null;
    this.#renderFields();
  }

  #renderFields() {
    const { t, usable } = this.#panel;
    const rule = this.#rule;
    const column = usable.get(rule.key);
    this.showError(null);
    this.op.disabled = !column;
    if (!column) {
      this.op.replaceChildren(h("option", { value: "", text: t("conditionOp") }));
      const placeholder = h("input", {
        className: "omgr-input", type: "text", disabled: "", placeholder: t("conditionValue"), "aria-label": t("conditionValue"),
      });
      this.value.replaceChildren(placeholder);
      return;
    }
    const type = typeOf(column);
    if (this.#shape === null) {
      this.op.replaceChildren(...opsOf(column).map((op) => {
        const special = type === "date" && ["between", "equals"].includes(op);
        return h("option", { value: op, text: t(special ? `op.date.${op}` : `op.${op}`) });
      }));
    }
    this.op.value = rule.op;

    // 같은 모양의 입력란은 그대로 둔다. '이상'을 '이하'로 바꿔도 넣은 값이 남는다.
    const shape = !needsValue(rule.op) ? "none" : rule.op === "between" ? "range" : rule.op === "in" ? "in" : "single";
    if (shape === this.#shape) return;
    this.#shape = shape;
    this.dispose();
    this.#fields = {};
    this.value.hidden = shape === "none";
    if (shape === "none") this.value.replaceChildren();
    else if (shape === "range") {
      this.value.replaceChildren(
        this.#input("value", type, t("conditionFrom")),
        h("span", { className: "omgr-condition-tilde", text: "~", "aria-hidden": "true" }),
        this.#input("to", type, t("conditionTo")),
      );
    } else if (shape === "single") this.value.replaceChildren(this.#input("value", type, t("conditionValue")));
    else this.#renderChoices(column, type);
  }

  #input(field, type, label) {
    // type=number는 쉼표가 든 값을 붙여 넣을 수 없고 휠에 값이 바뀐다. iPhone의 숫자 자판에는 음수 기호가 없다.
    const input = h("input", {
      className: "omgr-input",
      type: type === "date" ? "date" : "text",
      autocomplete: "off",
      "aria-label": label,
      ...(type === "date" && { max: "9999-12-31" }),
      on: {
        input: () => {
          this.#rule[field] = input.value;
          this.showError(null);
        },
      },
    });
    input.value = this.#rule[field];
    this.#fields[field] = input;
    return input;
  }

  #renderChoices(column, type) {
    const { t } = this.#panel;
    const rule = this.#rule;
    const label = `${column.title} ${t("conditionValue")}`;
    const parts = [];
    if (column.searchOptions) {
      this.#picker = new Picker({ t, column, rule, label, changed: () => this.showError(null) });
      this.#fields.values = this.#picker.input;
      parts.push(this.#picker.element);
    } else {
      const known = (column.options ?? []).filter(({ value }) => value !== "");
      // 목록에서 빠진 값도 고른 상태로 보여야 뺄 수 있다.
      const missing = rule.values.filter((value) => !known.some((option) => option.value === value));
      const items = outline([...known, ...missing.map((value) => ({ value, label: value }))]);
      const nested = items.some(({ depth }) => depth > 0);
      const list = h("div", { className: "omgr-choices omgr-condition-choices", role: "group", "aria-label": label });
      if (nested) list.classList.add("omgr-condition-outline");
      for (const { option, depth } of items) {
        const input = h("input", {
          type: "checkbox",
          on: {
            change: () => {
              const rest = rule.values.filter((value) => value !== option.value);
              rule.values = input.checked ? [...rest, option.value] : rest;
              this.showError(null);
            },
          },
        });
        input.checked = rule.values.includes(option.value);
        this.#fields.values ??= input;
        const choice = h("label", { className: "omgr-choice" }, input, h("span", { text: option.label || option.value }));
        if (nested) choice.style.setProperty("--omgr-condition-depth", String(depth));
        list.append(choice);
      }
      if (items.length === 0) list.append(h("p", { className: "omgr-condition-hint", text: t("conditionNoOptions") }));
      parts.push(list);
    }
    if (type === "org") {
      const input = h("input", { type: "checkbox", on: { change: () => { rule.includeChildren = input.checked; } } });
      input.checked = rule.includeChildren;
      parts.push(h("label", { className: "omgr-choice" }, input, h("span", { text: t("conditionChildren") })));
    }
    this.value.replaceChildren(...parts);
  }

  /** 오류가 난 입력란에 이유를 붙인다. null이면 지운다. */
  showError(error) {
    this.error.hidden = !error;
    setText(this.error, error ? this.#panel.t(`conditionError.${error.code}`) : "");
    for (const [name, field] of Object.entries(this.#fields)) {
      if (error?.field === name) {
        field.setAttribute("aria-invalid", "true");
        field.setAttribute("aria-describedby", this.#errorId);
      } else {
        field.removeAttribute("aria-invalid");
        field.removeAttribute("aria-describedby");
      }
    }
  }

  focusField(name) {
    const field = this.#fields[name] ?? (this.op.disabled ? this.column : this.op);
    field.focus();
    // 이어서 치면 앞 값에 덧붙지 않고 바뀌게 한다.
    if (field.type === "text") field.select();
  }

  dispose() {
    this.#picker?.close();
    this.#picker = null;
  }
}

/** 조건 묶음. 맨 위의 묶음도 같은 모양이다. */
class GroupView {
  #group;

  constructor(panel, group, level) {
    this.#group = group;
    const { t } = panel;
    const nested = level > 1;
    this.word = h("span", { className: "omgr-condition-word" });
    this.join = h("select", {
      className: "omgr-input",
      "aria-label": t("conditionJoin"),
      on: {
        change: () => {
          group.join = this.join.value;
          panel.sync();
        },
      },
    }, h("option", { value: "all", text: t("conditionAll") }), h("option", { value: "any", text: t("conditionAny") }));
    this.lead = h("span", { text: t(nested ? "conditionJoinGroup" : "conditionJoinRoot") });
    this.name = h("span", { text: t("conditionGroup") });
    this.head = h("div", { className: "omgr-condition-head" }, this.name, this.lead, this.join);
    this.items = h("div", { className: "omgr-condition-items" });
    this.add = button(t("conditionAdd"), () => panel.add(group, blankRule()));
    // 하나만 든 묶음은 뜻이 없으므로 두 줄로 시작하고, 바깥과 다른 결합 방식을 먼저 고른다.
    this.addGroup = button(t("conditionAddGroup"), () => panel.add(group, {
      join: group.join === "all" ? "any" : "all",
      items: [blankRule(), blankRule()],
    }));
    this.addGroup.hidden = level >= MAX_DEPTH;
    const foot = h("div", { className: "omgr-condition-foot" }, this.add, this.addGroup);
    const box = h("div", { className: "omgr-condition-box" }, this.head, this.items, foot);
    if (nested) {
      foot.append(button(t("conditionRemoveGroup"), () => panel.remove(group), "omgr-button omgr-link"));
      this.element = h("div", { className: "omgr-condition-group", role: "group", "aria-label": t("conditionGroup") }, this.word, box);
    } else {
      this.name.hidden = true;
      this.element = box;
    }
    this.nested = nested;
  }

  sync(join, count, children) {
    const single = this.#group.items.length < 2;
    setText(this.word, join);
    this.join.value = this.#group.join;
    this.join.hidden = single;
    this.lead.hidden = single;
    this.name.hidden = !single || !this.nested;
    this.head.hidden = single && !this.nested;
    this.add.disabled = count >= MAX_RULES;
    this.addGroup.disabled = count + 2 > MAX_RULES;
    syncChildren(this.items, children);
  }

  dispose() {}
}

export class ConditionPanel {
  #apply;
  #close;
  #columns;
  #visible;
  #root = null;
  #views = new Map();

  constructor({ t, columns, apply, close }) {
    this.t = t;
    this.#columns = columns.filter(({ filterable }) => filterable);
    this.#visible = columns.map(({ key }) => key);
    this.#apply = apply;
    this.#close = close;
    this.#updateUsable();
    this.notice = h("p", { className: "omgr-condition-notice", role: "status" });
    this.body = h("div", { className: "omgr-condition-body" });
    this.limit = h("p", { className: "omgr-condition-hint", text: t("conditionLimit", { count: MAX_RULES }), hidden: "" });
    this.applyButton = button(t("conditionApply"), () => this.#submit(), "omgr-button omgr-primary");
    this.element = h(
      "section",
      {
        className: "omgr-conditions",
        "aria-label": t("conditionTitle"),
        tabindex: "-1",
        hidden: "",
        on: { keydown: (event) => this.#press(event) },
      },
      h("p", { className: "omgr-conditions-title", text: t("conditionTitle") }),
      this.notice,
      this.body,
      this.limit,
      h("div", { className: "omgr-condition-actions" },
        this.applyButton,
        button(t("conditionClear"), () => this.#clear()),
        button(t("conditionClose"), () => this.#leave())),
    );
  }

  get isOpen() {
    return !this.element.hidden;
  }

  /** focusPath는 정리한 조건에서의 위치다. 그 줄의 값으로 초점을 옮긴다. */
  open(condition, focusPath = null) {
    const { root, dropped } = toTree(condition, this.usable);
    this.#root = root;
    this.element.hidden = false;
    this.#noticeDropped(dropped);
    this.sync();
    const rule = focusPath && ruleAt(root, focusPath);
    if (rule) this.#views.get(rule).focusField(needsValue(rule.op) ? this.#valueField(rule) : "op");
    else this.#focusRow(0);
  }

  /** 고치던 내용을 버리고 닫는다. 생성할 때 받은 close는 부르지 않는다. */
  close() {
    this.element.hidden = true;
    this.#root = null;
    this.sync();
    this.body.replaceChildren();
    setText(this.notice, "");
  }

  dispose() {
    this.close();
  }

  /** 지금 볼 수 있는 열. 열려 있으면 고치던 값은 두고 볼 수 없게 된 줄만 뺀다. */
  setColumns(visibleKeys) {
    const before = [...this.usable.keys()].join("\n");
    this.#visible = [...visibleKeys];
    this.#updateUsable();
    if (!this.isOpen || before === [...this.usable.keys()].join("\n")) return;
    const rules = rulesOf(this.#root);
    const focused = rules.findIndex((rule) => this.#views.get(rule).element.contains(document.activeElement));
    const gone = rules.filter((rule) => !isBlank(rule) && !this.usable.has(rule.key));
    for (const rule of gone) removeNode(this.#root, rule);
    if (gone.length > 0) this.#noticeDropped(gone.length);
    this.sync();
    for (const rule of rulesOf(this.#root)) this.#views.get(rule).syncColumns();
    if (focused >= 0 && !this.element.contains(document.activeElement)) this.#focusRow(focused);
  }

  /** 줄이나 묶음을 더하고 새 줄로 초점을 옮긴다. */
  add(group, node) {
    group.items.push(node);
    this.sync();
    this.#views.get(rulesOf(node)[0]).column.focus();
  }

  /** 지운 자리의 다음 줄, 없으면 마지막 줄로 초점을 옮긴다. */
  remove(node) {
    const index = rulesOf(this.#root).indexOf(rulesOf(node)[0]);
    removeNode(this.#root, node);
    this.sync();
    this.#focusRow(index);
  }

  /** 나무에 맞춰 줄과 묶음을 다시 늘어놓는다. */
  sync() {
    const { t } = this;
    const live = new Set();
    const rules = this.#root ? rulesOf(this.#root) : [];
    const visit = (node, join, level) => {
      live.add(node);
      if (!this.#views.has(node)) {
        this.#views.set(node, node.items ? new GroupView(this, node, level) : new RuleView(this, node));
      }
      const view = this.#views.get(node);
      if (node.items) {
        const word = t(node.join === "all" ? "conditionAnd" : "conditionOr");
        view.sync(join, rules.length, node.items.map((item, index) => visit(item, index === 0 ? "" : word, level + 1)));
      } else {
        view.sync(join, rules.indexOf(node) + 1);
      }
      return view.element;
    };
    if (this.#root) syncChildren(this.body, [visit(this.#root, "", 1)]);
    for (const [node, view] of this.#views) {
      if (live.has(node)) continue;
      view.dispose();
      this.#views.delete(node);
    }
    this.limit.hidden = rules.length < MAX_RULES;
  }

  #updateUsable() {
    this.usable = new Map(
      this.#columns.filter(({ key }) => this.#visible.includes(key)).map((column) => [column.key, column]),
    );
  }

  #noticeDropped(count) {
    const { t } = this;
    const message = this.usable.size === 0 ? t("conditionNoColumns") : count > 0 ? t("conditionDropped", { count }) : "";
    setText(this.notice, message);
  }

  #valueField(rule) {
    return rule.op === "in" ? "values" : "value";
  }

  #focusRow(index) {
    const rules = rulesOf(this.#root);
    this.#views.get(rules[Math.min(index, rules.length - 1)]).column.focus();
  }

  #clear() {
    this.#root = { join: "all", items: [blankRule()] };
    this.#noticeDropped(0);
    this.sync();
    this.#focusRow(0);
  }

  #submit() {
    const { condition, errors } = toCondition(this.#root, this.usable);
    for (const rule of rulesOf(this.#root)) {
      this.#views.get(rule).showError(errors.find((error) => error.rule === rule) ?? null);
    }
    if (errors.length === 0) {
      setText(this.notice, "");
      this.#apply(condition);
    } else {
      this.#views.get(errors[0].rule).focusField(errors[0].field);
    }
  }

  #leave() {
    this.close();
    this.#close();
  }

  #press(event) {
    if (isComposing(event) || event.defaultPrevented) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.#leave();
    } else if (event.key === "Enter" && event.target.matches("input")) {
      // 호스트가 form으로 감싸도 제출되지 않게 한다.
      event.preventDefault();
      if (!event.repeat) this.#submit();
    }
  }
}
