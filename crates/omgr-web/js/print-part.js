// 인쇄할 표 하나. 제목, 차트, 열 묶음마다의 표를 만들고 쪽마다 놓을 조각을 정한다.

import { cellText } from "./cell-kinds.js";
import { h } from "./dom.js";
import { paintLook } from "./format-paint.js";
import { applyFormats } from "./format-rules.js";
import { headingText } from "./outline.js";
import { bandsOf, headOf, sheetsOf, stretch } from "./print-model.js";
import { levelsFor } from "./tree-layer.js";

/** 차트가 차지할 수 있는 높이의 몫. 첫 행까지는 같은 쪽에 놓을 자리를 남긴다. */
const FIGURE_SHARE = 0.55;
/** 글자가 들어가는 줄의 높이. 인쇄 문서의 스타일과 같다. */
const LINE = 1.4;
const PADDING = 0.6;
/** 쪽의 합계를 다시 재는 횟수 */
const TURNS = 3;

const tall = (element) => element?.getBoundingClientRect().height ?? 0;

/** 한 쪽에 다 들어가면 그 행을, 이어지는 행이면 이 쪽에 보일 만큼만 담은 행을 돌려준다. */
function pieceOf(line, { top, height, cut }) {
  if (!cut) return line;
  const copy = line.cloneNode(true);
  copy.style.height = "";
  for (const cell of copy.cells) {
    const text = h("div", { text: cell.textContent });
    text.style.marginTop = `${-top}px`;
    const box = h("div", { className: "cut" }, text);
    box.style.height = `${height}px`;
    cell.replaceChildren(box);
  }
  return copy;
}

export class PrintPart {
  #view;
  #columns;
  #lines;
  #count;
  #setup;
  #blank;
  #widths;
  #pinned;
  #size;
  #breaks;
  #keep;
  #levels;
  #looks = null;
  #tables = [];
  #area = 0;
  #fixed;
  /** 용지 너비에 맞춘 배율 */
  fit = 1;
  /** 쪽마다 놓을 조각. 열 묶음마다 하나다. */
  plans = [];

  /**
   * `lines`는 `outline`이 돌려준 줄이고 `count`가 더 크면 견본이다. `blank(row, column)`이 참인 셀은 비운다.
   * `figures`는 표 위에 차례로 놓을 그림 `{ src, width, height }`다. `widths`는 화면과 다르게 할 열의 너비(px)다.
   */
  constructor(view, { columns, lines, count = lines.length, setup, title, note, blank = () => false, figures = [], newPage = false }) {
    this.#view = view;
    this.#columns = columns;
    this.#lines = lines;
    this.#count = count;
    this.#setup = setup;
    this.#blank = blank;
    this.newPage = newPage;
    const { visible, positions: { starts }, snapshot: { left } } = view.columns;
    const { widths: given } = view.options.printing ?? {};
    this.#widths = columns.map(({ key, width }) => {
      const at = visible.indexOf(key);
      return given?.[key] ?? (Math.max((starts[at + 1] ?? 0) - (starts[at] ?? 0), 0) || (typeof width === "number" ? width : 120));
    });
    let pinned = 0;
    while (pinned < columns.length && visible.includes(columns[pinned].key) && visible.indexOf(columns[pinned].key) < left) pinned += 1;
    this.#pinned = pinned;
    this.#size = setup.theme.size ?? (Number.parseFloat(getComputedStyle(view.table).fontSize) || 14);
    this.#levels = view.tree && !view.group?.active ? levelsFor(view, lines.map(({ row }) => row)) : null;
    this.#breaks = this.#splits();
    this.#keep = new Set(lines.flatMap(({ kind }, at) => (kind === "heading" ? [at] : [])));
    if (setup.theme.formats) this.#judge();
    this.lead = h("header", {}, title ? h("h1", { text: title }) : null, note ? h("p", { text: note }) : null, ...figures.map(({ src }) => h("img", { className: "figure", src, alt: "" })));
    this.#figures = figures;
  }

  #figures;

  /** 새 쪽에서 시작할 줄. 묶음의 첫 행 앞에서 나누면 그 묶음의 제목부터 넘긴다. */
  #splits() {
    const breakBefore = this.#view.options.printing?.breakBefore ?? null;
    const found = new Set();
    let before = null;
    let from = null;
    this.#lines.forEach(({ kind, level, row }, at) => {
      if (kind === "heading") {
        from ??= at;
        if (level === 0 && at > 0 && this.#setup.groupPages) found.add(at);
      } else if (kind === "subtotal") from = null;
      else {
        if (before && breakBefore && this.#asks(breakBefore, row, before)) found.add(from ?? at);
        before = row;
        from = null;
      }
    });
    return found;
  }

  #asks(breakBefore, row, before) {
    try {
      return breakBefore({ ...row }, { ...before }) === true;
    } catch (error) {
      this.#view.handlerFailed(error);
      return false;
    }
  }

  #judge() {
    const { columnsByKey, evaluate, formats, snapshot } = this.#view;
    const rows = this.#lines.flatMap(({ row }) => (row ? [row] : []));
    const looks = applyFormats({
      rules: formats, columns: this.#columns.map(({ key }) => key), allowed: snapshot.columns, columnsByKey, rows, marksOf: null, evaluate,
      scopeOf: (key) => rows.map((row) => row[key]), failed: (error) => this.#view.handlerFailed(error),
    });
    this.#looks = new Map(rows.map((row, at) => [row, looks[at]]));
  }

  /** 배율이 정해져야 열을 나눌 수 있으므로 표를 만들며 정한다. `width`는 본문의 너비(px)다. */
  build(width) {
    this.#area = width;
    const total = this.#widths.reduce((sum, size) => sum + size, 0);
    const { scale } = this.#setup;
    this.#fixed = typeof scale === "number";
    this.fit = this.#fixed ? scale / 100 : Math.min(1, width / Math.max(total, 1));
    const bands = this.#columns.length === 0 ? [] : this.#fixed ? bandsOf(this.#widths.map((size) => size * this.fit), this.#pinned, width) : [this.#widths.map((_, at) => at)];
    this.#tables = bands.map((band) => this.#table(band));
    this.root = h("div", { className: "part" }, this.lead, ...this.#tables.map(({ table }) => table));
    return this.root;
  }

  get across() {
    return Math.max(this.#tables.length, 1);
  }

  /** `keys`의 열마다 한 줄로 집계한 줄. 표에 정한 집계가 없으면 비어 있다. */
  #sums(rows, columns, label) {
    const { totals, t } = this.#view;
    return totals.summary(rows, this.#blank).map(({ name, cells }) => this.#span("sum", columns, `${label} ${t(`totals.${name}`)}`, cells));
  }

  /** 이름을 앞쪽 열에 걸쳐 적고 값은 제 열에 놓는 줄 */
  #span(className, columns, label, cells, level = 0) {
    const next = columns.findIndex(({ key }, at) => at > 0 && Object.hasOwn(cells, key));
    const wide = next < 0 ? columns.length : next;
    const own = cells[columns[0].key];
    const first = h("td", { colspan: wide, text: own === undefined ? label : `${label} · ${own}` });
    if (level > 0) first.style.paddingInlineStart = `${0.5 + level * 1.2}em`;
    return h("tr", { className }, first, ...columns.slice(wide).map(({ align, key }) => h("td", { className: align, text: cells[key] ?? "" })));
  }

  #line({ kind, level = 0, row, ...heading }, at, columns) {
    if (kind === "heading") return this.#span("heading", columns, headingText(heading, this.#view.t), heading.texts, level);
    if (kind === "subtotal") return this.#span("subtotal", columns, heading.name, heading.texts, level + 1);
    const { options, columnsByKey } = this.#view;
    const look = this.#looks?.get(row);
    const depth = this.#levels ? this.#levels[at] : 0;
    return h("tr", {}, ...columns.map((column, place) => {
      const cell = h("td", { className: column.align, text: this.#blank(row, column.key) ? "" : cellText(columnsByKey.has(column.key) ? this.#view.columnOf(row[options.rowKey], column.key, row) : column, row[column.key], row, this.#view.cellContext) });
      const inside = column.key === this.#view.tree?.column && this.#levels ? depth : place === 0 && !this.#levels ? level : 0;
      if (inside > 0) cell.style.paddingInlineStart = `${0.5 + inside * 1.2}em`;
      if (look && !this.#blank(row, column.key)) paintLook(cell, { ...look.row, ...look.cells.get(column.key) }, this.#view.t);
      return cell;
    }));
  }

  #table(band) {
    const { columns: layer, columnsByKey, groupsByKey, t } = this.#view;
    const columns = band.map((at) => this.#columns[at]);
    const cols = columns.map(() => h("col"));
    const keys = columns.map(({ key }) => key);
    // 화면과 같은 순서일 때만 묶은 제목이 이어진 열을 가리킨다.
    const places = keys.map((key) => layer.visible.indexOf(key));
    const inOrder = places.every((place, at) => place >= 0 && (at === 0 || place > places[at - 1]));
    const header = inOrder ? headOf(layer.snapshot.header, layer.visible, keys) : [columns.map(({ key }) => ({ key, colspan: 1, rowspan: 1 }))];
    const head = header.map((cells) => h("tr", {}, ...cells.map(({ kind, key, colspan, rowspan }) => {
      const column = columnsByKey.get(key);
      const group = kind === "group";
      return h("th", { scope: group ? "colgroup" : "col", className: group ? "group" : column.align, colspan, rowspan, text: group ? groupsByKey.get(key).title : column.title });
    })));
    const lines = this.#lines.map((line, at) => this.#line(line, at, columns));
    const rows = this.#lines.flatMap(({ row }) => (row ? [row] : []));
    const { totals } = this.#setup;
    const whole = this.#count > this.#lines.length ? [] : rows;
    const all = totals.all ? this.#sums(whole, columns, t("printSumAll")) : [];
    // 쪽마다의 줄은 나눈 뒤에 만든다. 높이를 재려고 전체의 것을 하나 둔다.
    const page = totals.page ? this.#sums(whole, columns, t("totals.page")) : [];
    return { band, cols, columns, lines, all, page, table: h("table", {}, h("colgroup", {}, ...cols), h("thead", {}, ...head), h("tbody", {}, ...lines), h("tfoot", {}, ...page, ...all)) };
  }

  /** 글자와 열을 `factor`배로 놓는다. */
  apply(factor) {
    this.root.style.fontSize = `${this.#size * factor}px`;
    this.factor = factor;
    for (const { band, cols, table } of this.#tables) {
      const widths = band.map((at) => this.#widths[at] * factor);
      const sum = widths.reduce((total, width) => total + width, 0);
      // 용지보다 넓은 열 하나는 용지에 맞춰 줄인다.
      table.style.width = `${this.#fixed ? Math.min(sum, this.#area) : this.#area}px`;
      cols.forEach((col, at) => { col.style.width = `${(widths[at] / sum) * 100}%`; });
    }
    // 그림이 여럿이어도 제목과 함께 첫 쪽에 든다.
    const room = this.space * (this.#tables.length > 0 ? FIGURE_SHARE : 0.9) / Math.max(this.#figures.length, 1);
    this.lead.querySelectorAll(".figure").forEach((image, at) => {
      const { width, height } = this.#figures[at];
      const size = Math.min(this.#area / width, room / height);
      Object.assign(image.style, { width: `${width * size}px`, height: `${height * size}px` });
    });
    for (const { lines } of this.#tables) for (const line of lines) line.style.height = "";
  }

  /** 본문의 높이(px) */
  space = 0;

  /** 놓인 요소의 높이를 읽는다. 모든 표에 `apply`를 한 뒤에 불러야 배치를 한 번만 계산한다. */
  measure() {
    const parts = this.#tables.map(({ all, lines, page, table }) => ({
      head: tall(table.tHead), rows: lines.map(tall), end: all.reduce((sum, row) => sum + tall(row), 0), tail: page.reduce((sum, row) => sum + tall(row), 0),
    }));
    const lead = this.lead.childElementCount === 0 ? 0 : tall(this.lead);
    return { lead, parts };
  }

  /** `used`만큼 쓴 쪽에서 이어서 나눈다. 쪽마다의 조각과 마지막 쪽에 쓴 높이를 돌려준다. */
  plan({ lead, parts }, used) {
    if (parts.length === 0) {
      const fresh = used > 0 && used + lead > this.space;
      this.plans = [{ pages: [[]], fresh }];
      return { used: (fresh ? 0 : used) + lead, last: 1 };
    }
    const rows = this.#lines.map((_, at) => Math.max(...parts.map((part) => part.rows[at])));
    // 가로로 나눈 쪽끼리 같은 행이 같은 높이에 오게 한다.
    if (parts.length > 1) for (const { lines } of this.#tables) lines.forEach((line, at) => { line.style.height = `${rows[at]}px`; });
    const em = this.#size * this.factor;
    const whole = this.#setup.scale === "page";
    const lay = ({ end, head, tail }, at) => sheetsOf({
      rows: stretch(rows, this.#count), head, end, tail, lead: at === 0 ? lead : 0, used: at === 0 ? used : 0, space: this.space,
      breaks: whole ? null : this.#breaks, keep: this.#keep, line: { size: em * LINE, pad: em * PADDING + 1 },
    });
    this.plans = parts.map((part, at) => {
      let plan = lay(part, at);
      // 쪽의 합계가 전체의 합계보다 길면 줄이 늘 수 있다. 실제 글자로 다시 잰다.
      for (let turn = 0; turn < TURNS; turn += 1) {
        const tail = this.#tail(at, plan);
        if (tail <= part.tail + 0.5) break;
        part.tail = tail;
        plan = lay(part, at);
      }
      return plan;
    });
    return { used: this.space - this.plans.at(-1).left };
  }

  /** 이 쪽에서 시작한 행. 이어지는 행은 시작한 쪽에서만 센다. */
  #begun(pieces) {
    return pieces.flatMap(({ row, top }) => (top === 0 && this.#lines[row]?.row ? [this.#lines[row].row] : []));
  }

  /** 쪽마다의 합계 가운데 가장 높은 것. 견본만 있으면 재지 않는다. */
  #tail(band, { pages }) {
    if (!this.#setup.totals.page || this.#count > this.#lines.length) return 0;
    const { columns, table } = this.#tables[band];
    const groups = pages.map((pieces) => this.#sums(this.#begun(pieces), columns, this.#view.t("totals.page")));
    table.tFoot.append(...groups.flat());
    const heights = groups.map((rows) => rows.reduce((sum, row) => sum + tall(row), 0));
    for (const row of groups.flat()) row.remove();
    return Math.max(0, ...heights);
  }

  /** `band`번째 열 묶음의 `page`번째 쪽에 놓을 요소 */
  draw(band, page) {
    const { fontSize } = this.root.style;
    const place = h("div", { className: "part" }, band === 0 && page === 0 && this.lead.childElementCount > 0 ? this.lead : null);
    place.style.fontSize = fontSize;
    const made = this.#tables[band];
    if (!made) return place;
    const { columns, lines, table } = made;
    const { pages } = this.plans[band];
    const pieces = pages[page];
    // 제목만 놓은 쪽에는 빈 표를 두지 않는다.
    if (pieces.length === 0 && pages.length > 1) return place;
    const part = table.cloneNode(false);
    const sums = this.#setup.totals.page ? this.#sums(this.#begun(pieces), columns, this.#view.t("totals.page")) : [];
    part.append(table.querySelector("colgroup").cloneNode(true), table.tHead.cloneNode(true), h("tbody", {}, ...pieces.map((piece) => pieceOf(lines[piece.row], piece))),
      h("tfoot", {}, ...sums, ...(page === pages.length - 1 ? made.all : [])));
    part.dataset.band = String(band + 1);
    place.append(part);
    return place;
  }
}

/** 이미 만든 표. 열을 옆으로 나누지 않고 용지 너비에 맞춘다. */
export class TablePart {
  #table;
  #lines;
  #size;
  fit = 1;
  across = 1;
  space = 0;
  newPage = false;
  plans = [];

  constructor(table, { title, size }) {
    this.#table = table;
    this.#lines = [...table.tBodies[0].rows];
    this.#size = size;
    this.lead = h("header", {}, title ? h("h1", { text: title }) : null);
  }

  build(width) {
    this.#table.style.width = `${width}px`;
    this.root = h("div", { className: "part" }, this.lead, this.#table);
    return this.root;
  }

  apply(factor) {
    this.factor = factor;
    this.root.style.fontSize = `${this.#size * factor}px`;
  }

  measure() {
    return { lead: tall(this.lead), head: tall(this.#table.tHead), rows: this.#lines.map(tall) };
  }

  plan({ head, lead, rows }, used) {
    const em = this.#size * this.factor;
    const plan = sheetsOf({ rows, head, lead, used, space: this.space, line: { size: em * LINE, pad: em * PADDING + 1 } });
    this.plans = [plan];
    return { used: this.space - plan.left };
  }

  draw(_, page) {
    const { pages } = this.plans[0];
    const part = pages[page].length === 0 && pages.length > 1 ? null : this.#table.cloneNode(false);
    part?.append(this.#table.tHead.cloneNode(true), h("tbody", {}, ...pages[page].map((piece) => pieceOf(this.#lines[piece.row], piece))));
    const place = h("div", { className: "part" }, page === 0 ? this.lead : null, part);
    place.style.fontSize = this.root.style.fontSize;
    return place;
  }
}
