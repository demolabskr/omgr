// 계층별 설정과 상세 그리드
import { expect, Grid, test } from "./fixtures.mjs";

async function make(page, server, text) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async (text) => {
    const { createGrid } = await import("omgr");
    document.body.innerHTML = '<main id="box"></main>';
    Object.assign(document.querySelector("#box").style, { width: "900px", maxWidth: "none", margin: 0, padding: 0 });
    Object.assign(window, { did: [], errors: [], createGrid });
    addEventListener("error", (event) => errors.push(event.message));
    window.grid = await createGrid(document.querySelector("#box"), new Function(`return (${text})`)());
    grid.on("error", ({ code }) => errors.push(code));
  }, text);
  const grid = new Grid(page);
  await grid.settle();
  return grid;
}

const ROWS = `[{ id: "c1", name: "문구", up: null, price: 10, state: "on" }, { id: "p1", name: "연필", up: "c1", price: 1500, state: "on" }, { id: "p2", name: "공책", up: "c1", price: 3000, state: "off" }]`;
const TREE = (extra = "", options = "") => `{ rows: ${ROWS}, rowKey: "id", label: "상품", storage: null,
  columns: [{ key: "name", title: "이름", width: 220, editable: true }, { key: "price", title: "값", type: "number", width: 140 },
    { key: "state", title: "상태", type: "select", width: 140, options: [{ value: "on", label: "판매" }, { value: "off", label: "중지" }] },
    { key: "act", title: "작업", width: 140, cell: { kind: "actions", items: ({ key }) => [{ label: "분류 관리", run: () => did.push("분류:" + key) }] } }],
  editing: { save: async ({ changes }) => ({ results: [] }) },
  tree: { parent: "up", expanded: true, levels: [
    { columns: { price: { format: (value) => value + "%", align: "center" }, state: false }, permissions: { delete: false } },
    { columns: { name: { editable: false }, price: { editable: true, editor: "number", rules: { min: 100 } }, state: { editable: true, cell: "badge" }, act: { cell: { kind: "actions", items: ({ key }) => [{ label: "담기", run: () => did.push("담기:" + key) }] } } }, permissions: { copy: false } },
  ] ${extra} }, ${options} }`;
const cell = (page, key, at) => page.locator(`.omgr-table tr[data-key="${key}"] td`).nth(at + 1);

test("분류와 상품에 다른 셀, 편집기, 단추와 권한을 쓴다", async ({ page, server }) => {
  await make(page, server, TREE());
  await expect(cell(page, "c1", 1)).toHaveText("10%");
  await expect(cell(page, "p1", 1)).toHaveText(/1,?500/);
  await expect(cell(page, "c1", 2)).toHaveText("");
  await expect(cell(page, "p1", 2)).toHaveText("판매");
  for (const [key, label] of [["c1", "분류 관리"], ["p1", "담기"]]) {
    await cell(page, key, 3).getByRole("button").click();
    await page.getByRole("menuitem", { name: label }).click();
  }
  expect(await page.evaluate(() => did)).toEqual(["분류:c1", "담기:p1"]);
  // 분류는 이름만, 상품은 값과 상태만 고친다.
  await expect(cell(page, "c1", 0)).toHaveClass(/omgr-editable/);
  await expect(cell(page, "p1", 0)).not.toHaveClass(/omgr-editable/);
  await expect(cell(page, "c1", 1)).not.toHaveClass(/omgr-editable/);
  await cell(page, "p1", 1).dblclick();
  await page.locator(".omgr-editor input").fill("50");
  await page.keyboard.press("Enter");
  await expect(cell(page, "p1", 1).getByRole("alert")).toHaveText("100보다 작을 수 없습니다.");
  await page.keyboard.press("Escape");
  await expect(cell(page, "p1", 1)).toHaveClass(/omgr-no-copy/);
  await expect(cell(page, "c1", 1)).not.toHaveClass(/omgr-no-copy/);
  // 값을 다시 칠해도 단계의 모양을 지킨다.
  await page.evaluate(() => grid.setLocale("en"));
  await expect(cell(page, "c1", 1)).toHaveText("10%");
  await expect(cell(page, "c1", 2)).toHaveText("");
  expect(await page.evaluate(() => errors)).toEqual([]);
});

test("단계를 앱이 정할 수 있고 잘못된 설정은 자리를 알린다", async ({ page, server }) => {
  await make(page, server, TREE(', levelOf: ({ row }) => (row?.state === "off" ? 0 : 1)'));
  await expect(cell(page, "p2", 1)).toHaveText("3000%");
  await expect(cell(page, "c1", 2)).toHaveText("판매");
  const path = (levels) => page.evaluate((levels) => createGrid(document.body, { rows: [], rowKey: "id", columns: [{ key: "id", title: "키" }], tree: { parent: "up", levels: new Function(`return ${levels}`)() } }).then(() => "ok", (error) => error.path), levels);
  expect(await path("[]")).toBe("tree.levels");
  expect(await path("[{ columns: { none: false } }]")).toBe("tree.levels[0].columns.none");
  expect(await path("[{ columns: { id: { width: 3 } } }]")).toBe("tree.levels[0].columns.id.width");
  expect(await path('[{}, { columns: { id: { align: "up" } } }]')).toBe("tree.levels[1].columns.id.align");
  expect(await path("[{ permissions: { sort: false } }]")).toBe("tree.levels[0].permissions.sort");
});

const ITEMS = 'Array.from({ length: 30 }, (_, at) => ({ id: "i" + (at + 1), name: key + "-" + String(at + 1).padStart(2, "0"), qty: 30 - at }))';
const ORDERS = (detail = "", options = "") => `{ rows: Array.from({ length: 300 }, (_, at) => ({ id: "o" + (at + 1), name: "주문 " + (at + 1) })), rowKey: "id", label: "주문", storage: null, pageSize: 500, pageSizes: [500],
  columns: [{ key: "name", title: "이름", width: 300 }, { key: "id", title: "키", width: 200 }],
  detailGrid: ({ key }) => ({ rows: ${ITEMS}, rowKey: "id", label: key + " 품목", pageSize: 10, pageSizes: [10, 20], columns: [{ key: "name", title: "품목", width: 200 }, { key: "qty", title: "수량", type: "number", width: 120, editable: true }], ${detail} }), ${options} }`;
const open = (page, key) => page.locator(`tr[data-key="${key}"] > td .omgr-expander`).first().click();
const inner = (page, at) => page.locator(".omgr-detail-grid > .omgr-root").nth(at);
const names = (area) => area.locator("tbody tr[data-key] td:nth-child(2)");

test("상세 그리드마다 정렬과 쪽을 따로 갖고 바깥 표의 조작과 섞이지 않는다", async ({ page, server }) => {
  await make(page, server, ORDERS("", 'rowClick: "detail", openDetail: ({ key }) => did.push(key)'));
  await open(page, "o1");
  await open(page, "o2");
  await expect(names(inner(page, 1)).first()).toHaveText("o2-01");
  await inner(page, 0).locator('th[data-column="qty"] .omgr-sort').click();
  await expect(names(inner(page, 0)).first()).toHaveText("o1-30");
  await inner(page, 0).locator(".omgr-pager button", { hasText: /^2$/ }).click();
  await expect(names(inner(page, 0)).first()).toHaveText("o1-20");
  await expect(names(inner(page, 1)).first()).toHaveText("o2-01");
  // 안쪽 행을 누르고 고르고 움직여도 바깥 표는 그대로다.
  await names(inner(page, 1)).nth(2).click();
  await page.keyboard.press("ArrowDown");
  await inner(page, 1).locator("tbody input[type=checkbox]").first().check();
  expect(await page.evaluate(() => [did, grid.getDetailGrid("o3")])).toEqual([[], null]);
  await expect(page.locator("tr[data-key].omgr-selected")).toHaveCount(1);
  await expect(inner(page, 1).locator("tr.omgr-selected")).toHaveAttribute("data-key", "i1");
  await page.evaluate(() => { document.querySelector("#box").addEventListener("omgr-statechange", ({ target }) => did.push(target.closest(".omgr-detail-grid") ? "안" : "밖")); grid.getDetailGrid("o2").refresh(); });
  expect(await page.evaluate(() => did.includes("안"))).toBe(false);
  await open(page, "o1");
  await expect(page.locator(".omgr-detail-grid")).toHaveCount(1);
  expect(await page.evaluate(() => errors)).toEqual([]);
});

test("행이 화면 밖으로 나갔다 와도 상세 그리드의 상태가 남고 저장하지 않은 변경이 있으면 접지 않는다", async ({ page, server }) => {
  await make(page, server, ORDERS("editing: { save: async () => ({ results: [] }) }", "height: 420"));
  await open(page, "o1");
  await inner(page, 0).locator('th[data-column="qty"] .omgr-sort').click();
  await expect(names(inner(page, 0)).first()).toHaveText("o1-30");
  const scroll = page.locator("#box > .omgr-root > .omgr-body .omgr-scroll").first();
  await scroll.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(page.locator(".omgr-detail-grid")).toHaveCount(0);
  await scroll.evaluate((element) => { element.scrollTop = 0; });
  await expect(names(inner(page, 0)).first()).toHaveText("o1-30");
  await inner(page, 0).locator("tbody tr[data-key] td:nth-child(3)").first().dblclick();
  await page.locator(".omgr-editor input").fill("77");
  await page.keyboard.press("Enter");
  await open(page, "o1");
  await expect(page.locator(".omgr-notice").first()).toContainText("저장하지 않은 변경");
  await expect(page.locator(".omgr-detail-grid")).toHaveCount(1);
  // 바깥 표를 정렬해도 고친 것을 잃지 않는다.
  await page.locator('#box > .omgr-root > .omgr-body th[data-column="name"] .omgr-sort').first().click();
  await expect(inner(page, 0).locator("tbody tr[data-key] td:nth-child(3)").first()).toHaveText("77");
  await page.evaluate(() => grid.getDetailGrid("o1").discardChanges());
  await open(page, "o1");
  await expect(page.locator(".omgr-detail-grid")).toHaveCount(0);
});

test("화면 밖으로 나간 상세 그리드도 바깥 표를 없애면 함께 치운다", async ({ page, server }) => {
  await page.addInitScript(() => {
    // 표마다 하나씩 다는 이벤트로 치우지 않은 표를 센다.
    window.held = 0;
    const { addEventListener: add, removeEventListener: remove } = document;
    document.addEventListener = (name, ...rest) => { if (name === "cut") window.held += 1; add.call(document, name, ...rest); };
    document.removeEventListener = (name, ...rest) => { if (name === "cut") window.held -= 1; remove.call(document, name, ...rest); };
  });
  await make(page, server, ORDERS("", "height: 420"));
  const before = await page.evaluate(() => held);
  await open(page, "o1");
  await expect(names(inner(page, 0)).first()).toHaveText("o1-01");
  expect(await page.evaluate(() => held)).toBe(before + 1);
  await page.locator("#box > .omgr-root > .omgr-body .omgr-scroll").first().evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(page.locator(".omgr-detail-grid")).toHaveCount(0);
  await page.evaluate(() => { window.detail = grid.getDetailGrid("o1"); grid.destroy(); });
  expect(await page.evaluate(() => [held, detail.isConnected])).toEqual([before - 1, false]);
});

test("상위 행의 권한을 잃으면 펼친 상세를 닫고 다시 펼 수 없다", async ({ page, server }) => {
  await page.goto(`${server}/two.html`);
  await make(page, server, `(() => { window.denied = false; return { rowKey: "id", storage: null, label: "주문", columns: [{ key: "id", title: "키" }],
    loadPage: async ({ pageSize }) => ({ rows: [{ id: "a" }, { id: "b" }], total: 2, page: 1, pageSize, resultId: String(Math.random()), access: denied ? { a: { deny: ["detail"] } } : null }),
    renderExpanded: ({ key }, { signal }) => { signal.addEventListener("abort", () => did.push("닫음:" + key)); return key + "의 비밀"; } }; })()`);
  await open(page, "a");
  await open(page, "b");
  await expect(page.getByText("a의 비밀")).toBeVisible();
  await page.evaluate(() => { denied = true; return grid.refresh(); });
  await expect(page.getByText("a의 비밀")).toHaveCount(0);
  await expect(page.locator('tr[data-key="a"] .omgr-expander')).toBeHidden();
  await open(page, "b");
  await expect(page.getByText("b의 비밀")).toBeVisible();
  await page.evaluate(() => grid.revokeAccess());
  await expect(page.getByText("의 비밀")).toHaveCount(0);
  expect(await page.evaluate(() => did.filter((name) => name.startsWith("닫음")).sort())).toEqual(["닫음:a", "닫음:b", "닫음:b"]);
});
