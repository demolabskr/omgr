// 계산 열, 셀에 적는 식, 수동 계산, 식의 권한과 서버 처리 표의 수식을 서버 없이 본다. 모든 자료는 가상이다.
import { createGrid } from "omgr";

const ITEMS = ["볼펜", "공책", "지우개", "파일첩", "색연필", "가위", "풀", "메모지"];
const WON = { style: "currency", currency: "KRW" };

const quotes = Array.from({ length: 30 }, (_, at) => ({
  id: `q-${String(at + 1).padStart(2, "0")}`,
  name: `가상 ${ITEMS[at % ITEMS.length]}`,
  quantity: 10 + ((at * 7) % 40),
  price: 500 + (at % 8) * 250,
  discount: ((at % 4) * 5) / 100,
  amount: null,
  extra: null,
  formulas: null,
}));
// 저장된 식. 주소가 가리키던 행과 열을 함께 적어 두면 정렬하거나 행을 끼워도 같은 셀을 찾는다.
quotes[0].formulas = { extra: { text: "=SUM(E1:E3)", refs: [{ rows: ["q-01", "q-02", "q-03"], columns: ["amount"] }] } };
quotes[1].formulas = { extra: { text: "=E2/0" } };
quotes[2].formulas = { extra: { text: "=[금액]/SUM([금액]:[금액])" } };

// 견적의 식이 읽을 다른 표. 단가를 고쳐 저장하면 견적도 따라 바뀐다.
const PRICES = ITEMS.map((item, at) => ({ id: `p-${at + 1}`, item: `가상 ${item}`, cost: 300 + at * 150 }));

const message = document.querySelector("#message");
const manual = document.querySelector("#manual");
const hidden = document.querySelector("#hidden");

const columns = [
  { key: "name", title: "품명", width: 160, editable: true, rules: { required: true } },
  { key: "quantity", title: "수량", type: "number", format: {}, width: 90, editable: true, rules: { min: 0 } },
  { key: "price", title: "단가", type: "number", format: WON, width: 110, editable: true, rules: { min: 0 } },
  { key: "discount", title: "할인율", type: "number", format: { style: "percent" }, editor: "percent", width: 90, editable: true, numeric: { decimal: true }, rules: { min: 0, max: 1 } },
  { key: "amount", title: "금액", type: "number", format: WON, width: 120, formula: "=ROUND([수량]*[단가]*(1-[할인율]),0)", numeric: { decimal: true } },
  { key: "extra", title: "메모 계산", type: "number", format: { maximumFractionDigits: 4 }, width: 150, editable: true, formulas: true },
  { key: "margin", title: "남는 금액", type: "number", format: WON, width: 120, formula: "=[금액]-[수량]*SUMIF(원가표![품목],[품명],원가표![원가])" },
];

const costs = await createGrid(document.querySelector("#costs"), {
  label: "원가",
  rowKey: "id",
  rows: PRICES,
  pageSize: 20,
  columns: [
    { key: "item", title: "품목", width: 160 },
    { key: "cost", title: "원가", type: "number", format: WON, width: 120, editable: true, rules: { min: 0 } },
  ],
  editing: { when: "cell" },
  layout: { preset: "list" },
});

const formulas = (mode) => ({ names: { 단가표: { columns: ["price"] } }, grids: { 원가표: costs }, view: () => !hidden.checked, mode });

const grid = await createGrid(document.querySelector("#quote"), {
  label: "견적 계산",
  rowKey: "id",
  rows: quotes,
  pageSize: 20,
  columns,
  formulas: formulas("auto"),
  editing: { when: "manual", rows: { add: true, remove: true, defaults: () => ({ quantity: 1, price: 0, discount: 0 }) } },
  find: true,
  aggregates: { columns: { amount: ["sum"] } },
  toolbar: { items: ["undo", "redo", "|", "recalculate", "addRow", "find", "settings"] },
  layout: { preset: "list", areas: { status: true } },
  statusItems: ["selected", "cells", "stats", "changes"],
});

grid.on("calculate", ({ cells, formulas, elapsed }) => {
  message.textContent = `계산 이벤트: 결과 ${cells.length}개, 옮겨 적은 식 ${formulas.length}개, ${elapsed.toFixed(1)}ms`;
});
manual.addEventListener("change", () => grid.setOptions({ formulas: formulas(manual.checked ? "manual" : "auto") }));
hidden.addEventListener("change", () => grid.refresh());

// 서버를 흉내 낸다. 화면의 둘레까지 미리 받아도 다 받지 못할 만큼 두어, 전체 합계는 모든 행을 아는 서버가 계산해 준다.
const stored = Array.from({ length: 600 }, (_, at) => ({
  id: `r-${String(at + 1).padStart(3, "0")}`, name: `가상 부품 ${at + 1}`, quantity: 1 + (at % 9), price: 1000 + (at % 5) * 100, amount: 0, share: null, formulas: null,
}));
const calculate = () => {
  for (const row of stored) row.amount = row.quantity * row.price;
  const sum = stored.reduce((total, row) => total + row.amount, 0);
  for (const row of stored) row.share = row.amount / sum;
};
calculate();
window.requests = [];

const remote = await createGrid(document.querySelector("#remote"), {
  label: "서버 처리 수식",
  rowKey: "id",
  pageSize: 20,
  height: 360,
  paging: "infinite",
  columns: [
    { key: "name", title: "품명", width: 160 },
    { key: "quantity", title: "수량", type: "number", format: {}, width: 90, editable: true, rules: { min: 0 } },
    { key: "price", title: "단가", type: "number", format: WON, width: 110 },
    { key: "amount", title: "금액", type: "number", format: WON, width: 120, formula: "=[수량]*[단가]" },
    { key: "share", title: "비중", type: "number", format: { style: "percent", maximumFractionDigits: 2 }, width: 100, formula: "=[금액]/SUM([금액]:[금액])" },
  ],
  async loadPage({ page, pageSize }) {
    return { rows: structuredClone(stored.slice((page - 1) * pageSize, page * pageSize)), total: stored.length, page, pageSize, resultId: "parts" };
  },
  editing: {
    when: "cell",
    async save(batch) {
      window.requests.push(batch);
      for (const { key, values } of batch.changes) stored.find(({ id }) => id === key).quantity = values.quantity;
      calculate();
      return { results: batch.changes.map(({ key }) => ({ key, status: "saved", row: structuredClone(stored.find(({ id }) => id === key)) })) };
    },
  },
});

window.grid = grid;
window.costs = costs;
window.remote = remote;
