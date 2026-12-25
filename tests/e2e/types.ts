// 공개 타입이 실제 사용법과 맞는지 컴파일로 확인한다. 실행하지 않는다.
import { createGrid, createPivot, createPivotDetail, definePlugin, followSocket, followStream, fromJson, linkGrids, mask, OmgrError, OmgrGrid, setLoadingStyle, showLoading, transferRows, type OmgrPivotElement } from "omgr";

interface Order { key: string; code: string; quantity: number }
declare const orders: Order[];

const grid = await createGrid<Order>(document.body, {
  columns: [
    { key: "code", title: "주문 코드", sortable: true },
    { key: "quantity", title: "수량", align: "end", format: (value, row) => `${value.toFixed(0)} ${row.code}` },
  ],
  loadPage: async (request, { signal }) => {
    signal.throwIfAborted();
    return { rows: orders, total: orders.length, page: request.page, pageSize: request.pageSize, resultId: "1" };
  },
  openDetail: ({ key, state }) => console.log(key, state.page),
});
grid.setSort("quantity", "desc");
grid.setPermissions({ export: false });
grid.addEventListener("omgr-error", (event) => event.detail.code);
// 제목이 없는 <omgr-column>처럼 틀린 자리를 글자로 읽는다.
grid.addEventListener("omgr-error", (event) => event.detail.path?.startsWith("columns[0]"));
grid.on("error", ({ path }) => path?.toUpperCase());
const code: string = new OmgrError("NETWORK_ERROR").code;
console.log(code);

// @ts-expect-error 조회 함수는 필수다.
await createGrid(document.body, { columns: [] });
// @ts-expect-error 정렬 방향은 asc와 desc뿐이다.
grid.setSort("quantity", "up");
grid.setCondition({ all: [{ key: "quantity", op: "gte", value: 3 }, { any: [{ key: "code", op: "contains", value: "1" }] }] });
const stop: () => void = grid.on("beforeDetail", async (event) => event.key !== "잠김");
stop();
grid.on("select", (event) => { const count: number = event.count; console.log(count); });
await new OmgrGrid<Order>({ container: "#orders", columns: [{ key: "code", title: "주문 코드" }], loadRows: fromJson<Order>("/orders.json") }).ready;

await createGrid<Order>(document.body, {
  rows: orders,
  // @ts-expect-error 없는 속성은 열로 쓸 수 없다.
  columns: [{ key: "price", title: "금액" }],
});
await createGrid<Order>(document.body, {
  rows: orders,
  // @ts-expect-error 숫자 열의 값에는 문자열 메서드가 없다.
  columns: [{ key: "quantity", title: "수량", format: (value) => value.trim() }],
});
// @ts-expect-error 복사 확인은 기다릴 수 없다.
grid.on("beforeCopy", async () => false);
grid.on("beforeLayout", async (event) => event.kind !== "hide");
grid.setLocale("en");
await createGrid<Order>(document.body, {
  rows: orders,
  columns: [
    { key: "code", title: { ko: "주문 코드", en: "Order code" }, cell: { kind: "link", href: ({ row }) => `/orders/${row.code}` } },
    { key: "quantity", title: "수량", flex: 1, cell: "number" },
    { key: "menu", title: "작업", cell: { kind: "actions", items: ({ row }) => [{ label: row.code, run: () => {} }] } },
  ],
  columnGroups: [{ key: "order", title: "주문", children: ["code", "quantity"], representative: "code" }],
  formats: [{ id: "many", column: "quantity", when: { op: "gte", value: 10 }, style: { tone: "warning" } }],
});
grid.setTheme("our-dark");
grid.setLocale("ja");
grid.setRegion({ timeZone: "Asia/Seoul", number: "ko-KR", currency: "KRW" });
// @ts-expect-error 시간대는 글자다.
grid.setRegion({ timeZone: 9 });
await createGrid<Order>(document.body, {
  rows: orders,
  paging: "all",
  height: 480,
  columns: [{ key: "code", title: "주문 코드", pin: "left", wrap: false }, { key: "quantity", title: "수량", pin: { side: "right", required: true } }],
  pinnedRows: { top: ["o1"], scope: "page" },
  summaryRows: [{ id: "sum", label: "합계", cells: ({ rows }) => ({ quantity: rows.reduce((sum, row) => sum + row.quantity, 0) }) }],
});
const kept: boolean = grid.pinColumns(["code"], "left") && grid.pinRows(["o1"], null) && grid.scrollToRow(10);
console.log(kept, grid.getState()?.scroll?.row);
// @ts-expect-error 행은 위나 아래에만 고정한다.
grid.pinRows(["o1"], "left");
await createGrid<Order>(document.body, {
  rows: orders,
  columns: [{ key: "code", title: "주문 코드" }],
  height: "fill",
  layout: { preset: "management", title: { ko: "주문", en: "Orders" }, areas: { pager: "top", chips: false } },
  commands: { approve: { label: "승인", icon: "check", enabled: ({ keys }) => keys.length === 1, run: async ({ keys }) => keys } },
  toolbar: { show: "both", items: ["approve", "|", { align: "end", command: "settings" }, { menu: "더 하기", items: ["help"] }] },
  panel: { items: ["detail", { id: "note", title: "메모", render: ({ keys }) => keys.join() }], open: "note" },
  contextMenu: ({ area, defaults }) => (area === "cell" ? [...defaults, "|", "approve"] : defaults),
  storage: { user: "kim", menu: "orders" },
  views: { store: "local", save: { widths: false } },
  interaction: "spreadsheet",
  keys: { "Mod+Shift+C": "copyWithTitles" },
  settings: { keys: ["help"] },
});
const ran: boolean = grid.runCommand("sortAscending", { column: "code" });
await grid.applyView("v1");
console.log(ran, grid.getViews().currentId);
// @ts-expect-error 없는 구성이다.
grid.setLayout("wide");
await createGrid<Order>(document.body, {
  loadPage: async ({ cached }) => (cached ? { unchanged: true } : { rows: orders, total: 1, page: 1, pageSize: 30, resultId: "r1", masked: ["code"], access: { o1: { deny: ["detail"], cells: { quantity: ["copy"] } } } }),
  columns: [{ key: "code", title: "주문 코드", mask: { kind: "custom", keep: { end: 4 } }, permissions: { copy: false } }],
  permissions: { share: false, commands: { export: false } },
  can: ({ action, row }) => action !== "detail" || row?.quantity !== 0,
  reveal: { load: async ({ cells, reason, proof }) => ({ values: cells.map((cell) => ({ ...cell, value: `${reason}${proof}` })), seconds: 10 }), reason: "required" },
  audit: ({ action, result }) => console.log(action, result),
  storage: { user: "kim", menu: "orders" },
  cache: { store: "session", seconds: 60 },
});
const opened: boolean = await grid.reveal([{ key: "o1", column: "code" }], { reason: "확인" });
await grid.recheckAccess();
console.log(opened, await mask("phone", "010-0000-0000"));
// @ts-expect-error 없는 규칙이다.
await mask("secret", "값");
const edited = await createGrid<Order>(document.body, {
  loadPage: async () => ({ rows: orders, total: 1, page: 1, pageSize: 30, resultId: "r1", aggregates: { quantity: { count: 1, sum: 2, avg: 2, min: 2, max: 2 } } }),
  columns: [
    { key: "code", title: "주문 코드", editable: (row) => row.quantity > 0, rules: { required: true, pattern: /\d{4}/, unique: true, messages: { pattern: "숫자 네 자리" } } },
    { key: "quantity", title: "수량", type: "number", editable: true, editor: { kind: "number", step: 1 }, rules: { min: 1, max: 999, validate: (value) => (value === 13 ? "쓸 수 없습니다" : null) } },
  ],
  editing: {
    when: "row", version: "version", rows: { add: true, remove: true, defaults: () => ({ quantity: 1 }) },
    save: async ({ requestId, changes }) => ({ results: changes.map(({ key }) => ({ key, status: "saved", newKey: requestId })) }),
    check: async ({ column, value }) => (column === "code" && value === "0001" ? "이미 있습니다" : null),
    validate: (row) => (row.quantity > 10 ? { quantity: "많습니다" } : null),
  },
  aggregates: { columns: { quantity: ["sum", "avg"] }, scopes: ["result", "selected"] },
  aggregate: async ({ keys }) => ({ quantity: { count: keys?.length ?? 0, sum: 0, avg: null, min: null, max: null } }),
  live: { apply: "manual", highlight: { before: true }, animate: ({ element, type }) => element.classList.add(type) },
  statusItems: ["stats", "changes"],
  auditValues: true,
});
edited.on("beforeSave", ({ changes }) => changes.length < 100);
edited.on("save", ({ saved, failed }) => console.log(saved.length, failed.length));
edited.on("conflict", ({ columns, removed }) => console.log(columns, removed));
const accepted: number = edited.setCells([{ key: "o1", column: "quantity", value: 3 }]).accepted;
const fresh: string | null = edited.addRow({ code: "0002" }, { place: "last" });
const applied: boolean = edited.applyChanges([{ type: "update", key: "o1", values: { quantity: 4 }, version: 2 }], { id: "m1" });
console.log(accepted, fresh, applied, await edited.saveChanges(), edited.getChanges()[0]?.state);
edited.setConnection("offline");
// @ts-expect-error 없는 저장 시점이다.
await createGrid(document.body, { rows: [], columns: [], editing: { when: "later" } });
// @ts-expect-error 없는 편집기다.
await createGrid(document.body, { rows: [], columns: [{ key: "a", title: "a", editor: "slider" }] });
await createGrid<Order>(document.body, {
  rows: orders, editing: true,
  columns: [{ key: "quantity", title: "수량", editable: true, editor: { kind: "custom", open: ({ value, element, commit }) => { element.append(value.toFixed()); return { value: () => value, close: commit }; } } }],
});
const jobs = await createGrid<Order>(document.body, {
  loadPage: async () => ({ rows: orders, total: 1, page: 1, pageSize: 30, resultId: "r1" }),
  columns: [{ key: "code", title: "주문 코드" }],
  jobs: {
    list: async ({ cursor, limit }) => ({ jobs: [{ jobId: "j1", status: "running", progress: 0.5, total: limit }], next: cursor ?? null }),
    cancel: async ({ jobId, requestKey }) => ({ jobId, title: requestKey, status: "cancelling" }),
    statuses: { review: { title: "검토하는 중", as: "running" } },
  },
  exporting: { split: { rows: 1000, into: "sheets" }, basis: "run", run: { direct: 100 } },
  importing: { chunk: 100, across: ["files", "rows"], apply: async ({ rows, part }) => ({ applied: part?.atomic ? 0 : rows.length }) },
});
jobs.openJobs();
await jobs.refreshJobs();
jobs.on("job", ({ jobId, status }) => console.log(jobId, status));
// @ts-expect-error 없는 상태로는 옮길 수 없다.
await createGrid(document.body, { rows: [], columns: [], jobs: { list: async () => ({ jobs: [] }), statuses: { a: { title: "a", as: "unknown" } } } });
const goods = await createGrid<Order>(document.body, {
  rows: orders, rowKey: "code",
  columns: [{ key: "code", title: "주문 코드" }, { key: "quantity", title: "수량", type: "number", rollup: { kind: (values, { row }) => values.length + row.quantity, scope: "leaves", own: true } }],
  tree: { path: "code", expanded: 2, select: "shown", sort: [{ key: "code", direction: "asc" }], icon: ({ open, count }) => (count ? (open ? "-" : "+") : null) },
});
goods.on("expand", ({ key, open }) => console.log(key, open));
const grown: boolean = await goods.expandAll({ depth: 2, key: "1" });
console.log(grown, goods.treeState()?.except.length);
await createGrid<Order>(document.body, {
  columns: [{ key: "code", title: "주문 코드" }],
  loadPage: async ({ tree }) => ({ rows: orders, nodes: [{ children: tree?.depth ?? 0 }], total: 1, matched: 3, page: 1, pageSize: 30, resultId: "r1" }),
  tree: {
    select: "all",
    loadChildren: async ({ parentKey, offset, limit }) => ({ rows: orders.slice(offset, offset + limit), nodes: [{ parent: parentKey }], total: 1 }),
    loadLeaves: async ({ parentKeys, keys }) => ({ leaves: (keys ?? parentKeys ?? []).map((key) => ({ key, parents: [] })) }),
  },
});
// @ts-expect-error 없는 정렬 방식이다.
await createGrid(document.body, { rows: [], columns: [], tree: { parent: "up", sort: "random" } });
const sheet = await createGrid<Order>(document.body, {
  rows: orders, rowKey: "code",
  columns: [{ key: "quantity", title: "수량", type: "number", editable: true, duplicate: false }],
  editing: { paste: { max: 500 }, undo: { limit: 20, saved: false }, fill: { rule: ({ values, count, direction }) => (direction === "down" ? Array.from({ length: count }, () => values[0]) : null) } },
  find: { regex: false, scopes: ["selection", "all"], max: 100 },
  findCells: async ({ find, limit }) => ({ total: 1, matches: orders.slice(0, limit).map((row, index) => ({ key: row.code, column: "code", index, row })).filter(({ row }) => row.code.includes(find.text)) }),
  toolbar: { items: ["undo", "redo", "find", "addRowLast"] },
});
sheet.on("beforeBatch", ({ action, count }) => action !== "clear" || count < 10);
sheet.on("batch", ({ cells, keys }) => console.log(cells[0]?.before, keys.length));
const added: string[] | null = sheet.addRows([{ quantity: 1 }], { near: { key: "a", side: "below" } });
const pasted: number = await sheet.paste("1\t2") + await sheet.fillCells("down");
const nextUndo: "paste" | null = sheet.getHistory().undo === "paste" ? "paste" : null;
console.log(added, pasted, nextUndo, sheet.undo(), sheet.redo(), sheet.duplicateRows(["a"]));
sheet.openFind({ text: "a", replace: true });
sheet.closeFind();
// @ts-expect-error 없는 방향이다.
await sheet.fillCells("left");
// @ts-expect-error 없는 범위다.
await createGrid(document.body, { rows: [], columns: [], find: { scopes: ["everywhere"] } });
const priced = await createGrid<Order>(document.body, {
  rows: orders, rowKey: "code",
  columns: [
    { key: "quantity", title: "수량", type: "number", editable: true, formulas: ({ row, key }) => row.code === key, numeric: { decimal: true, digits: 2, rounding: "halfEven" } },
    { key: "code", title: "두 배", formula: "=[수량]*2" },
  ],
  editing: true,
  formulas: { store: "source", extras: ["refs", "version"], mode: "manual", names: { all: { columns: ["quantity"] } }, limits: { cells: 10, totalTime: 100 }, errors: { "#STOCK!": { title: { ko: "재고 없음", en: "No stock" } } }, view: false },
});
priced.on("calculate", ({ cells, formulas, elapsed }) => console.log(cells[0]?.error, formulas[0]?.refs.length, elapsed));
console.log(priced.getFormula("a", "quantity"), priced.setFormula("a", "quantity", "=1+1"), priced.recalculate(), priced.setCells([{ key: "a", column: "quantity", formula: "=1" }, { key: "b", column: "quantity", value: 1 }]).accepted);
// @ts-expect-error 없는 저장 방식이다.
await createGrid(document.body, { rows: [], columns: [], formulas: { store: "none" } });
const star = definePlugin<{ max: number }>({
  id: "sample.star", version: "1.0.0", omgr: "^0.22.0", requires: { base: "*" },
  setup: async ({ grid, settings, signal, on }) => {
    on("select", ({ count }) => console.log(count, signal.aborted));
    return { cells: { star: { mount: (element, { value, options }) => { element.textContent = `${value}/${options?.max ?? settings.max}`; } } }, commands: { go: { label: "가기", run: () => grid.refresh() } }, toolbar: ["go"], filters: { good: { label: "좋음", options: [], test: (row, value) => row.n > Number(value) } } };
  },
});
const parentGrid = await createGrid<Order>(document.body, {
  rows: orders, rowKey: "code", plugins: [[star, { max: 5 }], { plugin: star, enabled: false }],
  columns: [{ key: "quantity", title: "수량", type: "number", cell: { kind: "sample.star/star", max: 3 }, compare: (one, other) => one - other, editor: "sample.star/step" }],
  filters: [{ key: "big", label: "큰 것", options: [{ value: "10", label: "10 이상" }], test: (row, value) => row.quantity >= Number(value) }],
});
const childGrid = await createGrid(document.body, { parent: { column: "order", many: true, empty: { ko: "고르세요", en: "Choose" } }, columns: [], rows: [] });
const link = linkGrids(parentGrid, childGrid, { detail: "select", widths: { a: "b" }, events: ["select", "error"], both: true, key: (key) => key, keyBack: (key) => key });
link.unlink();
childGrid.on("linked", ({ from, event }) => console.log(from.getState(), event.name));
parentGrid.on("scroll", ({ key }) => childGrid.scrollToKey(key));
const moving = await transferRows(parentGrid, childGrid, ["a"], { move: true, map: (row) => ({ ...row, order: "1" }) });
console.log(moving.status === "partial" ? (await moving.retry()).left[0]?.code : moving.done[0]?.to, childGrid.setParent(["a"]), parentGrid.getRow("a")?.code);
await parentGrid.setOptions<Order>({ density: "compact", rows: orders });
const using: boolean = await parentGrid.use(star, { max: 1 });
console.log(using, parentGrid.getPlugins()[0]?.status === "failed", await parentGrid.configurePlugin("sample.star", { max: 2 }));
// @ts-expect-error 플러그인은 use와 disablePlugin으로 바꾼다.
await parentGrid.setOptions({ plugins: [] });
// @ts-expect-error 실행 전 확인은 전하지 않는다.
linkGrids(parentGrid, childGrid, { events: ["beforeSelect"] });

const gathered = await createGrid<Order>(document.body, {
  rows: orders, rowKey: "code",
  columns: [{ key: "code", title: "주문 코드", group: { order: ["a"] } }, { key: "quantity", title: "수량", type: "number", rollup: "median", group: { steps: { size: 10 } } }],
  group: { by: ["code", { key: "quantity", steps: "auto", direction: "desc" }], subtotal: "both", expanded: 1, fiscalStart: "04-01" },
});
gathered.setGroup(["code"], { subtotal: "none" });
gathered.on("group", ({ source, by, subtotal }) => console.log(source, by[0]?.unit, subtotal));
// @ts-expect-error 없는 집계다.
await createGrid<Order>(document.body, { rows: orders, rowKey: "code", columns: [{ key: "quantity", title: "수량", rollup: "mode" }], group: true });
await createGrid<Order>(document.body, {
  columns: [{ key: "code", title: "주문 코드" }], group: ["code"],
  loadPage: async ({ tree }) => ({ rows: orders, nodes: [{ group: { key: "k", level: 0, token: tree?.group?.by[0]?.key ?? null } }], above: [], total: 1, matched: 3, page: 1, pageSize: 30, resultId: "r1" }),
});

const crossed = await createPivot<Order>(document.body, {
  rows: orders, rowKey: "code", fields: [{ key: "code", title: "주문 코드", pivot: { areas: ["rows", "filters"] } }, { key: "quantity", title: "수량", type: "number" }],
  pivot: { rows: ["code"], values: [{ key: "quantity", kind: "avg" }, { key: "calc:c1" }], calculated: [{ id: "c1", title: "두 배", expr: "[quantity:sum] * 2" }], filters: [{ key: "quantity", from: 1 }] },
  detail: { open: "page", href: ({ spot, state }) => `/detail?${JSON.stringify({ spot, state })}` }, panel: "open",
});
crossed.on("detail", ({ row, value }) => console.log(row[0]?.text, value.text));
await crossed.setState(crossed.getState());
(await createPivotDetail<Order>(document.body, { rows: orders, fields: [{ key: "code", title: "주문 코드" }] }, { state: crossed.getState(), spot: { row: ["a"], column: [] } })).destroy();
await createPivot(document.body, { fields: [], loadPivot: async ({ plan }) => ({ rows: [], columns: [], cells: [], total: plan.values.length }) });
// @ts-expect-error 없는 영역이다.
await createPivot(document.body, { fields: [{ key: "a", title: "가", pivot: { areas: ["cells"] } }], rows: [] });

// 묶기, 피벗, 다른 표의 참조와 자료 공급
const costs = await createGrid(document.body, { rows: [{ item: "가", cost: 1 }], columns: [{ key: "item", title: "품목" }, { key: "cost", title: "원가", type: "number" }] });
const grouped = await createGrid(document.body, {
  rows: [{ id: "a", day: "2026-01-02", amount: 3 }], rowKey: "id", checkboxes: false,
  columns: [{ key: "day", title: "날짜", type: "date", group: { unit: "quarter" } }, { key: "amount", title: "금액", type: "number", rollup: { kind: (values) => values.length } }],
  group: { by: [{ key: "day", unit: "fiscal" }, { key: "amount", steps: { size: 10 } }], subtotal: "both", expanded: 1, fiscalStart: "04-01" },
  aggregates: { columns: { amount: ["sum"] }, scopes: ["all", "loaded"] },
  formulas: { grids: { 원가표: () => costs } },
});
const regrouped: boolean = grouped.setGroup(["day"], { subtotal: "none" });
// @ts-expect-error 없는 단위
grouped.setGroup([{ key: "day", unit: "decade" }]);
const pivot: OmgrPivotElement = await createPivot(document.body, {
  fields: [{ key: "region", title: "지역" }, { key: "amount", title: "금액", type: "number" }], rows: [{ region: "가", amount: 1 }],
  pivot: { rows: ["region"], values: [{ key: "amount", kind: "sum" }, { key: null }] }, detail: "below",
});
pivot.on("change", ({ state }) => void pivot.setState(state));
const quit: () => void = followSocket(grid, "wss://example.test/live");
const wire = followSocket(grid, "wss://example.test/live", { resume: true, retry: { first: 500 }, silence: 30_000 });
const known: "connecting" | "online" | "waiting" | "stopped" = wire.state;
followStream(grid, ({ position, ready, message, lost }) => { ready(); message({ position, changes: [] }); return () => lost(); });
// @ts-expect-error 재시도의 이름이 다르다
followSocket(grid, "wss://example.test/live", { retry: { most: 1 } });
grid.setLocks([{ id: "k", key: "1", by: { name: "가상" } }]);
grid.setPresence({ count: 2, people: [{ id: "u", cell: { key: "1", column: "code" } }] });
const delay: number | undefined = grid.getLive()?.delay.longest;
await createGrid(document.body, {
  rows: [{ code: "1" }], rowKey: "code",
  columns: [{ key: "code", title: "코드" }],
  presence: { me: "u", share: ["cell"], send: ({ cell }) => wire.send({ cell }) }, live: { pace: 50, background: 0, limit: 100 },
  editing: { save: async ({ locks }) => ({ results: [], locks }), lock: { scope: ({ key }) => key, acquire: async ({ targets }) => ({ locks: targets.map((target) => ({ id: "k", ...target })) }), renew: async () => ({ locks: [] }), release: () => {} } },
});
export { quit, regrouped };

// 차트
import { createChart, type ChartState } from "../../dist/charts.js";
const engine = { init: () => null };
const chart = createChart(grouped, { engine, place: "left", x: { key: "day", unit: "month" }, series: "amount", values: [{ key: "amount", kind: "sum" }], palette: ["#112233"], refresh: 5000 });
const drawn: ChartState = chart.getState();
chart.on("select", ({ items }) => void chart.select(items.map(({ x }) => ({ x }))));
createChart(pivot, { engine, place: document.body, type: "donut", measure: 1 });
// @ts-expect-error 없는 종류
chart.update({ ...drawn, type: "radar" });

// 개발 도구
import { attachDevtools, checkOptions, explainError, type DevtoolsEntry } from "../../dist/devtools.js";
const tools = attachDevtools([grid, grouped], { mode: "production", panel: document.body, limit: 100, locale: "en" });
const entries: DevtoolsEntry[] = tools.log();
for (const entry of entries) if (entry.kind === "event") console.log(entry.outcome === "blocked", entry.handlers);
console.log(tools.snapshot(grid).rows?.drawn, tools.export({ save: false }).log.length, checkOptions({ pagesize: 3 }, { locale: "en" })[0]?.text, explainError(new Error()).code);
tools.detach();
// @ts-expect-error 없는 방식
attachDevtools(grid, { mode: "test" });

setLoadingStyle({ spinner: "dots", dimColor: "#0f1e2d", dimOpacity: 0.2 });
showLoading({ target: document.body, text: "불러오는 중", spinner: () => document.createElement("b") })();
// @ts-expect-error 없는 스피너
setLoadingStyle({ spinner: "wheel" });

// 계층 이동, 단계별 설정, 상세 그리드, 분할과 비교
const branches = await createGrid(document.body, {
  rows: [{ id: "a", up: null as string | null, price: 1 }], rowKey: "id",
  columns: [{ key: "id", title: "번호" }, { key: "price", title: "가격", type: "number" }],
  tree: {
    parent: "up", lines: true, icon: "folder", trail: true, stick: true,
    move: { confirm: false, can: ({ parentRow }) => parentRow === null || "여기에는 둘 수 없습니다.", save: async ({ moves }) => ({ undo: moves }) },
    levels: [{ columns: { price: false }, permissions: { delete: false } }, { columns: { price: { editable: true, cell: { kind: "money", currency: "KRW" } } } }],
    levelOf: ({ depth }) => depth,
  },
  detailGrid: ({ key }) => ({ rows: [{ key }], columns: [{ key: "key", title: "키" }] }),
  split: { direction: "columns", scroll: "linked" }, compare: { max: 4, title: "id" },
});
const relocated: boolean = await branches.moveRows(["a"], { parent: null, place: "first" });
branches.on("beforeMove", ({ moves }) => moves.every(({ parent }) => parent === null));
branches.setSplit({ direction: "both", x: 0.3 });
branches.openCompare(["a"]);
const rate: number | null | undefined = branches.getCompare()?.items[0]?.cells[0]?.rate;
console.log(relocated, rate, branches.getDetailGrid("a")?.getState());
// @ts-expect-error 없는 방향
branches.setSplit({ direction: "diagonal" });

// 인쇄 문서, 워터마크, 승인 대기, 파일, 프리셋과 전체 작업 내역
import { createJobCenter, printGrids, type Preset, type PresetStore } from "../../dist/index.js";
const shelf: Preset[] = [];
const store: PresetStore = {
  list: async ({ kind }) => ({ presets: shelf.filter(({ settings }) => settings["kind"] === kind) }),
  save: async ({ id }) => ({ id: id ?? "p1", revision: "2" }),
  remove: async () => {},
};
const documents = await createGrid(document.body, {
  rows: [{ id: "a", region: "서울", amount: 1, photo: "" }], rowKey: "id",
  columns: [{ key: "id", title: "번호" }, { key: "region", title: "지역" }, { key: "amount", title: "금액", type: "number" }],
  aggregates: { columns: { amount: ["sum"] } },
  printing: {
    subtitle: "부제목", logo: { image: "/logo.png", height: 8 }, header: { left: "{logo}", right: ({ page, pages }) => `${page}/${pages}` }, footer: false,
    columns: ["id", { key: "amount", width: 80 }], theme: { color: true, borders: "rows" }, totals: { page: true }, groupPages: true, preview: false,
  },
  watermark: { user: "가상", screen: "{user}", print: { text: ({ date }) => date ?? "", required: true }, xlsx: { text: "{user}", server: true } },
  approveExport: async ({ ticket }) => (ticket ? { approval: "ok" } : { pending: true, ticket: "1", by: "담당", wait: 3 }),
  exporting: {
    totals: true, grouped: false, keep: { filter: true, protect: true }, images: { photo: ({ row }) => row.photo },
    split: { by: "region", choices: ["region", { label: "크기", of: ({ row }) => (row.amount > 1 ? "큼" : "작음") }] }, json: { shape: "lines" },
  },
  importing: { images: true, key: "id", apply: async ({ images }) => ({ applied: images?.length ?? 0 }) as never },
  presets: { store, scopes: ["private", "shared"] },
});
const desk = await createJobCenter(document.body, {
  jobs: { list: async ({ search, states, scope }) => ({ jobs: [], limits: { active: { used: 0, max: scope === "all" ? 4 : 2 }, ...(search || states ? {} : { rows: { used: 1, max: 2 } }) } }), get: async () => ({ jobs: [] }), notify: { toast: "bottom", browser: true, send: ({ jobId }) => console.log(jobId) } },
  grids: [documents], scopes: ["mine", "all"], locale: "en",
});
await desk.refresh();
desk.destroy();
const sheets: number | undefined = (await printGrids([documents, { grid: grouped, newPage: true }], { title: "묶음" }))?.pages;
console.log(sheets);
// @ts-expect-error 없는 범위
createJobCenter(document.body, { scopes: ["team"] });

// 길잡이(docs/getting-started.md)의 서버 연결 예제
await createGrid<{ code: string; quantity: number }>(document.body, {
  rowKey: "code",
  columns: [{ key: "code", title: "주문 코드" }, { key: "quantity", title: "수량", type: "number" }],
  loadPage: async (request, { signal }) => {
    const first: "asc" | "desc" | undefined = request.sort[0]?.direction;
    console.log(first, request.condition, request.filters);
    const response = await fetch("/api/orders/query", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request), signal });
    if (!response.ok) throw Object.assign(new Error(), await response.json());
    return response.json();
  },
});
