// 편집하는 셀 아래에 펼치는 자리. 편집기와 수식 입력기가 함께 쓴다.

import { isRtl } from "./direction.js";
import { h } from "./dom.js";

/** 창의 가장자리와 띄우는 간격(px) */
const EDGE = 4;

/** 셀 아래에 펼치는 자리. 표의 스크롤 영역에 잘리지 않도록 맨 위 층에 둔다. */
export class Drop {
  #anchor;
  #place = () => this.#put();

  constructor(anchor, className) {
    this.#anchor = anchor;
    this.element = h("div", { className: `omgr-editor-drop ${className}`, popover: "manual" });
  }

  get isOpen() {
    return this.element.matches(":popover-open");
  }

  show(parent) {
    // 화면을 채운 편집 창에서는 자리가 넉넉하므로 떠 있지 않고 입력란 아래에 이어진다.
    if (parent.closest(".omgr-edit-sheet")) {
      this.element.removeAttribute("popover");
      if (!this.element.isConnected) parent.append(this.element);
      return;
    }
    if (!this.element.isConnected) parent.append(this.element);
    if (!this.isOpen) {
      this.element.showPopover();
      for (const target of new Set([document, this.element.getRootNode()])) target.addEventListener("scroll", this.#place, { capture: true, passive: true });
      globalThis.addEventListener("resize", this.#place);
    }
    this.#put();
  }

  close() {
    for (const target of new Set([document, this.element.getRootNode()])) target.removeEventListener("scroll", this.#place, { capture: true });
    globalThis.removeEventListener("resize", this.#place);
    this.element.remove();
  }

  #put() {
    const at = this.#anchor.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    this.element.style.minWidth = `${at.width}px`;
    const { offsetWidth: width, offsetHeight: height } = this.element;
    const over = at.bottom + height > clientHeight - EDGE && at.top - height >= EDGE;
    this.element.style.left = `${Math.max(Math.min(isRtl(this.element) ? at.right - width : at.left, clientWidth - width - EDGE), EDGE)}px`;
    this.element.style.top = `${over ? at.top - height : at.bottom}px`;
  }
}
