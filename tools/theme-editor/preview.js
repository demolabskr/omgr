// 같은 자료의 표를 라이트와 다크로 나란히 그린다. 모든 자료는 가상이다.
import { h } from "/dist/dom.js";
import { createGrid, registerTheme } from "omgr";
import { SIDE_NAMES } from "./catalog.js";
import { SIDES } from "./model.js";

const NAMES = ["하늘 노트", "바다 펜", "구름 스탠드", "나무 책꽂이", "이슬 물병", "별빛 가방", "노을 달력"];
const STATES = [["waiting", "대기", "neutral"], ["ready", "준비", "info"], ["selling", "판매 중", "success"], ["low", "재고 부족", "warning"], ["stopped", "중지", "danger"]];
const rows = Array.from({ length: 21 }, (_, index) => ({
  key: `item-${index + 1}`, name: `${NAMES[index % NAMES.length]} ${index + 1}`, state: STATES[index % STATES.length][0], stock: (index * 17 + 8) % 120, price: 1200 + ((index * 3700) % 48000),
}));
const columns = [
  { key: "name", title: "상품", width: 140, pin: "left", editable: true, rules: { required: true } },
  { key: "state", title: "상태", width: 110, type: "select", options: STATES.map(([value, label]) => ({ value, label })), cell: { kind: "badge", tones: Object.fromEntries(STATES.map(([value, , tone]) => [value, tone])) } },
  { key: "stock", title: "재고", width: 90, type: "number", editable: true, rules: { min: 0, max: 999 } },
  { key: "price", title: "가격", width: 120, type: "number", cell: { kind: "money", currency: "KRW" }, editable: true },
];
const BARE = { layout: { areas: { search: false, toolbar: false, count: false, pager: false } }, settings: false, checkboxes: false };
const STAGES = [
  ["평소, 선택, 편집, 입력 오류. 셀을 두 번 누르면 입력칸이 열립니다.", { rows, pageSize: 7, pageSizes: [7, 14], defaultSort: { key: "stock", direction: "desc" }, editing: { when: "manual", save: async ({ changes }) => ({ results: changes.map(({ key }) => ({ key, status: "saved" })) }) } }],
  ["불러오는 중", { ...BARE, loadRows: () => new Promise(() => {}) }],
  ["불러오지 못함", { ...BARE, loadRows: async () => { throw new Error("미리보기"); } }],
  ["자료 없음", { ...BARE, rows: [] }],
];

export const previewName = (side) => `theme-editor-${side}`;

export class Preview {
  #grids = [];
  #panes = Object.fromEntries(SIDES.map((side) => [side, h("section", { className: "pane", "data-side": side, "aria-label": SIDE_NAMES[side] }, h("h2", { text: SIDE_NAMES[side] }))]));

  paint(configs) {
    for (const side of SIDES) {
      const { name: _, ...definition } = configs[side];
      registerTheme(previewName(side), definition);
    }
  }

  /** 표 둘레도 편집 중인 바탕으로 칠해 표가 놓일 화면처럼 보인다. 상위 화면을 따르는 색이면 칠하지 않는다. */
  setGround(side, background, color) {
    const pane = this.#panes[side];
    pane.style.background = background ?? "";
    pane.style.color = color ?? "";
  }

  setDensity(density) {
    for (const grid of this.#grids) grid.setDensity(density);
  }

  /** 테마를 등록한 뒤에 부른다. */
  async open(root, density) {
    root.append(...Object.values(this.#panes));
    await Promise.all(SIDES.flatMap((side) => STAGES.map(async ([title, options], stage) => {
      const place = h("div");
      this.#panes[side].append(h("div", { className: "stage" }, h("h3", { text: title }), place));
      const grid = await createGrid(place, { label: `${title.split(".")[0]} ${SIDE_NAMES[side]}`, columns, theme: previewName(side), density, ...options });
      this.#grids.push(grid);
      if (stage === 0) await this.#pose(grid);
    })));
  }

  /** 손대지 않아도 선택, 고친 셀과 입력 오류가 보이게 한다. */
  async #pose(grid) {
    while (grid.dataset.status !== "ready") await new Promise((resolve) => setTimeout(resolve, 20));
    const keys = [...grid.querySelectorAll("tbody tr[data-key]")].map((row) => row.dataset.key);
    grid.toggleRow(keys[1]);
    grid.toggleRow(keys[2]);
    // 셀 범위는 키로만 넓힐 수 있다. 처음 연 화면의 초점은 어디에도 두지 않는다.
    grid.focusCell(5, 2);
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true }));
    document.activeElement.blur();
    grid.setCells([{ key: keys[3], column: "stock", value: 88 }, { key: keys[4], column: "stock", value: 1200 }]);
  }
}
