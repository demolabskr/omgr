// 검색, 조건, 정렬, 페이지와 선택
import { readFileSync } from "node:fs";
import { expect, Grid, open, test } from "./fixtures.mjs";

const RULE = { all: [
  { any: [{ key: "category", op: "in", values: ["도서"] }, { key: "category", op: "in", values: ["문구"] }] },
  { key: "quantity", op: "gte", value: 5 },
  { key: "orderedOn", op: "between", value: "2026-03-01", to: "2026-05-31" },
] };

test("괄호가 있는 조건을 화면에서 만들고 고치고 지운다", async ({ page, server, demo }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.element.getByRole("button", { name: "상세 조건" }).click();
  const panel = grid.element.locator(".omgr-conditions");
  await panel.getByRole("combobox", { name: "열" }).first().selectOption("quantity");
  await panel.getByRole("combobox", { name: "방식" }).first().selectOption("gte");
  await panel.getByRole("textbox", { name: "값" }).fill("5");
  await panel.getByRole("button", { name: "적용" }).click();
  await grid.settle();
  await expect(panel).toBeHidden();
  await expect(grid.element.locator(".omgr-chip")).toHaveText(/수량 5 이상/);
  expect((await grid.state()).condition).toEqual({ key: "quantity", op: "gte", value: 5 });

  await grid.element.evaluate((element, rule) => element.setCondition(rule), RULE);
  await grid.settle();
  await expect(grid.element.locator(".omgr-chips")).toContainText("또는");
  const rows = await grid.rows.evaluateAll((list) => list.map((row) => [...row.cells].map((cell) => cell.textContent)));
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    expect(["도서", "문구"]).toContain(row[2]);
    expect(Number(row[4])).toBeGreaterThanOrEqual(5);
    expect(row[7] >= "2026-03-01" && row[7] <= "2026-05-31").toBe(true);
  }
  await grid.element.getByRole("button", { name: /수량 5 이상.*지우기|수량 5 이상 빼기|수량 5 이상 삭제/ }).click();
  await grid.settle();
  expect(JSON.stringify((await grid.state()).condition)).not.toContain("quantity");
  await grid.element.getByRole("button", { name: "전체 해제" }).click();
  await grid.settle();
  expect((await grid.state()).condition).toBeNull();
  await expect(grid.element).toContainText("1,250");
});

test("머리글은 한 열만, Shift를 누르면 여러 열을 정렬한다", async ({ page, server, demo, traffic }) => {
  const grid = await open(page, server);
  await grid.settle();
  const head = (name) => grid.element.locator("thead").getByRole("button", { name });
  await head("상태").click();
  await head("금액").click({ modifiers: ["Shift"] });
  await head("금액").click({ modifiers: ["Shift"] });
  await grid.settle();
  expect((await grid.state()).sort).toEqual([{ key: "status", direction: "asc" }, { key: "amount", direction: "desc" }]);
  const pairs = await grid.rows.evaluateAll((list) => list.map((row) => [row.cells[6].textContent, Number(row.cells[5].textContent.replaceAll(",", ""))]));
  for (let at = 1; at < pairs.length; at += 1) {
    if (pairs[at][0] === pairs[at - 1][0]) expect(pairs[at][1]).toBeLessThanOrEqual(pairs[at - 1][1]);
  }
  await head("주문 코드").click();
  await grid.settle();
  expect((await grid.state()).sort).toEqual([{ key: "code", direction: "asc" }]);
});

test("쪽 묶음을 건너뛰고 번호로 이동하며 범위 밖 번호는 조회하지 않는다", async ({ page, server, demo, traffic }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.pager.getByRole("button", { name: "다음 5쪽 묶음" }).click();
  await grid.settle();
  expect((await grid.state()).page).toBe(6);
  const input = grid.pager.getByRole("textbox");
  await input.fill("42");
  await input.press("Enter");
  await grid.settle();
  await expect(grid.rows).toHaveCount(20);
  await expect(grid.element).toContainText("1,231–1,250");
  const before = traffic.queries.length;
  await input.fill("43");
  await input.press("Enter");
  await page.waitForTimeout(100);
  expect(traffic.queries.length).toBe(before);
  await expect(input).toHaveAttribute("aria-invalid", "true");
});

test("이 쪽 전체 선택과 검색 결과 전체 선택을 구분하고 뺀 행을 내보내기에 알린다", async ({ page, server, demo }) => {
  const prepares = [];
  page.on("request", (request) => request.url().endsWith("/exports/prepare") && prepares.push(request.postDataJSON()));
  const grid = await open(page, server);
  await grid.settle();
  await grid.books();
  const selection = grid.element.locator(".omgr-selection");
  await grid.element.locator("thead").getByRole("checkbox").click();
  await expect(selection).toContainText("30건 선택");
  await selection.getByRole("button", { name: "검색 결과 135건 모두 선택" }).click();
  await expect(selection).toContainText("검색 결과 135건 선택");
  await grid.goto(2);
  await grid.settle();
  await expect(grid.row("ord-0032").getByRole("checkbox")).toBeChecked();
  await grid.check("ord-0032");
  await grid.check("ord-0033");
  await expect(selection).toContainText("133건 선택");
  expect((await grid.state()).selection).toEqual({ all: true, keys: ["ord-0032", "ord-0033"] });

  await grid.element.getByRole("button", { name: "내보내기" }).first().click();
  await grid.panel.getByRole("radio", { name: /선택/ }).check();
  await grid.panel.getByRole("button", { name: "대상 확인" }).click();
  await grid.stage("confirming");
  await expect(grid.panel).toContainText("133건을 파일로");
  expect(prepares[0]).toMatchObject({ scope: "selected", keys: null, excludedKeys: ["ord-0032", "ord-0033"] });
  await selection.getByRole("button", { name: "선택 해제" }).click();
  await expect(selection).toBeHidden();
});

test("Shift를 누르고 체크하면 사이의 행을 고른다", async ({ page, server, demo }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.check("ord-0003");
  await grid.row("ord-0007").getByRole("checkbox").click({ modifiers: ["Shift"] });
  expect((await grid.state()).selection.keys.sort()).toEqual(["ord-0003", "ord-0004", "ord-0005", "ord-0006", "ord-0007"]);
});

test("상세는 주문마다 주소가 있어 새로 고쳐도 열리고 돌아오면 목록이 복원된다", async ({ page, server, demo }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.books();
  await grid.goto(2);
  await grid.settle();
  await grid.row("ord-0040").getByRole("link").click();
  await expect(page).toHaveURL(/#\/orders\/ord-0040$/);
  await expect(page.locator("#detail-fields")).toContainText("0040");
  await page.getByRole("button", { name: "목록으로" }).click();
  await grid.settle();
  expect(await grid.state()).toMatchObject({ filters: { category: "도서" }, page: 2 });
  await page.goto(`${server}/#/orders/ord-0006`);
  await page.reload();
  await expect(page.locator("#detail-fields")).toContainText("0006");
  await page.getByRole("button", { name: "목록으로" }).click();
  await grid.settle();
  await expect(grid.element).toBeVisible();
});

test("Ctrl 클릭과 휠 클릭은 새 탭에서 상세를 열고 목록은 그대로 둔다", async ({ page, server, demo, context }) => {
  const grid = await open(page, server);
  await grid.settle();
  const link = grid.row("ord-0002").getByRole("link");
  expect(await link.getAttribute("href")).toBe("#/orders/ord-0002");
  for (const act of [
    () => link.click({ modifiers: ["ControlOrMeta"] }),
    () => grid.row("ord-0002").locator("td").nth(3).click({ button: "middle" }),
  ]) {
    const [opened] = await Promise.all([context.waitForEvent("page"), act()]);
    await expect(opened).toHaveURL(/#\/orders\/ord-0002$/);
    await opened.close();
  }
  await expect(grid.element).toBeVisible();
});

test("배열, loadRows와 서버 방식이 같은 결과를 내고 배열은 추가 조회가 없다", async ({ page, server, demo, traffic }) => {
  await page.goto(`${server}/two.html`);
  await new Grid(page, page.locator("omgr-grid").nth(0)).settle();
  await new Grid(page, page.locator("omgr-grid").nth(1)).settle();
  await page.waitForTimeout(100);
  const before = traffic.queries.length;
  const result = await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const rows = Array.from({ length: 1250 }, (_, index) => ({ key: `o-${String(index + 1).padStart(4, "0")}`, quantity: index + 1 }));
    const columns = [{ key: "quantity", title: "수량", type: "number" }];
    let loads = 0;
    // 서버 방식은 같은 규칙을 따로 적어 비교한다.
    const loadPage = async ({ page: number, pageSize, condition, sort }) => {
      const found = rows.filter((row) => !condition || row.quantity >= condition.value);
      if (sort.length) found.sort((left, right) => right.quantity - left.quantity);
      return { rows: found.slice((number - 1) * pageSize, number * pageSize), total: found.length, page: number, pageSize, resultId: "r" };
    };
    const seen = [];
    for (const source of [{ rows }, { loadRows: async () => { loads += 1; return rows; } }, { loadPage }]) {
      const container = document.body.appendChild(document.createElement("div"));
      const grid = await createGrid(container, { columns, pageSize: 30, ...source });
      const wait = () => new Promise((resolve) => grid.addEventListener("omgr-statechange", (event) => event.detail.status === "ready" && resolve(event.detail)));
      const settle = async (run) => { const done = wait(); run(); return done; };
      await settle(() => {});
      await settle(() => grid.setCondition({ key: "quantity", op: "gte", value: 1190 }));
      await settle(() => grid.setSort("quantity", "desc"));
      const { total } = await settle(() => grid.setPage(3));
      seen.push([total, [...grid.querySelectorAll("tbody tr")].map((row) => row.dataset.key)]);
      grid.destroy();
    }
    return { seen, loads };
  });
  for (const found of result.seen) expect(found).toEqual([61, ["o-1190"]]);
  expect(result.loads).toBe(1);
  expect(traffic.queries.length).toBe(before);
});

test("초성과 여러 낱말로 찾고 강조하며 기다리는 중의 Enter는 한 번만 조회한다", async ({ page, server, demo }) => {
  await page.goto(`${server}/local.html`);
  const grid = new Grid(page);
  await grid.settle();
  await page.evaluate(() => {
    window.found = 0;
    document.querySelector("omgr-grid").on("query", () => { window.found += 1; });
  });
  await grid.search.pressSequentially("ㄱㅊㅅ 자료", { delay: 10 });
  await grid.search.press("Enter");
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.found)).toBe(1);
  await expect(grid.element.locator("mark").first()).toHaveText("자료");
  const owners = await grid.rows.evaluateAll((rows) => rows.map((row) => row.cells[2].textContent));
  expect(owners.length).toBeGreaterThan(0);
  expect(new Set(owners)).toEqual(new Set(["김철수"]));
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
  // 입력을 멈추면 저절로 찾는다.
  await grid.search.fill("바다");
  await expect(grid.rows.first()).toContainText("이바다");
});

test("조직 조건은 하위 부서까지 찾는다", async ({ page, server, demo }) => {
  await page.goto(`${server}/local.html`);
  const grid = new Grid(page);
  await grid.settle();
  const total = async (condition) => {
    await grid.element.evaluate((element, value) => element.setCondition(value), condition);
    await grid.settle();
    return grid.element.locator(".omgr-count").innerText();
  };
  expect(await total({ key: "team", op: "in", values: ["dev"], includeChildren: false })).toContain("총 24건");
  expect(await total({ key: "team", op: "in", values: ["dev"], includeChildren: true })).toContain("총 72건");
  expect(await total({ key: "due", op: "empty" })).toContain("총 9건");
});

test("표시 개수와 최근 검색어를 사용자와 메뉴별로 기억하고 끄면 저장하지 않는다", async ({ page, server, demo }) => {
  await page.goto(`${server}/two.html`);
  const result = await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const make = async (user, menu) => {
      const container = document.body.appendChild(document.createElement("div"));
      return createGrid(container, {
        columns: [{ key: "name", title: "이름" }], rows: [{ key: "a", name: "가" }],
        storage: menu && { user, menu }, recentSearches: Boolean(menu),
      });
    };
    const pick = async (user, menu, size) => {
      const grid = await make(user, menu);
      grid.getState();
      const select = [...grid.querySelectorAll("select")].at(-1);
      const sizes = select.options.length;
      select.value = String(size);
      select.dispatchEvent(new Event("change"));
      grid.querySelector(".omgr-search-input").value = `${menu} 검색`;
      grid.querySelector(".omgr-search .omgr-primary").click();
      grid.destroy();
      return sizes;
    };
    const none = await pick("kim", null, 50);
    const empty = localStorage.length;
    await pick("kim", "A", 500);
    await pick("kim", "B", 20);
    const sizes = [];
    for (const [user, menu] of [["kim", "A"], ["kim", "B"], ["lee", "A"]]) {
      const grid = await make(user, menu);
      sizes.push(grid.getState().pageSize);
      grid.querySelector(".omgr-search-input").focus();
      sizes.push(grid.querySelectorAll(".omgr-recent-item").length);
      grid.destroy();
    }
    return { none, empty, sizes };
  });
  expect(result).toEqual({ none: 7, empty: 0, sizes: [500, 1, 20, 1, 30, 0] });
});

test("위아래 배치와 열 쪽 묶음에서 두 이동 막대가 같은 상태를 보인다", async ({ page, server, demo }) => {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    document.body.replaceChildren();
    const rows = Array.from({ length: 250 }, (_, index) => ({ key: `k${index}`, name: `이름 ${index}` }));
    await createGrid(document.body, { columns: [{ key: "name", title: "이름" }], rows, pageSize: 10, pager: { position: "both", block: 10 } });
  });
  const grid = new Grid(page);
  await grid.settle();
  await expect(grid.pager).toHaveCount(2);
  await grid.pager.first().getByRole("button", { name: "다음 10쪽 묶음" }).click();
  await expect(grid.element).toContainText("총 250건 중 101–110건");
  for (const pager of await grid.pager.all()) {
    await expect(pager.locator("[aria-current]")).toHaveText("11");
    await expect(pager.getByRole("textbox")).toHaveValue("11");
  }
  await grid.pager.last().getByRole("button", { name: "마지막" }).click();
  await expect(grid.element).toContainText("총 250건 중 241–250건");
});

test("길잡이의 서버 연결 예제대로 만든 표가 정렬을 배열로 요청한다", async ({ page, server }) => {
  const guide = readFileSync(new URL("../../docs/getting-started.md", import.meta.url), "utf8");
  const [, options] = /createGrid\(document\.querySelector\("#orders"\), (\{[^`]*?loadPage:[^`]*?\n\})\);/s.exec(guide.slice(guide.indexOf("`rows` 대신 `loadPage`")));
  const asked = [];
  await page.route("**/api/orders/query", async (route) => {
    const request = route.request().postDataJSON();
    asked.push(request);
    await route.fulfill({ json: { rows: [{ code: "A-001", quantity: 3 }], total: 1, page: request.page, pageSize: request.pageSize, resultId: "r1" } });
  });
  await page.goto(`${server}/two.html`);
  await page.waitForLoadState("networkidle");
  asked.length = 0;
  await page.evaluate(async (text) => {
    const { createGrid } = await import("omgr");
    document.body.replaceChildren();
    await createGrid(document.body, new Function(`return (${text})`)());
  }, options);
  const grid = page.locator("omgr-grid");
  await expect(grid).toHaveAttribute("data-status", "ready");
  expect(asked).toEqual([{ requestId: 1, search: "", filters: {}, condition: null, sort: [], page: 1, pageSize: 30 }]);
  await grid.locator('thead th[data-column="quantity"] button').first().click();
  await expect.poll(() => asked.at(-1).sort).toEqual([{ key: "quantity", direction: "asc" }]);
});

test("길잡이의 읽기만 하는 목록은 검색어, 정렬 하나와 쪽 번호만 바꿔 요청한다", async ({ page, server }) => {
  const guide = readFileSync(new URL("../../docs/data.md", import.meta.url), "utf8");
  const [, options] = /createGrid\(document\.querySelector\("#orders"\), (\{[^`]*?\n\})\);/s.exec(guide.slice(guide.indexOf("### 읽기만 하는 서버 목록")));
  const asked = [];
  await page.goto(`${server}/two.html`);
  await page.waitForLoadState("networkidle");
  await page.route("**/api/orders/query", async (route) => {
    const request = route.request().postDataJSON();
    asked.push(request);
    const rows = Array.from({ length: 30 }, (_, at) => ({ code: `A-${request.page}-${at}`, quantity: at, memo: "메모" }));
    await route.fulfill({ json: { rows, total: 90, page: request.page, pageSize: request.pageSize, resultId: "r1" } });
  });
  await page.evaluate(async (text) => {
    const { createGrid, fromRest } = await import("omgr");
    document.body.replaceChildren();
    window.grid = await createGrid(document.body, new Function("fromRest", `return (${text})`)(fromRest));
  }, options);
  const grid = page.locator("omgr-grid");
  const settled = async (count) => { await expect.poll(() => asked.length).toBe(count); await expect(grid).toHaveAttribute("data-status", "ready"); };
  const head = (key) => grid.locator(`thead th[data-column="${key}"] .omgr-sort`);
  await settled(1);
  await head("code").click();
  await settled(2);
  await head("quantity").click({ modifiers: ["Shift"] });
  await settled(3);
  await expect(head("memo")).toHaveCount(0);
  await grid.locator(".omgr-search-input").fill("가");
  await page.keyboard.press("Enter");
  await settled(4);
  await grid.getByRole("button", { name: "2쪽", exact: true }).or(grid.locator(".omgr-pager button", { hasText: /^2$/ })).first().click();
  await settled(5);
  const sort = [{ key: "quantity", direction: "asc" }];
  expect(asked.map(({ requestId, ...rest }) => rest)).toEqual([
    { search: "", sort: [], page: 1 }, { search: "", sort: [{ key: "code", direction: "asc" }], page: 1 }, { search: "", sort, page: 1 }, { search: "가", sort, page: 1 }, { search: "가", sort, page: 2 },
  ].map((item) => ({ filters: {}, condition: null, pageSize: 30, ...item })));
  // 요청을 넓히거나 행을 고르는 길이 화면에 남지 않는다.
  await expect(grid.getByRole("button", { name: "상세 조건" })).toHaveCount(0);
  await expect(grid.getByRole("combobox").locator("option")).toHaveCount(1);
  const cell = grid.locator("tbody tr[data-key] td").nth(1);
  await cell.click();
  await page.keyboard.press("Space");
  expect((await page.evaluate(() => window.grid.getState())).selection.keys).toEqual([]);
  await cell.click({ button: "right" });
  expect(await page.locator(".omgr-menu .omgr-menu-text").allTextContents()).toEqual(["복사", "제목과 함께 복사"]);
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.grid.openSettings());
  const settings = grid.locator(".omgr-settings");
  await expect(settings.getByRole("checkbox")).toHaveCount(3);
  await expect(settings.locator('input[type="number"], select, .omgr-step')).toHaveCount(0);
  expect(asked.length).toBe(5);
});
