// 개발 도구를 두 표에 붙인다. 자주 하는 실수를 단추로 일으켜 볼 수 있다. 모든 자료는 가상이다.
import { createGrid, definePlugin } from "omgr";
import { attachDevtools } from "omgr/devtools";

const PLACES = ["가상 1팀", "가상 2팀", "가상 3팀"];
const orders = Array.from({ length: 240 }, (_, at) => ({ id: `or-${at + 1}`, code: `D${2000 + at}`, place: PLACES[at % 3], amount: 12_000 + ((at * 7_310) % 480_000), day: `2026-${String((at % 12) + 1).padStart(2, "0")}-15` }));
const items = orders.slice(0, 40).map(({ id }, at) => ({ id: `it-${at + 1}`, order: id, name: `가상 품목 ${at + 1}`, count: (at % 9) + 1 }));

const trouble = { slow: false, block: false, unstable: false, fail: false };
let answers = 0;

/** 서버를 흉내 낸다. 걸리는 시간도 조금씩 다르다. */
async function loadPage({ search, filters, sort, page, pageSize }, { signal }) {
  await new Promise((resolve) => setTimeout(resolve, 60 + ((answers += 1) % 5) * 30));
  signal.throwIfAborted();
  if (trouble.fail) {
    trouble.fail = false;
    throw Object.assign(new Error(), { code: "SERVER_BUSY" });
  }
  const found = orders.filter(({ code, place }) => code.includes(search) && (!filters.place || place === filters.place));
  for (const { key, direction } of [...sort].reverse()) found.sort((one, other) => (one[key] > other[key] ? 1 : one[key] < other[key] ? -1 : 0) * (direction === "asc" ? 1 : -1));
  return { rows: found.slice((page - 1) * pageSize, page * pageSize), total: found.length, page, pageSize, resultId: trouble.unstable ? `새 결과 ${answers}` : "orders" };
}

const notes = definePlugin({
  id: "sample.notes", version: "1.0.0",
  setup: ({ grid }) => ({ commands: { first: { label: "처음으로", run: () => grid.setPage(1) } }, toolbar: ["first"] }),
});
/** 일부러 실패한다. 표는 이 플러그인 없이 열린다. */
const broken = definePlugin({ id: "sample.broken", version: "1.0.0", setup: () => ({ commands: { "이름 오류": { label: "없음", run() {} } } }) });

const ordersGrid = await createGrid(document.querySelector("#orders"), {
  label: "주문", rowKey: "id", loadPage, pageSize: 10, pageSizes: [10, 30], plugins: [notes, broken],
  // searchMode의 기본값이 "enter"라 효과가 없다. 개발 도구가 경고로 알린다.
  searchDelay: 500,
  columns: [
    { key: "code", title: "주문 번호", width: 130 },
    { key: "place", title: "담당", type: "select", options: PLACES.map((value) => ({ value, label: value })), flex: 1 },
    { key: "amount", title: "금액", type: "number", format: { style: "currency", currency: "KRW" }, width: 140 },
    { key: "day", title: "주문일", type: "date", width: 130 },
  ],
  filters: [{ key: "place", label: "담당", options: PLACES.map((value) => ({ value, label: value })) }],
});
const itemsGrid = await createGrid(document.querySelector("#items"), {
  label: "품목", rowKey: "id", rows: items, height: 260, paging: "all", editing: { when: "manual" }, layout: "simple",
  columns: [{ key: "name", title: "품목", flex: 1, editable: true }, { key: "count", title: "수량", type: "number", width: 100, editable: true }],
});

ordersGrid.on("beforeQuery", ({ kind }) => !(trouble.block && kind === "sort"));
ordersGrid.on("query", () => {
  if (!trouble.slow) return;
  for (const end = performance.now() + 80; performance.now() < end;);
});

const message = document.querySelector("#message");
for (const name of ["slow", "block", "unstable"]) document.querySelector(`#${name}`).addEventListener("click", ({ target }) => {
  trouble[name] = !trouble[name];
  target.setAttribute("aria-pressed", String(trouble[name]));
  ordersGrid.refresh();
});
document.querySelector("#fail").addEventListener("click", () => {
  trouble.fail = true;
  ordersGrid.refresh();
});
document.querySelector("#option").addEventListener("click", async () => {
  try {
    await ordersGrid.setOptions({ pageSize: -1 });
  } catch ({ code, path }) {
    message.textContent = `거절했습니다: ${code} ${path}`;
  }
});

let tools = null;
const attach = () => {
  tools = attachDevtools([ordersGrid, itemsGrid]);
  window.tools = tools;
};
document.querySelector("#attach").addEventListener("click", ({ target }) => {
  if (tools) {
    tools.detach();
    tools = null;
  } else attach();
  target.textContent = tools ? "떼기" : "붙이기";
});
attach();
Object.assign(window, { grid: ordersGrid, itemsGrid });
document.documentElement.dataset.ready = "";
