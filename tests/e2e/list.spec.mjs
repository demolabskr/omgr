import { expect, Grid, open, test } from "./fixtures.mjs";

test("검색 결과 135건을 30건씩 5쪽으로 나누고 초기화한다", async ({ page, server, demo, traffic }) => {
  const grid = await open(page, server);
  await grid.settle();
  await expect(grid.element).toContainText("1,250");
  await expect(grid.rows).toHaveCount(30);

  await grid.books();
  await grid.goto(5);
  await expect(grid.rows).toHaveCount(15);
  await expect(grid.element).toContainText("121");
  await grid.element.evaluate((element) => element.setPageSize(50));
  await expect(grid.rows).toHaveCount(50);
  expect((await grid.state()).page).toBe(1);

  await grid.element.getByRole("button", { name: "초기화" }).click();
  await expect(grid.element).toContainText("1,250");
  const state = await grid.state();
  expect(state).toMatchObject({ search: "", filters: {}, page: 1, pageSize: 50 });
  expect(traffic.queries.length).toBeGreaterThan(3);
});

test("늦게 온 이전 검색 응답을 버린다", async ({ page, server, demo }) => {
  const grid = await open(page, server);
  await grid.settle();
  // 취소 신호를 무시하는 조회 함수로도 결과가 섞이지 않아야 한다.
  await page.route("**/api/orders/query", async (route) => {
    const late = route.request().postDataJSON().search === "0001";
    const response = await route.fetch();
    if (late) await new Promise((resolve) => setTimeout(resolve, 600));
    await route.fulfill({ response }).catch(() => {});
  });
  await grid.find("0001");
  await grid.find("0002");
  await grid.settle();
  await page.waitForTimeout(800);
  expect(await grid.keys()).toEqual(["ord-0002"]);
});

test("한글 조합을 확정하는 Enter는 검색하지 않고 다음 Enter에 한 번만 조회한다", async ({ page, server, demo, traffic }) => {
  const grid = await open(page, server);
  await grid.settle();
  const before = traffic.queries.length;
  await grid.search.focus();
  const client = await page.context().newCDPSession(page);
  await client.send("Input.imeSetComposition", { text: "도서", selectionStart: 2, selectionEnd: 2 });
  await grid.search.dispatchEvent("keydown", { key: "Enter", keyCode: 229, isComposing: true, bubbles: true, cancelable: true });
  await page.waitForTimeout(150);
  expect(traffic.queries.length).toBe(before);
  await client.send("Input.insertText", { text: "도서" });
  await expect(grid.search).toHaveValue("도서");
  await grid.search.press("Enter");
  await expect.poll(() => traffic.queries.length).toBe(before + 1);
  await page.waitForTimeout(150);
  expect(traffic.queries.length).toBe(before + 1);
  expect(traffic.queries.at(-1).search).toBe("도서");
});

test("여러 쪽의 선택은 상세를 열지 않고, 행을 누르면 한 번 열린 뒤 상태가 복원된다", async ({ page, server, demo, traffic }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.books();
  await grid.check("ord-0002");
  await grid.goto(2);
  await expect(grid.row("ord-0032")).toBeVisible();
  await grid.check("ord-0032");
  await grid.check("ord-0060");
  await expect(grid.element).toBeVisible();
  expect((await grid.state()).selection.keys.sort()).toEqual(["ord-0002", "ord-0032", "ord-0060"]);

  const details = [];
  page.on("request", (request) => /\/api\/orders\/ord-/.test(request.url()) && details.push(request.url()));
  await grid.row("ord-0040").getByText("0040", { exact: true }).dblclick();
  await expect(page.getByText("ord-0040").or(page.getByText("0040")).first()).toBeVisible();
  await expect.poll(() => details.length).toBe(1);

  await page.goBack();
  const back = new Grid(page);
  await back.settle();
  await expect(back.row("ord-0040")).toBeVisible();
  await expect.poll(async () => (await back.state()).selection.keys.length).toBe(3);
  expect(await back.state()).toMatchObject({ filters: { category: "도서" }, page: 2, pageSize: 30 });
});

test("동점 정렬에서 키가 겹치거나 빠지지 않고 정렬만 바꾸면 선택이 남는다", async ({ page, server, demo }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.books();
  await grid.check("ord-0002");
  await grid.element.evaluate((element) => element.setSort("status", "desc"));
  await grid.settle();
  const seen = [];
  for (let number = 1; number <= 5; number += 1) {
    await grid.goto(number);
    await expect.poll(async () => (await grid.state()).page).toBe(number);
    await grid.settle();
    seen.push(...(await grid.keys()));
  }
  expect(seen.length).toBe(135);
  expect(new Set(seen).size).toBe(135);
  expect((await grid.state()).selection.keys).toEqual(["ord-0002"]);

  await grid.find("0002");
  await grid.settle();
  expect((await grid.state()).selection.keys).toEqual([]);
  await expect(grid.element.locator(".omgr-notice")).not.toBeEmpty();
});

test("돌아왔을 때 결과가 줄었으면 마지막 유효 페이지를 연다", async ({ page, server, demo }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.books();
  await grid.goto(5);
  await expect(grid.rows).toHaveCount(15);
  await grid.row("ord-0125").getByText("0125", { exact: true }).click();
  await expect(grid.element).toHaveCount(0);

  await page.route("**/api/orders/query", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const { page: number, pageSize } = route.request().postDataJSON();
    body.total = 120;
    body.rows = number > 4 ? [] : body.rows.slice(0, pageSize);
    await route.fulfill({ response, json: body });
  });
  await page.goBack();
  const back = new Grid(page);
  await back.settle();
  expect((await back.state()).page).toBe(4);
  await expect(back.rows).toHaveCount(30);
});

test("빈 목록, 결과 없음, 권한 없음과 서버 오류를 구분하고 다시 시도한다", async ({ page, server, demo }) => {
  await demo({ empty: true });
  const grid = await open(page, server);
  await grid.settle("empty");
  const messages = [await grid.element.locator(".omgr-status").innerText()];
  await demo({ empty: false });
  await grid.find("없는주문");
  await grid.settle("noMatch");
  messages.push(await grid.element.locator(".omgr-status").innerText());
  await expect(grid.element).not.toContainText("1~0");

  await demo({ failNext: { route: "query", code: "NETWORK_ERROR" } });
  await grid.find("0003");
  await grid.settle("failed");
  messages.push(await grid.element.locator(".omgr-status").innerText());
  await expect(grid.rows).toHaveCount(0);
  await grid.element.getByRole("button", { name: "다시 시도" }).click();
  await grid.settle();
  expect(await grid.keys()).toEqual(["ord-0003"]);

  await demo({ permissions: { user: "kim", read: false } });
  await grid.find("0004");
  await grid.settle("denied");
  messages.push(await grid.element.locator(".omgr-status").innerText());
  await expect(grid.element.getByRole("button", { name: "다시 시도" })).toHaveCount(0);
  expect(new Set(messages).size).toBe(4);
});

test("행 키가 빠지거나 겹치면 행 동작을 막는다", async ({ page, server, demo }) => {
  await page.route("**/api/orders/query", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.rows[1].key = body.rows[0].key;
    await route.fulfill({ response, json: body });
  });
  const grid = await open(page, server);
  await grid.settle("invalidKeys");
  await grid.element.getByText("0001", { exact: true }).click();
  await expect(grid.element).toBeVisible();
  await expect(grid.element.locator("tbody").getByRole("checkbox").first()).toBeDisabled();
  await expect(grid.element.getByRole("button", { name: "내보내기" })).toBeDisabled();
});

test("제한 계정의 응답, 화면과 클립보드에 비공개 값이 없다", async ({ page, server, demo, traffic, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server });
  const grid = await open(page, server, "park");
  await grid.settle();
  await expect(grid.element.locator("thead th[data-column=contact]")).toHaveCount(0);
  await expect(grid.element).not.toContainText("연락처");
  await expect(grid.element).not.toContainText("010-0000");
  const copied = await grid.element.evaluate((element) => {
    const cells = element.querySelectorAll("tbody tr[data-key]");
    const range = document.createRange();
    range.setStart(cells[0], 0);
    range.setEnd(cells[1], cells[1].childNodes.length);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    const data = new DataTransfer();
    const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data });
    cells[0].dispatchEvent(event);
    return { text: data.getData("text/plain"), html: data.getData("text/html"), handled: event.defaultPrevented };
  });
  expect(copied.handled).toBe(true);
  expect(copied.text.split("\n").length).toBeGreaterThan(1);
  expect(copied.text).toContain("0001");
  expect(copied.text + copied.html).not.toContain("010-0000");
  // 여러 셀을 붙여 넣을 때 '=1+1'이 수식으로 실행되지 않아야 한다.
  expect(copied.text).not.toMatch(/(^|\t)=1\+1/m);
  expect(traffic.bodies.at(-1)).not.toContain("010-0000");
});

test("복사, 상세와 내보내기를 각각 막는다", async ({ page, server, demo }) => {
  const grid = await open(page, server, "choi");
  await grid.settle();
  await expect(grid.element.getByRole("button", { name: "내보내기" })).toHaveCount(await grid.element.getByRole("button", { name: "내보내기", disabled: true }).count());
  await grid.row("ord-0001").getByText("0001", { exact: true }).click();
  await expect(grid.element).toBeVisible();
  const copied = await grid.element.evaluate((element) => {
    const row = element.querySelector("tbody tr[data-key]");
    const range = document.createRange();
    range.selectNodeContents(row);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    const data = new DataTransfer();
    const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data });
    row.dispatchEvent(event);
    return { text: data.getData("text/plain"), handled: event.defaultPrevented };
  });
  expect(copied).toEqual({ text: "", handled: true });
});

test("권한을 잃으면 화면을 비우고 늦은 응답과 저장소에 값을 남기지 않는다", async ({ page, server, demo, context }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.find("0002");
  await grid.settle();
  await grid.check("ord-0002");
  await demo({ delayNextQueryMs: 500 });
  await grid.element.evaluate((element) => {
    element.refresh();
    element.revokeAccess();
  });
  await grid.settle("denied");
  await page.waitForTimeout(700);
  await grid.settle("denied");
  await expect(grid.rows).toHaveCount(0);
  expect(await grid.state()).toMatchObject({ search: "", selection: { all: false, keys: [] } });
  await expect(grid.search).toHaveValue("");
  const stored = await page.evaluate(async () => ({
    local: { ...localStorage },
    session: { ...sessionStorage },
    databases: (await indexedDB.databases()).length,
    url: location.href,
  }));
  expect(stored).toMatchObject({ local: {}, session: {}, databases: 0 });
  expect(stored.url).not.toContain("0002");
  const fresh = await context.newPage();
  const next = await open(fresh, server);
  await next.settle();
  expect(await next.state()).toMatchObject({ search: "", page: 1, selection: { all: false, keys: [] } });
});

test("표시 언어가 달라도 오류 코드는 같다", async ({ page, server, demo }) => {
  await open(page, server);
  const result = await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const seen = [];
    for (const locale of ["ko", "en"]) {
      const container = document.body.appendChild(document.createElement("div"));
      const code = new Promise((resolve) => container.addEventListener("omgr-error", (event) => resolve(event.detail.code)));
      const grid = await createGrid(container, {
        locale,
        columns: [{ key: "code", title: "코드" }],
        loadPage: async () => { throw Object.assign(new Error("내부 주소 http://secret"), { code: "SESSION_EXPIRED" }); },
      });
      seen.push([await code, grid.querySelector(".omgr-status").innerText]);
    }
    return seen;
  });
  expect(result.map(([code]) => code)).toEqual(["SESSION_EXPIRED", "SESSION_EXPIRED"]);
  expect(result[0][1]).not.toBe(result[1][1]);
  expect(JSON.stringify(result)).not.toContain("secret");
});

test("두 표를 따로 해제하고 다시 연결한다", async ({ page, server, demo, traffic }) => {
  await page.goto(`${server}/two.html`);
  const first = new Grid(page, page.locator("omgr-grid").nth(0));
  const second = new Grid(page, page.locator("omgr-grid").nth(1));
  await first.settle();
  await second.settle();
  await first.find("0002");
  await first.settle();
  await first.check("ord-0002");
  expect(await second.state()).toMatchObject({ search: "", selection: { all: false, keys: [] } });
  await expect(second.rows).toHaveCount(30);

  // 조회가 진행 중일 때 떼었다가 다시 붙인다.
  const before = traffic.queries.length;
  await demo({ delayNextQueryMs: 400 });
  await first.element.evaluate((element) => {
    window.changes = 0;
    window.element = element;
    window.home = element.parentElement;
    element.refresh();
  });
  await expect.poll(() => traffic.queries.length).toBe(before + 1);
  await page.evaluate(() => {
    window.element.remove();
    window.home.append(window.element);
  });
  await expect(first.rows).toHaveCount(30);
  await page.waitForTimeout(500);
  expect(await first.state()).toMatchObject({ search: "", selection: { all: false, keys: [] } });
  expect(traffic.queries.length).toBe(before + 2);
  await first.find("0003");
  await expect.poll(() => traffic.queries.length).toBe(before + 3);
  await page.waitForTimeout(150);
  expect(traffic.queries.length).toBe(before + 3);
  await expect(second.rows).toHaveCount(30);
});

test("연결 함수만 바꿔 다른 자료를 표시하고 HTML을 실행하지 않는다", async ({ page, server, demo }) => {
  await open(page, server);
  const result = await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const container = document.body.appendChild(document.createElement("div"));
    const grid = await createGrid(container, {
      columns: [{ key: "name", title: "이름" }],
      rowKey: "id",
      loadPage: async (request) => ({
        rows: [{ id: "a", name: "<img src=x onerror=window.hacked=true>" }],
        total: 1, page: 1, pageSize: request.pageSize, resultId: "r1",
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const found = { status: grid.dataset.status, images: grid.querySelectorAll("img").length, hacked: window.hacked ?? false };
    grid.destroy();
    return { ...found, left: container.children.length };
  });
  expect(result).toEqual({ status: "ready", images: 0, hacked: false, left: 0 });
});

test("좁은 화면에서도 페이지가 가로로 넘치지 않는다", async ({ page, server, demo }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const grid = await open(page, server);
  await grid.settle();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("조회 오류는 서버가 준 추적 번호를, 잘못된 응답은 처음 틀린 자리를 알린다", async ({ page, server, demo }) => {
  await open(page, server);
  const told = await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const busy = (more) => { throw Object.assign(new Error(), { code: "SERVER_BUSY", ...more }); };
    const good = { rows: [{ key: "a" }, { key: "b" }], total: 2, page: 1, pageSize: 30, resultId: "r" };
    const answers = [() => busy({ requestId: "test-incident-42" }), () => busy({}), () => ({ ...good, rows: {} }), () => ({ ...good, rows: [{ key: "a" }, null] }), () => ({ ...good, resultId: undefined }), () => null];
    const seen = [];
    for (const paging of ["pages", "infinite"]) {
      for (const answer of answers) {
        const container = document.body.appendChild(document.createElement("div"));
        const found = new Promise((resolve) => container.addEventListener("omgr-error", ({ detail }) => resolve(detail)));
        const grid = await createGrid(container, { paging, height: 200, columns: [{ key: "key", title: "키" }], loadPage: async () => answer() });
        const { code, requestId, path = null } = await found;
        seen.push([code, typeof requestId === "number" ? "번호" : requestId, path]);
        grid.destroy();
      }
    }
    return seen;
  });
  const wrong = (path) => ["RESPONSE_INVALID", "번호", path];
  const expected = [["SERVER_BUSY", "test-incident-42", null], ["SERVER_BUSY", "번호", null], wrong("loadPage.rows"), wrong("loadPage.rows[1]"), wrong("loadPage.resultId"), wrong("loadPage")];
  expect(told).toEqual([...expected, ...expected]);
});

test("상세에서 돌아오면 열었던 셀에 초점이 간다", async ({ page, server, demo }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.find("0001");
  await expect(grid.rows).toHaveCount(1);
  await grid.settle();
  await grid.row("ord-0001").locator("td").nth(1).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#detail-fields")).toContainText("0001");
  await page.getByRole("button", { name: "목록으로" }).click();
  await grid.settle();
  await expect(grid.row("ord-0001").locator("td").nth(1)).toBeFocused();
  // 저장해 두는 상태에는 싣지 않는다.
  expect(await grid.state()).not.toHaveProperty("cell");
});

test("돌아갈 행이 없으면 첫 셀로 가고, 쓰고 있는 입력칸의 초점은 뺏지 않는다", async ({ page, server, demo }) => {
  await open(page, server);
  const places = await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    document.body.innerHTML = '<input id="field"><div id="own"></div>';
    const base = { rowKey: "key", rows: ["a", "b", "c"].map((key) => ({ key, name: key })), columns: [{ key: "key", title: "키" }, { key: "name", title: "이름" }] };
    let state;
    const source = await createGrid(document.querySelector("#own"), { ...base, openDetail: (request) => { state = request.state; } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    source.focusCell(1, 1);
    await source.openDetail("b");
    source.destroy();
    const seen = [state.cell];
    for (const [rows, busy] of [[base.rows, false], [base.rows.filter(({ key }) => key !== "b"), false], [base.rows, true]]) {
      document.activeElement.blur();
      if (busy) document.querySelector("#field").focus();
      const grid = await createGrid(document.querySelector("#own"), { ...base, rows, initialState: state });
      await new Promise((resolve) => setTimeout(resolve, 100));
      seen.push(document.activeElement.id || document.activeElement.dataset.focus);
      grid.destroy();
    }
    return seen;
  });
  expect(places).toEqual([{ key: "b", column: "name" }, "cell:b:name", "cell:a:name", "field"]);
});
