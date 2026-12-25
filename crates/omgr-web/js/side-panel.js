// 표 옆의 패널. 상세, 열, 조건, 보기와 앱이 만든 내용을 탭으로 바꿔 보인다.

import { isRtl } from "./direction.js";
import { waiting } from "./veil.js";
import { cellText } from "./cell-kinds.js";
import { button, h, isUsable } from "./dom.js";
import { icon } from "./icons.js";

const NARROW = 900;
const LEAST = 240;
const STEP = 24;
const ICONS = { detail: "panel", columns: "settings", conditions: "filter", views: "bookmark", jobs: "jobs" };

export class SidePanel {
  #view;
  #sources;
  #tabs = new Map();
  #detail = null;
  #own = null;
  #width;
  #side;
  #observer;
  current = null;

  /** `sources`는 표가 이미 가진 화면 `{ columns, conditions, views, jobs }`다. 각각 `{ element, show(), hide() }`다. */
  constructor(view, sources) {
    const { panel } = view.options;
    const { t } = view;
    const kept = view.memory.panel ?? {};
    this.#view = view;
    this.#sources = sources;
    this.#width = Number.isFinite(kept.width) ? Math.max(kept.width, LEAST) : panel.width;
    this.#side = ["left", "right"].includes(kept.side) ? kept.side : panel.side;
    for (const { id, title, icon: given } of panel.items) {
      if (Object.hasOwn(sources, id) && !sources[id]) continue;
      const name = title ?? t(`panel.${id}`);
      const tab = button("", () => (this.current === id ? this.close() : this.open(id)), "omgr-panel-tab");
      tab.append(icon(given ?? ICONS[id] ?? "panel", view.options.icons), h("span", { text: name }));
      tab.id = `${view.events.gridId}-tab-${id}`;
      tab.dataset.focus = `tab:${id}`;
      tab.setAttribute("aria-expanded", "false");
      this.#tabs.set(id, { tab, name });
    }
    this.title = h("h2", { className: "omgr-panel-title" });
    this.swap = button("", () => this.#setSide(this.#side === "right" ? "left" : "right"), "omgr-panel-swap");
    this.swap.append(icon("swap", view.options.icons));
    this.swap.setAttribute("aria-label", t("panelSwap"));
    this.swap.title = t("panelSwap");
    this.closeButton = button("×", () => this.close(), "omgr-settings-close");
    this.closeButton.setAttribute("aria-label", t("panelClose"));
    this.body = h("div", { className: "omgr-panel-body", tabindex: "-1", on: { dragstart: (event) => { if (this.holdsRows) view.clipboard.refuseDrag(event); } } });
    this.divider = h("div", {
      className: "omgr-panel-divider", role: "separator", tabindex: "0", "aria-orientation": "vertical", "aria-label": t("panelWidth"), "data-focus": "panelWidth",
      on: { pointerdown: (event) => this.#onPress(event), keydown: (event) => this.#onKey(event), dblclick: () => this.#resize(panel.width) },
    });
    this.box = h("section", { className: "omgr-panel-box", hidden: "" }, this.divider,
      h("div", { className: "omgr-panel-head" }, this.title, this.swap, this.closeButton), this.body);
    this.element = h("aside", { className: "omgr-panel", "aria-label": t("panel") }, this.box,
      h("div", { className: "omgr-panel-tabs" }, ...[...this.#tabs.values()].map(({ tab }) => tab)));
    this.element.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.defaultPrevented || !this.current || !this.box.contains(event.target)) return;
      event.preventDefault();
      this.close();
    });
    this.#observer = new ResizeObserver(() => this.#fit());
    this.#setSide(this.#side, { keep: false });
  }

  attach() {
    this.#observer.disconnect();
    this.#observer.observe(this.#view.host);
    this.#fit();
    const { memory, options } = this.#view;
    const start = this.current ?? (memory.panel && "open" in memory.panel ? memory.panel.open : options.panel.open);
    this.current = null;
    if (start && this.#tabs.has(start)) this.open(start, { keep: false, focus: false });
  }

  dispose() {
    this.#observer.disconnect();
    this.#stop();
  }

  /** 행의 값이 든 탭을 보이고 있는지 */
  get holdsRows() {
    return this.current !== null && !this.#sources[this.current];
  }

  /** 지금 내용을 복사해도 되는지. 앱이 그린 상세는 어느 열의 값인지 알 수 없으므로 막은 셀이 하나라도 있으면 막는다. */
  mayCopy() {
    const { access, snapshot, options, pickedRows } = this.#view;
    if (!access.varies("copy")) return true;
    if (this.current !== "detail") return pickedRows.every((key) => access.allows("copy", { key }));
    // 기본 상세는 막은 값을 고를 수 없게 그린다.
    if (!options.renderDetail || !this.#detail) return true;
    const { key } = this.#detail;
    return [null, ...snapshot.columns].every((column) => access.allows("copy", { key, column }));
  }

  /** 권한이 바뀌었다. 앞선 권한으로 받은 내용과 요청을 버린다. */
  drop() {
    this.#stop();
    if (this.holdsRows) this.body.replaceChildren();
  }

  /** 폭, 좌우와 열린 탭을 옵션의 값으로 돌린다. */
  reset() {
    const { panel } = this.#view.options;
    this.#width = panel.width;
    this.#setSide(panel.side, { keep: false });
    this.#fit();
    if (panel.open && this.#tabs.has(panel.open)) this.open(panel.open, { keep: false, focus: false });
    else this.close();
  }

  has(id) {
    return this.#tabs.has(id);
  }

  /** 쓸 권한이 없는 탭은 숨기고 열려 있으면 닫는다. */
  permit(id, allowed) {
    const item = this.#tabs.get(id);
    if (!item || item.tab.hidden === !allowed) return;
    item.tab.hidden = !allowed;
    if (!allowed && this.current === id) this.close();
  }

  #stop() {
    this.#detail?.controller.abort();
    this.#detail = null;
    this.#own?.abort();
    this.#own = null;
  }

  open(id, { keep = true, focus = true } = {}) {
    if (!this.#tabs.has(id)) return false;
    if (this.current && this.current !== id) this.#leave();
    this.current = id;
    this.box.hidden = false;
    this.element.dataset.open = "";
    for (const [name, { tab }] of this.#tabs) tab.setAttribute("aria-expanded", String(name === id));
    this.title.textContent = this.#tabs.get(id).name;
    this.box.setAttribute("aria-label", this.#tabs.get(id).name);
    const source = this.#sources[id];
    if (source) {
      this.body.replaceChildren(source.element);
      source.show();
    } else this.body.replaceChildren();
    if (keep) this.#remember();
    if (this.#view.snapshot) this.render();
    if (focus) (this.body.querySelector("input, select, button:not(:disabled), a[href]") ?? this.body).focus({ preventScroll: true });
    return true;
  }

  #leave() {
    this.#stop();
    this.#sources[this.current]?.hide();
  }

  close() {
    if (!this.current) return;
    const { tab } = this.#tabs.get(this.current);
    const inside = this.box.contains(this.#view.host.getRootNode().activeElement);
    this.#leave();
    // 닫힌 패널에 행의 값을 남기지 않는다.
    this.body.replaceChildren();
    this.current = null;
    this.box.hidden = true;
    delete this.element.dataset.open;
    for (const item of this.#tabs.values()) item.tab.setAttribute("aria-expanded", "false");
    this.#remember();
    this.#view.commit();
    if (inside && isUsable(tab)) tab.focus();
  }

  #remember() {
    this.#view.memory.panel = { open: this.current, width: this.#width, side: this.#side };
  }

  // ── 내용 ─────────────────────────────────────────────────────

  render() {
    const { snapshot, options } = this.#view;
    this.element.hidden = snapshot.status === "denied";
    if (snapshot.status === "denied") {
      // 이전 권한으로 받은 내용을 남기지 않는다.
      this.#stop();
      if (this.current && !this.#sources[this.current]) this.body.replaceChildren();
      return;
    }
    if (this.current === "detail") this.#renderDetail();
    else if (this.current && !this.#sources[this.current]) this.#renderOwn(options.panel.items.find(({ id }) => id === this.current));
  }

  #renderOwn({ render }) {
    const { all, keys } = this.#view.core.json("state").selection;
    const drawn = JSON.stringify([all, keys]);
    if (this.#own?.drawn === drawn) return;
    this.#own?.abort();
    const controller = new AbortController();
    this.#own = { drawn, abort: () => controller.abort() };
    this.#fill(() => render({ keys: all ? [] : [...keys], all, signal: controller.signal, locale: this.#view.options.locale }), controller.signal);
  }

  #renderDetail() {
    const { key } = this.#view.cells.place;
    const row = key === null ? undefined : this.#view.rows.rowOf(key);
    const { status } = this.#view.snapshot;
    // 다시 조회하는 동안 깜빡이지 않게 앞선 내용을 둔다.
    if (status === "loading" && this.#detail) return;
    if (row && this.#detail?.key === key && this.#detail.row === row) return;
    this.#detail?.controller.abort();
    if (!row) {
      this.#detail = null;
      this.body.replaceChildren(h("p", { className: "omgr-panel-empty", text: this.#view.t("panelPickRow") }));
      return;
    }
    const controller = new AbortController();
    const same = this.#detail?.key === key;
    this.#detail = { key, row, controller };
    const { renderDetail } = this.#view.options;
    if (renderDetail && this.#view.mayOpen(key)) this.#fill(() => renderDetail({ key, row: structuredClone(row) }, { signal: controller.signal }), controller.signal, same);
    else this.body.replaceChildren(this.#plain(row, key));
  }

  /** 볼 수 있는 열의 이름과 값 */
  #plain(row, id) {
    const { cellContext, columns, columnsByKey, snapshot } = this.#view;
    const keys = columns.order.filter((key) => snapshot.columns.includes(key));
    return h("dl", { className: "omgr-panel-values" }, ...keys.flatMap((key) => [
      h("dt", { text: columnsByKey.get(key).title }), h("dd", { className: this.#view.access.allows("copy", { key: id, column: key, row }) ? "" : "omgr-no-copy", text: cellText(columnsByKey.get(key), row[key], row, cellContext) || "–" }),
    ]));
  }

  async #fill(run, signal, same = false) {
    const put = (given) => {
      if (signal.aborted) return;
      this.body.replaceChildren(given instanceof Node ? given : h("div", { text: String(given ?? "") }));
    };
    const failed = (error) => {
      if (signal.aborted) return;
      this.#view.handlerFailed(error);
      this.body.replaceChildren(h("p", { className: "omgr-error", text: this.#view.t("detailFailed") }));
    };
    try {
      const given = run();
      if (typeof given?.then !== "function") {
        put(given);
        return;
      }
      // 앞선 행의 내용을 새 행의 것으로 오해하지 않게 한다.
      if (!same) this.body.replaceChildren(waiting(this.#view.t("status.loading")));
      put(await given);
    } catch (error) {
      failed(error);
    }
  }

  // ── 자리와 폭 ─────────────────────────────────────────────────

  #setSide(side, { keep = true } = {}) {
    this.#side = side;
    this.element.dataset.side = side;
    if (keep) this.#remember();
  }

  get #most() {
    return Math.max(Math.floor(this.#view.host.clientWidth / 2), LEAST);
  }

  #fit() {
    const { clientWidth } = this.#view.host;
    const over = this.#view.options.panel.mode === "over" || clientWidth < NARROW;
    this.element.dataset.mode = over ? "over" : "push";
    this.box.style.width = `${Math.min(this.#width, over ? Math.max(clientWidth - 48, 0) : this.#most)}px`;
    this.divider.setAttribute("aria-valuenow", String(Math.min(this.#width, this.#most)));
    this.divider.setAttribute("aria-valuemin", String(LEAST));
    this.divider.setAttribute("aria-valuemax", String(this.#most));
  }

  #resize(width, { keep = true } = {}) {
    this.#width = Math.min(Math.max(Math.round(width), LEAST), this.#most);
    this.#fit();
    if (keep) this.#remember();
  }

  #onKey(event) {
    const step = { ArrowLeft: 1, ArrowRight: -1 }[event.key] * this.#turn;
    if (Number.isNaN(step)) return;
    event.preventDefault();
    this.#resize(this.#width + step * STEP);
  }

  /** 화면의 왼쪽으로 끌면 넓어지는지(1), 좁아지는지(-1). 패널의 오른쪽은 줄의 끝이다. */
  get #turn() {
    return (this.#side === "right") === isRtl(this.element) ? -1 : 1;
  }

  #onPress(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    const { divider } = this;
    const [width, x] = [this.box.offsetWidth, event.clientX];
    divider.setPointerCapture(event.pointerId);
    const move = ({ clientX }) => this.#resize(width + (x - clientX) * this.#turn, { keep: false });
    const end = () => {
      divider.removeEventListener("pointermove", move);
      divider.removeEventListener("pointerup", end);
      divider.removeEventListener("pointercancel", end);
      this.#remember();
    };
    divider.addEventListener("pointermove", move);
    divider.addEventListener("pointerup", end);
    divider.addEventListener("pointercancel", end);
  }
}
