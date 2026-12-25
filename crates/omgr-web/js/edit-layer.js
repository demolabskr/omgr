// 셀 편집과 저장. 변경의 상태는 핵심 로직(EditCore)이 갖고 여기서는 편집기, 검증, 저장 요청과 표시를 맡는다.

import { EditSheet, sheetFits } from "./edit-sheet.js";
import { codeOf, guard, isAccessCode, OmgrError, randomKey } from "./core.js";
import { button, focusPressed, h } from "./dom.js";
import { ChangesDialog, confirmDialog } from "./edit-dialog.js";
import { EditHistory } from "./edit-history.js";
import { isEmpty, isOlder, ruleProblem } from "./edit-values.js";
import { Drop } from "./drop.js";
import { createEditor } from "./editors.js";
import { Locks } from "./locks.js";
import { plain } from "./sources.js";

/** 서버가 처리했는지 알 수 없는 실패. 같은 요청 번호로 다시 보낸다. */
const UNSURE = new Set(["NETWORK_ERROR", "SERVER_ERROR", "RESPONSE_INVALID", "SAVE_TIMEOUT"]);
/** 감사 기록에 담는 값의 수 */
const VALUE_LIMIT = 100;
/** 높이를 정한 표에서 본문을 가리지 않을 만큼의 새 행 */
const NEW_SHARE = 0.6;
const NEW_LEAST = 3;
/** 옆의 고칠 수 있는 셀을 찾을 때 보는 행 수 */
const LOOK_AHEAD = 50;
/** 본문 사이에 저장하지 않고 둘 수 있는 새 행 */
const INNER_MOST = 500;

/** 식을 적을 수 있는 편집기 */
const FORMULA_EDITORS = ["text", "number", "currency", "percent"];

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const idOf = (key, column) => JSON.stringify([key, column]);
const sameSpot = (one, other) => one.near?.key === other.near?.key && one.near?.side === other.near?.side && (Boolean(one.near) || one.place === other.place);

/** 핵심 로직에 넘길 값. 배열과 객체는 그대로 견준다. */
export function wire(value) {
  if (value === undefined || value === null) return null;
  return typeof value === "object" && !(value instanceof Date) ? value : plain(value);
}

/** 자기를 담은 객체처럼 저장할 글자로 옮길 수 없는 값인지 */
function isStorable(value) {
  try {
    JSON.stringify(wire(value));
    return true;
  } catch {
    return false;
  }
}

export class EditLayer {
  #view;
  #core;
  #snapshot = { rows: [], counts: {} };
  #byKey = new Map();
  #merged = new WeakMap();
  /** 수식의 결과까지 덮어쓴 행 */
  #covered = new WeakMap();
  /** 고친 행의 확정값. 다른 쪽으로 넘어가도 목록에서 볼 수 있게 갖는다. */
  #bases = new Map();
  /** 값으로 읽지 못한 글자가 든 셀과 오류의 이름 */
  #unread = new Map();
  /** 새 행에서 아직 손대지 않은 셀. 비어 있어도 처음부터 꾸짖지 않는다. */
  #quiet = new Set();
  /** 서버가 확인한 답 */
  #checked = new Map();
  #checks = new Map();
  /** 바뀐 뒤로 서버에 물어보지 않은 셀 */
  #due = new Set();
  /** 키가 바뀐 새 행: 임시 키 → 서버의 키 */
  #aliases;
  /** 승인되면 생길 행: 서버의 키 → 임시 키 */
  #promised = new Map();
  /** 떼기 전의 변경을 이어받아 아직 저장을 잇지 않았다. */
  #revived = false;
  /** 계산하기 전이라 빼고 저장한 수식의 결과: 키 → 열 → 서버의 값 */
  owed = new Map();
  /** 저장했지만 다시 조회하기 전이라 따로 보이는 새 행 */
  #settled = new Map();
  /** 새 행의 자리 `{ key, place, near }`. 화면에 보이는 순서이고 저장해 키가 바뀌어도 그대로다. */
  #line = [];
  /** 찾기에서 받은 행 */
  #hints = new Map();
  /** 값을 채워 만든 새 행. 그 행들을 벗어나면 함께 저장한다. */
  #filled = new Set();
  /** 여러 셀을 검증하는 동안에만 있는 `unique` 열의 색인: 열 → 값 → 그 값을 가진 행 */
  #owners = null;
  /** 저장할 행 */
  #want = new Set();
  #soon = new Set();
  #timer = null;
  /**
   * 실제로 보낸 저장: 요청 번호 → `{ changes, left }`. 답을 잃으면 이대로 다시 보낸다. 표를 떼었다 붙여도 남는다.
   * `left`는 계산하기 전이라 빼고 보낸 수식의 결과다.
   */
  #sent = new Map();
  /**
   * 처리 중인 저장. `keys`는 이번에 답을 받을 행이고, `again`이면 답을 잃어 다시 보내는 묶음이다.
   * `sent`가 되기 전에는 앱의 `beforeSave`가 답하기를 기다린다.
   */
  #sending = null;
  /** 저장할 셀의 잠금을 청하고 있다. */
  #locking = false;
  /** 요청이 연결 문제로 실패했다. */
  #cut = false;
  #editor = null;
  /** 현재 셀이 있는 행 */
  #at = null;
  #waiters = [];
  /** 보내는 중인 저장이 끝나기를 기다리는 쪽 */
  #idlers = [];
  /** 기다리는 저장을 시킨 쪽 */
  #asked = "user";
  #disposed = false;
  #controller = null;

  constructor(view, { EditCore, HistoryCore }, kept = null) {
    this.#view = view;
    this.#aliases = view.landed;
    this.#core = kept?.core ?? new EditCore(view.options.editing.version ?? undefined, `omgr-new-${randomKey()}-`);
    if (kept) {
      ({ bases: this.#bases, unread: this.#unread, quiet: this.#quiet, checked: this.#checked, due: this.#due, promised: this.#promised, want: this.#want, owed: this.owed, sent: this.#sent } = kept);
      this.#revived = true;
    }
    this.#sync();
    this.#line = kept?.line.filter(({ key }) => this.isUnsaved(key)) ?? [];
    this.history = new EditHistory(view, this, HistoryCore, kept?.history);
    this.dialog = new ChangesDialog(view, this);
    this.locks = view.options.editing.lock ? new Locks(view, this) : null;
    globalThis.addEventListener("beforeunload", this.#onUnload);
  }

  /** 표를 떼었다. 저장하지 않은 것이 있으면 다시 붙일 때 이어서 쓸 것을 돌려준다. */
  dispose() {
    this.close({ leave: true, quiet: true });
    for (const key of this.#recall()) this.#want.add(key);
    this.#disposed = true;
    this.locks?.dispose();
    clearTimeout(this.#timer);
    globalThis.removeEventListener("beforeunload", this.#onUnload);
    this.dialog.close();
    if (this.#saving) this.#call("failSave", this.#saving.batch.requestId, "NETWORK_ERROR", true);
    this.#controller?.abort();
    this.#finish();
    this.#rest();
    // 확인의 답을 받을 곳이 사라졌다. 다시 붙이면 처음부터 묻는다.
    for (const { key, cells } of this.#snapshot.rows) for (const column of Object.keys(cells)) if (cells[column].state === "checking") this.#due.add(idOf(key, column));
    this.#dropChecks(() => true);
    this.#call("stopChecks");
    if (this.#snapshot.rows.length > 0 || this.owed.size > 0) {
      return {
        history: this.history.dispose(true), line: this.#line, core: this.#core, bases: this.#bases, unread: this.#unread, quiet: this.#quiet, checked: this.#checked, due: this.#due, promised: this.#promised,
        want: new Set([...this.#want, ...this.#soon]), owed: this.owed, sent: this.#sent,
      };
    }
    this.history.dispose(false);
    this.#core.free();
    return null;
  }

  #call(name, ...args) {
    return guard(() => this.#core[name](...args));
  }

  #sync() {
    this.#snapshot = JSON.parse(this.#call("snapshot"));
    this.#byKey = new Map(this.#snapshot.rows.map((row) => [row.key, row]));
    this.#merged = new WeakMap();
    this.#view.formulas?.expire();
    for (const key of [...this.#bases.keys()]) if (!this.#byKey.has(key)) this.#bases.delete(key);
    for (const requestId of [...this.#sent.keys()]) if (!this.#snapshot.requests.includes(requestId)) this.#sent.delete(requestId);
    for (const id of [...this.#unread.keys()]) if (!this.#cellAt(id)) this.#unread.delete(id);
    for (const marks of [this.#quiet, this.#due]) for (const id of [...marks]) if (!this.#cellAt(id)) marks.delete(id);
    this.#view.find?.stale();
    this.locks?.settle();
    // 검사하던 값이 바뀌거나 없어졌다. 지금 하던 일을 마친 뒤 기다리던 저장을 잇는다.
    const stale = ({ key, column, value }) => {
      const row = this.#byKey.get(key);
      const cell = row?.kind === "deleted" ? undefined : row?.cells[column];
      return !cell || JSON.stringify(cell.value) !== value;
    };
    if (this.#checks.size > 0 && this.#dropChecks(stale)) queueMicrotask(() => { if (!this.#disposed) this.#pump(); });
  }

  #cellAt(id) {
    const [key, column] = JSON.parse(id);
    return this.#byKey.get(key)?.cells[column];
  }

  // ── 읽기 ─────────────────────────────────────────────────────

  get #option() {
    return this.#view.options.editing;
  }

  get rows() {
    return this.#snapshot.rows;
  }

  /** 손대지 않은 새 행의 빈 칸은 오류로 세지 않는다. */
  get counts() {
    const counts = { ...this.#snapshot.counts };
    counts.invalid = this.#snapshot.rows.filter((row) => row.state === "invalid" && !this.#isQuiet(row)).length;
    return counts;
  }

  #isQuiet(row) {
    const wrong = Object.keys(row.cells).filter((column) => row.cells[column].error);
    return row.kind === "new" && !row.error && wrong.length > 0 && wrong.every((column) => this.#quiet.has(idOf(row.key, column)));
  }

  /** 저장 단추로 모아서 저장하는지 */
  get staged() {
    return ["manual", "row"].includes(this.#option.when);
  }

  get saving() {
    return this.#saving !== null;
  }

  get #saving() {
    return this.#sending;
  }

  set #saving(job) {
    this.#sending = job;
    if (job === null) this.#rest();
  }

  /** 새 행이 받은 키. 아직 저장하지 못했으면 null이다. */
  landed(key) {
    return this.#aliases.get(key) ?? null;
  }

  /** 답을 잃었거나 승인을 기다려 반영됐는지 모르는 새 행 */
  isPending(key) {
    const row = this.#byKey.get(key);
    return Boolean(row?.lost) || ["saving", "waiting"].includes(row?.state);
  }

  isHeld(key) {
    return this.#byKey.get(key)?.state === "waiting";
  }

  /** 저장하지 못한 까닭 */
  codeOf(key) {
    return this.#byKey.get(key)?.code ?? null;
  }

  /** 보내는 중인 저장의 답을 기다린다. */
  settled() {
    return new Promise((resolve) => { this.#idlers.push(resolve); });
  }

  #rest() {
    if (this.#saving && !this.#disposed) return;
    for (const resolve of this.#idlers.splice(0)) resolve();
  }

  get offline() {
    return this.#cut || this.#view.connection !== "online";
  }

  get isOpen() {
    return this.#editor !== null;
  }

  isUnsaved(key) {
    return this.#byKey.get(key)?.kind === "new";
  }

  /** 아직 조회 결과에 들지 않은 행인지 */
  isNew(key) {
    return this.isUnsaved(key) || this.#settled.has(key);
  }

  /** 표 위와 아래에 따로 보일 새 행과 `near`의 옆에 끼울 새 행 */
  get fresh() {
    this.#line = this.#line.filter(({ key }) => this.isNew(key));
    const pick = (test) => this.#line.filter(test).map(({ key, near }) => ({ key, near, row: this.freshRow(key) }));
    return { top: pick(({ place, near }) => !near && place !== "last"), inner: pick(({ near }) => near), bottom: pick(({ place, near }) => !near && place === "last") };
  }

  /** 새 행을 둘 자리에 넣는다. 다른 새 행의 옆이면 그 행과 같은 곳에 둔다. `before`와 `after`는 없애기 전에 이웃하던 새 행이다. */
  #settleLine(keys, { place = "first", near = null, before = null, after = null }) {
    const items = keys.map((key) => ({ key, place, near }));
    const indexOf = (key) => (key === null ? -1 : this.#line.findIndex((item) => item.key === (this.#aliases.get(key) ?? key)));
    const [above, below] = [indexOf(before), indexOf(after)];
    if (above >= 0 || below >= 0) {
      this.#line.splice(above >= 0 ? above + 1 : below, 0, ...items);
      return;
    }
    const beside = near ? this.#line.findIndex(({ key }) => key === near.key) : -1;
    if (beside >= 0) {
      const spot = this.#line[beside];
      for (const item of items) Object.assign(item, { place: spot.place, near: spot.near });
      this.#line.splice(near.side === "above" ? beside : beside + 1, 0, ...items);
    } else if (near) {
      const group = this.#line.map((item, at) => (sameSpot(item, { near, place }) ? at : -1)).filter((at) => at >= 0);
      // 그 행에 가까운 쪽에 넣는다.
      this.#line.splice(group.length === 0 ? this.#line.length : near.side === "above" ? group.at(-1) + 1 : group[0], 0, ...items);
    } else if (place === "last") this.#line.push(...items);
    else this.#line.unshift(...items);
  }

  /** 저장한 새 행을 자료에 넣을 자리. 같은 곳에 먼저 저장한 새 행이 있으면 그 옆이다. */
  #neighborOf(key, at = this.#line.findIndex((item) => item.key === key)) {
    const spot = this.#line[at];
    if (!spot) return null;
    const known = (item) => item.key !== key && sameSpot(item, spot) && this.#settled.has(item.key);
    for (let up = at - 1; up >= 0; up -= 1) if (known(this.#line[up])) return { key: this.#line[up].key, side: "below" };
    for (let down = at + 1; down < this.#line.length; down += 1) if (known(this.#line[down])) return { key: this.#line[down].key, side: "above" };
    return spot.near;
  }

  /** 새 행의 키 → 놓인 순서 */
  #places() {
    return new Map(this.#line.map((item, at) => [item.key, at]));
  }

  freshRow(key) {
    return this.#settled.get(key)?.row ?? this.baseOf(key);
  }

  /** 저장하지 않은 새 행의 자리. 앞의 새 행과 같은 곳이면 그 행의 바로 아래다. */
  newPlaces() {
    return this.#line.filter(({ key }) => this.isUnsaved(key)).map((item, at, line) => {
      const last = line[at - 1];
      return { key: item.key, place: item.place, near: last && sameSpot(last, item) ? { key: last.key, side: "below" } : item.near };
    });
  }

  editOf(key) {
    return this.#byKey.get(key);
  }

  /** 다시 계산한 결과가 확정값이 됐다. */
  computed(key, values) {
    const held = this.#settled.get(key);
    if (held) held.row = { ...held.row, ...values };
    if (this.#bases.has(key)) this.#bases.set(key, { ...this.#bases.get(key), ...values });
    if (this.#hints.has(key)) this.#hints.set(key, { ...this.#hints.get(key), ...values });
    this.history.compute(key, values);
  }

  /** 저장된 값의 행. 새 행이면 키만 있다. */
  baseOf(key) {
    const kept = this.#bases.get(key);
    if (kept) return kept;
    if (!this.isUnsaved(key)) return undefined;
    const row = { [this.#view.options.rowKey]: key };
    this.#bases.set(key, row);
    return row;
  }

  /** 지금 아는 그 행의 저장된 값. 다른 쪽으로 넘어간 행도 고친 적이 있으면 안다. */
  rowFor(key) {
    return this.#view.rows.rowOf(key) ?? this.baseOf(key) ?? this.#view.source.rowOf?.(key) ?? this.history?.rowOf(key) ?? this.#hints.get(key);
  }

  /** 찾기에서 받은 다른 쪽의 행 `[키, 행]` */
  hint(rows) {
    this.#hints = new Map(rows);
  }

  /** 저장된 값이 바뀌었다. */
  #learn(key, values) {
    this.history.learn(key, values);
    if (this.#hints.has(key)) this.#hints.set(key, { ...this.#hints.get(key), ...values });
  }

  /** 셀의 지금 값과 읽지 못한 글자의 표시. 모르는 행이면 null이다. */
  shotOf(key, column) {
    const row = this.rowFor(key);
    if (!row) return null;
    return { value: wire(this.raw(key, row)[column]), unread: this.#unread.get(idOf(key, column)) ?? null };
  }

  /** 고친 값과, 그 때문에 달라진 수식의 결과를 덮어쓴 행 */
  shown(key, row) {
    const given = this.raw(key, row);
    const results = given ? this.#view.formulas?.overlay(key) : undefined;
    if (!results) return given;
    const known = this.#covered.get(results);
    if (known?.given === given) return known.row;
    const covered = { ...given, ...results };
    this.#covered.set(results, { given, row: covered });
    return covered;
  }

  /** 고친 값을 덮어쓴 행. 승인을 기다리는 셀과 지울 행은 저장된 값을 보인다. 새 행은 저장된 값이 없으므로 청한 값을 보인다. */
  raw(key, row) {
    const edit = this.#byKey.get(key);
    if (!row || !edit || edit.kind === "deleted") return row;
    let merged = this.#merged.get(row);
    if (!merged) {
      merged = { ...row };
      for (const [column, cell] of Object.entries(edit.cells)) if ((cell.state !== "waiting" || edit.kind === "new") && !this.#isOwed(key, column)) merged[column] = cell.value;
      this.#merged.set(row, merged);
    }
    return merged;
  }

  /** 사용자가 고친 것이 아니라 뒤늦게 보내는 수식의 결과인지. 화면에는 늘 지금 계산한 값을 보인다. */
  #isOwed(key, column) {
    return this.owed.get(key)?.has(column) ?? false;
  }

  /** 읽지 못한 글자는 형식을 거치지 않고 친 그대로 보인다. */
  rawText(key, column) {
    return this.#unread.has(idOf(key, column)) ? String(this.#byKey.get(key)?.cells[column]?.value ?? "") : null;
  }

  /** 화면과 API에 주는 변경 */
  changes() {
    return this.#snapshot.rows.map(({ key, kind, state, cells: all, error, code }) => {
      const cells = Object.fromEntries(Object.entries(all).filter(([, cell]) => state === "waiting" || cell.state !== "waiting"));
      const pick = (name) => Object.fromEntries(Object.entries(cells).map(([column, cell]) => [column, cell[name]]));
      const errors = Object.entries(cells).filter(([, cell]) => cell.error).map(([column, cell]) => ({ column, message: cell.error }));
      if (error) errors.push({ message: error });
      return { key, kind, state, values: kind === "deleted" ? {} : pick("value"), before: kind === "new" ? {} : pick("before"), errors, ...(code ? { code } : {}) };
    });
  }

  // ── 권한 ─────────────────────────────────────────────────────

  get #shut() {
    const { options, connection } = this.#view;
    return options.interaction === "readonly" || (options.editing.offline === "readonly" && (this.#cut || connection !== "online"));
  }

  /** 붙여넣기(`paste`)나 채우기(`fill`)를 켰고 지금 고칠 권한이 있는지 */
  may(name) {
    const { permitted, options, cells } = this.#view;
    return this.#option[name] !== null && options.interaction !== "readonly" && permitted.edit && !this.#shut && cells.place.key !== null;
  }

  /** 새 행에 값을 넣을 수 있는 열인지 */
  opens(name) {
    return this.#opens(this.#view.columnsByKey.get(name));
  }

  /** 저장하는 중이라 되돌릴 수 없는 행인지 */
  isBusy(key) {
    return this.#byKey.get(key)?.state === "saving";
  }

  /** 승인을 기다리는 셀인지 */
  isWaiting(key, column) {
    const edit = this.#byKey.get(key);
    return edit?.kind !== "new" && edit?.cells[column]?.state === "waiting";
  }

  /** 자리와 관계없이 고칠 수 있는 열인지 */
  #opens(column) {
    return Boolean(column && column.editable !== false && column.permissions.edit !== false && column.key !== this.#view.options.rowKey);
  }

  mayEdit(key, name, row = this.rowFor(key)) {
    return !this.locks?.blocker(key, name) && this.#allowed(key, name, row);
  }

  /** 남의 잠금만 아니면 고칠 수 있는지. 고치려 할 때 까닭을 알리는 데 쓴다. */
  mayTry(key, name) {
    return this.#allowed(key, name, this.rowFor(key));
  }

  /** 다른 사람이 고치고 있으면 누구인지 알린다. */
  #taken(key, name) {
    const lock = this.mayTry(key, name) && this.locks?.blocker(key, name);
    if (!lock) return false;
    this.#view.say(this.locks.text(lock.by));
    return true;
  }

  /** 남의 잠금은 잠깐이므로 이미 고친 것을 버릴지 정할 때는 이것만 본다. */
  #allowed(key, name, row) {
    const { access, permitted, formulas, options } = this.#view;
    // 식은 어느 셀의 것인지에 따라 다르다.
    if (formulas?.isField(name)) return options.columns.some((column) => column.formulas !== false && this.#allowed(key, column.key, row));
    const column = this.#view.columnOf(key, name, row);
    if (!row || typeof key !== "string" || !this.#opens(column) || this.#shut || access.blocks("editCell")) return false;
    // 계산한 소계를 보고 고치면 원래 값과 헷갈린다.
    if (this.#view.tree?.isRollup(key, name)) return false;
    if (formulas?.isLocked(key, name, row)) return false;
    const edit = this.#byKey.get(key);
    // 승인을 기다리는 새 행은 아직 없는 행이라 고칠 수 없다.
    if (edit?.kind === "deleted" || (edit?.kind === "new" && edit.state === "waiting")) return false;
    const unsaved = this.isUnsaved(key);
    if (!permitted[unsaved ? "create" : "edit"]) return false;
    if (!unsaved && (access.masked(key, name) || !access.allows("edit", { key, column: name, row }))) return false;
    if (column.editable === true) return true;
    try {
      return column.editable({ ...this.shown(key, row) }) === true;
    } catch (error) {
      this.#view.handlerFailed(error);
      return false;
    }
  }

  get mayAdd() {
    return this.#option.rows.add && this.#view.permitted.create && !this.#shut && this.#view.snapshot?.status !== "denied";
  }

  mayRemove(key) {
    if (this.isUnsaved(key)) return true;
    const { access, permitted, rows } = this.#view;
    return !this.locks?.blocker(key) && this.#option.rows.remove && permitted.delete && !this.#shut && this.#byKey.get(key)?.kind !== "deleted" && (rows.has(key) || this.rowFor(key) !== undefined) && access.allows("delete", { key, row: this.rowFor(key) });
  }

  isDeleted(key) {
    return this.#byKey.get(key)?.kind === "deleted";
  }

  /** 저장하지 않은 값이 있는 셀인지. 식은 보지 않는다. */
  hasValue(key, column) {
    return this.#byKey.get(key)?.cells[column] !== undefined;
  }

  hasChange(key, column) {
    const edit = this.#byKey.get(key);
    if (column !== null && edit && edit.state !== "waiting" && this.#formulaOf(edit, column)) return true;
    return Boolean(edit && edit.state !== "waiting" && (column === null || (edit.cells[column] && edit.cells[column].state !== "waiting")));
  }

  /** 저장하지 않은 식의 변경 `{ column, before, now, cell }` */
  #formulaOf(edit, column) {
    return this.#view.formulas?.changesOf(edit).find((change) => change.column === column);
  }

  // ── 편집기 ───────────────────────────────────────────────────

  /** `text`를 주면 그 글자부터 새로 친다. 열었거나 바로 바꿨으면 true다. */
  open(key, name, { text = null, source = "user", bar = false } = {}) {
    const view = this.#view;
    if (this.#editor?.key === key && this.#editor.column.key === name) return true;
    if (this.#editor && !this.close({ leave: true })) return false;
    const number = view.rows.locate(key);
    const at = view.columns.visible.indexOf(name);
    if (number < 0 || at < 0 || this.#taken(key, name) || !this.mayEdit(key, name)) return false;
    const column = view.columnOf(key, name);
    if (column.editor.kind === "checkbox") return this.toggle(key, name, source);
    view.cells.focus({ row: number, column: at });
    const cell = view.rows.cell(number, at);
    if (!cell) return false;
    const stored = view.rows.rowOf(key);
    const row = this.shown(key, stored);
    const raw = this.rawText(key, name);
    const { formulas } = view;
    const shell = h("div", { className: "omgr-editor", "data-kind": column.editor.kind });
    let control;
    try {
      control = createEditor({
        editor: column.editor, column, value: row[name] ?? null, row, text: text ?? raw, t: view.t, parent: shell,
        formula: formulas && FORMULA_EDITORS.includes(column.editor.kind) ? { view, key, cell, bar, writable: formulas.mayWrite(key, name, stored), typed: text !== null, first: formulas.textOf(key, name) } : null,
        context: { locale: view.options.region?.number ?? view.options.locale, timeZone: column.cell?.timeZone ?? column.format?.timeZone ?? view.options.region?.timeZone ?? null },
        commit: () => this.close({ move: null, refocus: true }), cancel: () => this.cancel(), failed: (error) => view.handlerFailed(error),
      });
    } catch (error) {
      view.handlerFailed(error);
      return false;
    }
    shell.append(control.element);
    let sheet = null;
    if (sheetFits(this.#option.sheet) && !bar) {
      const title = view.columns.visible[0];
      sheet = new EditSheet({
        t: view.t, title: column.title, name: title === name ? "" : view.rows.text(number, 0)?.text ?? "", shell,
        done: () => this.close({ refocus: true }), cancel: () => this.cancel(), step: (step) => this.#step(step),
      });
      cell.classList.add("omgr-edit-source");
      sheet.open(view.host);
    } else {
      // 내용이 바뀌어도 행의 높이가 흔들리지 않게 한다.
      cell.style.height = `${cell.offsetHeight}px`;
      cell.classList.add("omgr-editing");
      cell.removeAttribute("title");
      cell.replaceChildren(shell);
    }
    this.#editor = { key, column, cell, shell, sheet, control, source, seen: JSON.stringify(wire(stored[name])), seenFormulas: formulas ? stored[formulas.field] ?? null : undefined, problem: null };
    shell.addEventListener("keydown", this.onEditorKey);
    shell.addEventListener("focusout", this.onLeave);
    focusPressed(shell);
    view.formulaBar?.render();
    control.focus();
    view.events.emit("edit", { source, key, column: name });
    this.locks?.hold(key, name);
    view.crowd.touch();
    return true;
  }

  /** 켜고 끄는 셀은 편집기를 열지 않는다. */
  toggle(key, name, source = "user") {
    if (this.#taken(key, name) || !this.mayEdit(key, name)) return false;
    const row = this.shown(key, this.#view.rows.rowOf(key));
    this.#view.events.emit("edit", { source, key, column: name });
    this.#put([{ key, column: name, value: row[name] !== true }]);
    return true;
  }

  /** 수식 입력줄의 키도 여기서 받는다. */
  onEditorKey = (event) => {
    const editor = this.#editor;
    if (!editor) return;
    // 조합 키는 저장처럼 표 전체에서 쓰는 명령일 수 있다. 나머지는 표나 앱의 단축키로 새어 나가지 않게 한다.
    if (!(event.ctrlKey || event.metaKey)) event.stopPropagation();
    if (event.isComposing || event.keyCode === 229) return;
    if (editor.control.first?.(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.cancel();
      return;
    }
    // 창 안에서는 Tab으로 단추까지 간다.
    if (event.key === "Tab" && editor.sheet) return;
    if (event.key === "Tab") {
      event.preventDefault();
      this.close({ move: event.shiftKey ? "previous" : "next", refocus: true });
      return;
    }
    if (editor.control.key?.(event)) {
      event.preventDefault();
      return;
    }
    if (event.key !== "Enter" || (editor.control.multiline && !(event.ctrlKey || event.metaKey))) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (editor.sheet) {
      this.close({ refocus: true });
      return;
    }
    const across = this.#view.options.interaction === "data-entry";
    this.close({ move: across ? (event.shiftKey ? "previous" : "next") : event.shiftKey ? "up" : "down", refocus: true });
  };

  onLeave = (event) => {
    const editor = this.#editor;
    if (!editor || editor.closing || editor.sheet) return;
    const next = event.relatedTarget;
    // 다른 창으로 갔다가 돌아오면 이어서 고친다.
    if (!document.hasFocus() || (next instanceof Node && (editor.shell.contains(next) || editor.control.contains?.(next)))) return;
    this.close({ leave: true });
  };

  /** 식을 적는 중에 누른 셀은 참조로 넣는다. 넣었으면 true다. */
  onPress(event) {
    const cell = this.#view.touch?.on && sheetFits(this.#option.sheet) ? event.target.closest?.("td") : null;
    const at = cell && this.#view.rows.addressOf(cell);
    const { key, column } = this.#view.cells.place;
    this.#again = at && at.key === key && at.column === column ? cell : null;
    return this.#editor?.control.pick?.(event) ?? false;
  }

  /** 이미 고른 칸을 손가락으로 다시 눌렀으면 그 칸. 휴대폰에서는 두 번 빠르게 누르지 않아도 편집을 연다. */
  #again = null;

  /** 편집 창을 닫지 않고 앞뒤의 고칠 수 있는 칸으로 간다. 켜고 끄는 칸은 눌러서 바꾸므로 지나친다. */
  #step(step) {
    if (!this.close({ move: step > 0 ? "next" : "previous", refocus: true })) return;
    for (let seen = 0; seen < LOOK_AHEAD; seen += 1) {
      const { key, column } = this.#view.cells.place;
      if (key === null || column === null || !this.mayEdit(key, column)) return;
      if (this.#view.columnOf(key, column).editor.kind !== "checkbox") {
        this.open(key, column);
        return;
      }
      this.#move(step > 0 ? "next" : "previous");
      const now = this.#view.cells.place;
      if (now.key === key && now.column === column) return;
    }
  }

  /** 새로 그린 셀에도 식이 가리키는 표시를 입힌다. */
  decorate() {
    this.#editor?.control.decorate?.();
  }

  /** 열린 편집기의 수식 칸 */
  get session() {
    return this.#editor?.control.session ?? null;
  }

  #complain(message) {
    const { shell, cell, control } = this.#editor;
    this.#editor.problem?.close();
    const drop = new Drop(cell, "omgr-editor-problem");
    drop.element.append(h("p", { role: "alert", text: message }));
    drop.show(shell);
    this.#editor.problem = drop;
    for (const input of shell.querySelectorAll("input, textarea")) input.setAttribute("aria-invalid", "true");
    control.complained?.();
    const active = this.#view.host.getRootNode().activeElement;
    if (!shell.contains(active) && !control.contains?.(active)) control.focus();
  }

  /**
   * 입력을 확정하고 닫는다. `leave`면 다른 곳으로 옮긴 것이므로 잘못된 값도 오류로 표시해 남긴다.
   * `gone`이면 셀이 곧 화면에서 빠지므로 다시 그리지 않는다. 고칠 것이 있어 닫지 않았으면 false다.
   */
  close({ move = null, leave = false, refocus = false, quiet = false, gone = false } = {}) {
    const editor = this.#editor;
    if (!editor || editor.closing) return true;
    const { key, column, control } = editor;
    let read;
    try {
      read = control.read();
    } catch (error) {
      this.#view.handlerFailed(error);
      read = { same: true };
    }
    if (!leave && !read.same) {
      const row = { ...this.shown(key, this.#view.rows.rowOf(key)), [column.key]: read.value };
      const message = read.error ? read.message ?? this.#view.t(`rule.${read.error}`) : read.formula ? null : this.#ruleOf(key, column, read.value, row);
      if (message) {
        this.#complain(message);
        return false;
      }
    }
    this.#dismiss(refocus, gone);
    if (!read.same) {
      const value = read.error ? control.raw() : read.value;
      this.#put([{ key, column: column.key, value, formula: read.error ? null : read.formula ?? null, unread: read.error ?? null, seen: editor.seen, seenFormulas: editor.seenFormulas }], { quiet, later: leave && !quiet, gone });
    }
    if (move) this.#move(move);
    return true;
  }

  cancel() {
    this.#dismiss(true);
  }

  #dismiss(refocus, gone = false) {
    const editor = this.#editor;
    if (!editor) return;
    editor.closing = true;
    editor.problem?.close();
    editor.control.close?.();
    editor.sheet?.close();
    this.#editor = null;
    editor.cell.classList.remove("omgr-editing", "omgr-edit-source");
    editor.cell.style.height = "";
    if (!gone) this.#view.rows.redraw([editor.key], [editor.column.key]);
    if (refocus) this.#view.cells.refocus();
    this.#view.formulaBar?.render();
    this.#view.editorClosed();
    this.locks?.settle();
    this.#view.crowd.touch();
  }

  /** 잠금이 있어야 하는 셀: 고치는 셀과 저장하지 않은 변경 */
  lockable(keys = null) {
    const cells = keys === null && this.#editor && !this.isUnsaved(this.#editor.key) ? [{ key: this.#editor.key, column: this.#editor.column.key }] : [];
    for (const { key, kind, state, lost, cells: changed } of this.#snapshot.rows) {
      if (kind === "new" || (keys && !keys.has(key)) || (keys && (lost || !["idle", "failed"].includes(state)))) continue;
      const names = Object.keys(changed).filter((column) => changed[column].state !== "waiting");
      if (kind === "deleted") cells.push({ key, column: null });
      else cells.push(...names.map((column) => ({ key, column })));
    }
    return cells;
  }

  /** 고치기 시작한 셀을 다른 사람이 먼저 잠갔다. 친 것은 저장하지 않은 변경으로 남긴다. */
  turnedAway({ key, column, by }) {
    const editor = this.#editor;
    if (editor?.key !== key || editor.column.key !== column) return;
    let same = true;
    try {
      ({ same = false } = editor.control.read());
    } catch (error) {
      this.#view.handlerFailed(error);
    }
    if (same) this.#dismiss(true);
    else this.close({ leave: true, refocus: true });
    this.#view.say(this.locks.text(by));
  }

  /** 저장할 셀의 잠금을 받은 뒤 이어서 보낸다. */
  async #lockUp(cells) {
    this.#locking = true;
    let refused = [];
    let code = null;
    let failure = null;
    try {
      refused = await this.locks.secure(cells);
    } catch (error) {
      failure = error;
      code = error?.name === "AbortError" ? "NETWORK_ERROR" : codeOf(error);
    }
    this.#locking = false;
    if (this.#disposed) return;
    if (code === "NETWORK_ERROR" || isAccessCode(code)) {
      // 연결이나 권한을 다시 확인한 뒤에 잇는다.
      const broken = code === "NETWORK_ERROR";
      // 이미 끊긴 것을 아는 동안에는 오류를 거듭 알리지 않는다.
      const known = broken && this.#view.connection !== "online";
      if (broken && !known) this.#cut = true;
      if (!known) this.#view.report(code, failure?.requestId);
      if (code === "SESSION_EXPIRED") this.#view.loseAccess(code, failure?.requestId);
      else if (code === "ACCESS_DENIED") {
        // 어느 행이 거절당했는지 모르므로 보내지 않고 남긴다. 다시 조회하면 권한을 잃은 변경만 지운다.
        this.#turnAway([...new Set(cells.map(({ key }) => key))], "LOCK_FAILED", null);
        this.#view.recheckAccess();
      }
      this.#sync();
      this.#show(null);
      this.#finish();
      return;
    }
    if (code) this.#turnAway([...new Set(cells.map(({ key }) => key))], "LOCK_FAILED", null);
    else if (refused.length > 0) this.#turnAway([...new Set(refused.map(({ key }) => key))], "LOCKED", refused[0].by);
    this.#pump();
  }

  /** 잠금을 받지 못한 행은 보내지 않고 실패로 둔다. 다시 시도하면 다시 청한다. */
  #turnAway(keys, code, by) {
    for (const key of keys) this.#want.delete(key);
    const text = this.#call("beginSave", randomKey(), JSON.stringify(keys), true);
    if (text) {
      const { requestId, again } = JSON.parse(text);
      this.#call("failSave", requestId, code, again !== null);
    }
    this.#sync();
    this.#show(keys);
    this.#view.say(code === "LOCKED" ? this.#view.t("lockKept", { reason: this.locks.text(by) }) : this.#view.t("error.LOCK_FAILED"));
    this.#view.events.emit("save", { source: "user", saved: [], failed: keys, conflicts: [], waiting: [], code });
  }

  /** 행이나 열을 떼어 낸다. 그 안에서 고치던 값은 확정한다. */
  leaving(element) {
    if (!this.#editor || !element.contains(this.#editor.cell)) return;
    // 편집 창은 셀 밖에 있어 행을 다시 그려도 치던 것이 남는다.
    if (this.#editor.sheet && this.#view.rows.has(this.#editor.key)) return;
    this.close({ leave: true, gone: true });
  }

  /** 확정한 뒤 옮겨 갈 셀. Tab은 고칠 수 있는 셀만 찾는다. */
  #move(to) {
    const { cells, rows, columns } = this.#view;
    if (to === "up" || to === "down") {
      cells.move(to === "up" ? "Up" : "Down");
      return;
    }
    const { current } = cells.snapshot;
    if (!current) return;
    const { visible } = columns;
    const step = to === "next" ? 1 : -1;
    let place = current.row * visible.length + current.column;
    for (let seen = 0; seen < LOOK_AHEAD * visible.length; seen += 1) {
      place += step;
      const at = { row: Math.floor(place / visible.length), column: ((place % visible.length) + visible.length) % visible.length };
      const entry = at.row < 0 ? undefined : rows.entry(at.row);
      if (at.row < 0 || at.row >= rows.count || !entry?.row) break;
      if (this.mayEdit(entry.key, visible[at.column], entry.row)) {
        cells.focus(at);
        return;
      }
    }
    cells.move(to === "next" ? "Next" : "Previous");
  }

  /** 셀에서 누른 키. 편집을 시작하는 데 썼으면 true다. */
  onCellKey(event) {
    if (!event.target.matches?.("td")) return false;
    const { cells, commands } = this.#view;
    const { key, column } = cells.place;
    if (key === null || column === null) return false;
    const { start } = this.#option;
    const composing = event.isComposing || event.keyCode === 229;
    const bare = event.getModifierState?.("AltGraph") || !(event.ctrlKey || event.metaKey || event.altKey);
    if (event.key === "Enter" && !composing && start.includes("enter")) {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        if (!event.repeat) commands.run("openDetail");
        return true;
      }
      if (event.shiftKey || !bare || !this.mayTry(key, column)) return false;
      event.preventDefault();
      if (!event.repeat) this.open(key, column);
      return true;
    }
    if (!bare) return false;
    if (this.#view.columnOf(key, column)?.editor?.kind === "checkbox") {
      if (event.key !== " " || event.shiftKey || !this.mayTry(key, column)) return false;
      event.preventDefault();
      if (!event.repeat) this.toggle(key, column);
      return true;
    }
    if (!start.includes("type") || !(composing || ([...event.key].length === 1 && event.key !== " "))) return false;
    if ((!composing && cells.keymap.find(event)) || !this.mayTry(key, column)) return false;
    // 막지 않으므로 브라우저가 친 글자를 새로 초점을 받은 입력란에 넣는다. 한글의 첫 자모도 여기서 조합을 시작한다.
    return this.open(key, column, { text: "" });
  }

  /** 고칠 수 있는 셀을 누른 것은 상세를 여는 것으로 보지 않는다. */
  onCellClick(event) {
    const cell = event.target.closest("td");
    const at = cell && this.#view.rows.addressOf(cell);
    if (!at?.key || !this.mayTry(at.key, at.column)) return false;
    if (event.detail > 1 || this.#view.cells.dragged || event.shiftKey || event.ctrlKey || event.metaKey) return true;
    const { kind } = this.#view.columnOf(at.key, at.column).editor;
    if (kind === "checkbox") {
      // 셀의 빈 곳을 눌러 고르다가 값이 바뀌지 않게 표시를 눌렀을 때만 바꾼다.
      if (event.target.closest(".omgr-cell-truth")) this.toggle(at.key, at.column);
    } else if (this.#option.start.includes("click") || this.#again === cell) this.open(at.key, at.column);
    return true;
  }

  onDoubleClick(event) {
    const cell = event.target.closest("td");
    const at = cell && !event.target.closest(".omgr-editor, a, button") && this.#view.rows.addressOf(cell);
    if (!at?.key || !this.#option.start.includes("doubleClick") || event.shiftKey || event.ctrlKey || event.metaKey) return;
    if (this.#view.columnOf(at.key, at.column)?.editor?.kind === "checkbox") return;
    if (this.open(at.key, at.column)) event.preventDefault();
  }

  // ── 고치기 ───────────────────────────────────────────────────

  /** 핵심 로직에 넘길 행의 판. 판을 쓰지 않거나 그 행에 없으면 undefined다. */
  #seatOf(row) {
    const { version } = this.#option;
    return version === null || row?.[version] === undefined ? undefined : JSON.stringify(row[version]);
  }

  #remember(key) {
    if (this.#bases.has(key)) return;
    const row = this.rowFor(key);
    if (row) this.#bases.set(key, row);
  }

  /**
   * `cells`는 `{ key, column, value, unread, seen }`의 목록이다. 권한은 부르는 쪽이 보았다.
   * `seen`은 편집기를 열 때의 저장된 값이다. 그사이 바뀌었으면 덮어쓰지 않고 충돌로 둔다.
   * `action`은 이력에 적을 작업의 이름이고 null이면 적지 않는다. 바꾼 셀의 앞뒤 값을 돌려준다.
   */
  #put(given, { quiet = false, later = false, gone = false, action = "edit", batch = false, spelled = false } = {}) {
    const { formulas } = this.#view;
    // `spelled`면 식을 저장하는 칸까지 이미 적혀 있다.
    const cells = formulas && !spelled ? formulas.spell(given) : given;
    const changed = new Map();
    const conflicts = this.#conflicts();
    const steps = [];
    // 새 값, 지금 값이나 판 가운데 하나라도 옮겨 적을 수 없으면 아무것도 바꾸기 전에 던진다.
    const ready = cells.flatMap((cell) => {
      const row = this.rowFor(cell.key);
      return row ? [{ ...cell, text: JSON.stringify(wire(cell.value)), now: JSON.stringify(wire(row[cell.column])), seat: this.#seatOf(row) }] : [];
    });
    for (const { key, column, value, text, now, seat, unread = null, seen = null } of ready) {
      const before = this.shotOf(key, column);
      this.#remember(key);
      const mark = idOf(key, column);
      this.#quiet.delete(mark);
      if (!this.#call("set", key, column, now, text, seat)) continue;
      if (seen !== null && seen !== now && !this.isUnsaved(key)) this.#call("contest", key, column, seen, now, seat);
      if (unread) this.#unread.set(mark, unread);
      else this.#unread.delete(mark);
      this.#checked.delete(mark);
      this.owed.get(key)?.delete(column);
      if (!changed.has(key)) changed.set(key, []);
      changed.get(key).push(column);
      steps.push({ key, column, before, after: { value: wire(value), unread } });
    }
    this.#sync();
    if (changed.size === 0) return steps;
    this.#together(changed.size, () => { for (const [key, columns] of changed) this.#validate(key, columns); });
    this.#sync();
    this.#announce(conflicts);
    if (action !== null) this.history.push({ action, cells: steps });
    if (quiet) return steps;
    if (gone) {
      // 행을 그리는 도중이다. 다 그린 뒤에 저장하고 표시한다.
      setTimeout(() => {
        if (this.#disposed) return;
        this.#schedule([...changed.keys()]);
        this.#show([...changed.keys()]);
      });
      return steps;
    }
    this.#schedule([...changed.keys()], batch);
    if (later) {
      // 지금 초점을 받는 셀을 갈아 끼우면 초점을 잃는다.
      const [cell] = given;
      this.#view.rows.redraw([cell.key], [cell.column]);
      setTimeout(() => this.#show([...changed.keys()]));
    } else this.#show([...changed.keys()]);
    return steps;
  }

  /** 뒤늦게 계산한 결과를 저장할 변경으로 둔다. 서버의 값과 같으면 보낼 것이 없다. */
  repay(cells) {
    if (this.#disposed || this.#shut || !this.#view.permitted.edit) return;
    const keys = new Set();
    const ready = cells.map((cell) => ({ ...cell, now: JSON.stringify(wire(cell.before)), next: JSON.stringify(wire(cell.value)), seat: this.#seatOf(this.rowFor(cell.key)) }));
    for (const { key, column, now, next, seat } of ready) {
      if (["new", "deleted"].includes(this.#byKey.get(key)?.kind) || this.isWaiting(key, column)) continue;
      if (now === next) {
        if (this.#byKey.get(key)?.cells[column] && !this.#call("discard", key, column)) continue;
        this.owed.get(key).delete(column);
        keys.add(key);
        continue;
      }
      this.#remember(key);
      if (this.#call("set", key, column, now, next, seat)) keys.add(key);
    }
    for (const [key, owed] of this.owed) if (owed.size === 0) this.owed.delete(key);
    if (keys.size === 0) return;
    this.#sync();
    for (const key of keys) this.#validate(key);
    this.#sync();
    this.#schedule([...keys].filter((key) => this.#byKey.has(key)), true);
    this.#show([...keys]);
  }

  /** 바뀐 행과 표의 나머지를 다시 그린다. */
  #show(keys) {
    if (this.#disposed) return;
    if (this.#view.rendering) {
      queueMicrotask(() => this.#show(keys));
      return;
    }
    const others = this.#view.formulas?.affected() ?? [];
    this.#view.rows.redraw(keys && [...keys, ...others]);
    this.#view.commit();
    this.dialog.refresh();
  }

  setCells(list, source = "api") {
    const accepted = [];
    const refused = [];
    const { formulas } = this.#view;
    for (const { key, column, value, formula: text } of list) {
      const { type } = this.#view.columnsByKey.get(column) ?? {};
      const formula = text === undefined || text === null || !formulas?.ready || !formulas.mayWrite(key, column) ? null : formulas.read(text, key);
      const fits = text === undefined || text === null ? value === null || value === undefined || type !== "number" || Number.isFinite(value) : formula !== null && !formula.problem;
      (fits && isStorable(value) && this.mayEdit(key, column) ? accepted : refused).push({ key, column, value, ...(formula ? { formula } : {}) });
    }
    if (refused.length > 0) this.#view.audit.record("edit.save", "denied", { source, count: refused.length, targets: refused });
    if (this.#editor && accepted.some(({ key, column }) => key === this.#editor.key && column === this.#editor.column.key)) this.cancel();
    this.#put(accepted, { batch: true });
    return { accepted: accepted.length, refused: refused.map(({ key, column }) => ({ key, column })) };
  }

  // ── 행 ───────────────────────────────────────────────────────

  /** 새 행의 임시 키를 돌려준다. 더하지 못했으면 null이다. */
  addRow(values = {}, { place = "first", source = "user" } = {}) {
    return this.addRows([values], { place, source })?.[0] ?? null;
  }

  /** 맨 앞이나 맨 뒤에 한 번에 더 넣을 수 있는 새 행의 수 */
  get room() {
    const { top, bottom } = this.fresh;
    return Math.max(this.#view.rows.newLimit(NEW_SHARE, NEW_LEAST) - top.length - bottom.length, 0);
  }

  /** 새 행들의 임시 키를 돌려준다. 하나라도 더할 수 없으면 null이다. `filled`면 값을 채워 만든 행이다. */
  addRows(list, { place = "first", near = null, source = "user", action = "addRows", filled = false, from = null } = {}) {
    const view = this.#view;
    if (!this.mayAdd) {
      view.audit.record("edit.save", "denied", { source, count: list.length });
      return null;
    }
    if (this.#editor && !this.close({ leave: true })) return null;
    const most = near ? INNER_MOST - this.fresh.inner.length : this.room;
    if (list.length > most) {
      view.say(view.t(most <= 0 ? "editNewLimit" : "editNewRoom", { count: most }));
      return null;
    }
    const spot = { place, near };
    const keys = this.#make(list.map((values) => ({ spot, values: Object.fromEntries(Object.entries(this.#rowValues(values, near, filled)).map(([name, value]) => [name, { value: wire(value), unread: null }])) })), filled);
    if (from) this.#carry(from, keys, spot);
    this.history.push({ action, added: keys.map((key) => this.#newRowOf(key)) });
    view.commit();
    if (source === "user") this.#focusRow(keys[0]);
    return keys;
  }

  /** 복사한 행의 식을 새 행에 옮겨 적는다. */
  #carry(from, keys, { near, place }) {
    const { formulas } = this.#view;
    if (!formulas) return;
    const cells = formulas.carried(keys.map((key, at) => ({ from: from[at], to: key, place, near: at === 0 ? near : { key: keys[at - 1], side: "below" } })));
    if (cells.length > 0) this.#put(cells, { action: null, quiet: true });
  }

  #focusRow(key) {
    const { rows, columns, cells } = this.#view;
    const first = columns.visible.findIndex((column) => this.mayEdit(key, column));
    if (first >= 0) cells.focus({ row: rows.locate(key), column: first });
  }

  #rowValues(values, near, filled) {
    const { options, snapshot } = this.#view;
    let defaults = {};
    try {
      defaults = this.#option.rows.defaults?.() ?? {};
    } catch (error) {
      this.#view.handlerFailed(error);
    }
    const blank = Object.fromEntries(options.columns.filter((column) => this.#opens(column) && snapshot.columns.includes(column.key)).map(({ key }) => [key, null]));
    // 옆 행과 같은 상위 행 아래에 둔다.
    const { tree } = options;
    const beside = near && tree?.form === "parent" ? this.shown(near.key, this.rowFor(near.key))?.[tree.field] : undefined;
    return { ...blank, ...(filled ? {} : defaults), ...(beside === undefined ? {} : { [tree.field]: beside }), ...values };
  }

  /** `[{ spot, values: { 열: { value, unread } } }]`대로 새 행을 만든다. 이력에는 적지 않는다. */
  #make(rows, filled = false) {
    const keys = rows.map(({ values, spot }) => {
      const cells = Object.fromEntries(Object.entries(values).map(([name, { value }]) => [name, value]));
      const key = this.#call("add", JSON.stringify(cells), spot.place !== "last");
      for (const [name, { unread }] of Object.entries(values)) if (unread) this.#unread.set(idOf(key, name), unread);
      return key;
    });
    // 자리가 같은 행은 받은 순서대로 한꺼번에 둔다.
    for (let from = 0; from < rows.length;) {
      let to = from + 1;
      while (to < rows.length && JSON.stringify(rows[to].spot) === JSON.stringify(rows[from].spot)) to += 1;
      const { spot } = rows[from];
      // 함께 다시 만드는 이웃은 새 키로 찾는다.
      const known = (key) => (key ? keys[rows.findIndex((row) => row.key === key)] ?? key : null);
      this.#settleLine(keys.slice(from, to), { ...spot, before: known(spot.before), after: known(spot.after) });
      from = to;
    }
    this.#sync();
    this.#together(keys.length, () => keys.forEach((key, at) => {
      const { values } = rows[at];
      for (const name of Object.keys(values)) if (isEmpty(values[name].value)) this.#quiet.add(idOf(key, name));
      if (filled) this.#filled.add(key);
      this.#validate(key, Object.keys(values).filter((name) => !isEmpty(values[name].value)));
    }));
    this.#sync();
    return keys;
  }

  /** 이력에 적을 새 행의 지금 값과 자리 */
  #newRowOf(key, given = null) {
    const edit = this.#byKey.get(key);
    const at = this.#line.findIndex((item) => item.key === key);
    const own = this.#line[at];
    const { place = "first", near = null, before = null, after = null } = own ?? given ?? {};
    const beside = (item) => (own && item && sameSpot(item, own) ? item.key : null);
    const spot = own ? { place, near, before: beside(this.#line[at - 1]), after: beside(this.#line[at + 1]) } : { place, near, before, after };
    const names = edit?.kind === "new" ? Object.keys(edit.cells) : this.#view.options.columns.filter((column) => this.#opens(column) && !this.#view.access.masked(key, column.key)).map((column) => column.key);
    return { key, values: Object.fromEntries(names.map((name) => [name, this.shotOf(key, name)])), spot };
  }

  // ── 한꺼번에 ─────────────────────────────────────────────────

  /**
   * 넣기 전에 미리 확인한다. `cells`는 `{ key, column, value }`의 목록이고 어긋난 셀의 순번과 까닭을 돌려준다.
   * 서버의 확인(`check`)은 묻지 않는다.
   */
  examine(cells) {
    const { validate } = this.#option;
    const problems = new Map();
    const rows = new Map();
    cells.forEach(({ key, column, value, formula }, at) => {
      // 식의 결과는 넣은 뒤에 확인한다.
      if (formula) return;
      if (!rows.has(key)) rows.set(key, { before: this.shown(key, this.rowFor(key)), after: null, cells: new Map() });
      rows.get(key).cells.set(column, { value, at });
    });
    for (const row of rows.values()) row.after = { ...row.before, ...Object.fromEntries([...row.cells].map(([name, { value }]) => [name, wire(value)])) };
    this.#owners = { built: new Map(), over: (key, column) => rows.get(key)?.cells.get(column) };
    try {
      for (const [key, row] of rows) {
        for (const [name, { value, at }] of row.cells) {
          const problem = this.#ruleOf(key, this.#view.columnOf(key, name), wire(value), row.after);
          if (problem) problems.set(at, problem);
        }
        if (!validate) continue;
        const [was, now] = [row.before, row.after].map((given) => this.#wholeOf(key, given));
        for (const [name, message] of Object.entries(now)) {
          // 전부터 어긋나 있던 것은 이번 일의 탓이 아니다.
          if (was[name] === message) continue;
          const at = row.cells.get(name)?.at ?? [...row.cells.values()][0].at;
          if (!problems.has(at)) problems.set(at, message);
        }
      }
    } finally {
      this.#owners = null;
    }
    return problems;
  }

  /** 새 행이 될 값 가운데 넣은 뒤에 고쳐야 하는 행의 수. `values`는 열마다 `{ value, unread }`다. */
  flawed(list) {
    const { columnsByKey } = this.#view;
    const own = new Map();
    let count = 0;
    this.#together(list.length + 1, () => {
      for (const { values } of list) {
        const row = this.#rowValues(Object.fromEntries(Object.entries(values).map(([name, { value }]) => [name, value])), null, false);
        const wrong = Object.keys(row).filter((name) => {
          const column = columnsByKey.get(name);
          if (values[name]?.unread) return true;
          if (!column) return false;
          const sign = JSON.stringify([name, wire(row[name])]);
          const twice = column.rules?.unique && !isEmpty(row[name]) && own.has(sign);
          own.set(sign, true);
          return twice || this.#ruleOf(null, column, wire(row[name]), row);
        });
        if (wrong.length > 0) count += 1;
      }
    });
    return count;
  }

  /** 행 전체의 조건에서 어긋난 것: 열 → 까닭 */
  #wholeOf(key, row) {
    try {
      return Object.fromEntries(Object.entries(this.#option.validate({ ...row }, { key }) ?? {}).filter(([, message]) => typeof message === "string" && message !== ""));
    } catch (error) {
      this.#view.handlerFailed(error);
      return { "": this.#view.t("rule.validate") };
    }
  }

  /** 여러 행을 검증하는 동안 `unique`의 색인을 한 번만 만든다. */
  #together(count, run) {
    if (count > 1) this.#owners = { built: new Map(), over: () => undefined };
    try {
      run();
    } finally {
      this.#owners = null;
    }
  }

  #ownersOf(column) {
    const { built, over } = this.#owners;
    if (built.has(column)) return built.get(column);
    const { options, rows, source } = this.#view;
    const owners = new Map();
    const put = (key, value) => {
      const sign = JSON.stringify(wire(value));
      const known = owners.get(sign);
      // 둘이면 누구에게나 겹친 값이다.
      if (!known) owners.set(sign, [key]);
      else if (known.length < 2 && !known.includes(key)) known.push(key);
    };
    const seen = new Set();
    for (const edit of this.#snapshot.rows) {
      const cell = edit.kind === "deleted" ? undefined : edit.cells[column];
      const given = over(edit.key, column);
      if (edit.kind !== "deleted" && (given || cell)) put(edit.key, given ? given.value : cell.value);
      if (edit.kind === "deleted" || given || cell) seen.add(edit.key);
    }
    for (const row of options.local ? source.known : rows.received()) {
      const key = row[options.rowKey];
      const given = over(key, column);
      if (!seen.has(key)) put(key, given ? given.value : row[column]);
    }
    built.set(column, owners);
    return owners;
  }

  /** 확인을 마친 셀과 새 행을 한 작업으로 넣는다. 바꾼 셀과 새 행의 키를 돌려준다. */
  batch({ cells, rows = [], action }) {
    const steps = this.#put(cells, { action: null, batch: true });
    // 넘겨받지 않은 열도 «행 추가»처럼 기본값을 넣고 검증한다.
    const full = rows.map(({ spot, values }) => {
      const plainValues = Object.fromEntries(Object.entries(values).map(([name, { value }]) => [name, value]));
      return { spot, values: Object.fromEntries(Object.entries(this.#rowValues(plainValues, spot.near, false)).map(([name, value]) => [name, values[name] ?? { value: wire(value), unread: null }])) };
    });
    const keys = rows.length > 0 ? this.#make(full, true) : [];
    this.history.push({ action, cells: steps, added: keys.map((key) => this.#newRowOf(key)) });
    if (keys.length > 0) this.#view.commit();
    return { cells: steps, keys };
  }

  /** 이력이 정한 대로 되돌리거나 다시 한다. 새로 만든 행의 키와 없앤 행의 마지막 값을 돌려준다. */
  replay({ cells, add, drop, restore, remove }) {
    const made = this.#make(add, true);
    const dropped = drop.map(({ key, spot }) => this.#newRowOf(key, spot));
    for (const key of restore) this.#call("restore", key);
    // 충돌한 셀은 앞의 값으로 덮지 않고 내 입력만 버린다.
    const clash = ({ key, column }) => this.#byKey.get(key)?.cells[column]?.state === "conflict";
    for (const cell of cells.filter(clash)) this.#call("discard", cell.key, cell.column);
    this.#put(cells.filter((cell) => !clash(cell)).map(({ key, column, to }) => ({ key, column, value: to.value, unread: to.unread ?? null })), { action: null, batch: true, spelled: true });
    const gone = [...drop.map(({ key }) => key), ...remove];
    for (const key of gone) this.#mark(key);
    this.#sync();
    if (!this.staged) this.#ask(gone.filter((key) => this.isDeleted(key)));
    this.#show(null);
    return { made, dropped };
  }

  /** 지운 행의 수. 저장하지 않은 새 행은 바로 없앤다. */
  deleteRows(keys, source = "user") {
    if (this.#editor && !this.close({ leave: true })) return 0;
    const allowed = keys.filter((key) => this.mayRemove(key));
    if (allowed.length < keys.length) this.#view.audit.record("edit.save", "denied", { source, count: keys.length - allowed.length, targets: keys.filter((key) => !allowed.includes(key)).map((key) => ({ key })) });
    const dropped = new Map(allowed.filter((key) => this.isUnsaved(key)).map((key) => [key, this.#newRowOf(key)]));
    const done = allowed.filter((key) => this.#mark(key));
    this.history.push({ action: "delete", dropped: done.filter((key) => dropped.has(key)).map((key) => dropped.get(key)), removed: done.filter((key) => !dropped.has(key)) });
    if (done.length < keys.length) this.#view.say(this.#view.t("editDeletePartial", { count: keys.length - done.length }));
    this.#sync();
    if (!this.staged) this.#ask(done.filter((key) => this.isDeleted(key)));
    this.#show(done);
    return done.length;
  }

  /** 지울 행으로 표시한다. 저장하지 않은 새 행은 없앤다. */
  #mark(key) {
    this.#remember(key);
    return this.#call("remove", key, this.#seatOf(this.baseOf(key)));
  }

  /** 사용자가 고른 행을 지운다. 모아서 저장하지 않는 표에서는 되돌릴 수 없으므로 먼저 묻는다. */
  async askDelete(keys) {
    const { t } = this.#view;
    const saved = keys.filter((key) => !this.isUnsaved(key));
    if (!this.staged && saved.length > 0) {
      const yes = await confirmDialog(this.#view, { title: t("editDeleteTitle"), text: [t("editDeleteAsk", { count: saved.length }), ...this.#belowText(saved)].join(" "), yes: t("command.deleteRows"), danger: true });
      if (!yes || this.#disposed) return;
    }
    const below = this.staged ? this.#belowText(saved) : [];
    this.deleteRows(keys);
    if (below.length > 0) this.#view.say(below.join(" "));
  }

  /** 하위 행이 함께 사라지면 그 수를 알린다. 서버 처리에서는 수를 모를 수 있다. */
  #belowText(keys) {
    const { source, t, tree } = this.#view;
    if (!tree) return [];
    if (source.below) {
      const count = source.below(keys).length - keys.length;
      return count > 0 ? [t("treeDeleteBelow", { count })] : [];
    }
    return keys.some((key) => tree.node(key)?.children > 0) ? [t("treeDeleteSome")] : [];
  }

  restoreRows(keys) {
    const done = keys.filter((key) => this.#call("restore", key));
    this.#sync();
    this.#show(done);
    return done.length;
  }

  // ── 검증 ─────────────────────────────────────────────────────

  #ruleOf(key, column, value, row) {
    return ruleProblem(column, value, row, {
      t: this.#view.t, failed: (error) => this.#view.handlerFailed(error), taken: (given) => this.#isTaken(key, column.key, given),
    });
  }

  /** 브라우저 처리 표는 전체 행을, 서버 처리 표는 받은 행만 본다. */
  #isTaken(key, column, value) {
    if (this.#owners) return this.#ownersOf(column).get(JSON.stringify(wire(value)))?.some((owner) => owner !== key) ?? false;
    const { options, rows, source } = this.#view;
    const { rowKey } = options;
    const wanted = JSON.stringify(wire(value));
    const others = options.local ? source.known : rows.received();
    for (const row of others) {
      if (row[rowKey] === key || this.isDeleted(row[rowKey]) || this.#byKey.get(row[rowKey])?.cells[column]) continue;
      if (JSON.stringify(wire(row[column])) === wanted) return true;
    }
    return this.#snapshot.rows.some((edit) => edit.key !== key && edit.kind !== "deleted" && edit.cells[column] && JSON.stringify(edit.cells[column].value) === wanted);
  }

  /** 행 하나를 처음부터 다시 검증한다. `fresh`는 이번에 바뀌어 서버에 물어야 할 열이다. 다른 오류가 있으면 풀린 뒤에 묻는다. */
  #validate(key, fresh = []) {
    const edit = this.#byKey.get(key);
    if (!edit || edit.kind === "deleted" || edit.state === "waiting") return;
    const { columnsByKey, t, formulas } = this.#view;
    const { validate, check } = this.#option;
    const base = this.baseOf(key);
    const row = this.shown(key, base);
    const problems = new Map();
    const cells = Object.entries(edit.cells).filter(([, cell]) => cell.state !== "waiting");
    if (check) for (const name of fresh) this.#due.add(idOf(key, name));
    for (const [name, cell] of cells) {
      const column = this.#view.columnOf(key, name);
      if (!column || this.#isOwed(key, name)) continue;
      const unread = this.#unread.get(idOf(key, name));
      const calculated = formulas?.has(key, name, base);
      // 오류인 결과는 규칙에 견줄 값이 없다.
      if (calculated && formulas.noteOf(key, name)?.error) continue;
      const problem = unread ? t(`rule.${unread}`) : this.#ruleOf(key, column, calculated ? wire(row[name]) : cell.value, row);
      if (problem) problems.set(name, problem);
    }
    for (const { column: name, now } of formulas?.changesOf(edit) ?? []) {
      if (!now || edit.cells[name] || formulas.noteOf(key, name)?.error) continue;
      const column = this.#view.columnOf(key, name);
      const problem = this.#ruleOf(key, column, wire(row[name]), row);
      if (problem && !problems.has(formulas.field)) problems.set(formulas.field, `${column.title}: ${problem}`);
    }
    let whole = null;
    if (validate) {
      try {
        for (const [name, message] of Object.entries(validate({ ...row }, { key }) ?? {})) {
          if (typeof message !== "string" || message === "" || problems.has(name)) continue;
          if (edit.cells[name]) problems.set(name, message);
          else whole ??= columnsByKey.has(name) ? `${columnsByKey.get(name).title}: ${message}` : message;
        }
      } catch (error) {
        this.#view.handlerFailed(error);
        whole = t("rule.validate");
      }
    }
    this.#call("setError", key, undefined, whole ?? undefined);
    for (const [name, cell] of cells) {
      const mark = idOf(key, name);
      const kept = this.#checked.get(mark);
      const answer = kept?.value === JSON.stringify(cell.value) ? kept.message : null;
      const problem = problems.get(name) ?? answer;
      this.#call("setError", key, name, problem ?? undefined);
      if (problem || !this.#due.has(mark)) continue;
      this.#due.delete(mark);
      if (!isEmpty(cell.value)) this.#check(key, name, cell.value, row);
    }
  }

  /** 서버에 물어본다. 답을 기다리는 동안에는 그 행을 저장하지 않는다. */
  #check(key, column, value, row) {
    const controller = new AbortController();
    let answer;
    try {
      answer = this.#option.check({ key, column, value, row: { ...row } }, { signal: controller.signal });
    } catch (error) {
      answer = Promise.reject(error);
    }
    if (answer === null || answer === undefined) return;
    const ticket = this.#call("beginCheck", key, column);
    if (ticket === undefined) return;
    const done = (message, sure = true) => {
      // 그사이 값이 바뀌어 버린 검사다.
      if (!this.#checks.delete(ticket) || this.#disposed) return;
      // 묻는 동안 새 행이 저장되어 키가 바뀌었을 수 있다.
      const now = this.#aliases.get(key) ?? key;
      const text = typeof message === "string" && message !== "" ? message : undefined;
      if (this.#call("endCheck", now, column, ticket, undefined)) {
        if (text && sure) this.#checked.set(idOf(now, column), { value: JSON.stringify(value), message: text });
        // 묻는 동안 다른 셀이 바뀌어 규칙에 어긋났을 수 있다.
        this.#validate(now);
        this.#sync();
        if (!sure) {
          // 확인하지 못한 것이므로 다음에 다시 묻는다.
          this.#due.add(idOf(now, column));
          if (!this.#byKey.get(now)?.cells[column]?.error) this.#call("setError", now, column, text);
          this.#sync();
        }
        this.#show([now]);
      }
      this.#pump();
    };
    this.#dropChecks((other) => other.key === key && other.column === column);
    this.#checks.set(ticket, { key, column, value: JSON.stringify(value), controller });
    Promise.resolve(answer).then(done, () => done(this.#view.t("rule.check"), false));
  }

  /** 답이 필요 없어진 검사를 취소하고 기다리지 않는다. 버린 것이 있으면 참이다. */
  #dropChecks(useless) {
    let dropped = false;
    for (const [ticket, check] of this.#checks) {
      const key = this.#aliases.get(check.key) ?? check.key;
      if (!useless({ ...check, key })) continue;
      this.#checks.delete(ticket);
      check.controller.abort();
      dropped = true;
    }
    return dropped;
  }

  // ── 저장 ─────────────────────────────────────────────────────

  /** 저장 시점에 따라 보낼 행을 정한다. 새 행은 채우는 도중에 보내지 않고 그 행을 벗어날 때 보낸다. */
  #schedule(keys, batch = false) {
    const { when, delay } = this.#option;
    const ready = keys.filter((key) => !this.isUnsaved(key));
    if (when === "cell") this.#ask(ready);
    // 한꺼번에 고친 행 가운데 지금 있는 행이 아니면 이미 벗어난 것이다.
    if (when === "row" && batch) this.#ask(ready.filter((key) => key !== this.#at));
    if (when !== "auto") return;
    for (const key of ready) this.#soon.add(key);
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      const soon = [...this.#soon];
      this.#soon.clear();
      this.#ask(soon);
    }, delay);
  }

  #ask(keys) {
    for (const key of keys) this.#want.add(key);
    this.#pump();
  }

  /** 현재 셀이 옮겨 갔다. `key`가 null이면 표를 벗어났다. */
  moved(key) {
    if (this.#editor && this.#editor.key !== key) this.close({ leave: true });
    const before = this.#at;
    this.#at = key;
    if (before === null || before === key || !this.#byKey.has(before)) return;
    const { when } = this.#option;
    if (this.#filled.size > 0 && !this.#filled.has(key)) {
      const filled = [...this.#filled].filter((own) => this.isUnsaved(own));
      this.#filled.clear();
      if (when !== "manual") this.#ask(filled);
    }
    if (when !== "row" && (when === "manual" || !this.isUnsaved(before))) return;
    const quiet = this.#hush(before);
    this.#ask([before]);
    if (quiet) setTimeout(() => this.#show([before]));
  }

  /** 새 행의 빈 칸도 이제 오류로 보인다. 바뀐 것이 있으면 true다. */
  #hush(key) {
    let changed = false;
    for (const id of [...this.#quiet]) if (JSON.parse(id)[0] === key) changed = this.#quiet.delete(id) || changed;
    return changed;
  }

  /** 사용자가 시킨 저장. 모두 저장하면 true로 이행한다. */
  async saveAll(source = "user", keys = null) {
    if (this.#editor && !this.close({ leave: source === "api", refocus: true })) return false;
    if (this.#view.connection !== "online") {
      this.#view.say(this.#view.t("editOffline"));
      return false;
    }
    this.#cut = false;
    const chosen = keys ?? this.#snapshot.rows.map(({ key }) => key);
    for (const key of chosen) {
      this.#hush(key);
      const edit = this.#byKey.get(key);
      // 앞서 서버가 거절한 값도 다시 물어본다.
      const again = Object.keys(edit?.cells ?? {}).filter((column) => edit.cells[column].error);
      for (const column of again) this.#checked.delete(idOf(key, column));
      this.#validate(key, again);
    }
    this.#sync();
    for (const key of chosen) this.#want.add(key);
    const finished = new Promise((resolve) => this.#waiters.push(resolve));
    this.#asked = source;
    this.#pump();
    this.#show(chosen);
    await finished;
    return this.#snapshot.counts.rows === 0;
  }

  /** 할 일이 없으면 기다리던 쪽에 알린다. */
  #finish() {
    if (!this.#disposed && (this.#saving || this.#locking || this.#checks.size > 0)) return;
    for (const resolve of this.#waiters.splice(0)) resolve();
  }

  /** 보낼 것이 있으면 보낸다. 묶음은 하나씩 보내고 답이 오면 이어서 보낸다. */
  #pump() {
    // 서버의 확인을 기다렸다 이어서 보낼 때도 시킨 저장이면 실패했던 행까지 보낸다.
    const force = this.#waiters.length > 0;
    const source = force ? this.#asked : "user";
    if (this.#disposed || this.#saving) return;
    if (this.#view.paused || this.offline || this.#want.size === 0) {
      this.#finish();
      return;
    }
    if (this.locks) {
      if (this.#locking) return;
      const cells = this.lockable(this.#want).filter(({ key }) => force || this.#byKey.get(key).state !== "failed");
      if (this.locks.lacks(cells)) {
        this.#lockUp(cells);
        return;
      }
    }
    const text = this.#call("beginSave", randomKey(), JSON.stringify([...this.#want]), force);
    this.#sync();
    const { again: resent, ...batch } = text ? JSON.parse(text) : { again: null, changes: [] };
    // 답을 잃은 묶음을 먼저 다시 보내는 것이면 나머지는 그다음에 보낸다. 그 묶음에는 이미 답을 받은 행도 들어 있다.
    const again = resent !== null;
    const keys = resent ?? batch.changes.map(({ key }) => key);
    const taken = new Set(keys);
    if (!again) for (const key of [...this.#want]) if (taken.has(key) || !["checking", "saving"].includes(this.#byKey.get(key)?.state)) this.#want.delete(key);
    if (!text) {
      this.#finish();
      return;
    }
    // 결과와 저장할 정보를 더하기 전의 값
    const asked = new Map(batch.changes.map(({ key, values }) => [key, structuredClone(values)]));
    const job = { batch, again, keys, sent: false, asked };
    this.#saving = job;
    // 답을 잃은 묶음은 처음과 똑같이 보낸다.
    if (this.#sent.has(batch.requestId)) batch.changes = structuredClone(this.#sent.get(batch.requestId).changes);
    else {
      this.#situate(batch.changes);
      const left = this.#view.formulas?.attach(batch) ?? [];
      this.#sent.set(batch.requestId, { changes: structuredClone(batch.changes), left });
    }
    job.left = this.#sent.get(batch.requestId).left;
    const stop = () => {
      if (this.#saving !== job) return;
      this.#call("failSave", batch.requestId, "SAVE_STOPPED", again);
      this.#saving = null;
      for (const key of keys) this.#want.delete(key);
      this.#sync();
      this.#show(keys);
      this.#pump();
    };
    this.#view.events.guard("beforeSave", { source, changes: structuredClone(batch.changes) }, () => { if (this.#saving === job) this.#send(job, source); }, { stop, dropped: stop });
  }

  /** 새 행의 자리를 적고 화면의 순서대로 놓는다. */
  #situate(changes) {
    const places = this.#places();
    const place = (key) => places.get(key) ?? -1;
    const fresh = changes.filter(({ kind }) => kind === "new").sort((one, other) => place(one.key) - place(other.key));
    for (const change of fresh) {
      const spot = this.#line[place(change.key)];
      if (!spot?.near) continue;
      change.near = this.#neighborOf(change.key, place(change.key));
    }
    changes.forEach(({ kind }, at) => { if (kind === "new") changes[at] = fresh.shift(); });
  }

  /** 앱이 `beforeSave`에 답하기 전이면 저장을 거둔다. 아직 보내지 않은 행을 돌려준다. */
  #recall() {
    const job = this.#saving;
    if (!job || job.sent) return [];
    this.#saving = null;
    this.#call("recallSave", job.batch.requestId, job.again);
    this.#sync();
    return job.keys;
  }

  #record(result, batch, source, extra = {}) {
    const { audit, options } = this.#view;
    const targets = batch.changes.flatMap(({ key, values }) => {
      const columns = Object.keys(values);
      return columns.length === 0 ? [{ key }] : columns.map((column) => ({ key, column }));
    });
    const settled = result === "done" || result === "partial";
    const values = options.auditValues && settled ? batch.changes.flatMap(({ key, values: after, before }) => Object.keys(after).map((column) => ({ key, column, before: before[column] ?? null, after: after[column] }))) : null;
    audit.record("edit.save", result, { source, count: batch.changes.length, targets, ...(values ? { changes: values.slice(0, VALUE_LIMIT) } : {}), ...extra });
  }

  async #send(job, source) {
    const { batch } = job;
    job.sent = true;
    const save = this.#option.save ?? ((given) => this.#keep(given));
    this.#controller = new AbortController();
    const { signal } = this.#controller;
    this.#record("started", batch, source);
    let settled;
    let results;
    try {
      const answer = await this.#within(save({ ...structuredClone(batch), ...(this.locks ? { locks: this.locks.ids } : {}) }, { signal }));
      if (this.#disposed || this.#saving !== job) return;
      if (!Array.isArray(answer?.results)) throw new OmgrError("RESPONSE_INVALID", "save.results");
      results = this.#proper(answer.results.filter(isObject).map((result) => this.#clean(result)), batch);
      settled = JSON.parse(this.#call("endSave", batch.requestId, JSON.stringify(results)));
    } catch (error) {
      if (this.#disposed || this.#saving !== job) return;
      this.#fail(job, codeOf(error), error?.requestId, source, error instanceof OmgrError ? error.path : null);
      return;
    }
    this.#saving = null;
    this.#settle(job, settled, results, source);
  }

  /** 답이 끝내 오지 않으면 저장과 옵션 바꾸기가 모두 멈춘다. 정한 시간이 지나면 끊고 답을 잃은 저장으로 둔다. */
  async #within(answer) {
    const { save, timeout } = this.#option;
    if (!save || timeout === 0) return answer;
    const controller = this.#controller;
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new OmgrError("SAVE_TIMEOUT"));
        controller.abort();
      }, timeout);
    });
    try {
      return await Promise.race([answer, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** 한 행에 답이 둘이면 다른 행의 답도 믿을 수 없다. 새 행의 키가 겹치면 먼저 온 것만 받는다. */
  #proper(results, { changes }) {
    if (new Set(results.map(({ key }) => key)).size < results.length) throw new OmgrError("RESPONSE_INVALID", "save.results");
    const fresh = new Set(changes.filter(({ kind }) => kind === "new").map(({ key }) => key));
    const { source, options } = this.#view;
    const taken = new Set();
    return results.map((result) => {
      const { key, status, newKey } = result;
      if (status !== "saved" || !newKey || !fresh.has(key)) return result;
      // 실시간으로 받는 표는 저장한 행을 답보다 먼저 받았을 수 있다. 다시 보낸 묶음의 행은 이미 그 키를 가졌다.
      const held = options.local && !options.live && this.#aliases.get(key) !== newKey && source.rowOf(newKey) !== undefined;
      if (held || taken.has(newKey)) return { ...result, status: "failed", code: "RESPONSE_INVALID", newKey: null, row: null, errors: [] };
      taken.add(newKey);
      return result;
    });
  }

  /** 저장 함수가 없는 브라우저 처리 표. 표의 자료가 곧 저장된 자료다. */
  #keep({ changes }) {
    const { rowKey } = this.#view.options;
    const taken = new Set(this.#view.source.known.map((row) => row[rowKey]));
    const results = changes.map(({ key, kind, values }) => {
      if (kind !== "new") return { key, status: "saved" };
      const given = values[rowKey];
      if (typeof given !== "string" || given === "") return { key, status: "saved", newKey: randomKey() };
      if (taken.has(given)) return { key, status: "failed", errors: [{ message: this.#view.t("rule.unique") }] };
      taken.add(given);
      return { key, status: "saved", newKey: given };
    });
    return { results };
  }

  /** 답에서 쓸 것만 남긴다. 행은 표가 받은 다른 행과 같게 가린다. */
  #clean({ key, status, row, newKey, errors, current, code }) {
    const { rowKey } = this.#view.options;
    const pick = (given) => (isObject(given) ? this.#view.knownValues(given, key) : null);
    if (status === "conflict" && current === undefined) return { key, status: "failed", code: "RESPONSE_INVALID" };
    const stored = pick(row);
    const id = newKey ?? stored?.[rowKey];
    const problems = (Array.isArray(errors) ? errors : []).filter((error) => typeof error?.message === "string")
      .map(({ column, code: name, message }) => ({ message, ...(typeof column === "string" ? { column } : {}), ...(typeof name === "string" ? { code: name } : {}) }));
    // 까닭을 적어 거절한 것은 서버의 고장이 아니다.
    const reason = typeof code === "string" ? code : problems.length > 0 ? "VALUE_INVALID" : null;
    return { key, status, row: stored, current: pick(current), code: reason, newKey: typeof id === "string" ? id : null, errors: problems };
  }

  /** 저장한 답보다 새 변경을 이미 받았는지 */
  #isLate(key, values) {
    const { version } = this.#option;
    if (version === null || values?.[version] === undefined) return false;
    const seen = this.#view.rows.rowOf(key)?.[version] ?? this.#view.source.rowOf?.(key)?.[version] ?? this.#bases.get(key)?.[version];
    return seen !== undefined && isOlder(values[version], seen);
  }

  /** 내가 저장한 값이 새 확정값이 됐다. 열어 둔 편집기가 다른 사용자의 변경으로 보지 않게 한다. */
  #reseen(key, row) {
    const editor = this.#editor;
    if (editor?.key === key) editor.seen = JSON.stringify(wire(row?.[editor.column.key]));
  }

  /** 새 행이 서버의 키를 받았다. 임시 키로 적어 둔 것을 모두 옮긴다. */
  #rekey(from, to) {
    this.#aliases.set(from, to);
    this.history.rename(from, to);
    if (this.#at === from) this.#at = to;
    if (this.#editor?.key === from) {
      this.#editor.key = to;
      this.#reseen(to, this.#bases.get(to));
    }
    for (const keys of [this.#want, this.#soon]) if (keys.delete(from)) keys.add(to);
    const moved = (id) => {
      const [key, column] = JSON.parse(id);
      return key === from ? idOf(to, column) : null;
    };
    for (const marks of [this.#quiet, this.#due]) for (const id of [...marks]) if (moved(id)) { marks.delete(id); marks.add(moved(id)); }
    for (const marks of [this.#unread, this.#checked]) for (const [id, mark] of [...marks]) if (moved(id)) { marks.delete(id); marks.set(moved(id), mark); }
  }

  #settle({ batch, asked, left }, { saved, missing, skipped, retry }, answers, source) {
    const view = this.#view;
    const { formulas } = view;
    const { rowKey } = view.options;
    // 앞서 답을 받은 행은 다시 보낸 묶음에 들어 있어도 이번 답을 쓰지 않는다.
    const passed = new Set(skipped);
    const changes = batch.changes.filter(({ key }) => !passed.has(key));
    const sent = new Map(changes.map(({ key, values }) => [key, values]));
    const results = answers.filter(({ key }) => sent.has(key));
    const touched = new Set(changes.map(({ key }) => key));
    let reload = false;
    const stored = [];
    const renamed = [];
    // 상위 행을 하나씩 지우면 앞의 삭제가 계층을 버려 다음 행의 하위 행을 찾지 못한다.
    const gone = saved.filter(({ kind }) => kind === "deleted").map(({ key }) => key);
    const places = this.#places();
    // 행마다 전체 자료를 다시 만들지 않도록 모아서 한 번에 넘긴다.
    const patches = [];
    const inserted = [];
    if (gone.length > 0) view.source.remove?.(gone);
    for (const { key, newKey, kind, place, values: given, before } of saved) {
      const answer = formulas ? formulas.settled(given, asked.get(key), sent.get(key)) : given;
      let values = answer;
      stored.push(newKey ?? key);
      if (kind === "deleted") {
        this.#settled.delete(key);
        reload = true;
        continue;
      }
      if (kind === "changed") {
        if (this.#isLate(key, values)) {
          // 다른 사용자가 그 뒤에 바꾼 값을 이미 받았다. 그 값은 두고 나머지만 옮긴 뒤 다시 확인한다.
          const now = this.rowFor(key) ?? {};
          values = Object.fromEntries(Object.keys(before).filter((column) => JSON.stringify(wire(now[column])) === JSON.stringify(before[column])).map((column) => [column, answer[column] ?? null]));
          reload = true;
        }
        const held = this.#settled.get(key);
        if (held) held.row = { ...held.row, ...values };
        view.rows.patch(key, values);
        patches.push({ key, values });
        if (this.#bases.has(key)) this.#bases.set(key, { ...this.#bases.get(key), ...values });
        this.#learn(key, values);
        this.history.amend(key, asked.get(key) ?? {}, answer);
        const open = this.#editor?.key === key ? this.#editor.column.key : null;
        if (open !== null && open in before && open in values) this.#reseen(key, values);
        continue;
      }
      if (!newKey) {
        // 키를 모르면 다시 고칠 수 없으므로 조회한 행으로 바꾼다.
        reload = true;
        continue;
      }
      const row = { ...values, [rowKey]: newKey };
      this.#settled.set(newKey, { place, row });
      this.#bases.delete(key);
      this.#bases.set(newKey, row);
      this.#rekey(key, newKey);
      const at = places.get(key) ?? -1;
      if (at >= 0) this.#line[at].key = newKey;
      // 저장하는 동안 취소해 화면에 자리가 없다.
      else reload = true;
      renamed.push([key, newKey]);
      touched.add(newKey);
      this.#learn(newKey, row);
      this.history.amend(newKey, asked.get(key) ?? {}, values);
      this.history.bear(newKey, row);
      const near = this.#neighborOf(newKey, at);
      inserted.push({ key: newKey, near, place });
      view.source.insert?.([row], near, place);
    }
    for (const { key, status, current, newKey } of results) {
      if (status === "waiting" && newKey) this.#promised.set(newKey, key);
      if (status !== "conflict") continue;
      if (current === null || this.#isLate(key, current)) reload = true;
      else {
        // 지금 값을 골랐을 때 바로 보이도록 충돌한 행의 확정값도 새것으로 둔다.
        view.rows.patch(key, current);
        patches.push({ key, values: current });
        if (this.#bases.has(key)) this.#bases.set(key, { ...this.#bases.get(key), ...current });
        this.#learn(key, current);
      }
    }
    if (patches.length > 0) view.source.patch?.(patches);
    const denied = results.filter(({ status, code }) => status === "failed" && isAccessCode(code)).map(({ key }) => key);
    for (const key of denied) this.#call("discard", key, undefined);
    const conflicts = this.#conflicts();
    this.#sync();
    // 사용자가 풀어야 할 행을 저절로 다시 보내지 않는다.
    for (const { key } of changes) if (["failed", "invalid", "conflict"].includes(this.#byKey.get(key)?.state)) this.#want.delete(key);
    // 같은 자리에서 키만 바꿔 다른 셀을 고치는 중이어도 표를 다시 만들지 않는다.
    for (const [key, newKey] of renamed) view.rows.rename(key, newKey);
    if (formulas) {
      formulas.owe({ changes: batch.changes, left }, saved, results);
      const learned = formulas.learn({ patched: patches.map(({ key }) => key), inserted, removed: gone, source });
      for (const key of learned.keys) touched.add(key);
    }
    this.#announce(conflicts);
    const by = (status) => results.filter((result) => result.status === status).map(({ key }) => key);
    const failed = changes.length - stored.length - by("waiting").length;
    this.#record(failed === 0 ? "done" : stored.length > 0 ? "partial" : denied.length === changes.length ? "denied" : "failed", { ...batch, changes }, source, { count: stored.length });
    view.events.emit("save", { source, saved: stored, failed: [...by("failed"), ...missing], conflicts: by("conflict"), waiting: by("waiting") });
    if (retry) for (const { key } of changes) if (this.#byKey.get(key)?.state === "idle") this.#want.add(key);
    // 저장하는 동안 이어서 고친 새 행은 이제 보통 행처럼 저장한다.
    for (const [, newKey] of renamed) if (this.#byKey.has(newKey)) this.#schedule([newKey]);
    if (stored.length > 0 || patches.length > 0) view.totals?.stored();
    this.#show([...touched]);
    if (denied.length > 0) {
      view.recheckAccess({ notice: view.t("editDenied") });
    } else if (reload || view.fetching) view.refreshQuietly(); // 저장하기 전의 값을 담은 응답이 오고 있을 수 있다.
    this.history.resume();
    this.#pump();
  }

  #fail({ batch, keys }, code, requestId, source, path = null) {
    const view = this.#view;
    this.#saving = null;
    this.#controller = null;
    const lost = UNSURE.has(code);
    this.#call("failSave", batch.requestId, code, lost);
    for (const key of keys) this.#want.delete(key);
    // 답을 기다리는 동안 모두 취소했다. 서버에 반영됐을 수 있으므로 다시 본다.
    if (lost && !keys.some((key) => this.#byKey.has(key))) view.refreshQuietly();
    this.#record(isAccessCode(code) ? "denied" : "failed", batch, source, { count: 0, code });
    if (code === "SESSION_EXPIRED") {
      view.loseAccess(code, requestId);
      this.#finish();
      return;
    }
    if (code === "ACCESS_DENIED") {
      for (const key of keys) this.#call("discard", key, undefined);
      this.#sync();
      this.#show(keys);
      view.recheckAccess({ notice: view.t("editDenied") });
    } else {
      if (code === "NETWORK_ERROR") this.#cut = true;
      this.#sync();
      this.#show(keys);
      if (this.#shut) view.rows.redraw();
    }
    view.report(code, requestId, path === null ? {} : { path });
    view.events.emit("save", { source, saved: [], failed: keys, conflicts: [], waiting: [], code });
    // 다른 행의 저장까지 멈추지 않는다. 연결이나 권한이 문제면 다시 조회한 뒤에 잇는다.
    this.history.resume();
    if (code === "NETWORK_ERROR" || code === "ACCESS_DENIED") this.#finish();
    else this.#pump();
  }

  // ── 취소와 충돌 ───────────────────────────────────────────────

  /** `key`가 없으면 모두, `column`이 없으면 행 전체를 취소한다. 취소한 것이 있으면 true다. */
  discard({ key = null, column = null } = {}, source = "user") {
    if (this.#editor && (key === null || this.#editor.key === key)) this.cancel();
    const targets = key === null ? this.#snapshot.rows.map((row) => ({ key: row.key })) : [{ key, ...(column === null ? {} : { column }) }];
    if (key === null) {
      this.#recall();
      this.#want.clear();
      this.#soon.clear();
      const unknown = this.#call("clear");
      this.history.clear();
      this.#sync();
      this.#view.audit.record("edit.discard", "done", { source, count: targets.length, targets });
      this.#show(null);
      // 답을 받지 못한 저장이 반영됐을 수 있다.
      if (unknown) this.#view.refreshQuietly();
      if (!this.#saving) this.#finish();
      return targets.length > 0;
    }
    if (!this.#byKey.has(key)) return false;
    // 보내기 전이면 취소한 것을 빼고 다시 묶는다. 답을 잃은 묶음은 이미 반영됐을 수 있어 그대로 묻는다.
    const edit = this.#byKey.get(key);
    if (column !== null && this.#formulaOf(edit, column) && !["saving", "conflict"].includes(edit.state)) {
      // 한 칸에 모아 둔 다른 셀의 식은 남긴다.
      this.#put(this.#view.formulas.undone(key, column), { action: "revert", spelled: true });
      this.#view.audit.record("edit.discard", "done", { source, count: 1, targets });
      return true;
    }
    const recalled = this.#saving?.again ? [] : this.#recall();
    const fresh = this.isUnsaved(key) ? this.#newRowOf(key) : null;
    const { kind, cells } = this.#byKey.get(key);
    const steps = fresh || kind === "deleted" ? [] : Object.keys(cells).filter((name) => (column === null || name === column) && cells[name].state !== "waiting").map((name) => ({ key, column: name, before: this.shotOf(key, name) }));
    const dropped = this.#call("discard", key, column ?? undefined);
    if (recalled.length > 0) {
      this.#sync();
      for (const other of recalled) if (this.#byKey.has(other)) this.#want.add(other);
      queueMicrotask(() => this.#pump());
    }
    if (!dropped) {
      this.#view.say(this.#view.t("editUnsure"));
      return false;
    }
    this.#sync();
    this.#validate(key);
    this.#sync();
    this.history.push({ action: "revert", dropped: fresh ? [fresh] : [], cells: steps.map((step) => ({ ...step, after: this.shotOf(key, step.column) })) });
    this.#view.audit.record("edit.discard", "done", { source, count: 1, targets });
    this.#show([key]);
    return true;
  }

  async askDiscard() {
    const { t } = this.#view;
    const count = this.#snapshot.counts.rows;
    if (count === 0) return;
    if (await confirmDialog(this.#view, { title: t("command.discardChanges"), text: t("editDiscardAsk", { count }), yes: t("command.discardChanges"), danger: true })) this.discard();
  }

  #conflicts() {
    return new Set(this.#snapshot.rows.filter(({ state }) => state === "conflict").map(({ key }) => key));
  }

  /** 새로 생긴 충돌을 앱에 알린다. */
  #announce(before) {
    for (const row of this.#snapshot.rows) {
      if (row.state !== "conflict" || before.has(row.key)) continue;
      this.#view.events.emit("conflict", { source: "server", key: row.key, columns: Object.keys(row.cells).filter((column) => row.cells[column].state === "conflict").flatMap((column) => this.#columnsOf(row.key, column)), removed: row.gone });
    }
  }

  /** `mine`이면 내 입력을 지금 판에 저장하고, 아니면 버린다. */
  resolve(key, column, mine) {
    if (!this.#call("resolve", key, column ?? undefined, mine)) return false;
    const base = this.#bases.get(key);
    this.#sync();
    this.#validate(key);
    this.#sync();
    this.#show([key]);
    const left = this.#byKey.get(key);
    if (mine && left && left.state !== "conflict") this.#ask([key]);
    else if (!left && base) this.#view.rows.redraw([key]);
    return true;
  }

  // ── 받은 자료 ─────────────────────────────────────────────────

  /** 다시 받은 행과 견준다. `snapshot`은 새 결과의 권한과 열이고 이어 받은 구간이면 없다. */
  adopt(rows, snapshot = null) {
    if (snapshot) this.#settled.clear();
    const before = this.#conflicts();
    const { options } = this.#view;
    const arrived = [];
    for (const row of rows) {
      if (row) this.#learn(row[options.rowKey], row);
      const asked = this.#promised.get(row?.[options.rowKey]);
      if (asked !== undefined && this.#arrive(asked, row[options.rowKey], row)) arrived.push(row[options.rowKey]);
      const edit = this.#byKey.get(row?.[options.rowKey]);
      if (!edit || edit.kind === "new") continue;
      this.#bases.set(edit.key, row);
      this.#observe(edit, row);
    }
    if (arrived.length > 0) {
      this.#sync();
      for (const key of arrived) {
        this.#validate(key);
        if (this.#option.when !== "manual") this.#want.add(key);
      }
      this.#sync();
    }
    if (snapshot && ["ready", "empty", "noMatch"].includes(snapshot.status)) this.#purge(snapshot);
    this.#sync();
    this.#announce(before);
    this.dialog.refresh();
  }

  /** 승인을 기다리던 새 행이 생겼다. 청한 뒤에 더 고친 것이 남았으면 true다. */
  #arrive(from, to, row) {
    this.#promised.delete(to);
    const given = Object.fromEntries(Object.keys(row).filter((column) => row[column] !== undefined && !this.#view.access.masked(to, column)).map((column) => [column, wire(row[column])]));
    if (!this.#call("arrive", from, to, JSON.stringify(given))) {
      this.#aliases.set(from, to);
      this.history.rename(from, to);
      return false;
    }
    this.#bases.set(to, row);
    this.#rekey(from, to);
    return true;
  }

  #observe(edit, values) {
    const { version } = this.#option;
    const { formulas } = this.#view;
    const mine = formulas && edit.cells[formulas.field];
    if (mine && mine.state === "idle" && values[formulas.field] !== undefined && JSON.stringify(values[formulas.field]) !== JSON.stringify(mine.before)) {
      const merged = formulas.merge(mine, values[formulas.field]);
      // 서로 다른 셀의 식이면 합치고, 같은 셀이면 충돌로 둔다.
      if (merged !== null && this.#call("discard", edit.key, formulas.field)) {
        this.#call("set", edit.key, formulas.field, JSON.stringify(values[formulas.field]), JSON.stringify(merged), this.#seatOf(values));
      }
    }
    const given = Object.fromEntries(Object.keys(edit.cells).filter((column) => values[column] !== undefined && !this.#isOwed(edit.key, column) && !this.#view.access.masked(edit.key, column)).map((column) => [column, wire(values[column])]));
    if (version !== null && values[version] !== undefined) given[version] = values[version];
    this.#call("observe", edit.key, JSON.stringify(given));
  }

  /** 더는 할 수 없게 된 변경을 버린다. */
  #purge({ permissions, columns }) {
    const { access, formulas } = this.#view;
    this.history.keepColumns(formulas ? [...columns, formulas.field] : columns);
    const needs = { new: "create", changed: "edit", deleted: "delete" };
    let count = 0;
    for (const { key, kind, cells, state } of this.#snapshot.rows) {
      // 답을 받지 못한 저장은 지금 자료를 다시 받았으므로 더 묻지 않는다. 그 행의 다른 셀은 새 요청으로 저장한다.
      const drop = (column) => {
        if (this.#call("discard", key, column)) return true;
        return this.#call("abandon", key, column);
      };
      const row = this.baseOf(key);
      const hidden = (column) => !columns.includes(column) || access.masked(key, column);
      const asked = state === "waiting";
      if (!asked && (!permissions[needs[kind]] || (kind === "deleted" && !access.allows("delete", { key, row })))) {
        if (drop(undefined)) count += 1;
      } else if (kind === "changed") {
        for (const column of Object.keys(cells)) {
          if (formulas?.isField(column)) {
            if (cells[column].state !== "waiting" && !this.#allowed(key, column, row) && drop(column)) count += 1;
            continue;
          }
          // 이미 청한 것은 고칠 권한이 없어져도 알리고, 볼 수 없게 된 값만 지운다.
          if (cells[column].state === "waiting") {
            if (hidden(column)) drop(column);
          } else if ((hidden(column) || (!this.#isOwed(key, column) && !access.allows("edit", { key, column, row }))) && drop(column)) count += 1;
        }
      }
    }
    if (count > 0) this.#view.later(this.#view.t("editPurged"));
  }

  /** 다른 사용자의 변경을 반영했다. */
  changed(key, values) {
    const edit = this.#byKey.get(key);
    const held = this.#settled.get(key);
    if (held) held.row = { ...held.row, ...values };
    this.#learn(key, values);
    if (!edit) return;
    const before = this.#conflicts();
    if (this.#bases.has(key)) this.#bases.set(key, { ...this.#bases.get(key), ...values });
    this.#observe(edit, values);
    this.#sync();
    this.#announce(before);
  }

  /** 그 행이 지워졌다. 남긴 입력이 있으면 true다. */
  removed(key) {
    this.#settled.delete(key);
    if (this.#editor?.key === key) this.close({ leave: true });
    const before = this.#conflicts();
    const kept = this.#byKey.has(key) && this.#call("observeGone", key);
    this.#sync();
    this.#announce(before);
    return kept;
  }

  /** 조회에 성공했다. 연결이 돌아온 것이므로 미룬 저장을 이어서 한다. */
  resume() {
    const cut = this.#cut;
    this.#cut = false;
    // 답을 받지 못한 행은 같은 묶음으로 다시 묻는다.
    for (const { key, lost } of this.#snapshot.rows) if (lost) this.#want.add(key);
    if (this.#revived) this.#revive();
    if (cut && this.#option.offline === "readonly") this.#view.rows.redraw();
    if (cut) this.#view.commit();
    this.#pump();
  }

  /** 표를 다시 붙였다. 끊긴 확인을 다시 묻고 저장할 것을 잇는다. */
  #revive() {
    this.#revived = false;
    for (const { key } of this.#snapshot.rows) this.#validate(key);
    this.#sync();
    if (this.staged) return;
    for (const { key, kind, state } of this.#snapshot.rows) if (kind !== "new" && ["idle", "checking"].includes(state)) this.#want.add(key);
  }

  /** 권한을 잃었다. 입력도 그 권한으로 본 자료이므로 남기지 않는다. */
  forget() {
    if (this.#editor) {
      this.#editor.closing = true;
      this.#editor.problem?.close();
      this.#editor.control.close?.();
      this.#editor = null;
    }
    this.#controller?.abort();
    this.#saving = null;
    for (const kept of [this.#want, this.#soon, this.#settled, this.#checked, this.#due, this.#promised, this.owed]) kept.clear();
    this.#call("reset");
    this.history.clear();
    this.#sync();
    this.dialog.close();
    this.#finish();
  }

  /** 브라우저가 저장하지 않은 입력이 있다고 묻게 한다. */
  #onUnload = (event) => {
    if (this.#snapshot.counts.rows > 0 || this.#editor) event.preventDefault();
  };

  // ── 표시 ─────────────────────────────────────────────────────

  /** 셀 하나에 고칠 수 있는지와 변경의 상태를 입힌다. */
  paint(cell, key, name, row) {
    const { t } = this.#view;
    cell.removeAttribute("aria-label");
    const may = key !== undefined && this.mayEdit(key, name, row);
    cell.classList.toggle("omgr-editable", may);
    cell.setAttribute("aria-readonly", String(!may));
    const edit = this.#byKey.get(key);
    const formula = edit && this.#formulaOf(edit, name);
    const at = edit?.cells[name] ?? formula?.cell;
    if (!at) return;
    const column = this.#view.columnOf(key, name, row);
    const quiet = this.#quiet.has(idOf(key, name));
    const state = edit.kind === "deleted" ? null : quiet ? (at.error ? "needed" : null) : at.state;
    if (state === null || (edit.kind === "new" && state === "idle")) return;
    cell.dataset.edit = state;
    // 지운 셀은 글자가 없어 설명만 읽힌다.
    if (cell.textContent === "" && this.#view.rows.textOf(cell) === "") cell.setAttribute("aria-label", t("editBlank"));
    const base = this.baseOf(key) ?? row;
    const old = formula ? this.#view.formulas.shownText(key, name, formula.before) ?? this.#view.valueText(column, base?.[name], base) : this.#view.valueText(column, at.before, base);
    const before = state === "waiting" ? t("editWaitingValue", { value: formula?.now ? this.#view.formulas.shownText(key, name, formula.now) : this.#view.valueText(column, at.value, row) }) : t("editBefore", { value: old || t("editBlank") });
    const text = state === "needed" ? t("rule.required") : at.error ?? (state === "conflict" ? t("editState.conflict") : before);
    // 수식의 오류를 고치는 방법도 함께 남긴다.
    const lead = cell.getAttribute("aria-description");
    cell.title = lead ? `${lead}\n${text}` : text;
    cell.setAttribute("aria-description", [lead, state === "idle" ? before : `${t(`editState.${state}`)}. ${text}`].filter(Boolean).join(" "));
    if (at.error && !quiet) cell.setAttribute("aria-invalid", "true");
  }

  /** 행 앞의 표시. 새 행은 취소하고 지울 행은 되살리는 단추를 겸한다. */
  paintRow(element, key) {
    const { t } = this.#view;
    const place = element.cells[0];
    place.querySelector(".omgr-edit-mark")?.remove();
    const edit = this.#byKey.get(key);
    if (!edit) {
      delete element.dataset.edit;
      return;
    }
    element.dataset.edit = edit.kind;
    const state = edit.state === "invalid" && this.#isQuiet(edit) ? "idle" : edit.state;
    const name = [t(`editKind.${edit.kind}`), state === "idle" ? null : t(`editState.${state}`), edit.error].filter(Boolean).join(". ");
    const run = edit.state === "saving" ? null : edit.kind === "new" ? () => this.discard({ key }) : edit.kind === "deleted" ? () => this.restoreRows([key]) : null;
    const mark = run ? button("", run, "omgr-edit-mark omgr-edit-undo") : h("span", { className: "omgr-edit-mark", role: "img" });
    mark.dataset.kind = edit.kind;
    mark.dataset.state = state;
    mark.title = run ? `${name}. ${t(edit.kind === "new" ? "editDropNew" : "command.restoreRows")}` : name;
    mark.setAttribute("aria-label", mark.title);
    if (run) {
      mark.tabIndex = -1;
      mark.dataset.focus = `edit:${key}`;
    }
    place.append(mark);
  }

  /** 현재 셀의 오류. 셀에 갔을 때 까닭을 글로 알린다. */
  problemAt({ key, column }) {
    const edit = this.#byKey.get(key);
    if (!edit) return "";
    const cell = edit.cells[column] ?? this.#formulaOf(edit, column)?.cell;
    if (cell?.error && !this.#quiet.has(idOf(key, column))) return `${this.#view.columnsByKey.get(column)?.title ?? column}: ${cell.error}`;
    return edit.error ?? "";
  }

  /** 다음 오류나 충돌이 있는 셀로 간다. 화면에 없으면 변경 목록을 연다. */
  goToProblem(state) {
    const { rows, columns, cells } = this.#view;
    const spots = this.#snapshot.rows.filter((row) => row.state === state && !this.#isQuiet(row)).flatMap(({ key, cells: list }) => Object.keys(list)
      .filter((column) => (state === "invalid" ? list[column].error : list[column].state === state)).flatMap((column) => this.#columnsOf(key, column)).map((column) => ({ row: rows.locate(key), column: columns.visible.indexOf(column) })))
      .filter(({ row, column }) => row >= 0 && column >= 0).sort((one, other) => one.row - other.row || one.column - other.column);
    if (spots.length === 0) {
      this.dialog.open();
      return;
    }
    const { current } = cells.snapshot;
    const next = spots.find(({ row, column }) => current && (row > current.row || (row === current.row && column > current.column)));
    cells.focus(next ?? spots[0]);
  }

  /** 식을 저장하는 칸이면 식이 바뀐 열들 */
  #columnsOf(key, column) {
    const { formulas } = this.#view;
    return formulas?.isField(column) ? formulas.changesOf(this.#byKey.get(key)).map((change) => change.column) : [column];
  }

  /** 편집기가 열린 셀인지. 다시 그릴 때 건드리지 않는다. */
  holds(cell) {
    return this.#editor?.cell === cell;
  }
}
