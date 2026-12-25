// 가린 값의 원문을 잠시 보인다. 원문은 여기에만 두고 행 자료, 복사, 이벤트와 저장소에 넣지 않는다.

import { codeOf } from "./core.js";
import { openDialog } from "./dialog.js";
import { button, h } from "./dom.js";
import { icon } from "./icons.js";

export const REASON_LIMIT = 200;
/** 남은 시간을 고쳐 쓰는 간격(ms) */
const TICK = 1000;

const idOf = (key, column) => JSON.stringify([key, column]);

export class RevealLayer {
  #view;
  /** 셀 → { key, column, value, until, clock } */
  #open = new Map();
  /** 진행 중인 요청 → 아직 받을 셀 */
  #running = new Map();
  /** 화면에 그린 셀과 가린 모습의 내용 */
  #covered = new WeakMap();
  #timer = null;
  #reason = "";
  /** 사유를 묻는 창을 닫는 함수 */
  #cancel = null;

  constructor(view) {
    this.#view = view;
    document.addEventListener("visibilitychange", this.#onHide);
    globalThis.addEventListener("pagehide", this.#onLeave);
  }

  dispose() {
    this.hide();
    document.removeEventListener("visibilitychange", this.#onHide);
    globalThis.removeEventListener("pagehide", this.#onLeave);
  }

  #onHide = () => { if (document.hidden) this.hide(); };

  #onLeave = () => this.hide();

  get #option() {
    return this.#view.options.reveal;
  }

  /** 원문을 보이고 있는 셀이 있는지 */
  get active() {
    return this.#open.size > 0;
  }

  /** 가려져 있고 원문을 청할 수 있는 셀인지 */
  covers(key, column) {
    const { access, snapshot, options, rows } = this.#view;
    if (!options.reveal || !snapshot?.can.reveal || typeof key !== "string" || !snapshot.columns.includes(column)) return false;
    const value = rows.rowOf(key)?.[column];
    if (value === undefined || value === null || value === "") return false;
    return access.masked(key, column) && access.allows("reveal", { key, column });
  }

  isOpen(key, column) {
    return this.#open.has(idOf(key, column));
  }

  /** 눈 단추. 열려 있으면 바로 가린다. */
  toggle(key, column, source = "user") {
    if (this.isOpen(key, column)) this.hide([{ key, column }]);
    else this.ask([{ key, column }], { source }).catch(() => {});
  }

  /** 원문을 청한다. 하나라도 열었으면 true다. */
  async ask(cells, { reason, source = "user" } = {}) {
    const view = this.#view;
    const option = this.#option;
    const wanted = new Map();
    for (const { key, column } of cells) {
      const columns = option?.scope === "row" ? view.options.columns.map((item) => item.key) : [column];
      for (const name of columns) if (this.covers(key, name)) wanted.set(idOf(key, name), { key, column: name });
    }
    const targets = [...wanted.values()];
    if (targets.length === 0) {
      view.audit.record("reveal", "denied", { source, count: 0, targets: cells });
      return false;
    }
    // 이번 요청이 거절되면 앞서 연 원문도 볼 수 없는 것이다.
    this.hide(targets);
    const controller = new AbortController();
    const { signal } = controller;
    this.#running.set(controller, wanted);
    this.#busy(targets, true);
    const record = (result, extra) => view.audit.record("reveal", result, { source, count: targets.length, targets, ...extra });
    let given = "";
    try {
      given = await this.#reasonFor(reason, signal);
      if (given === null || signal.aborted) return false;
      const request = { cells: targets.map((cell) => ({ ...cell })), ...(given ? { reason: given } : {}) };
      if (option.verify) {
        const answer = await option.verify(structuredClone(request), { signal });
        if (signal.aborted) return false;
        if (typeof answer?.proof !== "string" || answer.proof === "") {
          record("denied", { reason: given });
          return false;
        }
        request.proof = answer.proof;
      }
      const answer = await option.load(request, { signal });
      if (signal.aborted) return false;
      const count = this.#put(answer, wanted);
      record(count === 0 ? "denied" : count < targets.length ? "partial" : "done", { count, reason: given });
      if (count === 0) view.say(view.t("revealDenied"));
      return count > 0;
    } catch (error) {
      if (signal.aborted) return false;
      const code = codeOf(error);
      record(code === "ACCESS_DENIED" || code === "SESSION_EXPIRED" ? "denied" : "failed", { code, reason: given ?? "" });
      if (code === "SESSION_EXPIRED") view.loseAccess(code, error?.requestId);
      else {
        // 원문만 볼 수 없는 것이다. 표는 그대로 둔다.
        view.say(code === "REVEAL_REASON_INVALID" ? view.t.error(code) : view.t(code === "ACCESS_DENIED" ? "revealDenied" : "revealFailed"));
        view.report(code, error?.requestId);
      }
      return false;
    } finally {
      this.#running.delete(controller);
      this.#busy(targets, false);
    }
  }

  /** 청한 셀의 글자만 받는다. 연 셀의 수를 돌려준다. */
  #put(answer, wanted) {
    if (!Array.isArray(answer?.values)) throw Object.assign(new Error(), { code: "RESPONSE_INVALID" });
    const limit = this.#option.seconds;
    const seconds = Number.isFinite(answer.seconds) && answer.seconds > 0 ? Math.min(answer.seconds, limit) : limit;
    const [until, clock] = [Date.now() + seconds * 1000, performance.now() + seconds * 1000];
    let count = 0;
    for (const item of answer.values) {
      const id = idOf(item?.key, item?.column);
      const text = typeof item?.value === "string" || Number.isFinite(item?.value) ? String(item.value) : null;
      // 기다리는 사이 권한이 바뀐 셀도 버린다.
      if (!wanted.has(id) || text === null || !this.covers(item.key, item.column)) continue;
      wanted.delete(id);
      this.#open.set(id, { key: item.key, column: item.column, value: text, until, clock });
      this.#repaint(item.key, item.column);
      count += 1;
    }
    this.#wait();
    return count;
  }

  /** 두 시계 가운데 더 지난 쪽을 믿는다. 기기가 잠들었다 깨거나 시각을 고쳐도 오래 남지 않는다. */
  #left({ until, clock }) {
    return Math.min(until - Date.now(), clock - performance.now());
  }

  /** 남은 초가 바뀌거나 가장 먼저 끝나는 셀의 시간이 다 되면 고쳐 쓴다. */
  #wait() {
    clearTimeout(this.#timer);
    this.#timer = null;
    if (!this.active) return;
    const next = Math.min(TICK, ...[...this.#open.values()].map((item) => this.#left(item)));
    this.#timer = setTimeout(() => this.#tick(), Math.max(next, 0));
  }

  #tick() {
    const over = [...this.#open.values()].filter((item) => this.#left(item) <= 0);
    if (over.length > 0) this.hide(over);
    for (const { key, column } of this.#open.values()) this.#repaint(key, column);
    this.#wait();
  }

  /** 다시 가린다. 셀을 적지 않으면 모두 가리고 진행 중인 요청도 끊는다. */
  hide(cells = null) {
    if (cells === null) {
      for (const controller of this.#running.keys()) controller.abort();
      this.#running.clear();
      this.#closeDialog();
    } else {
      // 가린 뒤에 늦게 온 답이 다시 열지 않게 한다.
      for (const [controller, wanted] of this.#running) {
        for (const { key, column } of cells) wanted.delete(idOf(key, column));
        if (wanted.size === 0) controller.abort();
      }
    }
    const ids = cells === null ? [...this.#open.keys()] : cells.map(({ key, column }) => idOf(key, column)).filter((id) => this.#open.has(id));
    if (ids.length === 0) return;
    const closed = ids.map((id) => this.#open.get(id));
    for (const id of ids) this.#open.delete(id);
    if (!this.active) this.#wait();
    for (const { key, column } of closed) this.#repaint(key, column);
    this.#view.audit.record("conceal", "done", { count: closed.length, targets: closed });
  }

  // ── 셀 ───────────────────────────────────────────────────────

  #cellOf(key, column) {
    const { rows, columns } = this.#view;
    const at = columns.visible.indexOf(column);
    const number = rows.locate(key);
    return at < 0 || number < 0 ? null : rows.cell(number, at);
  }

  #repaint(key, column) {
    const cell = this.#cellOf(key, column);
    if (cell) this.paint(cell, key, column);
  }

  #busy(cells, on) {
    for (const { key, column } of cells) this.#cellOf(key, column)?.querySelector(":scope > .omgr-reveal")?.setAttribute("aria-busy", String(on));
  }

  /** 셀에 눈 단추를 두고, 열려 있으면 원문으로 바꿔 보인다. 가린 모습은 떼어 두었다가 되돌린다. */
  paint(cell, key, column) {
    const { t, rows, options } = this.#view;
    const kept = this.#open.get(idOf(key, column));
    // 시간이 지났으면 타이머를 기다리지 않고 가린 모습으로 그린다.
    const item = kept && this.#left(kept) > 0 ? kept : undefined;
    const covered = this.#covered.get(cell);
    const old = cell.querySelector(":scope > .omgr-reveal");
    if (!item && !this.covers(key, column)) {
      if (covered) this.#cover(cell, covered);
      old?.remove();
      return;
    }
    const eye = old ?? button("", () => this.toggle(key, column), "omgr-reveal");
    if (!old) {
      eye.tabIndex = -1;
      eye.dataset.focus = `reveal:${key}:${column}`;
    }
    const left = item ? Math.ceil(this.#left(item) / 1000) : 0;
    const name = item ? t("revealClose", { seconds: left }) : t("revealOpen");
    eye.setAttribute("aria-label", name);
    eye.title = name;
    if (item) eye.dataset.left = String(left);
    else delete eye.dataset.left;
    if (eye.dataset.open !== String(Boolean(item))) {
      eye.dataset.open = String(Boolean(item));
      eye.replaceChildren(icon(item ? "hide" : "show", options.icons));
    }
    if (item && !covered) {
      const text = rows.textOf(cell);
      this.#covered.set(cell, [...cell.childNodes].filter((node) => node !== eye));
      rows.cover(cell, text);
      cell.replaceChildren(h("span", { className: "omgr-original", text: item.value }), eye);
      cell.classList.add("omgr-revealed");
    } else if (!item && covered) this.#cover(cell, covered, eye);
    else if (item) cell.querySelector(":scope > .omgr-original").textContent = item.value;
    if (!eye.isConnected || eye.parentElement !== cell) cell.append(eye);
  }

  #cover(cell, nodes, ...rest) {
    this.#covered.delete(cell);
    this.#view.rows.uncover(cell);
    cell.classList.remove("omgr-revealed");
    cell.replaceChildren(...nodes, ...rest);
  }

  // ── 사유 ─────────────────────────────────────────────────────

  /** 사유. 묻다가 그만두면 null이다. */
  async #reasonFor(given, signal) {
    const mode = this.#option.reason;
    if (mode === "none") return "";
    if (given !== undefined) {
      const text = typeof given === "string" ? given.trim() : "";
      if ((mode === "required" && text === "") || [...text].length > REASON_LIMIT) throw Object.assign(new Error(), { code: "REVEAL_REASON_INVALID" });
      return text;
    }
    return this.#prompt(mode === "required", signal);
  }

  #prompt(required, signal) {
    this.#closeDialog();
    const view = this.#view;
    const { t } = view;
    return new Promise((resolve) => {
      const field = h("input", { className: "omgr-input", type: "text", maxlength: String(REASON_LIMIT), value: this.#reason, "aria-label": t("revealReason"), autocomplete: "off" });
      const error = h("p", { className: "omgr-error", role: "alert" });
      let answer = null;
      const submit = () => {
        const text = field.value.trim();
        if (required && text === "") {
          error.textContent = t("revealReasonNeeded");
          field.focus();
          return;
        }
        this.#reason = text;
        answer = text;
        close();
      };
      field.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        submit();
      });
      const content = h("div", { className: "omgr-reason" },
        h("p", { text: t(required ? "revealReasonHelp" : "revealReasonOptional") }), field, error,
        h("div", { className: "omgr-reason-actions" }, button(t("revealAsk"), submit, "omgr-button omgr-primary"), button(t("viewCancel"), () => close())));
      const { close } = openDialog(view, { label: t("revealTitle"), content, closed: () => {
        if (this.#cancel === close) this.#cancel = null;
        resolve(answer);
      } });
      this.#cancel = close;
      signal.addEventListener("abort", close, { once: true });
      field.focus();
      field.select();
    });
  }

  #closeDialog() {
    this.#cancel?.();
  }
}
