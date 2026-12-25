// 스피너의 종류와 만드는 방법. 막을 덮는 일은 veil.js가 맡는다.

import { h } from "./dom.js";

/** 고를 수 있는 스피너. 모양은 omgr.css의 `data-omgr-spinner`가 정한다. */
export const SPINNERS = Object.freeze(["ring", "dots", "bars", "pulse"]);

const isMarkup = (value) => typeof value === "object" && value !== null && typeof value.html === "string" && value.html.trim() !== "" && ["undefined", "string"].includes(typeof (value.css ?? undefined));

/** 이름, 요소를 돌려주는 함수나 다른 시스템의 `{ html, css }` */
export const isSpinner = (value) => SPINNERS.includes(value) || typeof value === "function" || isMarkup(value);

/** 붙여 넣은 HTML에서 남기는 요소. 화면을 그리는 것뿐이고 실행하거나 다른 문서를 여는 것은 없다. */
const TAGS = new Set(`div span p b i em strong small ul ol li img svg g defs path circle ellipse rect line polyline polygon
  lineargradient radialgradient stop mask clippath animate animatetransform animatemotion title`.split(/\s+/));
const LINKS = ["src", "href", "xlink:href"];
const FROM = ["http:", "https:", "blob:", "data:"];

/** 그림의 주소만 남긴다. SVG의 `href`는 다른 요소를 가리키는 자리라 문서 밖으로 나가지 못하게 한다. */
function isSafeLink(element, name, value) {
  if (name !== "src") return value.startsWith("#");
  try {
    return element.localName === "img" && FROM.includes(new URL(value, document.baseURI).protocol);
  } catch {
    return false;
  }
}

/** 실행되지 않는 문서에서 읽어, 그리는 데 쓰는 요소와 속성만 남긴다. */
function readMarkup(html) {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  for (const element of body.querySelectorAll("*")) {
    if (!TAGS.has(element.localName.toLowerCase())) {
      element.remove();
      continue;
    }
    for (const { name, value } of [...element.attributes]) {
      if (/^on/i.test(name) || name === "srcset" || (LINKS.includes(name) && !isSafeLink(element, name, value.trim()))) element.removeAttribute(name);
    }
  }
  return body.childElementCount > 0 ? [...body.childNodes] : null;
}

/** 다른 시스템의 스피너. `css`가 있으면 그 안에 가둬 페이지의 스타일과 서로 닿지 않는다. 없으면 페이지에 있는 클래스를 쓴다. */
function fromMarkup({ html, css }) {
  const nodes = readMarkup(html);
  if (!nodes) return null;
  const place = h("span", { className: "omgr-spinner-given" });
  if (!css) {
    place.append(...nodes);
    return place;
  }
  const sheet = new CSSStyleSheet();
  // 문서 전체에 두는 변수도 스피너 안에서만 쓴다.
  sheet.replaceSync(css.replace(/:root\b/g, ":host"));
  const root = place.attachShadow({ mode: "open" });
  root.adoptedStyleSheets = [sheet];
  root.append(...nodes);
  return place;
}

/** 스피너의 요소. 앱이 준 것으로 만들지 못하면 기본 모양을 쓴다. 기다리는 표시가 화면을 멈추지 않는다. */
export function makeSpinner(given) {
  try {
    if (typeof given === "function") {
      const made = given();
      if (made instanceof Node) return [h("span", { className: "omgr-spinner-own" }, made)];
    } else if (isMarkup(given)) {
      const made = fromMarkup(given);
      // 움직임을 줄인 기기에서는 멈춘 고리를 대신 보인다. 처음 장면이 비어 있는 스피너가 많다.
      if (made) return [made, h("span", { className: "omgr-spinner omgr-spinner-still" })];
    }
  } catch {
    // 아래의 기본 모양을 쓴다.
  }
  return [h("span", { className: "omgr-spinner" })];
}
