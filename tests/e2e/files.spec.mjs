// 파일 가져오기, 형식별 내보내기와 반출 제어
import { readFile } from "node:fs/promises";
import { expect, Grid, test } from "./fixtures.mjs";

/** 빈 화면에 표 하나를 만든다. 함수가 든 옵션도 보낼 수 있도록 글자로 옮긴 식을 만든다. */
async function make(page, server, options, before = "") {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([text, before]) => {
    const { createGrid } = await import("omgr");
    document.body.innerHTML = '<main id="box"></main>';
    Object.assign(document.querySelector("#box").style, { width: "1200px", maxWidth: "none", margin: 0, padding: 0 });
    window.audits = [];
    window.imports = [];
    window.failures = [];
    document.addEventListener("omgr-error", (event) => window.failures.push(event.detail.code));
    new Function(before)();
    window.grid = await createGrid(document.querySelector("#box"), new Function(`return (${text})`)());
    window.grid.on("import", ({ mode, added, changed, removed, failed, rows }) => { imports.push({ mode, added, changed, removed, failed, rows }); });
  }, [options, before]);
  const grid = new Grid(page);
  await grid.settle();
  return grid;
}

const rows = `[
  { code: "0001", item: "연필", quantity: 3, day: "2027-01-02" },
  { code: "0002", item: "공책", quantity: 5, day: "2027-01-03" },
  { code: "0003", item: "=1+1", quantity: -2, day: null },
]`;
const columns = `[
  { key: "code", title: "주문 번호", import: { identifier: true, required: true, aliases: ["No."] } },
  { key: "item", title: "품목", import: { required: true } },
  { key: "quantity", title: "수량", type: "number" },
  { key: "day", title: "주문일", type: "date" },
]`;
const table = (extra = "") => `{ rows: ${rows}, rowKey: "code", columns: ${columns}, label: "주문", pageSize: 10, audit: (entry) => { audits.push(entry); }, exporting: true, importing: true, ${extra} }`;

const dialog = (page) => page.locator(".omgr-import-dialog");
const primary = (page) => dialog(page).locator(".omgr-primary");
const csv = (name, text) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text) });
const choose = (page, ...files) => dialog(page).locator("input[type=file]").setInputFiles(files);
const line = (page, state) => dialog(page).locator(`tbody tr[data-state="${state}"]`);
const call = (page, run, ...args) => page.evaluate(run, ...args);
const audits = (page, action) => call(page, (name) => window.audits.filter((entry) => entry.action === name).map(({ result, count, scope, code, reason }) => ({ result, count, scope, code, reason })), action);

async function openImport(page) {
  await page.getByRole("button", { name: "파일 가져오기" }).click();
  await expect(dialog(page)).toBeVisible();
}

async function download(page, run) {
  const [file] = await Promise.all([page.waitForEvent("download"), run()]);
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

test("열 이름이 같으면 두 번 눌러 추가하고 수정한다", async ({ page, server }) => {
  const grid = await make(page, server, table('importing: { modes: ["upsert", "append"] }'));
  await openImport(page);
  await choose(page, csv("주문.csv", "No.,품목,수량,주문일\n0002,공책,\"1,200\",2027.01.03\n0009,지우개,7,2027년 2월 1일\n"));
  await expect(primary(page)).toHaveText("1행 추가, 1행 수정");
  await expect(line(page, "changed").locator("[data-changed]")).toHaveText(/5\s*→\s*1,?200/);
  await primary(page).click();
  await expect(dialog(page).getByRole("heading", { name: "가져왔습니다" })).toBeVisible();
  await primary(page).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(grid.row("0009")).toContainText("지우개");
  await expect(grid.row("0002")).toContainText("1200");
  const [event] = await call(page, () => window.imports);
  expect(event).toMatchObject({ mode: "upsert", added: 1, changed: 1, removed: 0, failed: 0 });
  expect(event.rows.added).toEqual([{ code: "0009", item: "지우개", quantity: 7, day: "2027-02-01" }]);
  expect(await audits(page, "import")).toEqual([{ result: "started", count: 2, scope: "upsert" }, { result: "done", count: 2, scope: "upsert" }]);
});

test("이름이 비슷하기만 한 열은 묻고, 오류는 그 자리에서 고친다", async ({ page, server }) => {
  await make(page, server, table());
  await openImport(page);
  await choose(page, csv("a.csv", "주문번호표,품목,수량,비고\n0010,자,가나,메모\n0011,,3,\n"));
  await expect(dialog(page).getByRole("heading", { name: "열 연결" })).toBeVisible();
  await expect(dialog(page)).toContainText("꼭 있어야 하는 열이 연결되지 않았습니다: 주문 번호");
  await dialog(page).getByLabel("«주문번호표»을 가져올 열").selectOption("code");
  await primary(page).click();
  await expect(dialog(page)).toContainText("가져오지 않는 열: 비고");
  await expect(line(page, "error")).toHaveCount(2);
  await expect(primary(page)).toHaveText("반영할 행이 없습니다");
  const input = dialog(page).getByLabel("수량, 2행");
  await input.fill("12");
  await input.press("Enter");
  // 고친 행은 사라지지 않고 상태만 바뀐다.
  await expect(line(page, "new")).toHaveCount(1);
  await expect(primary(page)).toHaveText("1행 추가, 1행 제외");
  await dialog(page).getByRole("button", { name: "3행 빼기" }).click();
  await expect(primary(page)).toHaveText("1행 추가, 1행 제외");
  await primary(page).click();
  await expect(dialog(page).getByRole("heading", { name: "가져왔습니다" })).toBeVisible();
  expect((await call(page, () => window.imports))[0]).toMatchObject({ added: 1, failed: 0 });
});

test("전체 교체는 지울 행을 보이고 확인을 받는다", async ({ page, server }) => {
  const grid = await make(page, server, table('importing: { modes: ["replace"] }'));
  await openImport(page);
  await choose(page, csv("a.csv", "주문 번호,품목,수량\n0001,연필,3\n0004,풀,1\n"));
  await expect(primary(page)).toHaveText("1행 추가, 2행 삭제");
  await primary(page).click();
  await expect(dialog(page).getByRole("heading", { name: "표에서 2행을 지웁니다" })).toBeVisible();
  await expect(line(page, "missing")).toHaveCount(2);
  await expect(primary(page)).toBeDisabled();
  await dialog(page).getByLabel("2행을 지우는 것을 확인했습니다").check();
  await primary(page).click();
  await primary(page).click();
  await expect(grid.row("0002")).toHaveCount(0);
  // 파일에 없던 열의 값은 남는다.
  expect((await call(page, () => window.imports))[0]).toMatchObject({ added: 1, changed: 0, removed: 2 });
  await expect(grid.row("0001")).toContainText("2027-01-02");
});

test("날짜의 순서는 열 전체에 한 번만 묻는다", async ({ page, server }) => {
  await make(page, server, table());
  await openImport(page);
  await choose(page, csv("a.csv", "주문 번호,품목,주문일\n0010,자,03/04/2027\n0011,칼,05/06/2027\n"));
  await expect(dialog(page)).toContainText("«주문일»의 날짜 2개는 월과 일을 가릴 수 없습니다.");
  await dialog(page).getByRole("button", { name: "월/일/년" }).click();
  await expect(primary(page)).toHaveText("2행 추가");
  await dialog(page).getByRole("button", { name: /^추가 2/ }).click();
  await expect(line(page, "new").first()).toContainText("2027-03-04");
});

test("끌어 놓기와 붙여넣기로도 연다", async ({ page, server }) => {
  const grid = await make(page, server, table());
  await call(page, () => {
    const data = new DataTransfer();
    data.items.add(new File(["주문 번호,품목\n0020,붓\n"], "끌기.csv", { type: "text/csv" }));
    const host = document.querySelector("omgr-grid");
    host.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: data }));
    window.shown = Boolean(document.querySelector(".omgr-drop"));
    host.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
  });
  expect(await call(page, () => window.shown)).toBe(true);
  await expect(primary(page)).toHaveText("1행 추가");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await openImport(page);
  await call(page, () => {
    const data = new DataTransfer();
    data.setData("text/plain", "주문 번호\t품목\n0021\t먹\n");
    document.querySelector(".omgr-import-dialog").dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
  });
  await expect(primary(page)).toHaveText("1행 추가");
  await primary(page).click();
  await primary(page).click();
  await expect(grid.row("0021")).toContainText("먹");
});

test("읽지 못한 파일은 까닭을 알리고 표는 그대로 둔다", async ({ page, server }) => {
  await make(page, server, table());
  await openImport(page);
  await choose(page, { name: "a.xlsx", mimeType: "application/octet-stream", buffer: Buffer.from("그냥 글자") });
  await expect(dialog(page)).toContainText("파일의 내용이 확장자와 다릅니다");
  await expect(primary(page)).toBeDisabled();
  await dialog(page).getByRole("button", { name: "a.xlsx 빼기" }).click();
  await expect(primary(page)).toHaveText("파일 고르기");
  expect(await call(page, () => window.imports)).toEqual([]);
});

test("서버 처리 표는 서버의 판정을 따르고 실패한 행만 다시 보낸다", async ({ page, server }) => {
  await make(page, server, `{ loadPage, rowKey: "code", columns: ${columns}, pageSize: 10, audit: (entry) => { audits.push(entry); }, importing: { modes: ["upsert"], check, apply } }`, `
    window.asked = []; window.applied = [];
    window.loadPage = async ({ page, pageSize }) => ({ rows: ${rows}, total: 3, page, pageSize, resultId: "r" });
    window.check = async (request) => { asked.push(request); return { token: "t" + asked.length, rows: request.rows.map(({ index, key }) => ({ index, state: key === "0001" ? "changed" : "new", changes: key === "0001" ? [{ key: "quantity", before: 3, after: 9 }] : [] })) }; };
    window.apply = async (request) => { applied.push(request); return applied.length === 1 ? { applied: 1, failed: [{ index: 1, key: "item", code: "TAKEN", message: "이미 쓰는 품목입니다." }] } : { applied: request.rows.length }; };
  `);
  await openImport(page);
  await choose(page, csv("a.csv", "주문 번호,품목,수량\n0001,연필,9\n0030,붓,1\n"));
  await expect(primary(page)).toHaveText("1행 추가, 1행 수정");
  await primary(page).click();
  await expect(dialog(page).getByRole("heading", { name: "일부만 가져왔습니다" })).toBeVisible();
  await primary(page).click();
  await expect(line(page, "error")).toContainText("이미 쓰는 품목입니다.");
  const input = dialog(page).getByLabel("품목, 3행");
  await input.fill("새 붓");
  await input.press("Enter");
  await expect(primary(page)).toHaveText("고친 값 확인");
  await primary(page).click();
  await expect(primary(page)).toHaveText("1행 추가");
  await primary(page).click();
  await expect(dialog(page).getByRole("heading", { name: "가져왔습니다" })).toBeVisible();
  const sent = await call(page, () => window.applied);
  expect(sent[0]).toMatchObject({ mode: "upsert", token: "t1", remove: [], columns: ["code", "item", "quantity"] });
  expect(sent[1].rows).toEqual([{ index: 1, state: "new", key: "0030", row: { code: "0030", item: "새 붓", quantity: 1 } }]);
  expect(sent[1].requestKey).not.toBe(sent[0].requestKey);
  expect((await audits(page, "import")).map(({ result, count }) => [result, count])).toEqual([["started", 2], ["partial", 1], ["started", 1], ["done", 1]]);
});

test("권한이 없으면 가져오기가 보이지 않고 막힌 열은 연결할 수 없다", async ({ page, server }) => {
  await make(page, server, table("permissions: { import: false }"));
  await expect(page.getByRole("button", { name: "파일 가져오기" })).toHaveCount(0);
  expect(await call(page, () => { try { window.grid.openImport(); return null; } catch (error) { return error.code; } })).toBe("ACCESS_DENIED");
  expect(await audits(page, "import")).toMatchObject([{ result: "denied" }]);
  await make(page, server, table().replace('title: "수량",', 'title: "수량", permissions: { import: false },'));
  await openImport(page);
  await choose(page, csv("a.csv", "주문 번호,품목,수량\n0040,붓,1\n"));
  await expect(dialog(page).getByLabel("«수량»을 가져올 열").locator("option")).toHaveText(["가져오지 않음", "주문 번호", "품목", "주문일"]);
});

// ── 내보내기 ───────────────────────────────────────────────────

const panel = (page) => page.locator(".omgr-export");
const start = (page) => panel(page).locator(".omgr-primary");

test("브라우저 처리 표는 서버 없이 세 형식을 한 번에 받는다", async ({ page, server }) => {
  await make(page, server, table());
  await page.getByRole("button", { name: "내보내기" }).click();
  const xlsx = await download(page, () => start(page).click());
  expect(xlsx.name).toMatch(/^주문_\d{8}\.xlsx$/);
  expect(xlsx.bytes.subarray(0, 2).toString()).toBe("PK");
  await start(page).click();
  await panel(page).getByLabel("CSV").check();
  await expect(panel(page)).toContainText("앞자리가 0이거나");
  const text = (await download(page, () => start(page).click())).bytes.toString("utf8");
  expect(text).toBe("\ufeff주문 번호,품목,수량,주문일\r\n0001,연필,3,2027-01-02\r\n0002,공책,5,2027-01-03\r\n0003,'=1+1,-2,\r\n");
  await start(page).click();
  await panel(page).getByRole("radio", { name: "JSON" }).check();
  const json = JSON.parse((await download(page, () => start(page).click())).bytes.toString("utf8"));
  expect(json[0]).toEqual({ code: "0001", item: "연필", quantity: 3, day: "2027-01-02" });
  expect((await audits(page, "export")).filter(({ result }) => result === "done").map(({ scope, count }) => [scope, count])).toEqual([["xlsx:all", 3], ["csv:all", 3], ["json:all", 3]]);
});

test("고른 셀의 행과 열만, 조건을 뺀 전체도 내보낸다", async ({ page, server }) => {
  const grid = await make(page, server, table('exporting: { formats: ["json"] }'));
  await grid.row("0001").locator("td").nth(1).click();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowRight");
  await page.getByRole("button", { name: "내보내기" }).click();
  await panel(page).getByLabel(/^고른 셀/).check();
  const some = JSON.parse((await download(page, () => start(page).click())).bytes.toString("utf8"));
  expect(some).toHaveLength(2);
  expect(Object.keys(some[0])).toHaveLength(2);
  await call(page, () => window.grid.setSearch("연필"));
  await grid.settle();
  await start(page).click();
  await panel(page).getByLabel("조건을 뺀 전체").check();
  expect(JSON.parse((await download(page, () => start(page).click())).bytes.toString("utf8"))).toHaveLength(3);
});

test("형식마다 허용, 한도와 사유를 따로 확인한다", async ({ page, server }) => {
  await make(page, server, table('egress: { json: false, csv: { reason: "required" }, xlsx: { max: 2 }, copy: { max: 2 } }'));
  await page.getByRole("button", { name: "내보내기" }).click();
  await expect(panel(page).getByRole("radio", { name: "JSON" })).toBeHidden();
  await start(page).click();
  await expect(panel(page)).toContainText("2건까지");
  await panel(page).getByLabel("CSV").check();
  await start(page).click();
  await expect(panel(page)).toContainText("내보내는 이유를 적어 주세요");
  await panel(page).getByLabel("내보내는 이유 (필수)").fill("월말 정산");
  await download(page, () => start(page).click());
  const seen = await audits(page, "export");
  expect(seen[0]).toMatchObject({ result: "denied", code: "EXPORT_LIMIT", scope: "xlsx:all" });
  expect(seen.at(-1)).toMatchObject({ result: "done", scope: "csv:all", reason: "월말 정산" });
});

test("복사와 끌기의 한도는 파일과 따로 본다", async ({ page, server }) => {
  const grid = await make(page, server, table('egress: { copy: { max: 2 }, drag: false }'));
  const copied = () => call(page, () => {
    const data = new DataTransfer();
    document.activeElement.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }));
    return data.getData("text/plain");
  });
  await grid.row("0001").locator("td").nth(1).click();
  await page.keyboard.press("Shift+ArrowDown");
  expect(await copied()).toBe("0001\n0002");
  await page.keyboard.press("Shift+ArrowDown");
  expect(await copied()).toBe("");
  expect((await audits(page, "copy")).at(-1)).toMatchObject({ result: "denied", code: "EXPORT_LIMIT", count: 3 });
  const dragged = await call(page, () => !document.querySelector("omgr-grid tbody td:nth-child(2)").dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() })));
  expect(dragged).toBe(true);
});

test("다른 표와 자료를 시트로 더하고 내보낼 수 없는 표가 있으면 만들지 않는다", async ({ page, server }) => {
  await make(page, server, table('exporting: { formats: ["xlsx"], sheets: () => [window.other, { name: "요약", columns: [{ key: "n", title: "건수", type: "number" }], rows: [{ n: 3 }] }] }'));
  await call(page, async () => {
    const { createGrid } = await import("omgr");
    window.other = await createGrid(document.querySelector("#box"), { label: "둘째", rows: [{ key: "a", name: "가" }], columns: [{ key: "name", title: "이름" }] });
  });
  await expect(page.locator("omgr-grid").nth(1)).toHaveAttribute("data-status", "ready");
  await page.getByRole("button", { name: "내보내기" }).first().click();
  const { bytes } = await download(page, () => start(page).first().click());
  const names = await call(page, async (list) => {
    const api = await import("/dist/wasm/omgr_file_web.js");
    await api.default();
    const file = new api.ImportFile("a.xlsx", new Uint8Array(list), "");
    return JSON.parse(file.inspection()).sheets.map(({ name }) => name);
  }, [...bytes]);
  expect(names).toEqual(["주문", "둘째", "요약"]);
  await call(page, () => window.other.setPermissions({ export: false }));
  await start(page).first().click();
  await start(page).first().click();
  await expect(panel(page).first().locator(".omgr-error")).toBeVisible();
});

test("여러 파일에 겹친 키는 두 곳의 자리를 알린다", async ({ page, server }) => {
  await make(page, server, table());
  await openImport(page);
  await choose(page, csv("1월.csv", "주문 번호,품목\n0050,붓\n"), csv("2월.csv", "주문 번호,품목\n0051,먹\n0050,벼루\n"));
  await expect(line(page, "error")).toHaveCount(2);
  await expect(line(page, "error").first()).toContainText("파일 안에 같은 키가 있습니다. (2월.csv 3행과 겹침)");
  await dialog(page).getByRole("button", { name: "3행 빼기" }).click();
  // 하나를 빼면 다른 하나는 더는 겹치지 않는다.
  await expect(primary(page)).toHaveText("2행 추가, 1행 제외");
});

test("반영하기 직전에 원본이 바뀌었으면 다시 견주고, 같은 내용의 재시도는 같은 키를 쓴다", async ({ page, server }) => {
  await make(page, server, `{ loadPage, rowKey: "code", columns: ${columns}, pageSize: 10, importing: { modes: ["upsert"], check, apply } }`, `
    window.applied = []; window.checks = 0;
    window.loadPage = async ({ page, pageSize }) => ({ rows: ${rows}, total: 3, page, pageSize, resultId: "r" });
    window.check = async (request) => { checks += 1; return { token: "t" + checks, rows: request.rows.map(({ index }) => ({ index, state: "new" })) }; };
    window.apply = async (request) => {
      applied.push(request);
      if (applied.length < 3) throw Object.assign(new Error(), { code: ["IMPORT_CHANGED", "NETWORK_ERROR"][applied.length - 1] });
      return { applied: 1 };
    };
  `);
  await openImport(page);
  await choose(page, csv("a.csv", "주문 번호,품목\n0030,붓\n"));
  await expect(primary(page)).toHaveText("1행 추가");
  await primary(page).click();
  await expect(dialog(page)).toContainText("그사이 원본이 바뀌어 다시 견줬습니다.");
  await primary(page).click();
  await expect(dialog(page).locator(".omgr-import-status")).toHaveClass(/omgr-error/);
  await primary(page).click();
  await expect(dialog(page).getByRole("heading", { name: "가져왔습니다" })).toBeVisible();
  const [first, second, third] = await call(page, () => window.applied);
  expect([first.token, second.token, third.token]).toEqual(["t1", "t2", "t2"]);
  expect(second.requestKey).not.toBe(first.requestKey);
  expect(third.requestKey).toBe(second.requestKey);
});

test("여는 동안 권한이 사라지면 닫고, 고친 뒤 닫을 때는 한 번 더 묻는다", async ({ page, server }) => {
  await make(page, server, table());
  await openImport(page);
  await choose(page, csv("a.csv", "주문 번호,품목,수량\n0050,붓,가\n"));
  const input = dialog(page).getByLabel("수량, 2행");
  await input.fill("3");
  await input.press("Enter");
  await expect(primary(page)).toHaveText("1행 추가");
  await dialog(page).getByRole("button", { name: "닫기" }).click();
  await expect(dialog(page)).toContainText("고친 내용이 사라집니다.");
  await expect(dialog(page)).toBeVisible();
  await call(page, () => window.grid.setPermissions({ import: false }));
  await expect(dialog(page)).toHaveCount(0);
  expect(await call(page, () => window.imports)).toEqual([]);
});

test("앱의 검사 함수가 막은 값은 까닭을 보이고 고치면 다시 묻는다", async ({ page, server }) => {
  await make(page, server, table().replace('title: "수량", type: "number"', 'title: "수량", type: "number", import: { validate: (value) => (value > 10 ? "10개까지입니다." : null) }'));
  await openImport(page);
  await choose(page, csv("a.csv", "주문 번호,품목,수량\n0050,붓,30\n"));
  await expect(line(page, "error")).toContainText("10개까지입니다.");
  const input = dialog(page).getByLabel("수량, 2행");
  await input.fill("20");
  await input.press("Enter");
  await expect(line(page, "error")).toContainText("10개까지입니다.");
  await input.fill("9");
  await input.press("Enter");
  await expect(primary(page)).toHaveText("1행 추가");
});

test("앞의 값을 검사하는 동안 친 값도 반영한다", async ({ page, server }) => {
  await make(page, server, table().replace('title: "수량", type: "number"', 'title: "수량", type: "number", import: { validate: (value) => (value > 10 ? "10개까지입니다." : null) }'));
  await openImport(page);
  await choose(page, csv("a.csv", "주문 번호,품목,수량\n0050,붓,30\n"));
  await expect(line(page, "error")).toContainText("10개까지입니다.");
  // 20의 검사가 끝나 다시 그리기 전에 9를 친다.
  await page.evaluate(() => {
    const find = () => document.querySelector('.omgr-import-dialog input[data-focus^="edit:"]');
    const first = find();
    first.focus();
    first.value = "20";
    first.dispatchEvent(new Event("change", { bubbles: true }));
    first.value = "9";
    window.redrawn = new Promise((resolve) => { const wait = () => (find() && find() !== first ? resolve(find().value) : requestAnimationFrame(wait)); wait(); });
  });
  expect(await page.evaluate(() => window.redrawn)).toBe("9");
  await page.keyboard.press("Enter");
  await expect(primary(page)).toHaveText("1행 추가");
});

test("가린 열은 연결할 수 없고 CSV에도 가린 채로 나간다", async ({ page, server }) => {
  await make(page, server, `{ rows: [{ key: "a", name: "가", phone: "010-1234-5678" }], columns: [{ key: "name", title: "이름" }, { key: "phone", title: "전화", mask: "phone" }], pageSize: 10, importing: true, exporting: { formats: ["csv"] } }`);
  await openImport(page);
  await choose(page, csv("a.csv", "이름,전화\n나,010-9999-0000\n"));
  await expect(dialog(page).getByLabel("«전화»을 가져올 열").locator("option")).toHaveText(["가져오지 않음", "이름"]);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "내보내기" }).click();
  const text = (await download(page, () => start(page).click())).bytes.toString("utf8");
  expect(text).not.toContain("1234");
  expect(text).toContain("5678");
});

test("서버 처리 표는 서버가 다시 검사한 결과로 반영하고 목록을 새로 받는다", async ({ page, server, demo, traffic }) => {
  await page.goto(`${server}/files.html`);
  const grid = new Grid(page, page.locator("#orders omgr-grid"));
  await grid.settle();
  await page.getByRole("button", { name: "주문 CSV(오류 있음)" }).click();
  // 수량 0과 없는 분류는 서버만 아는 규칙이다.
  await expect(line(page, "error")).toHaveCount(2);
  await expect(primary(page)).toHaveText(/^1행 추가, .*2행 제외$/);
  await expect(line(page, "error").first()).toContainText("1302");
  await dialog(page).getByLabel("수량, 5행").fill("2");
  await dialog(page).getByLabel("수량, 5행").press("Enter");
  await expect(primary(page)).toHaveText("고친 값 확인");
  await primary(page).click();
  await expect(primary(page)).toHaveText(/^2행 추가, .*1행 제외$/);
  await primary(page).click();
  await expect(dialog(page).getByRole("heading", { name: "가져왔습니다" })).toBeVisible();
  await primary(page).click();
  await grid.find("1302");
  await expect(grid.rows).toHaveCount(1);
  await expect(grid.rows).toContainText("공책");
  await grid.find("1303");
  await grid.settle("noMatch");
});

test("서버 처리 표의 CSV는 이유를 적어야 받고 지금 조건만 담는다", async ({ page, server, demo, traffic }) => {
  await page.goto(`${server}/files.html`);
  const grid = new Grid(page, page.locator("#orders omgr-grid"));
  await grid.settle();
  await grid.find("0007");
  await expect(grid.rows).toHaveCount(1);
  await grid.element.getByRole("button", { name: "파일로 내보내기" }).click();
  await grid.panel.getByLabel("CSV").check();
  await grid.panel.locator(".omgr-primary").click();
  await expect(grid.panel.locator(".omgr-error")).toBeVisible();
  await grid.panel.getByLabel(/이유|사유/).fill("월말 대조");
  await grid.panel.locator(".omgr-primary").click();
  await expect(grid.panel).toContainText("1건을 파일로 만듭니다.");
  await grid.panel.locator(".omgr-primary").click();
  const save = grid.panel.getByRole("button", { name: "받기", exact: true });
  await expect(save).toBeEnabled();
  const { bytes, name } = await download(page, () => save.click());
  expect(name).toMatch(/\.csv$/);
  const text = bytes.toString("utf8");
  expect(text.startsWith("\uFEFF")).toBe(true);
  expect(text.trim().split("\r\n")).toHaveLength(2);
  expect(text).toContain("0007");
});

test("가져오기 권한이 없는 사용자에게는 단추가 없고 서버도 거부한다", async ({ page, server, demo }) => {
  await page.goto(`${server}/files.html?user=lee`);
  const grid = new Grid(page, page.locator("#orders omgr-grid"));
  await grid.settle();
  await expect(grid.element.getByRole("button", { name: "파일 가져오기" })).toHaveCount(0);
  const status = await call(page, async () => (await fetch("/api/imports/check", { method: "POST", headers: { "content-type": "application/json", "x-demo-user": "lee" }, body: JSON.stringify({ mode: "upsert", rows: [{ index: 0, row: { code: "0001" } }], columns: ["code"], keep: [] }) })).status);
  expect(status).toBe(403);
});

test("객체 안에 든 JSON 배열을 찾아 읽고, 여럿이면 바꿔 고른다", async ({ page, server }) => {
  await make(page, server, table());
  await openImport(page);
  const rows = [{ code: "0070", item: "붓" }];
  await choose(page, { name: "a.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ made: "2027-01-01", data: { rows, old: [{ code: "1", item: "a" }, { code: "2", item: "b" }] } })) });
  await expect(primary(page)).toHaveText("1행 추가");
  await dialog(page).getByRole("button", { name: "뒤로" }).click();
  await dialog(page).locator("select").filter({ hasText: "data.old" }).selectOption("data.old");
  await dialog(page).getByRole("button", { name: "확인하기" }).click();
  await expect(primary(page)).toHaveText("2행 추가");
});

test("확인하는 사이 앱이 자료를 바꾸면 다시 견준다", async ({ page, server }) => {
  const grid = await make(page, server, table('importing: { modes: ["upsert"] }'));
  await openImport(page);
  await choose(page, csv("a.csv", "주문 번호,품목\n0050,붓\n"));
  await expect(primary(page)).toHaveText("1행 추가");
  await call(page, () => window.grid.setRows([{ code: "0050", item: "먹", quantity: 1, day: null }]));
  await primary(page).click();
  await expect(dialog(page)).toContainText("그사이 원본이 바뀌어 다시 견줬습니다.");
  await expect(primary(page)).toHaveText("1행 수정");
  await primary(page).click();
  await primary(page).click();
  await expect(grid.rows).toHaveCount(1);
  await expect(grid.row("0050")).toContainText("붓");
});

test("견주기를 마치기 전에는 반영할 수 없고 방식은 마지막에 고른 것을 따른다", async ({ page, server }) => {
  await make(page, server, `{ loadPage, rowKey: "code", columns: ${columns}, pageSize: 10, importing: { modes: ["upsert", "update"], check, apply } }`, `
    window.applied = []; window.asked = [];
    window.loadPage = async ({ page, pageSize }) => ({ rows: ${rows}, total: 3, page, pageSize, resultId: "r" });
    window.check = async ({ mode, rows }) => {
      asked.push(mode);
      if (asked.length === 1) throw Object.assign(new Error(), { code: "NETWORK_ERROR" });
      return { rows: rows.map(({ index }) => ({ index, state: mode === "update" ? "changed" : "new" })) };
    };
    window.apply = async (request) => { applied.push(request.mode); return { applied: 1 }; };
  `);
  await openImport(page);
  await choose(page, csv("a.csv", "주문 번호,품목\n0001,붓\n"));
  await expect(dialog(page).locator(".omgr-import-status")).toHaveClass(/omgr-error/);
  await expect(primary(page)).toHaveText("고친 값 확인");
  await call(page, () => {
    const [upsert, update] = document.querySelectorAll('input[name="omgr-import-mode"]');
    update.click();
    upsert.click();
    document.querySelectorAll('input[name="omgr-import-mode"]')[1].click();
  });
  await expect(primary(page)).toHaveText("1행 수정");
  await primary(page).click();
  await expect(dialog(page).getByRole("heading", { name: "가져왔습니다" })).toBeVisible();
  expect(await call(page, () => window.applied)).toEqual(["update"]);
});

test("전체 교체가 실패하면 하나도 지우지 않은 것으로 알린다", async ({ page, server }) => {
  await make(page, server, table('importing: { modes: ["replace"], apply: async ({ rows }) => ({ applied: 0, failed: [{ index: rows[0].index, code: "INVALID" }] }) }'));
  await openImport(page);
  await choose(page, csv("a.csv", "주문 번호,품목\n0050,붓\n"));
  await primary(page).click();
  await dialog(page).getByRole("checkbox").check();
  await primary(page).click();
  await expect.poll(() => call(page, () => window.imports.length)).toBe(1);
  expect(await call(page, () => window.imports[0])).toMatchObject({ added: 0, removed: 0, failed: 1 });
  await expect(page.locator("omgr-grid tbody tr[data-key]")).toHaveCount(3);
});

test("합계를 넣어 내보낸 파일을 다시 가져오면 합계 행은 자료로 넣지 않고 알린다", async ({ page, server }) => {
  const grid = await make(page, server, table('aggregates: { columns: { quantity: ["sum"] } }, exporting: { formats: ["csv", "xlsx"], totals: true }, importing: { modes: ["upsert", "append"] }'));
  for (const format of ["CSV", "엑셀 (XLSX)"]) {
    await page.evaluate(() => window.grid.openExport());
    await grid.stage("choosing");
    await panel(page).getByRole("radio", { name: format }).check();
    const file = await download(page, () => panel(page).getByRole("button", { name: "파일 만들기" }).click());
    await grid.stage("done");
    await panel(page).getByRole("button", { name: "닫기" }).first().click();
    await openImport(page);
    await choose(page, { name: file.name, mimeType: "application/octet-stream", buffer: file.bytes });
    await expect(dialog(page)).toContainText("합계, 소계나 묶음 제목으로 보이는 1행을 뺐습니다.");
    await expect(primary(page)).not.toContainText("추가");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
  }
});

test("가져오는 도중에 언어를 바꿔도 하던 일을 새 언어로 이어 간다", async ({ page, server }) => {
  const grid = await make(page, server, table());
  await openImport(page);
  await choose(page, csv("a.csv", "주문 번호,품목,수량\n0010,자,가나\n0011,풀,3\n"));
  await expect(line(page, "error")).toHaveCount(1);
  await call(page, () => window.grid.setLocale("en"));
  await expect(dialog(page)).toHaveCount(1);
  await expect(line(page, "error")).toHaveCount(1);
  await expect(primary(page)).toHaveText("Add 1, Leave out 1");
  await primary(page).click();
  await expect.poll(() => call(page, () => window.imports.length)).toBe(1);
  await expect(grid.row("0011")).toContainText("풀");
});
