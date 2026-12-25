// 고른 행을 나란히 놓고 비교하는 영역. 표 아래에 열려서 표에서 행을 더 골라 더할 수 있다.
// 볼 수 없게 된 행과 열의 값, 그 값으로 계산한 것은 다음에 그릴 때 사라진다.

import { codeOf, isAccessCode, OmgrError } from "./core.js";
import { compareRows } from "./compare-model.js";
import { button, h, saveBlob, setText } from "./dom.js";
import { openMenu } from "./menu.js";
import { printTable } from "./print-page.js";
import { drawnMark } from "./sheet-maker.js";
import { waiting } from "./veil.js";

const FLAGS = ["highlight", "hideSame", "difference"];
const MIME = { xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", csv: "text/csv" };
/** 서버 처리 표에서 고른 행을 기억해 둘 수 */
const KEPT = 100;

const strings = (value) => (Array.isArray(value) ? [...new Set(value.filter((item) => typeof item === "string"))] : []);

export class CompareLayer {
  #view;
  #option;
  #open = false;
  #keys = [];
  #base = null;
  #look;
  /** 서버 처리 표에서 지금 목록에 없는 행. 이미 가린 값이다. */
  #kept = new Map();
  /** 다시 받아도 오지 않은 행 */
  #lost = new Set();
  #work = null;
  #note = "";
  #drawn = "";

  constructor(view) {
    const { t, options } = view;
    this.#view = view;
    this.#option = options.compare;
    this.#look = this.#read({});
    this.title = h("h2", { className: "omgr-panel-title" });
    this.note = h("p", { className: "omgr-compare-note", role: "status" });
    this.body = h("div", { className: "omgr-compare-body", tabindex: "0", role: "group", "aria-label": t("compareResult"), on: { dragstart: (event) => view.clipboard.refuseDrag(event) } });
    const flag = (name) => {
      const input = h("input", { type: "checkbox", "data-focus": `compare:${name}`, on: { change: () => this.set({ [name]: input.checked }, "user") } });
      return [name, input, h("label", { className: "omgr-compare-flag" }, input, t(`compare.${name}`))];
    };
    this.flags = FLAGS.map(flag);
    const tool = (name, run) => {
      const control = button(t(`compare.${name}`), () => run(control), "omgr-button omgr-compare-tool");
      control.dataset.focus = `compare:${name}`;
      return control;
    };
    this.tools = {
      add: tool("add", () => this.add(view.pickedRows, "user")),
      turn: tool("turn", () => this.set({ orientation: this.#look.orientation === "columns" ? "rows" : "columns" }, "user")),
      print: tool("print", () => { this.print("user").catch(() => {}); }),
      export: tool("export", (control) => this.#chooseFormat(control)),
    };
    const close = button("×", () => this.close("user"), "omgr-settings-close");
    close.setAttribute("aria-label", t("compareClose"));
    this.element = h("section", { className: "omgr-compare", hidden: "", "aria-label": t("command.compare") },
      h("div", { className: "omgr-compare-head" }, this.title, ...this.flags.map(([, , label]) => label), h("span", { className: "omgr-compare-gap" }), ...Object.values(this.tools), close),
      this.note, this.body);
    this.element.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      this.close("user");
    });
  }

  get isOpen() {
    return this.#open;
  }

  has(key) {
    return this.#open && this.#keys.includes(key);
  }

  /** 저장할 상태. 행은 키만 담고 값과 계산 결과는 담지 않는다. */
  get state() {
    return { open: this.#open, keys: [...this.#keys], base: this.#base, ...this.#look };
  }

  /** 옵션의 처음 상태 */
  get initial() {
    return { open: false, keys: [], base: null, ...this.#read({}) };
  }

  /** 앱이 읽을 지금의 비교. 볼 수 없는 값은 들어 있지 않다. */
  get result() {
    const { targets, items } = this.#compute();
    return {
      ...this.state, missing: targets.filter(({ row }) => !row).map(({ key }) => key),
      items: items.map(({ column, cells, same }) => ({ column: column.key, same, cells: cells.map(({ key, seen, differs, delta, rate }, at) => ({ key, value: seen ? targets[at].row[column.key] ?? null : null, seen, differs, delta, rate: rate === "none" ? null : rate })) })),
    };
  }

  #read({ orientation, ...flags }, base = this.#option) {
    return {
      orientation: ["columns", "rows"].includes(orientation) ? orientation : base.orientation,
      ...Object.fromEntries(FLAGS.map((name) => [name, typeof flags[name] === "boolean" ? flags[name] : base[name]])),
    };
  }

  // ── 바꾸기 ───────────────────────────────────────────────────

  open(keys = this.#view.pickedRows, source = "user") {
    this.#open = true;
    this.#note = "";
    this.#keys = [];
    this.#base = null;
    this.#take(strings(keys));
    this.#changed(source);
    if (source === "user") this.body.focus({ preventScroll: true });
    this.element.scrollIntoView?.({ block: "nearest" });
  }

  close(source = "user") {
    if (!this.#open) return;
    const inside = this.element.contains(this.#view.host.getRootNode().activeElement);
    this.#open = false;
    this.#stop();
    this.#changed(source);
    if (inside) this.#view.focusCommand("compare");
  }

  toggle(source = "user") {
    if (this.#open) this.close(source);
    else this.open(undefined, source);
  }

  add(keys, source = "api") {
    if (!this.#open) {
      this.open(keys, source);
      return;
    }
    this.#note = "";
    const fresh = strings(keys).filter((key) => !this.#keys.includes(key));
    if (fresh.length === 0) this.#note = this.#view.t("comparePick");
    this.#take(fresh);
    this.#changed(source);
  }

  remove(key, source = "api") {
    if (!this.#keys.includes(key)) return;
    this.#note = "";
    this.#keys = this.#keys.filter((name) => name !== key);
    this.#kept.delete(key);
    if (this.#base === key) this.#base = this.#keys.find((name) => this.#rowFor(name)) ?? null;
    this.#changed(source);
  }

  set({ keys, base, open, ...look }, source = "api") {
    this.#note = "";
    this.#look = this.#read(look, this.#look);
    if (keys !== undefined) {
      this.#keys = [];
      this.#take(strings(keys));
    }
    if (typeof base === "string" && this.#keys.includes(base)) this.#base = base;
    if (typeof open === "boolean") this.#open = open;
    if (!this.#keys.includes(this.#base)) this.#base = this.#keys[0] ?? null;
    this.#changed(source);
  }

  #take(keys) {
    const { max } = this.#option;
    const next = [...this.#keys, ...keys];
    if (next.length > max) this.#note = this.#view.t("compareMax", { count: max });
    this.#keys = next.slice(0, max);
    this.#base ??= this.#keys[0] ?? null;
  }

  #changed(source) {
    this.#drawn = "";
    this.render();
    this.#fetch();
    this.#view.compareChanged(source);
  }

  /** 저장한 상태로 돌아간다. 행의 값은 다시 받은 것만 쓴다. */
  restore(state) {
    const { keys, base, open, ...look } = state ?? {};
    this.#stop();
    this.#look = this.#read(look);
    this.#open = open === true;
    this.#keys = strings(keys).slice(0, this.#option.max);
    this.#base = this.#keys.includes(base) ? base : this.#keys[0] ?? null;
    this.#lost.clear();
    this.#drawn = "";
    this.#note = "";
  }

  // ── 자료 ─────────────────────────────────────────────────────

  #rowFor(key) {
    const { options, source } = this.#view;
    return this.#view.rowOf(key) ?? (options.local ? source.rowOf(key) : this.#kept.get(key)) ?? null;
  }

  /** 권한이 바뀌었다. 앞선 권한으로 받은 값을 버리고 다시 받는다. */
  drop() {
    this.#stop();
    this.#kept.clear();
    this.#lost.clear();
    this.#drawn = "";
    if (this.#open) this.body.replaceChildren();
  }

  /** 사용자가 새로고침했다. 기억한 행도 다시 받는다. */
  renew() {
    if (this.#option.loadRows) this.#kept.clear();
    this.#lost.clear();
    this.#drawn = "";
  }

  /** 지워졌거나 볼 수 없게 된 행 */
  gone(keys) {
    for (const key of keys) {
      this.#kept.delete(key);
      this.#lost.add(key);
    }
    this.#drawn = "";
  }

  /** 쪽을 넘겨도 고른 행을 견줄 수 있게 지금 받은 것을 기억한다. */
  #keep() {
    const { options, pickedRows, rows } = this.#view;
    if (options.local) return;
    for (const key of new Set([...pickedRows, ...this.#keys])) {
      const row = rows.rowOf(key);
      if (!row) continue;
      this.#kept.delete(key);
      this.#kept.set(key, row);
      this.#lost.delete(key);
    }
    for (const key of this.#kept.keys()) {
      if (this.#kept.size <= KEPT) break;
      if (!this.#keys.includes(key)) this.#kept.delete(key);
    }
  }

  #stop() {
    this.#work?.abort();
    this.#work = null;
  }

  /** 지금 목록에 없는 행을 서버에서 받는다. */
  async #fetch() {
    const { loadRows } = this.#option;
    const { snapshot, options } = this.#view;
    if (this.#view.disposed || !this.#open || !loadRows || !snapshot || ["denied", "loading", "idle"].includes(snapshot.status)) return;
    const keys = this.#keys.filter((key) => !this.#rowFor(key) && !this.#lost.has(key));
    if (keys.length === 0 || this.#work) return;
    const work = new AbortController();
    this.#work = work;
    this.render();
    try {
      const answer = await loadRows({ keys }, { signal: work.signal });
      if (work.signal.aborted || this.#view.disposed) return;
      const given = Array.isArray(answer) ? { rows: answer } : answer;
      if (!Array.isArray(given?.rows)) throw new OmgrError("RESPONSE_INVALID");
      for (const row of this.#view.maskedRows(given)) if (keys.includes(row?.[options.rowKey]) && !this.#lost.has(row[options.rowKey])) this.#kept.set(row[options.rowKey], row);
    } catch (error) {
      if (work.signal.aborted || this.#view.disposed) return;
      this.#view.report(codeOf(error), error?.requestId);
      this.#note = this.#view.t("compareFailed");
    }
    for (const key of keys) if (!this.#kept.has(key)) this.#lost.add(key);
    if (this.#work === work) this.#work = null;
    this.#drawn = "";
    this.render();
  }

  // ── 계산 ─────────────────────────────────────────────────────

  /** 견줄 수 있는 열. 표에서 숨긴 열은 뺀다. */
  get columns() {
    const { columns, columnsByKey, snapshot } = this.#view;
    const wanted = this.#option.columns ?? columns.visible;
    return wanted.filter((key) => snapshot.columns.includes(key)).map((key) => columnsByKey.get(key)).filter(({ cell }) => cell?.kind !== "actions");
  }

  #unit = (column, row) => {
    const currency = column.cell?.currency;
    if (typeof currency !== "function") return null;
    try {
      return currency({ row });
    } catch {
      return row;
    }
  };

  /** `action`을 주면 그 일을 할 수 없는 값도 막는다. */
  #compute(action = null, columns = this.columns) {
    const { access } = this.#view;
    const { difference: counted } = this.#option;
    const targets = this.#keys.map((key) => ({ key, row: this.#rowFor(key) }));
    const rowAt = new Map(targets.map(({ key, row }) => [key, row]));
    const varies = action !== null && access.varies(action);
    const items = compareRows({
      columns, targets, base: this.#base, unit: this.#unit,
      blocked: (key, column) => access.masked(key, column) || (varies && (!access.allows(action, { key, row: rowAt.get(key) }) || !access.allows(action, { key, column, row: rowAt.get(key) }))),
      numeric: ({ key, type }) => type === "number" && (!Array.isArray(counted) || counted.includes(key)),
    });
    return { targets, items };
  }

  /** 막힌 값은 인쇄와 파일에서 빈칸이고, 화면에서는 표에서처럼 가린 글자다. */
  #text(column, target, seen, out) {
    if (!target.row || (out && !seen)) return "";
    return this.#view.valueText(column, target.row[column.key], target.row);
  }

  #deltaText(column, delta, row) {
    const { cellContext } = this.#view;
    const number = (value, options) => new Intl.NumberFormat(cellContext.region?.number ?? cellContext.locale, options).format(value);
    // 앱이 만든 표시 형식은 차이에 맞는지 알 수 없다.
    if (typeof column.format === "function" || !["money", "number", undefined].includes(column.cell?.kind)) return number(delta, { signDisplay: "exceptZero" });
    const size = delta < 0 ? -delta : delta;
    return `${delta > 0 ? "+" : delta < 0 ? "-" : ""}${this.#view.valueText(column, size, row)}`;
  }

  #rateText(rate) {
    const { cellContext, t } = this.#view;
    if (rate === null) return "";
    if (rate === "none") return t("compareNoRate");
    return new Intl.NumberFormat(cellContext.region?.number ?? cellContext.locale, { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" }).format(rate);
  }

  /** 화면, 인쇄와 파일이 함께 쓰는 내용 */
  #sheet({ action = null, allowed = () => true } = {}) {
    const { t } = this.#view;
    const out = action !== null;
    const columns = this.columns;
    const naming = this.#option.title ? columns.find(({ key }) => key === this.#option.title) : columns[0];
    const { targets, items } = this.#compute(action, columns.filter(allowed));
    const mayName = naming && allowed(naming) && (!out || !this.#view.access.varies(action));
    const names = targets.map((target, at) => {
      if (!target.row) return t("compareUnseen");
      const text = naming && (!out || mayName) ? this.#text(naming, target, true, false) : "";
      return text === "" ? t("compareTarget", { number: at + 1 }) : text;
    });
    // 이름으로 쓴 열은 되풀이하지 않는다. 이름이 겹치면 남겨 둔다.
    const named = mayName !== false && new Set(names).size === names.length;
    const listed = items.filter(({ column, same }) => !(named && column === naming) && !(this.#look.hideSame && same));
    return { targets, items: listed, names, hidden: items.filter(({ column, same }) => same && !(named && column === naming)).length };
  }

  // ── 그리기 ───────────────────────────────────────────────────

  render() {
    const { snapshot, t } = this.#view;
    if (!snapshot) return;
    if (snapshot.status === "denied") {
      this.drop();
      this.element.hidden = true;
      return;
    }
    this.#keep();
    this.element.hidden = !this.#open;
    if (!this.#open) {
      this.body.replaceChildren();
      this.#drawn = "";
      return;
    }
    if (this.#option.loadRows && !this.#work && this.#keys.some((key) => !this.#rowFor(key) && !this.#lost.has(key))) queueMicrotask(() => this.#fetch());
    const { targets, items, names, hidden } = this.#sheet();
    setText(this.title, t("compareTitle", { count: this.#keys.length }));
    for (const [name, input] of this.flags) input.checked = this.#look[name];
    const { tools } = this;
    tools.print.hidden = !this.#may("print");
    tools.export.hidden = this.#formats.length === 0;
    for (const name of ["print", "export", "turn"]) tools[name].disabled = targets.length < 2;
    tools.add.disabled = targets.length >= this.#option.max;
    const lostBase = this.#keys.length > 0 && !this.#work && !targets.some(({ key, row }) => key === this.#base && row);
    setText(this.note, this.#note || (lostBase ? t("compareBaseGone") : targets.length < 2 ? t("comparePick") : this.#look.hideSame && hidden > 0 ? t("compareHidden", { count: hidden }) : ""));
    this.note.hidden = this.note.textContent === "";
    const cells = items.map(({ column, cells: list }) => list.map((cell, at) => ({
      text: this.#text(column, targets[at], cell.seen, false), differs: cell.differs, ...this.#extra(column, cell, targets[at].row),
    })));
    const drawn = JSON.stringify([this.#look, this.#base, names, items.map(({ column }) => column.title), cells, targets.map(({ key, row }) => [key, Boolean(row)]), Boolean(this.#work)]);
    if (drawn === this.#drawn) return;
    this.#drawn = drawn;
    const active = this.#view.host.getRootNode().activeElement;
    const focus = this.body.contains(active) ? active.dataset.focus : null;
    const fields = items.map(({ column }) => h("th", { scope: this.#look.orientation === "columns" ? "row" : "col", text: column.title }));
    const heads = targets.map((target, at) => this.#head(target, names[at], this.#look.orientation === "columns" ? "col" : "row"));
    const boxes = cells.map((list, line) => list.map((cell) => this.#cell(cell, items[line].column)));
    const corner = h("th", { scope: "col", text: t(this.#look.orientation === "columns" ? "compareItem" : "compareTargets") });
    const lines = this.#look.orientation === "columns"
      ? [[corner, ...heads], ...boxes.map((list, line) => [fields[line], ...list])]
      : [[corner, ...fields], ...heads.map((head, at) => [head, ...boxes.map((list) => list[at])])];
    this.body.replaceChildren(...(targets.length === 0 ? [] : [h("table", { className: "omgr-compare-table", "aria-label": t("compareResult") },
      h("thead", {}, h("tr", {}, ...lines[0])), h("tbody", {}, ...lines.slice(1).map((line) => h("tr", {}, ...line))))]), ...(this.#work ? [waiting(t("status.loading"))] : []));
    this.body.classList.toggle("omgr-no-copy", !this.mayCopy());
    if (focus) ([...this.body.querySelectorAll("[data-focus]")].find((element) => element.dataset.focus === focus) ?? this.body).focus({ preventScroll: true });
  }

  #extra(column, { delta, rate }, row) {
    if (!this.#look.difference || delta === null) return { delta: "", rate: "", way: 0 };
    return { delta: this.#deltaText(column, delta, row), rate: this.#rateText(rate), way: Math.sign(Number(delta)) };
  }

  #cell({ text, differs, delta, rate, way }, column) {
    const { t } = this.#view;
    const cell = h("td", { className: `omgr-${column.align}` }, h("span", { text }));
    if (differs && this.#look.highlight) {
      cell.classList.add("omgr-compare-differs");
      cell.append(h("span", { className: "omgr-unseen", text: t("compareDiffers") }));
    }
    if (delta !== "") cell.append(h("small", { className: "omgr-compare-delta", "data-way": String(way), text: rate === "" ? delta : `${delta} (${rate})` }));
    return cell;
  }

  #head({ key, row }, name, scope) {
    const { t } = this.#view;
    const own = key === this.#base && row;
    const drop = button("×", () => this.remove(key, "user"), "omgr-compare-drop");
    drop.setAttribute("aria-label", t("compareRemove", { name }));
    drop.dataset.focus = `compare-drop:${key}`;
    const base = button(t(own ? "compareBase" : "compareMakeBase"), () => this.set({ base: key }, "user"), "omgr-compare-base");
    base.setAttribute("aria-pressed", String(Boolean(own)));
    base.setAttribute("aria-label", t("compareBaseOf", { name }));
    base.dataset.focus = `compare-base:${key}`;
    return h("th", { scope, "data-key": key, className: row ? "" : "omgr-compare-unseen" }, h("div", { className: "omgr-compare-name" }, h("span", { text: name }), drop), row ? base : null);
  }

  // ── 반출 ─────────────────────────────────────────────────────

  /** 사유나 승인을 물어야 하는 반출은 목록의 창에서 한다. */
  #free(name, permission) {
    const { access } = this.#view;
    const egress = this.#view.egress(name);
    return this.#view.permitted[permission] && !access.blocks(permission) && egress.allowed && egress.reason !== "required" && !egress.approval;
  }

  #may(name) {
    return Boolean(this.#free(name, name));
  }

  get #formats() {
    return Object.keys(MIME).filter((format) => this.#free(format, "export"));
  }

  mayCopy() {
    const { access } = this.#view;
    return !access.varies("copy") || this.#keys.every((key) => [null, ...this.columns.map((column) => column.key)].every((column) => access.allows("copy", { key, column, row: this.#rowFor(key) ?? undefined })));
  }

  /** 견준 값을 내보내기 전에 확인한다. */
  #check(name, permission) {
    const { snapshot } = this.#view;
    if (snapshot.status === "denied") throw new OmgrError("ACCESS_DENIED");
    if (!this.#free(name, permission)) throw new OmgrError(permission === "print" ? "PRINT_DENIED" : "EXPORT_DENIED");
    if (!this.#open || this.#keys.length < 2) throw new OmgrError(permission === "print" ? "PRINT_NO_ROWS" : "EXPORT_SCOPE_CHANGED");
    if (this.#keys.length > this.#view.egress(name).max) throw new OmgrError(permission === "print" ? "PRINT_LIMIT" : "EXPORT_LIMIT");
  }

  #agreed(name, detail) {
    return new Promise((resolve, reject) => {
      try {
        this.#view.events.guard(name, detail, () => resolve(true), { stop: () => resolve(false), dropped: () => resolve(false) });
      } catch (error) {
        reject(error);
      }
    });
  }

  /** 항목마다 값, 차이와 증감률을 따로 적은 줄. 파일에서 계산할 수 있게 숫자는 숫자로 둔다. */
  #lines({ targets, items }, raw) {
    const { t } = this.#view;
    return items.flatMap(({ column, cells, counted }) => {
      const value = (cell, at) => {
        const text = this.#text(column, targets[at], cell.seen, true);
        const given = targets[at].row?.[column.key];
        return raw && cell.seen && column.type === "number" && Number.isFinite(given) ? given : text;
      };
      const own = (at) => targets[at].key === this.#base;
      return [
        { title: column.title, column, cells: cells.map(value), differs: cells.map(({ differs }) => differs && this.#look.highlight) },
        ...(this.#look.difference && counted ? [
          { title: t("compareDeltaOf", { name: column.title }), column, cells: cells.map(({ delta }, at) => (delta === null ? (own(at) ? (raw ? 0 : "0") : "") : raw ? (Number.isFinite(delta) || Number.isSafeInteger(Number(delta)) ? Number(delta) : String(delta)) : this.#deltaText(column, delta, targets[at].row))) },
          // 퍼센트 글자는 파일에서 계산할 수 없으므로 수로 적고 단위는 항목의 이름에 둔다.
          { title: t(raw ? "compareRateIn" : "compareRateOf", { name: column.title }), column, cells: cells.map(({ rate }) => (rate === null ? "" : raw && rate !== "none" ? Number((rate * 100).toPrecision(12)) : this.#rateText(rate))) },
        ] : []),
      ];
    });
  }

  async print(source = "api") {
    const { audit, events, options, t } = this.#view;
    const detail = { source, scope: "compare", count: this.#keys.length };
    try {
      this.#check("print", "print");
      if (!(await this.#agreed("beforePrint", detail))) return null;
      // 확인을 기다리는 사이 바뀐 권한과 자료로 만든다.
      this.#check("print", "print");
      const sheet = this.#sheet({ action: "print", allowed: ({ printable }) => printable });
      const lines = this.#lines(sheet, false);
      const across = this.#look.orientation === "columns";
      const cell = ({ column, differs }, at, text) => h("td", { className: `${column.align}${differs?.[at] ? " differs" : ""}`, text });
      const name = (at) => `${sheet.names[at]}${sheet.targets[at].key === this.#base && sheet.targets[at].row ? ` (${t("compareBase")})` : ""}`;
      const rows = across
        ? lines.map((line) => h("tr", {}, h("th", { scope: "row", className: "start", text: line.title }), ...line.cells.map((text, at) => cell(line, at, text))))
        : sheet.targets.map((_, at) => h("tr", {}, h("th", { scope: "row", className: "start", text: name(at) }), ...lines.map((line) => cell(line, at, line.cells[at]))));
      const heads = across ? [t("compareItem"), ...sheet.targets.map((_, at) => name(at))] : [t("compareTargets"), ...lines.map(({ title }) => title)];
      const table = h("table", {}, h("thead", {}, h("tr", {}, ...heads.map((text) => h("th", { scope: "col", text })))), h("tbody", {}, ...rows));
      await printTable(this.#view, { title: `${options.label} ${t("command.compare")}`, table, wide: heads.length > 5, count: sheet.targets.length, verify: () => this.#check("print", "print") });
      audit.record("print", "started", detail);
      events.emit("print", { source, scope: "compare", count: sheet.targets.length, pages: null });
      return { count: sheet.targets.length };
    } catch (error) {
      this.#refused("print", error, detail);
      throw error;
    }
  }

  #chooseFormat(anchor) {
    const { t, options, appear } = this.#view;
    openMenu({
      anchor, label: t("compare.export"), icons: options.icons, motion: appear,
      items: this.#formats.map((format) => ({ label: t("compareFile", { format: format.toUpperCase() }), run: () => { this.export(format, "user").catch(() => {}); } })),
    });
  }

  /** 파일에 담을 시트 */
  #book(sheet) {
    const { t } = this.#view;
    const lines = this.#lines(sheet, true);
    const across = this.#look.orientation === "columns";
    const heads = across ? [t("compareItem"), ...sheet.names] : [t("compareTargets"), ...lines.map(({ title }) => title)];
    const rows = across ? lines.map(({ title, cells }) => [title, ...cells]) : sheet.names.map((name, at) => [name, ...lines.map(({ cells }) => cells[at])]);
    const wide = (text) => [...String(text)].reduce((sum, letter) => sum + (letter.codePointAt(0) > 0x2e7f ? 2 : 1), 0);
    return { sheets: [{
      name: t("command.compare"), rows,
      columns: heads.map((title, at) => ({ key: `c${at}`, title, type: "text", align: at === 0 ? "start" : "end", width: Math.min(Math.max(8, ...[title, ...rows.map((row) => row[at])].map(wide)) + 2, 60) * 7, headerStyle: { bold: true } })),
    }] };
  }

  async export(format = "xlsx", source = "api") {
    const { audit, events, files, options, t } = this.#view;
    const detail = { source, scope: "compare", count: this.#keys.length };
    try {
      if (!Object.hasOwn(MIME, format)) throw new OmgrError("OPTION_INVALID", "format");
      this.#check(format, "export");
      if (!(await this.#agreed("beforeExport", detail))) return null;
      this.#check(format, "export");
      const image = await drawnMark(this.#view, format);
      let sheet;
      let bytes;
      // 만드는 사이 권한이나 값이 바뀌었으면 만든 것을 버리고 지금 볼 수 있는 것으로 다시 만든다.
      for (let time = 0, made = null; ; time += 1) {
        sheet = this.#sheet({ action: "export", allowed: ({ exportable }) => exportable });
        const book = this.#book(sheet);
        const text = JSON.stringify(book);
        if (text === made) break;
        if (time === 3) throw new OmgrError("EXPORT_SCOPE_CHANGED");
        made = text;
        bytes = await files.run("write", { book, options: { format, ...(image ? { xlsx: { watermark: { image } } } : {}) } }, { here: true });
        this.#check(format, "export");
      }
      const name = `${options.label} ${t("command.compare")}`.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
      saveBlob(new Blob([bytes], { type: MIME[format] }), `${name}.${format}`);
      audit.record("export", "done", { ...detail, scope: `${format}:compare` });
      events.emit("export", { count: sheet.targets.length });
      return { count: sheet.targets.length };
    } catch (error) {
      this.#refused("export", error, detail);
      throw error;
    }
  }

  #refused(name, error, detail) {
    const code = codeOf(error);
    const { audit, t } = this.#view;
    audit.record(name, isAccessCode(code) || code.endsWith("_DENIED") || code.endsWith("_LIMIT") ? "denied" : "failed", { ...detail, code });
    this.#note = t.error(code);
    this.render();
  }

  dispose() {
    this.#stop();
    this.#kept.clear();
  }
}
