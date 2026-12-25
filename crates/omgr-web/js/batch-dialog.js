// 여러 셀을 바꾸기 전의 확인 창과 바꾼 뒤의 알림

import { button, changeTable, h, setText } from "./dom.js";
import { openDialog } from "./dialog.js";

/** 창에 적는 셀의 수 */
const LINES = 100;
/** 알림이 떠 있는 시간(ms) */
const STAY = 6000;

/**
 * `good`은 바꿀 셀 `{ place, before, after }`, `bad`는 뺄 셀 `{ place, text, reason }`이다.
 * `flawed`는 새 행에 고칠 값이 있을 때의 안내다. `extra`는 표의 끝을 넘은 줄의 수이고, 새 행으로 더할 수 있을 때만 0보다 크다.
 * 고르면 `{ rows }`, 그만두면 null로 이행한다. `rows`는 새 행으로 더할지다.
 */
export function askBatch(view, { title, good, bad, extra = 0, flawed = "", note = "", preview = false }) {
  const { t } = view;
  return new Promise((resolve) => {
    let answer = null;
    const box = h("input", { type: "checkbox", on: { change: () => draw() } });
    const agree = button("", () => { answer = { rows: box.checked }; close(); }, "omgr-button omgr-primary");
    const stay = button(t("batchCancel"), () => close());
    const draw = () => {
      const count = good.length;
      setText(agree, box.checked ? t("batchApplyRows", { count, rows: extra }) : t("batchApply", { count }));
      agree.disabled = count === 0 && !box.checked;
    };
    const table = (names, list, cells) => changeTable(names.map((name) => t(name)), list.slice(0, LINES).map((item) => h("tr", { role: "row" },
      h("th", { scope: "row", role: "rowheader", text: item.place }), ...cells(item).map((text, at) => h("td", { role: "cell", "data-label": t(names[at + 1]), text })))));
    const part = (name, list, ...rest) => (list.length === 0 ? [] : [h("section", { className: "omgr-batch-part" },
      h("h3", { text: t(name, { count: list.length }) }), table(...rest),
      list.length > LINES && h("p", { className: "omgr-batch-more", text: t("batchMore", { count: list.length - LINES }) }))]);
    const blank = (text) => (text === "" ? t("editBlank") : text);
    draw();
    const content = h("div", { className: "omgr-batch" },
      h("p", { className: "omgr-batch-lead", text: t(good.length === 0 && extra === 0 ? "batchNone" : bad.length > 0 ? "batchSome" : preview ? "batchAll" : "batchBeyond", { good: good.length, bad: bad.length, rows: extra }) }),
      note !== "" && h("p", { className: "omgr-batch-more", text: note }),
      extra > 0 && h("label", { className: "omgr-batch-rows" }, box, h("span", { text: t("batchAddRows", { count: extra }) })),
      flawed !== "" && h("p", { className: "omgr-batch-more", text: flawed }),
      h("div", { className: "omgr-batch-lists" },
        ...part("batchBad", bad, ["batchPlace", "batchGiven", "batchReason"], bad, ({ text, reason }) => [blank(text), reason]),
        ...(preview ? part("batchGood", good, ["batchPlace", "editWas", "batchAfter"], good, ({ before, after }) => [blank(before), blank(after)]) : [])),
      h("div", { className: "omgr-reason-actions" }, agree, stay));
    const { close } = openDialog(view, { label: title, content, closed: () => resolve(answer) });
    (agree.disabled ? stay : agree).focus();
  });
}

/** 표 아래쪽에 잠깐 뜨는 알림. 행을 밀지 않고 되돌리는 단추를 함께 보인다. */
export class BatchNote {
  #view;
  #text = h("p", { role: "status" });
  #undo;
  #box;
  #timer = null;

  constructor(view) {
    this.#view = view;
    this.#undo = button(view.t("command.undo"), () => {
      this.hide();
      view.cells.refocus();
      view.commands.run("undo");
    }, "omgr-button omgr-link");
    this.#box = h("div", { className: "omgr-batch-note", hidden: "", on: { pointerenter: () => clearTimeout(this.#timer), pointerleave: () => this.#wait(), focusin: () => clearTimeout(this.#timer), focusout: () => this.#wait() } }, this.#text, this.#undo);
    // 자리를 차지하지 않고 표의 아래쪽에 떠 있게 한다.
    this.element = h("div", { className: "omgr-batch-place" }, this.#box);
  }

  show(text, { undo = true } = {}) {
    const { toast } = this.#view.components;
    if (toast) {
      toast({ text, kind: "notice" });
      return;
    }
    this.#undo.hidden = !undo || !this.#view.commands.connected("undo");
    this.#box.hidden = false;
    this.element.style.bottom = `${(this.#view.editBar?.element.offsetHeight ?? 0) + 12}px`;
    setText(this.#text, text);
    this.#wait();
  }

  #wait() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.hide(), STAY);
  }

  hide() {
    clearTimeout(this.#timer);
    this.#box.hidden = true;
    setText(this.#text, "");
  }
}
