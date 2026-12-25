// 기능·행·셀 권한, 권한 변경, 마스킹, 원문 열람, 감사와 보관
import { expect, Grid, open, test } from "./fixtures.mjs";

/** 빈 화면에 표 하나를 만든다. 함수가 든 옵션도 보낼 수 있도록 글자로 옮긴 식을 만든다. */
async function make(page, server, options, { status = "ready", before = "" } = {}) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([text, before]) => {
    const { createGrid } = await import("omgr");
    document.body.innerHTML = '<main id="box"></main>';
    Object.assign(document.querySelector("#box").style, { width: "1200px", maxWidth: "none", margin: 0, padding: 0 });
    window.ran = [];
    window.failures = [];
    window.audits = [];
    document.addEventListener("omgr-error", (event) => window.failures.push(event.detail.code));
    new Function(before)();
    window.grid = await createGrid(document.querySelector("#box"), new Function(`return (${text})`)());
  }, [options, before]);
  const grid = new Grid(page);
  await grid.settle(status);
  return grid;
}

const rows = (count) => `Array.from({ length: ${count} }, (_, at) => ({ key: "k" + (at + 1), name: "이름 " + (at + 1), phone: "010-1234-000" + (at + 1), size: at + 1 }))`;
const columns = '[{ key: "name", title: "이름" }, { key: "phone", title: "전화", mask: "phone" }, { key: "size", title: "수량", type: "number" }]';
const table = (extra = "", count = 6) => `{ rows: ${rows(count)}, columns: ${columns}, pageSize: 10, audit: (entry) => { audits.push(entry); }, auditTargets: true, ${extra} }`;
/** 서버처럼 가려서 보내는 자료. 원문은 `secrets`에만 있다. */
const SERVER = `
  window.secrets = Object.fromEntries(Array.from({ length: 6 }, (_, at) => ["k" + (at + 1), "010-1234-000" + (at + 1)]));
  window.answer = {};
  window.asked = [];
  window.loadPage = async (request) => {
    asked.push(request);
    const rows = Object.keys(secrets).map((key, at) => ({ key, name: "이름 " + (at + 1), phone: "010-****-000" + (at + 1), size: at + 1 }));
    return { rows, total: 6, page: request.page, pageSize: request.pageSize, resultId: "r1", ...answer };
  };
  window.revealed = [];
  window.load = async (request) => { revealed.push(request); return { values: request.cells.map((cell) => ({ ...cell, value: secrets[cell.key] })) }; };
`;
const remote = (extra = "") => `{ loadPage, columns: ${columns}, pageSize: 10, audit: (entry) => { audits.push(entry); }, auditTargets: true, ${extra} }`;
const cell = (grid, key, column) => grid.row(key).locator("td").nth(column);
const call = (page, run, ...args) => page.evaluate(run, ...args);
const eye = (grid, key) => grid.row(key).locator(".omgr-reveal");
const notice = (grid) => grid.element.locator(".omgr-notice");
const audits = (page, action) => call(page, (name) => window.audits.filter((entry) => entry.action === name).map(({ result, count, scope, reason, code }) => ({ result, count, scope, reason, code })), action);

/** 복사 이벤트를 직접 보내 클립보드에 넣은 글자를 읽는다. */
const copied = (page) => call(page, () => {
  const data = new DataTransfer();
  document.activeElement.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }));
  return data.getData("text/plain");
});

test("금지한 기능은 단추, 단축키와 API에서 함께 막힌다", async ({ page, server }) => {
  const grid = await make(page, server, table(`
    toolbar: { items: ["sortAscending", "conditions", "ok", "no", "copy", "export"] },
    commands: { ok: { label: "되는 일", run: () => ran.push("ok") }, no: { label: "막은 일", run: () => ran.push("no") } },
    permissions: { search: false, sort: false, filter: false, commands: { no: false } },
    keys: { "Mod+J": "no", "Mod+K": "sortAscending" },
    prepareExport: async () => ({}), startExport: async () => ({}), getExportStatus: async () => ({}), downloadExport: async () => ({}),
    filters: [{ key: "name", label: "이름", options: [{ value: "이름 1", label: "이름 1" }] }]`));
  await expect(grid.element.locator(".omgr-toolbar")).toBeHidden();
  await expect(grid.element.locator("[data-command]:visible")).toHaveText(["되는 일", "복사", "엑셀 내보내기"]);
  await expect(grid.element.locator(".omgr-sort").first()).toBeDisabled();
  await cell(grid, "k2", 1).click();
  await page.keyboard.press("ControlOrMeta+j");
  await page.keyboard.press("ControlOrMeta+k");
  const refusals = await call(page, () => ["setSearch", "setSort", "setFilter", "setCondition"].map((name) => {
    const args = { setSearch: ["이름"], setSort: ["name", "desc"], setFilter: ["name", "이름 1"], setCondition: [{ key: "name", op: "equals", value: "이름 1" }] }[name];
    try { window.grid[name](...args); return null; } catch (error) { return error.code; }
  }));
  expect(refusals).toEqual(Array(4).fill("ACCESS_DENIED"));
  expect(await call(page, () => [window.grid.runCommand("no"), window.grid.runCommand("ok"), window.ran])).toEqual([false, true, ["ok"]]);
  expect((await audits(page, "command")).map(({ result, scope }) => [result, scope])).toEqual([["denied", "no"], ["denied", "sortAscending"], ["denied", "no"], ["done", "ok"]]);
  // 다시 허용하면 자리가 돌아온다.
  await call(page, () => window.grid.setPermissions({ search: true, commands: { no: true } }));
  await grid.settle();
  await expect(grid.search).toBeVisible();
  await expect(grid.element.locator("[data-command=no]")).toBeVisible();
});

test("행과 셀의 판정이 링크, 선택, 복사와 명령에 함께 적용된다", async ({ page, server }) => {
  const grid = await make(page, server, table(`
    detailHref: ({ key }) => "#/" + key, rowClick: "detail", openDetail: ({ key }) => { ran.push(key); },
    commands: { approve: { label: "승인", run: ({ keys }) => ran.push(keys.join()) } }, toolbar: { items: ["approve"] },
    can: ({ action, key, column, row }) => {
      if (row && row.phone.includes("1234")) ran.push("원문이 넘어갔다");
      if (action === "detail" || action === "select") return key !== "k2";
      if (action === "copy") return !(key === "k3" && column === "size");
      return action !== "approve" || row.size !== 4;
    }`));
  await expect(grid.row("k1").locator(".omgr-detail-link")).toHaveCount(1);
  await expect(grid.row("k2").locator(".omgr-detail-link")).toHaveCount(0);
  await expect(grid.row("k2").getByRole("checkbox")).toBeDisabled();
  await cell(grid, "k2", 3).click();
  await cell(grid, "k1", 3).click();
  expect(await call(page, () => window.ran)).toEqual(["k1"]);

  // 고를 수 없는 행만 남으면 머리글은 다 고른 것으로 보이고, 한 번 더 누르면 풀린다.
  const all = grid.element.locator("thead input");
  await all.click();
  expect((await grid.state()).selection.keys).toEqual(["k1", "k3", "k4", "k5", "k6"]);
  await expect(all).toBeChecked();
  await expect(grid.element.locator("[data-command=approve]")).toBeDisabled();
  await grid.check("k4");
  await expect(grid.element.locator("[data-command=approve]")).toBeEnabled();
  await call(page, () => window.grid.clearSelection());

  await cell(grid, "k3", 1).click({ position: { x: 100, y: 5 }, modifiers: [] });
  await call(page, () => { window.ran.length = 0; });
  await cell(grid, "k3", 2).focus();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  expect(await copied(page)).toBe("010-****-0003\t\n010-****-0004\t4");
  await expect(notice(grid)).toContainText("셀 1개는 비워 두고");
  await cell(grid, "k3", 3).focus();
  await page.keyboard.press("Escape");
  await cell(grid, "k3", 3).focus();
  expect(await copied(page)).toBe("");
  await expect(notice(grid)).toHaveText("고른 셀은 복사할 수 없습니다.");
  expect((await audits(page, "copy")).map(({ result, count }) => [result, count])).toEqual([["partial", 3], ["denied", 0]]);
  expect(await call(page, () => window.ran.includes("원문이 넘어갔다"))).toBe(false);
});

test("판정 함수가 던지거나 참이 아닌 값을 돌려주면 막는다", async ({ page, server }) => {
  const grid = await make(page, server, table('detailHref: ({ key }) => "#/" + key, can: ({ action, key }) => { if (key === "k1") throw new Error("비밀"); return action === "detail" ? "yes" : true; }'));
  await expect(grid.element.locator(".omgr-detail-link")).toHaveCount(0);
  await expect(grid.row("k1").getByRole("checkbox")).toBeDisabled();
  await expect(grid.row("k2").getByRole("checkbox")).toBeEnabled();
  expect(await call(page, () => [...new Set(window.failures)])).toEqual(["HANDLER_FAILED"]);
});

test("브라우저 처리에서도 원문이 화면, 속성, 검색과 클립보드에 없다", async ({ page, server }) => {
  const grid = await make(page, server, table('storage: { user: "u", menu: "mask" }, settings: { columns: true }, panel: { items: ["detail"], open: "detail" }'));
  await expect(cell(grid, "k1", 2)).toHaveText("010-****-0001");
  await cell(grid, "k1", 2).click();
  await expect(grid.element.locator(".omgr-panel-body")).toContainText("010-****-0001");
  expect(await copied(page)).toBe("010-****-0001");
  expect(await call(page, () => document.documentElement.outerHTML.includes("1234") || JSON.stringify({ ...localStorage, ...sessionStorage }).includes("1234"))).toBe(false);
  // 원문으로 찾으면 결과 건수로 알아낼 수 있다.
  await grid.find("1234");
  await grid.settle("noMatch");
  await grid.find("0003");
  await grid.settle();
  expect(await grid.keys()).toEqual(["k3"]);
  // 떼었다 붙여도, 자료를 바꿔도 같다.
  await call(page, () => { const { parentNode } = window.grid; window.grid.remove(); parentNode.append(window.grid); });
  await grid.settle();
  await call(page, () => window.grid.setRows([{ key: "n", name: "새 이름", phone: "010-1234-9999", size: 1 }, { key: "x", name: "이상한 값", phone: "전화 없음 1234", size: 2 }]));
  await expect(cell(grid, "n", 2)).toHaveText("010-****-9999");
  await expect(cell(grid, "x", 2)).toHaveText("******");
  expect(await call(page, async () => {
    const { mask } = await import("omgr");
    return [await mask("name", "김가상"), await mask({ kind: "custom", keep: { end: 5 } }, "0000-4821"), await mask("email", null), await mask("secret", "값").catch(({ code }) => code)];
  })).toEqual(["김*상", expect.stringMatching(/^\*+-4821$/), null, "OPTION_INVALID"]);
});

test("서버가 가린 셀을 알리면 그 셀만 가린 것으로 본다", async ({ page, server }) => {
  const grid = await make(page, server, remote("reveal: { load }"), { before: `${SERVER} answer.masked = { k1: ["phone"] };` });
  await expect(eye(grid, "k1")).toHaveCount(1);
  await expect(eye(grid, "k2")).toHaveCount(0);
  // 알리지 않으면 규칙이 있는 열을 모두 가린 것으로 본다.
  await call(page, () => { delete window.answer.masked; window.grid.refresh(); });
  await expect(eye(grid, "k2")).toHaveCount(1);
});

test("사유와 인증을 거친 셀만 정한 시간 동안 열린다", async ({ page, server }) => {
  await page.clock.install();
  const grid = await make(page, server, remote(`reveal: { load, reason: "required", seconds: 30, verify: async () => { if (window.refuse) throw Object.assign(new Error(), { code: "ACCESS_DENIED" }); return { proof: "p1" }; } }`), { before: SERVER });
  const dialog = grid.element.getByRole("dialog", { name: "원문 보기" });
  await eye(grid, "k1").click();
  await dialog.getByRole("button", { name: "보기" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("열람 사유를 적어 주세요.");
  await dialog.getByRole("textbox").fill("문의 확인");
  await call(page, () => { window.refuse = true; });
  await page.keyboard.press("Enter");
  await expect(notice(grid)).toHaveText("이 값의 원문은 볼 수 없습니다.");
  await expect(cell(grid, "k1", 2)).toHaveText("010-****-0001");
  expect(await call(page, () => window.revealed.length)).toBe(0);

  // 인증에 실패해도 표는 그대로다. 앞서 적은 사유를 채워 둔다.
  await grid.settle();
  await call(page, () => { window.refuse = false; });
  await eye(grid, "k1").click();
  await expect(dialog.getByRole("textbox")).toHaveValue("문의 확인");
  await page.keyboard.press("Enter");
  await expect(cell(grid, "k1", 2)).toHaveText("010-1234-0001");
  await expect(cell(grid, "k2", 2)).toHaveText("010-****-0002");
  expect(await call(page, () => window.revealed)).toEqual([{ cells: [{ key: "k1", column: "phone" }], reason: "문의 확인", proof: "p1" }]);
  // 보는 동안에도 복사, 속성과 도구 설명에는 가린 값만 있다.
  await cell(grid, "k1", 2).focus();
  expect(await copied(page)).toBe("010-****-0001");
  expect(await call(page, () => [...document.querySelectorAll("omgr-grid *")].some((element) => [...element.attributes].some(({ value }) => value.includes("1234"))))).toBe(false);
  await page.clock.runFor(20_000);
  await expect(eye(grid, "k1")).toHaveAttribute("data-left", "10");
  await page.clock.runFor(11_000);
  await expect(cell(grid, "k1", 2)).toHaveText("010-****-0001");
  expect((await audits(page, "reveal")).map(({ result, reason }) => [result, reason])).toEqual([["denied", "문의 확인"], ["done", "문의 확인"]]);
  expect(await audits(page, "conceal")).toHaveLength(1);
  expect(await call(page, () => JSON.stringify(window.audits).includes("1234"))).toBe(false);
});

test("원문은 눈 단추, 조회, 화면 가림과 권한 회수로 바로 닫히고 늦은 답은 버린다", async ({ page, server }) => {
  const grid = await make(page, server, remote("reveal: { load: async (request) => { await window.gate; return load(request); } }"), { before: SERVER });
  const show = async (key = "k1") => {
    await eye(grid, key).click();
    await expect(cell(grid, key, 2)).toContainText("1234");
  };
  const hidden = () => expect(grid.element).not.toContainText("1234");
  await show();
  await eye(grid, "k1").click();
  await hidden();
  await show();
  await call(page, () => window.grid.refresh());
  await grid.settle();
  await hidden();
  await show();
  await call(page, () => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.hidden;
  });
  await hidden();
  await show();
  await call(page, () => window.grid.hideRevealed());
  await hidden();

  // 답을 기다리는 사이 권한이 바뀌었다.
  await call(page, () => { window.gate = new Promise((resolve) => { window.open = resolve; }); });
  await eye(grid, "k2").click();
  await call(page, () => { window.answer.permissions = { reveal: false }; return window.grid.recheckAccess(); });
  await call(page, () => window.open());
  await expect(grid.element.locator(".omgr-reveal")).toHaveCount(0);
  await expect(notice(grid)).toHaveText("권한이 바뀌어 화면을 새로 불러왔습니다.");
  await hidden();
  expect(await call(page, () => window.grid.reveal([{ key: "k1", column: "phone" }]))).toBe(false);
});

test("청하지 않은 셀과 글자가 아닌 답은 버리고 일부만 열 수 있다", async ({ page, server }) => {
  const grid = await make(page, server, remote(`reveal: { scope: "row", load: async () => ({ values: [
    { key: "k1", column: "phone", value: "010-1234-0001" }, { key: "k2", column: "phone", value: { html: "<b>x</b>" } }, { key: "k3", column: "phone", value: "010-1234-0003" }, { key: "k1", column: "name", value: "바꾼 이름" },
  ], seconds: 5 }) }`), { before: SERVER });
  expect(await call(page, () => window.grid.reveal([{ key: "k1", column: "phone" }, { key: "k2", column: "phone" }]))).toBe(true);
  await expect(cell(grid, "k1", 2)).toContainText("010-1234-0001");
  await expect(cell(grid, "k1", 1)).toHaveText("이름 1");
  await expect(cell(grid, "k2", 2)).toHaveText("010-****-0002");
  await expect(cell(grid, "k3", 2)).toHaveText("010-****-0003");
  await expect(eye(grid, "k1")).toHaveAttribute("data-left", /^[45]$/);
  expect((await audits(page, "reveal"))[0]).toMatchObject({ result: "partial", count: 1 });
});

test("권한이 바뀌면 화면과 선택을 지우고 다시 확인하며 넣은 검색어로 넓게 조회하지 않는다", async ({ page, server }) => {
  const grid = await make(page, server, remote('detailHref: ({ key }) => "#/" + key'), { before: SERVER });
  await grid.find("이름");
  await grid.settle();
  await grid.check("k1");
  await call(page, () => {
    window.answer = { columns: ["name", "size"], permissions: { detail: false } };
    return window.grid.recheckAccess();
  });
  await expect(notice(grid)).toHaveText("권한이 바뀌어 화면을 새로 불러왔습니다.");
  expect((await grid.state()).selection.keys).toEqual([]);
  expect((await grid.state()).search).toBe("이름");
  await expect(grid.element).not.toContainText("전화");
  await expect(grid.element.locator(".omgr-detail-link")).toHaveCount(0);
  // 바뀐 것이 없으면 알리지 않는다.
  await call(page, () => window.grid.recheckAccess());
  await expect(notice(grid)).toHaveText("");

  await call(page, () => { window.answer = { permissions: { search: false } }; window.asked.length = 0; return window.grid.recheckAccess(); });
  await grid.settle("invalidQuery");
  expect((await grid.state()).search).toBe("");
  await expect(grid.rows).toHaveCount(0);
  await grid.element.locator(".omgr-state").getByRole("button").first().click();
  await grid.settle();
  expect(await call(page, () => window.asked.map(({ search }) => search))).toEqual(["이름", ""]);
  await expect(grid.search).toBeHidden();
});

test("보관한 행은 서버가 지금도 볼 수 있다고 답해야 쓰고 권한을 잃으면 지운다", async ({ page, server }) => {
  const options = (user) => remote(`storage: { user: "${user}", menu: "orders" }, cache: { store: "session" }, reveal: { load }`);
  const kept = () => call(page, () => Object.keys(sessionStorage).filter((name) => name.startsWith("omgr-rows:")).length);
  const again = `${SERVER} const { loadPage: first } = window; window.loadPage = async (request) => { if (request.cached) { asked.push(request); return { unchanged: true, resultId: "r1", ...window.answer }; } return first(request); };`;
  let grid = await make(page, server, options("u1"), { before: again });
  await expect.poll(kept).toBe(3);
  await eye(grid, "k1").click();
  await expect(cell(grid, "k1", 2)).toContainText("1234");
  expect(await call(page, () => JSON.stringify({ ...sessionStorage }).includes("1234"))).toBe(false);

  grid = await make(page, server, options("u1"), { before: again });
  expect(await call(page, () => window.asked.map(({ cached }) => cached))).toEqual([{ resultId: "r1" }]);
  await expect(cell(grid, "k2", 2)).toHaveText("010-****-0002");
  // 볼 수 있는 열이 줄었으면 버리고 다시 받는다.
  await call(page, () => { window.answer = { columns: ["name"] }; window.asked.length = 0; window.grid.refresh(); });
  await expect(grid.element).not.toContainText("전화");
  await expect.poll(() => call(page, () => window.asked.map(({ cached }) => Boolean(cached)))).toEqual([true, false]);

  // 다른 사용자는 앞사람의 것을 읽지 않고 지운다.
  grid = await make(page, server, options("u2"), { before: again });
  expect(await call(page, () => window.asked.map(({ cached }) => cached ?? null))).toEqual([null]);
  expect(await call(page, () => Object.keys(sessionStorage).some((name) => name.includes(":u1:")))).toBe(false);
  await call(page, () => window.grid.revokeAccess());
  await expect.poll(() => call(page, () => Object.keys(sessionStorage).filter((name) => name.includes(":u2:")).length)).toBe(0);
});

test("한 목록에서 이어 받은 구간에도 행의 판정과 가리기가 적용된다", async ({ page, server }) => {
  const grid = await make(page, server, `{ paging: "all", height: 300, pageSize: 20, columns: ${columns}, reveal: { load: async () => ({ values: [] }) },
    loadPage: async ({ page, pageSize }) => {
      const rows = Array.from({ length: pageSize }, (_, at) => { const number = (page - 1) * pageSize + at + 1; return { key: "k" + number, name: "이름 " + number, phone: "010-1234-" + String(number).padStart(4, "0"), size: number }; });
      return { rows, total: 200, page, pageSize, resultId: "r1", access: { ["k" + ((page - 1) * pageSize + 2)]: { deny: ["select"], cells: { size: ["copy"] } } } };
    } }`);
  await expect(grid.row("k2").getByRole("checkbox")).toBeDisabled();
  await grid.element.locator("thead input").click();
  expect((await grid.state()).selection).toEqual({ all: true, keys: ["k2"] });
  await call(page, () => window.grid.scrollToRow(100));
  await expect(grid.row("k102").getByRole("checkbox")).toBeDisabled();
  await expect(grid.row("k102").getByRole("checkbox")).not.toBeChecked();
  await expect(grid.row("k103").getByRole("checkbox")).toBeChecked();
  await expect(cell(grid, "k102", 2)).toHaveText("010-****-0102");
  await expect(cell(grid, "k102", 3)).toHaveClass(/omgr-no-copy/);
  await expect(grid.element).not.toContainText("1234");
});

test("감사 기록은 값을 담지 않고 함수가 던져도 동작을 막지 않는다", async ({ page, server }) => {
  const grid = await make(page, server, `{ rows: ${rows(3)}, columns: ${columns}, label: "주문", audit: (entry) => { audits.push(entry); throw new Error("기록 실패"); } }`);
  await grid.find("이름 2");
  await expect(grid.rows).toHaveCount(1);
  await cell(grid, "k2", 1).focus();
  expect(await copied(page)).toBe("이름 2");
  const entries = await call(page, () => window.audits);
  expect(entries.map(({ action, result, count, grid: name }) => [action, result, count, name])).toEqual([["query", "done", 3, "주문"], ["query", "done", 1, "주문"], ["copy", "done", 1, "주문"]]);
  expect(JSON.stringify(entries)).not.toContain("이름 2");
  expect(entries.some((entry) => "targets" in entry)).toBe(false);
  expect(await call(page, () => window.failures)).toEqual([]);
});

test("막은 명령은 셀 단축키로도 실행되지 않고 막힌 행은 쪽을 넘겨도 막혀 있다", async ({ page, server }) => {
  const grid = await make(page, server, table(`
    openDetail: ({ key }) => { ran.push(key); }, rowClick: "detail",
    commands: { approve: { label: "승인", run: ({ keys }) => ran.push(keys.join()) } }, toolbar: { items: ["approve"] },
    pageSizes: [3], permissions: { commands: { copy: false, openDetail: false, toggleRow: false } }, can: ({ action, key }) => !(action === "approve" && key === "k2")`).replace("pageSize: 10", "pageSize: 3"));
  await cell(grid, "k1", 1).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  expect(await copied(page)).toBe("");
  expect(await call(page, () => window.ran)).toEqual([]);
  expect((await grid.state()).selection.keys).toEqual([]);
  await grid.check("k2");
  await call(page, () => window.grid.setPage(2));
  await grid.settle();
  await expect(grid.row("k4")).toBeVisible();
  await expect(grid.element.locator("[data-command=approve]")).toBeDisabled();
  expect(await call(page, () => window.grid.runCommand("approve"))).toBe(false);
});

test("그린 뒤에 막힌 상세 링크와 앱이 그린 상세의 막은 값은 새 탭과 복사로도 나가지 않는다", async ({ page, server, context }) => {
  const grid = await make(page, server, table(`
    detailHref: ({ key }) => "#/" + key, can: ({ action, key }) => !(action === "detail" && key === window.shut) && !(action === "copy" && key === "k2"),
    renderDetail: ({ row }) => Object.assign(document.createElement("input"), { value: row.name, className: "own" }), panel: { items: ["detail"], open: "detail" }`));
  for (const [key, press] of [["k1", { modifiers: ["ControlOrMeta"] }], ["k3", { button: "middle" }]]) {
    await call(page, (name) => { window.shut = name; }, key);
    await grid.row(key).locator(".omgr-detail-link").click(press);
    await expect(grid.row(key).locator(".omgr-detail-link")).toHaveCount(0);
  }
  expect(context.pages()).toHaveLength(1);
  await expect(notice(grid)).toHaveText("이 행의 상세는 열 수 없습니다.");
  await cell(grid, "k2", 3).focus();
  await page.locator(".own").focus();
  const kept = await call(page, () => {
    const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: new DataTransfer() });
    document.activeElement.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(kept).toBe(true);
  await expect(notice(grid)).toHaveText("고른 셀은 복사할 수 없습니다.");
});

test("다시 청한 원문은 먼저 가리고 가린 뒤에 온 답은 버리며 키보드로도 연다", async ({ page, server }) => {
  const grid = await make(page, server, remote("reveal: { load: async (request) => { await window.gate; if (window.refuse) throw Object.assign(new Error(), { code: 'ACCESS_DENIED' }); return load(request); } }, contextMenu: false"), { before: SERVER });
  const phone = cell(grid, "k1", 2);
  await phone.focus();
  await page.keyboard.press("Alt+Shift+KeyV");
  await expect(phone).toContainText("010-1234-0001");
  await call(page, () => { window.refuse = true; });
  await call(page, () => window.grid.reveal([{ key: "k1", column: "phone" }]));
  await expect(phone).toHaveText("010-****-0001");

  await call(page, () => { window.refuse = false; window.gate = new Promise((resolve) => { window.open = resolve; }); window.asking = window.grid.reveal([{ key: "k1", column: "phone" }]); });
  await call(page, () => { window.grid.hideRevealed(); window.open(); return window.asking; });
  await expect(phone).toHaveText("010-****-0001");
});

test("한 목록에서 권한 통지가 잇달아 와도 보던 자리를 지킨다", async ({ page, server }) => {
  const grid = await make(page, server, `{ paging: "all", height: 300, pageSize: 20, columns: ${columns},
    loadPage: async ({ page, pageSize }) => {
      await window.gate;
      return { rows: Array.from({ length: pageSize }, (_, at) => { const number = (page - 1) * pageSize + at + 1; return { key: "k" + number, name: "이름 " + number, size: number }; }), total: 200, page, pageSize, resultId: "r1" };
    } }`);
  await call(page, () => window.grid.scrollToRow(150));
  await expect(grid.row("k150")).toBeVisible();
  await call(page, async () => {
    window.gate = new Promise((resolve) => { window.open = resolve; });
    const first = window.grid.recheckAccess();
    const second = window.grid.recheckAccess();
    window.open();
    await Promise.all([first, second]);
  });
  await expect(grid.row("k150")).toBeVisible();
});

test("한 목록에서 버린 구간의 고른 행도 앞선 판정을 따르고 같은 권한이면 알리지 않는다", async ({ page, server }) => {
  const grid = await make(page, server, `{ paging: "all", height: 300, pageSize: 20, columns: ${columns}, commands: { approve: { label: "승인", run: ({ keys }) => ran.push(keys.join()) } }, toolbar: { items: ["approve"] },
    loadPage: async ({ page, pageSize }) => {
      const rows = Array.from({ length: pageSize }, (_, at) => { const number = (page - 1) * pageSize + at + 1; return { key: "k" + number, name: "이름 " + number, size: number }; });
      if (window.broken) throw new Error("끊김");
      return { rows, total: 2000, page, pageSize, resultId: "r1", access: { ["k" + ((page - 1) * pageSize + 2)]: { deny: ["approve"] } } };
    } }`);
  await grid.check("k2");
  for (const row of [200, 500, 800, 1100, 1400, 1700]) {
    await call(page, (to) => window.grid.scrollToRow(to), row);
    await expect(grid.row(`k${row}`)).toBeVisible();
  }
  expect(await call(page, () => window.grid.runCommand("approve"))).toBe(false);
  expect(await call(page, () => window.ran)).toEqual([]);
  await call(page, () => window.grid.clearSelection());
  await call(page, () => window.grid.recheckAccess());
  await expect(grid.row("k1700")).toBeVisible();
  await expect(notice(grid)).not.toContainText("권한이 바뀌어");
  await call(page, () => { window.broken = true; return window.grid.recheckAccess(); });
  await grid.settle("failed");
  await expect(notice(grid)).not.toContainText("권한이 바뀌어");
});

test("막은 열의 처음 정렬과 조건은 남고 다른 조건만 바꾼다", async ({ page, server }) => {
  const grid = await make(page, server, table(`advancedSearch: true, defaultSort: { key: "size", direction: "desc" }, defaultCondition: { key: "size", op: "gte", value: 3 }`)
    .replace('type: "number" }', 'type: "number", permissions: { sort: false, filter: false } }'));
  await expect(grid.rows).toHaveCount(4);
  await expect(grid.rows.first()).toContainText("이름 6");
  await expect(grid.element.locator(".omgr-chip-locked")).toHaveCount(1);
  await expect(grid.element.locator(".omgr-chip-remove")).toHaveCount(0);
  await call(page, () => window.grid.setCondition({ key: "name", op: "contains", value: "5" }));
  await expect(grid.rows).toHaveCount(1);
  // 고칠 수 있는 조건만 조건 화면에 나온다.
  await grid.element.locator("button.omgr-chip-text").click();
  await expect(grid.element.locator(".omgr-conditions .omgr-condition-row")).toHaveCount(1);
  await expect(grid.element.locator(".omgr-condition-notice")).toHaveText("");
  await call(page, () => window.grid.setCondition(null));
  await expect(grid.rows).toHaveCount(4);
  const codes = await call(page, () => ["setSort", "setCondition"].map((name) => {
    try { window.grid[name](...(name === "setSort" ? ["size", "asc"] : [{ key: "size", op: "gte", value: 1 }])); return null; } catch ({ code }) { return code; }
  }));
  expect(codes).toEqual(["ACCESS_DENIED", "ACCESS_DENIED"]);
  expect((await audits(page, "query")).filter(({ result }) => result === "denied").map(({ scope }) => scope)).toEqual(["sort", "condition"]);
});

test("거절한 조회가 알린 명령의 권한과 막은 복사 명령은 입력란에도 적용된다", async ({ page, server }) => {
  const grid = await make(page, server, `{ loadPage: async (request) => { if (window.shut) throw Object.assign(new Error(), { code: "QUERY_INVALID", permissions: { commands: { approve: false } } }); return loadPage(request); },
    columns: ${columns}, pageSize: 10, audit: (entry) => { audits.push(entry); }, commands: { approve: { label: "승인", run: () => ran.push("승인") } }, toolbar: { items: ["approve"] },
    permissions: { commands: { copy: false } }, openDetail: () => {}, can: ({ action, key }) => !(action === "select" && key === "k3"),
    renderDetail: ({ row }) => Object.assign(document.createElement("input"), { value: row.name, className: "own" }), panel: { items: ["detail"], open: "detail" } }`, { before: SERVER });
  await cell(grid, "k2", 3).focus();
  await page.locator(".own").focus();
  const stopped = await call(page, () => {
    const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: new DataTransfer() });
    document.activeElement.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(stopped).toBe(true);
  await cell(grid, "k3", 1).focus();
  await page.keyboard.press("Space");
  await call(page, () => window.grid.toggleRow("k3"));
  expect((await grid.state()).selection.keys).toEqual([]);
  expect((await audits(page, "command")).map(({ result, scope }) => [result, scope])).toEqual([["denied", "toggleRow"], ["denied", "toggleRow"]]);
  await call(page, () => { window.shut = true; window.grid.refresh(); });
  await grid.settle("invalidQuery");
  expect(await call(page, () => window.grid.runCommand("approve"))).toBe(false);
  expect(await call(page, () => window.ran)).toEqual([]);
});

test("권한을 다시 확인하면 기다리던 보기 목록도 다시 묻고 읽는 사이 잃은 공유 권한을 따른다", async ({ page, server }) => {
  const store = `{ list: async () => { lists.push(1); if (lists.length === 1) await window.gate; return { views: [{ id: "g", name: lists.length === 1 ? "옛 이름" : "함께", scope: "public", editable: true }], defaultId: null }; },
    read: async () => { if (window.shut) window.grid.setPermissions({ share: false }); return { view: { id: "g", name: "함께", scope: "public", editable: true }, settings: {} }; }, save: async (request) => { ran.push(request.scope); return { ...request, editable: true }; }, remove: async () => {}, setDefault: async () => {} }`;
  const grid = await make(page, server, table(`views: { store: ${store}, scopes: ["public", "private"] }`), {
    status: "ready", before: "window.lists = []; window.gate = new Promise((resolve) => { window.open = resolve; }); const wait = setInterval(async () => { const grid = document.querySelector('omgr-grid'); if (!grid || lists.length === 0) return; clearInterval(wait); await grid.recheckAccess(); window.open(); }, 100);",
  });
  await expect.poll(() => call(page, () => window.lists.length)).toBe(2);
  await grid.element.locator("[data-command=views]").click();
  const box = grid.element.locator(".omgr-views-box");
  await expect(box).toContainText("함께");
  await expect(box).not.toContainText("옛 이름");
  await call(page, () => { window.shut = true; });
  await box.getByRole("button", { name: /함께 이름/ }).click();
  await box.getByRole("textbox").fill("새 이름");
  await page.keyboard.press("Enter");
  await expect.poll(() => audits(page, "view.save").then((entries) => entries.map(({ result }) => result))).toEqual(["denied"]);
  expect(await call(page, () => window.ran)).toEqual([]);
});

test("함께 쓸 권한이 없으면 보기를 개인 범위로만 저장한다", async ({ page, server }) => {
  const store = `{ list: async () => ({ views: [{ id: "g", name: "함께", scope: "public", editable: true }], defaultId: null }), read: async () => ({}), save: async (request) => { ran.push(request.scope); return { id: "n", name: request.name, scope: request.scope, editable: true }; }, remove: async () => {}, setDefault: async () => {} }`;
  const grid = await make(page, server, table(`views: { store: ${store}, scopes: ["public", "private"] }, permissions: { share: false }`));
  await grid.element.locator("[data-command=views]").click();
  const box = grid.element.locator(".omgr-views-box");
  await expect(box).toContainText("함께");
  await expect(box.getByRole("button", { name: "함께 지우기" })).toHaveCount(0);
  await box.getByRole("button", { name: "지금 화면 저장" }).click();
  await expect(box.getByRole("radio")).toHaveCount(0);
  await box.getByRole("textbox").fill("내 것");
  await page.keyboard.press("Enter");
  await expect.poll(() => call(page, () => window.ran)).toEqual(["private"]);
  expect(await call(page, () => window.grid.saveView({ name: "남", scope: "public" }).catch(({ code }) => code))).toBe("ACCESS_DENIED");
  expect((await audits(page, "view.save")).map(({ result, scope }) => [result, scope])).toEqual([["done", "private"], ["denied", "public"]]);
});

test("예제: 서버가 가리고 막은 것이 응답에도 없고 열람을 서버가 기록한다", async ({ page, server, demo, traffic }) => {
  await demo({ permissions: { user: "kim", masked: ["contact"] }, rowAccess: { user: "kim", rules: [{ status: "완료", deny: ["detail"], cells: { amount: ["copy"] } }] } });
  const grid = await open(page, server, "kim", "/permissions.html");
  await grid.settle();
  await expect(grid.element.locator(".omgr-reveal")).toHaveCount(10);
  expect(traffic.bodies.join("")).not.toContain("010-0000-");
  await expect(grid.row("ord-0003").locator(".omgr-detail-link")).toHaveCount(0);
  await expect(grid.row("ord-0001").locator(".omgr-detail-link")).toHaveCount(1);
  await eye(grid, "ord-0001").click();
  await page.getByRole("dialog").getByRole("textbox").fill("문의 확인");
  await page.keyboard.press("Enter");
  await expect(grid.row("ord-0001")).toContainText("010-0000-0001");
  await page.getByRole("checkbox", { name: "내보내기 막기" }).check();
  await expect(notice(grid)).toHaveText("권한이 바뀌어 화면을 새로 불러왔습니다.");
  await expect(grid.element.locator("[data-command=export]")).toBeHidden();
  await expect(grid.element).not.toContainText("010-0000-0001");
  const { entries } = await (await fetch(`${server}/api/audit`, { headers: { "x-demo-user": "kim" } })).json();
  expect(entries.filter(({ action }) => action === "reveal").map(({ origin, result }) => `${origin} ${result}`).sort()).toEqual(["client done", "server done"]);
});
