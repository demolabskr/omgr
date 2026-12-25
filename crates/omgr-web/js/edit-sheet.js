// 휴대폰에서 값 하나를 화면 가득 여는 편집 창. 편집기는 셀 안에서 여는 것과 같고 담는 자리만 다르다.

import { button, h } from "./dom.js";

/** 손가락으로 쓰는 작은 화면. 눕힌 휴대폰은 너비가 넓어 높이로 가린다. */
const SMALL = "(pointer: coarse) and (max-width: 600px), (pointer: coarse) and (max-height: 500px)";

export const sheetFits = (mode) => mode === true || (mode === "auto" && Boolean(globalThis.matchMedia?.(SMALL).matches));

export class EditSheet {
  /** `step(-1 | 1)`은 앞뒤의 고칠 수 있는 칸으로 옮긴다. */
  constructor({ t, title, name, shell, done, cancel, step }) {
    const act = (key, run, className) => button(t(key), run, className);
    this.element = h("dialog", { className: "omgr-edit-sheet", "aria-label": name ? `${name}, ${title}` : title },
      h("div", { className: "omgr-sheet-head" },
        act("sheetCancel", cancel, "omgr-button omgr-link"),
        h("div", { className: "omgr-sheet-title" }, h("strong", { text: title }), name ? h("span", { text: name }) : null),
        // 자판이 아래를 가려도 보이도록 위에 둔다.
        act("sheetDone", done, "omgr-button omgr-primary")),
      h("div", { className: "omgr-sheet-body" }, shell, h("div", { className: "omgr-sheet-steps" },
        act("sheetPrevious", () => step(-1), "omgr-button"), act("sheetNext", () => step(1), "omgr-button"))));
    // 기기의 뒤로 가기도 취소다.
    this.element.addEventListener("cancel", (event) => {
      event.preventDefault();
      cancel();
    });
    this.element.addEventListener("keydown", (event) => event.stopPropagation());
    for (const name of ["pointerdown", "click", "dblclick", "contextmenu"]) this.element.addEventListener(name, (event) => event.stopPropagation());
  }

  open(host) {
    host.append(this.element);
    this.element.showModal();
  }

  close() {
    if (this.element.open) this.element.close();
    this.element.remove();
  }
}
