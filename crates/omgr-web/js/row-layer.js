// 행 그리기. 보이는 행과 고정한 행만 DOM에 두고 위치는 핵심 로직이 계산한다.
// 셀 이동에 쓰는 행 번호는 위쪽 고정, 본문, 아래쪽 고정 순서로 센다. 요약 행은 세지 않는다.

import { scrolled, scrollFrom } from "./direction.js";
import { BlockLoader } from "./block-loader.js";
import { cellText, CustomCells, renderCell } from "./cell-kinds.js";
import { codeOf, guard, isAccessCode } from "./core.js";
import { button, h, setText } from "./dom.js";
import { paintLook } from "./format-paint.js";
import { applyFormats, isScoped } from "./format-rules.js";
import { CHANGE_LIMIT, Motion, motionAllowed, planRows, signature } from "./motion.js";
import { RowStore } from "./row-store.js";
import { rowHeight } from "./themes.js";
import { KEEP } from "./detail-grid.js";
import { waiting } from "./veil.js";

/** 이보다 적은 행은 높이를 정한 표에서도 모두 그린다. */
const SMALL = 60;
/** 열 너비를 잴 때 보는 행 수 */
const SAMPLE = 20;
/** 가운데 열이 이보다 많으면 보이는 열만 그린다. */
const WIDE = 30;
/** 높이로는 고정을 풀지 않을 만큼 넉넉한 크기(px) */
const PLENTY = 1e9;
/** 보이는 열의 양옆에 더 그려 두는 열 수 */
const SIDE_COLUMNS = 3;
/** 그려 둔 행이 이보다 많으면 자리를 재지 않고 바로 바꾼다. */
const MOTION_ROWS = 500;
/** 높이를 정하지 않은 표에 한 번에 더할 수 있는 새 행 */
const MOST_NEW = 100;
/** 마지막 스크롤에서 이만큼 지나지 않았으면 스크롤 중으로 본다(ms). */
const SCROLLING = 150;

/** 꾸밈은 두고 글자가 있는 자리만 나눠 강조한다. 위치는 셀의 글자 전체를 기준으로 한다. */
function markText(cell, ranges) {
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let base = 0;
  for (const node of nodes) {
    const text = node.data;
    const parts = [];
    let from = 0;
    for (const [start, end] of ranges) {
      const [low, high] = [Math.max(start - base, from), Math.min(end - base, text.length)];
      if (low >= high) continue;
      parts.push(text.slice(from, low), h("mark", { className: "omgr-mark", text: text.slice(low, high) }));
      from = high;
    }
    base += text.length;
    if (parts.length > 0) node.replaceWith(...parts, text.slice(from));
  }
}

/** 셀의 바탕은 행의 바탕 가운데 하나만 대신하는 것이 아니라 통째로 대신한다. */
function mergeLook(whole, look) {
  if (!whole || !look) return look ?? whole;
  const { tone, background, ...rest } = whole;
  return look.tone || look.background || look.scale ? { ...rest, ...look } : { ...whole, ...look };
}

/** 나눈 영역이 함께 쓰는 것. 받은 자료, 고정과 행 번호는 하나이고 그린 요소와 스크롤만 영역마다 따로다. */
class Shared {
  layers = [];
  store = new RowStore();
  loader = null;
  /** 사용자가 고정한 행의 키. 고정한 순서다. */
  pins = { top: [], bottom: [], collapsed: false };
  /** 고정한 행의 값과 순번. 다른 쪽에 있거나 멀리 스크롤해 버린 행도 있다. */
  known = new Map();
  linked = new Set();
  /** 자리가 모자라 잠시 푼 고정. 한 영역에서라도 모자라면 모두에서 푼다. */
  released = new Set();
  short = new Map();
  shown = { top: [], bottom: [] };
  /** 고정해서 본문에서 뺀 행의 순번 */
  hidden = [];
  /** 본문 사이에 끼운 새 행. `at`은 본문에서의 순번이고 작은 것부터 있다. */
  inserted = [];
  /** 고정이나 끼운 행이 바뀔 때마다 는다. */
  turn = 0;
  /** 고정과 끼운 행을 처음부터 다시 정한 조회 결과 */
  result = -1;
  /** 핵심 로직에 고정한 행을 알린 조회 결과 */
  told = -1;
  /** 검색 결과 전체. 화면용으로 읽지 않은 행의 키를 찾을 때만 만든다. */
  found = null;
  summary = new Map();
  given = null;
  /** 위아래를 통틀어 고정한 순서 */
  order = [];
  busy = new Map();
  /** 키가 겹치거나 없으면 어느 행도 키로 다루지 않는다. */
  keyless = false;
  /** 앞선 응답의 가린 열. 달라졌으면 앞선 모습을 옮겨 보이지 않는다. */
  covers = null;
  /** 마지막으로 받은 조회 조건. 쪽만 넘긴 것인지 가린다. */
  asked = null;
}

/** 위에 남기는 상위 행의 한도 */
const STUCK = 5;

/** 본뜬 행에서 키, 초점 자리와 조작할 것을 떼어 내 행으로 다루지 않게 한다. */
function strip(row) {
  for (const node of row.querySelectorAll("button")) node.remove();
  for (const node of row.querySelectorAll("a")) node.replaceWith(...node.childNodes);
  for (const node of [row, ...row.querySelectorAll("*")]) {
    for (const name of ["id", "tabindex", "data-key", "data-focus", "aria-selected", "aria-rowindex", "aria-busy"]) node.removeAttribute(name);
  }
}

export class RowLayer {
  #view;
  #port;
  #fit;
  #all;
  /** 고정한 행과 새 행을 그린 요소 */
  #pinned = new Map();
  /** 마지막으로 맞춘 고정과 끼운 행 */
  #laid = { turn: -1, hidden: [], inserted: [] };
  #drawn = new Map();
  #info = new WeakMap();
  #place = new WeakMap();
  #numeric = new WeakSet();
  #expanded = new Map();
  /** 그려 둔 집계 행: id → 내용 */
  #totals = new Map();
  /** 조용히 다시 조회하기 전의 현재 셀과 맨 위의 행 */
  #kept = null;
  #pinHeights = new Map();
  /** 그려 둔 가운데 열의 범위. null이면 모두 그린다. */
  #range = null;
  #columns = [];
  #layout = "";
  #result = -1;
  #version = -1;
  #formats = null;
  #count = -1;
  /** 다음에 그릴 때 맨 위에 둘 행 */
  #target = null;
  /** 언어를 바꿀 때처럼 같은 자료를 다시 그린다. */
  #same = false;
  #custom;
  /** 화면의 글자가 값과 다른 셀(사용자 정의 셀)의 글자 */
  #values = new WeakMap();
  #originals = new WeakMap();
  #signs = new WeakMap();
  #motion = new Motion();
  /** 새 응답을 받아 다음에 그릴 때 움직임을 볼지 */
  #arrived = false;
  /** 그리기 전에 잰 앞선 모습 */
  #previous = null;
  #scrolledAt = -Infinity;
  #scrollPlace = "0 0";
  /** 옮겨 쓰는 사용자 정의 셀 안에 있던 초점 */
  #held = null;

  /** `main`을 주면 그 영역과 자료, 고정과 행 번호를 함께 쓴다. */
  constructor(view, { ViewportCore, fitPins }, main = null) {
    this.#view = view;
    this.#port = new ViewportCore(rowHeight(view.options.density));
    this.#fit = fitPins;
    this.#all = main ? main.#all : new Shared();
    this.#all.loader ??= new BlockLoader(view, this.store);
    this.#all.layers.push(this);
    this.#custom = new CustomCells(() => view.cellContext);
  }

  get store() {
    return this.#all.store;
  }

  get loader() {
    return this.#all.loader;
  }

  get pins() {
    return this.#all.pins;
  }

  /** 밖에 내줄 고정. 받은 쪽이 고쳐도 이 표의 고정은 그대로다. */
  get savedPins() {
    const { top, bottom, ...rest } = this.pins;
    return { ...rest, top: [...top], bottom: [...bottom] };
  }

  /** 나눈 영역의 행. 나누지 않았으면 이것 하나다. */
  get layers() {
    return this.#all.layers;
  }

  /** 이 영역의 보이는 열과 고정한 열의 수 */
  get layout() {
    return this.#view.columns.snapshot;
  }

  /** 이 영역에 보이는 열의 키 */
  get names() {
    return this.#columns.map(({ key }) => key);
  }

  /** 화면을 새로 만들었다. `on`은 행의 입력 처리기다. */
  attach(on) {
    this.#motion.finish();
    // 언어를 바꾸면 사용자 정의 셀도 처음부터 다시 만든다.
    this.#custom.releaseAll();
    this.#previous = null;
    const group = (className) => h("tbody", { className, on });
    this.body = group("omgr-rows");
    this.top = group("omgr-rows-top");
    this.bottom = group("omgr-rows-bottom");
    const space = () => h("tbody", { className: "omgr-space", "aria-hidden": "true" }, h("tr", {}, h("td")));
    this.before = space();
    this.after = space();
    this.#drawn.clear();
    this.#layout = "";
    this.#formats = null;
    this.#same = this.#result === this.store.result;
    return this.body;
  }

  /** 화면을 새로 만들기 전에 보던 자리를 기억한다. */
  hold() {
    for (const layer of this.layers) layer.#target = layer.anchor;
  }

  /** 다음에 그릴 때 맨 위에 둘 행. 앞서 `anchor`로 읽은 것이다. */
  aim(place) {
    this.#target = place;
  }

  dispose() {
    this.loader.reset();
    for (const layer of [...this.layers]) layer.leave();
    this.store.clear();
    this.#all.known.clear();
  }

  /** 이 영역만 없앤다. */
  leave() {
    const { layers, short } = this.#all;
    this.#motion.finish();
    this.#custom.releaseAll();
    this.#foldAll();
    this.#view.tree?.forgetTails(this);
    this.loader.leave(this);
    layers.splice(layers.indexOf(this), 1);
    short.delete(this);
    this.#port.free();
  }

  // ── 자료 ─────────────────────────────────────────────────────

  get #list() {
    return this.#view.options.paging !== "pages";
  }

  get #fixed() {
    return this.#view.size.inner;
  }

  /** 보이는 행만 그리는지 */
  get virtual() {
    return this.#fixed && this.#view.options.virtualScroll && this.#bodyCount > SMALL;
  }

  /** 새 조회 결과를 받았다. `target`은 맨 위에 둘 `{ index, offset }`이다. */
  load(rows, { status, query, total, reach, range }, { pinned, pinnedAt, summary, target = null, keep = false }) {
    const { rowKey, paging } = this.#view.options;
    const all = this.#all;
    for (const layer of this.layers) layer.#remember(layer === this || !target ? target : layer.anchor, keep);
    const { page, pageSize, ...rest } = query;
    const asked = { page, pageSize, rest: JSON.stringify(rest) };
    // 쪽을 넘기거나 쪽 크기만 바꾼 결과에는 움직임을 쓰지 않는다.
    const paged = !this.#list && all.asked?.rest === asked.rest && (all.asked.page !== page || all.asked.pageSize !== pageSize);
    all.asked = asked;
    const covers = this.#view.access.sign;
    const arrived = !paged && status !== "invalidKeys" && covers === all.covers;
    all.covers = covers;
    all.keyless = status === "invalidKeys";
    this.loader.reset();
    this.store.reset(rows, this.#list
      ? { block: query.page, size: query.pageSize, total: reach ?? total ?? 0, infinite: paging !== "all" }
      : { offset: range && !this.#view.tree ? range.from - 1 : 0 });
    all.known.clear();
    const wanted = new Set([...this.pins.top, ...this.pins.bottom]);
    if (Array.isArray(pinned)) {
      pinned.forEach((row, index) => {
        const key = row?.[rowKey];
        const place = pinnedAt?.[index];
        if (wanted.has(key)) all.known.set(key, { row, index: Number.isInteger(place) ? place - this.store.offset : null });
      });
    }
    all.summary.clear();
    all.given = summary;
    for (const layer of this.layers) layer.#arrive(arrived);
  }

  /** 새 결과로 바꾸기 전에 다시 보일 자리를 적어 둔다. */
  #remember(target, keep) {
    const { current } = this.#view.cells.snapshot;
    this.#kept = keep ? { place: current && { ...this.entry(current.row), column: this.#columns[current.column]?.key }, top: target && this.#keyOf(this.store.get(target.index)) } : null;
    this.#target = target;
  }

  #arrive(arrived) {
    this.#arrived = arrived;
    // 위에 새 행이 끼어들었어도 보던 행이 같은 자리에 남게 한다.
    const at = this.#kept?.top === undefined || this.#kept?.top === null ? -1 : this.store.indexOf((row) => this.#keyOf(row) === this.#kept.top);
    if (at >= 0) this.#target = { ...this.#target, index: at };
  }

  clear() {
    if (this.store.empty && this.#all.known.size === 0) return;
    this.loader.reset();
    this.store.clear();
    this.#all.known.clear();
    this.#all.summary.clear();
    this.#all.given = null;
    for (const layer of this.layers) {
      // 지운 값은 움직임으로도 다시 보이지 않는다.
      layer.#arrived = false;
      layer.#previous = null;
      layer.#motion.finish();
    }
  }

  #keyOf(row) {
    const key = row?.[this.#view.options.rowKey];
    return typeof key === "string" && !this.#all.keyless ? key : undefined;
  }

  get #bodyCount() {
    return Math.max(this.store.extent - this.#all.hidden.length, 0) + this.#all.inserted.length;
  }

  /** 셀 이동에 쓰는 행 수 */
  get count() {
    return this.#all.shown.top.length + this.#bodyCount + this.#all.shown.bottom.length;
  }

  /** 본문의 순번을 받은 자료의 순번으로 바꾼다. 고정해서 뺀 행을 건너뛴다. 끼운 행이면 바로 아래 행의 순번이다. */
  #origin(at) {
    let index = at - this.#all.inserted.filter((entry) => entry.at < at).length;
    for (const hidden of this.#all.hidden) if (hidden <= index) index += 1;
    return index;
  }

  #bodyAt(index) {
    let at = index - this.#all.hidden.filter((hidden) => hidden < index).length;
    for (const entry of this.#all.inserted) if (entry.at <= at) at += 1;
    return at;
  }

  /** 새 행을 끼울 자리의 순번. 옆에 둘 행이 본문에 없으면 null이다. */
  #spotOf({ key, side }, hidden) {
    const index = this.store.indexOf((row) => this.#keyOf(row) === key);
    if (index < 0 || hidden.includes(index)) return null;
    if (side === "above") return index;
    // 계층 표에서는 하위 행까지 지난 자리가 아래다.
    const { tree } = this.#view;
    const depth = tree?.node(key)?.depth;
    let end = index + 1;
    while (depth !== undefined && tree.node(this.#keyOf(this.store.get(end)))?.depth > depth) end += 1;
    return end;
  }

  /** 행 번호가 가리키는 행. 아직 받지 않았으면 `row`가 undefined다. */
  entry(number) {
    const { top, bottom } = this.#all.shown;
    if (number < top.length) return top[number];
    const at = number - top.length;
    if (at >= this.#bodyCount) return bottom[at - this.#bodyCount];
    return this.#bodyEntry(at);
  }

  /** 행 번호의 키. 브라우저 처리 표는 아직 화면용으로 읽지 않은 행도 안다. 모르면 undefined다. */
  keyAt(number) {
    const entry = this.entry(number);
    const { options, source, snapshot, tree } = this.#view;
    if (!entry || entry.key !== undefined || !options.local || tree) return entry?.key;
    if (this.#all.found?.id !== source.resultId) this.#all.found = { id: source.resultId, rows: source.resultRows(snapshot.total ?? 0) };
    return this.#keyOf(this.#all.found.rows[entry.index]);
  }

  #bodyEntry(at) {
    const own = this.#all.inserted.length > 0 && this.#all.inserted.find((entry) => entry.at === at);
    if (own) return own;
    const index = this.#origin(at);
    const row = this.store.get(index);
    return { zone: "body", at, index, row, key: this.#keyOf(row) };
  }

  #numberOf({ zone, at }) {
    if (zone === "top") return at;
    return this.#all.shown.top.length + at + (zone === "bottom" ? this.#bodyCount : 0);
  }

  /** 키로 행 번호를 찾는다. 받지 않은 행은 -1이다. */
  locate(key) {
    const pinned = [...this.#all.shown.top, ...this.#all.shown.bottom].find((entry) => entry.key === key);
    if (pinned) return this.#numberOf(pinned);
    const own = this.#all.inserted.find((entry) => entry.key === key);
    if (own) return this.#numberOf(own);
    const index = this.store.indexOf((row) => this.#keyOf(row) === key);
    return index < 0 ? -1 : this.#all.shown.top.length + this.#bodyAt(index);
  }

  has(key) {
    return key !== undefined && this.locate(key) >= 0;
  }

  rowOf(key) {
    return this.entry(this.locate(key))?.row;
  }

  /** 받은 행을 겹치지 않게 준다. 아직 저장하지 않은 새 행은 뺀다. */
  received() {
    const rows = [...this.store.blocks()].flatMap(([, part]) => part.rows);
    if (!this.#list) return rows;
    const keys = new Set(rows.map((row) => this.#keyOf(row)));
    return [...rows, ...[...this.#all.known].filter(([key]) => !keys.has(key)).map(([, { row }]) => row)];
  }

  /** 받은 행의 키와 결과에서의 순번(0부터) */
  numbered() {
    return [...this.store.blocks()].flatMap(([first, { rows }]) => rows.map((row, at) => [this.#keyOf(row), this.store.offset + first + at])).filter(([key]) => key !== undefined)
      .sort(([, one], [, other]) => one - other);
  }

  /** 행의 값 일부를 바꾼다. 화면은 `redraw`가 고친다. */
  patch(key, values) {
    this.#view.tree?.soil(values);
    const index = this.store.indexOf((row) => this.#keyOf(row) === key);
    const known = this.#all.known.get(key);
    const before = index >= 0 ? this.store.get(index) : known?.row;
    if (!before) return;
    const row = { ...before, ...values };
    if (index >= 0) this.store.replace(index, row);
    if (known) this.#all.known.set(key, { ...known, row });
    for (const entry of [...this.#all.shown.top, ...this.#all.shown.bottom]) if (entry.key === key) entry.row = row;
    // 다른 행과 견주는 서식은 값 하나가 바뀌어도 모두 달라질 수 있다.
    for (const layer of this.layers) layer.#formats = null;
  }

  /** 저장한 새 행의 키를 서버가 정한 것으로 바꾼다. */
  rename(before, key) {
    const entry = [...this.#all.shown.top, ...this.#all.inserted, ...this.#all.shown.bottom].find((item) => item.key === before);
    if (!entry) return;
    entry.key = key;
    entry.row = this.#view.edits.freshRow(key);
    for (const layer of this.layers) {
      const element = layer.#element(this.#numberOf(entry));
      // 스크롤해서 그려 두지 않은 행이다.
      if (!element) continue;
      const info = layer.#info.get(element);
      info.key = key;
      element.dataset.key = key;
      info.cells.forEach((cell, column) => { cell.dataset.focus = `cell:${key}:${layer.#columns[column].key}`; });
    }
  }

  /** 한 번에 더할 수 있는 새 행의 수. 높이를 정한 표에서는 본문이 보일 만큼 남긴다. */
  newLimit(share, least) {
    if (!this.#fixed) return MOST_NEW;
    const { scroll, head, density } = this.#view;
    return Math.max(Math.floor(((scroll.parentElement.clientHeight - head.offsetHeight) * share) / rowHeight(density)), least);
  }

  /** 받은 행의 키 */
  * keys() {
    for (const [, { rows }] of this.store.blocks()) {
      for (const row of rows) {
        const key = this.#keyOf(row);
        if (key !== undefined) yield key;
      }
    }
    for (const [key, { index }] of this.#all.known) if ((index === null || this.store.get(index) === undefined) && this.has(key)) yield key;
  }

  /** 두 행 사이의 키. 받지 않은 행이 있으면 null이다. */
  keysBetween(from, to) {
    const keys = [];
    for (let number = Math.min(from, to); number <= Math.max(from, to); number += 1) {
      const key = this.entry(number)?.key;
      if (key === undefined) return null;
      keys.push(key);
    }
    return keys;
  }

  // ── 요소 찾기 ─────────────────────────────────────────────────

  #element(number) {
    const { top, bottom } = this.#all.shown;
    if (number < top.length) return this.#pinned.get(top[number]);
    const at = number - top.length;
    return at < this.#bodyCount ? this.#drawn.get(at) : this.#pinned.get(bottom[at - this.#bodyCount]);
  }

  cell(number, column) {
    const row = this.#element(number);
    return row ? this.#info.get(row).cells[column] ?? null : null;
  }

  /** 요소가 든 셀의 자리. 셀이 아니면 null이다. */
  placeOf(node) {
    const cell = node?.closest?.("td");
    const column = this.#place.get(cell);
    const entry = column === undefined ? null : this.#info.get(cell.parentElement);
    return entry ? { row: this.#numberOf(entry), column } : null;
  }

  numberAt(node) {
    const entry = this.#info.get(node?.closest?.("tr"));
    return entry && entry.zone !== "summary" ? this.#numberOf(entry) : -1;
  }

  /** 복사와 검색에 쓰는 셀의 글자 */
  textOf(cell) {
    return this.#values.get(cell) ?? (cell.querySelector(":scope > .omgr-tree-text") ?? cell).textContent;
  }

  /** 셀에 원문을 보이는 동안 복사와 검색이 쓸 가린 글자 */
  cover(cell, text) {
    this.#originals.set(cell, this.#values.has(cell));
    this.#values.set(cell, text);
  }

  uncover(cell) {
    // 앱이 그리는 셀은 처음부터 글자를 따로 갖는다.
    if (this.#originals.get(cell) === false) this.#values.delete(cell);
    this.#originals.delete(cell);
  }

  /** 그린 셀의 행 키와 열 키 */
  addressOf(cell) {
    const column = this.#place.get(cell);
    const entry = column === undefined ? null : this.#info.get(cell.parentElement);
    return entry ? { key: entry.key ?? null, column: this.#columns[column].key } : null;
  }

  contains(node) {
    return this.layers.some(({ top, body, bottom }) => [top, body, bottom].some((group) => group?.contains(node)));
  }

  /** 지금 그려 둔 행과 그 번호. 나눈 영역의 것도 준다. */
  * drawn() {
    for (const layer of this.layers) yield* layer.own();
  }

  /** 이 영역에 그려 둔 행 */
  * own() {
    const pinned = (entry) => this.#info.get(this.#pinned.get(entry));
    for (const entry of this.#all.shown.top) if (pinned(entry)) yield [this.#numberOf(entry), pinned(entry)];
    for (const row of this.#drawn.values()) {
      const info = this.#info.get(row);
      if (info.row) yield [this.#numberOf(info), info];
    }
    for (const entry of this.#all.shown.bottom) if (pinned(entry)) yield [this.#numberOf(entry), pinned(entry)];
  }

  /** 본문에서 `edge`보다 아래에 걸친 첫 행 */
  firstBelow(edge) {
    this.#motion.finish();
    return [...this.#drawn.values()].find((row) => row.getBoundingClientRect().bottom > edge);
  }

  /** 한 화면에 보이는 행 수 */
  get screenful() {
    const height = this.#fixed ? this.#room : Math.min(this.#view.scroll.clientHeight, globalThis.innerHeight);
    const row = this.body.firstElementChild?.offsetHeight || rowHeight(this.#view.density);
    return Math.max(Math.floor(height / row) - 1, 1);
  }

  isNumeric(cell) {
    return cell !== null && this.#numeric.has(cell);
  }

  /** 셀에 보이는 글자. 화면에 없는 셀은 같은 방법으로 만들어 읽는다. */
  text(number, column) {
    const drawn = this.cell(number, column);
    if (drawn) return { text: this.textOf(drawn), numeric: this.#numeric.has(drawn) };
    const entry = this.entry(number);
    if (!entry?.row) return null;
    const custom = this.#columns[column];
    // 읽기만 하려고 앱의 셀을 만들지 않는다.
    if (custom.cell?.kind === "custom") {
      const value = this.#shownRow(entry)[custom.key];
      return { text: cellText(custom, value, this.#shownRow(entry), this.#view.cellContext), numeric: typeof value === "number" };
    }
    const cell = this.#cell(entry, this.#columns[column], column);
    return { text: this.textOf(cell), numeric: this.#numeric.has(cell) };
  }

  /** 현재 셀이 있는 줄에서 값이 없는 순번. 받지 않은 행은 값이 있는 것으로 본다. */
  empties(current, vertical) {
    if (!vertical) return Uint32Array.from([...this.#columns.keys()].filter((column) => this.text(current.row, column)?.text === ""));
    const line = [];
    const mark = (number) => { if (this.text(number, current.column)?.text === "") line.push(number); };
    const { top } = this.#all.shown;
    for (let number = 0; number < top.length; number += 1) mark(number);
    for (const { at } of this.#all.inserted) mark(top.length + at);
    for (const [first, { rows }] of this.store.blocks()) {
      rows.forEach((_, at) => { if (!this.#all.hidden.includes(first + at)) mark(top.length + this.#bodyAt(first + at)); });
    }
    for (let number = top.length + this.#bodyCount; number < this.count; number += 1) mark(number);
    return Uint32Array.from(line).sort();
  }

  // ── 고정한 행 ─────────────────────────────────────────────────

  /** 고정 상태를 바꾼다. 화면은 다음에 그릴 때 바뀐다. */
  setPins({ top, bottom, collapsed = this.pins.collapsed }) {
    const { required } = this.#view.options.pinnedRows;
    // 멀리 스크롤해도 보이도록 값을 따로 갖는다.
    for (const key of [...top, ...bottom]) {
      const index = this.#all.known.has(key) ? -1 : this.store.indexOf((row) => this.#keyOf(row) === key);
      if (index >= 0) this.#all.known.set(key, { row: this.store.get(index), index });
    }
    const given = this.#view.options.pinnedRows;
    const keep = (side, keys) => [
      ...given[side].filter((key) => required.includes(key)),
      ...keys.filter((key) => !required.includes(key)),
    ];
    this.#all.pins = { top: keep("top", top), bottom: keep("bottom", bottom), collapsed };
    const all = [...this.pins.top, ...this.pins.bottom];
    this.#all.order = [...this.#all.order.filter((key) => all.includes(key)), ...all.filter((key) => !this.#all.order.includes(key))];
  }

  /** 조회할 때 아직 볼 수 있는지 물을 키 */
  get asked() {
    return this.#view.options.pinnedRows.scope === "all" ? [...this.pins.top, ...this.pins.bottom] : [];
  }

  get released() {
    return [...this.#all.released];
  }

  #findPinned(key) {
    const index = this.store.indexOf((row) => this.#keyOf(row) === key);
    if (index >= 0) this.#all.known.set(key, { row: this.store.get(index), index });
    const known = this.#all.known.get(key);
    if (!known || (index < 0 && this.#view.options.pinnedRows.scope === "page" && !this.#list)) return null;
    return known;
  }

  /** 지금 고정해 보일 행을 다시 정한다. 바뀌었으면 true다. */
  #syncPins() {
    const { required } = this.#view.options.pinnedRows;
    const signature = (shown) => JSON.stringify([shown.top.map(({ key }) => key), shown.bottom.map(({ key }) => key), this.#all.hidden]);
    const before = signature(this.#all.shown);
    const pick = (zone) => this.pins[zone]
      .filter((key) => !this.#all.released.has(key) && (!this.pins.collapsed || required.includes(key)))
      .map((key) => ({ key, ...this.#findPinned(key) }))
      .filter(({ row }) => row);
    const fresh = this.#view.edits?.fresh ?? { top: [], inner: [], bottom: [] };
    const join = (zone, ...lists) => lists.flat().map((entry, at) => ({ ...entry, zone, at }));
    const added = (list) => list.map((item) => ({ ...item, index: null, fresh: true }));
    const pinned = { top: pick("top"), bottom: pick("bottom") };
    const hidden = [...pinned.top, ...pinned.bottom].map(({ index }) => index)
      .filter((index) => index !== null && index >= 0 && index < this.store.extent).sort((a, b) => a - b);
    const inner = added(fresh.inner).map((item) => ({ ...item, spot: this.#spotOf(item.near, hidden) }));
    // 고정한 행의 옆이면 고정 영역 안에 끼운다.
    const held = new Set([...pinned.top, ...pinned.bottom].map(({ key }) => key));
    const beside = (list) => list.flatMap((entry) => {
      const own = (side) => inner.filter(({ near }) => near.key === entry.key && near.side === side);
      return [...own("above"), entry, ...own("below")];
    });
    // 새 행은 고정한 행보다 본문 쪽에 둔다. 옆에 둘 행이 없으면 맨 위에 둔다.
    const shown = {
      top: join("top", beside(pinned.top), inner.filter(({ spot, near }) => spot === null && !held.has(near.key)), added(fresh.top)),
      bottom: join("bottom", added(fresh.bottom), beside(pinned.bottom)),
    };
    const inserted = inner.filter(({ spot }) => spot !== null)
      .sort((one, other) => one.spot - other.spot || (one.near.side === "below" ? 0 : 1) - (other.near.side === "below" ? 0 : 1))
      .map((item, order) => ({ ...item, zone: "body", at: item.spot - hidden.filter((index) => index < item.spot).length + order }));
    const sign = (list) => JSON.stringify(list.map(({ key, at }) => [key, at]));
    const shifted = sign(inserted) !== sign(this.#all.inserted);
    this.#all.hidden = hidden;
    if (shifted) this.#all.inserted = inserted;
    // 그대로면 이미 그려 둔 행을 계속 쓴다.
    if (shifted || signature(shown) !== before) {
      this.#all.shown = shown;
      this.#all.turn += 1;
      this.#all.told = -1;
    }
    if (this.#all.told !== this.store.result) {
      this.#all.told = this.store.result;
      this.#view.core.call("setPinned", [...shown.top, ...shown.bottom].filter((entry) => !entry.fresh).map(({ key }) => key));
    }
    return this.#follow();
  }

  /** 이 영역이 잰 높이에서 자리가 바뀐 행을 잊는다. 고정이나 끼운 행이 바뀌었으면 true다. */
  #follow() {
    const { turn, hidden, inserted } = this.#all;
    const before = this.#laid;
    this.#laid = { turn, hidden, inserted };
    if (inserted !== before.inserted && inserted.length + before.inserted.length > 0) this.#port.forgetFrom(Math.min(...[...inserted, ...before.inserted].map(({ at }) => at)));
    const moved = hidden.findIndex((index, at) => index !== before.hidden[at]);
    if (moved >= 0 || hidden.length !== before.hidden.length) {
      const at = Math.min(hidden[moved] ?? Infinity, before.hidden[moved >= 0 ? moved : hidden.length] ?? Infinity);
      this.#port.forgetFrom(Number.isFinite(at) ? this.#bodyAt(at) : 0);
    }
    return turn !== before.turn;
  }

  /** 다른 영역이 고정을 바꿔 다시 그려야 하는지 */
  get stale() {
    return this.#laid.turn !== this.#all.turn;
  }

  /** 모든 영역을 그린다. 한 영역이 고정을 풀면 앞서 그린 영역도 따라간다. */
  settleAll() {
    this.settle();
    const others = this.layers.filter((layer) => layer !== this);
    for (const layer of others) layer.settle();
    if (others.length > 0) for (const layer of this.layers) if (layer.stale) layer.settle();
  }

  /** 자리가 모자라면 중요도가 낮은 고정부터 잠시 푼다. 보이는 행이 바뀌면 true다. */
  #fitRows() {
    const { scroll, options, table } = this.#view;
    const place = scroll.parentElement;
    for (const entry of [...this.#all.shown.top, ...this.#all.shown.bottom]) {
      const element = this.#pinned.get(entry);
      if (element) this.#pinHeights.set(entry.key, element.getBoundingClientRect().height);
    }
    const { items, keys } = this.#pinItems();
    // 행이 모두 보이면 고정이 본문을 가리지 않는다.
    const roomy = !this.#fixed || (this.#all.released.size === 0 && table.offsetHeight <= place.clientHeight);
    const total = place.clientHeight - this.#view.head.offsetHeight;
    const released = new Set();
    let least = 0;
    if (items.length > 0 && (roomy || total > 0)) {
      // 자리가 넉넉하면 개수만 본다.
      const fit = this.#fitItems(items, roomy ? PLENTY : total);
      fit.shown.forEach((shown, at) => { if (!shown) released.add(keys[at]); });
      if (fit.size > fit.room) least = this.#view.head.offsetHeight + fit.size + options.pinLimits.centerHeight;
    }
    scroll.style.minHeight = least > place.clientHeight ? `${least}px` : "";
    place.classList.toggle("omgr-over", least > place.clientHeight || scroll.style.minWidth !== "");
    this.#all.short.set(this, released);
    const together = new Set([...this.#all.short.values()].flatMap((keys) => [...keys]));
    const same = together.size === this.#all.released.size && [...together].every((key) => this.#all.released.has(key));
    this.#all.released = together;
    return !same;
  }

  /** 고정한 행이 한도를 넘는지. 모든 행을 그리는 높이면 개수만 본다. */
  get pinsOver() {
    const { items } = this.#pinItems();
    const { rows } = this.#view.options.pinLimits;
    if (rows !== null && items.length - this.#summaries.length - this.#fresh.length > rows) return true;
    const { scroll, table, head } = this.#view;
    const place = scroll.parentElement;
    if (!this.#fixed || place.clientHeight === 0 || table.offsetHeight <= place.clientHeight) return false;
    return this.#fitItems(items, place.clientHeight - head.offsetHeight).over;
  }

  #fitItems(items, total) {
    const { pinLimits: { rows, height: ratio, centerHeight: center } } = this.#view.options;
    const most = rows === null ? null : rows + this.#summaries.length + this.#fresh.length;
    return JSON.parse(guard(() => this.#fit(JSON.stringify(items), total, JSON.stringify({ ratio, center, most }))));
  }

  /** 앱의 요약 행과 표가 계산한 집계 행 */
  get #summaries() {
    return [...this.#view.options.summaryRows, ...(this.#view.totals?.rows() ?? [])];
  }

  get #fresh() {
    return [...this.#all.shown.top, ...this.#all.shown.bottom].filter((entry) => entry.fresh);
  }

  /** 고정한 행, 요약 행과 새 행의 크기 */
  #pinItems() {
    const { pinnedRows: { required } } = this.#view.options;
    const keys = this.#all.order.filter((key) => (!this.pins.collapsed || required.includes(key)) && this.#findPinned(key));
    const heightOf = (key) => this.#pinHeights.get(key) ?? this.#element(this.locate(key))?.getBoundingClientRect().height ?? rowHeight(this.#view.density);
    const items = keys.map((key) => ({ size: heightOf(key), required: required.includes(key) }));
    for (const { id } of this.#summaries) items.push({ size: this.#pinHeights.get(`summary ${id}`) ?? rowHeight(this.#view.density), required: true });
    for (const entry of this.#fresh) items.push({ size: heightOf(entry.key), required: true });
    return { items, keys };
  }

  // ── 그리기 ────────────────────────────────────────────────────

  /** 열 너비를 재기 전에 부른다. 바뀐 구조에 맞춰 행을 다시 만든다. */
  prepare() {
    const { visible, snapshot } = this.#view.columns;
    const layout = JSON.stringify([visible, snapshot.left, snapshot.right]);
    const fresh = this.#result !== this.store.result;
    if (this.#view.snapshot.status === "invalidKeys" && !this.#all.keyless) {
      // 뒤늦게 받은 구간에서 키가 겹쳤다. 키로 다루던 것을 모두 거둔다.
      this.#all.keyless = true;
      this.#all.known.clear();
      for (const layer of this.layers) {
        layer.#foldAll();
        layer.#same = true;
      }
    }
    if (fresh) {
      if (this.#kept) {
        for (const key of [...this.#expanded.keys()]) if (!this.has(key) && !this.#isDirty(this.#expanded.get(key))) this.#collapse(key);
      } else if (!this.#same) {
        this.#foldAll({ kept: true });
        if (this.#all.result !== this.store.result) this.#all.busy.clear();
      }
      this.#pinHeights.clear();
    }
    if (fresh || layout !== this.#layout) this.#capture(fresh);
    this.#restructure({ fresh, layout });
    if (this.#view.columns.isMeasured(this.store.result)) return;
    // 너비는 모든 열을 그려야 잴 수 있다.
    this.sample();
  }

  /** 앞의 몇 행을 모든 열로 그려 너비를 잴 수 있게 한다. */
  sample() {
    if (this.#range) {
      this.#range = null;
      this.#clearRows();
    }
    if (!this.virtual) this.#fill(0, this.#bodyCount);
    else if (this.#drawn.size === 0) {
      const first = Math.min(this.#bodyAt(this.#target?.index ?? 0), Math.max(this.#bodyCount - SAMPLE, 0));
      this.#fill(first, Math.min(first + SAMPLE, this.#bodyCount));
    }
  }

  /** 행이나 열의 구성이 바뀌었으면 처음부터 다시 만든다. 현재 셀은 같은 행과 열을 따라간다. */
  #restructure({ fresh = false, layout = this.#layout } = {}) {
    const { cells, columns, columnsByKey } = this.#view;
    const { current } = cells.snapshot;
    const same = this.#same;
    const held = fresh ? this.#kept?.place ?? null : current ? { ...this.entry(current.row), column: this.#columns[current.column]?.key } : null;
    const relaid = layout !== this.#layout;
    if (fresh) {
      if (this.#all.result !== this.store.result) {
        // 새 결과의 고정은 한 번만 정하고 나머지 영역은 그것을 따른다.
        this.#all.result = this.store.result;
        Object.assign(this.#all, { shown: { top: [], bottom: [] }, hidden: [], inserted: [], released: new Set(), turn: this.#all.turn + 1 });
        this.#all.short.clear();
      }
      this.#laid = { turn: -1, hidden: [], inserted: [] };
    }
    const moved = this.#syncPins();
    if (!fresh && !relaid && !moved && !same) return;
    this.#same = false;
    this.#layout = layout;
    this.#columns = columns.visible.map((key) => columnsByKey.get(key));
    if (relaid) {
      this.#range = null;
      // 새로 보이는 열은 아직 판정하지 않았다.
      this.store.forgetLooks();
    }
    if (fresh) {
      this.#result = this.store.result;
      this.#port.reset(this.#bodyCount, this.#guess);
      if (this.#fixed && !this.#target) this.#view.scroll.scrollTop = 0;
    }
    this.#clearRows();
    this.#drawPinned();
    for (const { element } of this.#expanded.values()) element.firstChild.colSpan = this.#columns.length + 1;
    let place = null;
    if (held) {
      let row = held.key === undefined ? -1 : this.locate(held.key);
      // 멀리 스크롤해 버린 행은 순번으로 찾는다.
      if (row < 0 && Number.isInteger(held.index) && !this.#all.hidden.includes(held.index)) row = this.#all.shown.top.length + this.#bodyAt(held.index);
      const column = this.#columns.findIndex(({ key }) => key === held.column);
      if (row >= 0 && column >= 0) place = { row, column };
    }
    this.#kept = null;
    this.#count = this.count;
    cells.reset({ rows: this.#count, columns: this.#columns.length, moved: place, same: !moved && (same || (!fresh && !relaid)) });
  }

  #clearRows() {
    this.#motion.finish();
    this.#view.edits?.leaving(this.body);
    for (const row of this.#drawn.values()) this.#custom.release(row);
    this.#park(this.body);
    this.#drawn.clear();
    this.body.replaceChildren();
  }

  /** 초점이 있는 행을 없애기 전에 표가 초점을 맡는다. 다음 키 입력에 그 셀로 돌아간다. */
  #park(element) {
    const { host, scroll } = this.#view;
    const active = host.getRootNode().activeElement;
    if (!element.contains(active)) return;
    if (active.closest(".omgr-cell-custom")) {
      this.#held = active;
      queueMicrotask(() => { this.#held = null; });
    }
    scroll.focus({ preventScroll: true });
  }

  /** 너비와 높이가 정해진 뒤 보이는 만큼 그린다. */
  settle() {
    const { scroll, table, head } = this.#view;
    if (scroll.hidden || scroll.clientWidth === 0) {
      this.#previous = null;
      return;
    }
    table.style.setProperty("--omgr-head-size", `${head.offsetHeight}px`);
    if (this.#fitRows() || this.stale) {
      this.#restructure();
      // 푼 행이 본문으로 돌아가 있어야 높이를 바르게 본다.
      this.#fitRows();
    }
    this.#port.setRows(this.#bodyCount);
    this.#fitColumns();
    this.#draw();
    this.#repaintFormats();
    this.#paintStates();
    this.#paintTotals();
    this.#edges();
    if (this.#count !== this.count) {
      const count = this.count - this.#count;
      const inserted = count > 0 && this.#count > 0 ? { at: this.#count - this.#all.shown.bottom.length, count } : null;
      this.#count = this.count;
      this.#view.cells.reset({ rows: this.#count, columns: this.#columns.length, same: true, inserted });
    } else this.#view.cells.repaint();
    this.#play();
  }

  onScroll() {
    const { scrollTop, scrollLeft } = this.#view.scroll;
    const place = `${scrollTop} ${scrollLeft}`;
    if (place !== this.#scrollPlace) {
      this.#scrollPlace = place;
      this.#scrolledAt = performance.now();
      this.#motion.finish();
    }
    this.#edges();
    this.#view.trail?.later();
    if (!this.virtual && !this.#range) {
      this.stick();
      return;
    }
    const redrawn = this.#fitColumns();
    if (this.#draw() || redrawn) {
      this.#paintStates();
      this.#view.cells.repaint();
    }
    this.stick();
  }

  /** 함께 스크롤하는 영역이 옮겨 간 자리로 간다. `top`은 그 영역의 스크롤 위치다. */
  follow(place, top) {
    const { scroll } = this.#view;
    if (!this.virtual || !place) {
      if (scroll.scrollTop !== top) scroll.scrollTop = top;
      return;
    }
    const now = this.anchor;
    if (now?.index === place.index && Math.abs(now.offset - place.offset) < 1) return;
    this.#target = place;
    if (this.#draw()) {
      this.#paintStates();
      this.#view.cells.repaint();
    }
    this.#edges();
  }

  /** 열 너비나 행 높이가 바뀌었다. 맨 위의 행을 제자리에 두고 높이를 다시 잰다. */
  remeasure() {
    this.#motion.finish();
    this.#target ??= this.anchor;
    this.#pinHeights.clear();
    this.#port.reset(this.#bodyCount, this.#guess);
  }

  /** 카드와 표를 오갔다. 높이가 크게 달라지므로 맨 위의 행은 처음부터 보인다. */
  relay() {
    for (const layer of this.layers) {
      layer.remeasure();
      if (layer.#target) layer.#target = { ...layer.#target, offset: 0 };
    }
  }

  /** 재지 않은 행의 높이 */
  get #guess() {
    return this.#view.cards?.on ? this.#view.cards.estimate : rowHeight(this.#view.density);
  }

  /** 맨 위에 보이는 행. `{ index, offset }`이고 표 안에서 스크롤하지 않으면 null이다. */
  get anchor() {
    if (this.#target || !this.#fixed || !this.#view.scroll?.isConnected) return this.#target;
    this.#motion.finish();
    if (!this.virtual) {
      const { scroll } = this.#view;
      const edge = scroll.getBoundingClientRect().top + scroll.clientTop + this.#view.head.offsetHeight + this.top.offsetHeight;
      const row = this.firstBelow(edge);
      const entry = row && this.#info.get(row);
      return entry ? { index: entry.index ?? this.#origin(entry.at), fresh: entry.fresh ? entry.key : null, offset: edge - row.getBoundingClientRect().top } : null;
    }
    const [at, offset] = this.#port.anchor(this.#view.scroll.scrollTop);
    return { index: this.#origin(at), fresh: this.#all.inserted.find((entry) => entry.at === at)?.key ?? null, offset };
  }

  /** 맨 위에 보이는 행의 번호. 고정한 행부터 센다. */
  get firstShown() {
    return this.#all.shown.top.length + this.#bodyAt(this.anchor?.index ?? 0);
  }

  /** 맨 위에 보이는 행의 키. 표 안에서 스크롤하지 않거나 아직 받지 않은 행이면 null이다. */
  get topKey() {
    return this.#keyBelow(0);
  }

  /** 머리글과 고정한 행의 아래로 `offset`만큼 내려간 곳의 행 */
  #keyBelow(offset) {
    const { scroll, head } = this.#view;
    if (this.#target || !this.#fixed || !scroll?.isConnected) return null;
    if (this.virtual) return this.#bodyEntry(this.#port.anchor(scroll.scrollTop + offset)[0])?.key ?? null;
    const row = this.firstBelow(scroll.getBoundingClientRect().top + scroll.clientTop + head.offsetHeight + this.top.offsetHeight + offset);
    return (row && this.#info.get(row)?.key) ?? null;
  }

  /** 위에 남은 상위 행의 높이 */
  get #stuckHeight() {
    return this.#stuckLines.length > 0 ? this.#stuck.firstChild.offsetHeight : 0;
  }

  /** 위에 남은 상위 행 바로 아래에 보이는 행 */
  get readKey() {
    return this.#keyBelow(this.#stuckHeight);
  }

  /** 그 행이 스크롤 상자 안에 조금이라도 보이는지 */
  isShown(key) {
    const row = this.#element(this.locate(key));
    if (!row) return false;
    if (!this.#fixed) return true;
    const { scroll, head } = this.#view;
    const [box, frame] = [row.getBoundingClientRect(), scroll.getBoundingClientRect()];
    return box.bottom > frame.top + head.offsetHeight + this.top.offsetHeight + this.#stuckHeight && box.top < frame.bottom - this.bottom.offsetHeight;
  }

  // ── 위에 남는 상위 행 ─────────────────────────────────────────

  /** 위에 남긴 줄을 담는 덮개. 원래 행을 옮기지 않고 본을 떠 겹치므로 선택, 초점과 행 수에 들지 않는다. */
  #stuck = null;
  #stuckLines = [];

  /** 위로 지나간 상위 행을 머리글 아래에 남긴다. `fresh`면 값이 바뀌었으므로 다시 그린다. */
  stick({ fresh = false } = {}) {
    const { tree, options, scroll, head, table } = this.#view;
    if (!options.tree?.stick) return;
    if (fresh) {
      for (const { row } of this.#stuckLines) row.remove();
      this.#stuckLines = [];
    }
    const lines = [];
    let height = 0;
    if (tree && this.#fixed && !this.store.empty && this.#view.snapshot.status !== "denied") {
      this.#stuck ??= h("div", { className: "omgr-tree-stick", "aria-hidden": "true", on: { click: (event) => {
        const row = event.target.closest("tr");
        const line = this.#stuckLines.find((item) => item.row === row);
        if (line) tree.show(line.key);
      } } }, h("table", { className: "omgr-table" }, h("colgroup"), h("tbody")));
      if (this.#stuck.parentElement !== scroll) scroll.prepend(this.#stuck);
      const [frame] = this.#stuck.children;
      const cols = table.querySelector("colgroup");
      if (fresh && cols) frame.firstChild.replaceWith(cols.cloneNode(true));
      frame.style.width = table.style.width;
      this.#stuck.style.top = `${head.offsetHeight + this.top.offsetHeight}px`;
      while (lines.length < STUCK && height < scroll.clientHeight / 2) {
        const below = this.#keyBelow(height);
        const chain = below === null ? [] : tree.chainOf(below);
        const key = chain[lines.length];
        if (key === undefined || !lines.every((line, at) => line.key === chain[at])) break;
        const line = this.#stuckLines.find((item) => item.key === key) ?? { key, row: this.#still(key) };
        if (!line.row) break;
        if (!line.row.isConnected || line.row.sectionRowIndex !== lines.length) frame.tBodies[0].insertBefore(line.row, frame.tBodies[0].rows[lines.length] ?? null);
        lines.push(line);
        height += line.row.offsetHeight;
      }
    }
    for (const line of this.#stuckLines) if (!lines.includes(line)) line.row.remove();
    this.#stuckLines = lines;
    if (this.#stuck) this.#stuck.hidden = lines.length === 0;
  }

  /** 그 행의 모양만 옮긴 줄. 누를 것과 초점 자리는 뺀다. */
  #still(key) {
    const at = this.locate(key);
    const entry = at < 0 ? { key, index: null, row: this.#view.source.rowOf?.(key) } : this.entry(at);
    if (!entry?.row) return null;
    const { left, right } = this.#view.columns.snapshot;
    const count = this.#columns.length;
    const [from, to] = this.#range ?? [left, count - right];
    const row = h("tr", {}, h("td", { className: `omgr-check${left > 0 ? " omgr-pin-left" : ""}` }));
    const gap = (columns) => { if (columns > 0) row.append(h("td", { colspan: String(columns), className: "omgr-gap" })); };
    const put = (column) => {
      const cell = this.#cell(entry, this.#columns[column], column);
      if (this.#values.has(cell) && cell.childNodes.length === 0) cell.textContent = this.#values.get(cell);
      this.pinCell(cell, column, 1);
      row.append(cell);
    };
    for (let column = 0; column < left; column += 1) put(column);
    gap(from - left);
    for (let column = from; column < to; column += 1) put(column);
    gap(count - right - to);
    for (let column = count - right; column < count; column += 1) put(column);
    this.#view.tree.mark(row, key);
    strip(row);
    return row;
  }

  /** 다시 맨 위에 둘 행의 본문 순번 */
  #targetAt({ index, fresh = null }) {
    return (fresh === null ? undefined : this.#all.inserted.find(({ key }) => key === fresh)?.at) ?? this.#bodyAt(index);
  }

  /** 고정 영역과 머리글을 뺀 본문의 높이 */
  get #room() {
    const { scroll, head } = this.#view;
    return Math.max(scroll.clientHeight - head.offsetHeight - this.top.offsetHeight - this.bottom.offsetHeight, 1);
  }

  /** 새로 만든 행이 있으면 true다. */
  #draw() {
    const { scroll } = this.#view;
    let made = false;
    let shown = [0, this.#bodyCount];
    if (this.virtual) {
      const room = this.#room;
      let scrollTo = scroll.scrollTop;
      if (this.#target) scrollTo = this.#port.restore(this.#targetAt(this.#target), this.#target.offset, room);
      for (let pass = 0; pass < 4; pass += 1) {
        const [first, end, before, after, place] = this.#port.window(scrollTo, room);
        shown = [first, end];
        made = this.#fill(first, end) || made;
        this.#space(before, after);
        if (Math.abs(place - scroll.scrollTop) > 0.5) scroll.scrollTop = place;
        const [row, offset] = this.#port.anchor(place);
        if (!this.#measure()) break;
        scrollTo = this.#port.restore(row, offset, room);
      }
    } else {
      made = this.#fill(0, this.#bodyCount);
      this.#space(0, 0);
      if (this.#target && this.#fixed) this.#scrollTo(this.#targetAt(this.#target), this.#target.offset);
    }
    this.#target = null;
    this.#view.loading.far(this.#list && this.#drawn.size > 0 && [...this.#drawn.values()].every((row) => this.#info.get(row).row === undefined && !this.#info.get(row).failed));
    if (this.#list && shown[1] > shown[0]) this.loader.want(Math.min(this.#origin(shown[0]), this.store.extent - 1), Math.min(this.#origin(shown[1] - 1) + 1, this.store.extent), this);
    return made;
  }

  /** 모두 그린 표에서 그 행을 맨 위로 옮긴다. */
  #scrollTo(at, offset) {
    const row = this.#drawn.get(at);
    if (row) this.#view.scroll.scrollTop = row.offsetTop - this.#view.head.offsetHeight - this.top.offsetHeight + offset;
  }

  /** 그린 행의 높이를 재어 알린다. 앞서 알던 것과 다르면 true다. */
  #measure() {
    const heights = [...this.#drawn].map(([at, row]) => {
      const below = this.#below(row.dataset.key).reduce((sum, element) => sum + (element.isConnected ? element.getBoundingClientRect().height : 0), 0);
      return [at, row.getBoundingClientRect().height + below];
    });
    let changed = false;
    for (const [at, height] of heights) {
      if (Math.abs(this.#port.rowHeight(at) - height) < 0.5) continue;
      this.#port.setHeight(at, height);
      changed = true;
    }
    return changed;
  }

  #space(before, after) {
    const fit = (element, height, put) => {
      if (height <= 0) {
        element.remove();
        return;
      }
      const cell = element.firstChild.firstChild;
      cell.colSpan = this.#columns.length + 1;
      cell.style.height = `${height}px`;
      if (!element.isConnected) put(element);
    };
    fit(this.before, before, (element) => this.body.before(element));
    fit(this.after, after, (element) => this.body.after(element));
  }

  /** `first`부터 `end` 앞까지만 남긴다. 새로 만든 행이 있으면 true다. */
  #fill(first, end) {
    for (const [at, row] of [...this.#drawn]) {
      const { index, row: value, failed } = this.#info.get(row);
      const stale = !value && (this.store.get(index) !== undefined || failed !== this.loader.failed(index));
      if (at >= first && at < end && !stale) continue;
      this.#motion.finish();
      this.#view.edits?.leaving(row);
      this.#custom.release(row);
      this.#park(row);
      for (const element of this.#below(row.dataset.key)) element.remove();
      row.remove();
      this.#drawn.delete(at);
    }
    const made = [];
    let cursor = this.body.firstChild;
    const put = (element) => {
      if (cursor === element) cursor = element.nextSibling;
      else this.body.insertBefore(element, cursor);
    };
    for (let at = first; at < end; at += 1) {
      let row = this.#drawn.get(at);
      if (!row) {
        this.#motion.finish();
        const entry = this.#bodyEntry(at);
        row = entry.row ? this.#row(entry) : this.#blank(entry);
        this.#drawn.set(at, row);
        if (entry.row) made.push(row);
      }
      put(row);
      for (const element of this.#below(row.dataset.key)) put(element);
    }
    this.#dress(made);
    return made.length > 0;
  }

  /** 그 행 바로 아래에 붙는 줄. 펼친 상세와 하위 행을 더 보는 자리다. */
  #below(key) {
    if (key === undefined) return [];
    const opened = this.#expanded.get(key);
    return [...(opened ? [opened.element] : []), ...(this.#view.tree?.tails(key, this) ?? [])];
  }

  /** 아직 받지 않은 행의 자리. 받지 못했으면 다시 시도하게 한다. */
  #blank(entry) {
    const failed = this.loader.failed(entry.index);
    const cell = h("td", { colspan: String(this.#columns.length + 1) });
    // 구간마다 한 번만 알린다.
    if (failed && (entry.index % this.store.size === 0 || !this.#drawn.has(entry.at - 1))) {
      cell.append(h("span", { text: this.#view.t("blockFailed") }), button(this.#view.t("retry"), () => {
        this.loader.retry();
        this.settleAll();
      }, "omgr-button omgr-link"));
    } else {
      // 이어지는 빈자리의 첫 줄에만 돌린다.
      const first = entry.index % this.store.size === 0 || !this.#drawn.has(entry.at - 1);
      cell.append(h("span", { className: first ? "omgr-spinner omgr-spinner-small" : "omgr-placeholder-bar", "aria-hidden": "true" }));
    }
    const row = h("tr", { className: "omgr-placeholder" }, cell);
    this.#info.set(row, { ...entry, failed, cells: [], element: row });
    this.#mark(row, entry);
    return row;
  }

  /** 줄무늬와 화면 낭독기가 읽는 순번은 그린 행이 아니라 표 전체에서 센다. */
  #mark(row, entry) {
    row.classList.toggle("omgr-even", entry.zone === "body" && entry.at % 2 === 1);
    if (this.virtual) row.setAttribute("aria-rowindex", String(this.#numberOf(entry) + this.#view.head.rows.length + 1));
  }

  #row(entry) {
    const view = this.#view;
    const { key, index, zone, fresh = false } = entry;
    const known = index !== null;
    const input = h("input", {
      type: "checkbox", tabindex: "-1",
      "aria-label": known ? view.t("selectRow", { row: this.store.offset + index + 1 }) : view.t("selectPinned"),
      on: { click: (event) => view.onCheck(event) },
    });
    const check = h("td", { className: "omgr-check" }, h("label", {}, input));
    const element = h("tr", {}, check);
    const { left, right } = view.columns.snapshot;
    if (left > 0) check.classList.add("omgr-pin-left");
    if (fresh) {
      input.parentElement.hidden = true;
      element.classList.add("omgr-new-row");
    }
    const heading = view.tree?.heading(key) ?? null;
    if (heading) {
      element.classList.add("omgr-heading", "omgr-openable");
      const { leaves, children } = view.tree.node(key);
      input.setAttribute("aria-label", view.t("groupSelect", { name: view.group.pathText(key), count: leaves ?? children }));
      if (!view.tree.linked) input.parentElement.hidden = true;
    }
    if (known && !heading && view.options.formulas?.addresses) check.firstChild.dataset.number = String(this.store.offset + index + 1);
    if (key !== undefined) {
      element.dataset.key = key;
      input.dataset.focus = `check:${key}`;
      if (view.options.expands && zone === "body" && !heading) {
        check.append(button("", () => this.toggleExpanded(key), "omgr-expander"));
        check.lastChild.tabIndex = -1;
      }
      if (zone !== "body" && !fresh) {
        element.classList.add("omgr-pinned-row");
        const required = view.options.pinnedRows.required.includes(key) || !view.options.settings?.pins;
        const mark = required ? h("span", { className: "omgr-pin-mark", title: view.t("pinned") }) : button("", () => view.pinRows([key], null), "omgr-pin-mark omgr-unpin");
        if (!required) {
          mark.dataset.focus = `unpin:${key}`;
          mark.title = view.t("unpinRow");
          mark.setAttribute("aria-label", mark.title);
        }
        check.append(mark);
      }
    }
    const href = key !== undefined && view.mayOpen(key) ? view.href(key) : null;
    const cells = [];
    const count = this.#columns.length;
    const [from, to] = this.#range ?? [left, count - right];
    const gap = (columns) => { if (columns > 0) element.append(h("td", { colspan: String(columns), className: "omgr-gap" })); };
    const put = (column) => {
      const cell = this.#cell(entry, this.#columns[column], column, href, element);
      cells[column] = cell;
      if (this.#range) cell.setAttribute("aria-colindex", String(column + 2));
      this.pinCell(cell, column, 1);
      element.append(cell);
    };
    for (let column = 0; column < left; column += 1) put(column);
    gap(from - left);
    for (let column = from; column < to; column += 1) put(column);
    gap(count - right - to);
    for (let column = count - right; column < count; column += 1) put(column);
    this.#info.set(element, { ...entry, cells, element, names: this.names });
    this.#mark(element, entry);
    if (key !== undefined) view.edits?.paintRow(element, key);
    if (key !== undefined) view.tree?.mark(element, key);
    if (!heading) view.cards?.dress(element, key);
    return element;
  }

  /** 고정한 열의 셀이 멈출 자리. 머리글도 같은 것을 쓴다. */
  pinCell(cell, column, span) {
    const { left, right, visible } = this.#view.columns.snapshot;
    const last = visible.length - column - span;
    if (column < left) {
      cell.classList.add("omgr-pin-left");
      cell.style.insetInlineStart = `var(--omgr-left-${column})`;
      if (column + span === left) cell.classList.add("omgr-pin-edge");
    } else if (last < right) {
      cell.classList.add("omgr-pin-right");
      cell.style.insetInlineEnd = `var(--omgr-right-${last})`;
      if (last + span === right) cell.classList.add("omgr-pin-edge");
    }
  }

  /** `owner`는 셀이 들어갈 행이다. 행 없이 글자만 읽을 때는 사용자 정의 셀로 부르지 않는다. */
  #cell(entry, column, place, href = null, owner = null) {
    const { access, options, cellContext, format, edits } = this.#view;
    const { key, index, row: stored, fresh = false } = entry;
    if (this.#view.tree?.heading(key)) {
      const heading = this.#headingCell(key, column, place);
      this.#view.cards?.mark(heading, column);
      return heading;
    }
    const row = this.#shownRow(entry);
    const value = row[column.key];
    column = this.#view.columnOf(key, column.key, stored);
    const typed = edits && key !== undefined ? edits.rawText(key, column.key) : null;
    const cell = h("td", { className: `omgr-${column.align}`, tabindex: "-1", "data-focus": `cell:${key ?? index}:${column.key}` });
    const custom = column.cell?.kind === "custom";
    const { unshown } = this.#view;
    if (custom) {
      this.#values.set(cell, cellText(column, value, row, cellContext));
      this.#custom.place(cell, { column, value, row, key, result: this.store.result }, owner);
    } else if (column.blank) cell.classList.add("omgr-blank");
    else if (typed !== null) cell.textContent = typed;
    else if (column.cell) renderCell(cell, { column, value, row, key }, cellContext);
    // 고칠 수 있는 열은 고를 때 본 이름으로 보인다.
    else cell.textContent = column.editor ? cellText(column, value, row, cellContext) : format(column, value, row);
    // 빈 칸과 구별되게 적는다. 복사와 내보내기에는 빈 글자를 쓴다.
    const failed = !custom && unshown !== this.#view.unshown && cell.textContent === "";
    if (failed) {
      cell.append(h("span", { className: "omgr-cell-failed", text: this.#view.t("cellFailed") }));
      this.#values.set(cell, "");
    }
    this.#signs.set(cell, signature(value));
    this.#view.cards?.mark(cell, column);
    // 앱이 그린 단추와 입력은 링크 안에 넣지 않는다.
    if (place === 0 && href && !custom && !column.blank && !cell.querySelector(".omgr-cell-action")) {
      cell.replaceChildren(h("a", { className: "omgr-detail-link", href, tabindex: "-1", draggable: "false" }, ...cell.childNodes));
    }
    if (owner && key !== undefined && options.reveal) this.#view.reveals.paint(cell, key, column.key);
    if (owner && access.varies("copy") && !access.allows("copy", { key: key ?? null, column: column.key, row })) cell.classList.add("omgr-no-copy");
    if (!column.wrap) cell.classList.add("omgr-nowrap");
    if (failed) cell.title = this.#view.t("cellFailedHelp");
    else if (!column.wrap || options.rowSizing === "fixed") cell.title = this.textOf(cell);
    // 원래 값이 숫자면 복사할 때 부호를 수식으로 보지 않는다.
    if (typeof value === "number") this.#numeric.add(cell);
    this.#place.set(cell, place);
    if (!fresh) this.#view.tree?.dress(cell, { key, row: stored }, column);
    // 오류의 글자는 표시 형식이나 링크를 거치지 않는다.
    if (typed === null) this.#view.formulas?.paint(cell, key, column.key);
    if (edits) edits.paint(cell, key, column.key, stored);
    return cell;
  }

  /** 묶음의 줄에 놓는 셀. 원본의 값이 아니므로 편집, 링크와 서식을 거치지 않는다. */
  #headingCell(key, column, place) {
    const cell = h("td", { className: `omgr-${column.align} omgr-nowrap`, tabindex: "-1", "data-focus": `cell:${key}:${column.key}` });
    const text = this.#view.tree.dressHeading(cell, key, column);
    this.#values.set(cell, text);
    this.#signs.set(cell, text);
    if (column.rollup && place !== 0) this.#numeric.add(cell);
    this.#place.set(cell, place);
    return cell;
  }

  /** 저장하지 않은 값을 겹친 행. 서식과 집계는 저장된 값을 쓴다. */
  #shownRow({ key, row }) {
    if (key === undefined) return row;
    const typed = this.#view.edits?.shown(key, row) ?? row;
    return this.#view.tree?.shown(key, typed) ?? typed;
  }

  /** 그 행의 지금 값 */
  #latest({ key, index, row, fresh }) {
    if (fresh) return this.#view.edits.freshRow(key) ?? row;
    const stored = index === null ? undefined : this.store.get(index);
    return stored !== undefined && this.#keyOf(stored) === key ? stored : this.#all.known.get(key)?.row ?? row;
  }

  /**
   * 그려 둔 행의 값과 표시만 바꾼다. 셀 요소는 그대로 두어 초점, 누르던 자리와 고른 범위가 끊기지 않는다.
   * `keys`가 없으면 모든 행, `names`가 있으면 그 열만이다.
   */
  redraw(keys = null, names = null) {
    this.#view.tree?.recount();
    const wanted = keys && new Set(keys);
    for (const layer of this.layers) layer.#repaint(wanted, names);
  }

  #repaint(wanted, names) {
    const { edits, options, access, reveals } = this.#view;
    for (const [, info] of this.own()) {
      if (info.key === undefined || (wanted && !wanted.has(info.key))) continue;
      const row = this.#latest(info);
      info.row = row;
      if (info.zone !== "body") this.#all.shown[info.zone][info.at].row = row;
      else if (info.fresh) this.#all.inserted.find(({ key }) => key === info.key).row = row;
      const drawn = [];
      info.cells.forEach((cell, at) => {
        const column = this.#columns[at];
        if ((names && !names.includes(column.key)) || edits?.holds(cell) || cell.classList.contains("omgr-revealed")) return;
        this.#refresh(info, cell, column, at);
        drawn.push([cell, column]);
        if (options.reveal) reveals.paint(cell, info.key, column.key);
        cell.classList.toggle("omgr-no-copy", access.varies("copy") && !access.allows("copy", { key: info.key, column: column.key, row }));
      });
      this.#custom.sync(info.element);
      this.#highlightCells(drawn);
      this.#paintFormats([info.element]);
      edits?.paintRow(info.element, info.key);
      this.#view.live?.paint(info);
      this.#view.crowd?.paint(info);
      this.#view.find?.paintRow(info);
    }
  }

  #refresh(info, cell, column, at) {
    column = this.#view.columnOf(info.key, column.key, info.row);
    if (column.cell?.kind === "custom" && !this.#view.tree?.heading(info.key)) {
      const row = this.#shownRow(info);
      this.#values.set(cell, cellText(column, row[column.key], row, this.#view.cellContext));
      this.#custom.place(cell, { column, value: row[column.key], row, key: info.key, result: this.store.result }, info.element);
      this.#view.edits?.paint(cell, info.key, column.key, info.row);
      return;
    }
    const link = at === 0 && !info.fresh && this.#view.mayOpen(info.key) ? this.#view.href(info.key) : null;
    const made = this.#cell(info, column, at, link);
    const failed = cell.querySelector(".omgr-cell-failed") !== null;
    if (made.innerHTML !== cell.innerHTML) cell.replaceChildren(...made.childNodes);
    cell.classList.toggle("omgr-rollup", made.classList.contains("omgr-rollup"));
    cell.classList.toggle("omgr-editable", made.classList.contains("omgr-editable"));
    if (this.#values.has(made)) this.#values.set(cell, this.#values.get(made));
    else if (failed) this.#values.delete(cell);
    for (const name of ["title", "aria-label", "aria-description", "aria-invalid", "aria-readonly", "data-edit", "data-formula"]) {
      if (made.hasAttribute(name)) cell.setAttribute(name, made.getAttribute(name));
      else cell.removeAttribute(name);
    }
    this.#signs.set(cell, this.#signs.get(made));
    if (this.#numeric.has(made)) this.#numeric.add(cell);
    else this.#numeric.delete(cell);
  }

  /** 새로 만든 행에 검색 강조, 서식과 갱신 표시를 입힌다. */
  #dress(rows) {
    if (rows.length === 0) return;
    // 화면에 넣은 뒤에 만들어 크기를 잴 수 있게 한다.
    for (const row of rows) this.#custom.sync(row);
    const { host, scroll } = this.#view;
    if (this.#held?.isConnected && host.getRootNode().activeElement === scroll) {
      this.#held.focus({ preventScroll: true });
      this.#held = null;
    }
    this.#highlight(rows);
    this.#paintFormats(rows);
    for (const row of rows) {
      const { key } = this.#info.get(row);
      this.#renderExpander(row);
      for (const column of this.#all.busy.get(key) ?? []) this.#showBusy(key, column, true);
      this.#view.live?.paint(this.#info.get(row));
      this.#view.crowd?.paint(this.#info.get(row));
      this.#view.find?.paintRow(this.#info.get(row));
    }
  }

  // ── 고정한 행과 요약 행 ───────────────────────────────────────

  #drawPinned() {
    const { options } = this.#view;
    const show = this.#result >= 0 && !this.store.empty;
    this.#motion.finish();
    this.#totals.clear();
    this.#pinned.clear();
    const totals = show ? this.#view.totals?.rows() ?? [] : [];
    for (const [zone, group] of [["top", this.top], ["bottom", this.bottom]]) {
      this.#view.edits?.leaving(group);
      for (const row of group.children) this.#custom.release(row);
      this.#park(group);
      const rows = this.#all.shown[zone].map((entry) => {
        const element = this.#row(entry);
        this.#pinned.set(entry, element);
        return element;
      });
      const summary = show ? options.summaryRows.filter(({ position }) => position === zone).map((row) => this.#summaryRow(row)) : [];
      summary.push(...totals.filter(({ position }) => position === zone).map((row) => this.#totalsRow(row)));
      group.replaceChildren(...rows, ...summary);
      this.#dress(rows);
      if (rows.length + summary.length === 0) group.remove();
      else if (!group.isConnected) this.#view.table[zone === "top" ? "insertBefore" : "append"](group, ...(zone === "top" ? [this.#view.table.tBodies[0] ?? null] : []));
    }
  }

  /** 앱이나 서버가 계산한 값을 보인다. 건수, 선택과 셀 이동에는 넣지 않는다. */
  #summaryRow({ id, label, cells }) {
    const view = this.#view;
    if (!this.#all.summary.has(id)) this.#all.summary.set(id, this.#summarize(id, cells));
    const values = this.#all.summary.get(id);
    const { left } = view.columns.snapshot;
    const element = h("tr", { className: "omgr-summary-row" }, h("td", { className: `omgr-check${left > 0 ? " omgr-pin-left" : ""}` }));
    // 이름은 값이 없는 첫 칸에 둔다.
    const named = this.#columns.findIndex(({ key }) => values[key] === undefined);
    this.#columns.forEach((column, index) => {
      const value = values[column.key];
      const text = value === undefined ? "" : view.format(column, value, values);
      const cell = h("td", { className: `omgr-${column.align}`, text: index === named ? label : text });
      if (index === named) cell.classList.add("omgr-summary-label");
      else view.cards?.mark(cell, column);
      this.pinCell(cell, index, 1);
      element.append(cell);
    });
    if (named < 0) element.setAttribute("aria-label", label);
    this.#info.set(element, { zone: "summary", cells: [] });
    queueMicrotask(() => { if (element.isConnected) this.#pinHeights.set(`summary ${id}`, element.getBoundingClientRect().height); });
    return element;
  }

  /** 표가 계산한 집계. 계산하지 못했으면(`missing`) 값 없이 까닭을 이름 옆에 적는다. */
  #totalsRow({ id, label, note, missing, cells }) {
    const { left } = this.#view.columns.snapshot;
    const element = h("tr", { className: "omgr-summary-row omgr-totals-row", "data-totals": id }, h("td", { className: `omgr-check${left > 0 ? " omgr-pin-left" : ""}` }));
    const named = this.#columns.findIndex(({ key }) => cells[key] === undefined);
    this.#columns.forEach((column, index) => {
      const cell = h("td", { className: `omgr-${column.align}`, text: index === named ? label : missing ? "" : cells[column.key] ?? "" });
      if (index === named) {
        cell.classList.add("omgr-summary-label");
        if (note) cell.append(h("span", { className: "omgr-totals-note", text: note }));
      } else this.#view.cards?.mark(cell, column);
      this.pinCell(cell, index, 1);
      element.append(cell);
    });
    if (named < 0) element.setAttribute("aria-label", note ? `${label}. ${note}` : label);
    this.#info.set(element, { zone: "summary", cells: [] });
    this.#totals.set(id, { element, text: JSON.stringify([label, note, cells]) });
    return element;
  }

  /** 고른 행이나 값이 바뀌었으면 달라진 집계 행만 바꾼다. */
  #paintTotals() {
    if (this.#totals.size === 0) return;
    for (const row of this.#view.totals.rows()) {
      const drawn = this.#totals.get(row.id);
      if (drawn && drawn.text !== JSON.stringify([row.label, row.note, row.cells])) drawn.element.replaceWith(this.#totalsRow(row));
    }
  }

  #summarize(id, cells) {
    const { source, options, snapshot } = this.#view;
    const given = this.#all.given?.[id];
    if (!options.local) return typeof given === "object" && given !== null ? given : {};
    try {
      return cells({ rows: source.resultRows(snapshot.total ?? 0) }) ?? {};
    } catch (error) {
      this.#view.handlerFailed(error);
      return {};
    }
  }

  // ── 가로 범위 ─────────────────────────────────────────────────

  /** 보이는 가운데 열이 그려 둔 범위를 벗어나면 다시 만든다. */
  #fitColumns() {
    const { scroll, columns } = this.#view;
    const { left, right } = columns.snapshot;
    const last = this.#columns.length - right;
    let range = null;
    if (this.virtual && last - left > WIDE && !this.#view.cards?.on) {
      const { starts, leftWidth, rightWidth } = columns.positions;
      const from = scrolled(scroll) + leftWidth;
      const to = scrolled(scroll) + scroll.clientWidth - rightWidth;
      let first = left;
      while (first < last - 1 && starts[first + 1] <= from) first += 1;
      let end = first + 1;
      while (end < last && starts[end] < to) end += 1;
      if (this.#range && this.#range[0] <= first && this.#range[1] >= end) return false;
      range = [Math.max(first - SIDE_COLUMNS, left), Math.min(end + SIDE_COLUMNS, last)];
    }
    if (range === this.#range) return false;
    this.#range = range;
    this.#clearRows();
    this.#drawPinned();
    return true;
  }

  // ── 표시 ─────────────────────────────────────────────────────

  /** 화면에 보인 글자에서만 강조한다. 가린 값의 원문은 쓰지 않는다. */
  #highlight(rows) {
    this.#highlightCells(rows.flatMap((row) => this.#info.get(row).cells.flatMap((cell, column) => [[cell, this.#columns[column]]])));
  }

  #highlightCells(list) {
    const { search } = this.#view.snapshot.query;
    if (search.trim() === "") return;
    // 이미 강조한 셀은 넘긴다.
    const cells = list.filter(([cell, column]) => column.searchable && !cell.querySelector(".omgr-mark")).map(([cell]) => cell);
    if (cells.length === 0) return;
    const ranges = JSON.parse(this.#view.highlightAll(JSON.stringify(cells.map((cell) => this.textOf(cell))), search));
    cells.forEach((cell, index) => {
      // 앱이 그린 내용은 고치지 않고 셀에 표시한다.
      if (this.#values.has(cell)) cell.classList.toggle("omgr-cell-match", ranges[index].length > 0);
      else if (ranges[index].length > 0) markText(cell.querySelector(":scope > .omgr-tree-text") ?? cell, ranges[index]);
    });
  }

  /** 서식이나 비교할 자료가 바뀌었으면 그려 둔 행을 모두 다시 칠한다. */
  #repaintFormats() {
    const { formats, options } = this.#view;
    const grown = this.#version !== this.store.version && this.#list && !options.local && formats.some(isScoped);
    this.#version = this.store.version;
    if (formats === this.#formats && !grown) return;
    this.#formats = formats;
    this.store.forgetLooks();
    this.#paintFormats([...this.own()].map(([, { element }]) => element));
  }

  #paintFormats(rows) {
    for (const row of rows) {
      const entry = this.#info.get(row);
      if (this.#view.tree?.heading(entry.key)) continue;
      const { row: whole, cells } = this.#lookOf(entry);
      entry.cells.forEach((cell, column) => {
        paintLook(cell, mergeLook(whole, cells.get(this.#columns[column].key)), this.#view.t);
      });
    }
  }

  #lookOf({ index, row }) {
    const { store } = this;
    const { local } = this.#view.options;
    if (index !== null && index >= 0 && store.get(index) === row) {
      const block = store.blockOf(index);
      for (const [, part, number] of store.blocks()) {
        if (number !== block) continue;
        const { query } = this.#view.snapshot;
        const page = this.#list ? [block, store.size] : [query.page, query.pageSize];
        part.looks ??= this.#judge(part.rows, local ? (key, test) => this.#view.source.marks(key, test, ...page) : null);
        return part.looks[index % store.size];
      }
    }
    // 다른 쪽에서 가져온 고정 행이다. 전체 순번을 알면 전체 기준의 서식도 쓴다.
    const place = index === null ? null : store.offset + index;
    const size = this.#list ? store.size : this.#view.snapshot.query.pageSize;
    const marks = local && place !== null
      ? (key, test) => this.#view.source.marks(key, test, Math.floor(place / size) + 1, size)?.slice(place % size, (place % size) + 1) ?? null
      : null;
    return this.#judge([row], marks, marks ? undefined : (rule) => !isScoped(rule))[0];
  }

  #judge(rows, marksOf, keep = () => true) {
    const { columns, columnsByKey, formats, snapshot, evaluate } = this.#view;
    return applyFormats({
      rules: formats.filter(keep), columns: this.layers.length > 1 ? [...new Set(this.layers.flatMap(({ names }) => names))] : columns.visible, allowed: snapshot.columns, columnsByKey, rows, marksOf, evaluate,
      scopeOf: (key) => (this.#list ? [...this.store.blocks()].flatMap(([, part]) => part.rows.map((row) => row[key])) : null),
      failed: (error) => this.#view.handlerFailed(error),
    });
  }

  /** 하위 표에 내역을 보이고 있는 행 */
  markLinked(keys) {
    if (keys.length === this.#all.linked.size && keys.every((key) => this.#all.linked.has(key))) return;
    this.#all.linked = new Set(keys);
    for (const layer of this.layers) layer.#paintStates();
  }

  /** 선택, 권한과 누를 수 있는지를 지금 상태에 맞춘다. */
  #paintStates() {
    const view = this.#view;
    const { can, status } = view.snapshot;
    const drawn = [...this.own()].map(([, info]) => info);
    const keyed = drawn.filter(({ key, fresh }) => key !== undefined && !fresh);
    const flags = view.core.call("selected", keyed.map(({ key }) => key));
    const selected = new Set(keyed.filter((_, at) => flags[at] === 1));
    const openable = view.canActivate();
    // 규칙이 없는 표에서 행마다 묻지 않는다.
    const varies = { select: view.access.varies("select"), detail: view.access.varies("detail") };
    for (const info of drawn) {
      const row = info.element;
      const input = row.cells[0].querySelector("input");
      const linked = info.key !== undefined && this.#all.linked.has(info.key);
      row.classList.toggle("omgr-linked", linked);
      if (linked) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
      const branch = info.key !== undefined && !info.fresh && view.tree?.isBranch(info.key) ? view.tree.stateOf(info.key) : null;
      input.checked = branch === null ? selected.has(info) : branch === "all";
      input.indeterminate = branch === "some";
      row.classList.toggle("omgr-selected", input.checked);
      row.setAttribute("aria-selected", String(input.checked));
      if (status === "loading") continue;
      const allows = (action) => !varies[action] || (info.key !== undefined && view.access.allows(action, { key: info.key, row: info.row }));
      input.disabled = info.fresh || !can.select || !allows("select");
      const opens = ["detail", "newTab"].includes(view.options.rowClick) ? "detail" : view.options.rowClick === "select" ? "select" : null;
      row.classList.toggle("omgr-openable", row.classList.contains("omgr-heading") || (openable && !info.fresh && (opens === null || allows(opens))));
      // 상세 권한이 없으면 주소도 남기지 않는다.
      if (view.options.expands && info.zone === "body" && info.key !== undefined) {
        const may = allows("detail");
        const expander = row.querySelector(".omgr-expander");
        if (expander) expander.hidden = !may;
        if (!may && this.#expanded.has(info.key)) this.#collapse(info.key);
      }
      const link = row.querySelector(".omgr-detail-link");
      if (link && (!can.detail || !allows("detail"))) link.replaceWith(...link.childNodes);
    }
    const { table, head } = view;
    if (this.virtual) table.setAttribute("aria-rowcount", String(view.uncounted ? -1 : this.count + head.rows.length + this.#summaries.length));
    else table.removeAttribute("aria-rowcount");
    if (this.#range) table.setAttribute("aria-colcount", String(this.#columns.length + 1));
    else table.removeAttribute("aria-colcount");
  }

  /** 가려진 내용이 있는 쪽의 고정 경계에만 그림자를 둔다. */
  #edges() {
    const { scroll, host } = this.#view;
    const sides = [];
    // 왼쪽은 줄이 시작하는 쪽이다. RTL에서는 화면의 오른쪽이다.
    if (scrolled(scroll) > 0) sides.push("left");
    if (scrolled(scroll) + scroll.clientWidth < scroll.scrollWidth - 1) sides.push("right");
    if (scroll.scrollTop > 0) sides.push("top");
    if (scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1) sides.push("bottom");
    const edges = sides.join(" ");
    // 나눈 표에서는 영역마다 가려진 쪽이 다르다.
    const frame = this.#view.box ?? host;
    if (frame.dataset.edges !== edges) frame.dataset.edges = edges;
  }

  // ── 이동 ─────────────────────────────────────────────────────

  /** 그 셀을 그리고 보이는 곳까지 옮긴다. */
  reveal(number, column) {
    this.#motion.finish();
    const { scroll, columns, head, cards } = this.#view;
    const { key } = this.entry(number) ?? {};
    if (cards?.reach(key, this.#columns[column]?.key)) for (const [, info] of this.drawn()) if (info.key === key) cards.show(info.element, key);
    const at = number - this.#all.shown.top.length;
    if (this.virtual && at >= 0 && at < this.#bodyCount) {
      // 높이를 재고 나면 자리가 조금 달라질 수 있어 한 번 더 맞춘다.
      for (let pass = 0; pass < 2; pass += 1) {
        scroll.scrollTop = this.#port.reveal(at, scroll.scrollTop, this.#room);
        this.#draw();
      }
    }
    const { left, right } = columns.snapshot;
    if (this.#range && column >= left && column < this.#columns.length - right) {
      const { starts, leftWidth, rightWidth } = columns.positions;
      const low = starts[column + 1] - scroll.clientWidth + rightWidth;
      scrollFrom(scroll, Math.max(Math.min(scrolled(scroll), starts[column] - leftWidth), low));
    }
    if (this.#fitColumns()) this.#draw();
    this.#paintStates();
    this.#edges();
    const { tree, options } = this.#view;
    // 위에 남는 상위 행이 옮겨 간 셀을 덮지 않게 한다.
    const stuck = this.#fixed && options.tree?.stick && tree ? Math.min(tree.chainOf(this.entry(number)?.key).length, STUCK) * rowHeight(this.#view.density) : 0;
    const top = (this.#fixed ? head.offsetHeight + this.top.offsetHeight : 0) + stuck;
    const bottom = this.#fixed ? this.bottom.offsetHeight : 0;
    // 카드에는 고정한 열이 없다.
    const { leftWidth, rightWidth } = cards?.on ? { leftWidth: 0, rightWidth: 0 } : columns.positions;
    Object.assign(scroll.style, { scrollPaddingBlock: `${top}px ${bottom}px`, scrollPaddingInline: `${leftWidth}px ${rightWidth}px` });
    const cell = this.cell(number, column);
    // 아래에 떠 있는 저장 띠가 셀을 덮지 않게 한다. 높이를 정한 표는 표 안에서 움직이므로 비켜 둘 것이 없다.
    const bar = this.#fixed ? 0 : this.#view.editBar?.element.offsetHeight ?? 0;
    if (cell) cell.style.scrollMarginBottom = bar > 0 ? `${bar}px` : "";
    // 고정한 셀은 이미 보이므로 가로로 움직이지 않는다.
    cell?.scrollIntoView({ block: "nearest", inline: "nearest" });
    return cell;
  }

  /** 자료의 순번으로 그 행을 맨 위에 둔다. */
  scrollTo(index) {
    if (!Number.isInteger(index) || index < 0 || this.store.empty) return false;
    this.store.reach(index);
    this.#target = { index: Math.min(index, Math.max(this.store.extent - 1, 0)), offset: 0 };
    if (this.#fixed) this.settle();
    else {
      this.#target = null;
      this.#drawn.get(this.#bodyAt(index))?.scrollIntoView({ block: "start", inline: "nearest" });
    }
    return true;
  }

  indexOf(key) {
    return this.entry(this.locate(key))?.index ?? -1;
  }

  // ── 움직임 ───────────────────────────────────────────────────

  /** 다시 그리기 전의 자리와 값을 잰다. 새 응답을 받았거나 열을 옮긴 때에만 잰다. */
  #capture(fresh) {
    const arrived = fresh && this.#arrived;
    if (fresh) this.#arrived = false;
    this.#motion.finish();
    this.#previous = null;
    const { host, columns, scroll } = this.#view;
    const before = this.#columns.map(({ key }) => key);
    const after = columns.visible;
    const reordered = before.length === after.length && before.some((key, at) => key !== after[at]) && before.every((key) => after.includes(key));
    if ((!arrived && !reordered) || scroll.hidden || this.#drawn.size > MOTION_ROWS) return;
    if (!motionAllowed(host) || performance.now() - this.#scrolledAt < SCROLLING) return;
    const { starts } = columns.positions;
    // 볼 수 없게 된 열의 값을 사라지는 행에 옮기지 않는다.
    const same = before.every((key) => this.#view.snapshot.columns.includes(key));
    this.#previous = {
      rows: arrived && same ? this.#snapshotRows() : null,
      columns: reordered ? new Map(before.map((key, at) => [key, starts[at]])) : null,
    };
  }

  /** 그려 둔 행의 키마다 화면에서의 자리와 값의 글자를 모은다. */
  #snapshotRows() {
    const origin = this.#view.scroll.getBoundingClientRect().top;
    const rows = new Map();
    for (const [, info] of this.own()) {
      if (info.key === undefined) continue;
      const box = info.zone === "body" ? info.element.getBoundingClientRect() : null;
      const values = new Map();
      info.cells.forEach((cell, column) => values.set(this.#columns[column].key, this.#signs.get(cell)));
      rows.set(info.key, { top: box && box.top - origin, height: box?.height ?? 0, values, element: info.element });
    }
    return rows;
  }

  /** 새 모습을 잰 다음에 움직임을 시작한다. */
  #play() {
    const previous = this.#previous;
    this.#previous = null;
    if (!previous || !motionAllowed(this.#view.host)) return;
    if (previous.columns) this.#slideColumns(previous.columns);
    if (previous.rows) this.#moveRows(previous.rows);
  }

  #slideColumns(before) {
    if (this.#drawn.size > CHANGE_LIMIT) return;
    const { starts } = this.#view.columns.positions;
    const rows = [...this.own()].map(([, info]) => info);
    this.#columns.forEach(({ key }, column) => {
      const dx = before.get(key) - starts[column];
      if (!dx) return;
      const cells = [this.#view.head.querySelector(`th[data-column="${CSS.escape(key)}"]`), ...rows.map((info) => info.cells[column])];
      for (const cell of cells) {
        if (cell) this.#motion.run(cell, [{ transform: `translateX(${dx}px)` }, { transform: "translateX(0)" }]);
      }
    });
  }

  #moveRows(before) {
    const after = this.#snapshotRows();
    const plan = planRows(before, after, (key) => this.has(key));
    if (!plan) return;
    const { scroll, table, head, host } = this.#view;
    const area = scroll.getBoundingClientRect();
    const bounds = table.getBoundingClientRect();
    const low = head.getBoundingClientRect().bottom - area.top;
    const high = bounds.bottom - area.top;
    const inView = ({ top, height }) => top + height > 0 && top < scroll.clientHeight;

    for (const key of plan.moved) {
      const [from, to] = [before.get(key), after.get(key)];
      if (!inView(from) && !inView(to)) continue;
      // 표 밖에서 출발하면 스크롤 영역이 늘어나므로 표 안으로 당긴다.
      const start = Math.min(Math.max(from.top, low), Math.max(high - to.height, low));
      const row = to.element;
      row.classList.add("omgr-flip");
      this.#motion.run(row, [{ transform: `translateY(${start - to.top}px)` }, { transform: "translateY(0)" }], {
        cleanup: () => row.classList.remove("omgr-flip"),
      });
    }
    for (const key of plan.appeared) this.#motion.run(after.get(key).element, [{ opacity: 0 }, { opacity: 1 }]);

    // 아직 받지 않은 자리가 있으면 사라진 행인지 알 수 없다.
    const known = !this.body.querySelector(".omgr-placeholder");
    const gone = known ? plan.vanished.map((key) => before.get(key)).filter((row) => row.top !== null && inView(row)) : [];
    if (gone.length > 0) this.#fadeOut(gone, low);

    const mark = getComputedStyle(host).getPropertyValue("--omgr-mark").trim() || "#ffe58a";
    for (const [key, columns] of plan.changed) {
      const { element } = after.get(key);
      const { cells } = this.#info.get(element);
      for (const name of columns) {
        const cell = cells[this.#columns.findIndex((column) => column.key === name)];
        if (cell) this.#motion.run(cell, [{ backgroundColor: mark }, { backgroundColor: getComputedStyle(cell).backgroundColor }], { duration: 200 });
      }
    }
  }

  /**
   * 사라진 행은 표 밖의 덮개에 본을 떠 흐려지게 한다. 새 행의 자리, 초점, 선택과 높이에는 관여하지 않는다.
   * 키, 초점 자리와 조작할 것을 떼어 내 행으로 다루지 않게 한다.
   */
  #fadeOut(rows, low) {
    const { scroll, table } = this.#view;
    const layer = h("div", { className: "omgr-ghosts", "aria-hidden": "true", inert: "" });
    Object.assign(layer.style, {
      top: `${scroll.scrollTop + low}px`, left: `${scroll.scrollLeft}px`,
      width: `${scroll.clientWidth}px`, height: `${Math.max(scroll.clientHeight - low, 0)}px`,
    });
    for (const { element, top } of rows) {
      // 초점을 되찾는 쪽이 옛 셀을 다시 붙은 것으로 보지 않도록 복제본을 둔다. 앱이 그린 셀은 복제하지 않고 글자만 옮긴다.
      const row = element.cloneNode(false);
      for (const cell of element.cells) {
        const copy = cell.cloneNode(false);
        if (this.#values.has(cell)) copy.append(this.#values.get(cell));
        else if (!cell.classList.contains("omgr-check")) copy.append(...[...cell.childNodes].map((node) => node.cloneNode(true)));
        row.append(copy);
      }
      strip(row);
      const ghost = h("table", { className: "omgr-table omgr-ghost" }, table.querySelector("colgroup").cloneNode(true), h("tbody", {}, row));
      Object.assign(ghost.style, { width: table.style.width, top: `${top - low}px`, insetInlineStart: `${-scrolled(scroll)}px` });
      layer.append(ghost);
    }
    scroll.append(layer);
    this.#motion.run(layer, [{ opacity: 1 }, { opacity: 0 }], { fill: "forwards", cleanup: () => layer.remove() });
  }

  // ── 펼친 영역과 갱신 표시 ─────────────────────────────────────

  async toggleExpanded(key) {
    const view = this.#view;
    if (!view.options.expands || !this.has(key)) return;
    const opened = this.#expanded.get(key);
    if (!opened && !this.#mayExpand(key)) {
      view.say(view.t("detailLimited"));
      return;
    }
    const refresh = () => {
      for (const [, { element }] of this.own()) this.#renderExpander(element);
      this.settle();
    };
    if (opened) {
      if (this.#isDirty(opened)) {
        view.say(view.t("expandUnsaved"));
        return;
      }
      this.#collapse(key);
      refresh();
      return;
    }
    const controller = new AbortController();
    const cell = h("td", { colspan: String(this.#columns.length + 1) }, waiting(view.t("status.loading")));
    const entry = { controller, element: h("tr", { className: "omgr-expanded" }, cell), grid: null };
    this.#expanded.set(key, entry);
    refresh();
    try {
      const request = { key, row: this.rowOf(key) };
      const context = { signal: controller.signal };
      let content;
      if (view.options.detailGrid) {
        const made = await view.openDetailGrid(request, context);
        entry.grid = made?.grid ?? null;
        content = made?.place;
      } else content = await view.options.renderExpanded(request, context);
      if (controller.signal.aborted) return;
      cell.replaceChildren(content instanceof Node ? content : String(content ?? ""));
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = codeOf(error);
      if (isAccessCode(code)) {
        view.loseAccess(code, error?.requestId);
        return;
      }
      setText(cell, view.t("expandFailed"));
      view.report(code, error?.requestId);
    }
    this.settle();
  }

  collapseAll() {
    for (const layer of this.layers) layer.#foldAll();
  }

  /** `kept`면 저장하지 않은 것이 있는 상세 그리드는 남긴다. 행이 돌아오면 그대로 다시 보인다. */
  #foldAll({ kept = false } = {}) {
    for (const [key, entry] of [...this.#expanded]) if (!kept || !this.#isDirty(entry)) this.#collapse(key);
  }

  #isDirty({ grid }) {
    return Boolean(grid?.[KEEP]?.isDirty());
  }

  /** 상세를 막은 행은 펼치지 않는다. 표 전체의 `detail`은 상세 화면을 여는 권한이라 보지 않는다. */
  #mayExpand(key) {
    return this.#view.access.allows("detail", { key, row: this.rowOf(key) });
  }

  detailOf(key) {
    return this.#expanded.get(key)?.grid ?? null;
  }

  /** 테마를 따로 정하지 않은 상세 그리드는 이 표의 테마를 따른다. */
  dressDetails(theme) {
    for (const { grid } of this.#expanded.values()) if (grid?.[KEEP] && !grid[KEEP].own && grid[KEEP].theme !== theme) {
      grid[KEEP].theme = theme;
      grid.setTheme(theme);
    }
  }

  #collapse(key) {
    const { controller, element } = this.#expanded.get(key);
    controller.abort();
    element.remove();
    this.#expanded.delete(key);
  }

  #renderExpander(row) {
    const expander = row.querySelector(".omgr-expander");
    if (!expander) return;
    const open = this.#expanded.has(row.dataset.key);
    expander.setAttribute("aria-expanded", String(open));
    expander.setAttribute("aria-label", this.#view.t(open ? "collapseRow" : "expandRow"));
  }

  /** 행이나 셀 하나의 갱신을 표시한다. 화면 밖으로 나갔다 돌아와도 남는다. */
  setLoading(key, on, column = null) {
    if (!this.has(key) || (column !== null && !this.#columns.some((item) => item.key === column))) return;
    const marks = this.#all.busy.get(key) ?? new Set();
    if (on) marks.add(column);
    else marks.delete(column);
    this.#all.busy.set(key, marks);
    for (const layer of this.layers) layer.#showBusy(key, column, on);
  }

  #showBusy(key, column, on) {
    const row = this.#element(this.locate(key));
    const target = column === null ? row : row && this.#info.get(row).cells[this.#columns.findIndex((item) => item.key === column)];
    if (!target) return;
    target.classList.toggle("omgr-busy", on);
    target.setAttribute("aria-busy", String(on));
  }
}
