// 브라우저 처리 표와 서버 처리 표의 가져오기와 내보내기, 나누기, 합계와 프리셋. 모든 자료는 가상이다.
import { createGrid } from "omgr";
import { createApi } from "./api.js";
import { columns } from "./orders.js";

const places = ["창고 1", "창고 2", "선반"].map((value) => ({ value, label: value }));

const stock = await createGrid(document.querySelector("#stock"), {
  label: "재고",
  rowKey: "id",
  rows: [
    { id: "A-001", name: "연필", place: "창고 1", quantity: 900, price: 500, receivedOn: "2026-12-20" },
    { id: "A-002", name: "공책", place: "창고 2", quantity: 80, price: 1800, receivedOn: "2026-12-21" },
    { id: "A-003", name: "자", place: "선반", quantity: 25, price: 900, receivedOn: "2026-12-22" },
  ],
  columns: [
    { key: "id", title: "품목 번호", width: 120, import: { identifier: true, required: true, aliases: ["번호", "No."] } },
    { key: "name", title: "품목", import: { required: true } },
    { key: "place", title: "보관 장소", type: "select", options: places, import: { aliases: ["보관"] } },
    { key: "quantity", title: "수량", type: "number", import: { validate: (value) => (value < 0 ? "수량은 0보다 작을 수 없습니다." : null) } },
    { key: "price", title: "단가", type: "number", format: { style: "currency", currency: "KRW" }, import: { validate: (value) => (value < 0 ? "단가는 0보다 작을 수 없습니다." : null) } },
    { key: "receivedOn", title: "입고일", type: "date" },
  ],
  pageSize: 10,
  importing: { modes: ["upsert", "append", "update", "replace", "compare"] },
  aggregates: { columns: { quantity: ["sum"] } },
  // 장소나 달마다 나누고, 나눈 것마다 합계를 넣는다.
  exporting: { fileName: "{title}_{datetime}", totals: true, keep: { filter: true, formats: true }, split: { choices: ["place", { key: "receivedOn", unit: "month" }] } },
  storage: { user: "guest", menu: "files-stock" },
  presets: true,
});

const user = new URLSearchParams(location.search).get("user") ?? "kim";
const api = createApi(user);
const orders = await createGrid(document.querySelector("#orders"), {
  label: "주문",
  ...api.grid,
  columns: columns.map((column) => (column.key === "code" ? { ...column, import: { identifier: true, required: true, aliases: ["주문번호"] } } : column)),
  pageSize: 10,
  storage: { user, menu: "files-orders" },
  importing: { ...api.importing, key: "code", modes: ["upsert", "append", "update", "compare"] },
  exporting: { split: { choices: ["category", { key: "orderedOn", unit: "month" }] } },
  presets: true,
  // 파일에는 서버가 받은 사용자의 이름을 넣는다.
  watermark: { user, xlsx: { text: "{user} · {date}", server: true } },
  egress: { copy: { max: 1000 }, csv: { reason: "required" } },
});

const grids = { stock, orders };
for (const button of document.querySelectorAll("[data-sample]")) {
  button.addEventListener("click", async () => {
    const { sample, grid } = button.dataset;
    const response = await fetch(`./samples/${sample}`);
    grids[grid].openImport([new File([await response.blob()], sample)]);
  });
}
