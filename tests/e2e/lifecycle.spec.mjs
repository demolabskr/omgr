// 해제, 늦은 응답과 권한 변경이 겹칠 때의 회귀 시험. 연결 함수를 화면 안에서 직접 다룬다.
import { readFileSync } from "node:fs";
import { expect, Grid, open, test } from "./fixtures.mjs";

test.beforeEach(async ({ page, server }) => {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    document.body.replaceChildren();
    window.sleep = (time) => new Promise((resolve) => setTimeout(resolve, time));
    window.calls = [];
    window.make = (options = {}) => {
      const container = document.body.appendChild(document.createElement("div"));
      return createGrid(container, {
        columns: [{ key: "name", title: "이름" }, { key: "secret", title: "비공개" }],
        filters: [{ key: "kind", label: "종류", options: [{ value: "a", label: "가" }] }],
        loadPage: async (request) => {
          window.calls.push(request);
          return { rows: [{ key: "k1", name: "하나", secret: "s" }], total: 1, page: 1, pageSize: 30, resultId: "r" };
        },
        ...options,
      });
    };
  });
});

test("회수한 권한은 떼었다가 다시 붙여도 돌아오지 않는다", async ({ page, demo }) => {
  const result = await page.evaluate(async () => {
    const grid = await window.make();
    const home = grid.parentElement;
    await window.sleep(50);
    grid.setFilter("kind", "고객-1");
    await window.sleep(50);
    grid.setPermissions({ read: false });
    grid.remove();
    const before = window.calls.length;
    home.append(grid);
    await window.sleep(50);
    const denied = [grid.dataset.status, window.calls.length - before];
    grid.restoreAccess();
    await window.sleep(50);
    const seen = [grid.dataset.status, grid.innerHTML.includes("고객-1")];
    // 떼어 둔 동안 회수해도 적용한다.
    grid.remove();
    grid.revokeAccess();
    home.append(grid);
    await window.sleep(50);
    const detached = grid.dataset.status;
    // 조회 권한은 restoreAccess()로만 풀린다.
    grid.remove();
    grid.setPermissions({ read: true });
    home.append(grid);
    await window.sleep(50);
    return [...denied, ...seen, detached, grid.dataset.status];
  });
  expect(result).toEqual(["denied", 0, "ready", false, "denied", "denied"]);
});

test("첫 상태 이벤트에서 떼어도 이전 요청이 남지 않는다", async ({ page, demo }) => {
  const result = await page.evaluate(async () => {
    const signals = [];
    let release;
    const { createGrid } = await import("omgr");
    const container = document.body.appendChild(document.createElement("div"));
    container.addEventListener("omgr-statechange", (event) => event.target.remove(), { once: true });
    const grid = await createGrid(container, {
      columns: [{ key: "name", title: "이름" }],
      loadPage: (request, { signal }) => {
        signals.push(signal);
        return new Promise((resolve) => { release = () => resolve({ rows: [{ key: "k", name: "늦음" }], total: 1, page: 1, pageSize: 30, resultId: "r" }); });
      },
    });
    await window.sleep(30);
    const first = signals.length;
    container.append(grid);
    await window.sleep(30);
    release?.();
    await window.sleep(30);
    return { first, total: signals.length, status: grid.dataset.status };
  });
  expect(result.total - result.first).toBe(1);
  expect(result.first).toBe(0);
  expect(result.status).toBe("ready");
});

test("이전 선택 확인의 늦은 실패가 새 결과를 지우지 않는다", async ({ page, demo }) => {
  const status = await page.evaluate(async () => {
    const rejects = [];
    const grid = await window.make({
      initialState: { version: 1, search: "", filters: {}, sort: null, page: 1, pageSize: 30, selectedKeys: ["k1"] },
      verifySelection: () => new Promise((_, reject) => rejects.push(reject)),
    });
    await window.sleep(50);
    grid.setSearch("새 검색");
    await window.sleep(50);
    rejects[0](Object.assign(new Error(), { code: "ACCESS_DENIED" }));
    await window.sleep(50);
    return grid.dataset.status;
  });
  expect(status).toBe("ready");
});

test("받는 중에 열 권한을 잃으면 늦게 온 파일을 저장하지 않는다", async ({ page, demo }) => {
  let downloads = 0;
  page.on("download", () => { downloads += 1; });
  await page.evaluate(async () => {
    let columns = ["name", "secret"];
    window.hide = () => { columns = ["name"]; };
    window.starts = 0;
    window.grid = await window.make({
      loadPage: async () => ({ rows: [{ key: "k1", name: "하나" }], total: 1, page: 1, pageSize: 30, resultId: "r", columns }),
      prepareExport: async (request) => ({ confirmationId: "c", count: 1, columns: request.columns }),
      startExport: async () => { window.starts += 1; return { jobId: "j", status: "done" }; },
      getExportStatus: async () => ({ jobId: "j", status: "done" }),
      downloadExport: () => new Promise((resolve) => { window.finish = () => resolve({ blob: new Blob(["x"]), fileName: "x.xlsx" }); }),
    });
  });
  const grid = new Grid(page);
  await grid.settle();
  await grid.element.getByRole("button", { name: "내보내기" }).first().click();
  // 연속으로 눌러도 확인 단계를 건너뛰지 않는다.
  await grid.panel.getByRole("button", { name: "대상 확인" }).dblclick();
  await grid.stage("confirming");
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => window.starts)).toBe(0);
  await grid.panel.getByRole("button", { name: "파일 만들기" }).click();
  await grid.panel.getByRole("button", { name: "받기" }).click();
  await grid.stage("downloading");
  await page.evaluate(() => { window.hide(); window.grid.refresh(); });
  await grid.stage("failed");
  await page.evaluate(() => window.finish());
  await page.waitForTimeout(200);
  expect(downloads).toBe(0);
});

test("선택을 바꿔 쓸모없어진 확인의 권한 오류를 무시한다", async ({ page, demo }) => {
  const result = await page.evaluate(async () => {
    let fail;
    const grid = await window.make({
      initialState: { version: 1, search: "", filters: {}, sort: null, page: 1, pageSize: 30, selectedKeys: ["k1"] },
      verifySelection: () => new Promise((_, reject) => { fail = reject; }),
    });
    await window.sleep(50);
    grid.clearSelection();
    grid.querySelector("tbody input").click();
    fail(Object.assign(new Error(), { code: "ACCESS_DENIED" }));
    await window.sleep(50);
    return [grid.dataset.status, grid.getState().selection.keys];
  });
  expect(result).toEqual(["ready", ["k1"]]);
});

test("내보내기에서 받은 오류 코드도 이벤트에 그대로 싣는다", async ({ page, demo }) => {
  await page.evaluate(async () => {
    window.codes = [];
    document.body.addEventListener("omgr-error", (event) => window.codes.push(event.detail.code));
    await window.make({
      prepareExport: async (request) => ({ confirmationId: "c", count: 1, columns: request.columns }),
      startExport: async () => ({ jobId: "j", status: "failed", code: "ORDER_LOCKED" }),
      getExportStatus: async () => ({}),
      downloadExport: async () => ({}),
    });
  });
  const grid = new Grid(page);
  await grid.settle();
  await grid.element.getByRole("button", { name: "내보내기" }).first().click();
  await grid.panel.getByRole("button", { name: "대상 확인" }).click();
  await grid.panel.getByRole("button", { name: "파일 만들기" }).click();
  await grid.stage("failed");
  expect(await page.evaluate(() => window.codes)).toEqual(["ORDER_LOCKED"]);
});

test("도입한 시스템의 오류 코드를 이벤트에 그대로 싣는다", async ({ page, demo }) => {
  const code = await page.evaluate(async () => {
    const seen = new Promise((resolve) => document.body.addEventListener("omgr-error", (event) => resolve(event.detail.code)));
    await window.make({ loadPage: async () => { throw Object.assign(new Error(), { code: "ORDER_LOCKED" }); } });
    return seen;
  });
  expect(code).toBe("ORDER_LOCKED");
});

test("상세 화면도 복사 권한을 따르고 거부되면 복귀 상태를 버린다", async ({ page, server, demo }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.find("0002");
  await grid.settle();
  await demo({ permissions: { user: "kim", copy: false } });
  await grid.row("ord-0002").getByRole("link").click();
  await expect(page.locator("#detail-fields")).toContainText("0002");
  await expect(page.locator(".detail-amount dd")).toHaveText(/^\d{1,3}(,\d{3})*$/);
  const blocked = await page.evaluate(() => {
    getSelection().selectAllChildren(document.querySelector("#detail-fields"));
    const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true });
    document.querySelector("#detail-fields").dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(blocked).toBe(true);
  await page.goBack();
  await grid.settle();
  await demo({ permissions: { user: "kim", read: false } });
  await grid.row("ord-0002").getByRole("link").click();
  await expect(page.locator("#detail-status")).toContainText("권한");
  await demo({ permissions: { user: "kim", read: true } });
  await page.goBack();
  await grid.settle();
  expect(await grid.state()).toMatchObject({ search: "", selection: { all: false, keys: [] } });
});

test("확인을 기다리는 사이 권한이나 대상이 바뀌면 앞선 허용을 쓰지 않는다", async ({ page, demo }) => {
  const result = await page.evaluate(async () => {
    const opened = [];
    const rows = Array.from({ length: 60 }, (_, index) => ({ key: `k${String(index).padStart(2, "0")}`, name: `이름 ${index}` }));
    const make = () => window.make({ loadPage: undefined, rows, openDetail: ({ key }) => { opened.push(key); } });
    const later = (value = true) => async () => { await window.sleep(30); return value; };
    const first = await make();
    await window.sleep(30);
    first.on("beforeDetail", later());
    first.openDetail("k01");
    first.setPermissions({ detail: false });
    await window.sleep(80);

    const second = await make();
    await window.sleep(30);
    second.on("beforeSelect", later());
    const boxes = second.querySelectorAll("tbody input");
    boxes[0].click();
    second.setPage(2);
    await window.sleep(80);
    const picked = second.getState().selection.keys;

    // 떼어 낸 표에서는 남은 처리기를 부르지 않는다.
    const third = await make();
    await window.sleep(30);
    let called = 0;
    third.on("beforeSelect", later());
    third.on("beforeSelect", () => { called += 1; });
    third.toggleRow("k01");
    third.remove();
    await window.sleep(60);
    return { opened, picked, called };
  });
  expect(result).toEqual({ opened: [], picked: [], called: 0 });
});

test("조회 권한을 되찾으면 이전 자료를 버리고 다시 받는다", async ({ page, demo }) => {
  const result = await page.evaluate(async () => {
    let rows = [{ key: "a", name: "비밀" }, { key: "b", name: "공개" }];
    const grid = await window.make({ loadPage: undefined, loadRows: async () => rows });
    await window.sleep(30);
    grid.revokeAccess();
    rows = [{ key: "b", name: "공개" }];
    grid.restoreAccess();
    await window.sleep(30);
    return [grid.textContent.includes("비밀"), grid.querySelectorAll("tbody tr").length];
  });
  expect(result).toEqual([false, 1]);
});

test("새 탭 열기와 한 셀의 글자 복사도 실행 전 확인을 거친다", async ({ page, context, demo }) => {
  await page.evaluate(async () => {
    window.asked = [];
    const grid = await window.make({ detailHref: ({ key }) => `#/${key}` });
    grid.on("beforeDetail", (event) => { window.asked.push(event.name); return false; });
    grid.on("beforeCopy", (event) => { window.asked.push(event.name); return false; });
  });
  const grid = new Grid(page);
  await grid.settle();
  const link = grid.row("k1").getByRole("link");
  await link.click({ modifiers: ["ControlOrMeta"] });
  await link.click({ button: "middle" });
  await page.waitForTimeout(200);
  expect(context.pages().length).toBe(1);
  const blocked = await grid.row("k1").locator("td").nth(1).evaluate((cell) => {
    getSelection().selectAllChildren(cell);
    const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: new DataTransfer() });
    cell.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(blocked).toBe(true);
  expect(await page.evaluate(() => window.asked)).toEqual(["beforeDetail", "beforeDetail", "beforeCopy"]);
});

test("조회하던 열의 권한을 잃으면 그 조건을 빼고 편집기의 값도 지운다", async ({ page, server, demo }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.element.evaluate((element) => {
    element.setCondition({ key: "contact", op: "endsWith", value: "0-0007" });
  });
  await expect(grid.rows).toHaveCount(1);
  await grid.element.evaluate((element) => element.openConditions());
  await expect(grid.element.getByRole("textbox", { name: "값" })).toHaveValue("0-0007");
  await demo({ permissions: { user: "kim", hidden: ["contact"] } });
  await grid.element.evaluate((element) => element.refresh());
  await expect(grid.rows).toHaveCount(30);
  expect((await grid.state()).condition).toBeNull();
  // 고치던 줄 대신 빈 줄이 남는다.
  await expect(grid.element.getByRole("textbox", { name: "값" })).toHaveValue("");
  await expect(grid.element).not.toContainText("0-0007");
});

test("새 탭의 상세는 같은 사용자로 열린다", async ({ page, server, demo, context }) => {
  const grid = await open(page, server, "park");
  await grid.settle();
  await expect(grid.element).not.toContainText("연락처");
  const [opened] = await Promise.all([
    context.waitForEvent("page"),
    grid.row("ord-0002").getByRole("link").click({ modifiers: ["ControlOrMeta"] }),
  ]);
  await expect(opened.locator("#detail-fields")).toContainText("0002");
  await expect(opened.locator("#detail-fields")).not.toContainText("010-0000");
});

test("처리기 안에서 새 동작을 시작하거나 표를 떼면 앞선 동작은 버린다", async ({ page, demo }) => {
  const result = await page.evaluate(async () => {
    const grid = await window.make();
    await window.sleep(30);
    grid.once("beforeQuery", () => { grid.setSearch("나"); });
    grid.setSearch("가");
    await window.sleep(30);
    const search = grid.getState().search;
    const codes = [];
    document.body.addEventListener("omgr-error", (event) => codes.push(event.detail.code));
    grid.once("beforeSelect", () => { grid.remove(); });
    grid.toggleRow("k1");
    await window.sleep(30);
    return { search, codes };
  });
  expect(result).toEqual({ search: "나", codes: [] });
});

test("확인을 기다리던 즉시 검색은 지운 검색어를 되살리지 않는다", async ({ page, demo }) => {
  await page.evaluate(async () => {
    const grid = await window.make({ loadPage: undefined, rows: [{ key: "a", name: "가" }, { key: "b", name: "나" }], searchDelay: 10 });
    await window.sleep(30);
    // 확인마다 시험이 답할 때까지 기다린다.
    window.asked = [];
    grid.on("beforeQuery", () => new Promise((resolve) => { window.asked.push(resolve); }));
  });
  const grid = new Grid(page);
  const asked = () => page.evaluate(() => window.asked.length);
  await grid.search.fill("가");
  await expect.poll(asked).toBe(1);
  await grid.search.fill("");
  await expect.poll(asked).toBe(2);
  // 밀린 확인이 나중에 답해도 검색하지 않는다.
  await page.evaluate(async () => {
    window.asked[1]();
    await window.sleep(0);
    window.asked[0]();
    await window.sleep(0);
  });
  expect((await grid.state()).search).toBe("");
  await expect(grid.rows).toHaveCount(2);
});

test("다시 받은 답을 반영하지 못하면 까닭을 알리고, 답이 없는 조회는 다음 조회를 막지 않는다", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    let mode = "good";
    let calls = 0;
    const page = { rows: [{ key: "k1", name: "하나" }], total: 1, page: 1, pageSize: 30, resultId: "r" };
    const failures = [];
    const lost = [];
    window.addEventListener("unhandledrejection", (event) => lost.push(String(event.reason)));
    const grid = await createGrid(document.body.appendChild(document.createElement("div")), {
      columns: [{ key: "name", title: "이름" }],
      // JSON으로 옮길 수 없는 건수는 답을 옮기다가 던진다. 끝나지 않는 답은 중단 신호도 듣지 않는다.
      loadPage: async () => (calls += 1) && (mode === "stuck" ? new Promise(() => {}) : { ...page, total: mode === "bad" ? 1n : 1 }),
    });
    grid.on("error", ({ code }) => failures.push(code));
    await window.sleep(50);
    mode = "bad";
    grid.setConnection("offline");
    grid.setConnection("online");
    await window.sleep(200);
    const status = grid.dataset.status;
    mode = "good";
    grid.refresh();
    await window.sleep(100);
    const again = grid.dataset.status;
    mode = "stuck";
    grid.setConnection("offline");
    grid.setConnection("online");
    await window.sleep(50);
    // 답이 오지 않는 조용한 조회를 보통의 조회가 대신하면 그 뒤의 조용한 조회도 이어진다.
    mode = "good";
    grid.refresh();
    await window.sleep(50);
    const before = calls;
    grid.setConnection("offline");
    grid.setConnection("online");
    await window.sleep(50);
    const quiet = calls - before;
    grid.destroy();
    return { status, again, failures: failures.length > 0, lost, quiet };
  });
  expect(result).toEqual({ status: "failed", again: "ready", failures: true, lost: [], quiet: 1 });
});

test("getState로 받은 것을 고쳐도 표의 고정은 바뀌지 않는다", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const grid = await window.make({ loadPage: undefined, rows: ["a", "b", "c"].map((key) => ({ key, name: key })), settings: {} });
    await window.sleep(30);
    grid.pinRows(["b"], "top");
    const { pins } = grid.getState().layout;
    pins.top.push("c");
    pins.bottom.push("a");
    pins.collapsed = true;
    grid.refresh();
    await window.sleep(30);
    return grid.getState().layout.pins;
  });
  expect(result).toMatchObject({ top: ["b"], bottom: [], collapsed: false });
});

test("setRows로 준 자료는 새로 고칠 때까지 쓰고 찾은 이름은 다른 표로 넘어가지 않는다", async ({ page, demo }) => {
  const result = await page.evaluate(async () => {
    const searchOptions = async () => [{ value: "u1", label: "비공개 이름" }];
    const options = { loadPage: undefined, loadRows: async () => [{ key: "a", name: "u1" }], columns: [{ key: "name", title: "담당자", type: "user", searchOptions }] };
    const first = await window.make(options);
    await window.sleep(30);
    first.setRows([{ key: "b", name: "u1" }, { key: "c", name: "u2" }]);
    await window.sleep(30);
    const given = first.querySelectorAll("tbody tr").length;
    first.refresh();
    await window.sleep(30);
    const loaded = first.querySelectorAll("tbody tr").length;
    first.openConditions();
    const change = (element, value) => {
      element.value = value;
      element.dispatchEvent(new Event(element.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    };
    change(first.querySelector(".omgr-condition-column"), "name");
    const search = first.querySelector(".omgr-picker input");
    search.focus();
    change(search, "비");
    await window.sleep(400);
    const found = first.textContent.includes("비공개 이름");
    const second = await window.make(options);
    await window.sleep(30);
    second.setCondition({ key: "name", op: "in", values: ["u1"] });
    await window.sleep(30);
    return { given, loaded, found, leaked: second.textContent.includes("비공개 이름") };
  });
  expect(result).toEqual({ given: 2, loaded: 1, found: true, leaked: false });
});

test("서버가 권한을 거절한 표는 다시 붙여도 처음에 준 검색어로 돌아가지 않는다", async ({ page, demo }) => {
  const result = await page.evaluate(async () => {
    let denied = false;
    const searches = [];
    const grid = await window.make({
      initialState: { version: 1, search: "고객-7", filters: {}, sort: null, page: 1, pageSize: 30, selectedKeys: [] },
      loadPage: async (request) => {
        searches.push(request.search);
        if (denied) throw Object.assign(new Error(), { code: "ACCESS_DENIED" });
        return { rows: [{ key: "k1", name: "하나" }], total: 1, page: 1, pageSize: 30, resultId: "r" };
      },
    });
    await window.sleep(30);
    denied = true;
    grid.refresh();
    await window.sleep(30);
    denied = false;
    const home = grid.parentElement;
    grid.remove();
    home.append(grid);
    grid.restoreAccess();
    await window.sleep(30);
    return { searches, status: grid.dataset.status };
  });
  expect(result).toEqual({ searches: ["고객-7", "고객-7", ""], status: "ready" });
});

test("앱의 명령이 표의 옵션을 바꿔도 해제한 화면을 다시 그리지 않는다", async ({ page }) => {
  const failures = [];
  page.on("pageerror", (error) => failures.push(error.message));
  await page.evaluate(async () => {
    window.grid = await window.make({ toolbar: { items: ["swap"] }, commands: { swap: { label: "바꾸기", run: () => window.grid.setOptions({ label: "새 이름", density: "compact" }) } } });
  });
  const button = page.getByRole("button", { name: "바꾸기" });
  await button.click();
  await expect(page.locator("omgr-grid")).toHaveAttribute("data-status", "ready");
  await page.waitForTimeout(100);
  expect(failures).toEqual([]);
  await expect(button).toBeEnabled();
});

test("README의 배열 예제를 그대로 옮긴 표에서 행을 고를 수 있다", async ({ page }) => {
  const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
  const [, options] = /createGrid\(document\.querySelector\("#orders"\), (\{.*?\n\})\);/s.exec(readme);
  expect(options).toContain("rows: [");
  await page.evaluate(async (text) => {
    const { createGrid } = await import("omgr");
    window.grid = await createGrid(document.body, new Function(`return (${text})`)());
  }, options);
  await expect(page.locator("omgr-grid tbody tr[data-key]")).toHaveCount(2);
  await expect(page.locator("omgr-grid")).toHaveAttribute("data-status", "ready");
  await page.locator("omgr-grid tbody input[type=checkbox]").first().check();
  expect(await page.evaluate(() => window.grid.getState().selection.keys)).toEqual(["A-001"]);
});

test("열과 표시 개수가 바뀐 뒤에도 저장해 둔 상태로 화면이 열린다", async ({ page }) => {
  const seen = await page.evaluate(async () => {
    const state = { version: 2, search: "하나", filters: {}, condition: null, sort: [{ key: "gone", direction: "desc" }], page: 1, pageSize: 30, selection: { all: false, keys: [] } };
    const look = async (initialState) => {
      const grid = await window.make({ initialState, pageSizes: [10], pageSize: 10, loadPage: async (request) => { window.calls.push(request); return { rows: [{ key: "k1", name: "하나" }], total: 1, page: 1, pageSize: request.pageSize, resultId: "r" }; } });
      await window.sleep(50);
      const { search, sort, pageSize } = grid.getState();
      const found = [grid.dataset.status, search, sort, pageSize, grid.textContent.includes("저장해 둔 화면에서 지금 쓸 수 없는 정렬이나 표시 개수는")];
      grid.destroy();
      return found;
    };
    const opened = [await look(state), await look({ ...state, sort: [], pageSize: 10 })];
    const before = window.calls.length;
    opened.push(await look({ ...state, sort: [], pageSize: 10, condition: { key: "gone", op: "equals", value: "1" } }));
    const refused = await window.make({ initialState: { ...state, version: 3 } }).catch(({ code, path }) => [code, path]);
    return { opened, asked: window.calls.length - before, refused: refused[0] };
  });
  expect(seen).toEqual({ opened: [["ready", "하나", [], 10, true], ["ready", "하나", [], 10, false], ["invalidQuery", "하나", [], 10, false]], asked: 0, refused: "OPTION_INVALID" });
});

test("만드는 중에 신호를 끊으면 표를 붙이지 않고 같은 자리에 새 표만 남는다", async ({ page }) => {
  const seen = await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const box = document.body.appendChild(document.createElement("div"));
    const asked = [];
    let go;
    const options = (name) => ({ columns: [{ key: "key", title: "키" }], loadPage: async () => { asked.push(name); return { rows: [{ key: name }], total: 1, page: 1, pageSize: 30, resultId: "r" }; } });
    const held = { id: "acme.held", version: "1.0.0", setup: () => new Promise((resolve) => { go = resolve; }) };
    const controller = new AbortController();
    const first = createGrid(box, { ...options("first"), plugins: [held] }, { signal: controller.signal }).catch((error) => error.name);
    await window.sleep(30);
    controller.abort();
    const name = await first;
    const veil = document.querySelectorAll(".omgr-veil").length;
    await createGrid(box, options("second"), { signal: new AbortController().signal });
    go?.();
    await window.sleep(80);
    const early = await createGrid(box, options("third"), { signal: AbortSignal.abort("그만") }).catch((error) => error);
    return { held: typeof go, name, veil, early, asked, grids: box.querySelectorAll("omgr-grid").length };
  });
  expect(seen).toEqual({ held: "function", name: "AbortError", veil: 0, early: "그만", asked: ["second"], grids: 1 });
});

/** 문서에만 보안 정책을 붙인다. */
async function under(page, server, policy) {
  await page.route(`${server}/csp.html`, (route) => route.fulfill({ contentType: "text/html", headers: { "content-security-policy": policy }, body: '<!doctype html><link rel="stylesheet" href="/dist/omgr.css"><div id="own"></div>' }));
  await page.goto(`${server}/csp.html`);
  return page.evaluate(async () => {
    const { createGrid } = await import("/dist/index.js");
    try {
      window.grid = await createGrid(document.querySelector("#own"), { columns: [{ key: "key", title: "키" }], rows: [{ key: "a" }], exporting: { formats: ["csv"] } });
      return "ok";
    } catch ({ code, cause }) {
      return [code, cause !== undefined];
    }
  });
}

test("보안 정책이 엔진을 막은 것과 받지 못한 것을 구별한다", async ({ page, server }) => {
  const guide = readFileSync(new URL("../../docs/getting-started.md", import.meta.url), "utf8");
  const policy = /^Content-Security-Policy: (.+)$/m.exec(guide)[1];
  const broken = [];
  const hear = (message) => { if (message.type() === "error") broken.push(message.text()); };
  page.on("console", hear);
  expect(await under(page, server, policy)).toBe("ok");
  await expect(page.locator("#own tr[data-key]")).toHaveCount(1);
  await page.evaluate(() => window.grid.openExport());
  const panel = page.locator("#own .omgr-export");
  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: "파일 만들기" }).click();
  expect((await download).suggestedFilename()).toMatch(/\.csv$/);
  expect(broken).toEqual([]);
  page.off("console", hear);
  expect(await under(page, server, policy.replace(" 'wasm-unsafe-eval'", ""))).toEqual(["ENGINE_FAILED", true]);
  await page.route("**/omgr_web_bg.wasm", (route) => route.abort());
  expect(await under(page, server, policy)).toEqual(["NETWORK_ERROR", true]);
});

test("답의 건수가 틀리면 그 답의 행으로 고치던 값을 충돌로 만들지 않는다", async ({ page, demo }) => {
  const result = await page.evaluate(async () => {
    const answer = { rows: [{ key: "k1", name: "하나", v: 1 }], total: 1, page: 1, pageSize: 30, resultId: "r", permissions: { edit: true } };
    let next = answer;
    const grid = await window.make({ columns: [{ key: "name", title: "이름", editable: true }], loadPage: async () => next, editing: { when: "manual", version: "v", save: async () => ({ results: [] }) } });
    const failures = [];
    grid.on("error", ({ code, path }) => failures.push([code, path]));
    await window.sleep(50);
    grid.setCells([{ key: "k1", column: "name", value: "고침" }]);
    // 조용한 조회와 보통의 조회 모두 틀린 답을 쓰지 않는다.
    next = { ...answer, rows: [{ key: "k1", name: "남이 고침", v: 2 }], total: -1 };
    grid.setConnection("offline");
    grid.setConnection("online");
    await window.sleep(50);
    const quiet = grid.getChanges()[0];
    grid.refresh();
    await window.sleep(50);
    const plain = grid.getChanges()[0];
    next = answer;
    grid.refresh();
    await window.sleep(50);
    return { quiet: [quiet.state, quiet.before.name], plain: [plain.state, plain.before.name], status: grid.dataset.status, failures };
  });
  expect(result).toEqual({ quiet: ["idle", "하나"], plain: ["idle", "하나"], status: "ready", failures: [["RESPONSE_INVALID", "loadPage.total"], ["RESPONSE_INVALID", "loadPage.total"]] });
});

test("여러 셀 가운데 옮겨 적을 수 없는 판이 있으면 하나도 바꾸지 않는다", async ({ page, demo }) => {
  const result = await page.evaluate(async () => {
    const grid = await window.make({
      columns: [{ key: "name", title: "이름", editable: true }], editing: { when: "manual", version: "v", undo: true, save: async () => ({ results: [] }) },
      loadPage: async () => ({ rows: [{ key: "a", name: "1", v: 1 }, { key: "b", name: "2", v: 2n }], total: 2, page: 1, pageSize: 30, resultId: "r", permissions: { edit: true } }),
    });
    await window.sleep(50);
    let thrown = null;
    try {
      grid.setCells([{ key: "a", column: "name", value: "가" }, { key: "b", column: "name", value: "나" }]);
    } catch (error) {
      thrown = error.name;
    }
    return { thrown, changes: grid.getChanges().length, history: grid.getHistory().undo };
  });
  expect(result).toMatchObject({ thrown: "TypeError", changes: 0 });
});

test("늦게 끝난 상세는 다음에 연 상세를 대신하지 않고, 멈춘 뒤에 같은 행을 다시 연다", async ({ page, demo }) => {
  const result = await page.evaluate(async () => {
    const answers = [];
    const opened = [];
    const grid = await window.make({
      columns: [{ key: "name", title: "이름" }],
      loadPage: async () => ({ rows: ["a", "b"].map((key) => ({ key, name: key })), total: 2, page: 1, pageSize: 30, resultId: "r" }),
      // 중단 신호를 듣지 않는 앱
      openDetail: ({ key }) => new Promise((resolve) => { answers.push({ key, resolve }); }),
    });
    grid.on("detail", ({ key }) => opened.push(key));
    await window.sleep(50);
    grid.openDetail("a");
    grid.openDetail("b");
    answers[1].resolve();
    await window.sleep(0);
    answers[0].resolve();
    await window.sleep(0);
    const switched = [...opened];
    grid.openDetail("a");
    grid.pause();
    // 멈추기 전에 연 것은 연 것이다.
    answers[2].resolve();
    await window.sleep(0);
    grid.resume();
    await window.sleep(50);
    grid.openDetail("a");
    grid.pause();
    grid.resume();
    await window.sleep(50);
    grid.openDetail("a");
    return { switched, opened: opened.slice(1), asked: answers.map(({ key }) => key) };
  });
  expect(result).toEqual({ switched: ["b"], opened: ["a"], asked: ["a", "b", "a", "a", "a"] });
});

test("다시 붙일 때 쓰려고 보관한 엔진은 표를 없애거나 권한을 잃으면 한 번만 비운다", async ({ page, demo }) => {
  const result = await page.evaluate(async () => {
    const { imports } = JSON.parse(document.querySelector("script[type=importmap]").textContent);
    const engine = await import(new URL("./wasm/omgr_web.js", new URL(imports.omgr, document.baseURI)).href);
    const freed = {};
    for (const name of ["EditCore", "HistoryCore", "JobCore"]) {
      const { free } = engine[name].prototype;
      freed[name] = 0;
      engine[name].prototype.free = function release() {
        freed[name] += 1;
        return free.call(this);
      };
    }
    const count = () => Object.values(freed);
    const make = async () => {
      const grid = await window.make({
        columns: [{ key: "name", title: "이름", editable: true }], editing: { when: "manual", undo: true, save: async () => ({ results: [] }) },
        loadPage: async () => ({ rows: [{ key: "k1", name: "하나" }], total: 1, page: 1, pageSize: 30, resultId: "r", permissions: { edit: true } }),
        jobs: { list: async () => ({ jobs: [] }) },
      });
      await window.sleep(50);
      grid.setCells([{ key: "k1", column: "name", value: "고침" }]);
      return grid;
    };
    const first = await make();
    const home = first.parentElement;
    first.remove();
    const detached = count();
    home.append(first);
    await window.sleep(50);
    const kept = first.getChanges().length;
    first.destroy();
    const destroyed = count();
    const second = await make();
    second.remove();
    second.revokeAccess();
    const revoked = count();
    second.destroy();
    return { detached, kept, destroyed, revoked, end: count() };
  });
  expect(result).toEqual({ detached: [0, 0, 0], kept: 1, destroyed: [1, 1, 1], revoked: [2, 2, 2], end: [2, 2, 2] });
});

test("확인 창을 연 채로 언어를 바꾸면 그 일은 그만두고 다음 일을 할 수 있다", async ({ page, demo }) => {
  await page.evaluate(async () => {
    window.grid = await window.make({
      columns: [{ key: "name", title: "이름", editable: true }, { key: "fixed", title: "고정" }], editing: { when: "manual", paste: true, save: async () => ({ results: [] }) },
      loadPage: async () => ({ rows: [{ key: "k1", name: "하나", fixed: "그대로" }], total: 1, page: 1, pageSize: 30, resultId: "r", permissions: { edit: true } }),
    });
    await window.sleep(50);
  });
  const dialog = page.locator("omgr-grid dialog[open]");
  const paste = () => page.evaluate(() => { window.pasted = null; window.grid.focusCell(0, 0); window.grid.paste("가\t나").then((count) => { window.pasted = count; }); });
  await paste();
  await expect(dialog).toHaveCount(1);
  await page.evaluate(() => window.grid.setLocale("en"));
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.pasted)).toBe(0);
  await paste();
  await expect(dialog).toHaveCount(1);
  await dialog.locator(".omgr-primary").click();
  await expect.poll(() => page.evaluate(() => window.pasted)).toBe(1);
});
