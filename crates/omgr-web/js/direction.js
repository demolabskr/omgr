// 글을 쓰는 방향. 오른쪽에서 왼쪽으로 쓰는 언어에서는 열의 차례, 스크롤과 좌우 화살표가 거울처럼 바뀐다.

/** 오른쪽에서 왼쪽으로 쓰는 언어 */
const RTL = new Set(["ar", "arc", "ckb", "dv", "fa", "he", "iw", "ku", "nqo", "ps", "sd", "syr", "ug", "ur", "yi"]);
/** 여느 언어를 그 글자로 적은 것. 우즈베크어를 아랍 글자로 적으면 `uz-Arab`이다. */
const SCRIPTS = new Set(["arab", "hebr", "nkoo", "syrc", "thaa", "adlm", "rohg"]);

export const DIRECTIONS = Object.freeze(["auto", "ltr", "rtl"]);

export function directionOf(locale) {
  const [language, ...rest] = String(locale).toLowerCase().split("-");
  // 한 글자 뒤는 숫자의 모양 같은 덧붙임이다. `en-u-nu-arab`은 아랍 숫자를 쓰는 영어다.
  const end = rest.findIndex((part) => part.length === 1);
  const script = (end < 0 ? rest : rest.slice(0, end)).find((part) => /^[a-z]{4}$/.test(part));
  return (script ? SCRIPTS.has(script) : RTL.has(language)) ? "rtl" : "ltr";
}

export const isRtl = (element) => getComputedStyle(element).direction === "rtl";

/** 줄의 시작에서 스크롤한 거리. 오른쪽에서 시작하는 표의 `scrollLeft`는 0에서 줄어든다. */
export const scrolled = (scroll) => Math.abs(scroll.scrollLeft);

export function scrollFrom(scroll, distance) {
  scroll.scrollLeft = isRtl(scroll) ? -distance : distance;
}
