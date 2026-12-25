// 좁은 화면의 카드형 보기. 행과 셀의 요소는 그대로 두고 놓는 법만 바꾸므로 선택, 편집값과 초점이 이어진다.

import { button, h, setText } from "./dom.js";
import { openMenu } from "./menu.js";

export const CARD_MODES = Object.freeze(["auto", "card", "table"]);
/** 카드의 바깥 여백과 줄 하나의 높이(px). 재기 전의 카드 높이를 어림할 때만 쓴다. */
const AROUND = 28;
const LINE = 30;

export class CardLayer {
  #view;
  #roles = new Map();
  #sign = "";
  /** 항목을 모두 펼친 카드의 키 */
  #opened = new Set();
  #bar = null;
  on = false;

  constructor(view) {
    this.#view = view;
    const kept = view.memory.cards;
    this.mode = CARD_MODES.includes(kept) ? kept : view.options.cards.mode;
  }

  /** 지금 너비와 고른 방식으로 정한 모습 */
  get #wanted() {
    const { host, options, panes } = this.#view;
    if (panes?.on) return false;
    if (this.mode !== "auto") return this.mode === "card";
    return host.clientWidth > 0 ? host.clientWidth < options.cards.below : this.on;
  }

  /** 다시 그려야 하는지 */
  get stale() {
    return this.#wanted !== this.on;
  }

  /** 그리기 전에 부른다. 맨 위의 행을 기억한 다음에 모습을 바꾼다. */
  follow() {
    const { host, rows } = this.#view;
    const next = this.#wanted;
    if (next !== this.on) {
      this.on = next;
      rows.relay();
      if (next) this.#unfold();
    }
    host.toggleAttribute("data-cards", next);
    // 받기 전의 자리도 카드만큼 잡아 두어야 받은 뒤에 보던 행이 밀리지 않는다.
    if (next) host.style.setProperty("--omgr-card-size", `${this.estimate}px`);
    else host.style.removeProperty("--omgr-card-size");
  }

  /** 초점이 있는 셀이 접힌 항목이 되면 그 카드를 펼친다. 숨으면 초점을 잃는다. */
  #unfold() {
    const { host, rows } = this.#view;
    const cell = host.ownerDocument.activeElement;
    const key = host.contains(cell) ? cell.closest("tr[data-key]")?.dataset.key : undefined;
    if (key === undefined || !cell.dataset.focus?.startsWith(`cell:${key}:`)) return;
    this.#sort();
    if (this.reach(key, cell.dataset.focus.slice(`cell:${key}:`.length))) for (const [, info] of rows.drawn()) if (info.key === key) this.show(info.element, key);
  }

  set(mode) {
    if (mode === this.mode) return false;
    this.mode = mode;
    this.#view.memory.cards = mode === this.#view.options.cards.mode ? null : mode;
    return true;
  }

  /** 지금 보이는 모습의 반대로 바꾼다. 화면의 너비에 맡긴 것과 같아지면 다시 맡긴다. */
  toggle() {
    const next = this.on ? "table" : "card";
    const { host, options } = this.#view;
    const natural = host.clientWidth < options.cards.below ? "card" : "table";
    return options.cards.mode === "auto" && natural === next ? "auto" : next;
  }

  /** 재지 않은 카드의 높이 */
  get estimate() {
    this.#sort();
    const shown = [...this.#roles.values()].filter((role) => role === "field").length;
    return AROUND + LINE * (shown + 1) + (this.#more > 0 ? LINE : 0);
  }

  get #more() {
    return [...this.#roles.values()].filter((role) => role === "extra").length;
  }

  /** 보이는 열마다 카드에서 맡는 자리를 정한다. */
  #sort() {
    const { columns, options, columnsByKey } = this.#view;
    const { visible } = columns;
    const sign = visible.join("\n");
    if (sign === this.#sign) return;
    this.#sign = sign;
    const { title, badge, fields } = options.cards;
    const head = visible.includes(title) ? title : visible.find((key) => !columnsByKey.get(key).blank) ?? visible[0];
    let left = fields;
    this.#roles = new Map(visible.map((key) => {
      if (key === head) return [key, "title"];
      if (key === badge) return [key, "badge"];
      left -= 1;
      return [key, left >= 0 ? "field" : "extra"];
    }));
    // 하나만 숨기면 단추가 그 항목보다 자리를 더 차지한다.
    if (this.#more === 1) for (const [key, role] of this.#roles) if (role === "extra") this.#roles.set(key, "field");
  }

  /** 셀에 카드에서의 자리와 이름을 적는다. 표로 볼 때는 쓰이지 않는다. */
  mark(cell, column) {
    this.#sort();
    cell.dataset.card = this.#roles.get(column.key) ?? "field";
    cell.dataset.label = column.title;
  }

  /** 다 보이지 않는 항목이 있으면 카드 끝에 펼치는 단추를 둔다. */
  dress(row, key) {
    const count = this.#more;
    if (count === 0 || key === undefined) return;
    const { t } = this.#view;
    const toggle = button(t("cardMore", { count }), () => {
      if (!this.#opened.delete(key)) this.#opened.add(key);
      this.show(row, key);
      this.#view.rows.settleAll();
    }, "omgr-button omgr-link");
    toggle.dataset.focus = `card:${key}`;
    toggle.tabIndex = -1;
    row.append(h("td", { className: "omgr-card-more" }, toggle));
    this.show(row, key);
  }

  /** 그 카드를 펼친 상태에 맞춘다. */
  show(row, key) {
    const open = this.#opened.has(key);
    row.toggleAttribute("data-card-open", open);
    const toggle = row.querySelector(".omgr-card-more > button");
    if (!toggle) return;
    setText(toggle, open ? this.#view.t("cardLess") : this.#view.t("cardMore", { count: this.#more }));
    toggle.setAttribute("aria-expanded", String(open));
  }

  /** 숨은 항목으로 옮겨 갈 때 그 카드를 펼친다. */
  reach(key, name) {
    if (!this.on || this.#roles.get(name) !== "extra" || this.#opened.has(key)) return false;
    this.#opened.add(key);
    return true;
  }

  // ── 정렬 ─────────────────────────────────────────────────────

  /** 카드에는 열의 머리글이 없으므로 정렬을 한 단추에 모은다. */
  head() {
    const { t } = this.#view;
    this.sortButton = button(t("cardSort"), () => this.#openSort(), "omgr-button omgr-card-sort");
    this.sortButton.dataset.focus = "card-sort";
    this.sortButton.setAttribute("aria-haspopup", "menu");
    this.#bar = h("th", { className: "omgr-card-bar", scope: "col" }, this.sortButton);
    return this.#bar;
  }

  renderSort(sort, allowed) {
    if (!this.#bar) return;
    const { t, columnsByKey, columns } = this.#view;
    const named = sort.filter(({ key }) => columns.visible.includes(key)).map(({ key, direction }) => t(`cardSorted.${direction}`, { title: columnsByKey.get(key).title }));
    setText(this.sortButton, named.length > 0 ? named.join(", ") : t("cardSort"));
    this.sortButton.hidden = !allowed || !columns.visible.some((key) => columnsByKey.get(key).sortable);
  }

  #openSort() {
    const view = this.#view;
    const { t, columnsByKey, columns } = view;
    const { sort } = view.snapshot.query;
    const run = (key, direction) => () => view.change("sort", "setSort", [key, direction, false]);
    openMenu({
      anchor: this.sortButton, label: t("cardSort"), icons: view.options.icons ?? {},
      items: columns.visible.filter((key) => columnsByKey.get(key).sortable).flatMap((key) => ["asc", "desc"].map((direction) => ({
        label: t(`cardSorted.${direction}`, { title: columnsByKey.get(key).title }), checked: sort[0]?.key === key && sort[0].direction === direction, run: run(key, direction),
      }))),
    });
  }
}
