// 나눠 만들기와 나눠 가져오기, 백그라운드 작업
import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import { expect, Grid, test } from "./fixtures.mjs";

/** 서버의 작업을 화면 안에서 흉내 낸다. `board`를 고치면 다음 확인 때 바뀐다. */
async function make(page, server, options, before = "") {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([text, before]) => {
    const { createGrid } = await import("omgr");
    document.body.innerHTML = '<main id="box"></main>';
    Object.assign(document.querySelector("#box").style, { width: "1200px", maxWidth: "none", margin: 0, padding: 0 });
    Object.assign(window, { audits: [], events: [], calls: [], parts: [] });
    new Function(before)();
    window.grid = await createGrid(document.querySelector("#box"), new Function(`return (${text})`)());
    window.grid.on("job", ({ jobId, status }) => { events.push(`${jobId}:${status}`); });
  }, [options, before]);
  const grid = new Grid(page);
  await grid.settle();
  return grid;
}

const many = (count) => `Array.from({ length: ${count} }, (_, at) => ({ code: String(at + 1).padStart(5, "0"), item: "품목 " + (at + 1), quantity: at % 9 }))`;
const columns = `[
  { key: "code", title: "주문 번호", import: { identifier: true, required: true } },
  { key: "item", title: "품목" },
  { key: "quantity", title: "수량", type: "number" },
]`;
const table = (rows, extra = "") => `{ rows: ${rows}, rowKey: "code", columns: ${columns}, label: "주문", pageSize: 10, audit: (entry) => { audits.push(entry); }, exporting: true, importing: true, ${extra} }`;
const board = `window.board = []; window.connect = (extra = {}) => ({
  list: async () => { calls.push("list"); return { jobs: structuredClone(board) }; },
  get: async ({ jobIds }) => { calls.push("get"); return { jobs: structuredClone(board.filter(({ jobId }) => jobIds.includes(jobId))) }; },
  interval: 200, ...extra,
});`;

const dialog = (page) => page.locator(".omgr-import-dialog");
const primary = (page) => dialog(page).locator(".omgr-primary");
const toggle = (page) => page.getByRole("button", { name: /^작업(,|$)/ });
const list = (page) => page.getByRole("dialog", { name: "작업" });
const item = (page, title) => list(page).locator(".omgr-jobs-item").filter({ hasText: title });
const notice = (page) => page.locator(".omgr-job-notice");
const run = (page, code, ...args) => page.evaluate(code, ...args);
const lines = (from, count, wrong = -1) => `주문 번호,품목,수량\n${Array.from({ length: count }, (_, at) => `${from + at},새 품목,${at === wrong ? "많이" : 1}`).join("\n")}\n`;
const csv = (name, text) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text) });

async function choose(page, ...files) {
  await page.getByRole("button", { name: "파일 가져오기" }).click();
  await dialog(page).locator("input[type=file]").setInputFiles(files);
}

async function download(page, action) {
  const [file] = await Promise.all([page.waitForEvent("download"), action()]);
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

test("연결한 작업이 없으면 단추가 없고, 끝난 작업은 한 번만 알린다", async ({ page, server }) => {
  await make(page, server, table(many(3)));
  await expect(toggle(page)).toHaveCount(0);
  await make(page, server, table(many(3), "jobs: connect()"), `${board} board.push({ jobId: "a", title: "월말", status: "running", createdAt: "2026-12-24T00:00:00Z", done: 30, total: 100, progress: 0.3 });`);
  await expect(toggle(page)).toContainText("1");
  await run(page, () => { Object.assign(board[0], { status: "partial", kind: "import", applied: 97, excluded: 3 }); });
  await expect(notice(page)).toContainText("«월말»에서 97건만 반영하고 3건은 뺐습니다.");
  await notice(page).getByRole("button", { name: "작업 보기" }).click();
  await expect(notice(page)).toHaveCount(0);
  await expect(item(page, "월말")).toContainText("일부만 완료 · 97건 반영 · 3건 제외");
  // 다시 받거나 표를 옮겨 붙여도 되풀이하지 않는다.
  await run(page, async () => { await grid.refreshJobs(); document.querySelector("main").append(grid); await grid.refreshJobs(); });
  await expect(notice(page)).toHaveCount(0);
  expect(await run(page, () => window.events)).toEqual(["a:partial"]);
});

test("늦게 온 답이 끝난 작업을 되돌리지 않고 할 수 있는 일만 보인다", async ({ page, server }) => {
  await make(page, server, table(many(3), `jobs: connect({
    cancel: async ({ jobId, requestKey }) => { calls.push(requestKey); Object.assign(board[0], { status: "cancelling" }); return board[0]; },
    regenerate: async () => { Object.assign(board[0], { status: "queued", attempt: 1 }); return board[0]; },
    download: async () => ({ blob: new Blob(["x"]), fileName: "월말.csv" }),
    statuses: { reviewing: { title: "검토하는 중", as: "running" } },
  })`), `${board} board.push({ jobId: "a", title: "월말", status: "reviewing" });`);
  await toggle(page).click();
  await expect(item(page, "월말")).toContainText("검토하는 중");
  await item(page, "월말").getByRole("button", { name: "취소" }).click();
  await expect(item(page, "월말")).toContainText("취소하는 중");
  await expect(item(page, "월말").getByRole("button")).toHaveCount(0);
  await run(page, () => { board[0].status = "cancelled"; });
  await expect(item(page, "월말")).toContainText("취소됨");
  await run(page, async () => { board[0].status = "running"; await grid.refreshJobs(); });
  await expect(item(page, "월말")).toContainText("취소됨");
  await item(page, "월말").getByRole("button", { name: "다시 만들기" }).click();
  await expect(item(page, "월말")).toContainText("기다리는 중");
  await run(page, () => { Object.assign(board[0], { status: "done", expiresAt: new Date(Date.now() + 1500).toISOString() }); });
  await expect(item(page, "월말").getByRole("button", { name: "받기" })).toBeVisible();
  await expect(item(page, "월말")).toContainText("보관 기간 끝남");
  await expect(item(page, "월말").getByRole("button", { name: "받기" })).toHaveCount(0);
  await expect(item(page, "월말").getByRole("button", { name: "다시 만들기" })).toBeVisible();
  const kept = await run(page, () => window.audits.filter(({ action }) => action.startsWith("job.")).map(({ action, result }) => `${action}:${result}`));
  expect(kept).toEqual(["job.cancel:done", "job.regenerate:done"]);
});

test("연결 오류만 저절로 다시 하고 같은 요청 키를 쓴다", async ({ page, server }) => {
  await make(page, server, table(many(3), `jobs: connect({
    retry: async ({ requestKey }) => {
      parts.push(requestKey);
      if (parts.length < 3) throw Object.assign(new Error(), { code: "SERVER_BUSY", retryAfter: parts.length === 1 ? 0 : 30 });
      Object.assign(board[0], { status: "queued", attempt: 1 });
      return board[0];
    },
    cancel: async () => { parts.push("cancel"); throw Object.assign(new Error(), { code: "ACCESS_DENIED" }); },
  })`), `${board} board.push({ jobId: "a", title: "월말", status: "failed", code: "EXPORT_GENERATION_FAILED" });`);
  await toggle(page).click();
  await item(page, "월말").getByRole("button", { name: "다시 시도" }).click();
  await expect(item(page, "월말")).toContainText(/초 뒤 다시 시도합니다 \(2\/3\)/);
  await item(page, "월말").getByRole("button", { name: "지금 다시 시도" }).click();
  await expect(item(page, "월말")).toContainText("기다리는 중");
  expect(new Set(await run(page, () => window.parts)).size).toBe(1);
  await item(page, "월말").getByRole("button", { name: "취소" }).click();
  await expect(item(page, "월말")).toContainText("권한");
  expect(await run(page, () => window.parts.filter((name) => name === "cancel").length)).toBe(1);
});

test("행이 많으면 창을 닫아도 만들고 나눈 파일을 ZIP 하나로 준다", async ({ page, server }) => {
  const grid = await make(page, server, table(many(30_000), "exporting: { fileName: \"주문\", formats: [\"csv\"], split: { rows: 7000 } }"));
  await page.getByRole("button", { name: "파일로 내보내기" }).click();
  await expect(grid.panel).toContainText("7,000행씩 파일 5개로 나눠 ZIP 하나로 받습니다.");
  await grid.panel.getByRole("button", { name: "파일 만들기" }).click();
  await grid.panel.getByRole("button", { name: "닫기" }).last().click();
  await expect(notice(page)).toContainText("파일을 만들었습니다.");
  const { name, bytes } = await download(page, () => notice(page).getByRole("button", { name: "받기" }).click());
  expect(name).toBe("주문.zip");
  const files = unzipSync(bytes);
  expect(Object.keys(files)).toEqual(["주문_001.csv", "주문_002.csv", "주문_003.csv", "주문_004.csv", "주문_005.csv"]);
  const read = Object.values(files).map((file) => strFromU8(file).trim().split("\r\n"));
  expect(read.map((file) => file.length - 1)).toEqual([7000, 7000, 7000, 7000, 2000]);
  expect(read[1][1]).toContain("07001");
});

test("파일 10개의 반영 단위를 고르고 뺀 파일은 이어서 고친다", async ({ page, server }) => {
  await make(page, server, table(many(3)));
  await choose(page, ...Array.from({ length: 10 }, (_, at) => csv(`${at + 1}.csv`, lines(1000 + at * 10, 5, [2, 5, 8].includes(at) ? 1 : -1))));
  const group = dialog(page).getByRole("group", { name: "오류가 있을 때" });
  await expect(group.getByText("모두 맞아야 반영 (0행)")).toBeVisible();
  await expect(primary(page)).toBeDisabled();
  await group.getByText("오류가 있는 행만 빼고 반영 (47행)").click();
  await expect(primary(page)).toHaveText(/47행 추가/);
  await group.getByText("오류가 있는 파일만 빼고 반영 (35행)").click();
  await expect(primary(page)).toHaveText(/35행 추가/);
  await primary(page).click();
  await expect(dialog(page).getByRole("heading", { name: "가져왔습니다" })).toBeVisible();
  await dialog(page).getByRole("button", { name: "남은 15행 고치기" }).click();
  await expect(dialog(page)).toContainText("오류 3");
  await expect(page.locator("omgr-grid")).toContainText("38");
});

const sending = (body) => `importing: { chunk: 100, modes: ["append"], check: async ({ rows }) => ({ rows: rows.map(({ index }) => ({ index, state: "new" })), missing: [], token: "t" }), apply: async (request) => { parts.push({ key: request.requestKey, index: request.part?.index, rows: request.rows.length }); ${body} return { applied: request.rows.length }; } }`;
const remote = (body, extra = "") => `{ loadPage: async () => ({ rows: [{ key: "1", code: "00001", item: "가", quantity: 1 }], total: 1, page: 1, pageSize: 10, resultId: "r" }), rowKey: "code", columns: ${columns}, label: "주문", pageSize: 10, audit: (entry) => { audits.push(entry); }, ${sending(body)}, ${extra} }`;

test("나눠 보내다 끊기면 반영한 것을 알리고 멈춘 구간부터 잇는다", async ({ page, server }) => {
  await make(page, server, remote('if (request.part.index === 2 && !window.fixed) throw Object.assign(new Error(), { code: "NETWORK_ERROR" });', "jobs: null"));
  await choose(page, csv("a.csv", lines(1000, 450)));
  await primary(page).click();
  await expect(dialog(page)).toContainText("450행 가운데 200행을 보냈습니다.");
  for (let at = 0; at < 3; at += 1) await dialog(page).getByRole("button", { name: "지금 다시 시도" }).click();
  await expect(dialog(page).getByRole("heading", { name: "중간에 멈췄습니다" })).toBeVisible();
  await expect(dialog(page)).toContainText("450행 가운데 200행을 반영했습니다. 250행이 남았습니다.");
  await run(page, () => { window.fixed = true; });
  await dialog(page).getByRole("button", { name: "이어서 반영" }).click();
  await expect(dialog(page).getByRole("heading", { name: "가져왔습니다" })).toBeVisible();
  const parts = await run(page, () => window.parts);
  expect(parts.map(({ index }) => index)).toEqual([0, 1, 2, 2, 2, 2, 2, 3, 4]);
  expect(new Set(parts.map(({ key }) => key)).size).toBe(1);
});

test("보내는 중에 닫으면 작업 목록에서 이어지고 멈추면 다시 연다", async ({ page, server }) => {
  await make(page, server, remote("await new Promise((resolve) => { window.go = resolve; });"));
  await choose(page, csv("a.csv", lines(1000, 300)));
  await primary(page).click();
  await expect(dialog(page)).toContainText("300행 가운데 0행을 보냈습니다.");
  await dialog(page).getByRole("button", { name: "닫기" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await run(page, () => window.go());
  await toggle(page).click();
  await expect(item(page, "a.csv")).toContainText("100 / 300건");
  await item(page, "a.csv").getByRole("button", { name: "취소" }).click();
  await run(page, () => window.go());
  await expect(item(page, "a.csv")).toContainText("취소됨");
  await item(page, "a.csv").getByRole("button", { name: "열기" }).click();
  await expect(dialog(page).getByRole("heading", { name: "중간에 멈췄습니다" })).toBeVisible();
  await expect(dialog(page)).toContainText("200행을 반영했습니다. 100행이 남았습니다.");
  await dialog(page).getByRole("button", { name: "이어서 반영" }).click();
  await expect.poll(() => run(page, () => window.parts.length)).toBe(3);
  await run(page, () => window.go());
  await expect(dialog(page).getByRole("heading", { name: "가져왔습니다" })).toBeVisible();
});

test("볼 수 없게 된 작업의 이름과 늦게 온 파일을 남기지 않는다", async ({ page, server }) => {
  await make(page, server, table(many(3), `jobs: connect({
    download: () => new Promise((resolve) => { window.give = () => resolve({ blob: new Blob(["비밀"]), fileName: "비밀.csv" }); }),
  })`), `${board} board.push({ jobId: "a", title: "비밀 대장", status: "running" });`);
  await expect(toggle(page)).toContainText("1");
  await run(page, () => { board[0].status = "failed"; });
  await expect(notice(page)).toContainText("비밀 대장");
  await run(page, async () => { Object.assign(board[0], { status: "done", attempt: 1 }); await grid.refreshJobs(); });
  await toggle(page).click();
  await item(page, "비밀 대장").getByRole("button", { name: "받기" }).click();
  let saved = 0;
  page.on("download", () => { saved += 1; });
  await run(page, async () => { board.length = 0; await grid.refreshJobs(); window.give(); });
  await expect(item(page, "비밀 대장")).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(saved).toBe(0);
  expect(await run(page, () => document.querySelector("#box").innerHTML.includes("비밀"))).toBe(false);
});

test("더 보기로 받은 작업도 상태를 따라간다", async ({ page, server }) => {
  await make(page, server, table(many(3), `jobs: connect({
    get: undefined,
    list: async ({ cursor = "0", limit }) => ({ jobs: structuredClone(board.slice(+cursor, +cursor + limit)), next: +cursor + limit < board.length ? String(+cursor + limit) : null }),
  })`), `${board} for (let at = 0; at < 45; at += 1) board.push({ jobId: "j" + at, title: "작업 " + at, status: at === 30 ? "running" : "done", createdAt: new Date(2026, 1, 1, 0, 60 - at).toISOString() });`);
  await expect(toggle(page)).toHaveCount(1);
  await toggle(page).click();
  await list(page).getByRole("button", { name: "지난 작업 더 보기" }).click();
  await expect(item(page, "작업 30")).toContainText("처리하는 중");
  await run(page, () => { Object.assign(board[30], { status: "failed" }); });
  await expect(item(page, "작업 30")).toContainText("실패");
  await expect(list(page).locator(".omgr-jobs-item")).toHaveCount(40);
});

const served = (status, extra = "") => `{ ${remote("").slice(2, -4)}, exporting: { basis: "run" }, pollInterval: 200,
  prepareExport: async ({ columns }) => ({ confirmationId: "c", count: 1, columns }),
  startExport: async () => { board.unshift({ jobId: "x", title: "주문", status: "running" }); return { jobId: "x", status: "running" }; },
  getExportStatus: async () => { calls.push("status"); ${status} },
  downloadExport: async () => ({ blob: new Blob(["PK"]), fileName: "x.xlsx" }), ${extra} }`;

test("상태를 잠깐 묻지 못해도 실패로 알리지 않고, 취소하지 못하면 까닭을 알린다", async ({ page, server }) => {
  const grid = await make(page, server, served(
    'if (calls.filter((name) => name === "status").length < 3) throw Object.assign(new Error(), { code: "SERVER_BUSY", retryAfter: 0.1 }); return window.answer ?? { jobId: "x", status: "running" };',
    'jobs: connect({ cancel: async () => { throw Object.assign(new Error(), { code: "ACCESS_DENIED" }); } })',
  ), board);
  await page.getByRole("button", { name: "파일로 내보내기" }).click();
  await grid.panel.locator(".omgr-primary").click();
  await grid.panel.getByRole("button", { name: "파일 만들기" }).click();
  await expect.poll(() => run(page, () => calls.filter((name) => name === "status").length)).toBeGreaterThan(3);
  await grid.stage("waiting");
  await grid.panel.getByRole("button", { name: "만들기 멈추기" }).click();
  await expect(grid.panel).toContainText("권한");
  await expect(grid.panel.getByRole("button", { name: "만들기 멈추기" })).toBeEnabled();
  // 창을 연 채 보관 기간이 지나면 받기를 막는다.
  await run(page, () => { window.answer = { jobId: "x", status: "done", expiresAt: new Date(Date.now() + 900).toISOString() }; });
  await grid.stage("ready");
  await grid.stage("failed");
  await expect(grid.panel).toContainText("받을 수 있는 기간이 지났습니다");
});

test("보내기 시작하자마자 닫고 멈춰도 잃은 답을 알리고 이어 간다", async ({ page, server }) => {
  await make(page, server, remote('if (!window.fixed) throw Object.assign(new Error(), { code: "NETWORK_ERROR" });'));
  await choose(page, csv("a.csv", lines(1000, 300)));
  await expect(primary(page)).toHaveText("300행 추가");
  await run(page, () => {
    const box = document.querySelector(".omgr-import-dialog");
    box.querySelector(".omgr-primary").click();
    [...box.querySelectorAll("button")].find((element) => element.getAttribute("aria-label") === "닫기").click();
  });
  await expect(dialog(page)).toHaveCount(0);
  await toggle(page).click();
  await item(page, "a.csv").getByRole("button", { name: "취소" }).click();
  await item(page, "a.csv").getByRole("button", { name: "열기" }).click();
  await expect(dialog(page)).toContainText("반영됐는지 알 수 없습니다");
  await run(page, () => { window.fixed = true; });
  await dialog(page).getByRole("button", { name: "이어서 반영" }).click();
  await expect(dialog(page).getByRole("heading", { name: "가져왔습니다" })).toBeVisible();
  expect(new Set(await run(page, () => parts.map(({ key }) => key))).size).toBe(1);
});

test("시작했다는 답이 오기 전에 창을 닫아도 작업을 놓치지 않는다", async ({ page, server }) => {
  const grid = await make(page, server, served('return { jobId: "x", status: "done" };', 'startExport: () => new Promise((resolve) => { window.go = () => resolve({ jobId: "x", status: "running" }); })'));
  await page.getByRole("button", { name: "파일로 내보내기" }).click();
  await grid.panel.locator(".omgr-primary").click();
  await grid.panel.getByRole("button", { name: "파일 만들기" }).click();
  await grid.stage("starting");
  await grid.panel.getByRole("button", { name: "닫기" }).click();
  await run(page, () => window.go());
  await expect(notice(page)).toContainText("«주문» 파일을 만들었습니다.");
});

test("앱의 목록에 늦게 나온 작업도 기다렸다가 알리고, 거부되면 이름을 지운다", async ({ page, server }) => {
  const grid = await make(page, server, served('return { jobId: "x", status: "running" };', `
    startExport: async () => ({ jobId: "late", status: "running" }),
    jobs: connect({ list: async () => { calls.push("list"); if (window.denied) throw Object.assign(new Error(), { code: "ACCESS_DENIED" }); return { jobs: structuredClone(board) }; } })`), board);
  await page.getByRole("button", { name: "파일로 내보내기" }).click();
  await grid.panel.locator(".omgr-primary").click();
  await grid.panel.getByRole("button", { name: "파일 만들기" }).click();
  await grid.stage("waiting");
  await grid.panel.getByRole("button", { name: "닫기" }).click();
  await expect.poll(() => run(page, () => calls.filter((name) => name === "get").length)).toBeGreaterThan(1);
  await run(page, () => { board.push({ jobId: "late", title: "늦은 대장", status: "failed", code: "EXPORT_GENERATION_FAILED" }); });
  await expect(notice(page)).toContainText("늦은 대장");
  await run(page, async () => { window.denied = true; await grid.refreshJobs(); });
  await expect(notice(page)).toHaveCount(0);
});

test("검사할 때 뺀 행을 되돌리면 서버에 다시 묻는다", async ({ page, server }) => {
  await make(page, server, remote("").replace('modes: ["append"]', 'modes: ["append", "upsert"]'));
  await choose(page, csv("a.csv", lines(1000, 3)));
  await expect(primary(page)).toHaveText("3행 추가");
  const row = dialog(page).locator("tbody tr").first();
  await row.getByRole("button", { name: "빼기" }).click();
  await expect(primary(page)).toHaveText("2행 추가, 1행 제외");
  await row.getByRole("button").last().click();
  await expect(primary(page)).toHaveText("3행 추가");
  await row.getByRole("button", { name: "빼기" }).click();
  await dialog(page).getByText("추가하고 수정").click();
  await expect(primary(page)).toHaveText("2행 추가, 1행 제외");
  await row.getByRole("button").last().click();
  await expect(primary(page)).toHaveText("고친 값 확인");
});

test("예제: 서버 작업을 만들어 받고, 3,000건을 나눠 넣는다", async ({ page, server, demo, traffic }) => {
  await demo({ reset: true });
  await page.goto(`${server}/jobs.html`);
  const grid = new Grid(page, page.locator("omgr-grid"));
  await grid.settle();
  await run(page, () => fetch("/api/demo/jobs", { method: "POST", headers: { "content-type": "application/json", "x-demo-user": "kim" }, body: JSON.stringify({ scripts: ["export"], durationMs: 0 }) }).then(() => document.querySelector("omgr-grid").refreshJobs()));
  await toggle(page).click();
  const { name, bytes } = await download(page, () => item(page, "월말 주문 전체").getByRole("button", { name: "받기" }).click());
  expect(name).toBe("month.zip");
  expect(Object.keys(unzipSync(bytes))).toEqual(["month_001.csv", "month_002.csv", "month_003.csv"]);
  await expect(item(page, "월말 주문 전체")).toContainText("1 / 10번 받음");
  await list(page).getByRole("button", { name: "닫기" }).click();
  await page.getByRole("button", { name: "주문 3,000건을 나눠 보내기" }).click();
  await primary(page).click();
  await expect(dialog(page).getByRole("heading", { name: "가져왔습니다" })).toBeVisible();
  await primary(page).click();
  await expect(grid.element).toContainText("4,250");
  expect(traffic.errors).toEqual([]);
});
