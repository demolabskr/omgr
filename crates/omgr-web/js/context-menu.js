// 우클릭, 메뉴 키와 길게 누르기로 여는 메뉴. 누른 자리에서 할 수 있는 일만 담는다.

import { isInner } from "./detail-grid.js";
import { openMenu, tidy } from "./menu.js";
import { menuItems } from "./toolbar.js";

const LONG_PRESS = 500;
/** 이보다 많이 움직이면 길게 누른 것이 아니라 스크롤이다(px). */
const SLIP = 10;
/** 브라우저의 메뉴가 더 쓸모 있는 자리 */
const NATIVE = "input, textarea, select, a[href], [contenteditable]:not([contenteditable='false'])";

const DEFAULTS = {
  cell: ["editCell", "revertCell", "|", "cut", "copy", "copyWithTitles", "paste", "pasteFormulas", "clearCells", "revealCell", "|", "openDetail", "copyLink", "|", "filterByValue", "|", "toggleRow", "compareRow", "rows", "branch", "move", "|", "addRowAbove", "addRowBelow", "duplicateRows", "deleteRows", "restoreRows"],
  head: ["sortAscending", "sortDescending", "clearSort", "|", "groupColumn", "ungroupColumn", "|", "columns", "|", "fitColumn", "hideColumn", "resetColumn", "|", "settings"],
  empty: ["addRow", "refresh", "resetQuery", "|", "settings", "import", "export", "print"],
};
const GROUPS = {
  branch: { label: "treeMenu", items: ["expandRow", "collapseRow", "expandBranch", "collapseBranch"] },
  move: { label: "moveMenu", items: ["moveRowsUp", "moveRowsDown", "indentRows", "outdentRows", "|", "holdRows", "dropRowsInto", "dropRowsAfter"] },
  rows: { label: "pinRowMenu", items: ["pinRowTop", "pinRowBottom", "unpinRow"] },
  columns: { label: "pinColumnMenu", items: ["pinColumnLeft", "pinColumnRight", "unpinColumn"] },
};

export class ContextMenu {
  #view;
  #element = null;
  #press = null;
  /** 누르기 전에 끌어서 고른 글자가 있었는지. macOS는 우클릭하면 단어를 저절로 고른다. */
  #picked = false;
  /** 직접 연 뒤에 따라오는 브라우저의 contextmenu 이벤트를 막는다. */
  #opened = -Infinity;
  /** 길게 눌러 연 뒤에 따라올 click을 막는 처리기 */
  #swallow = null;

  constructor(view) {
    this.#view = view;
  }

  attach(element) {
    this.#element = element;
    element.addEventListener("pointerdown", this.#onDown, true);
    element.addEventListener("contextmenu", this.#onContext);
    element.addEventListener("keydown", this.#onKey, true);
  }

  dispose() {
    this.#swallow?.abort();
    this.#endPress();
  }

  #onDown = (event) => {
    if (isInner(this.#view.host, event.target)) return;
    const selection = document.getSelection();
    this.#picked = Boolean(selection && !selection.isCollapsed && selection.containsNode(event.target, true) && this.#element.contains(selection.anchorNode));
    this.#swallow?.abort();
    this.#endPress();
    if (event.pointerType !== "touch" || !event.isPrimary || event.target.closest(`${NATIVE}, .omgr-grip`)) return;
    const { target, clientX: x, clientY: y } = event;
    this.#press = { x, y, timer: setTimeout(() => {
      this.#endPress();
      if (!target.isConnected) return;
      if (this.#open(target, { x, y })) {
        // 손을 떼면 따라오는 click이 행을 열지 않게 한다.
        const swallow = new AbortController();
        const { signal } = swallow;
        this.#swallow = swallow;
        this.#element.addEventListener("click", (click) => {
          click.preventDefault();
          click.stopPropagation();
        }, { capture: true, once: true, signal });
        document.addEventListener("pointerup", () => setTimeout(() => swallow.abort(), 100), { once: true, signal });
        document.addEventListener("pointercancel", () => swallow.abort(), { once: true, signal });
      }
    }, LONG_PRESS) };
    document.addEventListener("pointermove", this.#onMove);
    for (const name of ["pointerup", "pointercancel"]) document.addEventListener(name, this.#endPress);
  };

  #onMove = (event) => {
    if (Math.hypot(event.clientX - this.#press.x, event.clientY - this.#press.y) > SLIP) this.#endPress();
  };

  #endPress = () => {
    if (!this.#press) return;
    clearTimeout(this.#press.timer);
    this.#press = null;
    document.removeEventListener("pointermove", this.#onMove);
    for (const name of ["pointerup", "pointercancel"]) document.removeEventListener(name, this.#endPress);
  };

  #onContext = (event) => {
    if (isInner(this.#view.host, event.target)) return;
    if (performance.now() - this.#opened < 1000) {
      event.preventDefault();
      return;
    }
    if (event.defaultPrevented || event.shiftKey || this.#picked || event.target.closest(NATIVE)) return;
    this.#endPress();
    // 마우스 없이 부른 메뉴는 위치가 없다.
    const at = event.clientX === 0 && event.clientY === 0 ? null : { x: event.clientX, y: event.clientY };
    if (!this.#open(event.target, at)) return;
    event.preventDefault();
    document.getSelection()?.removeAllRanges();
  };

  #onKey = (event) => {
    if (isInner(this.#view.host, event.target)) return;
    if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
    if (event.target.closest(NATIVE)) return;
    if (this.#open(event.target, null)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  /** 메뉴를 열었으면 true다. */
  #open(target, at) {
    const view = this.#view;
    const { contextMenu, icons } = view.options;
    if (contextMenu === false || view.snapshot.status === "denied") return false;
    const place = this.#place(target, at);
    if (!place) return false;
    const { area, key, column, element } = place;
    const keys = new Map(view.cells.keys.map(({ keys: name, command }) => [command, name]).reverse());
    const convert = (items, only) => menuItems(view, items, { key, column }, { only, keys });
    const defaults = [...DEFAULTS[area].filter((name) => name !== "toggleRow" || view.options.picks), ...(area === "cell" ? view.options.addedMenu : [])].map((name) => {
      const group = GROUPS[name];
      return group ? { menu: view.t(group.label), icon: "pin", items: group.items } : name;
    });
    let items;
    if (contextMenu === null) items = convert(defaults, true);
    else {
      try {
        // 앱이 받은 기본 항목은 지금 쓸 수 있는 것만 담은 명령의 이름이다.
        const usable = defaults.filter((item) => item === "|" || convert([item], true).length > 0);
        items = convert(view.readItems(contextMenu({ area, key, column, defaults: tidy(usable) }) ?? []), false);
      } catch (error) {
        view.handlerFailed(error);
        items = convert(defaults, true);
      }
    }
    if (tidy(items).length === 0) return false;
    this.#opened = performance.now();
    const box = element.getBoundingClientRect();
    element.classList.add("omgr-menu-target");
    openMenu({
      closed: () => element.classList.remove("omgr-menu-target"),
      anchor: at ?? { x: this.#view.rtl ? Math.min(box.right, globalThis.innerWidth) - 8 : Math.max(box.left, 0) + 8, y: Math.min(box.bottom, globalThis.innerHeight) - 4 }, owner: element, items, icons,
      label: view.t("contextMenu"), motion: view.appear, className: "omgr-context",
      refocus: () => {
        if (area === "cell") view.cells.refocus();
        else (element.querySelector("button") ?? view.scroll).focus({ preventScroll: true });
      },
    });
    // 곧바로 이어지는 브라우저의 이벤트만 막는다. 다시 우클릭하면 새 자리에서 연다.
    setTimeout(() => { this.#opened = -Infinity; }, 50);
    return true;
  }

  #place(target, at) {
    const view = this.#view;
    const head = target.closest("th");
    if (head && view.head.contains(head)) {
      if (head.dataset.kind !== "column") return null;
      return { area: "head", key: null, column: head.dataset.item, element: head };
    }
    if (target === view.scroll && !at && view.cells.snapshot.current) view.cells.refocus();
    const cell = at ? target.closest("td") : (view.cells.element() ?? target.closest("td"));
    const found = cell && view.cells.locate(cell);
    if (!found) return cell?.closest("tr") ? null : { area: "empty", key: null, column: null, element: view.scroll.hidden ? view.state.element : view.scroll };
    // 고른 범위나 고른 행의 안쪽이면 그대로 두고, 바깥이면 그 셀로 옮긴다.
    if (!view.cells.includes(found)) view.cells.focus(found);
    return { area: "cell", ...view.cells.placeOf(found), element: cell };
  }
}
