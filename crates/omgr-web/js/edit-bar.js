// 저장하지 않은 변경의 띠. 표 아래에 두어 나타날 때 읽던 행이 밀리지 않게 하고, 긴 표에서는 화면 아래에 붙는다.

import { button, h, mark, setText } from "./dom.js";

export class EditBar {
  #view;
  #save;
  #conflicts;
  #errors;
  #list;
  #discard;
  #text;
  #detail;

  constructor(view) {
    const { t, edits } = view;
    this.#view = view;
    this.#text = h("p", { className: "omgr-edit-text", role: "status" });
    this.#detail = h("p", { className: "omgr-edit-detail", role: "status" });
    this.#conflicts = button("", () => edits.dialog.open("conflict"));
    this.#errors = button("", () => edits.goToProblem("invalid"));
    this.#list = button(t("editList"), () => edits.dialog.open(), "omgr-button omgr-link");
    this.#discard = button(t("command.discardChanges"), () => edits.askDiscard());
    this.#save = button(t("command.saveChanges"), () => { edits.saveAll(); }, "omgr-button omgr-primary");
    [this.#conflicts, this.#errors, this.#list, this.#discard, this.#save].forEach((element, at) => { element.dataset.focus = `edit-bar:${at}`; });
    this.element = h("div", { className: "omgr-edit-bar", role: "group", "aria-label": t("editBar"), hidden: "" },
      h("div", { className: "omgr-edit-texts" }, this.#text, this.#detail),
      h("div", { className: "omgr-edit-actions" }, this.#conflicts, this.#errors, this.#list, this.#discard, this.#save));
  }

  render() {
    const { edits, t, snapshot, cells } = this.#view;
    const counts = edits.counts;
    const { rows, invalid, failed, conflict, ready } = counts;
    const cut = edits.offline && rows > 0;
    const shown = snapshot.status !== "denied" && rows > 0 && (edits.staged || invalid + failed + conflict > 0 || cut || counts.new > 0);
    this.element.hidden = !shown;
    if (!shown) return;
    const parts = [cut ? t("editKept", { count: rows }) : t("editPending", { count: rows })];
    if (edits.saving) parts.push(t("editSaving"));
    if (failed > 0 && !cut) parts.push(t("editFailed", { count: failed }));
    if (conflict > 0) parts.push(t("editConflicts", { count: conflict }));
    if (invalid > 0) parts.push(t("editErrors", { count: invalid }));
    setText(this.#text, parts.join(" · "));
    setText(this.#detail, edits.problemAt(cells.place));
    this.#conflicts.hidden = conflict === 0;
    setText(this.#conflicts, t("editSolve"));
    this.#errors.hidden = invalid === 0;
    setText(this.#errors, t("editShowErrors"));
    this.#discard.disabled = edits.saving;
    setText(this.#save, t(failed > 0 || cut ? "retry" : "command.saveChanges"));
    // 초점이 있는 단추를 못 쓰게 만들면 초점을 잃는다. 오류만 남았을 때 누르면 그 자리로 간다.
    mark(this.#save, "aria-disabled", ready === 0 && failed === 0);
  }
}
