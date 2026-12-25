// 다른 사용자가 바꾼 자료의 반영. 바뀐 행만 고치고, 자리를 알 수 없으면 조용히 다시 조회한다.

import { button, h, setText } from "./dom.js";
import { isOlder } from "./edit-values.js";
import { CHART, STREAM } from "./link.js";
import { plain } from "./sources.js";

/** 이미 반영한 묶음의 번호를 기억하는 수 */
const REMEMBERED = 1000;
/** 지운 행을 없애기 전에 «삭제됨»을 보이는 시간(ms) */
const FAREWELL = 900;
/** 서버에 자리를 다시 묻는 간격의 하한(ms) */
const ASKING = 1000;
/** 끊긴 지 이만큼 지나야 안내를 띄운다(ms). 잠깐의 끊김마다 깜빡이지 않게 한다. */
const PATIENCE = 2000;

const sign = (value) => JSON.stringify(typeof value === "object" && value !== null && !(value instanceof Date) ? value : plain(value));

/** 조건이 쓰는 열을 모은다. */
function ruleKeys(condition, found = new Set()) {
  if (!condition) return found;
  for (const inner of condition.all ?? condition.any ?? []) ruleKeys(inner, found);
  if (condition.key) found.add(condition.key);
  return found;
}

export class LiveLayer {
  #view;
  #seen = new Set();
  /** 행마다 마지막으로 반영한 판 */
  #versions = new Map();
  /** 아직 그리지 않은 변경 `{ change, at }` */
  #waiting = [];
  /** 한도를 넘어 버린 건수. 다시 조회해야 화면이 맞는다. */
  #dropped = 0;
  /** 조회가 끝나면 바로 그린다. */
  #due = false;
  #drawn = -Infinity;
  #asked = -Infinity;
  #counts = { received: 0, applied: 0, skipped: 0, draws: 0, resyncs: 0 };
  #delay = { last: 0, sum: 0, longest: 0 };
  #cutTimer = null;
  #cut = false;
  #timer = null;
  #removing = null;
  /** 강조하는 셀: 행 키 → 열 키 → { until, before, at, by } */
  #marks = new Map();
  #rows = new Map();
  #sweeper = null;
  /** 새로 왔지만 아직 화면에서 보지 못한 행 */
  #arrived = [];

  constructor(view) {
    this.#view = view;
    this.waitButton = button("", () => this.flush(), "omgr-button");
    this.newButton = button("", () => this.goToNew(), "omgr-button");
    this.cutNote = h("p", {});
    this.linkButton = button("", () => view.host[STREAM]?.reconnect(), "omgr-button");
    this.element = h("div", { className: "omgr-live-note", role: "status", hidden: "" }, this.waitButton, this.newButton);
    // 오래 남을 수 있으므로 자료를 가리지 않게 표 아래에 둔다.
    this.cutBar = h("div", { className: "omgr-live-cut", hidden: "" }, h("div", { role: "status" }, this.cutNote), this.linkButton);
    document.addEventListener("visibilitychange", this.#onVisible);
  }

  #stop() {
    for (const timer of [this.#timer, this.#removing, this.#sweeper]) clearTimeout(timer);
    this.#timer = null;
    this.#removing = null;
    this.#due = false;
  }

  dispose() {
    this.#stop();
    clearTimeout(this.#cutTimer);
    document.removeEventListener("visibilitychange", this.#onVisible);
  }

  /** 받고 그린 양. 시간은 ms다. */
  get stats() {
    const { applied, skipped } = this.#counts;
    const { last, sum, longest } = this.#delay;
    return { ...this.#counts, waiting: this.#waiting.length, delay: { last, average: applied + skipped === 0 ? 0 : sum / (applied + skipped), longest } };
  }

  /** 권한을 잃었거나 새로 받았다. 대기하던 값도 앞선 권한의 것이다. */
  drop() {
    this.#stop();
    this.#waiting = [];
    this.#dropped = 0;
    this.#marks.clear();
    this.#rows.clear();
    this.#arrived = [];
  }

  /** 반영하거나 대기에 넣었으면 true다. 이미 받은 묶음이면 false다. */
  push(changes, id = null) {
    const view = this.#view;
    if (!view.snapshot || view.snapshot.status === "denied") return false;
    if (id !== null) {
      if (this.#seen.has(id)) return false;
      this.#seen.add(id);
      if (this.#seen.size > REMEMBERED) this.#seen.delete(this.#seen.values().next().value);
    }
    this.#counts.received += changes.length;
    const at = performance.now();
    const { limit } = view.options.live;
    // 다시 조회하기로 했으면 그 답에 들어 있을 변경을 따로 쌓지 않는다.
    if (this.#dropped > 0 || this.#waiting.length + changes.length > limit) {
      this.#dropped += this.#waiting.length + changes.length;
      this.#counts.skipped += this.#waiting.length + changes.length;
      this.#waiting = [];
    } else for (const change of changes) this.#waiting.push({ change, at });
    this.#plan();
    if (this.#waiting.length > 0 || this.#dropped > 0) this.render();
    return true;
  }

  /** 그릴 때를 정한다. 뒤에 있는 탭과 잦은 변경은 모아서 그린다. */
  #plan() {
    const view = this.#view;
    const { apply, interval, pace, background } = view.options.live;
    if (apply === "manual" || this.#timer !== null || view.paused || view.snapshot.status === "loading") return;
    if (document.hidden && background === 0) return;
    const wait = document.hidden ? background : apply === "batch" ? interval : this.#drawn + pace - performance.now();
    if (wait <= 0) this.flush();
    else this.#timer = setTimeout(() => this.flush(), wait);
  }

  #onVisible = () => {
    if (document.hidden || this.#view.disposed || this.#view.options.live.apply === "manual" || (this.#waiting.length === 0 && this.#dropped === 0)) return;
    this.flush();
  };

  /** 조회가 끝났다. 기다리던 변경을 이어서 반영한다. */
  resume() {
    if (this.#waiting.length === 0 && this.#dropped === 0) return;
    if (this.#due) this.flush();
    else this.#plan();
  }

  /** 앞서 받은 묶음인지 */
  knows(id) {
    return this.#seen.has(id);
  }

  /** 빠진 변경이 있다. 보던 자리를 지키며 다시 조회한다. */
  async resync() {
    const view = this.#view;
    this.#stop();
    this.#waiting = [];
    this.#dropped = 0;
    this.#counts.resyncs += 1;
    this.#asked = performance.now();
    this.render();
    if (view.options.local) view.source.invalidate();
    await view.refreshQuietly();
    this.#settle();
  }

  flush() {
    clearTimeout(this.#timer);
    this.#timer = null;
    const view = this.#view;
    if (view.disposed || view.paused || view.snapshot.status === "denied") return;
    // 먼저 떠난 조회의 답이 방금 반영한 값을 덮지 않게 한다.
    this.#due = !view.options.local && view.fetching;
    if (this.#due) return;
    if (this.#dropped > 0) {
      this.resync();
      return;
    }
    const waiting = this.#waiting.splice(0);
    if (waiting.length === 0) return;
    const touched = new Set();
    const columns = new Set();
    const added = [];
    const gone = [];
    let moves = false;
    for (const { change } of waiting) {
      const done = this.#apply(change);
      if (!done) {
        this.#counts.skipped += 1;
        continue;
      }
      this.#counts.applied += 1;
      touched.add(change.key);
      for (const column of done.columns) columns.add(column);
      if (done.type === "add") added.push(change.key);
      if (done.type === "remove") gone.push(change.key);
      moves ||= done.type !== "update";
    }
    if (touched.size === 0) {
      this.#measure(waiting);
      this.render();
      return;
    }
    const known = [...touched].filter((key) => !added.includes(key) && !gone.includes(key));
    const inserted = added.filter((key) => view.options.local || view.rows.has(key)).map((key) => ({ key, near: null, place: "first" }));
    const learned = view.formulas?.learn({ patched: known, inserted, removed: gone, source: "server" });
    for (const key of learned?.keys ?? []) touched.add(key);
    for (const column of learned?.columns ?? []) columns.add(column);
    view.totals?.touch();
    if (gone.length > 0) view.compare?.gone(gone);
    view.rows.redraw([...touched, ...(view.formulas?.affected() ?? [])]);
    this.#sweep();
    view.commit();
    this.#counts.draws += 1;
    this.#measure(waiting);
    moves ||= this.#matters(columns);
    view.host[CHART]?.followed?.();
    if (added.length > 0) this.#arrived.push(...added);
    if (!moves) {
      this.render();
      return;
    }
    const again = () => {
      this.#removing = null;
      view.refreshQuietly().then(() => this.#settle());
    };
    clearTimeout(this.#removing);
    const farewell = gone.some((key) => view.rows.has(key)) && view.options.live.highlight.removed ? FAREWELL : 0;
    // 서버에는 변경마다 묻지 않는다. 마지막 변경은 반드시 묻는다.
    const wait = Math.max(farewell, view.options.local ? 0 : this.#asked + ASKING - performance.now());
    const ask = () => {
      this.#asked = performance.now();
      again();
    };
    if (wait > 0) this.#removing = setTimeout(ask, wait);
    else ask();
  }

  #measure(waiting) {
    const now = performance.now();
    this.#drawn = now;
    this.#delay.last = now - waiting[0].at;
    this.#delay.longest = Math.max(this.#delay.longest, this.#delay.last);
    for (const { at } of waiting) this.#delay.sum += now - at;
  }

  /** 끊긴 것이 길어지면 다시 잇는 단추를 보인다. */
  connected(state) {
    clearTimeout(this.#cutTimer);
    this.#cut = false;
    if (state !== "online") this.#cutTimer = setTimeout(() => {
      this.#cut = true;
      this.render();
    }, PATIENCE);
    this.render();
  }

  /** 바뀐 행이 목록에서 옮겨 가거나 빠질 수 있는 열인지 */
  #matters(columns) {
    const { snapshot: { query }, options } = this.#view;
    const { search, filters, condition, sort } = query;
    const used = ruleKeys(condition, new Set([...Object.keys(filters), ...sort.map(({ key }) => key)]));
    if (search.trim() !== "") for (const { key, searchable } of options.columns) if (searchable) used.add(key);
    // 브라우저 처리 표의 집계는 다시 조회하지 않고 센다.
    if (!options.local && options.aggregates) {
      for (const key of Object.keys(options.aggregates.columns)) used.add(key);
      if (options.aggregates.currencyKey) used.add(options.aggregates.currencyKey);
    }
    return [...columns].some((key) => used.has(key));
  }

  /** 하나를 반영한다. 쓸 수 없는 변경이면 null이다. */
  #apply({ type, key, values, version, at, by }) {
    const view = this.#view;
    const { rows, source, options, edits } = view;
    const field = options.editing?.version ?? null;
    const before = rows.rowOf(key) ?? source.rowOf?.(key);
    // 다시 조회해 더 새로운 판을 받았을 수도 있으므로 둘 다 본다.
    const known = [this.#versions.get(key), field ? before?.[field] : undefined];
    if (version !== null && known.some((item) => item !== undefined && isOlder(version, item))) return null;
    if (version !== null) this.#versions.set(key, version);
    if (type === "remove") {
      if (!before && options.local) return null;
      edits?.removed(key);
      edits?.history.forget([key]);
      source.remove?.([key]);
      this.#rows.set(key, { type, until: Infinity });
      return { type, columns: [] };
    }
    const next = { ...view.knownValues(values, key), ...(field && version !== null ? { [field]: version } : {}) };
    delete next[options.rowKey];
    if (!before) {
      if (type === "add") {
        source.insert?.([{ ...next, [options.rowKey]: key }]);
        this.#rows.set(key, { type, until: performance.now() + options.live.duration });
        return { type, columns: Object.keys(next) };
      }
      // 받지 않은 행이 조건에 맞게 됐을 수 있다.
      return options.local ? null : { type, columns: Object.keys(next) };
    }
    const changed = Object.keys(next).filter((name) => name !== field && sign(before[name]) !== sign(next[name]));
    rows.patch(key, next);
    source.patch?.([{ key, values: next }]);
    edits?.changed(key, next);
    const until = performance.now() + options.live.duration;
    const marks = this.#marks.get(key) ?? new Map();
    for (const name of changed) if (view.columnsByKey.has(name)) marks.set(name, { until, before: before[name], row: before, at, by });
    if (marks.size > 0) this.#marks.set(key, marks);
    return { type: "update", columns: changed };
  }

  /** 다시 조회한 뒤 새 행이 보이는지 살핀다. */
  #settle() {
    const view = this.#view;
    if (view.disposed) return;
    for (const [key, { type }] of [...this.#rows]) if (type === "remove") this.#rows.delete(key);
    const area = view.scroll.getBoundingClientRect();
    const seen = (key) => {
      const cell = view.rows.cell(view.rows.locate(key), 0);
      if (!cell) return false;
      const box = cell.getBoundingClientRect();
      return box.bottom > Math.max(area.top + view.head.offsetHeight, 0) && box.top < Math.min(area.bottom, globalThis.innerHeight);
    };
    if (view.options.live.follow && this.#arrived.length > 0 && !view.edits?.isOpen) this.goToNew();
    this.#arrived = this.#arrived.filter((key) => !seen(key));
    this.#sweep();
    this.render();
  }

  /** 가장 최근의 새 행으로 간다. 받지 않은 행이면 새 목록의 처음을 보인다. */
  goToNew() {
    const view = this.#view;
    const key = [...this.#arrived].reverse().find((item) => view.rows.has(item));
    this.#arrived = [];
    this.render();
    if (key === undefined) {
      view.goTo(1);
      return;
    }
    if (!view.scrollToKey(key)) return;
    const mark = this.#rows.get(key);
    if (mark) mark.until = performance.now() + view.options.live.duration;
    this.#sweep();
  }

  render() {
    const { t, snapshot, options, host } = this.#view;
    const waiting = options.live.apply === "now" ? 0 : this.#waiting.length + this.#dropped;
    this.waitButton.hidden = waiting === 0;
    setText(this.waitButton, waiting === 0 ? "" : this.#dropped > 0 ? t("liveFlooded") : t("liveWaiting", { count: waiting }));
    this.cutBar.hidden = !this.#cut || snapshot?.status === "denied";
    setText(this.cutNote, this.#cut ? t("liveCut") : "");
    this.linkButton.hidden = !this.#cut || !host[STREAM];
    setText(this.linkButton, this.linkButton.hidden ? "" : t("liveReconnect"));
    this.newButton.hidden = this.#arrived.length === 0;
    setText(this.newButton, this.#arrived.length === 0 ? "" : t("liveNew", { count: this.#arrived.length }));
    this.element.hidden = snapshot?.status === "denied" || (waiting === 0 && this.#arrived.length === 0);
  }

  // ── 강조 ─────────────────────────────────────────────────────

  /** 그려 둔 행에 강조를 입히고 때가 되면 거둔다. */
  #sweep() {
    clearTimeout(this.#sweeper);
    const now = performance.now();
    let next = Infinity;
    for (const [key, { until }] of [...this.#rows]) {
      if (until <= now) this.#rows.delete(key);
      else next = Math.min(next, until);
    }
    for (const marks of this.#marks.values()) for (const { until } of marks.values()) if (until > now) next = Math.min(next, until);
    for (const [, info] of this.#view.rows.drawn()) this.paint(info);
    if (Number.isFinite(next)) this.#sweeper = setTimeout(() => { if (!this.#view.disposed) this.#sweep(); }, next - now + 20);
  }

  /** 행 하나를 지금 상태로 칠한다. 스크롤해 다시 그린 행에도 부른다. */
  paint({ key, cells, element, names: columns = [] }) {
    const { highlight, animate } = this.#view.options.live;
    const row = this.#rows.get(key);
    const shown = row && highlight[row.type === "add" ? "added" : "removed"] ? row.type : null;
    if (shown && animate && !row.told) {
      row.told = true;
      this.#animate({ element, type: row.type, key });
    }
    if (shown && !(animate && row.type === "add")) element.dataset.live = shown;
    else delete element.dataset.live;
    if (shown === "remove") element.cells[0].dataset.note = this.#view.t("liveRemoved");
    else delete element.cells[0].dataset.note;
    const marks = this.#marks.get(key);
    const now = performance.now();
    cells.forEach((cell, at) => {
      const mark = marks?.get(columns[at]);
      const fresh = Boolean(mark && highlight.cells && mark.until > now);
      if (fresh && animate && !mark.told) {
        mark.told = true;
        this.#animate({ element: cell, type: "update", key });
      }
      cell.classList.toggle("omgr-live", fresh && !animate);
      if (mark) this.#describe(cell, key, columns[at], mark);
    });
  }

  #animate(info) {
    try {
      this.#view.options.live.animate(info);
    } catch (error) {
      this.#view.handlerFailed(error);
    }
  }

  /** 앞의 값, 시각과 바꾼 사람. 가린 열의 값은 적지 않는다. */
  #describe(cell, key, name, { before, row, at, by }) {
    const { t, options, columnsByKey, access } = this.#view;
    const { highlight } = options.live;
    const column = columnsByKey.get(name);
    const parts = [];
    if (highlight.before && !access.masked(key, name)) parts.push(t("editBefore", { value: this.#view.valueText(column, before, row) || t("editBlank") }));
    const time = at === null ? NaN : new Date(at).getTime();
    if (highlight.at && !Number.isNaN(time)) {
      parts.push(t("liveAt", { time: new Intl.DateTimeFormat(options.locale, { timeStyle: "medium", timeZone: options.region?.timeZone ?? undefined }).format(time) }));
    }
    if (highlight.by && typeof by === "string" && by !== "") parts.push(t("liveBy", { name: by }));
    if (parts.length > 0) cell.title = parts.join("\n");
  }
}
