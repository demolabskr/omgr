// 인쇄할 문서. 화면의 표를 그대로 찍지 않고, 인쇄할 행만 담은 문서를 보이지 않는 프레임에 따로 만든다.
// 화면에 그린 행만 찍히거나 앱의 스타일이 섞이는 일을 막는다. 쪽도 직접 나눠 미리보기와 인쇄한 종이가 같다.

import { OmgrError } from "./core.js";
import { h } from "./dom.js";
import { areaOf, BAND_GAP, bandRoom, pageRule, paperSize, SCALES, toPx } from "./print-model.js";
import { BASE, PAGE_NUMBER, readSetup } from "./options-print.js";
import { TablePart } from "./print-part.js";
import { drawMark, factsOf, hasMark, imagesMissing, textOf, whole } from "./watermark.js";

/** 한 쪽에 맞출 배율을 찾는 횟수 */
const TRIES = 9;
/** 한 쪽에 이어 놓는 표 사이의 간격(px) */
const PART_GAP = 24;
/** 글꼴을 기다리는 시간(ms) */
const FONTS = 3000;

// 빈 프레임은 옛 방식(quirks)으로 열려 표가 글꼴을 물려받지 않으므로 직접 물려준다.
const STYLE = `
html { color-scheme: only light; }
body { margin: 0; color: #000; background: #fff; }
h1 { margin: 0 0 0.2em; font-size: 1.3em; line-height: 1.3; }
p { margin: 0 0 0.7em; }
table { font: inherit; color: inherit; border-collapse: collapse; table-layout: fixed; }
table + table { break-before: page; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
th, td { box-sizing: border-box; padding: 0.3em 0.5em; border: 1px solid #999; line-height: 1.4; vertical-align: top; text-align: start; overflow-wrap: anywhere; white-space: pre-line; }
th { font-weight: 600; vertical-align: middle; background: #eee; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
th.group { text-align: center; }
.center { text-align: center; }
.end { text-align: end; font-variant-numeric: tabular-nums; }
`;

/** 여백까지 직접 그린 쪽. 길이는 용지의 크기를 따른다. */
const SHEET = `
.sheet { position: relative; overflow: hidden; break-after: page; }
.sheet:last-child { break-after: auto; }
.sheet > * { position: absolute; }
.part + .part { margin-top: 24px; }
.part > header { display: flow-root; }
.figure { display: block; margin: 0 auto 0.7em; }
tr.heading td { font-weight: 600; background: #f4f4f4; }
tr.subtotal td, tr.sum td { font-weight: 600; }
tr.sum td { border-top-width: 2px; }
.heading td, .omgr-fmt { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.sheet table + table { break-before: auto; }
.band { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1em; align-items: center; font-size: 11px; line-height: 1.3; color: #333; }
.band > :nth-child(2) { text-align: center; }
.band > :nth-child(3) { text-align: right; }
.band img { display: inline-block; max-width: 100%; vertical-align: middle; }
.cut { overflow: hidden; }
.differs { font-weight: 700; background: #fff3c4; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
@media screen {
  body:has(> .sheet) { background: #d8dade; }
  .sheet { margin: 0 auto 16px; background: #fff; box-shadow: 0 1px 4px rgb(0 0 0 / 0.35); }
  .sheet:last-child { margin-bottom: 0; }
}
.omgr-watermark { inset: 0; overflow: hidden; pointer-events: none; }
.omgr-watermark > div { position: absolute; inset: -50%; display: flex; flex-wrap: wrap; align-content: center; justify-content: center; gap: 70px 60px; transform: rotate(-30deg); opacity: var(--omgr-mark-opacity); }
.omgr-watermark span { display: inline-flex; align-items: center; gap: 0.5em; font-size: var(--omgr-mark-size); white-space: nowrap; }
.omgr-watermark b { font-weight: 600; }
.omgr-watermark img { height: 2em; }
`;

const BORDERS = {
  all: "", none: "th, td { border: 0; }", rows: "th, td { border-inline: 0; }",
};
const TONES = { neutral: ["#e7eaee", "#3f4854"], info: ["#dcebfd", "#0b4f9e"], success: ["#dcf3e3", "#14653a"], warning: ["#fdf0cf", "#7a4f00"], danger: ["#fde2e1", "#a3201b"] };
/** 화면의 조건부 서식을 흰 종이에 맞춘 모양. 색을 쓰지 않으면 굵기와 기호만 남긴다. */
const looks = (color) => `
.omgr-fmt[data-fmt-bold] { font-weight: 700; }
${Object.entries({ arrows: ["↓", "→", "↑"], signals: ["◆", "▲", "●"] }).map(([set, marks]) => marks.map((sign, step) => `.omgr-fmt[data-fmt-icon="${set}"][data-fmt-step="${step}"]::before { content: "${sign} "; }`).join("\n")).join("\n")}
${color ? `${Object.entries(TONES).map(([tone, [fill, text]]) => `.omgr-fmt[data-fmt-fill="${tone}"] { background: ${fill}; color: ${text}; }
.omgr-fmt[data-fmt-scale="${tone}"] { background: color-mix(in srgb, ${text} calc(var(--omgr-fmt-ratio) * 45%), #fff); }
.omgr-fmt[data-fmt-bar="${tone}"] { background: linear-gradient(to right, transparent calc(var(--omgr-fmt-from) * 100%), color-mix(in srgb, ${text} 30%, #fff) 0, color-mix(in srgb, ${text} 30%, #fff) calc(var(--omgr-fmt-to) * 100%), transparent 0); }`).join("\n")}
.omgr-fmt[data-fmt-own] { background: var(--omgr-fmt-background); }
.omgr-fmt[data-fmt-fg] { color: var(--omgr-fmt-color); }` : ""}`;

/** 인쇄 테마의 규칙. 화면의 테마와 이어지지 않는다. */
function themeRules({ background, borders, color, font }, accent) {
  return `${BORDERS[borders]}
${color ? "" : ".figure { filter: grayscale(1); }"}
${background ? "" : "th, tr.heading td { background: none; }"}
${color && background ? `th { background: color-mix(in srgb, ${accent} 16%, #fff); } tr.heading td { background: color-mix(in srgb, ${accent} 7%, #fff); }` : ""}
${looks(color)}
${font ? `body { font-family: ${font}; }` : ""}`;
}

/** 앱이 쓰는 웹 글꼴의 규칙. 다른 곳에서 받아 읽을 수 없는 스타일은 넘긴다. */
function fontRules() {
  const found = [];
  const visit = (rules, base) => {
    for (const rule of rules) {
      if (rule instanceof CSSFontFaceRule) found.push(rule.cssText.replace(/url\("([^"]+)"\)/g, (_, url) => `url("${new URL(url, base).href}")`));
      else if (rule instanceof CSSImportRule && rule.styleSheet) read(rule.styleSheet);
      else if (rule.cssRules && !(rule instanceof CSSStyleRule)) visit(rule.cssRules, base);
    }
  };
  const read = (sheet) => {
    try {
      visit(sheet.cssRules, sheet.href ?? document.baseURI);
    } catch {
      // 다른 출처의 스타일시트는 읽을 수 없다.
    }
  };
  for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) read(sheet);
  return found.join("\n");
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * 이미 만든 표 하나를 인쇄한다. 앱이 `printing.print`를 연결했으면 창을 여는 대신 문서를 넘긴다.
 * `wide`면 용지를 가로로 놓는다. 여는 순간까지 권한이 그대로인지는 `verify()`가 확인한다.
 */
export async function printTable(view, { title, table, wide, count, verify = () => {} }) {
  const { label, printing } = view.options;
  const setup = readSetup({ orientation: wide ? "landscape" : "portrait" }, printing?.setup ?? BASE, "");
  const facts = { ...factsOf(view), title, subtitle: printing?.subtitle ?? "", filters: "", count: count.toLocaleString(view.options.locale) };
  const page = new PrintPage(view, { parts: [new TablePart(table, { title, size: setup.theme.size ?? (Number.parseFloat(getComputedStyle(view.table).fontSize) || 14) })], setup, name: title || label, facts, mark: view.options.watermark?.print ?? null });
  try {
    await page.settle();
    verify();
    if (!printing?.print) {
      page.print(() => page.dispose());
      return;
    }
  } catch (error) {
    page.dispose();
    throw error;
  }
  const { html, result: { pages } } = page;
  page.dispose();
  await printing.print({ html, title: title || label, count, pages, columns: [], setup: structuredClone(setup) }, { signal: new AbortController().signal });
}

export class PrintPage {
  #view;
  #frame;
  #setup;
  #area;
  #parts;
  #css;
  #sheet;
  /** 쪽마다의 머리글과 바닥글, 워터마크에 넣을 값 */
  #facts;
  #marks;
  /** 표마다의 워터마크 `{ mark, facts }`. 표가 하나면 비어 있다. */
  #owns;
  /** 머리글과 바닥글의 높이와 본문에서 덜어 낼 높이(px) */
  #bands = { header: 0, footer: 0, top: 0, bottom: 0 };
  /** 용지마다 놓을 조각 `{ part, band, page }` */
  #sheets = [];
  /** 쪽의 수, 줄인 비율과 옆으로 나눈 수 */
  result = null;

  /** `parts`는 차례대로 놓을 표다. `facts`와 `mark`는 문서 전체의 머리글, 바닥글과 워터마크에 쓴다. */
  constructor(view, { parts, setup, name, facts = {}, mark = null, owns = [], place = null }) {
    this.#view = view;
    this.#setup = setup;
    this.#area = areaOf(setup);
    this.#parts = parts;
    this.#facts = facts;
    this.#marks = mark;
    this.#owns = new Map(parts.map((part, at) => [part, owns[at] ?? null]));
    const style = getComputedStyle(view.table);
    const accent = style.getPropertyValue("--omgr-accent").trim() || "#2563eb";
    this.#css = `${fontRules()}\n${pageRule(setup, true)}\n${STYLE}${SHEET}\nbody { font-family: ${style.fontFamily}; }\n${themeRules(setup.theme, accent)}`;
    this.#frame = h("iframe", { "aria-hidden": "true", tabindex: "-1", title: view.t("command.print") });
    Object.assign(this.#frame.style, { position: "fixed", insetInlineStart: "-100000px", top: "0", width: `${this.#area.width}px`, height: `${this.#area.height}px`, border: "0", visibility: "hidden" });
    (place ?? document.body).append(this.#frame);
    try {
      this.#open(name);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  #open(name) {
    const page = this.#frame.contentDocument;
    page.documentElement.lang = this.#view.options.locale;
    page.title = name;
    // 인라인 스타일을 막은 화면에서도 쓰도록 스타일시트를 만들어 붙인다.
    this.#sheet = new this.#frame.contentWindow.CSSStyleSheet();
    this.#sheet.replaceSync(this.#css);
    page.adoptedStyleSheets = [this.#sheet];
    const [header, footer] = ["header", "footer"].map((band) => this.#band(band, { page: 99, pages: 99 }));
    for (const band of [header, footer]) if (band) band.style.width = `${this.#area.width}px`;
    page.body.replaceChildren(...[header, footer].filter(Boolean), ...this.#parts.map((part) => part.build(this.#area.width)));
    const { margins } = this.#setup;
    const tall = (band) => band?.getBoundingClientRect().height ?? 0;
    // 글꼴의 크기는 배율을 따르지 않으므로 한 번만 잰다.
    this.#bands = { header: tall(header), footer: tall(footer), top: bandRoom(tall(header), margins.top), bottom: bandRoom(tall(footer), margins.bottom) };
    header?.remove();
    footer?.remove();
    this.#measure();
  }

  /** 쪽마다의 머리글이나 바닥글. 앱의 함수가 던지면 그 자리를 비운다. */
  #band(name, at) {
    const { footer = { center: PAGE_NUMBER }, header = null, logo = null, plain = true } = this.#view.options.printing ?? {};
    const own = this.#setup[name];
    const band = { ...{ footer, header }[name], ...own };
    if (!Object.values(band).some(Boolean) || (name === "footer" && plain && own === undefined && at.pages === 1)) return null;
    const spots = ["left", "center", "right"].map((spot) => {
      const text = band[spot] ?? "";
      if (text === "{logo}") {
        if (!logo) return h("div");
        const image = h("img", { src: whole(logo.image), alt: "" });
        image.style.height = `${logo.height}mm`;
        return h("div", {}, image);
      }
      try {
        return h("div", { text: textOf(text, { ...this.#facts, ...at }) });
      } catch (error) {
        this.#view.handlerFailed(error);
        return h("div");
      }
    });
    return h("div", { className: "band" }, ...spots);
  }

  /** 여백과 머리글, 바닥글을 뺀 본문의 높이 */
  get #space() {
    return this.#area.height - this.#bands.top - this.#bands.bottom;
  }

  /** `most`배를 넘지 않게 놓고 용지마다의 조각을 정한다. 쪽의 수를 돌려준다. */
  #lay(most) {
    for (const part of this.#parts) {
      part.space = this.#space;
      part.apply(Math.min(part.fit, most));
    }
    const sizes = this.#parts.map((part) => part.measure());
    this.#sheets = [];
    let used = 0;
    this.#parts.forEach((part, at) => {
      const from = at === 0 || part.newPage || part.across > 1 ? 0 : used + PART_GAP;
      ({ used } = part.plan(sizes[at], from));
      part.plans.forEach(({ fresh, pages }, band) => pages.forEach((_, page) => {
        if (from === 0 || fresh || band > 0 || page > 0) this.#sheets.push([]);
        this.#sheets.at(-1).push({ part, band, page });
      }));
    });
    return this.#sheets.length;
  }

  #measure() {
    const most = Math.max(...this.#parts.map(({ fit }) => fit));
    let factor = most;
    let pages = this.#lay(factor);
    if (this.#setup.scale === "page" && pages > 1) {
      let [low, high] = [SCALES[0] / 100, factor];
      pages = this.#lay(low);
      factor = low;
      for (let at = 0; pages === 1 && at < TRIES; at += 1) {
        const middle = (low + high) / 2;
        if (this.#lay(middle) === 1) low = middle;
        else high = middle;
        factor = low;
      }
      pages = this.#lay(factor);
    }
    this.result = { pages, factor: Math.min(...this.#parts.map((part) => part.factor)), across: Math.max(...this.#parts.map(({ across }) => across)) };
  }

  /** 잰 대로 쪽을 만든다. 만든 뒤에는 다시 잴 수 없다. */
  #compose() {
    const { margins } = this.#setup;
    const [width, height] = paperSize(this.#setup);
    const top = toPx(margins.top) + this.#bands.top;
    const put = (element, spot) => {
      for (const [name, value] of Object.entries({ left: toPx(margins.left), width: this.#area.width, ...spot })) element.style[name] = `${value}px`;
      return element;
    };
    const pages = this.#sheets.length;
    this.#frame.contentDocument.body.replaceChildren(...this.#sheets.map((pieces, at) => {
      const number = { page: at + 1, pages };
      const [header, footer] = [this.#band("header", number), this.#band("footer", number)];
      const sheet = h("section", { className: "sheet" },
        put(h("main", {}, ...pieces.map(({ part, band, page }) => part.draw(band, page))), { top }),
        header && put(header, { top: top - BAND_GAP - this.#bands.header }),
        footer && put(footer, { top: top + this.#space + BAND_GAP }),
        ...this.#marksOn(pieces).map(({ mark, facts }, order) => {
          const cover = drawMark(mark, facts);
          // 표마다 다른 워터마크를 한 쪽에 넣으면 어긋나게 놓는다.
          if (order > 0) cover.firstChild.style.marginTop = `${order * mark.size * 2.5}px`;
          return cover;
        }));
      // 반올림한 높이가 용지를 넘으면 빈 쪽이 생긴다.
      Object.assign(sheet.style, { width: `${width}mm`, height: `calc(${height}mm - 0.5px)` });
      return sheet;
    }));
  }

  /** 그 쪽에 깔 워터마크. 놓인 표가 꼭 넣으라고 한 것은 모두 넣는다. */
  #marksOn(pieces) {
    const usual = this.#marks && { mark: this.#marks, facts: this.#facts };
    const needed = [...new Set(pieces.map(({ part }) => part))].map((part) => this.#owns.get(part)).filter((own) => own?.mark.required);
    const apart = new Map(needed.map((own) => [JSON.stringify([textOf(own.mark.text, own.facts), own.mark.image]), own]));
    return apart.size > 0 ? [...apart.values()] : [usual].filter(Boolean);
  }

  /** 웹 글꼴을 받은 뒤에 다시 재고 쪽을 만든다. */
  async settle() {
    const { fonts } = this.#frame.contentDocument;
    if (fonts.status === "loading") {
      await Promise.race([fonts.ready, pause(FONTS)]);
      if (!this.#frame) return;
      this.#measure();
    }
    const all = [this.#marks && { mark: this.#marks, facts: this.#facts }, ...this.#owns.values()].filter((own) => own?.mark.required);
    if (all.some(({ mark, facts }) => !hasMark(mark, facts))) throw new OmgrError("PRINT_WATERMARK");
    this.#compose();
    const missing = await imagesMissing(this.#frame.contentDocument);
    // 받지 못한 워터마크나 차트를 모르고 인쇄하지 않는다. 로고는 없어도 인쇄한다.
    if (missing.some((image) => image.closest(".omgr-watermark")) && all.length > 0) throw new OmgrError("PRINT_WATERMARK");
    if (missing.some((image) => image.matches(".figure"))) throw new OmgrError("CHART_IMAGE_FAILED");
  }

  /** 놓인 자리에 쪽을 보인다. 프레임을 옮기면 내용이 사라지므로 처음부터 그 자리에 만든다. 쪽마다의 위치(px)를 돌려준다. */
  show() {
    const [width, height] = paperSize(this.#setup).map(toPx);
    const { body } = this.#frame.contentDocument;
    Object.assign(this.#frame.style, { position: "absolute", insetInlineStart: "0", top: "0", visibility: "", width: `${width}px`, height: `${body.scrollHeight}px` });
    this.#frame.tabIndex = -1;
    this.#frame.title = this.#view.t("printPreview");
    this.#frame.removeAttribute("aria-hidden");
    return { frame: this.#frame, width, height, tall: body.scrollHeight, tops: [...body.children].map((sheet) => sheet.offsetTop) };
  }

  /** 혼자서도 열리는 문서의 글자 */
  get html() {
    const page = this.#frame.contentDocument.documentElement.cloneNode(true);
    const style = [...this.#sheet.cssRules].map(({ cssText }) => cssText).join("\n").replaceAll("</", "<\\/");
    page.querySelector("head").prepend(h("meta", { charset: "utf-8" }), h("style", { text: style }));
    return `<!doctype html>\n${page.outerHTML}`;
  }

  /** 인쇄 창을 연다. 창을 닫은 뒤에 `closed`를 부른다. */
  print(closed) {
    const { contentWindow } = this.#frame;
    contentWindow.addEventListener("afterprint", closed, { once: true });
    contentWindow.focus();
    contentWindow.print();
  }

  dispose() {
    this.#frame?.remove();
    this.#frame = null;
  }
}
