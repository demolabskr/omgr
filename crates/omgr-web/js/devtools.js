// 선택 모듈 omgr/devtools. 표의 호출, 이벤트와 시간을 모으고 상태와 경고를 보인다. 기본 진입점은 이 모듈을 읽지 않는다.

import { OmgrError } from "./core.js";
import { inspect, inspectGrid } from "./devtools-checks.js";
import { codeText, explainError, explainItem, localeFor, LOCALES } from "./devtools-messages.js";
import { DevtoolsPanel } from "./devtools-panel.js";
import { namesOf, Recorder, safePath, summarize } from "./devtools-record.js";
import { readMemory, readPluginList, readSnapshot } from "./devtools-state.js";
import { saveBlob } from "./dom.js";
import { PROBE } from "./events.js";
import { VERSION } from "./version.js";

const FORMAT = "omgr-devtools/1";
const MODES = ["development", "production"];
const MOST = 10_000;
/** 요소가 스스로 부르는 메서드 */
const LIFECYCLE = ["constructor", "connectedCallback", "disconnectedCallback"];

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

/** 개발자의 컴퓨터에서 연 페이지면 개발 모드다. 나머지는 자세한 기록을 끈다. */
export function guessMode({ protocol = "", hostname = "" } = globalThis.location ?? {}) {
  return protocol === "file:" || /^(localhost|.+\.localhost|.+\.test|127(\.\d+){3}|\[::1\])$/.test(hostname) ? "development" : "production";
}

/** 표마다 붙은 개발 도구. 다시 붙이면 앞의 것이 그 표를 놓는다. */
const owners = new WeakMap();

/** 표 하나에 건 연결. 떼면 건 것을 모두 되돌린다. */
class Tap {
  #grid;
  #recorder;
  #names = null;
  #restore = [];
  #viewRestore = [];
  /** 켜져 있는지. 앱이 덧씌워 되돌리지 못한 메서드도 이 값을 보고 그냥 지나간다. */
  on = false;

  constructor(grid, recorder, destroyed) {
    this.#grid = grid;
    this.#recorder = recorder;
    this.destroyed = destroyed;
    this.id = this.inner.id;
  }

  /** 표의 안쪽. 메서드를 거치지 않아 기록에 남지 않는다. */
  get inner() {
    return this.#grid[PROBE]();
  }

  get element() {
    return this.#grid;
  }

  get names() {
    return (this.#names ??= namesOf(this.inner));
  }

  start() {
    if (this.on) return;
    this.on = true;
    this.#wrapMethods();
    this.#grid[PROBE]({
      view: (view) => this.#watch(view),
      event: (name, detail, handlers) => this.#recorder.event(this.id, name, detail, handlers, this.names),
      render: () => {
        const done = this.#recorder.draw(this.id, "full");
        return () => done(this.#drawn());
      },
    });
  }

  stop() {
    if (!this.on) return;
    this.on = false;
    this.#grid[PROBE](null);
    for (const undo of [...this.#viewRestore.splice(0), ...this.#restore.splice(0)]) undo();
    this.#names = null;
  }

  #drawn() {
    const { view } = this.inner;
    return view ? [...view.rows.drawn()].length : 0;
  }

  /** 표를 다시 세우면 화면도 옵션도 새것이다. */
  #watch(view) {
    this.#names = null;
    for (const undo of this.#viewRestore.splice(0)) undo();
    const { source, rows } = view;
    const { local, loadRows } = view.options;
    const name = local ? (loadRows ? "loadRows" : "rows") : "loadPage";
    this.#shadow(source, "loadPage", (original) => (request, context) =>
      this.#recorder.query(this.id, name, request, context?.signal, () => original.call(source, request, context), { local }), this.#viewRestore);
    this.#shadow(rows, "onScroll", (original) => () => {
      const before = [rows.body.firstChild, rows.body.lastChild];
      const done = this.#recorder.draw(this.id, "scroll");
      original.call(rows);
      // 새로 그린 행이 없는 스크롤은 세지 않는다.
      if (before[0] !== rows.body.firstChild || before[1] !== rows.body.lastChild) done(this.#drawn());
    }, this.#viewRestore);
  }

  /** 객체의 메서드를 그 객체에서만 바꾸고 되돌리는 방법을 남긴다. */
  #shadow(target, name, make, undos) {
    const before = Object.getOwnPropertyDescriptor(target, name);
    const value = make(target[name]);
    Object.defineProperty(target, name, { value, configurable: true, writable: true, enumerable: false });
    undos.push(() => {
      // 그 뒤에 다른 코드가 바꾼 것은 건드리지 않는다.
      if (target[name] !== value) return;
      if (before) Object.defineProperty(target, name, before);
      else delete target[name];
    });
  }

  #wrapMethods() {
    let proto = Object.getPrototypeOf(this.#grid);
    while (!Object.hasOwn(proto, PROBE)) proto = Object.getPrototypeOf(proto);
    const tap = this;
    for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(proto))) {
      if (typeof value !== "function" || LIFECYCLE.includes(name)) continue;
      this.#shadow(this.#grid, name, (original) => function call(...args) {
        return tap.on ? tap.#call(name, original, this, args) : original.apply(this, args);
      }, this.#restore);
    }
  }

  #call(name, original, self, args) {
    const record = this.#recorder.call(this.id, name, args, this.names);
    let result;
    try {
      result = original.apply(self, args);
    } catch (error) {
      record.failed(error);
      throw error;
    }
    if (typeof result?.then !== "function") {
      record.done(result);
      if (name === "destroy") this.destroyed();
      return result;
    }
    // 처리하지 않은 거절을 브라우저가 그대로 알리도록 이어진 약속을 돌려준다.
    return result.then((value) => {
      record.done(value);
      return value;
    }, (error) => {
      record.failed(error);
      throw error;
    });
  }
}

class Devtools {
  #taps = new Map();
  #recorder;
  #panel = null;
  #recording = false;
  #memory = { page: null, core: null };

  constructor(grids, { mode, limit, panel, locale }) {
    this.mode = mode;
    this.#recorder = new Recorder(limit, () => this.#panel?.changed());
    this.#recording = mode === "development";
    for (const grid of grids) this.add(grid);
    const first = grids[0]?.[PROBE]().options?.locale;
    this.#panel = new DevtoolsPanel(this, { recorder: this.#recorder, place: panel instanceof Element ? panel : null, locale: locale ?? localeFor(first ?? document.documentElement.lang) });
    if (panel) this.#panel.show();
  }

  get grids() {
    return [...this.#taps.keys()];
  }

  get recording() {
    return this.#recording;
  }

  #tap(grid) {
    const tap = this.#taps.get(grid);
    check(tap, "grid");
    return tap;
  }

  /** 나중에 만든 표를 더한다. */
  add(grid) {
    check(typeof grid?.[PROBE] === "function", "grid");
    if (this.#taps.has(grid)) return;
    owners.get(grid)?.remove(grid);
    owners.set(grid, this);
    const tap = new Tap(grid, this.#recorder, () => this.remove(grid));
    this.#taps.set(grid, tap);
    if (this.#recording) tap.start();
    this.#panel?.follow(grid);
    this.#panel?.changed();
  }

  /** 표 하나만 놓는다. 앞선 기록은 남는다. */
  remove(grid) {
    const tap = this.#taps.get(grid);
    if (!tap) return;
    tap.stop();
    this.#taps.delete(grid);
    if (owners.get(grid) === this) owners.delete(grid);
    this.#panel?.leave(grid, tap.id);
    this.#panel?.changed();
  }

  log() {
    return this.#recorder.list.map(({ rev: _, ...entry }) => entry);
  }

  snapshot(grid) {
    return readSnapshot(this.#tap(grid).inner);
  }

  plugins(grid) {
    const tap = this.#tap(grid);
    return readPluginList(tap.inner, tap.names);
  }

  /** 화면에 보일 경고. 앱이 잘못 적은 옵션의 이름이 들어 있다. */
  warnings(grid) {
    const tap = this.#tap(grid);
    return inspectGrid(grid, tap.inner, this.#recorder.watched(tap.id));
  }

  idOf(grid) {
    return this.#tap(grid).id;
  }

  /** 문제 신고에 붙일 자료. `save`면 파일로 내려받는다. */
  export({ save = false } = {}) {
    const grids = this.grids.map((grid) => {
      const { names } = this.#tap(grid);
      // 모르는 옵션의 이름은 개발자가 적은 글자라 파일에는 담지 않는다.
      const warnings = this.warnings(grid).map((item) => ({ ...item, ...(item.path ? { path: safePath(item.path, names) } : {}) }));
      return { ...this.snapshot(grid), plugins: this.plugins(grid), warnings };
    });
    const { entries, draws, errors } = this.#recorder;
    const speed = {
      query: summarize(entries.filter(({ kind }) => kind === "query")),
      full: summarize(draws.filter(({ name }) => name === "full")),
      scroll: summarize(draws.filter(({ name }) => name === "scroll")),
    };
    const result = {
      format: FORMAT, version: VERSION, mode: this.mode, recording: this.#recording, madeAt: new Date().toISOString(), browser: navigator.userAgent, memory: { ...this.#memory },
      grids, errors: errors.map((item) => ({ ...item, text: Object.fromEntries(LOCALES.map((locale) => [locale, codeText(item.code, locale)])) })), speed, log: this.log(),
    };
    if (save) saveBlob(new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }), "omgr-devtools.json");
    return result;
  }

  async measureMemory() {
    this.#memory = await readMemory(this.grids.length > 0);
    return { ...this.#memory };
  }

  clear() {
    this.#recorder.clear();
  }

  pause() {
    this.#recording = false;
    for (const tap of this.#taps.values()) tap.stop();
    this.#panel?.changed();
  }

  /** 운영 모드에서는 이것을 불러야 모으기 시작한다. */
  resume() {
    this.#recording = true;
    for (const tap of this.#taps.values()) tap.start();
    this.#panel?.changed();
  }

  show() {
    this.#panel?.show();
  }

  hide() {
    this.#panel?.hide();
  }

  /** 건 것, 화면과 기록을 모두 없앤다. */
  detach() {
    for (const grid of this.grids) this.remove(grid);
    this.#panel?.dispose();
    this.#panel = null;
    this.#recording = false;
    this.#recorder.clear();
  }
}

export function attachDevtools(target, options = {}) {
  const grids = Array.isArray(target) ? target : [target];
  check(typeof options === "object" && options !== null, "devtools");
  const { mode = guessMode(), panel = mode === "development", limit = 500, locale = null } = options;
  check(MODES.includes(mode), "devtools.mode");
  check(typeof panel === "boolean" || panel instanceof Element, "devtools.panel");
  check(Number.isSafeInteger(limit) && limit > 0 && limit <= MOST, "devtools.limit");
  check(locale === null || LOCALES.includes(locale), "devtools.locale");
  for (const grid of grids) check(typeof grid?.[PROBE] === "function", "grid");
  return new Devtools(grids, { mode, panel, limit, locale });
}

/** 표를 만들지 않고 옵션을 확인한다. 고칠 것이 없으면 빈 배열이다. */
export function checkOptions(options, { locale = "ko" } = {}) {
  return inspect(options).map((item) => explainItem(item, localeFor(locale)));
}

export { explainError };
