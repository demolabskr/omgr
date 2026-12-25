// 실행 취소와 다시 실행. 무엇이 바뀌었는지는 핵심 로직(HistoryCore)이 갖고, 지금도 되돌릴 수 있는지는 여기서 셀마다 본다.

import { guard } from "./core.js";

const same = (one, other) => one !== null && JSON.stringify(one.value) === JSON.stringify(other.value) && (one.unread ?? null) === (other.unread ?? null);
const idOf = ({ key, column }) => JSON.stringify([key, column]);
const EMPTY = { undo: null, redo: null };

export class EditHistory {
  #view;
  #edits;
  #core = null;
  /** 이력에 든 행의 마지막 값. 다른 쪽으로 넘어가도 되돌릴 수 있게 갖는다. */
  #rows = new Map();
  /** 저장한 새 행의 처음 확정값. 그 뒤에 남이 고쳤는지 본다. */
  #born = new Map();
  #next = EMPTY;
  /** 작업이 쌓이거나 되돌아갈 때마다 달라지는 번호 */
  mark = 0;
  /** 저장이 끝나면 이어서 할 일 */
  #later = null;
  /** 되돌리는 이동의 답을 기다리는 동안 그 뒤에 쌓인 작업의 수. 기다리지 않으면 null이다. */
  #above = null;

  constructor(view, edits, HistoryCore, kept = null) {
    const { undo } = view.options.editing;
    this.#view = view;
    this.#edits = edits;
    if (!undo) return;
    this.#core = kept?.core ?? new HistoryCore(undo.limit);
    this.#rows = kept?.rows ?? this.#rows;
    this.#born = kept?.born ?? this.#born;
    this.#look();
  }

  /** 다시 붙일 때 이어서 쓸 것. `keep`이 아니면 비운다. */
  dispose(keep) {
    if (keep && this.#core) return { core: this.#core, rows: this.#rows, born: this.#born };
    this.#core?.free();
    this.#core = null;
    return null;
  }

  #call(name, ...args) {
    return guard(() => this.#core[name](...args));
  }

  #look() {
    this.#next = JSON.parse(this.#call("next"));
    if (this.#later && this.#later.mark !== this.mark) this.#later = null;
    const kept = new Set(this.#call("keys"));
    for (const known of [this.#rows, this.#born]) for (const key of [...known.keys()]) if (!kept.has(key)) known.delete(key);
    // 저장하지 않은 새 행은 서버에 없으므로 갖지 않는다.
    for (const key of kept) if (!this.#rows.has(key) && !this.#edits.isUnsaved(key)) {
      const row = this.#edits.rowFor(key);
      if (row) this.#rows.set(key, row);
    }
  }

  /** 다음에 되돌리거나 다시 할 작업의 이름 */
  get next() {
    return this.#next;
  }

  rowOf(key) {
    return this.#rows.get(key);
  }

  /** 행의 확정값이 바뀌었다. */
  learn(key, values) {
    if (this.#rows.has(key)) this.#rows.set(key, { ...this.#rows.get(key), ...values });
    // 저장한 답에 없던 열은 처음 받은 값을 기준으로 삼는다.
    if (this.#born.has(key)) this.#born.set(key, { ...values, ...this.#born.get(key) });
  }

  /** 수식을 다시 계산한 결과는 다른 사람이 고친 것이 아니다. */
  compute(key, values) {
    for (const known of [this.#rows, this.#born]) if (known.has(key)) known.set(key, { ...known.get(key), ...values });
  }

  /** 새 행이 저장됐다. */
  bear(key, row) {
    if (this.#core && this.#rows.has(key)) this.#born.set(key, { ...row });
  }

  /** 다른 사용자가 지운 행이다. */
  forget(keys) {
    for (const key of keys) this.#rows.delete(key);
  }

  /** 저장하면서 서버가 값을 다듬었다. `sent`와 `saved`는 열마다의 값이다. */
  amend(key, sent, saved) {
    if (!this.#core) return;
    for (const [column, value] of Object.entries(sent)) {
      const [before, after] = [JSON.stringify(value ?? null), JSON.stringify(saved[column] ?? null)];
      if (Object.hasOwn(saved, column) && before !== after) this.#call("amend", key, column, before, after);
    }
  }

  push(step) {
    if (!this.#core) return;
    this.#call("push", JSON.stringify(step));
    if (this.#above !== null) this.#above += 1;
    this.mark += 1;
    this.#look();
  }

  rename(from, to) {
    if (!this.#core) return;
    this.#call("rename", from, to);
    if (this.#rows.has(from)) this.#rows.set(to, this.#rows.get(from));
    this.#look();
  }

  keepColumns(columns) {
    if (!this.#core) return;
    if (this.#call("keepColumns", columns)) this.mark += 1;
    this.#look();
  }

  clear() {
    if (!this.#core) return;
    this.#call("clear");
    this.#above = null;
    this.mark += 1;
    this.#look();
  }

  /** 저장이 끝났다. 기다리던 실행 취소를 이어서 한다. */
  resume() {
    const later = this.#later;
    this.#later = null;
    // 그사이 다른 셀을 고치기 시작했으면 끼어들지 않는다.
    if (later?.mark === this.mark && !this.#edits.isOpen) this.run(later.way, later.source);
  }

  /** 되돌리거나(`undo`) 다시 한다(`redo`). 바꾼 것이 있으면 true다. `then`은 바꾼 뒤에 부른다. */
  run(way, source = "user", then = () => {}) {
    // 열어 둔 편집기의 값도 한 작업이다.
    if (this.#edits.isOpen && !this.#edits.close({ leave: true })) return false;
    if (this.#above !== null) {
      this.#view.say(this.#view.t("moveBusy"));
      return false;
    }
    if (!this.#core || this.#next[way] === null) return false;
    const back = way === "undo";
    // 앱의 답을 기다리는 사이 키나 열이 달라질 수 있으므로 적용할 때까지 이력에서 꺼내지 않는다.
    const look = () => JSON.parse(this.#call(back ? "past" : "future"));
    const step = look();
    if (step.moved) return this.#move(step, back, source, then);
    const plan = this.#plan(step, back);
    if (this.#waits(step, plan, way, source)) return false;
    const { cells, add, drop, restore, remove, left } = plan;
    const count = cells.length + add.length + drop.length + restore.length + remove.length;
    const label = this.#view.t(`step.${step.action}`);
    if (count === 0) {
      // 승인을 기다리는 값은 답이 온 뒤에 다시 해 볼 수 있다.
      if (left.waiting === 0) {
        this.#call(way);
        this.mark += 1;
        this.#look();
      }
      this.#view.say([this.#view.t(back ? "undoNothing" : "redoNothing", { action: label }), ...this.#leftText(left)].join(" "));
      this.#view.audit.record("edit.batch", "denied", { source, scope: way, count: 0 });
      return false;
    }
    const detail = {
      source, action: way, count: cells.length, rows: add.length + drop.length + restore.length + remove.length,
      cells: cells.map(({ key, column, from, to }) => ({ key, column, before: from.value, value: to.value })),
      keys: [...drop.map(({ key }) => key), ...restore, ...remove],
    };
    const { mark } = this;
    let ran = false;
    this.#view.events.guard("beforeBatch", detail, () => {
      // 기다리는 사이 다른 작업을 했으면 무엇을 되돌리려던 것인지 알 수 없다.
      if (this.mark !== mark || !this.#core) return;
      const now = look();
      const next = this.#plan(now, back);
      if (this.#waits(now, next, way, source)) return;
      ran = true;
      // 갖고 있던 행의 값은 되돌린 것을 적은 뒤에 정리한다.
      this.#call(way);
      this.mark += 1;
      this.#apply(now, next, { back, label, source, detail });
      then(next.skipped);
    });
    return ran;
  }

  /** 옮긴 행은 서버의 답을 기다려야 하므로 먼저 이력에서 꺼내고, 하지 못했으면 그대로 돌려놓는다. */
  #move(step, back, source, then) {
    const way = back ? "undo" : "redo";
    this.#call(way);
    this.mark += 1;
    this.#look();
    this.#above = 0;
    const { to, back: undo } = step.moved;
    const view = this.#view;
    view.mover.replay(back ? { to: undo, back: to } : { to, back: undo }, way, source).then((done) => {
      const above = this.#above;
      this.#above = null;
      // 표를 뗐거나 기다리는 사이 이력을 비웠다.
      if (!this.#core || above === null) return;
      const left = done ? { ...step, moved: back ? { to: done.back, back: done.to } : { to: done.to, back: done.back } } : step;
      // 그사이 자리가 달라진 이동은 버린다. 남겨 두면 그 앞의 작업도 되돌리지 못한다.
      if (done === false) {
        this.mark += 1;
        this.#look();
        view.commit();
        return;
      }
      // 새 작업을 했으면 다시 할 것은 없다. 되돌릴 것은 그 작업들의 아래에 둔다.
      if (Boolean(done) !== back) this.#under(above, left);
      else if (above === 0) this.#call("undone", JSON.stringify(left));
      this.mark += 1;
      this.#look();
      if (done) view.batch.tell(view.t(back ? "undoDone" : "redoDone", { action: view.t("step.move") }), { undo: false });
      view.commit();
      then(new Set());
    });
    return true;
  }

  /** 마지막 `count`개 작업의 아래에 끼워 넣는다. */
  #under(count, step) {
    const later = [];
    for (let at = 0; at < count; at += 1) {
      const top = this.#call("past");
      if (JSON.parse(top) === null) break;
      later.push(top);
      this.#call("undo");
    }
    for (const text of [JSON.stringify(step), ...later.reverse()]) this.#call("redone", text);
  }

  /** 보낸 행을 없애거나 되살리면 서버의 결과와 어긋난다. 저장이 끝난 뒤로 미뤘으면 true다. */
  #waits(step, { drop, remove }, way, source) {
    if (![...drop.map(({ key }) => key), ...step.removed, ...remove].some((key) => this.#edits.isBusy(key))) return false;
    this.#later = { way, source, mark: this.mark };
    this.#view.say(this.#view.t("undoBusy"));
    return true;
  }

  #plan(step, back) {
    const edits = this.#edits;
    const { saved } = this.#view.options.editing.undo;
    const left = { changed: 0, waiting: 0, denied: 0, saved: 0, gone: 0, edited: 0 };
    const waiting = [];
    const skipped = [];
    const cells = step.cells.map(({ before, after, ...cell }) => (back ? { ...cell, from: after, to: before } : { ...cell, from: before, to: after })).filter(({ key, column, from, to }) => {
      const now = edits.shotOf(key, column);
      // 승인을 기다리는 셀은 저장된 값을 보이므로 먼저 가린다.
      if (edits.isWaiting(key, column)) {
        left.waiting += 1;
        waiting.push(idOf({ key, column }));
        return false;
      }
      // 이미 그 값이면 할 일이 없다.
      if (now && same(now, to)) return false;
      const reason = now === null ? "gone" : !same(now, from) ? "changed" : !edits.mayEdit(key, column) ? "denied" : !saved && !edits.hasChange(key, column) ? "saved" : null;
      if (reason) {
        left[reason] += 1;
        skipped.push(idOf({ key, column }));
      }
      return reason === null;
    });
    const [makes, drops] = back ? [step.dropped, step.added] : [step.added, step.dropped];
    const again = [];
    const add = makes.filter((row) => {
      // 지우려고 표시만 한 행이면 되살린다.
      if (edits.isDeleted(row.key)) again.push(row.key);
      else if (edits.mayAdd) return true;
      else left.denied += 1;
      return false;
    });
    const drop = drops.filter(({ key, values }) => {
      if (edits.isUnsaved(key)) return true;
      // 저장한 뒤에 다른 사람이 고친 행을 지우지 않는다.
      const touched = () => Object.entries(values).some(([column, shot]) => {
        const now = edits.shotOf(key, column);
        return now !== null && !same(now, shot);
      }) || this.#isChanged(key);
      const reason = !edits.rowFor(key) || edits.isDeleted(key) ? "gone" : touched() ? "edited" : !edits.mayRemove(key) ? "denied" : saved ? null : "saved";
      if (reason) left[reason] += 1;
      return reason === null;
    });
    const remove = back ? [] : step.removed.filter((key) => edits.mayRemove(key));
    if (back) {
      for (const key of step.removed) {
        if (edits.isDeleted(key)) again.push(key);
        else if (!this.#view.rows.has(key)) left.gone += 1;
      }
    }
    return { cells, add, drop, restore: again, remove, left, waiting: step.cells.filter((cell) => waiting.includes(idOf(cell))), skipped: new Set([...skipped, ...waiting]) };
  }

  /** 저장한 새 행의 확정값이 처음과 달라졌는지. 판은 내가 저장해도 오른다. */
  #isChanged(key) {
    const born = this.#born.get(key);
    const now = this.#edits.shown(key, this.#edits.rowFor(key));
    const { version } = this.#view.options.editing;
    return Boolean(born && now) && Object.keys(born).some((column) => column !== version && now[column] !== undefined && JSON.stringify(born[column] ?? null) !== JSON.stringify(now[column] ?? null));
  }

  #apply(step, plan, { back, label, source, detail }) {
    const { cells, add, restore, remove, left, waiting } = plan;
    const { made, dropped } = this.#edits.replay(plan);
    made.forEach((key, at) => this.#call("rename", add[at].key, key));
    const turned = cells.map(({ key, column, from, to }) => (back ? { key, column, before: to, after: from } : { key, column, before: from, after: to }));
    const added = add.map((row, at) => ({ ...row, key: made[at] }));
    const done = {
      action: step.action, cells: turned, removed: back ? restore.filter((key) => step.removed.includes(key)) : remove,
      added: back ? dropped : [...added, ...step.added.filter(({ key }) => restore.includes(key))],
      dropped: back ? added : dropped,
    };
    this.#call(back ? "undone" : "redone", JSON.stringify(done));
    // 승인을 기다리는 셀은 답이 온 뒤에 되돌릴 수 있게 남긴다.
    if (waiting.length > 0) this.#call(back ? "redone" : "undone", JSON.stringify({ action: step.action, cells: waiting }));
    this.#look();
    const view = this.#view;
    view.cells.show([...(view.formulas?.spread(cells) ?? cells), ...made.map((key) => ({ key, column: null })), ...restore.map((key) => ({ key, column: null }))]);
    view.batch.tell([view.t(back ? "undoDone" : "redoDone", { action: label }), ...this.#leftText(left), ...this.#awayText(cells)].join(" "), { undo: false });
    view.audit.record("edit.batch", Object.values(left).some((count) => count > 0) ? "partial" : "done", { source, scope: detail.action, count: detail.count + detail.rows, targets: detail.cells });
    view.events.emit("batch", { ...detail, keys: [...detail.keys, ...made] });
  }

  /** 되돌리지 않은 까닭 */
  #leftText(left) {
    return Object.entries(left).filter(([, count]) => count > 0).map(([name, count]) => this.#view.t(`undoLeft.${name}`, { count }));
  }

  #awayText(cells) {
    const away = new Set(cells.map(({ key }) => key).filter((key) => !this.#view.rows.has(key)));
    return away.size > 0 ? [this.#view.t("undoAway", { count: away.size })] : [];
  }
}
