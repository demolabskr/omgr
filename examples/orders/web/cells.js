// 셀 표현, 묶은 머리글, 조건부 서식과 언어 전환을 한 표에서 본다. 모든 자료는 가상이다.
import { createGrid } from "omgr";

const NAMES = ["하늘 노트", "바다 펜", "구름 스탠드", "나무 책꽂이", "이슬 물병", "별빛 가방"];
const PEOPLE = ["김하늘", "이바다", "박구름", "최나무", "정이슬"];
const STATES = ["selling", "low", "stopped"];
const wave = (seed, count, base, size) =>
  Array.from({ length: count }, (_, at) => Math.round(base + size * Math.sin((seed + at * 1.7) * 1.3)));

const rows = Array.from({ length: 80 }, (_, index) => ({
  key: `item-${String(index + 1).padStart(3, "0")}`,
  name: `${NAMES[index % NAMES.length]} ${index + 1}`,
  owner: PEOPLE[index % PEOPLE.length],
  state: STATES[(index * 5) % 7 % 3],
  price: 1200 + ((index * 3700) % 48000),
  stock: index % 13 === 0 ? null : (index * 17) % 120,
  sold: 20 + ((index * 23) % 100),
  change: ((index * 7) % 21) - 10,
  trend: index % 16 === 15 ? [] : wave(index, 8, 50, 30).map((value, at) => (index % 9 === 0 && at === 3 ? null : value)),
  weeks: wave(index, 6, 0, 10),
  results: wave(index, 8, 0, 2).map(Math.sign),
  checked: index % 3 !== 0,
  updated: new Date(Date.UTC(2026, 10, 1 + (index % 28), index % 24, 30)).toISOString(),
  sheet: `상품-${index + 1}.${index % 2 ? "pdf" : "xlsx"}`,
}));

const log = document.querySelector("#log");
const say = (text) => { log.textContent = text; };

const grid = await createGrid(document.querySelector("#products"), {
  label: { ko: "상품 현황", en: "Products" },
  rows,
  pageSize: 30,
  height: "parent",
  columns: [
    { key: "name", title: { ko: "상품", en: "Product" }, cell: { kind: "link", href: ({ key }) => `#${key}` }, hideable: false, movable: false },
    { key: "owner", title: { ko: "담당자", en: "Owner" }, cell: "person", searchable: true },
    {
      key: "state", title: { ko: "상태", en: "State" }, type: "select",
      options: [
        { value: "selling", label: { ko: "판매 중", en: "On sale" } },
        { value: "low", label: { ko: "재고 부족", en: "Low stock" } },
        { value: "stopped", label: { ko: "판매 중지", en: "Stopped" } },
      ],
      cell: { kind: "badge", tones: { selling: "success", low: "warning", stopped: "danger" } },
    },
    { key: "price", title: { ko: "가격", en: "Price" }, type: "number", cell: { kind: "money", currency: "KRW" } },
    { key: "stock", title: { ko: "재고", en: "Stock" }, type: "number", cell: "number" },
    { key: "sold", title: { ko: "목표 달성", en: "Target" }, type: "number", cell: "progress" },
    { key: "change", title: { ko: "증감", en: "Change" }, type: "number", cell: "delta" },
    { key: "trend", title: { ko: "추이", en: "Trend" }, cell: "line" },
    { key: "weeks", title: { ko: "주별", en: "Weekly" }, cell: "bars" },
    { key: "results", title: { ko: "달성 여부", en: "Win/loss" }, cell: "winloss" },
    { key: "checked", title: { ko: "점검", en: "Checked" }, cell: "check" },
    { key: "updated", title: { ko: "고친 때", en: "Updated" }, type: "date", cell: { kind: "datetime", timeZone: "Asia/Seoul" } },
    { key: "sheet", title: { ko: "자료", en: "File" }, cell: { kind: "file", open: ({ value }) => say(`${value} 미리보기를 열었습니다.`) } },
    {
      key: "menu", title: { ko: "작업", en: "Actions" },
      cell: {
        kind: "actions",
        items: ({ row }) => [
          { label: "가격 확인", run: () => say(`${row.name} 가격을 확인합니다.`) },
          { label: "판매 중지", danger: true, disabled: row.state === "stopped", run: () => say(`${row.name} 판매 중지를 골랐습니다.`) },
        ],
      },
    },
  ],
  columnGroups: [
    {
      key: "sales", title: { ko: "판매", en: "Sales" }, representative: "price",
      children: ["price", "stock", { key: "result", title: { ko: "실적", en: "Results" }, representative: "sold", children: ["sold", "change", "trend", "weeks", "results"] }],
    },
  ],
  formats: [
    { id: "low", column: "stock", when: { op: "lt", value: 10 }, style: { tone: "danger", bold: true } },
    { id: "best", column: "price", when: { top: 5 }, style: { tone: "info" } },
    { id: "stock", column: "stock", show: "bar" },
  ],
  settings: { density: ["extraCompact", "compact", "standard", "comfortable", "large"], rowHeight: { min: 24, max: 80 }, theme: ["omgr-light", "omgr-dark", "system", "unstyled"] },
});

document.querySelector("#locale").addEventListener("change", (event) => grid.setLocale(event.target.value));

// 어두운 테마를 고르면 페이지도 함께 어두워진다.
const follow = () => { document.body.dataset.look = document.querySelector("omgr-grid").dataset.omgrTheme; };
grid.on("layout", follow);
follow();
