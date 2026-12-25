// 계층의 모양: 현재 행까지의 경로와 연결선. 규약은 docs/tree.md다.

import { button, h } from "./dom.js";

/**
 * 셀 앞에 긋는 선. 단계마다 하나이고 `pass`는 지나가는 선, `tee`는 다음 형제가 있는 갈래, `end`는 마지막 갈래다.
 * `chain`은 맨 위부터 그 행까지의 `{ last }`다.
 */
export const linesOf = (chain) => chain.slice(1).map(({ last }, at, { length }) => (at === length - 1 ? (last ? "end" : "tee") : last ? "none" : "pass"));

export const drawLines = (chain) => h("span", { className: "omgr-tree-lines", "aria-hidden": "true" }, ...linesOf(chain).map((kind) => h("i", { "data-line": kind })));

/** 표 위에 보이는 경로. 누르면 그 상위 행으로 간다. */
export class TreeTrail {
  #view;
  #sign = null;
  #waiting = false;

  constructor(view) {
    this.#view = view;
    this.element = h("nav", { className: "omgr-tree-trail", "aria-label": view.t("treeTrail"), hidden: "" });
  }

  /** 스크롤하는 동안에는 한 화면에 한 번만 다시 센다. */
  later() {
    if (this.#waiting) return;
    this.#waiting = true;
    requestAnimationFrame(() => {
      this.#waiting = false;
      if (!this.#view.disposed && this.#view.snapshot) this.render();
    });
  }

  /** 현재 셀이 보이면 그 행, 아니면 맨 위에서 읽히는 행을 따른다. */
  get #key() {
    const { cells, rows } = this.#view;
    const { key } = cells.place;
    if (key !== null && rows.isShown(key)) return key;
    return rows.readKey ?? (rows.count > 0 ? rows.keyAt(0) : null) ?? null;
  }

  render() {
    const view = this.#view;
    const { tree } = view;
    const key = tree && view.snapshot.status !== "denied" ? this.#key : null;
    this.element.setAttribute("aria-label", view.t("treeTrail"));
    this.element.hidden = !tree || view.snapshot.status === "denied" || view.rows.store.empty;
    const keys = key === null ? [] : [...tree.chainOf(key), key];
    const names = keys.map((name) => tree.nameOf(name));
    const sign = JSON.stringify([keys, names]);
    if (sign === this.#sign) return;
    this.#sign = sign;
    const held = this.element.contains(document.activeElement);
    this.element.replaceChildren(h("ol", {}, ...keys.map((name, at) => {
      const go = view.rows.has(name) ? button(names[at], () => tree.show(name), "omgr-button omgr-link") : h("span", { text: names[at] });
      if (at === keys.length - 1) go.setAttribute("aria-current", "location");
      return h("li", {}, go);
    })));
    if (held) this.element.querySelector("[aria-current]")?.focus({ preventScroll: true });
  }
}
