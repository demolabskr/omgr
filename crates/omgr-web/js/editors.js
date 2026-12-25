// 셀 안에 여는 편집기. 여는 때와 저장은 edit-layer.js가 정하고 여기서는 입력과 값만 다룬다.

import { h } from "./dom.js";
import { Drop } from "./drop.js";
import { inputText, readInput } from "./edit-values.js";
import { formulaEditor } from "./formula-input.js";

/** 후보를 찾기 전에 입력이 멈추기를 기다리는 시간(ms) */
const PAUSE = 200;
/** 한 번에 보이는 후보 수 */
const SHOWN = 100;
const NATIVE = { date: "date", datetime: "datetime-local", time: "time" };

let ids = 0;

/** 글자를 고르지 않고 끝에 커서를 둔다. */
function toEnd(input) {
  input.focus({ preventScroll: true });
  if (typeof input.setSelectionRange === "function" && ["text", undefined, "textarea"].includes(input.type)) input.setSelectionRange(input.value.length, input.value.length);
}

/** 한 줄 입력. 숫자는 위아래 화살표로 늘리고 줄일 수 있다. */
function textEditor({ editor, column, value, text, context }) {
  const first = inputText(editor, value, context);
  const { step } = editor;
  const input = h("input", { className: "omgr-editor-input", type: NATIVE[editor.kind] ?? "text", "aria-label": column.title, autocomplete: "off", spellcheck: "false" });
  if (["number", "currency", "percent"].includes(editor.kind)) input.inputMode = "decimal";
  // 바로 입력으로 열었으면 친 글자가 이 입력란에 이어서 들어간다.
  input.value = text ?? first;
  return {
    element: input,
    focus: () => toEnd(input),
    read() {
      if (input.validity.badInput) return { error: editor.kind === "time" ? "time" : "date" };
      return text === null && input.value === first ? { same: true } : readInput(editor, input.value, value, context);
    },
    raw: () => input.value,
    key(event) {
      if (!step || !["ArrowUp", "ArrowDown"].includes(event.key)) return false;
      const read = readInput(editor, input.value, value, context);
      if (read.error) return true;
      const unit = editor.kind === "percent" && editor.stored !== "number" ? step / 100 : step;
      const next = (read.value ?? 0) + (event.key === "ArrowUp" ? unit : -unit);
      input.value = inputText(editor, Number(next.toPrecision(15)), context);
      return true;
    },
  };
}

function areaEditor({ editor, column, value, text, context }) {
  const first = inputText(editor, value, context);
  const input = h("textarea", { className: "omgr-editor-input omgr-editor-area", rows: "4", "aria-label": column.title });
  input.value = text ?? first;
  // 브라우저가 줄바꿈을 한 가지로 맞춘 뒤의 글자와 견준다.
  const shown = input.value;
  return {
    element: input,
    multiline: true,
    focus: () => toEnd(input),
    read: () => (text === null && input.value === shown ? { same: true } : readInput(editor, input.value, value, context)),
    raw: () => input.value,
  };
}

function colorEditor({ editor, column, value, text, context }) {
  const first = inputText(editor, value, context);
  const input = h("input", { className: "omgr-editor-input", type: "text", "aria-label": column.title, autocomplete: "off", spellcheck: "false", maxlength: "7" });
  const picker = h("input", { className: "omgr-editor-color", type: "color", "aria-label": column.title });
  input.value = text ?? first;
  const match = () => { if (/^#[0-9a-f]{6}$/i.test(input.value)) picker.value = input.value; };
  match();
  input.addEventListener("input", match);
  picker.addEventListener("input", () => { input.value = picker.value; });
  return {
    element: h("span", { className: "omgr-editor-colors" }, picker, input),
    focus: () => toEnd(input),
    read: () => (text === null && input.value === first ? { same: true } : readInput(editor, input.value, value, context)),
    raw: () => input.value,
  };
}

/** 목록에서 고르는 편집기. 하나 고르기, 여러 개 고르기와 자동 완성이 함께 쓴다. */
function choiceEditor({ editor, column, value, text, t, parent, commit, failed }) {
  const many = editor.kind === "multiselect";
  const search = column.searchOptions && (editor.kind === "autocomplete" || !column.options) ? column.searchOptions : null;
  const picked = many ? (Array.isArray(value) ? value.map(String) : []) : null;
  const labels = new Map((column.options ?? []).map((option) => [option.value, option.label]));
  const labelOf = (item) => labels.get(String(item)) ?? String(item);
  const first = many ? "" : value === null || value === undefined ? "" : labelOf(value);
  const id = `omgr-choices-${(ids += 1)}`;
  const input = h("input", {
    className: "omgr-editor-input", type: "text", role: "combobox", "aria-label": column.title, "aria-expanded": "true", "aria-controls": id,
    "aria-autocomplete": "list", autocomplete: "off", spellcheck: "false",
  });
  input.value = text ?? first;
  const list = h("div", { className: "omgr-choices", id, role: "listbox", "aria-label": column.title, ...(many ? { "aria-multiselectable": "true" } : {}) });
  const note = h("p", { className: "omgr-choices-note", role: "status" });
  const drop = new Drop(input, "omgr-editor-choices");
  drop.element.append(list, note);
  // 목록을 눌러도 입력란의 초점이 옮겨 가지 않게 한다.
  drop.element.addEventListener("pointerdown", (event) => event.preventDefault());
  drop.element.addEventListener("mousedown", (event) => event.preventDefault());

  let shown = [];
  let active = -1;
  let typed = text !== null;
  /** 화살표나 마우스로 직접 골랐는지 */
  let moved = false;
  let changed = false;
  /** 여러 개를 고르는 칸은 비워 두고 지금 고른 것을 흐리게 보인다. */
  const hint = () => { if (many) input.placeholder = picked.map(labelOf).join(", "); };
  hint();
  let timer = null;
  let controller = null;

  const blank = !many && !column.rules?.required && editor.kind !== "autocomplete";

  const point = (index) => {
    active = index;
    [...list.children].forEach((element, at) => element.classList.toggle("omgr-active", at === index));
    const element = list.children[index];
    if (element) {
      input.setAttribute("aria-activedescendant", element.id);
      element.scrollIntoView({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  };

  const toggle = (option) => {
    changed = true;
    const at = picked.indexOf(option.value);
    if (at < 0) picked.push(option.value);
    else picked.splice(at, 1);
    hint();
    [...list.children].forEach((element, index) => element.setAttribute("aria-selected", String(picked.includes(shown[index].value))));
  };

  const choose = (index) => {
    if (!shown[index]) return;
    point(index);
    if (many) toggle(shown[index]);
    else {
      moved = true;
      commit();
    }
  };

  const draw = (options, message = "") => {
    shown = options.slice(0, SHOWN);
    const current = many ? null : value === null || value === undefined ? "" : String(value);
    list.replaceChildren(...shown.map((option, index) => h("div", {
      className: "omgr-choice", role: "option", id: `${id}-${index}`, "aria-selected": String(many ? picked.includes(option.value) : option.value === current),
      text: option.label === "" ? t("choiceBlank") : option.label, on: { click: () => choose(index) },
    })));
    note.textContent = message || (options.length > SHOWN ? t("choiceMore", { count: SHOWN }) : shown.length === 0 ? t("choiceNone") : "");
    note.hidden = note.textContent === "";
    const at = shown.findIndex((option) => option.value === current);
    point(typed ? (shown.length > 0 && !editor.free ? 0 : -1) : at);
    drop.show(parent);
  };

  const look = () => {
    const word = typed ? input.value.trim() : "";
    if (!search) {
      const low = word.toLowerCase();
      const found = (column.options ?? []).filter((option) => option.label.toLowerCase().includes(low));
      draw([...(blank && word === "" ? [{ value: "", label: "" }] : []), ...found]);
      return;
    }
    clearTimeout(timer);
    controller?.abort();
    // 앞서 찾은 후보가 남아 있어도 Enter로 골라지지 않게 한다.
    point(-1);
    controller = new AbortController();
    const { signal } = controller;
    timer = setTimeout(async () => {
      try {
        const options = await search(word, { signal });
        if (signal.aborted) return;
        for (const option of options) labels.set(option.value, option.label);
        draw(options);
      } catch (error) {
        if (signal.aborted) return;
        failed(error);
        draw([], t("choiceFailed"));
      }
    }, word === "" ? 0 : PAUSE);
  };

  input.addEventListener("input", () => {
    typed = true;
    moved = false;
    look();
  });

  return {
    element: input,
    focus() {
      toEnd(input);
      if (text === null) input.select();
      look();
    },
    read() {
      if (many) return changed ? { value: [...picked] } : { same: true };
      if (moved && shown[active]) return { value: shown[active].value === "" ? null : shown[active].value };
      const word = input.value.trim();
      if (!typed || word === first) return { same: true };
      if (word === "") return { value: null };
      const exact = [...shown, ...(column.options ?? [])].find((option) => option.label === word || option.value === word);
      if (exact) return { value: exact.value };
      return editor.free ? { value: word } : { error: "choice" };
    },
    raw: () => input.value,
    key(event) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (shown.length === 0) return true;
        const last = shown.length - 1;
        point(event.key === "ArrowDown" ? (active >= last ? 0 : active + 1) : active <= 0 ? last : active - 1);
        moved = !many;
        return true;
      }
      if (event.key === " " && many && input.value.trim() === "") {
        if (active >= 0) choose(active);
        return true;
      }
      if (event.key === "Enter" && !many && active >= 0 && typed) moved = true;
      if (event.key === "Enter" && many && typed && active >= 0 && input.value.trim() !== "") {
        // 찾은 것을 고르고 계속 고른다. 한 번 더 누르면 확정한다.
        choose(active);
        input.value = "";
        typed = false;
        look();
        return true;
      }
      return false;
    },
    contains: (node) => drop.element.contains(node),
    close() {
      clearTimeout(timer);
      controller?.abort();
      drop.close();
    },
  };
}

function customEditor({ editor, column, value, row, text, commit, cancel }) {
  const element = h("div", { className: "omgr-editor-custom" });
  const first = JSON.stringify(value);
  // 편집기가 받은 배열을 그 자리에서 고쳐도 표의 값은 그대로다.
  const made = editor.open({ value: structuredClone(value), row: structuredClone(row), column: column.key, text, element, commit, cancel });
  return {
    element,
    focus: () => (made?.focus ? made.focus() : element.querySelector("input, select, textarea, button")?.focus({ preventScroll: true })),
    read() {
      const given = made?.value();
      const answer = editor.parse ? editor.parse(given) : given;
      return answer === undefined || JSON.stringify(answer) === first ? { same: true } : { value: answer };
    },
    raw: () => "",
    close: () => made?.close?.(),
  };
}

/** `text`는 바로 입력으로 시작했을 때의 처음 글자다. F2나 더블클릭이면 null이다. */
export function createEditor(given) {
  switch (given.editor.kind) {
    case "textarea": return areaEditor(given);
    case "color": return colorEditor(given);
    case "select":
    case "multiselect":
    case "autocomplete": return choiceEditor(given);
    case "custom": return customEditor(given);
    default: {
      if (!given.formula) return textEditor(given);
      // 식이 있던 셀은 값을 새로 적은 것으로 보아야 결과와 같은 값을 적어도 식이 지워진다.
      const { first } = given.formula;
      return formulaEditor(given, textEditor(first === null ? given : { ...given, text: given.text ?? first }));
    }
  }
}
