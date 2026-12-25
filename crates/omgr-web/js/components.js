// 화면 요소를 만드는 함수. 앱이 `components`로 일부만 바꿀 수 있다.
// 함수는 필요한 값을 받고 `{ element, set(changes), dispose() }`를 돌려준다. `dispose`는 없어도 된다.

import { button as plainButton, h, mark } from "./dom.js";
import { icon as drawIcon } from "./icons.js";

export const COMPONENT_NAMES = Object.freeze(["button", "input", "select", "dialog", "toast"]);

function makeButton({ label, icon, show = "text", className = "", run }, { icons, failed }) {
  const element = plainButton("", run, `omgr-button ${className}`.trim());
  const place = h("span", { className: "omgr-button-text" });
  let drawn = null;
  const set = (changes) => {
    if (changes.label !== undefined) {
      place.textContent = changes.label;
      element.setAttribute("aria-label", changes.label);
      if (show === "icon") element.title = changes.label;
    }
    if (changes.icon !== undefined && show !== "text" && changes.icon !== drawn) {
      drawn = changes.icon;
      element.querySelector(".omgr-icon")?.remove();
      if (drawn) element.prepend(drawIcon(drawn, icons, failed));
    }
    if (changes.disabled !== undefined) element.disabled = changes.disabled;
    if (changes.busy !== undefined) mark(element, "aria-busy", changes.busy);
  };
  if (show !== "icon" || !icon) element.append(place);
  set({ label, icon: icon ?? null });
  return { element, set };
}

function makeInput({ label, value = "", placeholder = "", className = "", attributes = {} }) {
  const element = h("input", { className: `omgr-input ${className}`.trim(), type: "search", "aria-label": label, placeholder, ...attributes });
  element.value = value;
  return { element, input: element, set: (changes) => { if (changes.value !== undefined) element.value = changes.value; } };
}

function makeSelect({ label = null, value = "", options, change, className = "" }) {
  const element = h("select", { className: `omgr-input ${className}`.trim(), ...(label ? { "aria-label": label } : {}), on: { change: () => change(element.value) } },
    ...options.map((option) => h("option", { value: option.value, text: option.label })));
  element.value = value;
  return { element, set: (changes) => { if (changes.value !== undefined) element.value = changes.value; } };
}

/** 표 안에 여는 창. 뒤의 표는 누르지 못하고 Tab은 창 안에서 돈다. */
function makeDialog({ label, content, close, closeLabel }) {
  const element = h("dialog", { className: "omgr-dialog", "aria-label": label },
    h("div", { className: "omgr-dialog-head" }, h("h2", { className: "omgr-dialog-title", text: label }),
      Object.assign(plainButton("×", close, "omgr-settings-close"), { ariaLabel: closeLabel })),
    h("div", { className: "omgr-dialog-body" }, content));
  element.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  // 창 밖(뒤 배경)을 누르면 닫는다.
  element.addEventListener("click", (event) => { if (event.target === element) close(); });
  element.addEventListener("keydown", (event) => event.stopPropagation());
  return {
    element,
    set({ open }) {
      if (open && !element.open) element.showModal();
      if (open === false && element.open) element.close();
    },
  };
}

const DEFAULTS = { button: makeButton, input: makeInput, select: makeSelect, dialog: makeDialog, toast: null };

/** 바꾼 함수가 던지거나 요소를 돌려주지 않으면 기본 요소를 쓴다. */
export function createComponents(given, context) {
  const made = {};
  for (const name of COMPONENT_NAMES) {
    const own = given[name];
    const base = DEFAULTS[name];
    made[name] = !own ? base && ((props) => base(props, context)) : (props) => {
      try {
        const result = own(props);
        if (name === "toast") return true;
        if (result?.element instanceof Element) return { ...result, set: (changes) => result.set?.(changes) };
        throw new TypeError(name);
      } catch (error) {
        context.failed(error);
        return base ? base(props, context) : null;
      }
    };
  }
  return made;
}
