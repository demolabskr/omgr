// 계층형 표. 위는 브라우저 처리로 세 가지 자료 모양을, 아래는 펼칠 때 서버에서 받는 방식을 보인다.
// 모든 자료는 가상이다.
import { createGrid } from "omgr";
import { createApi } from "./api.js";

/** 화면에 있는 표 */
const grids = {};
window.grids = grids;

const asked = new URLSearchParams(location.search);

/** 이름, 무게(g), 금액, 하위 부품. 하위 부품이 있으면 무게와 금액은 계산한다. */
const PARTS = [
  ["자전거", null, null, [
    ["프레임", null, null, [["앞 삼각", 1200, 180000], ["뒤 삼각", 800, 120000], ["헤드셋", 110, 24000]]],
    ["바퀴", null, null, [
      ["앞바퀴", null, null, [["림", 480, 52000], ["허브", 160, 38000], ["타이어", 320, 29000]]],
      ["뒷바퀴", null, null, [["림", 500, 52000], ["허브", 290, 61000], ["타이어", 320, 29000], ["카세트", 260, 47000]]],
    ]],
    ["구동계", null, null, [["크랭크", 720, 89000], ["체인", 250, 21000], ["앞 변속기", 95, 32000], ["뒤 변속기", 260, 58000]]],
  ]],
  ["어린이 자전거", null, null, [
    ["프레임", 1900, 90000],
    ["바퀴", null, null, [["앞바퀴", 900, 31000], ["뒷바퀴", 1100, 36000]]],
    ["보조 바퀴", 600, 12000],
  ]],
  ["공구 상자", null, null, [["육각 렌치", 210, 9000], ["타이어 주걱", 45, 3500], ["펌프", 380, 22000]]],
  ["안장 가방", 180, 27000],
];

/** 세 가지 모양의 같은 자료 */
function shapes() {
  const flat = [];
  const nest = (list, parent, above) => list.map(([name, weight, price, below], index) => {
    const id = `${parent ?? "p"}-${index + 1}`;
    const path = [...above, name];
    const row = { id, name, weight, price, state: below ? null : weight > 400 ? "order" : "stock" };
    flat.push({ ...row, parentId: parent, path: path.join(" › ") });
    const items = below ? nest(below, id, path) : [];
    return items.length > 0 ? { ...row, items } : row;
  });
  const nested = nest(PARTS, null, []);
  return { flat, nested };
}

const { flat, nested } = shapes();
const FORMS = {
  parent: { rows: flat, tree: { parent: "parentId" } },
  children: { rows: nested, tree: { children: "items" } },
  path: { rows: flat, tree: { path: "path", separator: " › " } },
};

const choices = document.querySelector("#choices");

async function showParts() {
  grids.parts?.destroy();
  const { form, match, sort, select, accordion, icon, lines, trail, stick } = Object.fromEntries(new FormData(choices));
  const { rows, tree } = FORMS[form];
  grids.parts = await createGrid(document.querySelector("#parts"), {
    label: "자전거 부품",
    rowKey: "id",
    rows: structuredClone(rows),
    height: 640,
    tree: {
      ...tree, match, sort, select, accordion: accordion === "on", expanded: 1,
      icon: { folder: "folder", own: ({ count }) => (count ? "📦" : "🔩"), none: null }[icon],
      lines: lines === "on", trail: trail === "on", stick: stick === "on",
      // 계층을 펴서 보일 때는 옮길 자리가 없다.
      move: sort !== "flat",
      // 묶음은 이름만, 부품은 무게와 금액, 재고까지 고친다.
      levelOf: ({ row }) => (row?.weight === null ? 0 : 1),
      levels: [
        { columns: { state: false, work: { cell: { kind: "actions", items: ({ key }) => [{ label: "아래 모두 펼치기", run: () => grids.parts.expandAll({ key }) }] } } } },
        { columns: { work: { cell: { kind: "actions", items: ({ row }) => [{ label: "주문 목록에 담기", run: () => { document.querySelector("#told").textContent = `${row.name}을(를) 담은 것으로 표시했습니다(가상).`; } }] } } } },
      ],
    },
    columns: [
      { key: "name", title: "부품", width: 280, searchable: true, editable: true },
      { key: "weight", title: "무게(g)", type: "number", rollup: "sum", editable: true, width: 120 },
      { key: "price", title: "금액", type: "number", format: { style: "currency", currency: "KRW" }, rollup: "sum", editable: true, width: 140 },
      { key: "state", title: "재고", type: "select", cell: { kind: "badge", tones: { stock: "success", order: "warning" } }, editable: true, width: 120, options: [{ value: "stock", label: "있음" }, { value: "order", label: "주문 필요" }] },
      { key: "work", title: "작업", width: 90, cell: { kind: "actions", items: () => [] } },
      { key: "id", title: "번호", width: 140 },
    ],
    editing: { rows: { remove: true } },
    aggregates: { columns: { weight: ["sum"], price: ["sum"] } },
    exporting: { fileName: "부품" },
  });
}

choices.addEventListener("change", showParts);

const api = createApi(asked.get("user") ?? "kim");
const paging = document.querySelector("#paging");

async function showPlaces() {
  grids.places?.destroy();
  const { page } = Object.fromEntries(new FormData(paging));
  grids.places = await createGrid(document.querySelector("#places"), {
    ...api.places.grid,
    label: "창고 위치",
    rowKey: "key",
    ...(page === "all" ? { paging: "all", height: 480 } : { pageSize: 10, pageSizes: [10, 30] }),
    tree: { ...api.places.tree, page: page === "all" ? "rows" : page, select: "all", childPageSize: 50, expandLimit: Number(asked.get("limit") ?? 300) },
    columns: [
      { key: "name", title: "위치", width: 260, searchable: true },
      { key: "kind", title: "구분", width: 100 },
      { key: "manager", title: "담당", width: 120 },
      { key: "qty", title: "수량", type: "number", rollup: "sum", width: 110 },
    ],
    filters: [{ key: "kind", label: "구분", options: ["창고", "구역", "선반"].map((value) => ({ value, label: value })) }],
  });
}

paging.addEventListener("change", showPlaces);

/** 주문과 품목. 품목은 주문마다 저마다의 표로 펼친다. */
const GOODS = ["공책", "연필", "지우개", "가위", "풀", "자", "색종이", "테이프"];
const orders = Array.from({ length: 12 }, (_, at) => ({ id: `s-${at + 1}`, shop: `가상 문구점 ${at + 1}호`, day: `2026-0${(at % 9) + 1}-15`, count: 4 + ((at * 5) % 13) }));

grids.orders = await createGrid(document.querySelector("#orders"), {
  label: "문구점 주문",
  rowKey: "id",
  rows: orders,
  pageSize: 10,
  columns: [{ key: "shop", title: "문구점", flex: 1 }, { key: "day", title: "주문일", type: "date", width: 140 }, { key: "count", title: "품목 수", type: "number", width: 110 }],
  detailGrid: ({ key, row }) => ({
    label: `${row.shop}의 품목`,
    rowKey: "id",
    rows: Array.from({ length: row.count }, (_, at) => ({ id: `${key}-${at + 1}`, name: GOODS[(at * 3 + row.count) % GOODS.length], qty: ((at * 7) % 9) + 1, price: 500 + ((at * 370) % 2600) })),
    pageSize: 5,
    pageSizes: [5, 10],
    columns: [
      { key: "name", title: "품목", width: 180 }, { key: "qty", title: "수량", type: "number", editable: true, width: 110 },
      { key: "price", title: "단가", type: "number", format: { style: "currency", currency: "KRW" }, width: 130 },
    ],
    editing: {},
  }),
});

await Promise.all([showParts(), showPlaces()]);
