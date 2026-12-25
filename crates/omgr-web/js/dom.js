// 요소를 만드는 작은 도우미. 문자열은 언제나 textContent로만 넣는다.

export function h(tag, { className, text, on, ...attributes } = {}, ...children) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  for (const [type, listener] of Object.entries(on ?? {})) element.addEventListener(type, listener);
  // 조건에 맞지 않아 만들지 않은 자식은 넘긴다.
  element.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

/** 호스트가 form으로 감싸도 제출되지 않도록 type을 항상 지정한다. */
export function button(text, run, className = "omgr-button") {
  return h("button", { type: "button", className, text, on: { click: run } });
}

/** Safari는 누른 단추에 초점을 주지 않는다. 초점이 나가면 닫히는 곳에서 단추를 쓸 수 있게 직접 준다. */
export function focusPressed(element) {
  element.addEventListener("mousedown", (event) => {
    const pressed = event.target.closest("button");
    if (event.defaultPrevented || event.button !== 0 || !pressed || pressed.disabled) return;
    event.preventDefault();
    pressed.focus({ preventScroll: true });
  });
}

/** 누를 때마다 뜻이 바뀌는 버튼. 두 번 누르거나 Enter를 누르고 있어도 다음 단계까지 넘어가지 않는다. */
export function stepButton(run, className) {
  const element = button("", (event) => { if (event.detail <= 1) run(); }, className);
  element.addEventListener("keydown", (event) => { if (event.repeat) event.preventDefault(); });
  return element;
}

/** 참일 때만 붙이는 ARIA 상태. 값이 빈 글자면 보조 기술이 거짓으로 읽는다. */
export function mark(element, name, on) {
  if (on) element.setAttribute(name, "true");
  else element.removeAttribute(name);
}

/** 같은 문구를 다시 쓰면 화면 낭독기가 거듭 읽을 수 있어 바뀐 때만 쓴다. */
export function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

/** 값에 맞는 항목을 고른다. 목록에 없는 값이면 숨기지 않고 항목을 더해 보여 준다. */
export function syncSelect(select, value) {
  if (select.value === value && select.selectedIndex >= 0) return;
  if (![...select.options].some((option) => option.value === value)) {
    select.append(h("option", { value, text: value }));
  }
  select.value = value;
}

export function isUsable(element) {
  return element.isConnected && !element.disabled && !element.closest("[hidden]");
}

/** 주소를 남겨 두는 시간(ms) */
const URL_LIFETIME = 10_000;

export function saveBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = h("a", { href: url, download: fileName, hidden: "" });
  document.body.append(link);
  link.click();
  link.remove();
  // 바로 해제하면 저장을 시작하기 전에 주소가 사라지는 브라우저가 있다.
  setTimeout(() => URL.revokeObjectURL(url), URL_LIFETIME);
}

/** 바뀐 값을 견주는 표. 좁으면 세로로 놓으므로 표로 읽히게 역할을 적는다. */
export function changeTable(names, lines) {
  return h("table", { className: "omgr-change-table", role: "table" },
    h("thead", { role: "rowgroup" }, h("tr", { role: "row" }, ...names.map((text) => h("th", { scope: "col", role: "columnheader", text })))),
    h("tbody", { role: "rowgroup" }, ...lines));
}
