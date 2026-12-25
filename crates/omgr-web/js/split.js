// 자식 둘 사이의 끌 수 있는 경계. 앞쪽 크기만 정하고 뒤쪽은 남은 자리를 채운다.

import { OmgrError } from "./core.js";
import { h } from "./dom.js";

/** 화살표 키 한 번에 옮기는 비율 */
const STEP = 0.05;

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

const isRatio = (value) => Number.isFinite(value) && value >= 0 && value <= 1;

/**
 * 화면에 보일 앞쪽 크기(px). 최소 크기를 지키되, 둘 다 지킬 수 없는 크기면 비율대로 줄인다.
 */
export function splitSize(total, ratio, min) {
  if (total <= 0) return 0;
  const size = total * ratio;
  return total < min * 2 ? size : Math.min(Math.max(size, min), total - min);
}

/** 바꾼 속성만 되돌릴 수 있게 앞선 값을 기억한다. */
function styler(element) {
  const saved = new Map();
  const had = element.hasAttribute("style");
  return {
    set(name, value) {
      if (!saved.has(name)) saved.set(name, [element.style.getPropertyValue(name), element.style.getPropertyPriority(name)]);
      element.style.setProperty(name, value);
    },
    restore() {
      for (const [name, [value, priority]] of saved) {
        if (value) element.style.setProperty(name, value, priority);
        else element.style.removeProperty(name);
      }
      if (!had && element.getAttribute("style") === "") element.removeAttribute("style");
    },
  };
}

export function createSplit(container, options = {}) {
  check(container instanceof Element, "container");
  check(container.children.length === 2, "container.children");
  const { direction = "row", ratio: first = 0.5, min = 120, on = null } = options;
  check(direction === "row" || direction === "column", "direction");
  check(isRatio(first), "ratio");
  check(Number.isFinite(min) && min >= 0, "min");
  check(on === null || typeof on === "function", "on");

  const row = direction === "row";
  const [before, after] = container.children;
  const handle = h("div", {
    className: "omgr-split-handle", role: "separator", tabindex: "0",
    "aria-orientation": row ? "vertical" : "horizontal",
  });
  const hadClass = [container, before, after].map((element) => element.hasAttribute("class"));
  const added = [[container, "omgr-split"], [before, "omgr-split-pane"], [after, "omgr-split-pane"]]
    .filter(([element, name]) => !element.classList.contains(name));
  for (const [element, name] of added) element.classList.add(name);
  const styles = [container, before, after].map(styler);
  const [outer, head, tail] = styles;
  outer.set("display", "flex");
  outer.set("flex-direction", direction);
  for (const pane of [head, tail]) {
    pane.set("min-width", "0");
    pane.set("min-height", "0");
    pane.set("overflow", "auto");
  }
  tail.set("flex", "1 1 0px");
  before.after(handle);

  let ratio = first;
  let drag = null;
  let destroyed = false;

  /** 경계를 뺀 두 영역의 크기 */
  function total() {
    const style = getComputedStyle(container);
    const padding = row
      ? parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      : parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const size = row ? container.clientWidth - handle.offsetWidth : container.clientHeight - handle.offsetHeight;
    return Math.max(size - padding, 0);
  }

  function layout() {
    const space = total();
    // 화면에 없으면 크기를 알 수 없으므로 비율로 둔다.
    const size = splitSize(space, ratio, min);
    head.set("flex", space > 0 ? `0 0 ${size}px` : `0 0 ${ratio * 100}%`);
    const percent = (value) => Math.round(space > 0 ? (value / space) * 100 : ratio * 100);
    const least = space >= min * 2 && space > 0 ? (min / space) * 100 : 0;
    handle.setAttribute("aria-valuenow", String(percent(size)));
    handle.setAttribute("aria-valuemin", String(Math.round(least)));
    handle.setAttribute("aria-valuemax", String(Math.round(100 - least)));
  }

  /** 지금 보이는 비율 */
  function shown() {
    const space = total();
    return space > 0 ? splitSize(space, ratio, min) / space : ratio;
  }

  /** 사용자의 조작. 최소 크기 안의 비율로 남긴다. */
  function move(next) {
    const space = total();
    const value = Math.min(Math.max(next, 0), 1);
    // 최소 크기를 지킬 수 없는 동안에는 남긴 비율을 바꾸지 않는다.
    if (space <= 0 || space < min * 2) return;
    ratio = splitSize(space, value, min) / space;
    layout();
  }

  const report = (from) => { if (ratio !== from) on?.(ratio); };

  function commit(next) {
    const from = ratio;
    move(next);
    report(from);
  }

  const point = (event) => (row ? event.clientX : event.clientY);

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, at: point(event), size: splitSize(total(), ratio, min), from: ratio };
    container.classList.add("omgr-split-dragging");
  });
  handle.addEventListener("pointermove", (event) => {
    const space = total();
    if (drag?.id !== event.pointerId || space <= 0 || point(event) === drag.at) return;
    move((drag.size + point(event) - drag.at) / space);
  });
  const end = (event) => {
    if (drag?.id !== event.pointerId) return;
    const { from } = drag;
    drag = null;
    container.classList.remove("omgr-split-dragging");
    report(from);
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
  handle.addEventListener("lostpointercapture", end);
  handle.addEventListener("dblclick", () => {
    const from = ratio;
    ratio = first;
    layout();
    report(from);
  });
  handle.addEventListener("keydown", (event) => {
    const [back, forward] = row ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    const next = { [back]: () => shown() - STEP, [forward]: () => shown() + STEP, Home: () => 0, End: () => 1 }[event.key];
    if (!next || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    commit(next());
  });

  const observer = new ResizeObserver(layout);
  observer.observe(container);
  layout();

  return {
    get ratio() {
      return ratio;
    },
    setRatio(value) {
      check(isRatio(value), "ratio");
      if (destroyed) return;
      ratio = value;
      layout();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      drag = null;
      observer.disconnect();
      handle.remove();
      container.classList.remove("omgr-split-dragging");
      for (const [element, name] of added) element.classList.remove(name);
      [container, before, after].forEach((element, index) => {
        if (!hadClass[index] && element.getAttribute("class") === "") element.removeAttribute("class");
      });
      for (const style of styles) style.restore();
    },
  };
}
