// 표의 셀과 행, 설정 창의 견본에 서식 모양을 입힌다. 모양은 formats.css가 정한다.
// textContent는 복사와 검색 강조가 쓰므로 속성과 CSS 변수만 바꾼다.

const ATTRIBUTES = ["data-fmt-fill", "data-fmt-own", "data-fmt-fg", "data-fmt-bold", "data-fmt-scale", "data-fmt-bar", "data-fmt-icon", "data-fmt-step", "data-fmt-label"];
const PROPERTIES = ["--omgr-fmt-background", "--omgr-fmt-color", "--omgr-fmt-ratio", "--omgr-fmt-from", "--omgr-fmt-to"];
const STEPS = ["formatStepLow", "formatStepMiddle", "formatStepHigh"];

/** 앞서 입힌 모양을 지우고 look을 입힌다. look이 없으면 지우기만 한다. */
export function paintLook(element, look, t) {
  if (element.classList.contains("omgr-fmt")) {
    element.classList.remove("omgr-fmt");
    for (const name of ATTRIBUTES) element.removeAttribute(name);
    for (const name of PROPERTIES) element.style.removeProperty(name);
  }
  if (!look) return;
  const { tone, bold, color, background, scale, bar, icon } = look;
  const set = (name, value) => element.setAttribute(name, value);
  const property = (name, value) => element.style.setProperty(name, value);
  element.classList.add("omgr-fmt");
  if (tone) set("data-fmt-fill", tone);
  if (background) {
    set("data-fmt-own", "");
    property("--omgr-fmt-background", background);
  }
  if (color) {
    set("data-fmt-fg", "");
    property("--omgr-fmt-color", color);
  }
  if (bold) set("data-fmt-bold", "");
  if (scale) {
    set("data-fmt-scale", scale.tone);
    property("--omgr-fmt-ratio", String(scale.ratio));
  }
  if (bar) {
    set("data-fmt-bar", bar.tone);
    property("--omgr-fmt-from", String(bar.from));
    property("--omgr-fmt-to", String(bar.to));
  }
  if (icon) {
    set("data-fmt-icon", icon.set);
    set("data-fmt-step", String(icon.step));
    // 화면 낭독기는 기호 대신 이 이름을 읽는다.
    set("data-fmt-label", t(STEPS[icon.step]));
  }
}
