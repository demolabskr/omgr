// 내보내기 창. CSS 하나와 라이트, 다크의 JSON을 각각 복사하거나 내려받는다.
import { h, saveBlob } from "/dist/dom.js";
import { SIDE_NAMES } from "./catalog.js";
import { safeName, SIDES, stem, toConfig, toCss } from "./model.js";

/** @returns {{ id, file, title, use, text, side }[]} */
export function outputs({ doc, themes, list, density }) {
  const name = stem(doc);
  const option = density === "standard" ? "" : `, density: "${density}"`;
  return [
    { id: "css", file: `${safeName(name)}.css`, title: "CSS, 라이트와 다크 함께", use: `createGrid(place, { …, theme: "system"${option} }) 뒤에 grid.classList.add("${safeName(name)}")`, text: toCss(doc, themes, list, density), side: null },
    ...SIDES.map((side) => {
      const config = toConfig(doc, side, list);
      const file = `${safeName(config.name)}.json`;
      return { id: side, file, title: `JSON, ${SIDE_NAMES[side]}`, use: `await loadTheme("./${file}") 뒤에 theme: ${JSON.stringify(config.name)}${option}`, text: `${JSON.stringify(config, null, 2)}\n`, side };
    }),
  ];
}

export class ExportDialog {
  #dialog;
  #saved;
  #read;

  /** `read`는 지금의 { doc, themes, list, density }를, `saved(side)`는 JSON을 가져갔음을 다룬다. */
  constructor(dialog, { read, saved }) {
    this.#dialog = dialog;
    this.#read = read;
    this.#saved = saved;
  }

  open() {
    if (this.#dialog.open) return;
    this.#dialog.replaceChildren(
      h("h2", { id: "export-title", text: "내보내기" }),
      h("p", { text: "CSS는 표에 클래스로 붙이고, JSON은 loadTheme으로 불러옵니다. 이 도구에서 다시 고치려면 JSON을 저장하세요." }),
      ...outputs(this.#read()).map((item) => this.#row(item)),
      h("form", { method: "dialog" }, h("button", { text: "닫기" })),
    );
    this.#dialog.showModal();
  }

  #row({ id, file, title, use, text, side }) {
    const state = h("p", { className: "state", role: "status" });
    const done = (words) => {
      state.textContent = words;
      if (side) this.#saved(side);
    };
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(text);
        done("복사했습니다.");
      } catch {
        state.textContent = "브라우저가 복사를 막았습니다. 내용을 펼쳐 직접 복사하세요.";
      }
    };
    const save = () => {
      saveBlob(new Blob([text], { type: id === "css" ? "text/css" : "application/json" }), file);
      done("내려받았습니다.");
    };
    return h("section", { className: "output", "data-output": id, "aria-label": title },
      h("h3", {}, h("span", { text: title }), h("code", { text: file })),
      h("div", { className: "actions" },
        h("button", { type: "button", text: "복사", "aria-label": `${file} 복사`, on: { click: copy } }),
        h("button", { type: "button", className: "primary", text: "내려받기", "aria-label": `${file} 내려받기`, on: { click: save } })),
      h("p", { className: "use" }, "쓰는 법: ", h("code", { text: use })),
      h("details", {}, h("summary", { text: "내용 보기" }), h("pre", { tabindex: "0", text })),
      state);
  }
}
