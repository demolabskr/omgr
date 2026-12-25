// 떠 있는 메뉴. 행별 작업, 우클릭과 툴바의 더보기가 함께 쓴다.
// 표의 스크롤 영역에 잘리지 않도록 popover로 맨 위 층에 열고, 닫으면 요소를 없앤다.

import { isRtl } from "./direction.js";
import { button, h } from "./dom.js";
import { icon } from "./icons.js";

const EDGE = 4;
/** 마우스를 올린 뒤 하위 메뉴를 여닫기까지의 시간(ms) */
const HOVER = 150;

/** 열려 있는 메뉴의 닫기 함수. 한 번에 하나만 연다. */
let closeOpen = null;
let owner = null;

/** `host`를 주면 그 표에서 연 메뉴만 닫는다. 표를 떼거나 다시 그릴 때 부른다. */
export function closeMenu(host = null) {
  if (!host || (owner && host.contains(owner))) closeOpen?.();
}

/** 양 끝과 잇따른 구분선을 뺀다. */
export function tidy(items) {
  const kept = items.filter((item, at) => item !== "|" || (at > 0 && items[at - 1] !== "|"));
  while (kept.at(-1) === "|") kept.pop();
  return kept;
}

/**
 * `items`는 `{ label, icon, keys, disabled, danger, checked, run, items }`나 `"|"`의 배열이다.
 * `anchor`는 요소이거나 `{ x, y }`다. 자리를 준 메뉴는 `owner` 요소가 사라지면 닫힌다.
 * 닫기 함수를 돌려준다.
 */
export function openMenu({ anchor, owner: from = anchor, items, label, icons = {}, closed = () => {}, refocus = null, motion = null, className = "" }) {
  closeMenu();
  const root = from.getRootNode();
  // 색과 글꼴 변수를 이어받도록 표 안에 두되, 셀 글자에 섞이지 않게 셀 밖에 둔다.
  const parent = from.closest(".omgr-root") ?? root.body ?? root;
  const atPoint = !(anchor instanceof Element);
  let done = false;
  let branch = null;
  let timer = null;

  const choose = (item) => {
    if (done || item.disabled) return;
    done = true;
    close(true);
    item.run();
  };

  const closeBranch = (focus) => {
    clearTimeout(timer);
    if (!branch) return;
    const { menu: element, trigger } = branch;
    branch = null;
    element.remove();
    trigger.setAttribute("aria-expanded", "false");
    if (focus) trigger.focus({ preventScroll: true });
  };

  const openBranch = (trigger, item, focus) => {
    if (branch?.trigger === trigger) {
      if (focus) first(branch.menu)?.focus({ preventScroll: true });
      return;
    }
    closeBranch(false);
    const element = build(item.items, item.label, true);
    trigger.parentElement.append(element);
    element.showPopover();
    beside(element, trigger);
    trigger.setAttribute("aria-expanded", "true");
    branch = { menu: element, trigger };
    if (focus) first(element)?.focus({ preventScroll: true });
  };

  function build(list, name, nested) {
    const menu = h("div", { className: `omgr-menu ${className}`.trim(), role: "menu", popover: "manual", "aria-label": name });
    for (const item of tidy(list)) {
      if (item === "|") {
        menu.append(h("div", { className: "omgr-menu-line", role: "separator" }));
        continue;
      }
      const inner = item.items?.length > 0;
      const element = button("", (event) => {
        event.stopPropagation();
        if (item.disabled) return;
        if (inner) openBranch(element, item, event.detail === 0);
        else choose(item);
      }, "omgr-menu-item");
      element.setAttribute("role", item.checked === undefined ? "menuitem" : "menuitemcheckbox");
      if (item.checked !== undefined) element.setAttribute("aria-checked", String(item.checked));
      if (inner) {
        element.setAttribute("aria-haspopup", "menu");
        element.setAttribute("aria-expanded", "false");
      }
      element.tabIndex = -1;
      // 쓸 수 없는 항목도 초점은 받아 무엇이 있는지 알 수 있게 한다.
      if (item.disabled) element.setAttribute("aria-disabled", "true");
      if (item.danger) element.dataset.danger = "";
      const mark = item.checked ? "check" : item.icon;
      element.append(mark ? icon(mark, icons) : h("span", { className: "omgr-icon" }), h("span", { className: "omgr-menu-text", text: item.label }));
      if (item.keys) element.append(h("kbd", { className: "omgr-menu-keys", text: item.keys }));
      if (inner) element.append(icon("next", icons));
      element.addEventListener("pointerenter", (event) => {
        if (event.pointerType !== "mouse") return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (inner && !item.disabled) openBranch(element, item, false);
          else if (!nested) closeBranch(false);
        }, HOVER);
      });
      menu.append(element);
    }
    menu.addEventListener("keydown", (event) => onKey(event, menu, nested));
    // 메뉴 위에서 다시 우클릭해도 브라우저 메뉴가 겹치지 않게 한다.
    menu.addEventListener("contextmenu", (event) => event.preventDefault());
    return menu;
  }

  function onKey(event, menu, nested) {
    // 표의 단축키가 함께 실행되지 않게 한다.
    event.stopPropagation();
    const list = [...menu.children].filter((child) => child.matches(".omgr-menu-item"));
    const at = list.indexOf(root.activeElement);
    const step = { ArrowDown: (at + 1) % list.length, ArrowUp: (at <= 0 ? list.length : at) - 1, Home: 0, End: list.length - 1 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      if (!nested) closeBranch(false);
      list[step]?.focus();
    } else if (event.key === (isRtl(menu) ? "ArrowLeft" : "ArrowRight") && list[at]?.getAttribute("aria-haspopup")) {
      event.preventDefault();
      list[at].click();
    } else if (event.key === (isRtl(menu) ? "ArrowRight" : "ArrowLeft") && nested) {
      event.preventDefault();
      closeBranch(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (nested) closeBranch(true);
      else close(true);
    } else if (event.key === "Tab") {
      // 열었던 자리로 돌아간 뒤 브라우저가 다음 요소로 옮긴다.
      close(true);
    } else if (event.repeat && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
    } else if (event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // 첫 글자로 찾는다.
      const start = event.key.toLowerCase();
      const found = [...list.slice(at + 1), ...list.slice(0, at + 1)].find((item) => item.querySelector(".omgr-menu-text").textContent.toLowerCase().startsWith(start));
      found?.focus();
    }
  }

  const menu = build(items, label, false);
  const before = root.activeElement;
  parent.append(menu);
  menu.showPopover();
  if (atPoint) point(menu, anchor);
  else below(menu, anchor);
  if (!atPoint) anchor.setAttribute("aria-expanded", "true");
  (first(menu) ?? menu.firstChild)?.focus({ preventScroll: true });
  motion?.(menu);
  owner = from;

  const opened = from.getBoundingClientRect();
  // 누를 때 생긴 스크롤 이벤트가 늦게 올 수 있어 연 자리가 실제로 움직였을 때만 닫는다.
  const moved = (event) => {
    if (menu.contains(event.target)) return;
    const now = from.getBoundingClientRect();
    if (now.top !== opened.top || now.left !== opened.left) close(menu.contains(root.activeElement));
  };
  // 저절로 닫히는 popover는 우클릭하거나 길게 누른 손을 떼는 순간 닫힌다. 그래서 바깥을 누른 때를 직접 본다.
  const outside = (event) => {
    const path = event.composedPath();
    // 연 단추를 다시 누르면 그 단추가 닫는다.
    if (!path.includes(menu) && (atPoint || !path.includes(anchor))) close(false);
  };
  // 터치에서는 손을 뗄 때 초점이 셀로 돌아가기도 한다. 초점이 어디에 있든 Esc로 닫는다.
  const escape = (event) => {
    if (event.key !== "Escape" || menu.contains(root.activeElement)) return;
    event.preventDefault();
    event.stopPropagation();
    close(false);
  };
  const resized = () => close(menu.contains(root.activeElement));
  const observer = new MutationObserver(() => { if (!from.isConnected) close(false); });
  observer.observe(parent, { childList: true, subtree: true });
  // 그림자 DOM 안의 스크롤은 document까지 오지 않는다.
  const scrolling = new Set([document, root]);
  for (const target of scrolling) target.addEventListener("scroll", moved, { capture: true, passive: true });
  globalThis.addEventListener("resize", resized);
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", escape, true);

  function close(focus) {
    if (closeOpen !== dismiss) return;
    closeOpen = null;
    owner = null;
    clearTimeout(timer);
    observer.disconnect();
    for (const target of scrolling) target.removeEventListener("scroll", moved, { capture: true });
    globalThis.removeEventListener("resize", resized);
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", escape, true);
    menu.remove();
    if (!atPoint) anchor.setAttribute("aria-expanded", "false");
    closed();
    if (!focus) return;
    if (refocus) refocus();
    else if (!atPoint && anchor.isConnected) anchor.focus({ preventScroll: true });
    else if (before?.isConnected) before.focus({ preventScroll: true });
  }

  function dismiss() {
    close(menu.contains(root.activeElement));
  }

  closeOpen = dismiss;
  return dismiss;
}

const first = (menu) => menu.querySelector(":scope > .omgr-menu-item:not([aria-disabled])");

const clamp = (value, high) => Math.max(Math.min(value, high), EDGE);

function put(menu, left, top) {
  const { clientWidth, clientHeight } = document.documentElement;
  menu.style.left = `${clamp(left, clientWidth - menu.offsetWidth - EDGE)}px`;
  menu.style.top = `${clamp(top, clientHeight - menu.offsetHeight - EDGE)}px`;
}

/** 단추 아래에서 줄의 끝에 맞추고, 아래로 넘치면 위로 올린다. */
function below(menu, trigger) {
  const at = trigger.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = menu;
  const under = at.bottom + 2;
  const over = under + height > document.documentElement.clientHeight - EDGE && at.top - height - 2 >= EDGE;
  put(menu, isRtl(menu) ? at.left : at.right - width, over ? at.top - height - 2 : under);
}

function point(menu, { x, y }) {
  const { clientHeight } = document.documentElement;
  put(menu, isRtl(menu) ? x - menu.offsetWidth : x, y + menu.offsetHeight > clientHeight - EDGE && y - menu.offsetHeight >= EDGE ? y - menu.offsetHeight : y);
}

/** 항목의 끝 쪽에 두고 자리가 없으면 앞쪽에 둔다. */
function beside(menu, trigger) {
  const at = trigger.getBoundingClientRect();
  const [fitsRight, fitsLeft] = [at.right + menu.offsetWidth <= document.documentElement.clientWidth - EDGE, at.left - menu.offsetWidth >= EDGE];
  const right = isRtl(menu) ? !fitsLeft && fitsRight : fitsRight;
  put(menu, right ? at.right : at.left - menu.offsetWidth, at.top - 4);
}
