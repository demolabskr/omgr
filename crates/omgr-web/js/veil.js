// 자료를 기다리는 자리를 덮는 반투명 막과 스피너. 표 밖에서도 쓰므로 다른 것에 기대지 않는다.

import { h } from "./dom.js";
import { isSpinner, makeSpinner } from "./spinners.js";

const DIM = "--omgr-loading-dim";
const STRENGTH = "--omgr-loading-opacity";

/** 앱 전체에 정한 모양. 표나 부를 때 정한 것이 먼저다. */
let common = { spinner: null, dimColor: null, dimOpacity: null };

/** 고른 모양을 요소에 적는다. 안쪽의 막은 가장 가까운 것을 따른다. 정하지 않은 것은 바깥이나 테마를 따른다. */
export function dressLoading(element, { spinner = null, dimColor = null, dimOpacity = null } = {}) {
  if (typeof spinner === "string") element.dataset.omgrSpinner = spinner;
  else delete element.dataset.omgrSpinner;
  for (const [name, value] of [[DIM, dimColor], [STRENGTH, dimOpacity]]) {
    if (value === null) element.style.removeProperty(name);
    else element.style.setProperty(name, String(value));
  }
}

const isStyle = ({ spinner, dimColor, dimOpacity }) => (spinner === null || isSpinner(spinner))
  && (dimColor === null || (typeof dimColor === "string" && dimColor !== "")) && (dimOpacity === null || (Number.isFinite(dimOpacity) && dimOpacity >= 0 && dimOpacity <= 1));

/** 앱 전체의 막과 스피너를 정한다. 적지 않은 것은 테마의 값으로 돌아간다. 떠 있는 막에도 바로 반영한다. */
export function setLoadingStyle({ spinner = null, dimColor = null, dimOpacity = null } = {}) {
  const style = { spinner, dimColor, dimOpacity };
  if (!isStyle(style)) throw new TypeError("setLoadingStyle");
  common = style;
  dressLoading(document.documentElement, style);
}

/** 글자는 화면 낭독기만 읽는다. 전체 화면을 덮을 때는 눈에도 보인다. */
export const veil = ({ text = "", full = false, quiet = false, spinner = null } = {}) => h("div", { className: `omgr-veil${full ? " omgr-veil-full" : ""}`, ...(quiet ? { "aria-hidden": "true" } : { role: "status" }) },
  h("div", { className: "omgr-veil-stage" }, ...makeSpinner(spinner ?? common.spinner), text && h("span", { className: "omgr-veil-text", text })));

/** 글자를 가진 채 덮어 둔 빈자리. 내용이 오면 통째로 바꾼다. */
export const waiting = (text) => h("div", { className: "omgr-wait omgr-wait-empty", role: "status", "aria-busy": "true" }, h("span", { className: "omgr-unseen", text }));

/** 표를 준비하는 동안 놓일 자리를 덮는다. 돌려준 함수가 걷는다. */
export function hold(container, text, style = {}) {
  const look = isStyle({ spinner: null, dimColor: null, dimOpacity: null, ...style }) ? style : {};
  const place = h("div", { className: "omgr-pending" }, veil({ text, spinner: look.spinner }));
  dressLoading(place, look);
  container.append(place);
  return () => place.remove();
}

/**
 * 앱의 화면을 덮는다. `target`이 없으면 전체 화면이다. 돌려준 함수를 부르면 걷는다.
 * 덮는 동안 뒤의 것을 누르거나 Tab으로 들어가지 못한다.
 */
export function showLoading({ target = null, text = "불러오는 중입니다.", spinner = null, dimColor = null, dimOpacity = null } = {}) {
  if (!isStyle({ spinner, dimColor, dimOpacity })) throw new TypeError("showLoading");
  const full = target === null;
  const cover = veil({ text, full, spinner });
  dressLoading(cover, { spinner, dimColor, dimOpacity });
  const behind = full ? [...document.body.children].filter((element) => !element.inert && !["SCRIPT", "STYLE", "TEMPLATE"].includes(element.tagName)) : [...target.children].filter((element) => !element.inert);
  const active = document.activeElement;
  for (const element of behind) element.inert = true;
  if (full) document.body.append(cover);
  else {
    target.classList.add("omgr-veiled");
    target.append(cover);
  }
  let open = true;
  return () => {
    if (!open) return;
    open = false;
    cover.remove();
    if (!full && !target.querySelector(":scope > .omgr-veil")) target.classList.remove("omgr-veiled");
    for (const element of behind) element.inert = false;
    // 덮느라 잃은 초점만 돌려준다.
    if (document.activeElement === document.body && active?.isConnected && active !== document.body) active.focus({ preventScroll: true });
  };
}
