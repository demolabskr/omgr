// 표 아래의 상태 표시. 보일 수 있는 항목과 그 글자를 여기에만 적는다. 옵션도 이 이름만 받는다.

import { h, setText } from "./dom.js";

/**
 * 이름 → `text(view)`. 빈 글자면 자리를 차지하지 않는다. `live`면 바뀔 때 화면 낭독기가 읽는다.
 * 항목을 더할 때는 여기에 적고 index.d.ts의 `StatusItem`과 문서를 맞춘다.
 */
export const STATUS_ITEMS = {
  total: {
    text: ({ t, uncounted, rows, snapshot: { matched, status } }) => (matched !== null ? t("total", { total: matched })
      : uncounted && status === "ready" ? t("loadedSoFar", { count: rows.store.reached }) : ""),
  },
  found: { text: ({ t, canReset, snapshot: { matched } }) => (matched === null || !canReset ? "" : t("statusFound", { count: matched })) },
  selected: { className: "omgr-status-picked", text: ({ t, snapshot: { selectedCount } }) => (selectedCount > 0 ? t("selected", { count: selectedCount }) : "") },
  cells: { className: "omgr-cell-count", live: true, text: ({ t, cells }) => (cells.snapshot.count > 1 ? t("cellsSelected", { count: cells.snapshot.count }) : "") },
  stats: { text: ({ totals }) => totals.cellText() },
  place: {
    text: ({ t, cells, columns, columnsByKey }) => {
      const { current } = cells.snapshot;
      return current ? t("statusPlace", { row: current.row + 1, column: columnsByKey.get(columns.visible[current.column])?.title }) : "";
    },
  },
  changes: {
    text: ({ t, edits }) => {
      const count = edits?.counts.rows ?? 0;
      return count > 0 ? t("statusChanges", { count }) : "";
    },
  },
  loadedAt: {
    className: "omgr-status-time",
    text: ({ t, loadedAt, options: { locale, region } }) => (loadedAt
      ? t("loadedAt", { time: new Intl.DateTimeFormat(locale, { timeStyle: "medium", timeZone: region?.timeZone ?? undefined }).format(loadedAt) }) : ""),
  },
  loading: { live: true, text: ({ t, snapshot: { status } }) => (status === "loading" ? t("statusLoading") : "") },
  connection: { live: true, text: ({ t, connection }) => (connection === "online" ? "" : t(`connection.${connection}`)) },
};

export class StatusBar {
  #items;

  constructor(names) {
    this.#items = names.map((name) => {
      const { className = "omgr-status-item", live = false, text } = STATUS_ITEMS[name];
      return { element: h("span", { className, "data-item": name, ...(live ? { role: "status" } : {}) }), text };
    });
  }

  get elements() {
    return this.#items.map(({ element }) => element);
  }

  render(view) {
    for (const { element, text } of this.#items) setText(element, text(view));
  }
}
