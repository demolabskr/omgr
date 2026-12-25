// 브라우저 인쇄. 인쇄할 문서를 받아 실제 PDF로 만들어 쪽수를 견준다.
import { expect, test } from "./fixtures.mjs";

/** 표를 만들고 인쇄 창 대신 받은 문서를 `window.printed`에 쌓는다. */
const create = (page, server, given) => page.goto(`${server}/two.html`).then(() => page.evaluate(async ({ count = 1250, kinds = 17, printing = {}, columns, long = [], ...rest }) => {
  const { createGrid } = await import("omgr");
  const box = document.createElement("div");
  box.id = "box";
  box.style.width = "1000px";
  document.body.replaceChildren(box);
  window.printed = [];
  window.audited = [];
  const rows = Array.from({ length: count }, (_, at) => ({
    id: `k${at + 1}`, code: String(at + 1).padStart(5, "0"), item: `가상 품목 ${(at % kinds) + 1}`, amount: at * 100, region: ["서울", "부산", "대구"][Math.floor((at / count) * 3)],
    memo: long.includes(at) ? "긴 메모 ".repeat(260) : `메모 ${at + 1}`,
  }));
  window.grid = await createGrid(document.querySelector("#box"), {
    rows, rowKey: "id", label: "가상 주문", pageSize: 30, height: 400, audit: (entry) => { window.audited.push(entry); },
    columns: columns ?? [{ key: "code", title: "번호", width: 90 }, { key: "item", title: "품목", width: 180 }, { key: "region", title: "지역", width: 90 }, { key: "amount", title: "금액", type: "number", width: 120 }, { key: "memo", title: "메모", width: 240 }],
    printing: { print: (made) => { window.printed.push(made); }, ...printing }, ...rest,
  });
  await new Promise((resolve) => { requestAnimationFrame(() => setTimeout(resolve, 50)); });
}, given ?? {}));

const run = (page, options) => page.evaluate(async (given) => {
  try {
    const result = await window.grid.print(given);
    const { html, ...made } = window.printed.at(-1) ?? {};
    return { result, made };
  } catch (error) {
    return { code: error.code, path: error.path };
  }
}, options ?? {});

/** 받은 문서를 열어 PDF로 만든다. 쪽수와 용지(pt)를 센다. */
async function pdfOf(page) {
  const html = await page.evaluate(() => window.printed.at(-1).html);
  const other = await page.context().newPage();
  await other.setContent(html);
  const bytes = await other.pdf({ preferCSSPageSize: true });
  const text = bytes.toString("latin1");
  const lines = await other.evaluate(() => [...document.querySelectorAll("table")].map((table) => ({
    band: table.dataset.band,    head: [...table.tHead.rows].map((row) => [...row.cells].map((cell) => cell.textContent)), count: table.tBodies[0].rows.length, first: [...table.tBodies[0].rows[0].cells].map((cell) => cell.textContent),
  })));
  await other.close();
  const [, width, height] = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(text);
  return { bytes, pages: text.match(/\/Type \/Page\b(?!s)/g).length, size: [Math.round(Number(width)), Math.round(Number(height))], tables: lines };
}

test("지금 쪽, 검색 결과, 전체와 고른 것이 요청한 범위와 같다", async ({ page, server }) => {
  await create(page, server);
  await page.evaluate(() => window.grid.setSearch("가상 품목 17"));
  await expect(page.locator("omgr-grid")).toHaveAttribute("data-status", "ready");
  await expect(page.locator(".omgr-count")).not.toContainText("1,250");
  const matched = Number(/총 ([\d,]+)건/.exec(await page.locator(".omgr-count").textContent())[1]);
  expect((await run(page, { scope: "page" })).result.count).toBe(30);
  expect((await run(page, { scope: "all" })).result.count).toBe(matched);
  expect((await run(page, { scope: "everything" })).result.count).toBe(1250);
  // 두 쪽에 걸쳐 고른 행
  await page.locator('tbody tr[data-key="k17"] .omgr-check input').click();
  await page.getByRole("button", { name: "다음", exact: true }).click();
  await expect(page.locator('tbody tr[data-key="k527"]')).toBeVisible();
  await page.locator('tbody tr[data-key="k527"] .omgr-check input').click();
  const picked = await run(page, { scope: "selected", columns: ["code", "amount"] });
  expect(picked.result).toMatchObject({ count: 2, excluded: 0, pages: 1 });
  const { tables } = await pdfOf(page);
  expect(tables).toEqual([{ band: "1", head: [["번호", "금액"]], count: 2, first: ["00017", "1600"] }]);
  // 셀 범위
  await page.locator('tbody tr[data-key="k527"] td').nth(2).click();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowRight");
  expect((await run(page, { scope: "cells" })).made).toMatchObject({ count: 2, columns: ["item", "region"] });
});

test("용지, 방향과 배율에 맞는 PDF가 나온다", async ({ page, server }) => {
  await create(page, server, { count: 120 });
  const first = await run(page);
  expect(first.made.setup).toMatchObject({ paper: "A4", orientation: "portrait", margins: { top: 12, right: 12, bottom: 12, left: 12 }, scale: "width" });
  const upright = await pdfOf(page);
  expect(upright.size).toEqual([595, 842]);
  expect(upright.pages).toBe(first.made.pages);
  expect(upright.pages).toBeGreaterThan(1);
  const sizes = { A3: [842, 1191], A5: [420, 595], B4: [729, 1032], B5: [516, 729], Letter: [612, 792], Legal: [612, 1008] };
  for (const [paper, size] of Object.entries(sizes)) {
    const { made } = await run(page, { paper });
    const pdf = await pdfOf(page);
    pdf.size.forEach((length, at) => expect(Math.abs(length - size[at]), paper).toBeLessThanOrEqual(1));
    expect(pdf.pages, paper).toBe(made.pages);
  }
  const flat = await run(page, { orientation: "landscape", margins: 20, scale: 80 });
  const wide = await pdfOf(page);
  expect(wide.size).toEqual([842, 595]);
  expect(wide.pages).toBe(flat.made.pages);
  const own = await run(page, { paper: { width: 100, height: 150 }, margins: "narrow" });
  const small = await pdfOf(page);
  expect(small.size).toEqual([283, 425]);
  expect(small.pages).toBe(own.made.pages);
  expect((await run(page, { scale: "page" })).result.pages).toBe(1);
  expect((await pdfOf(page)).pages).toBe(1);
});

test("긴 행은 다음 쪽에서 시작하고 가로로 나눠도 고정한 열과 행이 맞는다", async ({ page, server }) => {
  await create(page, server, { count: 60, long: [20, 41] });
  const { made } = await run(page);
  expect((await pdfOf(page)).pages).toBe(made.pages);

  await create(page, server, {
    count: 40, printing: { breakBefore: null },
    columns: [{ key: "code", title: "번호", width: 100, pin: "left" }, ...["item", "region", "amount", "memo", "id"].map((key) => ({ key, title: key, width: 260 }))],
    columnGroups: [{ key: "g", title: "내용", children: ["item", "region", "amount"] }],
  });
  const across = await run(page, { scale: 100 });
  const pdf = await pdfOf(page);
  expect(pdf.pages).toBe(across.made.pages);
  expect(pdf.tables.length).toBeGreaterThan(1);
  // 가로로 나눈 묶음마다 같은 행을 빠짐없이 담고 쪽마다 제목이 있다.
  for (const { head } of pdf.tables) expect(head[0][0]).toBe("번호");
  for (const parts of Object.values(Object.groupBy(pdf.tables, ({ band }) => band))) {
    expect([parts.reduce((sum, { count }) => sum + count, 0), parts[0].first[0]]).toEqual([40, "00001"]);
  }
});

test("지정한 행 앞에서 새 쪽을 시작한다", async ({ page, server }) => {
  await create(page, server, { count: 30 });
  expect((await run(page)).result.pages).toBe(1);
  await page.evaluate(() => window.grid.setOptions({ printing: { print: (made) => { window.printed.push(made); }, breakBefore: (row, before) => row.region !== before.region } }));
  const { made } = await run(page);
  expect(made.pages).toBe(3);
  expect((await pdfOf(page)).pages).toBe(3);
});

test("창에서 범위와 용지를 고르고 브라우저의 인쇄 창을 연다", async ({ page, server, demo }) => {
  await demo({ reset: true });
  // 인쇄 창은 자동 시험에서 볼 수 없으므로 숨긴 문서가 인쇄를 부르는지 확인한다.
  await page.addInitScript(() => {
    window.calls = [];
    Object.defineProperty(Window.prototype, "print", { configurable: true, value() { parent.calls.push({ title: this.document.title, rows: this.document.querySelectorAll("tbody tr").length, sheet: this.document.adoptedStyleSheets.length }); this.dispatchEvent(new Event("afterprint")); } });
    for (const name of ["print"]) Object.defineProperty(window, name, { configurable: true, value() { parent.calls.push({ title: this.document.title, rows: this.document.querySelectorAll("tbody tr").length, sheet: this.document.adoptedStyleSheets.length }); this.dispatchEvent(new Event("afterprint")); } });
  });
  await page.goto(`${server}/print.html`);
  const orders = page.locator("#orders omgr-grid");
  await expect(orders).toHaveAttribute("data-status", "ready");
  await orders.locator('tbody tr[data-key="ord-0001"] .omgr-check input').click();
  await orders.getByRole("button", { name: "인쇄", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "인쇄" });
  await expect(dialog.getByRole("radio", { name: /선택/ })).toBeChecked();
  await expect(dialog.getByRole("status")).toContainText("1건 · 약 1쪽");
  await dialog.getByRole("radio", { name: /지금 쪽/ }).check();
  await dialog.getByLabel("방향").selectOption("landscape");
  await dialog.getByRole("button", { name: "인쇄", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.calls)).toEqual([{ title: "주문 목록", rows: 30, sheet: expect.any(Number) }]);
  // 창을 닫으면 숨긴 문서를 치우고 고른 용지는 남는다.
  await expect(page.locator("iframe")).toHaveCount(0);
  await orders.getByRole("button", { name: "인쇄", exact: true }).click();
  await expect(dialog.getByLabel("방향")).toHaveValue("landscape");
});

test("한도 안에서만 브라우저가 받고 넘으면 서버에 맡긴다", async ({ page, server, demo }) => {
  // 앞선 시험이 바꾼 서버의 설정을 되돌린다.
  await demo({ reset: true });
  await create(page, server, { count: 1001, printing: { maxRows: 1000 } });
  expect((await run(page, { scope: "all" })).code).toBe("PRINT_LIMIT");
  await page.getByRole("button", { name: "인쇄", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "인쇄" });
  // 결과가 한도를 넘으면 지금 쪽을 먼저 권한다.
  await expect(dialog.getByRole("radio", { name: /지금 쪽/ })).toBeChecked();
  await dialog.getByRole("radio", { name: /검색 결과/ }).check();
  await expect(dialog.getByRole("status")).toContainText("1,000건까지");
  await expect(dialog.getByRole("button", { name: "인쇄", exact: true })).toBeDisabled();
  await create(page, server, { count: 1000, printing: { maxRows: 1000 } });
  expect((await run(page, { scope: "all" })).result.count).toBe(1000);

  const asked = [];
  page.on("request", (request) => { if (/\/api\/(orders\/(print|query)|exports)/.test(request.url())) asked.push(new URL(request.url()).pathname); });
  await page.goto(`${server}/print.html`);
  const orders = page.locator("#orders omgr-grid");
  await expect(orders).toHaveAttribute("data-status", "ready");
  asked.length = 0;
  await orders.getByRole("button", { name: "인쇄", exact: true }).click();
  await dialog.getByRole("radio", { name: /검색 결과/ }).check();
  await dialog.getByRole("button", { name: "서버에서 만들기" }).click();
  await expect(dialog).toBeHidden();
  // 다 만들었다고 알리면 만들고 있다는 안내는 사라진다.
  await expect(orders.locator(".omgr-job-notice, .omgr-job-toast, [class*=job-notice]").first()).toBeVisible({ timeout: 15000 });
  await expect(orders).not.toContainText("서버에서 인쇄물을 만들고 있습니다");
  expect(asked.filter((path) => path.endsWith("/rows") || path.endsWith("/query"))).toEqual([]);
  expect(asked).toContain("/api/exports");
});

test("연결하지 않으면 없는 기능이고 시험용 출력에는 허용된 행과 열만 간다", async ({ page, server, demo }) => {
  await create(page, server, { count: 3, printing: null });
  expect(await page.evaluate(() => window.grid.setOptions({ printing: null }).then(() => window.grid.print()).catch((error) => error.code))).toBe("FEATURE_NOT_CONNECTED");
  await expect(page.getByRole("button", { name: "인쇄", exact: true })).toHaveCount(0);

  await demo({ rowAccess: { user: "park", rules: [{ status: "완료", deny: ["print"] }] } });
  await page.goto(`${server}/print.html?user=park`);
  await expect(page.locator("#orders omgr-grid")).toHaveAttribute("data-status", "ready");
  const { made, result } = await page.evaluate(async () => {
    const { orders } = window.omgrExample.grids;
    let made;
    const { createApi } = await import("./api.js");
    await orders.setOptions({ printing: { ...createApi("park").printing, print: (given) => { made = given; } } });
    await new Promise((resolve) => { const wait = () => (document.querySelector("#orders omgr-grid").dataset.status === "ready" ? resolve() : setTimeout(wait, 10)); wait(); });
    const result = await orders.print({ scope: "all" });
    return { made, result };
  });
  expect(result.excluded).toBeGreaterThan(0);
  expect(result.count + result.excluded).toBe(1250);
  expect(made.columns).not.toContain("contact");
  expect(made.html).not.toContain("완료</td>");
  expect(made.html).not.toContain("연락처");
});

test("준비하는 동안 권한을 잃으면 인쇄하지 않는다", async ({ page, server, demo }) => {
  await page.goto(`${server}/print.html`);
  await expect(page.locator("#orders omgr-grid")).toHaveAttribute("data-status", "ready");
  let count = 0;
  await page.route("**/api/orders/print/rows", async (route) => {
    count += 1;
    const response = await route.fetch();
    await demo({ permissions: { user: "kim", print: false } });
    await route.fulfill({ response });
  });
  const printed = await page.evaluate(async () => {
    const seen = [];
    const { createApi } = await import("./api.js");
    const { orders } = window.omgrExample.grids;
    await orders.setOptions({ printing: { ...createApi("kim").printing, print: (given) => { seen.push(given); } } });
    await new Promise((resolve) => { const wait = () => (document.querySelector("#orders omgr-grid").dataset.status === "ready" ? resolve() : setTimeout(wait, 10)); wait(); });
    const code = await orders.print({ scope: "page" }).catch((error) => error.code);
    return { code, seen: seen.length };
  });
  expect(printed).toEqual({ code: "PRINT_DENIED", seen: 0 });
  expect(count).toBe(1);
});

test("가린 값은 원문을 본 뒤에도 가린 채 인쇄하고 승인과 이유를 지킨다", async ({ page, server }) => {
  await create(page, server, {
    count: 3, columns: [{ key: "code", title: "번호" }, { key: "memo", title: "메모", mask: "name" }], egress: { print: { reason: "required", approval: true, max: 2 } },
  });
  expect((await run(page, {})).code).toBe("PRINT_REASON_REQUIRED");
  expect((await run(page, { reason: "가상 회의" })).code).toBe("PRINT_LIMIT");
  await page.evaluate(() => window.grid.setOptions({ egress: { print: { reason: "required", approval: true } } }));
  expect((await run(page, { reason: "가상 회의" })).code).toBe("PRINT_APPROVAL_REQUIRED");
  await page.evaluate(() => window.grid.setOptions({ approveExport: async ({ kind, reason }) => ({ approval: `${kind}:${reason}` }) }));
  expect((await run(page, { reason: "가상 회의" })).result.count).toBe(3);
  const { html, audited } = await page.evaluate(() => ({ html: window.printed.at(-1).html, audited: window.audited.flat().filter(({ action }) => action === "print") }));
  expect(html).not.toContain("메모 1");
  expect(audited.map(({ result }) => result)).toEqual(["failed", "denied", "denied", "started"]);
  expect(JSON.stringify(audited)).not.toContain("메모 1");
});

test("인라인 스타일과 신뢰하지 않은 글자를 막은 화면에서도 인쇄한다", async ({ page, server }) => {
  await page.route("**/two.html", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": "style-src 'self'; require-trusted-types-for 'script'" } });
  });
  await create(page, server, { count: 60 });
  const { made } = await run(page);
  expect((await pdfOf(page)).pages).toBe(made.pages);
});

/** 서버 처리 표를 만든다. `given`은 `(rows) => printing`의 글자다. */
const served = (page, server, given) => page.goto(`${server}/two.html`).then(() => page.evaluate(async (source) => {
  const { createGrid } = await import("omgr");
  const box = document.createElement("div");
  document.body.replaceChildren(box);
  const rows = Array.from({ length: 45 }, (_, at) => ({ id: `k${at + 1}`, item: `품목 ${at + 1}`, memo: `메모 ${at + 1}` }));
  window.printed = [];
  window.world = { id: "r1", rows, pages: 0 };
  window.grid = await createGrid(box, {
    rowKey: "id", label: "가상 주문", pageSize: 20, pageSizes: [20], columns: [{ key: "item", title: "품목" }, { key: "memo", title: "메모" }],
    loadPage: async ({ requestId, page: at, pageSize }) => {
      window.world.pages += 1;
      window.world.turn?.(at);
      return { requestId, page: at, pageSize, resultId: window.world.id, rows: window.world.rows.slice((at - 1) * pageSize, at * pageSize), total: 45, columns: ["item", "memo"] };
    },
    printing: { print: (made) => { window.printed.push(made); }, ...new Function("rows", "world", `return ${source}`)(rows, window.world) },
  });
  await new Promise((resolve) => { const wait = () => (document.querySelector("omgr-grid").dataset.status === "ready" ? resolve() : setTimeout(wait, 10)); wait(); });
}, given));

test("준비할 때와 인쇄하기 직전의 판정이 다르면 멈추고 숨긴 문서를 치운다", async ({ page, server }) => {
  // 두 번째 확인에서 건수나 자료가 달라진다.
  for (const change of ["count: 45 - world.asked", "count: 45, resultId: `r${world.asked}`", 'count: 45, columns: world.asked === 1 ? ["item", "memo"] : ["item"]']) {
    await served(page, server, `({ check: async () => { world.asked = (world.asked ?? 0) + 1; return { ${change} }; }, loadRows: async () => rows.slice(0, 45 - (${change.startsWith("count: 45 -") ? 1 : 0})) })`);
    expect((await run(page)).code, change).toBe("PRINT_SCOPE_CHANGED");
    expect(await page.evaluate(() => [window.printed.length, document.querySelectorAll("iframe").length])).toEqual([0, 0]);
  }
  // 확인한 건수보다 적게 받았다.
  await served(page, server, "({ check: async () => ({ count: 45 }), loadRows: async () => rows.slice(0, 40) })");
  expect((await run(page)).code).toBe("PRINT_SCOPE_CHANGED");
});

test("서버가 청하지 않은 행을 섞어 주면 인쇄하지 않고 막은 셀은 비운다", async ({ page, server }) => {
  await served(page, server, "({ loadRows: async () => rows })");
  await page.locator('tbody tr[data-key="k2"] .omgr-check input').click();
  expect((await run(page, { scope: "selected" })).code).toBe("RESPONSE_INVALID");
  await served(page, server, '({ loadRows: async () => ({ rows, access: { k1: { deny: ["print"] }, k2: { cells: { memo: ["print"] } } } }) })');
  expect((await run(page)).result).toMatchObject({ count: 44, excluded: 1 });
  const cells = await page.evaluate(() => [...new DOMParser().parseFromString(window.printed[0].html, "text/html").querySelectorAll("tbody tr")].slice(0, 2).map((row) => [...row.cells].map((cell) => cell.textContent)));
  expect(cells).toEqual([["품목 2", ""], ["품목 3", "메모 3"]]);
});

test("서버 연결이 없으면 조회 함수로 모두 받고 받는 사이에 바뀌면 멈춘다", async ({ page, server }) => {
  await served(page, server, "({})");
  expect((await run(page)).result.count).toBe(45);
  await page.evaluate(() => { window.world.turn = (at) => { if (at === 2) window.world.id = "r2"; }; });
  expect((await run(page)).code).toBe("PRINT_SCOPE_CHANGED");
  // 건수보다 적게 오면 빠진 채로 인쇄하지 않는다.
  await page.evaluate(() => { window.world.turn = null; window.world.rows = window.world.rows.slice(0, 30); });
  expect((await run(page)).code).toBe("PRINT_SCOPE_CHANGED");
});

test("창을 닫으면 하던 준비를 멈추고 다시 연 창에 앞의 결과가 섞이지 않는다", async ({ page, server }) => {
  await served(page, server, "({ loadRows: (request, { signal }) => new Promise((resolve, reject) => { world.ends = [...(world.ends ?? []), () => resolve(rows)]; }) })");
  const dialog = page.getByRole("dialog", { name: "인쇄" });
  const go = dialog.getByRole("button", { name: "인쇄", exact: true });
  await page.evaluate(() => window.grid.openPrint());
  await go.click();
  await expect(dialog.getByRole("status")).toContainText("준비");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.evaluate(() => window.grid.openPrint());
  await go.click();
  await expect.poll(() => page.evaluate(() => window.world.ends.length)).toBe(2);
  await page.evaluate(() => window.world.ends[0]());
  await expect(go).toBeDisabled();
  expect(await page.evaluate(() => window.printed.length)).toBe(0);
  await page.evaluate(() => window.world.ends[1]());
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.printed.length)).toBe(1);
});

test("쓸 수 없는 배율과 여백은 창에서 알리고 막는다", async ({ page, server }) => {
  await create(page, server, { count: 5, printing: { paper: "A3", margins: 70 } });
  await page.evaluate(() => window.grid.openPrint());
  const dialog = page.getByRole("dialog", { name: "인쇄" });
  const go = dialog.getByRole("button", { name: "인쇄", exact: true });
  await dialog.locator("select").first().selectOption("A5");
  await expect(dialog.getByRole("status")).toContainText("자리가 없습니다");
  await expect(go).toBeDisabled();
  await dialog.getByLabel("여백").selectOption("normal");
  await expect(go).toBeEnabled();
  await dialog.locator(".omgr-print-scale select").selectOption("own");
  const percent = dialog.getByRole("spinbutton");
  await percent.fill("5");
  await expect(percent).toHaveAttribute("aria-invalid", "true");
  await expect(go).toBeDisabled();
  await percent.fill("80");
  await expect(go).toBeEnabled();
});

test("브라우저 처리 표도 마지막 확인을 하고 준비하는 사이에 자료가 바뀌면 멈춘다", async ({ page, server }) => {
  await create(page, server, { count: 5 });
  const codes = await page.evaluate(async () => {
    const codes = [];
    const print = (made) => { window.printed.push(made); };
    let asked = 0;
    await window.grid.setOptions({ printing: { print, check: async () => ({ count: 5, resultId: String(asked += 1) }) } });
    codes.push(await window.grid.print().catch((error) => error.code));
    // 확인을 기다리는 사이에 앱이 자료를 바꾼다.
    await window.grid.setOptions({ printing: { print, check: async () => { asked += 1; if (asked === 4) await window.grid.setRows([{ id: "k1", code: "1" }]); return { count: 5 }; } } });
    codes.push(await window.grid.print().catch((error) => error.code));
    return codes;
  });
  expect(codes).toEqual(["PRINT_SCOPE_CHANGED", "PRINT_SCOPE_CHANGED"]);
  expect(await page.evaluate(() => window.printed.length)).toBe(0);
});
