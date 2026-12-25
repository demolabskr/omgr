// 행 묶기와 소계. 위는 브라우저가, 아래는 서버가 묶는다. 모든 자료는 가상이다.
import { createGrid } from "omgr";
import { createApi } from "./api.js";
import { KINDS, REGIONS, sales, SMALL, STATES } from "./sales.js";

const grids = {};
window.grids = grids;
const asked = new URLSearchParams(location.search);
const choose = (list) => list.map((value) => ({ value, label: value }));

const rows = asked.has("small") ? SMALL : sales(Number(asked.get("rows") ?? 1200));
const choices = document.querySelector("#choices");

const money = { style: "currency", currency: "KRW" };
const columns = [
  { key: "region", title: "지역", type: "select", options: choose(REGIONS), width: 170 },
  { key: "kind", title: "분류", type: "select", options: choose(KINDS), width: 110 },
  { key: "state", title: "상태", type: "select", options: STATES, cell: { kind: "badge", tones: { wait: "warning", sent: "info", done: "success" } }, group: { order: ["wait", "sent", "done"] }, width: 110 },
  { key: "ordered", title: "주문일", type: "date", cell: "date", width: 130 },
  { key: "manager", title: "담당", rollup: "distinct", width: 130, searchable: true, editable: true },
  { key: "quantity", title: "수량", type: "number", rollup: "avg", editable: true, width: 120 },
  { key: "amount", title: "금액", type: "number", format: money, rollup: "sum", editable: true, width: 170 },
  { key: "id", title: "번호", width: 120 },
];

async function show() {
  grids.sales?.destroy();
  const { page, by } = Object.fromEntries(new FormData(choices));
  grids.sales = await createGrid(document.querySelector("#sales"), {
    label: "판매", rowKey: "id", rows, columns,
    group: { by: by === "" ? [] : by.split(","), expanded: Number(asked.get("open") ?? 0), subtotal: asked.get("subtotal") ?? "top", fiscalStart: "04-01" },
    ...(page === "all" ? { paging: "all", height: 520 } : { pageSize: 20, pageSizes: [10, 20, 50] }),
    filters: [{ key: "state", label: "상태", options: STATES }],
    editing: { rows: { remove: true, add: true } },
    aggregates: { columns: { quantity: ["avg"], amount: ["sum"] } },
    storage: { user: "example", menu: "groups" },
    views: {},
    exporting: { fileName: "판매" },
  });
}

choices.addEventListener("change", show);

const api = createApi(asked.get("user") ?? "kim");

async function showServed() {
  grids.served = await createGrid(document.querySelector("#served"), {
    ...api.sales(rows.length).grid, label: "서버의 판매", rowKey: "id", pageSize: 20, pageSizes: [20, 50],
    columns: columns.map(({ editable, ...column }) => column),
    filters: [{ key: "state", label: "상태", options: STATES }],
    group: { by: [{ key: "ordered", unit: "quarter" }, "region"], fiscalStart: "04-01" },
  });
}

await Promise.all([show(), showServed()]);
document.documentElement.dataset.ready = "";
