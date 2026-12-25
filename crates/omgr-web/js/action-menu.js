// 행별 작업 단추. 메뉴는 menu.js가 연다.

import { button } from "./dom.js";
import { closeMenu, openMenu } from "./menu.js";

/** 표를 뗄 때 부른다. `host`를 주면 그 표에서 연 메뉴만 닫는다. */
export const closeActionMenu = closeMenu;

function readItems(items, at, ctx) {
  try {
    const list = items(at) ?? [];
    return list.filter((item) => typeof item?.label === "string" && typeof item.run === "function");
  } catch (error) {
    ctx.failed(error);
    return [];
  }
}

/** 지금 항목이 없으면 null이다. 항목은 열 때 다시 물어 최신 권한을 따른다. */
export function actionButton(items, at, ctx) {
  if (readItems(items, at, ctx).length === 0) return null;
  /** 끝나지 않은 작업의 이름 */
  const running = new Set();
  let close = null;

  const run = (item) => {
    try {
      const result = item.run();
      if (typeof result?.then !== "function") return;
      running.add(item.label);
      result.then(() => running.delete(item.label), (error) => {
        running.delete(item.label);
        ctx.failed(error);
      });
    } catch (error) {
      ctx.failed(error);
    }
  };

  const trigger = button("", (event) => {
    if (event.detail > 1) return;
    // 열린 채로 다시 누르면 닫는다.
    if (close) {
      close();
      return;
    }
    const list = readItems(items, at, ctx);
    if (list.length === 0) {
      const cell = trigger.closest("td");
      trigger.remove();
      cell?.focus({ preventScroll: true });
      return;
    }
    close = openMenu({
      anchor: trigger, label: ctx.t("cellActions"), className: "omgr-cell-menu", motion: ctx.appear, closed: () => { close = null; },
      items: list.map(({ label, icon, danger, disabled, ...item }) => ({
        label, danger, icon, disabled: disabled || running.has(label), run: () => run({ label, ...item }),
      })),
    });
  }, "omgr-cell-menu-button omgr-cell-action");
  trigger.tabIndex = -1;
  trigger.setAttribute("aria-label", ctx.t("cellActions"));
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  return trigger;
}
