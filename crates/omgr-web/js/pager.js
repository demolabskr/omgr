// 페이지 이동. 위와 아래에 함께 두어도 같은 상태를 그린다.

import { button, h, mark, setText } from "./dom.js";

export class Pager {
  #t;
  #block;
  #go;
  #drawn = null;

  constructor({ t, label, block, go, place }) {
    this.#t = t;
    this.#block = block;
    this.#go = go;
    this.numbers = h("div", { className: "omgr-pages" });
    this.input = h("input", {
      className: "omgr-input omgr-page-input", type: "text", inputmode: "numeric", autocomplete: "off",
      "aria-label": t("pageInput"),
      on: {
        keydown: (event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          if (!event.isComposing && !event.repeat) this.#jump();
        },
        // 이동하지 않은 입력이 현재 쪽처럼 보이지 않게 되돌린다.
        blur: () => { this.input.value = this.input.dataset.page ?? ""; },
      },
    });
    this.count = h("span", { className: "omgr-page-count" });
    this.jump = h("div", { className: "omgr-page-jump" }, this.input, this.count);
    this.element = h("nav", { className: `omgr-pager omgr-pager-${place}`, "aria-label": t("pager", { label }) }, this.numbers, this.jump);
  }

  #jump() {
    const last = Number(this.input.dataset.last);
    const page = Number(this.input.value.trim());
    const valid = /^\d+$/.test(this.input.value.trim()) && page >= 1 && page <= last;
    mark(this.input, "aria-invalid", !valid);
    if (valid) this.#go(page);
    else {
      this.input.title = this.#t("pageRange", { last });
      this.input.select();
    }
  }

  render({ page: current, pageCount, hidden, disabled }) {
    this.element.hidden = hidden;
    if (hidden) {
      this.#drawn = null;
      return;
    }
    const last = Math.max(pageCount ?? 0, 1);
    const page = Math.min(current, last);
    const drawn = `${page}/${last}/${disabled}`;
    if (drawn === this.#drawn) return;
    this.#drawn = drawn;
    const t = this.#t;
    const move = (text, target, name, enabled = true, label = undefined) => {
      const element = button(text, () => this.#go(target), "omgr-button omgr-page");
      element.dataset.focus = `page:${name}`;
      if (label) {
        element.setAttribute("aria-label", label);
        element.title = label;
      }
      element.disabled = disabled || !enabled;
      return element;
    };
    const size = this.#block;
    const start = Math.floor((page - 1) / size) * size + 1;
    const numbers = [];
    for (let number = start; number < start + size && number <= last; number += 1) {
      const element = move(String(number), number, number, true, t("pageNumber", { page: number }));
      if (number === page) element.setAttribute("aria-current", "page");
      numbers.push(element);
    }
    const blocks = last > size;
    this.numbers.replaceChildren(
      move(t("pageFirst"), 1, "first", page > 1),
      ...(blocks ? [move("«", start - 1, "previousBlock", start > 1, t("pagePreviousBlock", { count: size }))] : []),
      move(t("pagePrevious"), page - 1, "previous", page > 1),
      ...numbers,
      move(t("pageNext"), page + 1, "next", page < last),
      ...(blocks ? [move("»", start + size, "nextBlock", start + size <= last, t("pageNextBlock", { count: size }))] : []),
      move(t("pageLast"), last, "last", page < last),
    );
    this.input.value = String(page);
    this.input.dataset.page = String(page);
    this.input.dataset.last = String(last);
    this.input.disabled = disabled;
    this.input.removeAttribute("aria-invalid");
    this.input.removeAttribute("title");
    setText(this.count, t("pageOf", { last }));
  }
}
