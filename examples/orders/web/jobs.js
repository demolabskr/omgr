// 나눠 만들기와 나눠 가져오기, 백그라운드 작업 목록, 전체 작업 내역과 승인. 모든 자료는 가상이며 서버의 작업은 흉내 낸 것이다.
import { createGrid, createJobCenter } from "omgr";
import { createApi } from "./api.js";
import { columns } from "./orders.js";

const user = new URLSearchParams(location.search).get("user") ?? "kim";
const api = createApi(user);

// 책임자의 승인을 흉내 낸다. 처음 물으면 접수하고 10초 뒤에 승인한다. 실제 시스템에서는 서버가 접수 번호로 답한다.
const tickets = new Map();
const approveExport = async ({ ticket }) => {
  const name = ticket ?? String(tickets.size + 1);
  if (!tickets.has(name)) tickets.set(name, Date.now() + 10_000);
  return Date.now() < tickets.get(name) ? { pending: true, ticket: name, by: "가상 책임자", wait: 3 } : { approval: "demo-approved" };
};

const orders = await createGrid(document.querySelector("#orders"), {
  label: "주문",
  ...api.grid,
  columns: columns.map((column) => (column.key === "code" ? { ...column, import: { identifier: true, required: true, aliases: ["주문번호"] } } : column)),
  pageSize: 10,
  storage: { user, menu: "jobs-orders" },
  jobs: { ...api.jobs, notify: { toast: "bottom", browser: true } },
  approveExport,
  importing: { ...api.importing, key: "code", modes: ["upsert", "append", "replace"], chunk: 500 },
  exporting: { fileName: "{title}_{date}", split: { rows: 500 }, basis: "request" },
});

for (const button of document.querySelectorAll("[data-script]")) {
  button.addEventListener("click", async () => {
    await api.pretendJobs([button.dataset.script], 12000);
    orders.refreshJobs();
    center.refresh();
  });
}

// 관리자(kim)는 다른 사용자의 작업까지 보고 멈추거나 먼저 처리한다.
const center = await createJobCenter(document.querySelector("#center"), {
  jobs: api.jobs, grids: [orders], scopes: user === "kim" ? ["mine", "all"] : ["mine"],
});

document.querySelector("#limit").addEventListener("click", async () => {
  await api.limitJobs({ active: 1, overall: 2, dailyRows: 5000 });
  center.refresh();
});
document.querySelector("#approval").addEventListener("click", () => api.requireApproval());

const header = "주문번호,품목,수량";
const file = (name, lines) => new File([`${header}\n${lines.join("\n")}\n`], name, { type: "text/csv" });
const line = (code, quantity = (code % 9) + 1) => `${code},가상 품목 ${code},${quantity}`;

document.querySelector("#many").addEventListener("click", () => {
  orders.openImport([file("주문 3000건.csv", Array.from({ length: 3000 }, (_, at) => line(2001 + at)))]);
});

document.querySelector("#ten").addEventListener("click", () => {
  orders.openImport(Array.from({ length: 10 }, (_, index) => {
    const wrong = [2, 5, 8].includes(index);
    return file(`거래처 ${index + 1}.csv`, Array.from({ length: 20 }, (_, at) => line(6001 + index * 20 + at, wrong && at === 3 ? "많이" : undefined)));
  }));
});

document.querySelector("#cut").addEventListener("click", () => api.failNext({ route: "import", skip: 1, times: 5 }));
