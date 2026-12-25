// 고객을 고르면 계약이, 계약을 고르면 납품 내역이 보인다. 두 창고 사이에서는 행을 옮긴다. 모든 자료는 가상이다.
import { createGrid, linkGrids, transferRows } from "omgr";

const NAMES = ["가온", "나래", "다솜", "라온", "마루", "바다", "사랑", "아람"];
const customers = NAMES.map((name, at) => ({ id: `cu-${at + 1}`, name: `가상 ${name}상사`, area: ["서울", "부산", "대전"][at % 3], contracts: at % 4 }));
const contracts = customers.flatMap(({ id, contracts: count }) => Array.from({ length: count }, (_, at) => ({
  id: `${id}-ct-${at + 1}`, customer: id, title: `${2026 + at}년 정기 납품`, state: at === count - 1 ? "진행" : "종료", amount: (at + 1) * 1200000,
})));
const lines = contracts.flatMap(({ id }, seed) => Array.from({ length: 3 + (seed % 4) }, (_, at) => ({
  id: `${id}-ln-${at + 1}`, contract: id, item: ["볼펜", "공책", "파일첩", "색연필"][(seed + at) % 4], quantity: 10 * (at + 1), delivered: `2026-${String((at % 12) + 1).padStart(2, "0")}-10`,
})));

/** 서버처럼 잠시 뒤에 답한다. 늦게 온 답은 표가 버린다. */
function serve(rows, column) {
  return async ({ filters, search, sort, page, pageSize }, { signal }) => {
    await new Promise((resolve) => setTimeout(resolve, 120));
    signal.throwIfAborted();
    const found = rows.filter((row) => row[column] === filters[column] && (search === "" || Object.values(row).join(" ").includes(search)));
    for (const { key, direction } of [...sort].reverse()) found.sort((one, other) => (one[key] < other[key] ? -1 : one[key] > other[key] ? 1 : 0) * (direction === "asc" ? 1 : -1));
    return { rows: found.slice((page - 1) * pageSize, page * pageSize), total: found.length, page, pageSize, resultId: JSON.stringify([filters, search, sort]) };
  };
}

const won = { style: "currency", currency: "KRW" };
const small = { layout: "simple", height: 260, rowKey: "id" };

const customerGrid = await createGrid(document.querySelector("#customers"), {
  ...small, label: "고객", rows: customers,
  columns: [{ key: "name", title: "고객", flex: 1 }, { key: "area", title: "지역", width: 80 }, { key: "contracts", title: "계약", type: "number", width: 70 }],
});
const contractGrid = await createGrid(document.querySelector("#contracts"), {
  ...small, label: "계약", loadPage: serve(contracts, "customer"),
  parent: { column: "customer", empty: "고객을 고르면 계약이 보입니다." },
  states: { empty: { title: "이 고객과 맺은 계약이 없습니다." } },
  columns: [{ key: "title", title: "계약", flex: 1 }, { key: "state", title: "상태", width: 80, cell: "badge" }, { key: "amount", title: "금액", type: "number", format: won, width: 130 }],
});
const lineGrid = await createGrid(document.querySelector("#lines"), {
  ...small, label: "납품 내역", loadPage: serve(lines, "contract"),
  parent: { column: "contract", empty: "계약을 고르면 납품 내역이 보입니다." },
  columns: [{ key: "item", title: "품목", flex: 1 }, { key: "quantity", title: "수량", type: "number", width: 90 }, { key: "delivered", title: "납품일", type: "date", width: 130 }],
});
linkGrids(customerGrid, contractGrid, { detail: true });
linkGrids(contractGrid, lineGrid, { detail: true });

// ── 두 창고 ────────────────────────────────────────────────────

const stock = (place, from) => Array.from({ length: 30 }, (_, at) => ({ id: `${place}-${at + 1}`, item: `가상 물품 ${String(from + at).padStart(2, "0")}`, quantity: 5 + ((at * 7) % 40) }));
const goods = [{ key: "item", title: "물품", flex: 1, editable: true, rules: { required: true } }, { key: "quantity", title: "수량", type: "number", width: 90, editable: true }];
const store = (label, rows) => ({
  label, rows, rowKey: "id", height: 340, paging: "all", columns: goods, layout: "simple",
  editing: { when: "manual", rows: { add: true, remove: true } },
});
const west = await createGrid(document.querySelector("#west"), store("서쪽 창고", stock("west", 1)));
const east = await createGrid(document.querySelector("#east"), store("동쪽 창고", stock("east", 31)));
const link = { widths: linkGrids(west, east, { widths: true, both: true }), search: null, scroll: null };

for (const name of ["search", "scroll", "widths"]) {
  document.querySelector(`#link-${name}`).addEventListener("change", ({ target }) => {
    link[name]?.unlink();
    link[name] = target.checked ? linkGrids(west, east, { [name]: true, both: true, ...(name === "scroll" ? { key: (key) => key.replace("west", "east"), keyBack: (key) => key.replace("east", "west") } : {}) }) : null;
  });
}

const message = document.querySelector("#message");
const buttons = [...document.querySelectorAll("[data-send]")];
for (const button of buttons) {
  button.addEventListener("click", async () => {
    const [from, to] = button.dataset.send === "east" ? [west, east] : [east, west];
    const { selection } = from.getState();
    if (selection.all || selection.keys.length === 0) {
      message.textContent = "옮길 행을 먼저 골라 주세요.";
      return;
    }
    const { status, done, failed, left } = await transferRows(from, to, selection.keys, { move: true });
    message.textContent = status === "done" ? `${done.length}개를 옮겼습니다.` : `${done.length}개를 옮겼고 ${failed.length + left.length}개는 옮기지 못했습니다.`;
  });
}

Object.assign(window, { customerGrid, contractGrid, lineGrid, west, east });
document.documentElement.dataset.ready = "";
