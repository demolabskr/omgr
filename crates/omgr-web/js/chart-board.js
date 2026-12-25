// 표 하나에 붙은 차트들. 표는 이 객체 하나만 알고, 자리와 순서, 여닫기와 저장을 여기서 모은다.
// 표를 다시 세워도 이 객체는 남아 새 화면에 다시 붙는다.

import { Chart } from "./chart.js";
import { OmgrError } from "./core.js";
import { h } from "./dom.js";
import { CHART, CHART_PIVOT } from "./link.js";
import { LEAST, MAX_CHARTS, PLACES, SHARE } from "./options-chart.js";

/** 표와 나란히 두기에 좁은 폭(px) */
const NARROW = 720;
/** 나란히 놓은 차트 하나의 가장 좁은 폭과 사이(px). 스타일과 같은 값이다. */
const SLIM = 300;
const GAP = 12;
const BESIDE = Object.freeze(["left", "right"]);

export class ChartBoard {
  #grid;
  #view = null;
  /** 화면에 놓는 차례대로 둔다. */
  #charts = [];
  /** 앱이 만든 차례. 처음 배치로 되돌릴 때 쓴다. */
  #made = [];
  /** 닫은 차트. 도구 막대의 단추가 다시 연다. */
  #closed = new Set();
  #strips = null;
  #observer = new ResizeObserver(() => this.fit());

  constructor(grid) {
    this.#grid = grid;
    this.pivot = grid.localName === "omgr-pivot";
  }

  /** `from`은 복제한 차트다. 사용자가 더한 것이라 보기에 그 사실도 저장한다. */
  add(options, { from = null, id = options?.id ?? null, state = null } = {}) {
    if (this.#charts.length >= MAX_CHARTS) throw new OmgrError("OPTION_INVALID", "grid");
    const used = new Set(this.#charts.map((chart) => chart.id));
    if (id !== null && used.has(id)) throw new OmgrError("OPTION_INVALID", "id");
    const free = Array.from({ length: MAX_CHARTS + 1 }, (_, at) => `chart-${at + 1}`).find((name) => !used.has(name));
    const chart = new Chart(this.#grid, options, this, { id: id ?? free, from });
    this.#charts.push(chart);
    if (!from) this.#made.push(chart);
    this.#grid[CHART] = this;
    this.#view = chart.view;
    chart.start(state);
    this.#view?.chartChanged?.();
    return chart;
  }

  /** 떼어 낸 차트를 잊는다. */
  forget(chart) {
    this.#charts = this.#charts.filter((other) => other !== chart);
    this.#made = this.#made.filter((other) => other !== chart);
    this.#closed.delete(chart);
    if (this.#charts.length > 0) this.layout();
    else {
      this.#observer.disconnect();
      this.stage?.replaceWith(...this.stage.querySelectorAll(":scope > :not(.omgr-chart-strip)"));
      this.stage = null;
      this.#strips = null;
      if (this.#grid[CHART] === this) delete this.#grid[CHART];
    }
    this.#view?.chartChanged?.();
  }

  get list() {
    return [...this.#charts];
  }

  // ── 표가 부르는 것 ─────────────────────────────────────────────

  get isOpen() {
    return this.#charts.some((chart) => chart.isOpen);
  }

  toggle() {
    const open = this.#charts.filter((chart) => chart.isOpen);
    if (open.length > 0) {
      for (const chart of open) chart.close();
      return;
    }
    const again = this.#charts.filter((chart) => this.#closed.has(chart));
    const list = again.length > 0 ? again : this.#charts;
    for (const chart of list) chart.open();
    list[0]?.focusFirst();
  }

  /** 닫은 차트. 다른 차트의 메뉴에서 다시 연다. */
  get closed() {
    return this.#charts.filter((chart) => !chart.isOpen);
  }

  /** 차트를 여닫았다. */
  turned(chart, open) {
    if (open) this.#closed.delete(chart);
    else this.#closed.add(chart);
  }

  #write(list, read) {
    // 하나뿐이면 앞선 버전과 같은 모양으로 적는다.
    if (list.length === 1 && !list[0].from) return read(list[0]);
    return { charts: list.map((chart) => ({ id: chart.id, ...(chart.from ? { from: chart.from } : {}), ...read(chart) })) };
  }

  get state() {
    return this.#write(this.#charts, (chart) => chart.getState());
  }

  get initial() {
    return this.#write(this.#made, (chart) => chart.initial);
  }

  /** 저장한 보기의 배치를 쓴다. 저장한 뒤에 앱이 더한 차트는 처음 구성으로 뒤에 둔다. */
  restore(saved) {
    const list = Array.isArray(saved?.charts) ? saved.charts.filter((item) => typeof item === "object" && item !== null).slice(0, MAX_CHARTS) : [{ ...saved, id: this.#made[0]?.id }];
    const next = [];
    // 보기에 없는 복제본을 먼저 치워 되살릴 자리를 만든다.
    for (const chart of this.list.filter((other) => other.from && !list.some(({ id }) => id === other.id))) chart.drop();
    for (const item of list) {
      let chart = this.#charts.find(({ id }) => id === item.id);
      const origin = this.#made.find(({ id }) => id === item.from);
      if (!chart && origin && typeof item.id === "string" && this.#charts.length < MAX_CHARTS) {
        try {
          chart = origin.copy(item.id);
        } catch {
          continue;
        }
      }
      if (chart && !next.some(([other]) => other === chart)) next.push([chart, item]);
    }
    for (const chart of this.#charts.filter((other) => other.from && !next.some(([found]) => found === other))) chart.drop();
    for (const chart of this.#made) if (!next.some(([found]) => found === chart)) next.push([chart, null]);
    this.#charts = next.map(([chart]) => chart);
    for (const [chart, item] of next) chart.restore(item ?? chart.initial);
    this.#closed.clear();
    this.layout();
  }

  mount(view) {
    this.#view = view;
    for (const chart of this.#charts) chart.mount(view);
    this.layout();
  }

  leave() {
    this.#view = null;
    for (const chart of this.#charts) chart.leave();
  }

  changed() {
    for (const chart of this.#charts) chart.changed();
  }

  followed() {
    for (const chart of this.#charts) chart.followed();
  }

  drop() {
    for (const chart of this.list) chart.drop();
  }

  /** 함께 인쇄할 차트. 열려 있고 그린 것만이다. */
  get printed() {
    return this.#charts.filter((chart) => chart.isOpen && chart.printable);
  }

  // ── 자리 ─────────────────────────────────────────────────────

  /** 그 자리에 보이는 차트. 창이나 전체 화면으로 옮긴 것은 뺀다. */
  #shown(place) {
    return this.#charts.filter((chart) => !chart.own && !chart.staged && chart.isOpen && chart.chart.place === place);
  }

  /** 표의 본문과 차트를 한 상자에 넣고, 자리마다 줄을 하나씩 둔다. */
  layout() {
    const body = this.pivot ? this.#grid[CHART_PIVOT]?.()?.stage : this.#view?.stage;
    if (body && this.#charts.some((chart) => !chart.own)) {
      if (!this.stage?.contains(body)) {
        this.#strips = Object.fromEntries(PLACES.map((place) => [place, h("div", { className: "omgr-chart-strip", "data-place": place })]));
        this.stage = h("div", { className: "omgr-stage" });
        const scroll = this.#view.scroll?.scrollTop;
        body.before(this.stage);
        const { top, left, right, bottom } = this.#strips;
        this.stage.append(top, left, body, right, bottom);
        if (scroll) this.#view.scroll.scrollTop = scroll;
        this.#observer.disconnect();
        this.#observer.observe(this.stage);
      }
      for (const [place, strip] of Object.entries(this.#strips)) {
        const roots = this.#charts.filter((chart) => !chart.own && !chart.staged && chart.chart.place === place).map(({ root }) => root);
        // 이미 그 차례면 옮기지 않는다. 옮기면 초점을 잃는다.
        roots.forEach((root, at) => { if (strip.children[at] !== root) strip.insertBefore(root, strip.children[at] ?? null); });
        strip.hidden = this.#shown(place).length === 0;
      }
    }
    this.fit();
  }

  fit() {
    const { stage } = this;
    if (stage) {
      const wide = stage.clientWidth >= NARROW;
      const count = Object.fromEntries(PLACES.map((place) => [place, this.#shown(place).length]));
      const sides = BESIDE.filter((place) => count[place] > 0);
      const beside = wide && sides.length > 0;
      const across = Math.max(Math.floor((stage.clientWidth + GAP) / (SLIM + GAP)), 1);
      const rows = PLACES.filter((place) => !(beside && BESIDE.includes(place))).reduce((sum, place) => sum + Math.ceil(count[place] / across), 0);
      this.#room = { beside, sides: Math.max(sides.length, 1), rows: Math.max(rows, 1) };
      stage.toggleAttribute("data-beside", beside);
      stage.toggleAttribute("data-holding", Object.values(count).some((many) => many > 0));
      // 낮은 표에서는 차트와 행을 함께 누르지 않고 표 안에서 스크롤한다.
      stage.style.setProperty("--omgr-chart-room", `${Math.max(rows > 0 ? 260 + rows * LEAST : 240, ...(beside ? sides.map((place) => count[place] * 200) : []))}px`);
      for (const place of PLACES) {
        const list = this.#shown(place);
        list.forEach((chart, at) => { chart.divider.hidden = at === list.length - 1; });
      }
    }
    for (const chart of this.#charts) chart.fit();
  }

  #room = { beside: false, sides: 1, rows: 1 };

  isBeside(chart) {
    return this.#room.beside && !chart.own && !chart.staged && BESIDE.includes(chart.chart.place);
  }

  /** 차트의 두께로 쓸 수 있는 가장 큰 값 */
  most(beside) {
    const { sides, rows } = this.#room;
    if (beside) return Math.max(this.stage.clientWidth * 0.7 / sides, LEAST);
    // 높이를 정한 표에서는 차트가 표를 밀어내지 않게 한다.
    return this.#grid.hasAttribute("data-height") ? Math.max(this.stage.clientHeight * 0.65 / rows, LEAST) : 900;
  }

  /** 한 줄에 놓인 차트는 두께가 같다. */
  thicken(chart, size) {
    for (const other of chart.own ? [chart] : this.#shown(chart.chart.place)) other.update({ size }, "user");
  }

  /** 옆 차트와 나눈 몫을 옮긴다. `share`는 앞 차트가 둘의 합에서 차지할 비율이다. */
  divide(chart, share) {
    const list = this.#shown(chart.chart.place);
    const next = list[list.indexOf(chart) + 1];
    if (!next) return;
    const sum = chart.chart.share + next.chart.share;
    const mine = Math.min(Math.max(sum * share, SHARE[0], sum - SHARE[1]), SHARE[1], sum - SHARE[0]);
    const round = (value) => Math.min(Math.max(Math.round(value * 100) / 100, SHARE[0]), SHARE[1]);
    chart.update({ share: round(mine) }, "user");
    next.update({ share: round(sum - mine) }, "user");
  }

  /** 둘이 나눈 몫 가운데 앞 차트의 비율과, 둘의 길이(px) */
  between(chart, upright) {
    const list = this.#shown(chart.chart.place);
    const next = list[list.indexOf(chart) + 1];
    const size = (item) => (upright ? item.root.offsetHeight : item.root.offsetWidth);
    return next && { share: chart.chart.share / (chart.chart.share + next.chart.share), length: size(chart) + size(next) };
  }

  /** 같은 자리에서 앞뒤로 옮길 수 있는지 */
  mayMove(chart, step) {
    if (chart.own || chart.staged) return false;
    const list = this.#shown(chart.chart.place);
    return Boolean(list[list.indexOf(chart) + step]);
  }

  move(chart, step) {
    const list = this.#shown(chart.chart.place);
    const other = list[list.indexOf(chart) + step];
    if (!other) return false;
    const [from, to] = [this.#charts.indexOf(chart), this.#charts.indexOf(other)];
    [this.#charts[from], this.#charts[to]] = [other, chart];
    this.layout();
    this.#view?.chartChanged?.();
    return true;
  }
}
