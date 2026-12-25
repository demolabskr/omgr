// 개발 도구의 화면. 페이지와 스타일이 섞이지 않게 그림자 안에 그리고, 표의 초점과 스크롤은 건드리지 않는다.

import { codeText, explainItem, LOCALES, textsOf } from "./devtools-messages.js";
import { summarize } from "./devtools-record.js";
import { button, h, setText } from "./dom.js";

const TABS = ["log", "speed", "state", "plugins", "warnings"];
const SHOWN = ["all", "call", "event", "query", "failed"];
const LANGUAGES = { ko: "한국어", en: "English" };
const HEIGHT = 300;
const LEAST = 160;
const STEP = 24;
/** 기록이 쏟아져도 이보다 자주 고쳐 그리지 않는다(ms). */
const PACE = 250;
/** 경고는 화면의 크기까지 재므로 더 드물게 본다(ms). */
const CHECK_PACE = 1000;
const RECENT = 15;

const STYLE = `
:host { all: initial; display: block; --text: #1d2630; --muted: #55616d; --back: #ffffff; --bar: #f1f4f7; --line: #cfd6dd; --accent: #1b5a9e; --bad: #a3221a; --warn: #7a4a00; color-scheme: light; }
@media (prefers-color-scheme: dark) { :host { --text: #e2e7ec; --muted: #a7b2bd; --back: #15191e; --bar: #20262d; --line: #3a444e; --accent: #86baf3; --bad: #ff9d94; --warn: #f0c36b; color-scheme: dark; } }
:host([data-docked]) { position: fixed; inset: auto 0 0 0; z-index: 2147483000; }
:host([data-docked][data-folded]) { inset: auto 8px 8px auto; }
:host([hidden]) { display: none; }
:host(:not([data-docked])) { height: 100%; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.dock { display: flex; flex-direction: column; height: 100%; min-height: 0; color: var(--text); background: var(--back); border-top: 1px solid var(--line); font: 13px/1.5 system-ui, -apple-system, "Segoe UI", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif; }
:host([data-folded]) .dock { border: 1px solid var(--line); border-radius: 6px; }
:host(:not([data-docked])) .dock { border: 1px solid var(--line); }
.grip { flex: none; height: 7px; margin-top: -4px; cursor: ns-resize; touch-action: none; }
.grip:hover, .grip:focus-visible { background: var(--accent); outline: none; }
.bar, .tools { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 4px 8px; padding: 4px 12px; }
.bar { background: var(--bar); border-bottom: 1px solid var(--line); }
:host([data-folded]) .bar { border: 0; border-radius: 6px; }
.name { font-weight: 600; }
.gap { flex: 1; }
label { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); }
button, select { min-height: 26px; padding: 0 8px; border: 1px solid var(--line); border-radius: 4px; color: var(--text); background: var(--back); font: inherit; }
button { cursor: pointer; }
select { max-width: 220px; }
button:hover { border-color: var(--accent); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
[role=tablist] { display: flex; flex-wrap: wrap; }
[role=tab] { border-color: transparent; border-radius: 0; background: none; color: var(--muted); }
[role=tab][aria-selected=true] { color: var(--text); font-weight: 600; box-shadow: inset 0 -2px var(--accent); }
.note { flex: none; margin: 0; padding: 4px 12px; border-bottom: 1px solid var(--line); color: var(--warn); }
.body { display: flex; flex: 1; flex-direction: column; min-height: 0; }
.scroller { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 0 12px 12px; }
.scroller:focus-visible { outline-offset: -2px; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 3px 12px 3px 0; text-align: start; vertical-align: top; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; }
th { color: var(--muted); font-weight: 600; white-space: nowrap; }
.scroller > table > thead th { position: sticky; top: 0; background: var(--back); }
.number { text-align: end; white-space: nowrap; font-variant-numeric: tabular-nums; }
.fixed { white-space: nowrap; }
code { font: 12px/1.6 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.soft { color: var(--muted); }
.bad { color: var(--bad); }
.warn { color: var(--warn); }
h2 { margin: 12px 0 4px; font-size: 13px; font-weight: 600; }
h3 { margin: 12px 0 0; color: var(--muted); font-size: 13px; font-weight: 600; }
p { margin: 8px 0; }
.log { min-width: 640px; }
.log td:nth-last-child(1) { width: 42%; }
.place { width: 22%; min-width: 120px; }
.short { width: auto; min-width: min(560px, 100%); }
dl { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 0 24px; margin: 8px 0; }
dl div { display: grid; grid-template-columns: 116px 1fr; gap: 8px; padding: 3px 0; border-bottom: 1px solid var(--line); }
dt { color: var(--muted); }
dd { margin: 0; overflow-wrap: anywhere; }
@media (prefers-reduced-motion: no-preference) { button { transition: border-color 0.1s; } }
`;

export class DevtoolsPanel {
  #tools;
  #recorder;
  #place;
  #say;
  #locale;
  #host = null;
  #root = null;
  #tab = "log";
  #shown = "all";
  /** 고른 표. null이면 모두다. */
  #grid = null;
  /** 없앤 표의 식별자. 앞선 기록을 고를 수 있게 남긴다. */
  #gone = new Set();
  #height = HEIGHT;
  #folded = false;
  #timer = null;
  /** 그려 둔 기록: seq → `{ rev, row }` */
  #rows = new Map();
  /** 마지막으로 그린 내용. 같으면 다시 그리지 않아 고른 글자와 스크롤이 남는다. */
  #drawn = "";
  #found = { at: -Infinity, list: [] };
  /** 드물게 보느라 미룬 확인 */
  #later = null;
  #memory = { page: null, core: null };
  #padding = null;

  /** `place`는 넣을 요소다. 없으면 화면 아래에 붙는다. */
  constructor(tools, { recorder, place, locale }) {
    this.#tools = tools;
    this.#recorder = recorder;
    this.#place = place;
    this.#locale = locale;
    this.#say = textsOf(locale);
    for (const grid of tools.grids) this.follow(grid);
  }

  // ── 표 ───────────────────────────────────────────────────────

  /** 기록을 멈춘 동안에도 상태가 바뀌면 다시 읽는다. */
  #onState = () => this.changed();

  follow(grid) {
    for (const type of ["omgr-statechange", "omgr-error"]) grid.addEventListener(type, this.#onState);
  }

  leave(grid, id) {
    for (const type of ["omgr-statechange", "omgr-error"]) grid.removeEventListener(type, this.#onState);
    this.#gone.add(id);
  }

  /** 지금 볼 표 */
  get #grids() {
    return this.#tools.grids.filter((grid) => this.#grid === null || this.#tools.idOf(grid) === this.#grid);
  }

  /** 화면에만 쓰는 이름. 파일에는 식별자만 담는다. */
  #nameOf(grid) {
    const id = this.#tools.idOf(grid);
    const label = grid.getAttribute("aria-label") ?? grid.querySelector("table.omgr-table")?.getAttribute("aria-label");
    return label ? `${label} (${id})` : id;
  }

  // ── 열고 닫기 ─────────────────────────────────────────────────

  show() {
    if (!this.#host) this.#build();
    this.#host.hidden = false;
    this.#pad();
    this.changed();
  }

  hide() {
    if (!this.#host) return;
    this.#host.hidden = true;
    this.#pad();
  }

  dispose() {
    clearTimeout(this.#timer);
    clearTimeout(this.#later);
    this.#timer = null;
    this.#later = null;
    this.hide();
    this.#host?.remove();
    globalThis.removeEventListener("resize", this.#onResize);
    this.#host = null;
    this.#rows.clear();
  }

  #onResize = () => this.#resize(this.#height);

  /** 페이지의 끝이 패널에 가려지지 않게 그만큼 여백을 둔다. 닫으면 앞의 값으로 돌린다. */
  #pad() {
    const { style } = document.documentElement;
    const open = this.#place === null && this.#host && !this.#host.hidden;
    if (open) {
      this.#padding ??= [style.paddingBottom, style.scrollPaddingBottom];
      const size = `${this.#host.offsetHeight + (this.#folded ? 16 : 0)}px`;
      Object.assign(style, { paddingBottom: size, scrollPaddingBottom: size });
    } else if (this.#padding) {
      [style.paddingBottom, style.scrollPaddingBottom] = this.#padding;
      if (style.length === 0) document.documentElement.removeAttribute("style");
      this.#padding = null;
    }
  }

  // ── 만들기 ───────────────────────────────────────────────────

  #build() {
    this.#host = document.createElement("div");
    this.#host.dataset.omgrDevtools = "";
    this.#host.toggleAttribute("data-docked", this.#place === null);
    this.#root = this.#host.attachShadow({ mode: "open" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLE);
    this.#root.adoptedStyleSheets = [sheet];
    this.#fill();
    (this.#place ?? document.body).append(this.#host);
    if (this.#place === null) globalThis.addEventListener("resize", this.#onResize);
    this.#resize(this.#height);
  }

  /** 언어를 바꾸면 처음부터 다시 만든다. */
  #fill() {
    const say = this.#say;
    this.#rows.clear();
    this.#drawn = "";
    const select = (label, choices, value, run) => {
      const element = h("select", { "aria-label": label, on: { change: () => run(element.value) } }, ...choices.map(([name, text]) => h("option", { value: name, text })));
      element.value = value;
      return element;
    };
    this.grip = h("div", {
      className: "grip", role: "separator", tabindex: "0", "aria-orientation": "horizontal", "aria-label": say("height"), title: say("height"),
      on: { pointerdown: (event) => this.#onPress(event), keydown: (event) => this.#onGripKey(event), dblclick: () => this.#resize(HEIGHT) },
    });
    this.picker = h("select", { on: { change: () => this.#pick(this.picker.value) } });
    this.pickerBox = h("label", {}, h("span", { text: say("grid") }), this.picker);
    this.tabs = h("div", { role: "tablist", "aria-label": say("title"), on: { keydown: (event) => this.#onTabKey(event) } }, ...TABS.map((name) => {
      const tab = button(say(`tab.${name}`), () => this.#open(name), "");
      tab.id = `tab-${name}`;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-controls", "body");
      return tab;
    }));
    this.toggle = button("", () => (this.#tools.recording ? this.#tools.pause() : this.#tools.resume()), "");
    this.clearButton = button(say("clear"), () => this.#tools.clear(), "");
    this.saveButton = button(say("save"), () => this.#tools.export({ save: true }), "");
    this.saveButton.title = say("saveTitle");
    this.language = select(say("language"), LOCALES.map((name) => [name, LANGUAGES[name]]), this.#locale, (name) => this.#speak(name));
    this.fold = button("", () => this.#setFolded(!this.#folded), "");
    this.count = h("span", { className: "warn" });
    this.whole = [this.pickerBox, this.tabs, h("span", { className: "gap" }), this.toggle, this.clearButton, this.saveButton, this.language];
    this.note = h("p", { className: "note", role: "status" });
    this.kinds = h("div", { className: "tools" }, h("label", {}, h("span", { text: say("show") }), select(say("show"), SHOWN.map((name) => [name, say(`show.${name}`)]), this.#shown, (name) => {
      this.#shown = name;
      this.#redrawLog();
    })));
    this.fresh = button("", () => this.#redrawLog(), "");
    this.kinds.append(this.fresh);
    // 스크롤할 수 있는 자리는 키보드로도 닿아야 한다.
    this.scroller = h("div", { className: "scroller", tabindex: "0", on: { scroll: () => { if (this.#tab === "log" && this.#atEnd && !this.fresh.hidden) this.changed(); } } });
    this.body = h("div", { id: "body", className: "body", role: "tabpanel" }, this.kinds, this.scroller);
    this.#root.replaceChildren(h("section", { className: "dock", "aria-label": say("title"), lang: this.#locale }, this.#place === null && this.grip,
      h("header", { className: "bar" }, h("span", { className: "name", text: say("title") }), this.count, ...this.whole, this.#place === null && this.fold), this.note, this.body));
    this.#open(this.#tab);
    this.#setFolded(this.#folded);
  }

  #speak(locale) {
    this.#locale = locale;
    this.#say = textsOf(locale);
    this.#fill();
    this.#pad();
    this.language.focus();
  }

  #pick(value) {
    this.#grid = value === "" ? null : value;
    this.#drawn = "";
    this.#found.at = -Infinity;
    if (this.#tab === "log") this.#redrawLog();
    else this.#render();
  }

  #open(name) {
    this.#tab = name;
    for (const [at, tab] of [...this.tabs.children].entries()) {
      const on = TABS[at] === name;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
    }
    this.body.setAttribute("aria-labelledby", `tab-${name}`);
    this.scroller.setAttribute("aria-label", this.#say(`tab.${name}`));
    this.kinds.hidden = name !== "log";
    this.#drawn = "";
    this.scroller.replaceChildren();
    this.#found.at = -Infinity;
    if (name === "speed") this.#tools.measureMemory().then((memory) => {
      this.#memory = memory;
      this.changed();
    });
    if (name === "log") this.#redrawLog();
    else {
      this.scroller.scrollTop = 0;
      this.#render();
    }
  }

  #onTabKey(event) {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    const at = event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1 : step && (TABS.indexOf(this.#tab) + step + TABS.length) % TABS.length;
    if (at === undefined) return;
    event.preventDefault();
    this.#open(TABS[at]);
    this.tabs.children[at].focus();
  }

  // ── 자리와 높이 ───────────────────────────────────────────────

  get #most() {
    return Math.max(Math.floor(globalThis.innerHeight * 0.8), LEAST);
  }

  #resize(height) {
    if (this.#place !== null) return;
    this.#height = Math.max(Math.round(height), LEAST);
    const now = Math.min(this.#height, this.#most);
    this.#host.style.height = this.#folded ? "" : `${now}px`;
    this.grip.setAttribute("aria-valuemin", String(LEAST));
    this.grip.setAttribute("aria-valuemax", String(this.#most));
    this.grip.setAttribute("aria-valuenow", String(now));
    this.#pad();
  }

  #setFolded(folded) {
    this.#folded = folded;
    this.#host.toggleAttribute("data-folded", folded);
    for (const element of [this.grip, this.body, ...this.whole]) element.hidden = folded;
    this.fold.textContent = this.#say(folded ? "expand" : "collapse");
    this.fold.setAttribute("aria-expanded", String(!folded));
    this.#resize(this.#height);
    this.#render();
  }

  #onGripKey(event) {
    const step = { ArrowUp: STEP, ArrowDown: -STEP }[event.key];
    if (step !== undefined) this.#resize(Math.min(this.#height, this.#most) + step);
    else if (event.key === "Home") this.#resize(LEAST);
    else if (event.key === "End") this.#resize(this.#most);
    else return;
    event.preventDefault();
  }

  #onPress(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    const { grip } = this;
    const [height, y] = [this.#host.offsetHeight, event.clientY];
    grip.setPointerCapture(event.pointerId);
    const move = ({ clientY }) => this.#resize(Math.min(height + y - clientY, this.#most));
    const end = () => {
      grip.removeEventListener("pointermove", move);
      for (const type of ["pointerup", "pointercancel"]) grip.removeEventListener(type, end);
    };
    grip.addEventListener("pointermove", move);
    for (const type of ["pointerup", "pointercancel"]) grip.addEventListener(type, end);
  }

  // ── 그리기 ───────────────────────────────────────────────────

  /** 기록이 바뀌었다. 표가 일하는 동안 끼어들지 않게 모아서 그린다. */
  changed() {
    if (!this.#host || this.#host.hidden || this.#timer !== null) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#render();
    }, PACE);
  }

  #render() {
    if (!this.#host || this.#host.hidden) return;
    const { grids, recording, mode } = this.#tools;
    const say = this.#say;
    this.#check();
    const count = this.#found.list.reduce((sum, { items }) => sum + items.length, 0);
    // 접어 두어도 고칠 것이 있는지 보인다.
    setText(this.count, this.#folded && count > 0 ? say("warningCount", { count }) : "");
    if (this.#folded) {
      this.note.hidden = true;
      return;
    }
    setText(this.tabs.children[TABS.indexOf("warnings")], count > 0 ? `${say("tab.warnings")} (${count})` : say("tab.warnings"));
    setText(this.toggle, say(recording ? "pause" : "resume"));
    setText(this.note, grids.length === 0 && this.#gone.size === 0 ? say("noGrid") : recording ? "" : say(mode === "production" ? "production" : "paused"));
    this.note.hidden = this.note.textContent === "";
    this.#renderPicker(grids);
    if (this.#tab === "log") this.#renderLog();
    else {
      const [data, draw] = { speed: () => this.#speed(), state: () => this.#state(), plugins: () => this.#plugins(), warnings: () => this.#warnings() }[this.#tab]();
      const drawn = JSON.stringify(data);
      if (drawn !== this.#drawn) {
        this.#drawn = drawn;
        this.scroller.replaceChildren(...draw());
      }
    }
  }

  #renderPicker(grids) {
    const choices = [...grids.map((grid) => [this.#tools.idOf(grid), this.#nameOf(grid)]), ...[...this.#gone].filter((id) => !grids.some((grid) => this.#tools.idOf(grid) === id)).map((id) => [id, this.#say("gone", { name: id })])];
    const wanted = JSON.stringify(choices);
    this.pickerBox.hidden = choices.length < 2;
    if (this.picker.dataset.choices === wanted) return;
    this.picker.dataset.choices = wanted;
    this.picker.replaceChildren(h("option", { value: "", text: this.#say("allGrids") }), ...choices.map(([value, text]) => h("option", { value, text })));
    this.picker.value = this.#grid ?? "";
  }

  #check() {
    const now = performance.now();
    if (now - this.#found.at < CHECK_PACE) {
      // 뜸해진 뒤에도 마지막 상태로 한 번 더 본다.
      this.#later ??= setTimeout(() => {
        this.#later = null;
        this.changed();
      }, CHECK_PACE);
      return;
    }
    this.#found = { at: now, list: this.#grids.map((grid) => ({ grid, items: this.#tools.warnings(grid) })) };
  }

  // ── 기록 ─────────────────────────────────────────────────────

  #matches({ grid, kind, code, outcome }) {
    if (this.#grid !== null && grid !== this.#grid) return false;
    if (this.#shown === "failed") return Boolean(code) || ["failed", "blocked"].includes(outcome);
    return this.#shown === "all" || kind === this.#shown;
  }

  get #atEnd() {
    const { scrollTop, clientHeight, scrollHeight } = this.scroller;
    return scrollHeight - scrollTop - clientHeight < 8;
  }

  #redrawLog() {
    this.#rows.clear();
    this.table = null;
    this.scroller.replaceChildren();
    this.#renderLog();
  }

  /** 끝을 보고 있을 때만 이어 붙인다. 위를 읽고 있으면 줄을 더하거나 빼지 않아 보던 자리가 움직이지 않는다. */
  #renderLog() {
    const say = this.#say;
    const list = this.#recorder.entries.filter((entry) => this.#matches(entry));
    const following = this.#atEnd || !this.table;
    if (list.length === 0) {
      this.#rows.clear();
      this.table = null;
      this.fresh.hidden = true;
      this.scroller.replaceChildren(h("p", { className: "soft", text: say(this.#recorder.entries.length === 0 ? "noEntries" : "noMatch") }));
      return;
    }
    const waiting = list.filter(({ seq }) => !this.#rows.has(seq));
    for (const entry of list) {
      const drawn = this.#rows.get(entry.seq);
      if (!drawn || drawn.rev === entry.rev) continue;
      const row = this.#logRow(entry);
      drawn.row.replaceWith(row);
      this.#rows.set(entry.seq, { rev: entry.rev, row });
    }
    this.fresh.hidden = following || waiting.length === 0;
    if (!following) {
      setText(this.fresh, say("newEntries", { count: waiting.length }));
      return;
    }
    if (!this.table) {
      this.table = h("tbody");
      const head = ["time", "kind", "what", "took", "result"].map((name) => h("th", { scope: "col", className: ["time", "took"].includes(name) ? "number" : "", text: say(name) }));
      this.scroller.replaceChildren(h("table", { className: "log" }, h("thead", {}, h("tr", {}, ...head)), this.table));
    }
    const kept = new Set(list.map(({ seq }) => seq));
    for (const [seq, { row }] of this.#rows) if (!kept.has(seq)) {
      row.remove();
      this.#rows.delete(seq);
    }
    for (const entry of waiting) {
      const row = this.#logRow(entry);
      this.#rows.set(entry.seq, { rev: entry.rev, row });
      this.table.append(row);
    }
    this.scroller.scrollTop = this.scroller.scrollHeight;
  }

  #logRow(entry) {
    const say = this.#say;
    const { at, kind, grid, outcome, code } = entry;
    const several = this.#grid === null && this.#tools.grids.length + this.#gone.size > 1;
    const tone = code || outcome === "failed" ? "bad" : outcome === "blocked" ? "warn" : ["replaced", "aborted", "running"].includes(outcome) ? "soft" : "";
    return h("tr", {},
      h("td", { className: "number soft", text: (at / 1000).toFixed(3) }),
      h("td", { className: "fixed", text: say(`kind.${kind}`) }),
      h("td", {}, h("code", { text: this.#what(entry) }), several && h("span", { className: "soft", text: ` ${grid}` })),
      h("td", { className: "number", text: this.#ms(entry.ms) }),
      h("td", { className: tone, text: this.#outcome(entry) }));
  }

  #number(value) {
    return new Intl.NumberFormat(this.#locale).format(value);
  }

  #ms(value) {
    return value === null ? "–" : `${this.#number(value)}ms`;
  }

  #argument({ type, name, names, count }) {
    const say = this.#say;
    if (names) {
      const rest = count - names.length;
      return [...names.map((item) => (type === "columns" ? say("arg.columns", { name: item }) : item)), ...(rest > 0 ? [say("arg.unnamed", { count: rest })] : [])].join(", ") || say("arg.none");
    }
    if (name !== undefined) return say.optional(`arg.${type}`).includes("{name}") ? say(`arg.${type}`, { name }) : name;
    return say(`arg.${type}`, { count });
  }

  #what({ kind, name, args = [], detail = {}, result }) {
    const say = this.#say;
    if (kind === "call") return `${name}(${args.map((item) => this.#argument(item)).join(", ")})${result === undefined ? "" : ` → ${result}`}`;
    if (kind === "query") return detail.page === undefined ? name : `${name} (${say("pageOf", detail)})`;
    const { source, kind: sort, column, event, plugin, ...rest } = detail;
    const parts = [source, event, sort, column && say("arg.column", { name: column }), plugin && say("arg.plugin", { name: plugin }), ...Object.entries(rest).map(([field, value]) => `${field} ${typeof value === "number" ? this.#number(value) : value}`)];
    const text = parts.filter(Boolean).join(", ");
    return text ? `${name} (${text})` : name;
  }

  #outcome({ kind, outcome, code, path, handlers, waited, rows, total, times }) {
    const say = this.#say;
    const parts = [kind === "event" && outcome === "sent" ? (handlers > 0 ? say("handlers", { count: handlers }) : say("noHandlers")) : say(`outcome.${outcome}`)];
    if (code) parts.push(path ? `${code} ${path}` : code);
    if (waited) parts.push(say("waited"));
    if (kind === "query" && Number.isFinite(rows)) parts.push(Number.isFinite(total) ? say("rowsOf", { rows, total }) : say("rowsOnly", { rows }));
    if (times > 1) parts.push(say("times", { count: times }));
    return parts.join(" · ");
  }

  // ── 성능, 상태, 플러그인과 경고 ────────────────────────────────

  #tableOf(head, rows, className = "") {
    return h("table", { className }, h("thead", {}, h("tr", {}, ...head.map(([text, tone = ""]) => h("th", { scope: "col", className: tone, text })))),
      h("tbody", {}, ...rows.map((cells) => h("tr", {}, ...cells.map(([content, tone = ""]) => h("td", { className: tone }, ...[content].flat().map((part) => (part instanceof Node ? part : String(part)))))))));
  }

  /** 표가 여럿이면 표마다 제목을 단다. */
  #each(make) {
    const grids = this.#grids;
    if (grids.length === 0) return [h("p", { className: "soft", text: this.#say("noGrid") })];
    return grids.flatMap((grid) => [grids.length > 1 && h("h2", { text: this.#nameOf(grid) }), ...make(grid)].filter(Boolean));
  }

  #speed() {
    const say = this.#say;
    const mine = ({ grid }) => this.#grid === null || grid === this.#grid;
    const entries = this.#recorder.entries.filter(mine);
    const draws = this.#recorder.draws.filter(mine);
    const kinds = {
      query: summarize(entries.filter(({ kind }) => kind === "query")), full: summarize(draws.filter(({ name }) => name === "full")),
      scroll: summarize(draws.filter(({ name }) => name === "scroll")), event: summarize(entries.filter(({ kind, handlers, waited }) => kind === "event" && handlers > 0 && !waited)),
    };
    const recent = [...entries.filter(({ kind }) => kind === "query"), ...draws].sort((one, other) => other.seq - one.seq).slice(0, RECENT);
    const size = (bytes) => (bytes === null ? say("memory.none") : `${this.#number(Math.round(bytes / 104857.6) / 10)}MB`);
    return [[kinds, recent.map(({ seq, rev }) => [seq, rev]), this.#memory], () => [
      Object.values(kinds).every((found) => found === null) ? h("p", { className: "soft", text: say("noSpeed") })
        : this.#tableOf([[say("speedKind")], ...["count", "last", "median", "high", "most", "rows"].map((name) => [say(name), "number"])], Object.entries(kinds).filter(([, found]) => found).map(([name, found]) => [
          [say(`speed.${name}`)], [this.#number(found.count), "number"], ...["last", "median", "high", "most"].map((field) => [this.#ms(found[field]), "number"]), [found.rows === null ? "–" : this.#number(found.rows), "number"],
        ]), "short"),
      h("p", { className: "soft", text: say("speedNote") }),
      h("h2", { text: say("memory") }),
      h("table", { className: "short" }, h("tbody", {}, ...["page", "core"].map((name) => h("tr", {}, h("th", { scope: "row", text: say(`memory.${name}`) }), h("td", { className: "number", text: size(this.#memory[name]) }))))),
      h("p", { className: "soft", text: say("memory.both") }),
      ...(recent.length === 0 ? [] : [h("h2", { text: say("recent") }), this.#tableOf([[say("time"), "number"], [say("speedKind")], [say("took"), "number"], [say("rows"), "number"]], recent.map((entry) => [
        [(entry.at / 1000).toFixed(3), "number soft"], [say(`speed.${entry.kind === "draw" ? entry.name : "query"}`)], [this.#ms(entry.ms), "number"], [Number.isFinite(entry.rows) ? this.#number(entry.rows) : "–", "number"],
      ]), "short")]),
    ]];
  }

  #state() {
    const states = this.#grids.map((grid) => this.#tools.snapshot(grid));
    return [states, () => this.#each((grid) => this.#stateOf(this.#tools.snapshot(grid)))];
  }

  #stateOf(state) {
    const say = this.#say;
    const count = (value) => (value === null ? "–" : this.#number(value));
    const names = (list) => (list.length === 0 ? say("none") : list.join(", "));
    const facts = state.features ? [["source", say(`source.${state.source}`)], ["paging", state.paging], ["features", names(state.features)], ["look", [state.look.layout, state.look.theme, state.look.density, state.look.locale].join(", ")]] : [];
    if (state.attached) {
      const { rows, columns, permissions } = state;
      facts.unshift(["status", `${state.status} (${say(`status.${state.status}`)})`], ...(state.error ? [["error", `${state.error}: ${codeText(state.error, this.#locale)}`, "bad"]] : []),
        ["total", state.matched === null || state.matched === state.total ? count(state.total) : `${count(state.total)} (${count(state.matched)})`], ["page", say("pageOf", state)],
        ["selected", state.selectedAll ? say("selectedAll", { count: state.selected }) : count(state.selected)], ["search", say(state.search ? "yes" : "no")], ["filters", count(state.filters)], ["conditions", count(state.conditions)],
        ["sort", names(state.sort.map(({ column, direction }) => `${column} ${direction}`))], ["columns", say("columnsOf", columns)], ["drawn", say(rows.virtual ? "drawnPart" : "drawnAll", { count: rows.drawn })], ["received", count(rows.received)]);
      if (rows.kept !== null) facts.push(["kept", count(rows.kept)]);
      if (state.unsaved !== null) facts.push(["unsaved", count(state.unsaved)]);
      const refused = Object.keys(permissions).filter((name) => !permissions[name]);
      facts.push(["allowed", names(Object.keys(permissions).filter((name) => permissions[name]))], ["refused", names(refused), refused.length > 0 ? "warn" : ""], ["connection", state.connection]);
    }
    facts.push(["version", state.version]);
    return [!state.attached && h("p", { className: "warn", text: say("detached") }), h("dl", {}, ...facts.map(([name, text, tone = ""]) => h("div", {}, h("dt", { text: say(`state.${name}`) }), h("dd", { className: tone, text }))))].filter(Boolean);
  }

  #plugins() {
    const say = this.#say;
    const lists = this.#grids.map((grid) => this.#tools.plugins(grid));
    return [lists, () => this.#each((grid) => {
      const list = this.#tools.plugins(grid);
      if (list.length === 0) return [h("p", { className: "soft", text: say("noPlugins") })];
      return [this.#tableOf(["id", "version", "status", "requiredBy", "uses", "code"].map((name) => [say(`plugin.${name}`)]), list.map(({ id, version, status, requiredBy, uses, code, path }) => [
        [h("code", { text: id })], [version], [say(`plugin.${status}`), status === "failed" ? "bad" : status === "disabled" ? "soft" : ""], [requiredBy.join(", ") || "–"],
        [uses.length === 0 ? "–" : `${say("usesCount", { count: uses.length })}: ${uses.join(", ")}`], [code ? [h("code", { text: path ? `${code} ${path}` : code }), h("div", { text: codeText(code, this.#locale) })] : "–"],
      ]))];
    })];
  }

  #warnings() {
    const say = this.#say;
    const { errors } = this.#recorder;
    const shown = errors.filter(({ grid }) => this.#grid === null || grid === this.#grid);
    const other = LOCALES.find((name) => name !== this.#locale);
    const items = this.#found.list.map(({ grid, items: list }) => [this.#tools.grids.includes(grid) ? this.#tools.idOf(grid) : "", list]);
    return [[items, shown], () => [
      h("h2", { text: say("found") }),
      ...this.#found.list.flatMap(({ grid, items: list }) => (list.length === 0 ? [] : [this.#found.list.length > 1 && this.#tools.grids.includes(grid) && h("h3", { text: this.#nameOf(grid) }), this.#tableOf([[say("kind")], [say("place")], [say("what")]], list.map((item) => {
        const { code, level, path, text, hint } = explainItem(item, this.#locale);
        return [[say(`level.${level}`), `fixed ${level === "error" ? "bad" : "warn"}`], [path ? h("code", { text: path }) : "–", "place"], [[h("div", { text }), hint && h("div", { className: "soft", text: hint }), h("code", { className: "soft", text: code })].filter(Boolean)]];
      }))])).filter(Boolean),
      ...(this.#found.list.every(({ items: list }) => list.length === 0) ? [h("p", { className: "soft", text: say("noWarnings") })] : []),
      h("h2", { text: say("errors") }),
      shown.length === 0 ? h("p", { className: "soft", text: say("noErrors") }) : this.#tableOf([[say("plugin.code")], [say("what")], [say("place")], [say("at")]], shown.map(({ code, path, kind, name }) => [
        // 문제를 넘겨받는 사람의 언어가 다를 수 있어 두 언어로 적는다.
        [h("code", { className: "bad", text: code }), "fixed"], [[h("div", { text: codeText(code, this.#locale) }), h("div", { className: "soft", lang: other, text: codeText(code, other) })]], [path ? h("code", { text: path }) : "–"], [`${say(`kind.${kind}`)} ${name}`],
      ])),
    ]];
  }
}
