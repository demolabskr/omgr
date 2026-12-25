// 찾기와 바꾸기. 표 바로 위의 한 줄에서 찾고, 일치한 셀을 강조하고 옮겨 다닌다.
// 검색 조건은 바꾸지 않는다. 화면에 보이는 글자에서 찾는다.

import { codeOf } from "./core.js";
import { button, h, setText } from "./dom.js";
import { createFinder } from "./find-text.js";
import { icon } from "./icons.js";
import { cellText } from "./cell-kinds.js";
import { readClip } from "./paste-values.js";

/** 입력을 멈추고 찾기까지의 시간(ms) */
const WAIT = { here: 120, server: 350 };
/** 한 번에 이어서 찾는 시간(ms). 넘으면 화면에 차례를 넘긴다. */
const SLICE = 12;
/** 옮겨 다니고 강조하는 일치의 수. 건수는 모두 센다. */
const KEPT_MOST = 50_000;

const idOf = ({ key, column }) => JSON.stringify([key, column]);
const pause = () => new Promise((resolve) => setTimeout(resolve));

export class FindLayer {
  #view;
  #open = false;
  #replacing = false;
  /** 토글과 범위 */
  #flags = { caseSensitive: false, whole: false, regex: false };
  #scope = "page";
  /** `selection`으로 찾을 셀. 옮겨 다니면 고른 범위가 풀리므로 고를 때 적어 둔다. */
  #picked = [];
  /** 찾은 셀 `{ key, column, index }`과 서버가 알린 수 */
  #matches = [];
  #total = 0;
  #at = -1;
  #ids = new Map();
  #timer = null;
  /** 자료가 바뀌어 다시 찾기까지의 기다림. 서버에도 물을지를 함께 갖는다. */
  #later = null;
  #request = null;
  /** 찾기를 시작한 셀. 글자를 고치는 동안 여기부터 찾는다. */
  #origin = null;
  /** 다른 쪽을 받은 뒤에 갈 셀 */
  #going = null;
  #busy = false;
  /** 한글을 조합하는 중이다. 초점을 옮기면 조합이 끊긴다. */
  #composing = false;
  /** 서버가 마지막으로 찾은 것 */
  #served = null;
  #parts = null;

  constructor(view) {
    this.#view = view;
  }

  get isOpen() {
    return this.#open;
  }

  get #options() {
    return this.#view.options.find;
  }

  get mayReplace() {
    const { edits, commands } = this.#view;
    return Boolean(this.#options.replace && edits && commands.connected("replace"));
  }

  /** 지금 표에서 쓸 수 있는 범위 */
  get scopes() {
    const { options, tree, permitted } = this.#view;
    // 검색 권한이 없으면 보이지 않는 행까지 찾지 않는다.
    // 커서로 이어 받으면 아직 받지 않은 행의 자리로 갈 수 없다.
    const whole = !tree && permitted.search && (options.local || (options.findCells !== null && options.paging !== "cursor"));
    const list = options.paging !== "pages";
    const usable = { selection: true, page: !list || !whole, all: whole };
    const given = this.#options.scopes.filter((name) => usable[name]);
    return given.length > 0 ? given : ["page"];
  }

  // ── 화면 ─────────────────────────────────────────────────────

  build() {
    const { t, options } = this.#view;
    const shape = (name, label, run) => {
      const element = button("", run, "omgr-button omgr-find-icon");
      element.append(icon(name, options.icons, (error) => this.#view.handlerFailed(error)));
      element.setAttribute("aria-label", label);
      element.title = label;
      return element;
    };
    const toggle = (name, text) => {
      const element = button(text, () => {
        this.#flags[name] = !this.#flags[name];
        element.setAttribute("aria-pressed", String(this.#flags[name]));
        this.#search({ jump: true });
      }, "omgr-button omgr-find-flag");
      element.setAttribute("aria-pressed", String(this.#flags[name]));
      // 단추에 낱말이 보이면 그것이 이름이다. 음성으로 부르는 이름과 보이는 글자가 같아야 한다.
      if (name !== "whole") element.setAttribute("aria-label", t(`find.${name}`));
      element.title = t(`find.${name}`);
      return element;
    };
    const kept = this.#parts;
    const text = h("input", { type: "text", className: "omgr-input omgr-find-text", autocomplete: "off", spellcheck: "false", "aria-label": t("find.text"), placeholder: t("find.text"), "data-focus": "find" });
    const next = h("input", { type: "text", className: "omgr-input omgr-find-text", autocomplete: "off", spellcheck: "false", "aria-label": t("find.next"), placeholder: t("find.next"), "data-focus": "find-next" });
    if (kept) [text.value, next.value] = [kept.text.value, kept.next.value];
    text.addEventListener("input", () => this.#schedule());
    text.addEventListener("compositionstart", () => { this.#composing = true; });
    text.addEventListener("compositionend", () => {
      this.#composing = false;
      this.#schedule();
    });
    const expand = shape("next", t("find.replace"), () => {
      this.#replacing = !this.#replacing;
      this.render();
      (this.#replacing ? next : text).focus();
    });
    const scope = h("select", { className: "omgr-input omgr-find-scope", "aria-label": t("find.scope"), on: { change: () => {
      this.#scope = scope.value;
      if (this.#scope === "selection") this.#pick();
      this.#search({ jump: true });
    } } });
    const count = h("span", { className: "omgr-find-count", role: "status" });
    const fault = h("p", { className: "omgr-find-fault", role: "alert", hidden: "", id: `${this.#view.events.gridId}-find-fault` });
    text.setAttribute("aria-describedby", fault.id);
    const one = button(t("find.one"), () => this.#replaceOne());
    const every = button(t("find.every"), () => this.#replaceAll());
    this.#parts = {
      text, next, expand, scope, count, fault, one, every,
      regex: this.#options.regex ? toggle("regex", ".*") : null,
      before: shape("up", t("find.previous"), () => this.go(-1)),
      after: shape("down", t("find.following"), () => this.go(1)),
    };
    const { regex, before, after } = this.#parts;
    this.#parts.line = h("div", { className: "omgr-find-line" }, next, one, every);
    this.element = h("div", { className: "omgr-find", role: "search", "aria-label": t("find.label"), hidden: "", on: { keydown: (event) => this.#onKey(event) } },
      expand,
      h("div", { className: "omgr-find-lines" },
        h("div", { className: "omgr-find-line" }, text, toggle("caseSensitive", "Aa"), toggle("whole", t("find.wholeMark")), regex, scope, count, before, after, shape("reset", t("find.close"), () => this.close())),
        this.#parts.line, fault));
    this.render();
    return this.element;
  }

  open({ replace = false, text = null } = {}) {
    const { cells } = this.#view;
    const first = !this.#open;
    this.#open = true;
    if (replace && this.mayReplace) this.#replacing = true;
    const { scopes } = this;
    const many = cells.snapshot.count > 1;
    if (first || !scopes.includes(this.#scope)) {
      this.#scope = many && scopes.includes("selection") ? "selection" : scopes.at(-1);
      this.#origin = cells.snapshot.current;
      this.#pick();
    }
    if (text !== null) this.#parts.text.value = text;
    this.render();
    const field = replace && this.mayReplace && !first && this.#parts.text.value !== "" ? this.#parts.next : this.#parts.text;
    field.focus();
    field.select();
    this.#search({ jump: text !== null });
  }

  close({ focus = true } = {}) {
    if (!this.#open) return;
    this.#stop();
    this.#open = false;
    this.#matches = [];
    this.#ids.clear();
    this.#at = -1;
    this.#going = null;
    this.#view.edits?.hint([]);
    this.render();
    this.paint();
    if (focus) {
      if (this.#view.cells.snapshot.current) this.#view.cells.refocus();
      else this.#view.scroll.focus({ preventScroll: true });
    }
  }

  dispose() {
    this.#stop();
  }

  #stop() {
    clearTimeout(this.#timer);
    clearTimeout(this.#later?.timer);
    this.#timer = null;
    this.#later = null;
    this.#request?.abort();
    this.#request = null;
    this.#busy = false;
  }

  #pick() {
    const { cells, rows, columns: { visible } } = this.#view;
    this.#picked = cells.areas.flatMap(({ top, left, bottom, right }) => {
      const names = visible.slice(left, right + 1);
      return Array.from({ length: bottom - top + 1 }, (_, at) => rows.keyAt(top + at)).filter((key) => key !== undefined).map((key) => ({ key, names }));
    });
  }

  /** 표를 그릴 때마다 부른다. */
  render() {
    if (!this.element) return;
    const { t, options, snapshot } = this.#view;
    if (this.#open && snapshot?.status === "denied") {
      this.close({ focus: false });
      return;
    }
    this.element.hidden = !this.#open;
    if (!this.#open) return;
    const { expand, line, scope, before, after, one, every, text, count, fault } = this.#parts;
    expand.hidden = !this.mayReplace;
    expand.setAttribute("aria-expanded", String(this.#replacing && this.mayReplace));
    line.hidden = !this.#replacing || !this.mayReplace;
    const { scopes } = this;
    if (!scopes.includes(this.#scope)) this.#scope = scopes[0];
    const picked = this.#picked.reduce((sum, { names }) => sum + names.length, 0);
    const name = (value) => (value === "selection" ? t("find.selection", { count: picked }) : value === "page" && options.paging !== "pages" ? t("find.received") : t(`find.${value}`));
    const wanted = scopes.map((value) => [value, name(value)]);
    if (scope.dataset.shown !== JSON.stringify(wanted)) {
      scope.replaceChildren(...wanted.map(([value, label]) => h("option", { value, text: label })));
      scope.dataset.shown = JSON.stringify(wanted);
    }
    scope.value = this.#scope;
    const found = this.#matches.length;
    for (const element of [before, after]) element.disabled = found === 0;
    one.disabled = this.#at < 0;
    every.disabled = found === 0 || this.#busy;
    setText(count, text.value === "" || !fault.hidden ? "" : this.#busy && found === 0 ? t("find.busy") : this.#total === 0 ? t("find.none")
      : this.#at < 0 ? t("find.count", { count: this.#total }) : t(found < this.#total ? "find.limited" : "find.place", { at: this.#at + 1, count: this.#total, limit: found }));
    if (this.#going) this.#arrive();
  }

  #fault(message = "") {
    const { fault, text } = this.#parts;
    fault.hidden = message === "";
    setText(fault, message);
    if (message === "") text.removeAttribute("aria-invalid");
    else text.setAttribute("aria-invalid", "true");
  }

  #onKey(event) {
    // 표의 단축키가 함께 실행되지 않게 한다. 찾기의 키만 넘긴다.
    const command = this.#view.cells.keymap.find(event);
    if (command === "find" || command === "replace") return;
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }
    if (event.key !== "Enter" || !event.target.matches("input")) return;
    event.preventDefault();
    if (event.target === this.#parts.next) {
      if (!event.repeat) this.#replaceOne();
    } else if (this.#timer !== null) this.#search({ jump: true });
    else this.go(event.shiftKey ? -1 : 1);
  }

  // ── 찾기 ─────────────────────────────────────────────────────

  /** 앞서 찾은 것이 지금 입력과 맞는지. 아니면 옮겨 가거나 바꾸지 않는다. */
  get #ready() {
    return this.#timer === null && !this.#busy;
  }

  #schedule() {
    this.#stop();
    this.#going = null;
    const server = this.#scope === "all" && !this.#view.options.local;
    this.#timer = setTimeout(() => this.#search({ jump: !this.#composing }), server ? WAIT.server : WAIT.here);
  }

  /** 자료나 입력이 바뀌어 다시 찾아야 한다. `fresh`면 서버에도 다시 묻는다. */
  stale({ fresh = false } = {}) {
    if (!this.#open || this.#timer !== null || this.#parts.text.value === "") return;
    if (this.#later) {
      this.#later.fresh ||= fresh;
      return;
    }
    const later = { fresh, timer: setTimeout(() => {
      this.#later = null;
      if (!later.fresh && this.#scope === "all" && !this.#view.options.local) this.#overlay();
      else this.#search({});
    }) };
    this.#later = later;
  }

  get #find() {
    return { text: this.#parts.text.value, ...this.#flags };
  }

  get #columns() {
    const { columns, columnsByKey } = this.#view;
    return columns.visible.map((key) => columnsByKey.get(key)).filter(({ cell }) => cell?.kind !== "actions");
  }

  /** 셀에 보이는 글자. 저장하지 않은 입력을 겹친다. */
  #textOf(key, row, column, { saved = false } = {}) {
    const { edits, tree, cellContext, format } = this.#view;
    const typed = saved ? null : edits?.rawText(key, column.key) ?? null;
    if (typed !== null) return typed;
    let shown = (saved ? null : edits?.shown(key, row)) ?? row;
    shown = tree?.shown(key, shown) ?? shown;
    return column.cell || column.editor ? cellText(column, shown[column.key], shown, cellContext) : format(column, shown[column.key], shown);
  }

  async #search({ jump = false }) {
    this.#stop();
    if (jump) this.#going = null;
    let finder;
    try {
      finder = createFinder(this.#find);
      this.#fault();
    } catch (error) {
      if (error.code !== "FIND_INVALID") throw error;
      this.#take([], 0);
      this.#fault(this.#view.t(error.at === null ? "find.invalid" : "find.invalidAt", { at: (error.at ?? 0) + 1 }));
      return;
    }
    if (!finder) {
      this.#take([], 0);
      return;
    }
    const request = new AbortController();
    this.#request = request;
    this.#busy = true;
    this.render();
    try {
      const { matches, total } = this.#scope === "all" && !this.#view.options.local ? await this.#ask(finder, request.signal) : await this.#scan(finder, request.signal);
      if (request.signal.aborted || this.#view.disposed) return;
      this.#busy = false;
      this.#take(matches, total, { jump });
    } catch (error) {
      if (request.signal.aborted || this.#view.disposed) return;
      this.#busy = false;
      this.#take([], 0);
      this.#fault(this.#view.t.error(codeOf(error)));
    }
  }

  /** 그 범위의 행 `[키, 행, 순번, 열]` */
  * #lines() {
    const { rows, edits, source, options, snapshot, columns } = this.#view;
    const names = this.#columns;
    if (this.#scope === "selection") {
      for (const { key, names: own } of this.#picked) {
        const row = edits?.rowFor(key) ?? rows.rowOf(key);
        if (row) yield [key, row, null, names.filter((column) => own.includes(column.key) && columns.visible.includes(column.key))];
      }
      return;
    }
    if (this.#scope === "all" && !(snapshot.pageCount !== null && snapshot.pageCount <= 1)) {
      const { top, inner, bottom } = edits?.fresh ?? { top: [], inner: [], bottom: [] };
      for (const { key, row } of [...top, ...inner]) yield [key, row, null, names];
      const found = source.resultRows(snapshot.total ?? 0);
      for (let index = 0; index < found.length; index += 1) yield [found[index][options.rowKey], found[index], index, names];
      for (const { key, row } of bottom) yield [key, row, null, names];
      return;
    }
    for (let number = 0; number < rows.count; number += 1) {
      const { key, row, index = null } = rows.entry(number) ?? {};
      if (key !== undefined && row) yield [key, row, index, names];
    }
  }

  async #scan(finder, signal) {
    const matches = [];
    let total = 0;
    let until = performance.now() + SLICE;
    for (const [key, row, index, names] of this.#lines()) {
      for (const column of names) {
        if (!finder.test(this.#textOf(key, row, column))) continue;
        total += 1;
        if (matches.length < KEPT_MOST) matches.push({ key, column: column.key, index });
      }
      if (performance.now() < until) continue;
      await pause();
      if (signal.aborted) break;
      until = performance.now() + SLICE;
    }
    return { matches, total };
  }

  async #ask(finder, signal) {
    const { options, asked, edits } = this.#view;
    const { search, filters, condition, sort } = asked;
    const names = this.#columns.map(({ key }) => key);
    const answer = await options.findCells({ query: { search, filters, condition, sort }, find: { ...this.#find, text: this.#find.text.normalize("NFC") }, columns: names, limit: this.#options.max }, { signal });
    if (signal.aborted) return { matches: [], total: 0 };
    const known = Array.isArray(answer?.matches) && Number.isSafeInteger(answer.total) && answer.total >= 0;
    if (!known || !answer.matches.every(({ key, column, index, row }) => typeof key === "string" && typeof column === "string" && Number.isSafeInteger(index) && index >= 0 && typeof row === "object" && row !== null)) throw Object.assign(new Error("findCells"), { code: "RESPONSE_INVALID" });
    const matches = answer.matches.filter(({ column }) => names.includes(column)).slice(0, this.#options.max);
    const rows = this.#view.foundRows(matches.map(({ row }) => row), answer);
    edits?.hint(matches.map(({ key }, at) => [key, rows[at]]));
    this.#served = { matches: matches.map(({ key, column, index }, at) => ({ key, column, index, given: JSON.stringify(rows[at][column] ?? null) })), total: answer.total, finder };
    return this.#merge();
  }

  /** 서버는 찾을 때의 값만 안다. 그 뒤에 고친 셀은 여기서 다시 견준다. */
  #merge() {
    const { matches, total, finder } = this.#served;
    const { edits, rows } = this.#view;
    if (!edits) return { matches, total };
    const kept = matches.filter(({ key, column, given }) => {
      if (edits.isDeleted(key)) return false;
      const now = edits.shotOf(key, column);
      return !now || (now.unread === null && JSON.stringify(now.value ?? null) === given) || finder.test(this.#textOf(key, edits.rowFor(key), this.#view.columnOf(key, column)));
    });
    const known = new Set(matches.map(idOf));
    const own = [];
    // 서버가 앞의 일부만 보냈으면 목록에 없는 셀도 건수에는 들어 있다.
    const partial = total > matches.length;
    const listed = new Set(matches.map(({ key }) => key));
    let unlisted = 0;
    for (const { key, kind, cells } of edits.rows) {
      const row = edits.rowFor(key) ?? edits.freshRow(key);
      const index = rows.indexOf(key);
      // 지금 쪽에도 서버의 답에도 없는 행은 검색 조건에 맞는지 알 수 없다.
      if (kind !== "new" && index < 0 && !listed.has(key)) continue;
      if (kind === "deleted") {
        if (partial && row) unlisted += this.#columns.filter((column) => !known.has(idOf({ key, column: column.key })) && finder.test(this.#textOf(key, row, column, { saved: true }))).length;
        continue;
      }
      for (const column of this.#columns) {
        if (!cells[column.key] || !row || known.has(idOf({ key, column: column.key }))) continue;
        if (partial && kind !== "new" && finder.test(this.#textOf(key, row, column, { saved: true }))) unlisted += 1;
        if (finder.test(this.#textOf(key, row, column))) own.push({ key, column: column.key, index: index < 0 ? matches.find((match) => match.key === key)?.index ?? null : index });
      }
    }
    const place = ({ index }) => index ?? Infinity;
    return { matches: [...kept, ...own].sort((one, other) => (place(one) === place(other) ? 0 : place(one) - place(other))), total: total - (matches.length - kept.length) - unlisted + own.length };
  }

  #overlay() {
    if (!this.#served || this.#busy) return;
    const { matches, total } = this.#merge();
    this.#take(matches, total);
  }

  /** 찾은 것을 받는다. 보던 셀이 남아 있으면 그 자리를 지킨다. */
  #take(matches, total, { jump = false } = {}) {
    const before = this.#matches[this.#at] ?? null;
    this.#matches = matches;
    this.#total = total;
    this.#ids = new Map(matches.map((match, at) => [idOf(match), at]));
    this.#at = before && !jump ? this.#ids.get(idOf(before)) ?? -1 : -1;
    if (jump && matches.length > 0) {
      const near = this.#nearest(this.#origin);
      // 글자를 치는 동안에는 다른 쪽으로 넘기지 않는다.
      if (near >= 0) this.#show(near, { keep: true });
    }
    this.render();
    this.paint();
  }

  /** 그 셀이나 그 뒤의 첫 일치 가운데 지금 화면에 있는 것. 없으면 -1이다. */
  #nearest(cell) {
    const { rows, columns: { visible } } = this.#view;
    const places = this.#places();
    const start = cell ? cell.row * visible.length + cell.column : 0;
    let first = null;
    let after = null;
    this.#matches.forEach(({ key, column }, at) => {
      const row = places.get(key) ?? places.set(key, rows.locate(key)).get(key);
      if (row < 0) return;
      const spot = row * visible.length + visible.indexOf(column);
      if (first === null || spot < first.spot) first = { at, spot };
      if (spot >= start && (after === null || spot < after.spot)) after = { at, spot };
    });
    return (after ?? first)?.at ?? -1;
  }

  /** 행마다 찾지 않도록 화면의 행을 한 번에 읽는다. */
  #places() {
    const { rows } = this.#view;
    if (this.#matches.length < 50) return new Map();
    const places = new Map(this.#matches.map(({ key }) => [key, -1]));
    for (let number = 0; number < rows.count; number += 1) {
      const key = rows.entry(number)?.key;
      if (places.has(key)) places.set(key, number);
    }
    return places;
  }

  // ── 옮겨 다니기 ───────────────────────────────────────────────

  go(step) {
    const count = this.#matches.length;
    if (count === 0) return;
    if (!this.#ready) {
      this.#search({ jump: true });
      return;
    }
    // 앞의 셀을 바꾸지 못한 까닭을 다음 셀에 남기지 않는다.
    this.#fault();
    if (this.#at < 0) {
      const near = this.#nearest(this.#view.cells.snapshot.current);
      this.#show(near >= 0 ? near : step > 0 ? 0 : count - 1);
    } else this.#show((this.#at + step + count) % count);
  }

  #show(at, { keep = false } = {}) {
    const { rows, options, snapshot } = this.#view;
    const match = this.#matches[at];
    this.#at = at;
    this.#going = null;
    if (rows.has(match.key)) this.#focus(match, keep);
    else if (match.index === null) this.#view.say(this.#view.t("editNotHere"));
    else {
      this.#going = match;
      const page = Math.floor(match.index / snapshot.query.pageSize) + 1;
      if (options.paging !== "pages") this.#view.scrollToRow(match.index);
      else if (page !== snapshot.query.page) this.#view.goTo(page);
      else this.#going = null;
    }
    this.render();
    this.paint();
  }

  /** 그 셀을 현재 셀로 하되 초점은 찾기에 둔다. */
  #focus({ key, column }, keep = false) {
    const { rows, columns, cells, host } = this.#view;
    const active = host.getRootNode().activeElement;
    const at = columns.visible.indexOf(column);
    if (at < 0) return;
    cells.focus({ row: rows.locate(key), column: at });
    if (this.element.contains(active)) active.focus({ preventScroll: true });
    if (!keep) this.#origin = cells.snapshot.current;
  }

  /** 가려던 행을 받았으면 그 셀로 간다. */
  #arrive() {
    const match = this.#going;
    if (!this.#view.rows.has(match.key) || this.#view.snapshot.status === "loading") return;
    this.#going = null;
    // 표를 그리는 도중에 셀을 옮기지 않는다.
    setTimeout(() => {
      const now = this.#matches[this.#at];
      if (!this.#view.disposed && this.#open && now && idOf(now) === idOf(match) && this.#view.rows.has(match.key)) this.#focus(match);
    });
  }

  // ── 강조 ─────────────────────────────────────────────────────

  paint() {
    for (const [, info] of this.#view.rows.drawn()) this.paintRow(info);
  }

  paintRow({ key, cells, names: visible }) {
    cells.forEach((cell, at) => {
      const found = this.#open && key !== undefined && this.#ids.size > 0 ? this.#ids.get(idOf({ key, column: visible[at] })) : undefined;
      cell.classList.toggle("omgr-found", found !== undefined);
      cell.classList.toggle("omgr-found-now", found !== undefined && found === this.#at);
    });
  }

  // ── 바꾸기 ───────────────────────────────────────────────────

  #stillMatches({ key, column }, finder) {
    const row = this.#view.edits.rowFor(key);
    const known = this.#view.columnOf(key, column);
    return !row || (known !== undefined && finder.test(this.#textOf(key, row, known)));
  }

  /** 일치한 부분을 바꾼 글자를 열에 맞춰 읽는다. */
  #next({ key, column: name }, finder) {
    const { edits, options, t } = this.#view;
    const column = this.#view.columnOf(key, name);
    const row = edits.rowFor(key);
    const at = this.#view.rows.locate(key);
    const place = { row: at < 0 ? null : at, key, column: name };
    if (!row) return { ...place, text: "", error: "source" };
    const text = finder.replace(this.#textOf(key, row, column), this.#parts.next.value);
    if (!column.editor) return { ...place, text };
    const zone = column.cell?.timeZone ?? column.format?.timeZone ?? options.region?.timeZone ?? null;
    return { ...place, text, ...readClip(column, text, { before: edits.shown(key, row)[name], locale: options.region?.number ?? options.locale, dateLocale: options.locale, timeZone: zone, words: { yes: t("cellYes"), no: t("cellNo") } }) };
  }

  async #replaceOne() {
    if (!this.#ready) {
      this.#search({ jump: true });
      return;
    }
    const match = this.#matches[this.#at];
    if (!match || !this.mayReplace) {
      if (this.#matches.length > 0) this.go(1);
      return;
    }
    const finder = createFinder(this.#find);
    // 찾은 뒤에 값이 바뀌어 더는 일치하지 않으면 다시 찾는다.
    if (!this.#stillMatches(match, finder)) {
      this.stale();
      return;
    }
    const cell = { ...this.#next(match, finder), keep: true };
    const reason = this.#view.batch.refusal(cell);
    if (reason) {
      this.#fault(this.#view.t("find.kept", { reason }));
      return;
    }
    this.#fault();
    const [at, before] = [this.#at, this.#matches];
    const active = this.#view.host.getRootNode().activeElement;
    const changed = await this.#view.batch.run({ cells: [cell], action: "replace", tell: "" });
    if (!this.#open || this.#view.disposed) return;
    if (this.element.contains(active)) active.focus({ preventScroll: true });
    // 바꾼 뒤에도 일치하는 셀이 있을 수 있어 자리로 다음을 정한다.
    if (changed > 0 && this.#ready && this.#matches === before && before.length > 1) this.#show((at + 1) % before.length);
    this.stale();
  }

  async #replaceAll() {
    if (!this.mayReplace || this.#matches.length === 0 || !this.#ready) return;
    const { max } = this.#options;
    const finder = createFinder(this.#find);
    const cells = this.#matches.slice(0, max).filter((match) => this.#stillMatches(match, finder)).map((match) => ({ ...this.#next(match, finder), keep: true }));
    const note = this.#total > cells.length ? this.#view.t("find.part", { count: cells.length, total: this.#total }) : "";
    await this.#view.batch.run({ cells, action: "replace", preview: true, note });
    if (!this.#open || this.#view.disposed) return;
    // 누른 단추는 바꿀 것이 없으면 꺼지므로 초점을 입력란에 둔다.
    this.#parts.text.focus({ preventScroll: true });
    this.stale();
  }
}
