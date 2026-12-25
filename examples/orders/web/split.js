// 화면 분할과 행 비교. 위는 서버에서 필요한 구간만 받고 아래는 브라우저가 모두 갖는다. 모든 자료는 가상이다.
// 주소의 ?user=park으로 볼 수 없는 열이 있는 사용자를, ?split=both로 처음부터 나눈 화면을 볼 수 있다.
import { createGrid } from "omgr";
import { createApi } from "./api.js";
import { columnGroups, columns, filters } from "./orders.js";

const asked = new URLSearchParams(location.search);
const api = createApi(asked.get("user") ?? "kim");

/** 지금 목록에 없는 주문은 하나씩 다시 받는다. 볼 수 없게 된 주문은 빠진다. */
const loadRows = async ({ keys }, { signal }) => {
  const found = await Promise.all(keys.map((key) => api.loadOrder(key, { signal }).catch((error) => {
    if (signal.aborted) throw error;
    return null;
  })));
  return { rows: found.filter(Boolean).map((answer) => answer.row ?? answer) };
};

window.orders = await createGrid(document.querySelector("#orders"), {
  ...api.grid,
  label: "전체 주문",
  rowKey: "key",
  columns: columns.map((column) => ({ ...column, ...(column.key === "code" ? { pin: "left" } : {}) })),
  columnGroups,
  filters,
  paging: "all",
  height: 560,
  settings: {},
  split: { direction: asked.get("split") ?? "rows" },
  compare: { title: "code", loadRows },
  printing: true,
});

const PRODUCTS = [
  ["걷기 신발", 89000, "KRW", 320, 12, "국내", true], ["달리기 신발", 129000, "KRW", 240, 30, "국내", true], ["산길 신발", 99, "USD", 410, 0, "해외", false],
  ["실내화", 24000, "KRW", 180, 45, "국내", true], ["비신발", 38000, "KRW", 520, 0, "국내", false],
];

window.products = await createGrid(document.querySelector("#products"), {
  label: "제품",
  rowKey: "key",
  rows: PRODUCTS.map(([name, price, currency, weight, stock, origin, ready], at) => ({ key: `item-${at + 1}`, name, price, currency, weight, stock, origin, ready })),
  columns: [
    { key: "name", title: "제품", flex: 1 },
    { key: "price", title: "가격", type: "number", width: 130, cell: { kind: "money", currency: ({ row }) => row.currency } },
    { key: "weight", title: "무게(g)", type: "number", width: 110 },
    { key: "stock", title: "재고", type: "number", width: 100 },
    { key: "origin", title: "배송", width: 100 },
    { key: "ready", title: "바로 출고", cell: "check", width: 110 },
  ],
  settings: {},
  compare: true,
});
window.products.openCompare(["item-1", "item-2", "item-3", "item-5"]);
