// 식을 적는 칸. 글자의 강조, 가리키는 셀의 표시, 추천, 인수 안내와 미리보기, 셀을 눌러 참조를 넣는 일을 맡는다.
// 셀 안의 칸과 수식 입력줄의 칸이 한 식을 함께 고친다.

import { h } from "./dom.js";
import { Drop } from "./drop.js";

/** 가리키는 대상을 구분하는 색의 수 */
export const REFERENCE_COLORS = 6;
/** 한 번에 추천하는 수 */
const SHOWN = 8;
/** 미리 계산하기 전에 입력이 멈추기를 기다리는 시간(ms) */
const PAUSE = 120;
/** 다 적지 않아서 생기는 문제. 적는 동안에는 꾸짖지 않는다. */
const UNFINISHED = new Set(["empty", "missingValue", "unclosedParenthesis", "unclosedQuote", "argumentCount"]);
const ARROWS = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };

let ids = 0;

const isFormula = (text) => text.trimStart().startsWith("=");

/** `A1`, `$A$1`, `A$1`, `$A1`의 순서로 바꾼다. 열이나 행만 있는 끝은 켜고 끈다. */
export function turnFixed(reference) {
  return reference.split(":").map((end) => {
    const found = /^(\$?)([A-Za-z]+)(\$?)(\d*)$/.exec(end);
    if (!found) return end;
    const [, column, letters, row, number] = found;
    if (number === "") return `${column ? "" : "$"}${letters}`;
    if (!column && !row) return `$${letters}$${number}`;
    if (column && row) return `${letters}$${number}`;
    return row ? `$${letters}${number}` : `${letters}${number}`;
  }).join(":");
}

/** 식을 읽지 못한 까닭 */
export const problemText = (t, { kind, detail }) => t(t.optional(`formulaProblem.${kind}`) === "" ? "formulaProblem.unexpected" : `formulaProblem.${kind}`, detail ?? {});

/** 함수마다 보일 예시. 주소로 적어 언어와 열의 제목에 기대지 않는다. */
const EXAMPLES = {
  SUM: "SUM(A1:A5)", AVERAGE: "AVERAGE(A1:A5)", COUNT: "COUNT(A1:A5)", MAX: "MAX(A1:A5)", MIN: "MIN(A1:A5)",
  IF: "IF(A1>=10,B1,0)", ROUND: "ROUND(A1/3,2)", ABS: "ABS(A1-B1)",
  SUMIF: 'SUMIF(A1:A5,">=3",B1:B5)', COUNTIF: 'COUNTIF(A1:A5,">=3")', AVERAGEIF: 'AVERAGEIF(A1:A5,">=3",B1:B5)',
  AND: "AND(A1>0,B1>0)", OR: "OR(A1>0,B1>0)", NOT: "NOT(A1>0)",
  IFERROR: "IFERROR(A1/B1,0)", ISERROR: "ISERROR(A1/B1)", ISBLANK: "ISBLANK(A1)",
};

/** 강조한 글자를 뒤에 깐 한 줄 입력 */
export class FormulaField {
  constructor(input, className = "") {
    this.input = input;
    this.ink = h("span", { className: "omgr-formula-ink", "aria-hidden": "true" });
    this.element = h("span", { className: `omgr-formula-field ${className}`.trim() }, this.ink, input);
    input.addEventListener("scroll", () => this.#follow());
  }

  #follow() {
    this.ink.scrollLeft = this.input.scrollLeft;
  }

  /** `pieces`는 `[글자, 종류, 색]`의 목록이다. null이면 강조하지 않는다. */
  paint(pieces) {
    this.element.toggleAttribute("data-formula", pieces !== null);
    this.ink.replaceChildren(...(pieces ?? []).map(([text, kind, color]) => (kind === null ? document.createTextNode(text) : h("span", { "data-kind": kind, ...(color === null ? {} : { "data-ref": String(color) }), text }))));
    this.#follow();
  }
}

class FormulaSession {
  #given;
  #view;
  #own;
  #bar = null;
  #active;
  #data = null;
  #drawn = [];
  #painted = new Set();
  /** 셀을 눌러 넣은 참조의 자리 */
  #pointing = null;
  #drop = null;
  #list = [];
  #at = 0;
  #moved = false;
  /** 추천을 닫은 낱말 */
  #dismissed = null;
  #timer = null;
  #result = null;
  /** 확정하려다 읽지 못한 곳 */
  #wrong = null;
  #id = `omgr-formula-${(ids += 1)}`;
  #off = new AbortController();

  constructor(given, input) {
    this.#given = given;
    this.#view = given.view;
    this.#own = new FormulaField(input);
    this.#active = this.#own;
    this.#listen(this.#own);
    this.refresh();
  }

  get element() {
    return this.#own.element;
  }

  get text() {
    return this.#own.input.value;
  }

  get isFormula() {
    return this.#given.writable && this.#view.formulas.ready && isFormula(this.text);
  }

  #listen(field) {
    const { signal } = this.#off;
    const { input } = field;
    input.addEventListener("input", () => {
      this.#active = field;
      this.#pointing = null;
      this.#dismissed = null;
      this.#wrong = null;
      this.#spread();
      this.refresh();
    }, { signal });
    input.addEventListener("focus", () => {
      if (this.#active === field) return;
      this.#active = field;
      this.#closeDrop();
      this.refresh();
    }, { signal });
    for (const type of ["keyup", "click"]) {
      input.addEventListener(type, (event) => {
        if (type === "keyup" && !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        if (!this.#pointing) this.refresh();
      }, { signal });
    }
  }

  /** 수식 입력줄이 같은 식을 함께 보인다. */
  join(field) {
    if (this.#bar === field) return;
    this.#bar = field;
    this.#listen(field);
    field.input.value = this.text;
    if (this.#given.bar) this.#active = field;
    this.refresh();
  }

  #spread() {
    const { value } = this.#active.input;
    for (const field of this.#fields) if (field !== this.#active && field.input.value !== value) field.input.value = value;
  }

  get #fields() {
    return this.#bar ? [this.#own, this.#bar] : [this.#own];
  }

  /** 입력줄에서 시작했으면 그 칸에 초점을 둔다. */
  focus() {
    if (!this.#given.bar || !this.#bar) return false;
    this.#bar.input.focus({ preventScroll: true });
    return true;
  }

  contains(node) {
    return Boolean(this.#bar?.element.contains(node) || this.#drop?.element.contains(node));
  }

  // ── 표시 ─────────────────────────────────────────────────────

  refresh() {
    if (!this.isFormula) {
      this.#data = null;
      for (const field of this.#fields) field.paint(null);
      this.#outline();
      this.#closeDrop();
      return;
    }
    const { input } = this.#active;
    this.#look(input.selectionStart ?? input.value.length);
    const pieces = this.#pieces();
    for (const field of this.#fields) field.paint(pieces);
    this.#outline();
    this.#suggest();
    this.#result = null;
    this.#drawDrop();
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#calculate(), PAUSE);
  }

  #look(caret) {
    this.#drawn = [...this.#view.rows.drawn()].map(([, info]) => info).filter(({ key }) => key !== undefined);
    this.#data = this.#view.formulas.inspect(this.text, caret, this.#given.key, this.#drawn.map(({ key }) => key));
  }

  #pieces() {
    const { text } = this;
    const { tokens, marks } = this.#data;
    const pieces = [];
    let done = 0;
    for (const [kind, from, to] of tokens) {
      if (from > done) pieces.push([text.slice(done, from), null, null]);
      const mark = marks.find((item) => item.from <= from && to <= item.to);
      const wrong = this.#wrong && from < this.#wrong.to && this.#wrong.from < to;
      pieces.push([text.slice(from, to), wrong ? "wrong" : kind, mark ? mark.color % REFERENCE_COLORS : null]);
      done = to;
    }
    if (done < text.length) pieces.push([text.slice(done), null, null]);
    return pieces;
  }

  /** 새로 그린 셀이 있으면 표시를 다시 입힌다. */
  decorate() {
    if (!this.#data || !this.isFormula) return;
    const now = [...this.#view.rows.drawn()].map(([, info]) => info).filter(({ key }) => key !== undefined);
    if (now.length === this.#drawn.length && now.every((info, at) => info.element === this.#drawn[at].element)) return;
    const { input } = this.#active;
    this.#look(input.selectionStart ?? input.value.length);
    this.#outline();
  }

  /** 식이 가리키는 셀을 식의 글자와 같은 색으로 두른다. */
  #outline() {
    for (const cell of this.#painted) {
      delete cell.dataset.ref;
      delete cell.dataset.refEdge;
    }
    this.#painted.clear();
    for (const { color, columns, rows } of this.#data?.marks ?? []) {
      for (const at of rows) {
        const places = columns.map((name) => this.#drawn[at]?.names?.indexOf(name) ?? -1).filter((place) => place >= 0);
        for (const column of places) {
          const cell = this.#drawn[at]?.cells[column];
          if (!cell || cell === this.#given.cell || cell.dataset.ref !== undefined) continue;
          cell.dataset.ref = String(color % REFERENCE_COLORS);
          cell.dataset.refEdge = [rows.includes(at - 1) ? "" : "t", places.includes(column + 1) ? "" : "r", rows.includes(at + 1) ? "" : "b", places.includes(column - 1) ? "" : "l"].join("");
          this.#painted.add(cell);
        }
      }
    }
  }

  // ── 추천과 안내 ───────────────────────────────────────────────

  #suggest() {
    const { word } = this.#data;
    const { value, selectionStart } = this.#active.input;
    this.#list = [];
    this.#at = 0;
    this.#moved = false;
    if (!word || word.to !== selectionStart || word.text === this.#dismissed || value[word.to] === "(" || this.#pointing) return;
    const { view } = this.#given;
    const { t, formulas, columns, columnsByKey, access } = view;
    const low = word.text.replace(/^[[@]/, "").toLowerCase();
    const plain = !/^[[@]/.test(word.text);
    if (low === "" && plain) return;
    const functions = plain ? formulas.functions.filter(({ name }) => name.toLowerCase().startsWith(low)) : [];
    const linked = word.text.startsWith("[") ? [] : formulas.linkedColumns.filter(([sheet, title]) => `${sheet}!${title}`.toLowerCase().includes(low));
    const names = word.text.startsWith("[") ? [] : formulas.names.filter((name) => name.toLowerCase().includes(low));
    const titled = word.text.startsWith("@") ? [] : columns.visible.map((key) => columnsByKey.get(key)).filter(({ key, title }) => !access.masked(null, key) && title.toLowerCase().includes(low));
    const titleOf = ({ key, title }) => ([...columnsByKey.values()].filter((other) => other.title === title).length > 1 || title.trim() === "" ? key : title);
    this.#list = [
      ...functions.map(({ name }) => ({ label: name, note: t(`formulaFunction.${name}`), text: `${name}(` })),
      ...linked.map(([sheet, title]) => ({ label: `${sheet}![${title}]`, note: t("formulaLinked"), text: `${sheet}![${title.replaceAll("]", "]]")}]` })),
      ...names.map((name) => ({ label: `@${name}`, note: t("formulaName"), text: `@${name}` })),
      ...titled.map((column) => ({ label: `[${titleOf(column)}]`, note: t("formulaColumn"), text: `[${titleOf(column).replaceAll("]", "]]")}]` })),
    ].filter(({ text }) => text !== word.text).slice(0, SHOWN);
  }

  #accept(at) {
    const item = this.#list[at];
    if (!item) return;
    const { from, to } = this.#data.word;
    this.#write(from, to, item.text);
    this.#pointing = null;
    // 방금 고른 낱말을 다시 추천하지 않는다.
    this.#dismissed = item.text;
    this.refresh();
  }

  #write(from, to, text) {
    const { input } = this.#active;
    input.value = input.value.slice(0, from) + text + input.value.slice(to);
    input.setSelectionRange(from + text.length, from + text.length);
    input.focus({ preventScroll: true });
    this.#spread();
  }

  /** 지금 적는 함수의 인수 안내 */
  #help() {
    const { t, formulas } = this.#view;
    const { call } = this.#data;
    const found = call && formulas.functions.find(({ name }) => name === call.name.toUpperCase());
    if (!found) return null;
    const last = found.parameters.length - 1;
    const now = Math.min(call.argument, last);
    const parts = found.parameters.flatMap(({ name, optional, repeats }, at) => {
      const label = `${t(`formulaParameter.${name}`)}${repeats ? "…" : ""}`;
      return [at > 0 ? ", " : "", h(at === now ? "strong" : "span", { text: optional ? `[${label}]` : label })];
    });
    return h("p", { className: "omgr-formula-help" }, `${found.name}(`, ...parts, ")", h("span", { className: "omgr-formula-note", text: t("formulaExample", { about: t(`formulaFunction.${found.name}`), example: `=${EXAMPLES[found.name]}` }) }));
  }

  #calculate() {
    if (!this.#data || !this.isFormula) return;
    const { view, key, column, row } = this.#given;
    const { problem } = this.#data;
    const { t, formulas } = view;
    if (problem) {
      this.#result = UNFINISHED.has(problem.kind) ? null : { text: problemText(t, problem), wrong: true };
    } else {
      const made = formulas.preview(this.text.trim(), { key, column: column.key });
      if (made?.error) {
        const { title, help } = formulas.errorText(made.error);
        this.#result = { text: `${made.error} ${title}${help ? `. ${help}` : ""}`, wrong: true };
      } else this.#result = made && { text: t("formulaResult", { value: view.valueText(column, made.value, row) || t("editBlank") }), wrong: false };
    }
    this.#drawDrop();
  }

  #drawDrop() {
    const { t } = this.#view;
    const list = this.#list.length === 0 ? null : h("div", { className: "omgr-choices", role: "listbox", id: this.#id, "aria-label": t("formulaSuggestions") }, ...this.#list.map(({ label, note }, at) => h("div", {
      className: `omgr-choice omgr-formula-choice${at === this.#at ? " omgr-active" : ""}`, role: "option", id: `${this.#id}-${at}`, "aria-selected": String(at === this.#at), on: { click: () => this.#accept(at) },
    }, h("b", { text: label }), h("span", { className: "omgr-formula-note", text: note }))));
    const help = this.#help();
    const blank = this.text.trim() === "=";
    const parts = [list, help, blank ? h("p", { className: "omgr-formula-note", text: t("formulaHint") }) : null, this.#result && h("p", { className: "omgr-formula-result", role: "status", "data-state": this.#result.wrong ? "wrong" : "ready", text: this.#result.text })].filter(Boolean);
    for (const { input } of this.#fields) {
      const open = list !== null && input === this.#active.input;
      if (open) {
        input.setAttribute("role", "combobox");
        input.setAttribute("aria-autocomplete", "list");
        input.setAttribute("aria-expanded", "true");
        input.setAttribute("aria-controls", this.#id);
        input.setAttribute("aria-activedescendant", `${this.#id}-${this.#at}`);
      } else for (const name of ["role", "aria-autocomplete", "aria-expanded", "aria-controls", "aria-activedescendant"]) input.removeAttribute(name);
    }
    if (parts.length === 0) {
      this.#closeDrop();
      return;
    }
    if (!this.#drop) {
      this.#drop = new Drop(this.#active.element, "omgr-formula-drop");
      for (const type of ["pointerdown", "mousedown"]) this.#drop.element.addEventListener(type, (event) => event.preventDefault());
    }
    this.#drop.element.replaceChildren(...parts);
    this.#drop.show(this.#active.element);
  }

  #closeDrop() {
    this.#drop?.close();
    this.#drop = null;
  }

  // ── 키 ───────────────────────────────────────────────────────

  /** 편집기의 다른 키보다 먼저 본다. 썼으면 true다. */
  first(event) {
    if (!this.#data || !this.isFormula) return false;
    const { key } = event;
    const held = event.ctrlKey || event.metaKey || event.altKey;
    if (this.#list.length > 0 && !held) {
      if (key === "ArrowDown" || key === "ArrowUp") {
        const last = this.#list.length - 1;
        this.#at = key === "ArrowDown" ? (this.#at >= last ? 0 : this.#at + 1) : this.#at <= 0 ? last : this.#at - 1;
        this.#moved = true;
        this.#drawDrop();
        return true;
      }
      if ((key === "Tab" && !event.shiftKey) || (key === "Enter" && this.#moved)) {
        this.#accept(this.#at);
        return true;
      }
      if (key === "Escape") {
        this.#dismissed = this.#data.word?.text ?? null;
        this.#list = [];
        this.#drawDrop();
        return true;
      }
    }
    if (key === "F4" && !held) return this.#turn();
    if (ARROWS[key] && !held) {
      const [down, ahead] = ARROWS[key];
      return this.#step([down, this.#view.rtl ? -ahead : ahead], event.shiftKey);
    }
    return false;
  }

  /** 커서가 있는 참조의 고정을 바꾼다. */
  #turn() {
    const caret = this.#active.input.selectionStart;
    const mark = this.#data.marks.find(({ from, to }) => from <= caret && caret <= to);
    if (!mark) return true;
    const before = this.text.slice(mark.from, mark.to);
    const after = turnFixed(before);
    if (after === before) return true;
    this.#write(mark.from, mark.to, after);
    if (this.#pointing) this.#pointing.to = mark.from + after.length;
    this.refresh();
    return true;
  }

  // ── 셀을 가리켜 참조 넣기 ──────────────────────────────────────

  /** 셀에서 누른 것을 참조로 썼으면 true다. */
  pick(event) {
    const { view, cell: own } = this.#given;
    if (!this.#data || !this.isFormula || own.contains(event.target)) return false;
    const cell = event.target.closest?.("td");
    const at = cell && view.cells.locate(cell);
    if (!at || !(this.#pointing || this.#data.open)) return false;
    // 입력란의 초점과 커서를 그대로 둔다.
    event.preventDefault();
    if (!this.#point(event.shiftKey && this.#pointing ? this.#pointing.start : at, at)) return true;
    view.cells.track(event, at, { over: (to) => this.#point(this.#pointing.start, to), done: () => {}, stopped: () => {} });
    return true;
  }

  /** 글자를 바로 쳐서 시작했으면 화살표로도 셀을 가리킨다. */
  #step([down, across], extend) {
    const { view, key, column, typed } = this.#given;
    const { input } = this.#active;
    if (!this.#pointing && !(typed && this.#data.open && input.selectionStart === input.value.length)) return false;
    const { rows, columns: { visible } } = view;
    const from = this.#pointing?.end ?? { row: rows.locate(key), column: visible.indexOf(column.key) };
    const to = { row: Math.min(Math.max(from.row + down, 0), rows.count - 1), column: Math.min(Math.max(from.column + across, 0), visible.length - 1) };
    this.#point(extend && this.#pointing ? this.#pointing.start : to, to);
    rows.cell(to.row, to.column)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    return true;
  }

  #addressOf({ row, column }) {
    const { rows, columns: { visible }, formulas } = this.#view;
    const key = rows.keyAt(row);
    return key === undefined ? null : formulas.address(key, visible[column]);
  }

  #point(start, end) {
    const { input } = this.#active;
    const [top, bottom] = [Math.min(start.row, end.row), Math.max(start.row, end.row)];
    const [left, right] = [Math.min(start.column, end.column), Math.max(start.column, end.column)];
    const single = top === bottom && left === right;
    const [one, other] = [this.#addressOf({ row: top, column: left }), this.#addressOf({ row: bottom, column: right })];
    if (one === null || other === null) {
      this.#view.say(this.#view.t("formulaNoAddress"));
      return false;
    }
    const from = this.#pointing?.from ?? input.selectionStart;
    const to = this.#pointing?.to ?? input.selectionEnd;
    const text = single ? one : `${one}:${other}`;
    this.#pointing = { from, to: from + text.length, start, end };
    this.#write(from, to, text);
    this.refresh();
    return true;
  }

  /** 읽지 못한 곳에 밑줄을 긋고 고칠 자리로 커서를 옮긴다. */
  show({ kind, from, to }) {
    const { input } = this.#active;
    this.#wrong = { from, to };
    this.refresh();
    input.focus({ preventScroll: true });
    // 닫는 괄호나 따옴표는 끝에 이어서 적는다.
    if (kind.startsWith("unclosed")) input.setSelectionRange(input.value.length, input.value.length);
    else input.setSelectionRange(from, Math.max(to, from));
  }

  close() {
    clearTimeout(this.#timer);
    this.#off.abort();
    this.#data = null;
    this.#outline();
    this.#closeDrop();
    this.#bar?.paint(null);
  }
}

/** 식을 받는 편집기. `base`는 같은 칸에 값을 적는 보통 편집기다. */
export function formulaEditor(given, base) {
  const { formula, text, t, value, editor, column, row } = given;
  const { view, key, writable, first } = formula;
  const input = base.element;
  // 등호로 시작하는 보통 글자는 식과 구분되게 작은따옴표를 앞에 보인다.
  const quoted = writable && text === null && first === null && typeof value === "string" && isFormula(value);
  if (quoted) input.value = `'${value}`;
  const start = input.value;
  const session = new FormulaSession({ ...formula, column, row }, input);
  let wrong = null;
  return {
    ...base,
    element: session.element,
    session,
    focus() {
      if (!session.focus()) base.focus();
    },
    read() {
      wrong = null;
      const now = input.value;
      if (text === null && now === start) return { same: true };
      if (writable && isFormula(now)) {
        const made = view.formulas.read(now.trim(), key);
        if (made.problem) {
          wrong = made.problem;
          return { error: "formula", message: problemText(t, made.problem) };
        }
        return { formula: { text: made.text, refs: made.refs } };
      }
      if (writable && editor.kind === "text" && /^'\s*=/.test(now)) return { value: now.slice(1) };
      return base.read();
    },
    /** 잘못된 자리를 고르고 보인다. */
    complained: () => { if (wrong) session.show(wrong); },
    first: (event) => session.first(event),
    pick: (event) => session.pick(event),
    decorate: () => session.decorate(),
    contains: (node) => session.contains(node),
    close: () => session.close(),
  };
}
