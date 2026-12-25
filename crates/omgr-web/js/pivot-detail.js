// 피벗의 한 자리에 든 원본을 표로 보인다. 원본을 받을 권한은 서버가 다시 확인한다.

import { button, h } from "./dom.js";
import { openDialog } from "./dialog.js";

const DIALOG_HEIGHT = 420;

/** 원본의 표에 줄 옵션. 별도 화면에서도 같은 것을 쓴다. */
export async function detailOptions({ settings, source, label }, request) {
  const { given, shared, detail, base, local, permissions } = settings;
  const columns = given.fields.map(({ pivot: _, ...column }) => column);
  const common = {
    ...shared, columns, rowKey: base.rowKey, label, checkboxes: false, pageSize: 30, pageSizes: [30, 50, 100],
    permissions: { copy: permissions.copy, export: permissions.export },
    ...(settings.given.exporting ? { exporting: settings.given.exporting } : {}), ...detail?.grid,
  };
  if (local) return { ...common, rows: await source.rows(request) };
  return {
    // 서버가 원본의 검색과 조건을 따로 받지 않으면 찾은 것처럼 보이면 안 된다.
    ...common, permissions: { ...common.permissions, search: false, filter: false, ...detail?.grid?.permissions },
    loadPage: ({ page, pageSize, sort, search, condition, filters }, context) => settings.loadDetail({ ...request, sort, page, pageSize, within: { search, condition, filters } }, context),
  };
}

export class PivotDetail {
  #view;
  #grid = null;
  #shut = null;
  #turn = 0;

  /** `view`는 피벗의 화면이다. `make(자리, 옵션)`으로 표를 만든다. */
  constructor(view, make) {
    this.#view = view;
    this.make = make;
    this.element = h("section", { className: "omgr-pivot-detail", hidden: "" });
  }

  get isOpen() {
    return this.#shut !== null;
  }

  async open(how, title, options) {
    this.close();
    const turn = (this.#turn += 1);
    const { t } = this.#view;
    const place = h("div", { className: "omgr-pivot-source" });
    if (how === "modal") {
      const { close } = openDialog(this.#view, { label: title, content: h("div", { className: "omgr-pivot-dialog" }, place), closed: () => this.#closed(turn) });
      place.closest("dialog")?.classList.add("omgr-pivot-wide");
      this.#shut = close;
    } else {
      const before = this.#view.host.getRootNode().activeElement;
      const back = button(t(how === "replace" ? "pivotDetailBack" : "pivotDetailClose"), () => this.close());
      const head = h("h2", { tabindex: "-1", text: title });
      this.element.replaceChildren(h("div", { className: "omgr-pivot-detail-head" }, how === "replace" ? back : head, how === "replace" ? head : back), place);
      this.element.hidden = false;
      this.#view.cover(how === "replace");
      this.#shut = () => {
        this.element.hidden = true;
        this.element.replaceChildren();
        this.#view.cover(false);
        this.#closed(turn);
        if (before?.isConnected) before.focus({ preventScroll: true });
      };
      head.focus({ preventScroll: how === "replace" });
      if (how === "below") this.element.scrollIntoView({ block: "nearest" });
    }
    const grid = await this.make(place, { height: how === "modal" ? DIALOG_HEIGHT : "auto", ...options });
    // 여는 사이에 닫았거나 다른 자리를 열었다.
    if (turn !== this.#turn || !this.isOpen) grid.destroy();
    else this.#grid = grid;
  }

  #closed(turn) {
    if (turn !== this.#turn) return;
    this.#turn += 1;
    this.#shut = null;
    this.#grid?.destroy();
    this.#grid = null;
    this.#view.detailClosed();
  }

  close() {
    this.#shut?.();
  }
}
