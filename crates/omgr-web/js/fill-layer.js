// 자동 채우기. 고른 범위의 모서리를 끌거나 단축키로 이어지는 값을 넣는다. 값의 규칙은 핵심 로직이 정한다.

import { countOf } from "./clip.js";
import { guard } from "./core.js";
import { button } from "./dom.js";
import { wire } from "./edit-layer.js";
import { icon } from "./icons.js";
import { openMenu } from "./menu.js";
import { readClip, sameShape } from "./paste-values.js";

/** 손잡이로 치는 모서리의 크기(px) */
const CORNER = 10;
const KINDS = { number: "number", currency: "number", percent: "number", date: "date", datetime: "date", text: "text", textarea: "text" };

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, at) => from + at);

export class FillLayer {
  #view;
  #series;
  /** 끄는 중의 원래 범위와 채울 범위 */
  #drag = null;
  #corner = null;
  #marked = new Set();
  /** 채운 뒤에 방식을 바꾸는 단추와 그 채우기 */
  #last = null;
  #button;

  constructor(view, fillSeries) {
    this.#view = view;
    this.#series = fillSeries;
  }

  build() {
    const { t, options } = this.#view;
    this.#forget();
    this.#button = button("", () => this.#choose(), "omgr-button omgr-fill-choice");
    this.#button.append(icon("more", options.icons, (error) => this.#view.handlerFailed(error)));
    this.#button.title = t("fillChoice");
    this.#button.setAttribute("aria-label", t("fillChoice"));
    this.#button.setAttribute("aria-haspopup", "menu");
    this.#button.hidden = true;
    return this.#button;
  }

  get #usable() {
    const { edits, commands, snapshot } = this.#view;
    return edits && !edits.isOpen && snapshot?.status === "ready" && commands.connected("fillDown");
  }

  /** 스크롤하는 영역 안에 둘 요소 */
  get element() {
    return this.#button;
  }

  // ── 손잡이 ───────────────────────────────────────────────────

  /** 고른 범위의 오른쪽 아래 셀에 손잡이를 둔다. */
  render() {
    const { cells, rows, columns, edits } = this.#view;
    const { areas, snapshot: { current } } = cells;
    const area = areas.length === 1 ? areas[0] : null;
    const chosen = area && cells.place.key !== null && this.#usable;
    // 고칠 수 없는 열만 골랐으면 채울 것이 없다.
    const useful = chosen && range(area.left, area.right).some((column) => edits.mayEdit(rows.keyAt(area.top), columns.visible[column]));
    const corner = useful && current ? rows.cell(area.bottom, area.right) : null;
    if (corner !== this.#corner) {
      this.#corner?.classList.remove("omgr-fill-corner");
      corner?.classList.add("omgr-fill-corner");
      this.#corner = corner;
    }
    // 다른 작업을 했거나 다른 곳을 고르면 방식을 바꿀 수 없다.
    if (this.#last && !this.#drag && (this.#last.mark !== edits.history.mark || JSON.stringify(area) !== JSON.stringify(this.#last.whole))) this.#forget();
    // 끄는 동안 스크롤해서 새로 그린 셀에도 들어갈 값을 보인다.
    if (this.#drag?.target) this.#preview();
    this.#placeButton();
  }

  /** 손잡이를 눌렀으면 true다. */
  onPress(event) {
    const cell = this.#corner;
    if (!cell || event.shiftKey || !cell.contains(event.target)) return false;
    const box = cell.getBoundingClientRect();
    if ((this.#view.rtl ? event.clientX - box.left : box.right - event.clientX) > CORNER || box.bottom - event.clientY > CORNER) return false;
    event.preventDefault();
    const { cells } = this.#view;
    const [area] = cells.areas;
    this.#forget();
    this.#drag = { area, target: null };
    cells.track(event, { row: area.bottom, column: area.right }, { over: (at) => this.#aim(at), done: () => this.#drop(), stopped: () => this.#finish() });
    document.addEventListener("keydown", this.#onKey, true);
    this.#view.host.classList.add("omgr-filling");
    return true;
  }

  #onKey = (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    this.#view.cells.stopDrag();
  };

  /** 많이 벗어난 한 방향으로만 채운다. */
  #aim({ row, column }) {
    const { area } = this.#drag;
    const away = { down: row - area.bottom, up: area.top - row, right: column - area.right, left: area.left - column };
    const [direction, count] = Object.entries(away).reduce((best, item) => (item[1] > best[1] ? item : best));
    const target = count > 0 ? { direction, count } : null;
    if (JSON.stringify(target) === JSON.stringify(this.#drag.target)) return;
    this.#drag.target = target;
    this.#drag.cells = target && !this.#tooMany(area, target) ? this.#cells(area, target, "series") : [];
    this.#preview();
  }

  /** 들어갈 값을 그려 둔 셀에 미리 적는다. */
  #preview() {
    const { rows, columns } = this.#view;
    this.#clearPreview();
    for (const cell of this.#drag.cells) {
      const element = rows.cell(cell.row, columns.visible.indexOf(cell.column));
      if (!element) continue;
      const { formula } = cell;
      const fits = cell.key !== undefined && this.#view.edits.mayEdit(cell.key, cell.column) && cell.error === undefined;
      element.dataset.fill = fits && formula ? formula.text : fits ? this.#view.valueText(this.#view.columnOf(cell.key, cell.column), cell.value, this.#view.edits.rowFor(cell.key)) : "×";
      this.#marked.add(element);
    }
  }

  #clearPreview() {
    for (const element of this.#marked) delete element.dataset.fill;
    this.#marked.clear();
  }

  #finish() {
    document.removeEventListener("keydown", this.#onKey, true);
    this.#view.host.classList.remove("omgr-filling");
    this.#clearPreview();
    const drag = this.#drag;
    this.#drag = null;
    return drag;
  }

  #drop() {
    const { area, target } = this.#finish() ?? {};
    if (target) this.#fill(area, target, "series");
  }

  dispose() {
    if (this.#drag) this.#view.cells.stopDrag();
    this.#finish();
    this.#forget();
  }

  // ── 값 ───────────────────────────────────────────────────────

  /** 이어지는 값을 정하려고 읽는 셀까지 센다. */
  #sizeOf(area, { direction, count }) {
    const line = direction === "down" || direction === "up" ? area.right - area.left + 1 : area.bottom - area.top + 1;
    return countOf([area]) + line * count;
  }

  #tooMany(area, target) {
    return this.#sizeOf(area, target) > this.#view.batch.most;
  }

  /** 채울 셀과 값. 확인은 하지 않는다. */
  #cells(area, { direction, count }, mode) {
    const { rows, columns: { visible } } = this.#view;
    const vertical = direction === "down" || direction === "up";
    const back = direction === "up" || direction === "left";
    const lines = vertical ? range(area.left, area.right) : range(area.top, area.bottom);
    const inner = vertical ? range(area.top, area.bottom) : range(area.left, area.right);
    const [first, last] = [inner[0], inner.at(-1)];
    const outer = Array.from({ length: count }, (_, at) => (back ? first - 1 - at : last + 1 + at));
    if (back) inner.reverse();
    const at = (line, place) => (vertical ? { row: place, column: line } : { row: line, column: place });
    return lines.flatMap((line) => {
      const sources = inner.map((place) => this.#source(at(line, place)));
      const picked = this.#next(sources, { count, direction, back, mode });
      return outer.map((place, index) => {
        const { row, column } = at(line, place);
        const target = this.#view.columnOf(rows.keyAt(row), visible[column]);
        return { row, key: rows.keyAt(row), column: visible[column], ...this.#convert(picked[index], target, rows.keyAt(row)) };
      });
    });
  }

  #source({ row, column: at }) {
    const { rows, columns, edits, access, formulas } = this.#view;
    const key = rows.keyAt(row);
    const column = this.#view.columnOf(key, columns.visible[at]);
    const stored = key === undefined ? undefined : edits.rowFor(key);
    if (!stored || column.blank || access.masked(key, column.key)) return { column, missing: true };
    const shown = edits.shown(key, stored);
    return { key, column, row: shown, value: wire(shown[column.key]), formula: formulas?.clip(key, column.key) ?? null };
  }

  /** 다음 값마다 `{ source, value }`. 열을 옮기면 값의 모양이 다를 수 있어 어느 셀에서 왔는지 함께 준다. */
  #next(sources, { count, direction, back, mode }) {
    const { editing } = this.#view.options;
    const values = sources.map(({ value = null }) => value);
    const repeat = () => Array.from({ length: count }, (_, at) => ({ source: sources[at % sources.length], value: values[at % values.length] }));
    if (mode === "copy" || sources.some(({ missing, formula }) => missing || formula)) return repeat();
    const [{ column }] = sources;
    const ruled = editing.fill.rule && this.#ruled({ column: column.key, values: structuredClone(values), rows: sources.map(({ row }) => ({ ...row })), count, direction });
    if (ruled) return ruled.map((value) => ({ source: sources[0], value: wire(value) }));
    const kind = sources.every((source) => sameShape(source.column, column)) ? KINDS[column.editor?.kind] ?? "other" : "other";
    const given = values.map((value) => (typeof value === "number" || typeof value === "string" ? value : null));
    return JSON.parse(guard(() => this.#series(JSON.stringify(given), count, kind, back)))
      .map((next) => (next.same === undefined ? { source: sources[0], value: next.value } : { source: sources[next.same], value: values[next.same] }));
  }

  #ruled(given) {
    try {
      const answer = this.#view.options.editing.fill.rule(given);
      return Array.isArray(answer) && answer.length === given.count ? answer : null;
    } catch (error) {
      this.#view.handlerFailed(error);
      return null;
    }
  }

  #convert({ source, value }, target, key) {
    if (source.missing) return { error: "source" };
    const { formulas } = this.#view;
    if (source.formula && key !== undefined && target && formulas.mayWrite(key, target.key)) {
      const formula = formulas.moved(source.formula, { key: source.key, column: source.column.key }, { key, column: target.key });
      if (formula) return { formula, text: formula.text };
    }
    if (!target?.editor || sameShape(source.column, target)) return { value };
    const { options, t } = this.#view;
    return readClip(target, this.#view.valueText(source.column, value, source.row), { locale: options.region?.number ?? options.locale, dateLocale: options.locale, words: { yes: t("cellYes"), no: t("cellNo") } });
  }

  // ── 채우기 ───────────────────────────────────────────────────

  async #fill(area, target, mode, source = "user", kept = null) {
    const view = this.#view;
    const { direction, count } = target;
    if (this.#tooMany(area, target)) {
      view.say(view.t("batchTooMany", { count: this.#sizeOf(area, target), limit: view.batch.most }));
      return 0;
    }
    const whole = { ...area };
    if (direction === "down") whole.bottom += count;
    else if (direction === "up") whole.top -= count;
    else if (direction === "right") whole.right += count;
    else whole.left -= count;
    // 다른 사람이 고쳐 되돌리지 않은 셀은 방식을 바꿔도 덮지 않는다.
    const cells = this.#cells(area, target, mode).filter(({ key, column }) => !kept?.has(JSON.stringify([key, column])));
    const other = this.#cells(area, target, mode === "copy" ? "series" : "copy");
    const changed = await view.batch.run({ cells, action: "fill", source, area: whole });
    // 어느 방식이든 값이 같으면 고를 것이 없다.
    const differs = JSON.stringify(cells) !== JSON.stringify(other);
    if (changed > 0 && differs && !view.disposed && source === "user" && view.edits.history.next.undo === "fill") {
      this.#last = { area, target, mode, whole, mark: view.edits.history.mark };
      this.#button.hidden = false;
      this.#placeButton();
    }
    return changed;
  }

  /** 복사할 줄이 있는지 */
  mayCopy(direction) {
    const { areas } = this.#view.cells;
    const [start, end] = direction === "down" ? ["top", "bottom"] : ["left", "right"];
    return areas.length !== 1 || areas[0][start] !== areas[0][end] || areas[0][start] > 0;
  }

  /** 고른 범위의 첫 줄을 나머지에 복사한다. 한 줄이면 바로 위나 왼쪽에서 가져온다. */
  copy(direction, source = "user") {
    const { cells } = this.#view;
    const { areas } = cells;
    if (areas.length !== 1) {
      this.#view.say(this.#view.t("fillApart"));
      return Promise.resolve(0);
    }
    const [area] = areas;
    const [start, end] = direction === "down" ? ["top", "bottom"] : ["left", "right"];
    const single = area[start] === area[end];
    if (single && area[start] === 0) return Promise.resolve(0);
    const from = single ? area[start] - 1 : area[start];
    return this.#fill({ ...area, [start]: from, [end]: from }, { direction, count: single ? 1 : area[end] - from }, "copy", source).then((count) => {
      if (count > 0) cells.select(area);
      this.#forget();
      return count;
    });
  }

  // ── 방식 바꾸기 ───────────────────────────────────────────────

  #forget() {
    this.#last = null;
    if (this.#button) this.#button.hidden = true;
  }

  #placeButton() {
    if (!this.#last) return;
    const { rows, scroll } = this.#view;
    const { whole } = this.#last;
    const cell = rows.cell(whole.bottom, whole.right);
    this.#button.hidden = !cell;
    if (!cell) return;
    const [box, frame] = [cell.getBoundingClientRect(), scroll.getBoundingClientRect()];
    const left = (this.#view.rtl ? box.left - 30 : box.right) - frame.left - scroll.clientLeft + scroll.scrollLeft;
    this.#button.style.left = `${this.#view.rtl ? Math.max(left - 2, scroll.scrollLeft) : Math.min(left + 2, scroll.scrollLeft + scroll.clientWidth - 30)}px`;
    this.#button.style.top = `${box.bottom - frame.top - scroll.clientTop + scroll.scrollTop + 2}px`;
  }

  #choose() {
    const { t, options, cells } = this.#view;
    const { area, target, mode, mark } = this.#last;
    const item = (name) => ({
      label: t(`fillAs.${name}`), checked: mode === name,
      run: () => {
        const { history } = this.#view.edits;
        if (mode === name || history.mark !== mark) return;
        history.run("undo", "user", async (kept) => {
          const after = history.mark;
          const changed = await this.#fill(area, target, name, "user", kept);
          // 확인 창에서 그만두면 앞의 채우기로 돌아간다.
          if (changed === 0 && !this.#view.disposed && history.mark === after) history.run("redo");
        });
      },
    });
    openMenu({ anchor: this.#button, items: [item("series"), item("copy")], label: t("fillChoice"), icons: options.icons, motion: this.#view.appear, refocus: () => cells.refocus() });
  }
}
