// 워터마크와 쪽의 머리글, 바닥글에 넣는 글자. `{user}`처럼 정한 이름만 바꾼다. 화면 캡처를 막는 기능은 아니다.

import { OmgrError } from "./core.js";
import { h } from "./dom.js";
import { registered } from "./registry.js";

const PLACES = ["screen", "print", "xlsx"];
const FACTS = ["user", "userId", "company"];
/** 한 장에 되풀이하는 수. 넘치는 것은 잘린다. */
const TILES = 80;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const check = (condition, path) => { if (!condition) throw new OmgrError("OPTION_INVALID", path); };

/** 이름으로 등록한 함수나 함수. 아니면 null이다. */
export function callOf(value) {
  if (typeof value === "function") return value;
  return typeof value === "string" ? registered(value) ?? null : null;
}

function readMark(mark, path) {
  if (mark === undefined || mark === null || mark === false) return null;
  const given = typeof mark === "string" || typeof mark === "function" ? { text: mark } : mark;
  check(isObject(given), path);
  const { text = "", image = null, opacity = 0.12, size = 16, required = false, server = false, ...rest } = given;
  check(Object.keys(rest).length === 0, `${path}.${Object.keys(rest)[0]}`);
  check(typeof text === "string" || typeof text === "function", `${path}.text`);
  check(image === null || (typeof image === "string" && image !== ""), `${path}.image`);
  check(text !== "" || image !== null, path);
  check(Number.isFinite(opacity) && opacity > 0 && opacity <= 1, `${path}.opacity`);
  check(Number.isFinite(size) && size >= 6 && size <= 200, `${path}.size`);
  check(typeof required === "boolean", `${path}.required`);
  check(typeof server === "boolean", `${path}.server`);
  return { text: callOf(text) ?? text, image, opacity, size, required, server };
}

export function readWatermark(given) {
  if (given === undefined || given === null || given === false) return null;
  check(isObject(given), "watermark");
  for (const name of Object.keys(given)) check([...PLACES, ...FACTS].includes(name), `watermark.${name}`);
  for (const name of FACTS) check(given[name] === undefined || typeof given[name] === "string", `watermark.${name}`);
  return { ...Object.fromEntries(FACTS.map((name) => [name, given[name] ?? ""])), ...Object.fromEntries(PLACES.map((name) => [name, readMark(given[name], `watermark.${name}`)])) };
}

/** 글자에 넣을 값. 때는 부를 때의 시각이다. */
export function factsOf(view, now = new Date()) {
  const { locale, label, watermark } = view.options;
  const { user = "", userId = "", company = "" } = watermark ?? {};
  return {
    label, user, userId, company,
    date: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(now),
    time: new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(now),
  };
}

/** 모르는 이름은 적은 그대로 두어 잘못 적은 것을 알게 한다. */
export function fill(text, facts) {
  return text.replace(/\{(\w+)\}/g, (all, name) => (Object.hasOwn(facts, name) ? String(facts[name]) : all));
}

/** 함수면 불러서, 글자면 이름을 바꿔 돌려준다. 던진 것은 부른 쪽이 정한다. */
export const textOf = (given, facts) => (typeof given === "function" ? String(given({ ...facts }) ?? "") : fill(given, facts));

/** 넣을 것이 있는지. 이름을 바꾼 뒤에 빈 글자만 남을 수 있다. */
export const hasMark = (mark, facts) => mark.image !== null || textOf(mark.text, facts).trim() !== "";

/** 문서를 다른 곳에서 열어도 그림을 찾게 온전한 주소로 바꾼다. */
export const whole = (address) => new URL(address, document.baseURI).href;

/** 요소를 덮는 워터마크. 읽거나 누르는 데 방해하지 않는다. */
export function drawMark(mark, facts) {
  const text = textOf(mark.text, facts);
  const tile = () => h("span", {}, mark.image ? h("img", { src: whole(mark.image), alt: "" }) : null, text === "" ? null : h("b", { text }));
  const cover = h("div", { className: "omgr-watermark", "aria-hidden": "true" }, h("div", {}, ...Array.from({ length: TILES }, tile)));
  cover.style.setProperty("--omgr-mark-opacity", String(mark.opacity));
  cover.style.setProperty("--omgr-mark-size", `${mark.size}px`);
  return cover;
}

/** 표의 화면에 까는 워터마크. 글자가 달라졌을 때만 다시 그린다. */
export function paintScreen(view) {
  const mark = view.options.watermark?.screen ?? null;
  const { stage } = view;
  const old = view.body.querySelector(":scope > .omgr-watermark");
  if (!mark || !stage) {
    old?.remove();
    return;
  }
  let text;
  try {
    text = textOf(mark.text, factsOf(view));
  } catch (error) {
    view.handlerFailed(error);
    text = "";
  }
  const sign = JSON.stringify([text, mark.image, mark.opacity, mark.size]);
  if (old?.dataset.sign === sign) return;
  const cover = drawMark({ ...mark, text: () => text }, {});
  cover.dataset.sign = sign;
  if (old) old.replaceWith(cover);
  else view.body.append(cover);
}

/** 그림을 다 받을 때까지 기다리고 받지 못한 그림을 돌려준다. 같은 그림은 한 번만 기다린다. */
export async function imagesMissing(root) {
  const each = new Map([...root.querySelectorAll("img")].map((image) => [image.src, image]));
  const missing = await Promise.all([...each.values()].map((image) => image.decode().then(() => null, () => image)));
  return missing.filter(Boolean);
}
