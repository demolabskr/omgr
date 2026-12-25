// 함께 보는 사람. 받은 위치를 셀에 표시하고, 내 위치 가운데 보내기로 한 것만 앱에 넘긴다.

import { button, h, setText } from "./dom.js";
import { icon } from "./icons.js";
import { openMenu } from "./menu.js";

/** 흰 글자를 얹어 4.5:1이 넘는 색 */
const COLORS = ["#b4232a", "#1f5fa8", "#0b7a4b", "#8a4b00", "#6b3fa0", "#00707a", "#a3266f", "#4d5a66"];
const PACE = 200;
/** 한 번에 보내고 그리는 범위의 행 */
const MOST = 1000;
const FACES = 4;
const HEX = /^#[0-9a-f]{6}$/i;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value !== "";
const isTexts = (value) => Array.isArray(value) && value.length <= MOST && value.every(isText);

/** 같은 사람은 언제나 같은 색이다. */
export function colorOf(id) {
  let sum = 0;
  for (const letter of id) sum = (sum * 31 + letter.codePointAt(0)) >>> 0;
  return COLORS[sum % COLORS.length];
}

/** 색 위에 얹을 글자색 */
export function inkOn(color) {
  const [red, green, blue] = [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16) / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.179 ? "#000000" : "#ffffff";
}

/** 받은 접속자에서 보이기로 한 것만 남긴다. */
export function readPeople(people, show) {
  const seen = new Set();
  return (Array.isArray(people) ? people : []).filter((person) => isObject(person) && isText(person.id) && !seen.has(person.id) && seen.add(person.id)).map(({ id, name, image, color, cell, editing, range }) => ({
    id, name: show.includes("name") && isText(name) ? name : null, image: show.includes("image") && isText(image) ? image : null, color: HEX.test(color ?? "") ? color : colorOf(id),
    cell: show.includes("cell") && isObject(cell) && isText(cell.key) && isText(cell.column) ? { key: cell.key, column: cell.column } : null,
    editing: show.includes("editing") && editing === true,
    range: show.includes("range") && isObject(range) && isTexts(range.rows) && isTexts(range.columns) ? { rows: new Set(range.rows), columns: new Set(range.columns) } : null,
  }));
}

export class Crowd {
  #view;
  #people = [];
  #count = null;
  #timer = null;
  #sent = null;
  #last = -Infinity;
  #disposed = false;
  /** 표시한 것이 남아 있을 수 있는지 */
  #marked = false;

  constructor(view) {
    this.#view = view;
    if (!this.option) return;
    this.text = h("span", {});
    this.faces = h("span", { className: "omgr-faces", "aria-hidden": "true" });
    this.button = button("", () => this.#open(), "omgr-button omgr-link omgr-crowd-list");
    this.button.setAttribute("aria-haspopup", "menu");
    this.button.dataset.focus = "crowd";
    this.element = h("div", { className: "omgr-crowd" }, this.faces, this.text, this.button);
  }

  get option() {
    return this.#view.options.presence;
  }

  get people() {
    return this.#people;
  }

  dispose() {
    this.#disposed = true;
    clearTimeout(this.#timer);
  }

  #nameOf({ name }) {
    return name ?? this.#view.t("crowdSomeone");
  }

  /** 달라진 것이 없으면 다시 그리지 않는다. */
  set(given) {
    if (!this.option) return;
    const { show, me } = this.option;
    const people = readPeople(given?.people, show).filter(({ id }) => id !== me);
    const count = Number.isSafeInteger(given?.count) && given.count >= 0 ? given.count : given?.people ? people.length + 1 : null;
    this.#count = show.includes("count") ? count : null;
    this.#people = people;
    this.repaint();
    this.render();
  }

  /** 볼 권한을 잃었다. */
  drop() {
    if (this.#people.length === 0 && this.#count === null) return;
    this.#people = [];
    this.#count = null;
    this.repaint();
    this.render();
  }

  render() {
    if (!this.element) return;
    const { t } = this.#view;
    const { show } = this.option;
    const listed = show.includes("list") && this.#people.length > 0;
    // 사람이 드나들 때마다 표가 밀리지 않게 줄을 늘 둔다.
    const total = this.#count;
    const text = total === null ? "" : total <= 1 ? t("crowdAlone") : t("crowdCount", { count: total });
    this.button.hidden = !listed;
    this.text.hidden = listed;
    setText(this.button, listed ? text || t("crowdList") : "");
    setText(this.text, listed ? "" : text);
    const faces = listed ? this.#people.slice(0, FACES) : [];
    const sign = JSON.stringify([faces.map(({ id, name, image, color }) => [id, name, image, color]), this.#people.length]);
    if (sign === this.faces.dataset.sign) return;
    this.faces.dataset.sign = sign;
    this.faces.replaceChildren(...faces.map((person) => this.#face(person)), ...(this.#people.length > FACES && listed ? [h("span", { className: "omgr-face", text: `+${this.#people.length - FACES}` })] : []));
  }

  #face(person) {
    const { name, image, color } = person;
    const face = h("span", { className: "omgr-face", title: this.#nameOf(person), text: name ? [...name][0] : "?" });
    face.style.setProperty("--omgr-peer", color);
    face.style.setProperty("--omgr-peer-ink", inkOn(color));
    if (image) {
      const picture = h("img", { alt: "", src: image, referrerpolicy: "no-referrer" });
      picture.addEventListener("error", () => picture.remove());
      face.append(picture);
    }
    return face;
  }

  /** 그 사람이 하는 일. 지금 볼 수 없는 자리는 적지 않는다. */
  #doing({ cell, editing }) {
    const { t, columnsByKey, columns } = this.#view;
    if (!cell || !columns.visible.includes(cell.column) || this.#view.access.masked(cell.key, cell.column)) return null;
    return t(editing ? "crowdEditing" : "crowdAt", { column: columnsByKey.get(cell.column).title });
  }

  #open() {
    const { t, options } = this.#view;
    openMenu({
      anchor: this.button, label: t("crowdList"), icons: options.icons ?? {}, className: "omgr-crowd-menu",
      items: this.#people.map((person) => {
        const doing = this.#doing(person);
        return { label: doing ? `${this.#nameOf(person)} · ${doing}` : this.#nameOf(person), disabled: !doing, run: () => this.#goTo(person.id) };
      }),
    });
  }

  /** 부를 때의 자리로 간다. 받지 않은 행이면 옮기지 않고 알린다. */
  #goTo(id) {
    const view = this.#view;
    const person = this.#people.find((other) => other.id === id);
    const at = person?.cell ? view.columns.visible.indexOf(person.cell.column) : -1;
    if (at < 0 || !view.scrollToKey(person.cell.key)) {
      view.say(view.t("crowdFar"));
      return;
    }
    view.cells.focus({ row: view.rows.locate(person.cell.key), column: at });
  }

  // ── 셀의 표시 ─────────────────────────────────────────────────

  repaint() {
    for (const [, info] of this.#view.rows.drawn()) this.paint(info);
    this.#marked = this.#people.length > 0 || this.#view.edits?.locks?.others.length > 0;
  }

  /** 행 하나에 남의 자리와 잠금을 표시한다. 복사와 검색에 섞이지 않게 글자는 넣지 않는다. */
  paint({ key, cells, element, names: visible }) {
    const marked = this.#people.length > 0 || this.#view.edits?.locks?.others.length > 0;
    if (!marked && !this.#marked) return;
    this.#marked = true;
    for (const old of element.querySelectorAll(".omgr-peer, .omgr-lock")) old.remove();
    if (key === undefined || this.#disposed) return;
    const { access } = this.#view;
    for (const person of this.#people) {
      const { cell, range, editing } = person;
      cells.forEach((place, at) => {
        const column = visible[at];
        if (access.masked(key, column)) return;
        const here = cell?.key === key && cell.column === column;
        const within = range?.rows.has(key) && range.columns.has(column);
        if (!here && !within) return;
        const mark = h("span", { className: "omgr-peer", "aria-hidden": "true" });
        mark.dataset.kind = here ? (editing ? "editing" : "cell") : "range";
        if (here) mark.dataset.name = this.#nameOf(person);
        mark.style.setProperty("--omgr-peer", person.color);
        mark.style.setProperty("--omgr-peer-ink", inkOn(person.color));
        place.append(mark);
      });
    }
    this.#paintLocks(key, cells, element, visible);
  }

  #paintLocks(key, cells, element, visible) {
    const { edits, options } = this.#view;
    const locks = edits?.locks;
    element.toggleAttribute("data-locked", false);
    if (!locks || locks.others.length === 0 || edits.isUnsaved(key)) return;
    const mark = (place, by) => {
      const lock = h("span", { className: "omgr-lock", role: "img", "aria-label": locks.text(by), title: locks.text(by) }, icon("lock", options.icons ?? {}));
      place.append(lock);
    };
    const whole = locks.others.find((lock) => lock.cells === null && (lock.rows === null || lock.rows.has(key)));
    if (whole) {
      element.toggleAttribute("data-locked", true);
      // 고르는 칸을 숨긴 표에서는 첫 열에 둔다.
      mark(this.#view.options.checkboxes ? element.cells[0] : cells.find(Boolean), whole.by);
      return;
    }
    cells.forEach((place, at) => {
      const lock = locks.blocker(key, visible[at]);
      if (lock) mark(place, lock.by);
    });
  }

  // ── 내 위치 ───────────────────────────────────────────────────

  /** 내 자리가 바뀌었다. 잦은 이동은 모아서 보낸다. */
  touch() {
    if (!this.option?.send || this.option.share.length === 0 || this.#timer !== null || this.#disposed) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      if (!this.#disposed) this.#send();
    }, Math.max(this.#last + PACE - performance.now(), 0));
  }

  /** 다시 이어졌다. 새 연결은 내 자리를 모른다. */
  resend() {
    this.#sent = null;
    this.touch();
  }

  #send() {
    const { cells, edits, snapshot, connection } = this.#view;
    if (connection !== "online" || !snapshot || snapshot.status === "denied") return;
    const { key, column } = cells.place;
    const spread = cells.snapshot.count > 1 ? cells.spread() : null;
    const state = {
      cell: key && column ? { key, column } : null, editing: edits?.isOpen ?? false,
      range: spread?.keys && spread.keys.length > 0 && spread.keys.length <= MOST ? { rows: [...spread.keys], columns: [...spread.columns] } : null,
    };
    const mine = Object.fromEntries(this.option.share.map((name) => [name, state[name]]));
    const sign = JSON.stringify(mine);
    if (sign === this.#sent) return;
    this.#sent = sign;
    this.#last = performance.now();
    Promise.resolve().then(() => this.option.send(mine)).then((done) => { if (done === false) this.#sent = null; }, (error) => {
      this.#sent = null;
      this.#view.handlerFailed(error);
    });
  }
}
