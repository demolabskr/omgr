// 수식 입력줄. 현재 셀의 주소와 식을 보이고, 고치면 셀 안의 편집기와 같은 식을 함께 고친다.

import { button, h, setText } from "./dom.js";
import { inputText } from "./edit-values.js";
import { FormulaField } from "./formula-input.js";

const WRITABLE = ["text", "number", "currency", "percent"];

/** 수동 계산에서 다시 계산할 셀이 남았음을 알리는 줄 */
export class LateBar {
  #view;
  #text = h("p", { className: "omgr-edit-text", role: "status" });

  constructor(view) {
    const { t } = view;
    this.#view = view;
    const run = button(t("command.recalculate"), () => {
      view.commands.run("recalculate");
      // 줄이 사라지면서 초점을 잃지 않게 한다.
      if (this.element.hidden) view.cells.refocus();
    });
    run.dataset.focus = "late-bar";
    this.element = h("div", { className: "omgr-late-bar", role: "group", "aria-label": t("command.recalculate"), hidden: "" }, this.#text, run);
  }

  render() {
    const { formulas, snapshot, t } = this.#view;
    const count = snapshot?.status === "denied" ? 0 : formulas.lateCount;
    this.element.hidden = count === 0;
    if (count > 0) setText(this.#text, t("formulaLateCount", { count }));
  }
}

export class FormulaBar {
  #view;
  #place;
  #field;
  #note;

  constructor(view) {
    const { t } = view;
    this.#view = view;
    this.#place = h("output", { className: "omgr-formula-place", "aria-label": t("formulaPlace") });
    this.#field = new FormulaField(h("input", { className: "omgr-formula-text", type: "text", "aria-label": t("formulaBar"), autocomplete: "off", spellcheck: "false" }), "omgr-formula-line");
    this.#note = h("p", { className: "omgr-formula-status", role: "status" });
    const { input } = this.#field;
    input.addEventListener("focus", () => this.#open());
    input.addEventListener("keydown", (event) => this.#onKey(event));
    input.addEventListener("focusout", (event) => view.edits?.onLeave(event));
    this.element = h("div", { className: "omgr-formula-bar", role: "group", "aria-label": t("formulaBar") },
      this.#place, h("span", { className: "omgr-formula-fx", "aria-hidden": "true", text: "ƒx" }), this.#field.element, this.#note);
  }

  dispose() {
    this.element.remove();
  }

  #open() {
    const { cells, edits } = this.#view;
    const { input } = this.#field;
    if (!edits || edits.session || input.readOnly) return;
    const { key, column } = cells.place;
    const [from, to] = [input.selectionStart, input.selectionEnd];
    if (edits.open(key, column, { bar: true })) input.setSelectionRange(from, to);
  }

  #onKey(event) {
    const { cells, edits } = this.#view;
    if (edits?.session) edits.onEditorKey(event);
    else if (["Escape", "Enter"].includes(event.key)) {
      event.preventDefault();
      cells.refocus();
    }
  }

  render() {
    const { cells, columns, edits, formulas, rows, snapshot, t, options } = this.#view;
    const { input } = this.#field;
    this.element.hidden = snapshot?.status === "denied";
    if (edits?.session) {
      edits.session.join(this.#field);
      setText(this.#note, "");
      return;
    }
    const { key, column: name } = cells.place;
    const column = this.#view.columnOf(key, name);
    const known = key !== null && column !== undefined && formulas.ready && columns.visible.includes(name);
    setText(this.#place, known ? [formulas.address(key, name) ?? t("editKind.new"), column.title].join(" · ") : "");
    this.#field.paint(null);
    let text = "";
    let editable = false;
    if (known) {
      const stored = rows.rowOf(key);
      const row = edits?.shown(key, stored) ?? stored ?? {};
      editable = Boolean(edits?.mayEdit(key, name) && WRITABLE.includes(column.editor.kind));
      const written = formulas.textOf(key, name);
      if (written !== null) text = written;
      else if (formulas.isResult(key, name) && !formulas.mayView(key, name)) text = t("formulaHidden");
      else if (editable) text = edits.rawText(key, name) ?? inputText(column.editor, row[name] ?? null, { locale: options.region?.number ?? options.locale });
      else text = this.#view.valueText(column, row[name], row);
      const note = formulas.isResult(key, name) ? formulas.noteOf(key, name) : null;
      const late = formulas.isLateAt(key, name);
      const { title = "", help = "" } = note?.error ? formulas.errorText(note.error) : {};
      setText(this.#note, note?.error ? `${note.error} ${title}${help ? `. ${help}` : ""}` : late ? t(formulas.manual ? "formulaLate" : "formulaServer") : note?.rough ? t("formulaRough") : "");
      this.#note.dataset.state = note?.error ? "wrong" : "note";
    } else setText(this.#note, "");
    if (input.value !== text) input.value = text;
    input.title = text;
    input.readOnly = !editable;
    input.disabled = !known;
  }
}
