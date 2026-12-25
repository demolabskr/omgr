// 여러 셀과 행을 한 작업으로 바꾸는 일: 붙여넣기, 지우기, 잘라내기, 채우기, 바꾸기, 행의 추가와 복제.
// 모든 셀을 먼저 확인하고, 넣을 수 없는 셀이 있으면 사용자가 정할 때까지 하나도 바꾸지 않는다.

import { askBatch, BatchNote } from "./batch-dialog.js";
import { aimClip, cellsOf, countOf, parseClip, widthOf } from "./clip.js";
import { copyMark } from "./copy.js";
import { wire } from "./edit-layer.js";
import { readClip, sameShape } from "./paste-values.js";

/** 한 번에 추가하는 행 */
const ROWS_MOST = 100;
/** 함께 뺄 것을 다시 찾는 횟수 */
const ROUNDS = 10;
/** 후보를 찾아 볼 서로 다른 글자의 수와 한꺼번에 묻는 수 */
const WORDS_MOST = 1000;
const WORDS_AT_ONCE = 6;

const sign = (value) => JSON.stringify(wire(value));
/** 지웠을 때의 값 */
const blankOf = ({ editor }) => (editor?.kind === "checkbox" ? false : editor?.kind === "multiselect" ? [] : null);

export class BatchLayer {
  #view;
  /** 확인 창이 열려 있거나 후보를 찾는 중이다. */
  #busy = false;
  note = null;

  constructor(view) {
    this.#view = view;
  }

  /** 화면을 새로 만들 때 부른다. */
  build() {
    this.note?.hide();
    this.note = new BatchNote(this.#view);
    return this.note.element;
  }

  dispose() {
    this.note?.hide();
  }

  get #edits() {
    return this.#view.edits;
  }

  /** 한 번에 바꿀 수 있는 셀 */
  get most() {
    return this.#view.options.editing.max;
  }

  tell(text, options) {
    this.note.show(text, options);
  }

  // ── 확인과 반영 ───────────────────────────────────────────────

  /** 행 번호와 열 순번의 셀. 받지 않은 행이면 `key`가 없다. */
  #at(row, column) {
    const { rows, columns } = this.#view;
    return { row, key: rows.keyAt(row), column: columns.visible[column] };
  }

  /** `{ row, key, column, value | error, text }`의 목록을 바꿀 것과 뺄 것으로 나눈다. 값이 그대로인 셀은 어느 쪽에도 넣지 않는다. */
  #judge(cells) {
    const { t, formulas } = this.#view;
    const edits = this.#edits;
    const good = [];
    const bad = [];
    const refuse = (cell, reason) => bad.push({ ...cell, reason });
    for (const cell of cells) {
      const { key, column: name, error } = cell;
      if (name === undefined) refuse(cell, t("batchOutside"));
      else if (key === undefined) refuse(cell, t("batchUnloaded"));
      else {
        const column = this.#view.columnOf(key, name);
        const shown = edits.shown(key, edits.rowFor(key)) ?? {};
        const before = this.#view.valueText(column, shown[name], shown);
        const given = { ...cell, before, was: cell.was ?? sign(edits.shotOf(key, name)) };
        const written = formulas?.has(key, name) ?? false;
        // 찾아 바꾸기는 식이 아니라 보이는 결과를 찾으므로 식을 지우게 된다.
        if (written && cell.keep) {
          refuse(given, t("formulaKept"));
          continue;
        }
        if (cell.formula && formulas.isSame(key, name, cell.formula)) continue;
        if (!written && error === undefined && "value" in cell && sign(shown[name]) === sign(cell.value) && edits.shotOf(key, name)?.unread === null) continue;
        if (!edits.mayEdit(key, name)) {
          // 고칠 수 없어도 넣을 것이 지금과 같으면 문제가 아니다.
          if ((cell.text ?? "") !== before) refuse(given, t(edits.isDeleted(key) ? "batchDeleted" : "batchReadonly"));
        } else if (error !== undefined) refuse(given, t(`rule.${error}`));
        else good.push(given);
      }
    }
    const problems = edits.examine(good);
    return { good: good.filter((_, at) => !problems.has(at)), bad: [...bad, ...[...problems].map(([at, reason]) => ({ ...good[at], reason }))].sort((one, other) => (one.row ?? 0) - (other.row ?? 0)) };
  }

  /**
   * 묻거나 기다리는 사이 달라진 것을 뺀다. 확인한 뒤에 값이 바뀐 셀은 덮지 않는다.
   * 뺀 셀 때문에 새로 어긋난 것도 뺀다. `[남은 것, 값이 바뀌어 뺀 수]`를 돌려준다.
   */
  #again(cells) {
    let good = cells.filter(({ key, column, was }) => sign(this.#edits.shotOf(key, column)) === was);
    const moved = cells.length - good.length;
    for (let round = 0; round < ROUNDS; round += 1) {
      const judged = this.#judge(good);
      good = judged.good;
      if (judged.bad.length === 0) return [good, moved];
    }
    // 하나를 뺄 때마다 다음 것이 어긋나는 값이다. 일부만 넣지 않는다.
    return [[], cells.length];
  }

  /** 그 셀에 넣을 수 없는 까닭. 넣을 수 있으면 null이다. */
  refusal(cell) {
    return this.#judge([cell]).bad[0]?.reason ?? null;
  }

  #placeText({ row, key, column }) {
    const { t, columnsByKey, columns } = this.#view;
    const name = columnsByKey.get(column)?.title ?? t("batchBeyondColumn", { count: columns.visible.length });
    const number = row ?? this.#view.rows.locate(key);
    return number < 0 ? `${key} ${name}` : t("statusPlace", { row: number + 1, column: name });
  }

  #afterText({ column, value, key, formula }) {
    return formula ? formula.text : this.#view.valueText(this.#view.columnOf(key, column), value, this.#edits.rowFor(key) ?? {});
  }

  /**
   * 확인하고 바꾼다. 바꾼 셀의 수로 이행한다. `rows`는 표의 끝을 넘어 새 행이 될 값이고,
   * `preview`면 문제가 없어도 앞뒤 값을 먼저 보인다. `area`는 다 바꾼 뒤에 고를 범위다.
   */
  async run({ cells, action, rows = [], source = "user", preview = false, note = "", area = null, tell = null, moved = 0 }) {
    const view = this.#view;
    if (this.#busy) return 0;
    const mayAdd = rows.length > 0 && this.#edits.mayAdd;
    let { good, bad } = this.#judge(cells);
    if (rows.length > 0 && !mayAdd) bad = [...bad, ...rows.map(({ row, text }) => ({ row, column: view.columns.visible[0], text, reason: view.t("batchEnd") }))];
    if (good.length === 0 && bad.length === 0 && rows.length === 0 && moved === 0) {
      if (tell === null && action !== "clear" && action !== "cut") view.say(view.t("batchSame"));
      return 0;
    }
    let added = [];
    if (bad.length > 0 || rows.length > 0 || preview) {
      this.#busy = true;
      const flawed = mayAdd ? this.#edits.flawed(rows) : 0;
      const answer = await askBatch(view, {
        title: view.t(`step.${action}`), extra: mayAdd ? rows.length : 0, preview, note, flawed: flawed > 0 ? view.t("batchRowsFlawed", { count: flawed }) : "",
        good: good.map((cell) => ({ place: this.#placeText(cell), before: cell.before, after: this.#afterText(cell) })),
        bad: bad.map((cell) => ({ place: this.#placeText(cell), text: cell.text ?? (cell.key === undefined || cell.column === undefined ? "" : this.#afterText(cell)), reason: cell.reason })),
      });
      this.#busy = false;
      if (!answer || view.disposed || !this.#edits) return 0;
      if (answer.rows) added = rows;
      const [rest, more] = this.#again(good);
      good = rest;
      moved += more;
    }
    if (good.length === 0 && added.length === 0) {
      if (moved > 0) this.tell(view.t("undoLeft.changed", { count: moved }), { undo: false });
      return 0;
    }
    return this.#apply({ good, added, moved, action, source, area, tell });
  }

  /** 앱에 묻고 바꾼다. 앱이 나중에 답하면 그때까지 기다린다. */
  #apply({ good, added, moved, action, source, area, tell }) {
    const view = this.#view;
    const detail = {
      source, action, count: good.length, rows: added.length, keys: [],
      cells: good.map(({ key, column, value, formula }) => ({ key, column, before: this.#edits.shotOf(key, column).value, value: wire(value), ...(formula ? { formula: formula.text } : {}) })),
    };
    return new Promise((resolve) => {
      view.events.guard("beforeBatch", detail, () => {
        // 확인하는 처리기가 값이나 권한을 바꿨을 수 있다.
        if (view.events.listens("beforeBatch")) {
          if (!this.#edits) {
            resolve(0);
            return;
          }
          const [rest, more] = this.#again(good);
          good = rest;
          moved += more;
        }
        const last = view.rows.keyAt(view.rows.count - 1);
        const near = last === undefined ? null : { key: last, side: "below" };
        const { cells: steps, keys } = this.#edits.batch({
          action, cells: good.map(({ key, column, value, formula }) => ({ key, column, value, formula })),
          rows: added.map(({ values }) => ({ spot: { place: "last", near }, values })),
        });
        const cells = view.formulas?.spread(steps) ?? steps;
        // 그사이 다른 쪽으로 넘어갔으면 엉뚱한 셀을 고르지 않는다.
        const still = good.length > 0 && [good[0], good.at(-1)].every(({ row, key }) => view.rows.keyAt(row) === key);
        if (area && still) view.cells.select({ ...area, bottom: Math.min(area.bottom, view.rows.count - 1), right: Math.min(area.right, view.columns.visible.length - 1) });
        if (tell !== "") {
          const done = tell ?? view.t(added.length > 0 ? "batchDoneRows" : "batchDone", { action: view.t(`step.${action}`), count: cells.length, rows: keys.length });
          this.tell(moved > 0 ? `${done} ${view.t("undoLeft.changed", { count: moved })}` : done);
        }
        view.audit.record("edit.batch", "done", { source, scope: action, count: cells.length + keys.length, targets: [...detail.cells, ...keys.map((key) => ({ key }))] });
        view.events.emit("batch", { ...detail, keys });
        resolve(cells.length);
      }, { stop: () => resolve(0), dropped: () => resolve(0) });
    });
  }

  #tooMany(count) {
    if (count <= this.most) return false;
    this.#view.say(this.#view.t("batchTooMany", { count, limit: this.most }));
    return true;
  }

  // ── 붙여넣기 ─────────────────────────────────────────────────

  /** `html`은 함께 온 HTML이다. 이 표에서 복사한 표시가 있으면 화면의 글자 대신 원래 값을 쓴다. */
  async paste(text, source = "user", html = "", { formulas = false } = {}) {
    const view = this.#view;
    const { cells, columns: { visible }, rows } = view;
    const mark = copyMark(html);
    // 식을 옮겨 적을 때는 클립보드의 표시를 묻지 않는다.
    const original = formulas ? view.clipboard.original() : mark === null ? null : view.clipboard.original(mark);
    const own = original?.cells ?? null;
    if (this.#busy || (text === "" && !own) || cells.areas.length === 0) return 0;
    const shape = parseClip(original?.text ?? text);
    const [height, width] = own ? [own.length, own[0].length] : [shape.length, widthOf(shape)];
    const areas = aimClip({ rows: height, columns: width }, cells.areas);
    if (!areas) {
      view.say(view.t("pasteApart"));
      return 0;
    }
    if (this.#tooMany(countOf(areas))) return 0;
    // 후보를 기다리는 사이 쪽이나 정렬이 바뀔 수 있으므로 넣을 셀을 먼저 정한다.
    const { count } = rows;
    const signOf = ({ key, name }) => (key === undefined || name === undefined ? null : sign(this.#edits.shotOf(key, name)));
    let spots = [...cellsOf(areas)].map((spot) => {
      const at = { ...spot, key: spot.row < count ? rows.keyAt(spot.row) : undefined, name: visible[spot.column], down: spot.down % height, across: spot.across % width };
      return { ...at, was: signOf(at) };
    });
    const found = await this.#choices(spots.map(({ key, name, down, across }) => [view.columnOf(key, name), shape[down]?.[across] ?? ""]));
    if (found === false || view.disposed || !this.#edits) return 0;
    // 기다리는 사이 다른 사람이 바꾼 셀은 덮지 않는다.
    const still = found ? spots.filter((spot) => signOf(spot) === spot.was) : spots;
    const moved = spots.length - still.length;
    spots = still;
    const context = this.#context();
    const read = (column, { down, across, key }, before) => {
      const given = shape[down]?.[across] ?? "";
      const kept = own?.[down][across];
      if (formulas && kept?.formula && key !== undefined && view.formulas.mayWrite(key, column.key)) {
        const formula = view.formulas.moved(kept.formula, kept, { key, column: column.key });
        if (formula) return { formula, text: given };
      }
      if (kept && column.editor && sameShape(view.columnOf(kept.key, kept.column), column)) return { value: kept.value, text: given };
      if (!column.editor) return { text: given };
      return { ...this.#read(column, given, before, context, found), text: given };
    };
    const inside = [];
    const beyond = new Map();
    for (const spot of spots) {
      const { name, key } = spot;
      const column = view.columnOf(key, name);
      if (spot.row < count) {
        inside.push({ row: spot.row, key, column: name, ...(column ? read(column, spot, this.#edits.shotOf(key, name)?.value) : { text: shape[spot.down]?.[spot.across] ?? "" }) });
      } else {
        if (!beyond.has(spot.row)) beyond.set(spot.row, { row: spot.row, text: shape[spot.down].join(" "), values: {} });
        if (!column || !this.#edits.opens(name)) continue;
        const { value = null, error, text: given } = read(column, spot, null);
        // 새 행은 아직 저장하지 않으므로 읽지 못한 글자도 오류로 표시해 둔다.
        beyond.get(spot.row).values[name] = error ? { value: given, unread: error } : { value: wire(value), unread: null };
      }
    }
    const [first] = areas;
    return this.run({ cells: inside, action: "paste", rows: [...beyond.values()], source, area: areas.length === 1 ? first : null, moved });
  }

  #context() {
    const { options, t } = this.#view;
    return { locale: options.region?.number ?? options.locale, dateLocale: options.locale, zone: options.region?.timeZone ?? null, words: { yes: t("cellYes"), no: t("cellNo") } };
  }

  #read(column, text, before, { locale, dateLocale, zone, words }, found) {
    try {
      return readClip(column, text, { before, locale, dateLocale, words, timeZone: column.cell?.timeZone ?? column.format?.timeZone ?? zone, found: found?.get(column.key)?.get(text.trim()) ?? null });
    } catch (error) {
      this.#view.handlerFailed(error);
      return { error: "validate" };
    }
  }

  /** 후보를 서버에서 찾는 열이면 붙일 글자마다 찾아 둔다: 열 → 글자 → 후보. 찾지 못했으면 알리고 false를 돌려준다. */
  async #choices(pairs) {
    const wanted = new Map();
    for (const [column, text] of pairs) {
      const word = text.trim();
      if (!column?.searchOptions || !["select", "multiselect", "autocomplete"].includes(column.editor?.kind) || word === "") continue;
      if (!wanted.has(column.key)) wanted.set(column.key, { column, words: new Set() });
      const words = column.editor.kind === "multiselect" ? word.split(/\s*[,\n]\s*/) : [word];
      for (const one of words) wanted.get(column.key).words.add(one);
    }
    if (wanted.size === 0) return null;
    const { t } = this.#view;
    if ([...wanted.values()].some(({ words }) => words.size > WORDS_MOST)) {
      this.#view.say(t("pasteTooVaried", { limit: WORDS_MOST }));
      return false;
    }
    const found = new Map();
    this.#busy = true;
    this.tell(t("pasteLooking"), { undo: false });
    try {
      await Promise.all([...wanted].map(async ([key, { column, words }]) => {
        const known = new Map();
        found.set(key, known);
        const signal = new AbortController().signal;
        const left = [...words];
        await Promise.all(Array.from({ length: WORDS_AT_ONCE }, async () => {
          while (left.length > 0) {
            const word = left.shift();
            known.set(word, await column.searchOptions(word, { signal }));
          }
        }));
        // 여러 개를 고르는 칸은 칸 전체의 글자로 찾는다.
        for (const [, text] of pairs) if (!known.has(text.trim())) known.set(text.trim(), text.trim().split(/\s*[,\n]\s*/).flatMap((word) => known.get(word) ?? []));
      }));
    } catch (error) {
      if (this.#view.disposed) return false;
      this.#view.handlerFailed(error);
      this.#view.say(t("pasteFailed"));
      return false;
    } finally {
      this.#busy = false;
      this.note.hide();
    }
    return found;
  }

  /** 메뉴의 붙여넣기. 브라우저가 막으면 단축키를 알려 준다. */
  async pasteFromClipboard(source) {
    const view = this.#view;
    const failed = () => view.say(view.t("pasteByKey", { keys: view.cells.keys.find(({ command }) => command === "paste")?.keys ?? "Ctrl+V" }));
    if (!globalThis.navigator?.clipboard?.readText) {
      failed();
      return;
    }
    let text;
    let html = "";
    try {
      const items = await navigator.clipboard.read?.() ?? [];
      const read = async (type) => (await items.find(({ types }) => types.includes(type))?.getType(type))?.text() ?? "";
      [text, html] = items.length > 0 ? [await read("text/plain"), await read("text/html")] : [await navigator.clipboard.readText(), ""];
    } catch {
      failed();
      return;
    }
    if (view.disposed) return;
    view.cells.refocus();
    this.paste(text, source, html);
  }

  /** 이 표에서 마지막으로 복사한 셀에 옮겨 적을 식이 있는지 */
  get hasFormulas() {
    return this.#view.clipboard.original()?.cells.some((row) => row.some((cell) => cell?.formula)) ?? false;
  }

  /** 값 대신 식을 옮겨 적는다. 식이 없던 셀은 값을 넣는다. */
  pasteFormulas(source) {
    return this.paste("", source, "", { formulas: true });
  }

  // ── 지우기와 잘라내기 ─────────────────────────────────────────

  #blanks() {
    return [...cellsOf(this.#view.cells.areas)].map(({ row, column }) => {
      const at = this.#at(row, column);
      return { ...at, value: blankOf(this.#view.columnOf(at.key, at.column)), text: "" };
    });
  }

  clear(source = "user") {
    const { cells } = this.#view;
    if (this.#tooMany(countOf(cells.areas))) return Promise.resolve(0);
    return this.run({ cells: this.#blanks(), action: "clear", source });
  }

  /** 클립보드에 넣은 뒤에만 지운다. 고칠 수 없는 셀이 섞였으면 복사도 하지 않는다. */
  cut(source = "user") {
    const view = this.#view;
    if (this.#tooMany(countOf(view.cells.areas))) return;
    const cells = this.#blanks();
    const { bad } = this.#judge(cells);
    if (bad.length > 0) {
      view.say(view.t("cutBlocked", { count: bad.length, reason: bad[0].reason }));
      return;
    }
    if (view.clipboard.copyCells({ source, whole: true })) this.run({ cells, action: "cut", source });
  }

  // ── 행 ───────────────────────────────────────────────────────

  /** 앱에 묻고 새 행을 만든다. 만든 키를 돌려준다. */
  #addRows(list, { action, near, source, from = null }) {
    const view = this.#view;
    let keys = null;
    view.events.guard("beforeBatch", { source, action, count: 0, rows: list.length, cells: [], keys: [] }, () => {
      keys = this.#edits.addRows(list, { near, action, source, filled: action === "duplicate", from });
      if (!keys) return;
      const sorted = view.snapshot.query.sort.length > 0;
      if (source === "user" && (action === "duplicate" || sorted)) this.tell([view.t("rowsAdded", { action: view.t(`step.${action}`), count: keys.length }), ...(sorted ? [view.t("rowsSorted")] : [])].join(" "));
      view.audit.record("edit.batch", "done", { source, scope: action, count: keys.length, targets: keys.map((key) => ({ key })) });
      view.events.emit("batch", { source, action, count: 0, rows: keys.length, cells: [], keys });
    });
    return keys;
  }

  /** 고른 행의 위나 아래에 고른 만큼 더한다. */
  insert(side, { key }, source = "user") {
    const { cells, rows, t } = this.#view;
    const { keys } = cells.spread();
    const inside = keys?.includes(key);
    const count = inside ? keys.length : 1;
    if (count > ROWS_MOST) {
      this.#view.say(t("editNewRoom", { count: ROWS_MOST }));
      return null;
    }
    const near = !inside ? key : side === "above" ? keys[0] : keys.at(-1);
    if (!rows.has(near)) return null;
    return this.#addRows(Array.from({ length: count }, () => ({})), { action: "addRows", near: { key: near, side }, source });
  }

  /** 옮겨도 되는 열의 지금 값으로 새 행을 만들어 마지막 행의 아래에 둔다. */
  duplicate(keys, source = "user") {
    const { rows, options, access, snapshot, t } = this.#view;
    const edits = this.#edits;
    const known = keys.filter((key) => rows.has(key)).sort((one, other) => rows.locate(one) - rows.locate(other));
    if (known.length === 0) return null;
    if (known.length > ROWS_MOST) {
      this.#view.say(t("editNewRoom", { count: ROWS_MOST }));
      return null;
    }
    const { version } = options.editing;
    const carried = options.columns.filter(({ key, duplicate, rules }) => key !== options.rowKey && key !== version && snapshot.columns.includes(key) && !rules?.unique && (duplicate ?? edits.opens(key)));
    const { formulas } = this.#view;
    const list = known.map((key) => {
      const row = edits.shown(key, edits.rowFor(key));
      return Object.fromEntries(carried.filter((column) => !access.masked(key, column.key) && row[column.key] !== undefined && edits.shotOf(key, column.key).unread === null && !(formulas?.has(key, column.key) && formulas.mayWrite(key, column.key))).map((column) => [column.key, structuredClone(row[column.key])]));
    });
    return this.#addRows(list, { action: "duplicate", near: { key: known.at(-1), side: "below" }, source, from: known });
  }
}
