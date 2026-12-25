// 저장하지 않은 변경의 목록과 충돌을 푸는 화면, 되돌릴 수 없는 일을 묻는 창

import { openDialog } from "./dialog.js";
import { button, changeTable, h } from "./dom.js";

/** 사용자가 `yes`를 누르면 true로 이행한다. */
export function confirmDialog(view, { title, text, yes, danger = false }) {
  return new Promise((resolve) => {
    let answer = false;
    const agree = button(yes, () => { answer = true; close(); }, `omgr-button ${danger ? "omgr-danger" : "omgr-primary"}`);
    const stay = button(view.t("editBack"), () => close());
    const content = h("div", { className: "omgr-confirm" }, h("p", { text }), h("div", { className: "omgr-reason-actions" }, agree, stay));
    const { close } = openDialog(view, { label: title, content, closed: () => resolve(answer) });
    // 실수로 Enter를 눌러 지우지 않게 한다.
    stay.focus();
  });
}

export class ChangesDialog {
  #view;
  #edits;
  #close = null;
  #body = null;
  #only = null;

  constructor(view, edits) {
    this.#view = view;
    this.#edits = edits;
  }

  get isOpen() {
    return this.#close !== null;
  }

  /** `only`가 "conflict"면 충돌한 행만 보인다. */
  open(only = null) {
    if (this.isOpen || this.#rows(only).length === 0) return;
    this.#only = only;
    this.#body = h("div", { className: "omgr-changes" });
    this.#draw();
    ({ close: this.#close } = openDialog(this.#view, {
      label: this.#view.t(only === "conflict" ? "editConflictTitle" : "editListTitle"), content: this.#body, closed: () => { this.#close = null; this.#body = null; },
    }));
  }

  close() {
    this.#close?.();
  }

  refresh() {
    if (!this.isOpen) return;
    if (this.#rows(this.#only).length === 0) {
      this.close();
      return;
    }
    const active = this.#view.host.getRootNode().activeElement;
    const inside = this.#body.contains(active);
    const name = active?.dataset?.focus;
    this.#draw();
    if (!inside) return;
    const again = [...this.#body.querySelectorAll("[data-focus]")].find((element) => element.dataset.focus === name);
    (again ?? this.#body.querySelector("button"))?.focus();
  }

  #rows(only) {
    return this.#edits.rows.filter(({ state }) => only === null || state === only);
  }

  #draw() {
    this.#body.replaceChildren(...this.#rows(this.#only).map((row) => this.#row(row)));
  }

  #action(name, id, run, className = "omgr-button") {
    const element = button(this.#view.t(name), run, className);
    element.dataset.focus = `${name}:${id}`;
    return element;
  }

  /** 행을 알아볼 이름. 화면의 첫 열을 쓴다. */
  #title(row, base) {
    if (row.kind === "new") return this.#view.t("editKind.new");
    const [first] = this.#view.columns.visible;
    const column = this.#view.columnsByKey.get(first);
    return (base && column && this.#view.valueText(column, base[first], base)) || row.key;
  }

  #row(row) {
    const { t } = this.#view;
    const { key, kind, state, gone, error, code } = row;
    const edits = this.#edits;
    const base = edits.baseOf(key);
    const conflict = state === "conflict";
    const shown = kind === "deleted" ? [] : this.#listed(row).filter(([name, cell]) => this.#view.columnsByKey.has(name) && !(kind === "new" && cell.value === null && !cell.error && !cell.formula));
    const head = h("div", { className: "omgr-change-head" },
      h("strong", { text: this.#title(row, base) }),
      h("span", { className: "omgr-change-state", "data-state": state, text: [kind === "new" ? null : t(`editKind.${kind}`), state === "idle" ? null : t(`editState.${state}`)].filter(Boolean).join(" · ") }));
    const problems = [gone ? t("editGone") : null, conflict && kind === "deleted" ? t("editDeleteConflict") : null, error, code && !conflict && state === "failed" ? this.#view.t.error(code) : null].filter(Boolean);
    const parts = [head, ...problems.map((text) => h("p", { className: "omgr-change-problem", text }))];
    if (shown.length > 0) parts.push(this.#table(row, base, shown, conflict));
    const actions = [];
    if (gone) actions.push(this.#action("editCopyMine", key, () => this.#copy(shown)), this.#action("editDropMine", key, () => edits.resolve(key, null, false)));
    else if (conflict && kind === "deleted") actions.push(this.#action("editDeleteAnyway", key, () => edits.resolve(key, null, true)), this.#action("command.restoreRows", key, () => edits.resolve(key, null, false)));
    else if (!conflict && kind === "deleted" && state !== "saving") actions.push(this.#action("command.restoreRows", key, () => edits.restoreRows([key])));
    else if (!conflict && !["saving", "waiting"].includes(state)) actions.push(this.#action("editDropRow", key, () => edits.discard({ key })));
    if (actions.length > 0) parts.push(h("div", { className: "omgr-change-actions" }, ...actions));
    return h("section", { className: "omgr-change", "data-key": key }, ...parts);
  }

  /** 바뀐 셀의 목록. 식은 저장하는 칸 대신 그 식이 든 셀로 보인다. */
  #listed(row) {
    const { formulas } = this.#view;
    const list = new Map(Object.entries(row.cells));
    for (const change of formulas?.changesOf(row) ?? []) {
      const { column, before, now, cell } = change;
      const text = (entry) => formulas.shownText(row.key, column, entry);
      const theirs = cell.current === undefined ? undefined : formulas.entryIn(cell.current, column);
      const own = list.get(column);
      list.set(column, { ...cell, ...(now || !own ? {} : own), formula: { field: formulas.field, before: text(before), now: text(now), current: text(theirs) } });
    }
    return [...list];
  }

  #table(row, base, shown, conflict) {
    const { t, columnsByKey } = this.#view;
    const names = ["editColumn", ...(row.kind === "new" ? [] : ["editWas"]), ...(conflict ? ["editNow"] : []), "editMine"];
    const lines = shown.map(([name, cell]) => {
      const column = columnsByKey.get(name);
      const show = (value) => this.#view.valueText(column, value, base ?? {}) || t("editBlank");
      const { formula } = cell;
      const met = cell.state === "conflict";
      const result = () => this.#edits.shown(row.key, base ?? {})?.[name];
      // 좁은 창에서는 칸마다 이름을 붙여 세로로 놓는다. 그래도 표로 읽히게 역할을 적는다.
      const cellOf = (name, text) => h("td", { role: "cell", "data-label": t(name), text });
      const mine = cellOf("editMine", this.#edits.rawText(row.key, name) ?? formula?.now ?? show(formula ? result() : cell.value));
      if (cell.error) mine.append(h("p", { className: "omgr-change-problem", text: cell.error }));
      if (met && !row.gone) {
        const id = `${row.key}:${name}`;
        mine.append(h("div", { className: "omgr-change-actions" },
          this.#action("editUseNow", id, () => this.#edits.resolve(row.key, formula?.field ?? name, false)),
          this.#action("editUseMine", id, () => this.#edits.resolve(row.key, formula?.field ?? name, true)),
          this.#action("editAgain", id, () => this.#again(row.key, name))));
      }
      return h("tr", { role: "row" }, h("th", { scope: "row", role: "rowheader", text: column.title }),
        ...(row.kind === "new" ? [] : [cellOf("editWas", formula ? formula.before ?? (met ? t("formulaNone") : show(base?.[name])) : show(cell.before))]),
        ...(conflict ? [cellOf("editNow", formula ? formula.current ?? formula.before ?? show(base?.[name]) : !met ? show(cell.before) : cell.current === undefined ? t("editHidden") : show(cell.current))] : []), mine);
    });
    return changeTable(names.map((name) => t(name)), lines);
  }

  #again(key, name) {
    this.close();
    if (!this.#edits.open(key, name)) this.#view.say(this.#view.t("editNotHere"));
  }

  #copy(shown) {
    const text = shown.map(([name, cell]) => `${this.#view.columnsByKey.get(name).title}\t${cell.formula?.now ?? this.#view.valueText(this.#view.columnsByKey.get(name), cell.value, {})}`).join("\n");
    this.#view.clipboard.copyPlain(text);
  }
}
