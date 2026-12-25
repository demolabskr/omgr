// 셀, 이벤트, 안내와 만드는 방법
import { expect, Grid, open, test } from "./fixtures.mjs";

const cell = (grid, row, column) => grid.rows.nth(row).locator("td").nth(column + 1);
const at = (grid) => grid.element.evaluate((element) => element.getCells());

async function blank(page, server) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    document.body.replaceChildren();
    window.sleep = (time) => new Promise((resolve) => setTimeout(resolve, time));
    window.rows = Array.from({ length: 5 }, (_, index) => ({ key: `k${index}`, name: `이름 ${index}`, size: index }));
    window.make = (options = {}) => {
      const container = document.body.appendChild(document.createElement("div"));
      const source = options.loadPage || options.loadRows ? {} : { rows: window.rows };
      return createGrid(container, { columns: [{ key: "name", title: "이름" }, { key: "size", title: "크기", type: "number" }], ...source, ...options });
    };
  });
}

test("이동 키로 셀을 옮기고 Tab으로 표를 벗어난다", async ({ page, server, demo }) => {
  await blank(page, server);
  await page.evaluate(async () => { await window.make(); document.body.append(Object.assign(document.createElement("button"), { textContent: "다음" })); });
  const grid = new Grid(page);
  await grid.settle();
  await cell(grid, 0, 0).click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  expect((await at(grid)).current).toEqual({ row: 1, column: 1 });
  await page.keyboard.press("Enter");
  expect((await at(grid)).current).toEqual({ row: 2, column: 1 });
  await page.keyboard.press("ControlOrMeta+End");
  expect((await at(grid)).current).toEqual({ row: 4, column: 1 });
  await expect(cell(grid, 4, 1)).toBeFocused();
  await page.keyboard.press("Space");
  expect((await grid.state()).selection.keys).toEqual(["k4"]);
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement.closest("tbody"))).toBeNull();
});

test("끌어서 고르고 떨어진 셀을 더하며 끄는 동안 상세를 열지 않는다", async ({ page, server, demo }) => {
  const grid = await open(page, server);
  await grid.settle();
  const from = await cell(grid, 1, 1).boundingBox();
  const to = await cell(grid, 3, 3).boundingBox();
  await page.mouse.move(from.x + 10, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + 60, { steps: 4 });
  await page.mouse.move(to.x + 10, to.y + 10, { steps: 4 });
  await page.mouse.up();
  await expect(grid.element).toBeVisible();
  expect(await at(grid)).toMatchObject({ areas: [{ top: 1, left: 1, bottom: 3, right: 3 }], count: 9 });
  await expect(grid.element.locator(".omgr-cell-count")).toHaveText("셀 9개");
  await cell(grid, 6, 0).click({ modifiers: ["ControlOrMeta"], position: { x: 70, y: 10 } });
  expect((await at(grid)).count).toBe(10);
  await expect(page).not.toHaveURL(/orders\//);
  await page.keyboard.press("Escape");
  expect((await at(grid)).count).toBe(0);
});

test("고른 2행 3열을 같은 모양으로 복사하고 막으면 비어 있다", async ({ page, server, demo, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server });
  const grid = await open(page, server);
  await grid.settle();
  await grid.element.evaluate((element) => element.focusCell(1, 7));
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("ControlOrMeta+c");
  const text = await page.evaluate(() => navigator.clipboard.readText());
  const lines = text.split(/\r?\n/).filter(Boolean).map((line) => line.split("\t"));
  expect(lines.map((line) => line.length)).toEqual([3, 3]);
  expect(lines[0][1]).toBe("010-0000-0002");
  expect(lines[0][2]).not.toMatch(/^=/);

  await page.evaluate(() => navigator.clipboard.writeText("그대로"));
  await page.getByRole("combobox", { name: "사용자" }).selectOption("choi");
  await grid.settle();
  await expect(grid.element).toHaveAttribute("data-copy", "off");
  await grid.element.evaluate((element) => element.focusCell(0, 0));
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("ControlOrMeta+c");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("그대로");
  await expect(grid.element.locator(".omgr-notice")).toContainText("복사할 수 없습니다");
});

test("바꾼 키는 그 표에서만 동작한다", async ({ page, server, demo }) => {
  await blank(page, server);
  const keys = await page.evaluate(async () => {
    const changed = await window.make({ keys: { "Alt+J": "moveDown", ArrowDown: null } });
    await window.make();
    return changed.getKeys().filter(({ command }) => command === "moveDown").map((item) => item.keys);
  });
  expect(keys.length).toBeGreaterThan(0);
  const [first, second] = [0, 1].map((index) => new Grid(page, page.locator("omgr-grid").nth(index)));
  for (const [grid, own, other] of [[first, 1, 1], [second, 0, 1]]) {
    await grid.settle();
    await cell(grid, 0, 0).click();
    await page.keyboard.press("Alt+j");
    expect((await at(grid)).current.row).toBe(own);
    await page.keyboard.press("ArrowDown");
    expect((await at(grid)).current.row).toBe(other);
  }
});

test("행을 누르는 다섯 동작과 행 안의 작업을 구분한다", async ({ page, server, demo, context }) => {
  await blank(page, server);
  await page.evaluate(() => {
    window.opened = [];
    window.use = async (rowClick, more = {}) => {
      document.body.replaceChildren();
      await window.make({ rowClick, detailHref: ({ key }) => `#/${key}`, openDetail: ({ key }) => { window.opened.push(key); }, renderExpanded: ({ row }) => `${row.name} 설명`, ...more });
    };
  });
  const grid = new Grid(page);
  const use = async (name) => {
    await page.evaluate((value) => window.use(value), name);
    await grid.settle();
  };
  await use("detail");
  await cell(grid, 1, 1).click();
  await grid.check("k2");
  expect(await page.evaluate(() => window.opened)).toEqual(["k1"]);
  await use("select");
  await cell(grid, 1, 1).click();
  expect((await grid.state()).selection.keys).toEqual(["k1"]);
  await use("expand");
  await cell(grid, 1, 1).click();
  await expect(grid.element.locator(".omgr-expanded")).toHaveText("이름 1 설명");
  await cell(grid, 2, 1).click();
  await expect(grid.element.locator(".omgr-expanded")).toHaveCount(2);
  expect((await at(grid)).current).toEqual({ row: 2, column: 1 });
  await use("none");
  await cell(grid, 1, 1).click();
  expect(await page.evaluate(() => window.opened)).toEqual(["k1"]);
  await use("newTab");
  const [tab] = await Promise.all([context.waitForEvent("page"), cell(grid, 3, 1).click()]);
  await expect(tab).toHaveURL(/#\/k3$/);
});

test("구독, 일회 구독, 취소와 처리기 오류", async ({ page, server, demo }) => {
  await blank(page, server);
  const result = await page.evaluate(async () => {
    const seen = [];
    const grid = await window.make();
    await window.sleep(50);
    const stop = grid.on("select", (event) => seen.push(["매번", event.keys[0], event.source]));
    grid.once("select", () => seen.push(["한 번"]));
    grid.toggleRow("k0");
    grid.toggleRow("k1");
    stop();
    grid.toggleRow("k2");
    // 비동기로 거절하면 실행하지 않는다.
    const off = grid.on("beforeSelect", async () => { await window.sleep(10); return false; });
    grid.toggleRow("k3");
    await window.sleep(40);
    off();
    const kept = grid.getState().selection.keys.length;
    // 기다리는 사이 표를 떼면 버린다.
    grid.on("beforeSelect", async () => { await window.sleep(20); });
    grid.toggleRow("k4");
    const home = grid.parentElement;
    grid.remove();
    await window.sleep(40);
    home.append(grid);
    await window.sleep(40);
    const after = grid.getState().selection.keys;
    grid.destroy();

    const broken = await window.make();
    await window.sleep(30);
    const codes = [];
    broken.on("error", (event) => codes.push(event.code));
    broken.on("beforeSelect", () => { throw new Error("비밀"); });
    broken.toggleRow("k0");
    await window.sleep(20);
    return { seen, kept, after, codes, left: broken.getState().selection.keys };
  });
  expect(result).toEqual({
    seen: [["매번", "k0", "api"], ["한 번"], ["매번", "k1", "api"]], kept: 3, after: [], codes: ["HANDLER_FAILED"], left: [],
  });
});

test("여섯 상황의 안내와 허용 동작이 다르다", async ({ page, server, demo }) => {
  await blank(page, server);
  const seen = await page.evaluate(async () => {
    const fail = (code) => async () => { throw code ? Object.assign(new Error(), { code }) : new TypeError("fetch"); };
    const empty = async (request) => ({ rows: [], total: 0, page: 1, pageSize: request.pageSize, resultId: "r" });
    const kind = [{ key: "name", label: "이름", options: [{ value: "가", label: "가" }], required: true }];
    const cases = {
      empty: { loadPage: empty, states: { empty: { action: { label: "등록", run: () => {} } } } },
      noMatch: { loadPage: empty, defaultFilters: {}, initialState: { version: 1, search: "없음", filters: {}, sort: null, page: 1, pageSize: 30, selectedKeys: [] } },
      denied: { loadPage: fail("ACCESS_DENIED"), states: { empty: { action: { label: "등록", run: () => {} } } } },
      serverError: { loadPage: fail("SERVER_ERROR") },
      offline: { loadPage: fail() },
      needsInput: { filters: kind },
    };
    const result = {};
    for (const [name, options] of Object.entries(cases)) {
      const grid = await window.make(options);
      await window.sleep(30);
      const area = grid.querySelector(".omgr-state");
      result[name] = [area.dataset.situation, grid.querySelector(".omgr-status").textContent, [...area.querySelectorAll("button")].map((item) => item.textContent)];
      grid.destroy();
    }
    return result;
  });
  for (const [name, [situation]] of Object.entries(seen)) expect(situation).toBe(name);
  expect(new Set(Object.values(seen).map(([, text]) => text)).size).toBe(6);
  expect(Object.fromEntries(Object.entries(seen).map(([name, value]) => [name, value[2]]))).toEqual({
    empty: ["등록"], noMatch: ["조건 초기화"], denied: [], serverError: ["다시 시도"], offline: ["다시 시도"], needsInput: ["조건 고르기"],
  });
});

test("필수 조건을 고르기 전에는 조회하지 않고 다시 연결되면 저절로 불러온다", async ({ page, server, demo }) => {
  await blank(page, server);
  const result = await page.evaluate(async () => {
    let calls = 0;
    let online = false;
    const grid = await window.make({
      filters: [{ key: "name", label: "이름", options: [{ value: "가", label: "가" }], required: true }],
      loadPage: async (request) => {
        calls += 1;
        if (!online) throw new TypeError("fetch");
        return { rows: [{ key: "a", name: "가" }], total: 1, page: 1, pageSize: request.pageSize, resultId: "r" };
      },
    });
    await window.sleep(30);
    const before = [grid.dataset.status, calls];
    grid.setFilter("name", "가");
    await window.sleep(30);
    const lost = [grid.dataset.status, calls];
    online = true;
    window.dispatchEvent(new Event("online"));
    await window.sleep(30);
    return { before, lost, back: [grid.dataset.status, calls] };
  });
  expect(result).toEqual({ before: ["needsInput", 0], lost: ["failed", 1], back: ["ready", 2] });
});

test("로딩 방식을 바꾸고 늦은 응답은 현재 로딩을 끝내지 않는다", async ({ page, server, demo }) => {
  await blank(page, server);
  const result = await page.evaluate(async () => {
    const modes = {};
    for (const mode of ["skeleton", "spinner", "progress", "bar", "keep", () => "직접 만든 표시"]) {
      const grid = await window.make({ loading: { initial: mode }, loadPage: (request, { progress }) => { progress(0.4); return new Promise(() => {}); } });
      await window.sleep(10);
      const area = grid.querySelector(".omgr-loading");
      modes[typeof mode === "function" ? "custom" : mode] = [area.hidden, area.textContent];
      if (mode === "progress") modes.value = grid.querySelector(".omgr-loading progress").value;
      grid.destroy();
    }
    const waiting = [];
    const grid = await window.make({ loadPage: (request) => new Promise((resolve) => waiting.push((name) => resolve({ rows: [{ key: "a", name }], total: 1, page: 1, pageSize: 30, resultId: "r" }))) });
    await window.sleep(10);
    grid.setSearch("둘째");
    waiting[0]("늦은 것");
    await window.sleep(20);
    const still = grid.dataset.status;
    waiting[1]("새 것");
    await window.sleep(20);
    grid.setLoading("a", true, "name");
    const busy = grid.querySelectorAll("tbody .omgr-busy").length;
    grid.toggleRow("a");
    return { modes, still, text: grid.querySelector("tbody td:nth-child(2)").textContent, busy, picked: grid.getState().selection.keys };
  });
  expect(result).toEqual({
    modes: { skeleton: [false, ""], spinner: [false, ""], progress: [false, ""], value: 0.4, bar: [false, ""], keep: [true, ""], custom: [false, "직접 만든 표시"] },
    still: "loading", text: "새 것", busy: 1, picked: ["a"],
  });
});

test("HTML, 생성자와 JSON 설정으로 같은 표를 만들고 잘못된 설정의 위치를 알린다", async ({ page, server, demo }) => {
  await blank(page, server);
  await page.route("**/grid.json", (route) => route.fulfill({ json: { version: 1, src: "rows.json", columns: [{ key: "name", title: "이름" }], pageSize: 30 } }));
  await page.route("**/old.json", (route) => route.fulfill({ json: { version: 9, columns: [] } }));
  await page.route("**/rows.json", (route) => route.fulfill({ json: { rows: Array.from({ length: 65 }, (_, index) => ({ key: `r${index}`, name: `행 ${index}` })) } }));
  const result = await page.evaluate(async () => {
    const { OmgrGrid } = await import("omgr");
    const home = document.body.appendChild(Object.assign(document.createElement("div"), { id: "home" }));
    home.innerHTML = `<omgr-grid src="/rows.json" page-size="30"><omgr-column key="name" title="이름"></omgr-column></omgr-grid>`;
    const made = await OmgrGrid.fromConfig("/grid.json", { container: "#home" });
    const built = await new OmgrGrid({ container: "#home", columns: [{ key: "name", title: "이름" }], rows: Array.from({ length: 65 }, (_, index) => ({ key: `r${index}`, name: `행 ${index}` })) }).ready;
    await window.sleep(200);
    const seen = [];
    for (const grid of [home.firstElementChild, made, built]) {
      grid.setPage(3);
      await window.sleep(50);
      seen.push([...grid.querySelectorAll("tbody tr")].map((row) => row.dataset.key).join());
    }
    const errors = [];
    for (const run of [
      () => OmgrGrid.fromConfig("/old.json", { container: "#home" }),
      () => new OmgrGrid({ container: "#home", columns: [{ key: "name", title: "이름", type: "money" }], rows: [] }).ready,
    ]) await run().catch((error) => errors.push([error.code, error.path]));
    const bad = new Promise((resolve) => home.addEventListener("omgr-error", (event) => resolve([event.detail.code, event.detail.path]), { once: true }));
    home.insertAdjacentHTML("beforeend", `<omgr-grid load-rows="window.alert(1)"><omgr-column key="a" title="가"></omgr-column></omgr-grid>`);
    errors.push(await bad);
    return { seen, errors };
  });
  expect(result.seen).toEqual(Array(3).fill("r60,r61,r62,r63,r64"));
  expect(result.errors).toEqual([["OPTION_INVALID", "config.version"], ["OPTION_INVALID", "columns[0].type"], ["OPTION_INVALID", "loadRows"]]);
});

test("안전하지 않은 상세 주소는 링크로 만들지 않는다", async ({ page, server, demo }) => {
  await blank(page, server);
  const links = await page.evaluate(async () => {
    const grid = await window.make({ detailHref: ({ key }) => (key === "k0" ? "javascript:alert(1)" : `/orders/${key}`) });
    await window.sleep(30);
    return [...grid.querySelectorAll("tbody a")].map((link) => link.getAttribute("href"));
  });
  expect(links).toEqual(["/orders/k1", "/orders/k2", "/orders/k3", "/orders/k4"]);
});

test("합계의 통화는 더한 행에서 가져오고, 모르면 통화를 붙이지 않는다", async ({ page, server, demo }) => {
  await blank(page, server);
  await page.evaluate(() => {
    const rows = [{ key: "k0", unit: "KRW", price: 5000 }, { key: "k1", unit: "USD", price: 12.45 }];
    const columns = [{ key: "price", title: "금액", type: "number", cell: { kind: "money", currency: ({ row }) => row.unit } }, { key: "unit", title: "통화" }];
    const aggregates = { columns: { price: ["sum"] }, scopes: ["result", "selected"], currencyKey: "unit" };
    return Promise.all([
      window.make({ rows, columns, aggregates }),
      window.make({ columns, aggregates: { ...aggregates, scopes: ["result"] }, loadPage: async ({ page, pageSize }) => ({ rows, total: 2, page, pageSize, resultId: "r", aggregates: { price: { count: 2, sum: 77, avg: 38.5, min: 1, max: 76 } } }) }),
    ]);
  });
  const grid = new Grid(page, page.locator("omgr-grid").first());
  await grid.settle();
  const total = (name) => grid.element.locator("tr").filter({ hasText: name });
  await expect(total("검색 결과")).toContainText("통화가 섞임");
  await grid.check("k1");
  await expect(total("선택 합계")).toContainText(/(USD|US\$)\s*12\.45/);
  await grid.check("k0");
  await expect(total("선택 합계")).toContainText("통화가 섞임");
  const served = page.locator("omgr-grid").nth(1).locator("tr").filter({ hasText: "검색 결과" });
  await expect(served).toContainText("77");
  await expect(served).not.toContainText(/₩|\$|KRW|USD/);
});

test("표시 함수가 실패한 셀은 «표시 오류»로 보이고 어느 열인지 알린다", async ({ page, server, demo }) => {
  await blank(page, server);
  const told = await page.evaluate(async () => {
    const container = document.body.appendChild(document.createElement("div"));
    const seen = new Promise((resolve) => container.addEventListener("omgr-error", ({ detail }) => resolve(detail)));
    window.told = [];
    container.addEventListener("omgr-error", ({ detail }) => window.told.push(detail.path));
    const { createGrid } = await import("omgr");
    window.own = await createGrid(container, {
      rows: [{ key: "k0", item: "비밀 값", note: "" }, { key: "k1", item: "비밀 값", note: "글" }],
      columns: [{ key: "item", title: "품목", format: () => { throw new Error("고장"); } }, { key: "note", title: "메모" }],
    });
    const { code, path } = await seen;
    return [code, path];
  });
  expect(told).toEqual(["HANDLER_FAILED", "columns.item.format"]);
  const grid = new Grid(page);
  await grid.settle();
  await expect(cell(grid, 0, 0)).toHaveText("표시 오류");
  await expect(cell(grid, 0, 0)).toHaveAttribute("title", "이 칸을 표시하지 못했습니다.");
  await expect(cell(grid, 0, 1)).toHaveText("");
  await expect(grid.element).not.toContainText("비밀 값");
  expect(await page.evaluate(() => window.told.length)).toBe(1);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await cell(grid, 0, 0).click();
  await page.keyboard.press("ControlOrMeta+c");
  expect(await page.evaluate(() => navigator.clipboard.readText())).not.toContain("표시 오류");
});
