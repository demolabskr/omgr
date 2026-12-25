// 여러 표의 전체 작업 내역, 알림 경로와 승인을 기다리는 화면
import { expect, Grid, test } from "./fixtures.mjs";

const SERVER = `Object.assign(window, { asked: [], sent: [], shown: [], board: [
  { jobId: "a", title: "월말 주문", kind: "export", status: "running", createdAt: "2026-12-24T03:00:00Z", done: 30, total: 100, progress: 0.3 },
  { jobId: "b", title: "거래처 묶음", kind: "import", status: "queued", createdAt: "2026-12-24T02:00:00Z", position: 2, can: { prioritize: true } },
  { jobId: "c", title: "지난달 주문", kind: "export", status: "done", createdAt: "2026-12-23T02:00:00Z", total: 5 },
  { jobId: "d", title: "남의 대장", kind: "export", status: "running", createdAt: "2026-12-22T02:00:00Z", owner: "이가상" },
] });
window.connect = (extra = {}) => ({
  list: async ({ search = "", states, kinds, scope = "mine" }) => {
    asked.push({ search, states, kinds, scope });
    const jobs = board.filter((job) => (scope === "all" || !job.owner) && job.title.includes(search) && (!states || states.includes(job.status)) && (!kinds || kinds.includes(job.kind)));
    return { jobs: structuredClone(jobs), limits: { active: { used: 1, max: 2 }, rows: { used: 1200, max: 5000 } } };
  },
  get: async ({ jobIds }) => ({ jobs: structuredClone(board.filter(({ jobId }) => jobIds.includes(jobId))) }),
  cancel: async ({ jobId }) => Object.assign(board.find((job) => job.jobId === jobId), { status: "cancelled", code: "JOB_STOPPED" }),
  prioritize: async ({ jobId }) => Object.assign(board.find((job) => job.jobId === jobId), { position: 0, can: {} }),
  download: async ({ jobId }) => ({ blob: new Blob([jobId]), fileName: jobId + ".csv" }),
  interval: 200, ...extra,
});
window.jobs = connect();`;

async function open(page, server, code, before = "") {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([before, code]) => {
    window.omgr = await import("omgr");
    document.body.innerHTML = '<main id="box"></main><main id="more"></main>';
    for (const box of document.querySelectorAll("main")) Object.assign(box.style, { width: "1000px", maxWidth: "none", margin: 0 });
    new Function(before)();
    await new Function(`return (async () => { ${code} })()`)();
  }, [`${SERVER}\n${before}`, code]);
}

const table = (extra = "") => `{ rows: [{ id: "1", name: "가" }, { id: "2", name: "나" }], rowKey: "id", columns: [{ key: "id", title: "번호" }, { key: "name", title: "이름" }], label: "가상 표", ${extra} }`;
const center = (page) => page.locator(".omgr-job-center");
const item = (page, title) => center(page).locator(".omgr-jobs-item").filter({ hasText: title });

test("여러 표의 작업을 모아 찾고 거르며 허용된 일만 한다", async ({ page, server }) => {
  await open(page, server, `
    window.first = await omgr.createGrid(document.querySelector("#more"), { rows: Array.from({ length: 30000 }, (_, at) => ({ id: String(at), name: "이름 " + at })), rowKey: "id", columns: [{ key: "id", title: "번호" }, { key: "name", title: "이름" }], label: "큰 표", exporting: { formats: ["csv"], fileName: "큰 표", split: { rows: 7000 } } });
    window.center = await omgr.createJobCenter(document.querySelector("#box"), { jobs, grids: [first], scopes: ["mine", "all"] });`);
  await expect(center(page).locator(".omgr-jobs-title")).toHaveText(["월말 주문", "거래처 묶음", "지난달 주문"]);
  await expect(center(page)).toContainText("동시에 2개까지, 지금 1개 · 오늘 1,200 / 5,000행");
  await expect(item(page, "월말 주문").getByRole("button")).toHaveText(["취소"]);
  await expect(item(page, "거래처 묶음").getByRole("button")).toHaveText(["먼저 처리", "취소"]);
  await item(page, "거래처 묶음").getByRole("button", { name: "먼저 처리" }).click();
  await expect(item(page, "거래처 묶음").getByRole("button")).toHaveText(["취소"]);
  await center(page).getByLabel("상태").selectOption("done");
  await expect(center(page).locator(".omgr-jobs-title")).toHaveText(["지난달 주문"]);
  await expect(item(page, "지난달 주문").getByRole("button")).toHaveText(["받기"]);
  await center(page).getByLabel("상태").selectOption("");
  await center(page).getByLabel("이름으로 찾기").fill("없는 이름");
  await expect(center(page)).toContainText("조건에 맞는 작업이 없습니다.");
  await center(page).getByLabel("이름으로 찾기").fill("");

  // 남의 작업은 한 번 더 눌러야 멈추고 까닭을 적는다.
  await center(page).getByLabel("누구의 작업").selectOption("all");
  await expect(item(page, "남의 대장")).toContainText("이가상");
  await item(page, "남의 대장").getByRole("button").click();
  expect(await page.evaluate(() => board[3].status)).toBe("running");
  await item(page, "남의 대장").getByRole("button", { name: "한 번 더 누르면 이가상의 작업을 멈춥니다" }).click();
  await expect(item(page, "남의 대장")).toContainText("관리자가 멈춘 작업입니다.");

  // 보고 있는 조건에 맞지 않게 된 작업은 목록에서 빠진다.
  await center(page).getByLabel("누구의 작업").selectOption("mine");
  await center(page).getByLabel("상태").selectOption("active");
  await expect(center(page).locator(".omgr-jobs-title")).toHaveText(["월말 주문", "거래처 묶음"]);
  await page.evaluate(() => Object.assign(board[0], { status: "done" }));
  await expect(center(page).locator(".omgr-jobs-title")).toHaveText(["거래처 묶음"]);
  await center(page).getByLabel("상태").selectOption("");

  // 표가 화면에서 만든 파일도 창을 닫으면 여기에 모인다.
  await page.evaluate(() => first.openExport());
  await page.locator(".omgr-export").getByRole("button", { name: "파일 만들기" }).click();
  await page.locator(".omgr-export").getByRole("button", { name: "닫기" }).last().click();
  await expect(item(page, "큰 표").getByRole("button")).toHaveText(["받기", "목록에서 지우기"]);
  await expect(item(page, "큰 표")).toContainText("이 화면을 떠나면 사라집니다");
  await item(page, "큰 표").getByRole("button", { name: "목록에서 지우기" }).click();
  await expect(item(page, "큰 표")).toHaveCount(0);
  await page.evaluate(() => center.destroy());
  await expect(center(page)).toHaveCount(0);
});

test("토스트, 배지, 브라우저 알림과 앱의 함수를 따로 켜고 길마다 한 번만 알린다", async ({ page, server }) => {
  const before = `window.isGranted = "default";
    class Notice { constructor(title, { body }) { shown.push([title, body]); } close() {} static get permission() { return isGranted; } static async requestPermission() { isGranted = "granted"; return isGranted; } }
    window.Notification = Notice;`;
  const finish = () => page.evaluate(async () => {
    Object.assign(board[0], { status: "done", expiresAt: undefined });
    for (const grid of document.querySelectorAll("omgr-grid")) { await grid.refreshJobs(); await grid.refreshJobs(); }
  });
  const notice = page.locator(".omgr-job-notice");
  const toggle = page.getByRole("button", { name: /^작업(,|$)/ });

  // 같은 목록을 쓰는 표가 둘이어도 한 번만 알린다.
  await open(page, server, `
    for (const box of ["#box", "#more"]) await omgr.createGrid(document.querySelector(box), ${table("jobs: { ...jobs, notify: { toast: \"bottom\", send: (notice) => sent.push(notice) } }")});`, before);
  await expect(toggle.first()).toContainText("2");
  await finish();
  await expect(notice).toHaveCount(1);
  await expect(notice).toContainText("«월말 주문» 파일을 만들었습니다.");
  await expect(page.locator(".omgr-job-notices").first()).toHaveCSS("position", "fixed");
  expect(await page.evaluate(() => sent)).toEqual([{ jobId: "a", kind: "export", state: "done", title: "월말 주문", text: "«월말 주문» 파일을 만들었습니다." }]);

  // 토스트와 배지를 끄고 브라우저 알림만 쓴다. 누르기 전에는 묻지 않는다.
  await open(page, server, `window.grid = await omgr.createGrid(document.querySelector("#box"), ${table("jobs: { ...jobs, notify: { toast: false, badge: false, browser: true } }")});`, before);
  await expect(toggle).toHaveText("작업");
  await toggle.click();
  await page.getByRole("button", { name: "끝나면 브라우저 알림 받기" }).click();
  await expect(page.getByRole("button", { name: "끝나면 브라우저 알림 받기" })).toBeHidden();
  await page.keyboard.press("Escape");
  await finish();
  await expect.poll(() => page.evaluate(() => shown)).toEqual([["가상 표", "«월말 주문» 파일을 만들었습니다."]]);
  await expect(notice).toHaveCount(0);
});

test("승인을 기다리는 동안 누구의 승인인지 보이고, 바로 확인하거나 그만둘 수 있다", async ({ page, server }) => {
  const approve = `approveExport: async (request, { signal }) => {
      asked.push(request);
      signal.addEventListener("abort", () => sent.push("그만둠"), { once: true });
      if (window.refused) throw Object.assign(new Error("거절"), { code: "APPROVAL_REFUSED" });
      return window.agreed ? { approval: "ok" } : { pending: true, ticket: "t-1", by: "보안 담당", wait: 60 };
    }, egress: { csv: { approval: true, max: 100 }, print: { approval: true } }`;
  await open(page, server, `window.grid = await omgr.createGrid(document.querySelector("#box"), ${table(`exporting: { formats: ["csv"] }, printing: true, ${approve}`)});`);
  const grid = new Grid(page);
  const start = async () => {
    await page.evaluate(() => window.grid.openExport());
    await grid.panel.getByRole("button", { name: "파일 만들기" }).click();
  };
  await start();
  await expect(grid.panel).toContainText("보안 담당의 승인을 기다리고 있습니다.");
  await grid.panel.getByRole("button", { name: "승인됐는지 확인" }).click();
  await expect.poll(() => page.evaluate(() => asked.map(({ ticket }) => ticket ?? null))).toEqual([null, "t-1"]);
  await page.evaluate(() => { window.agreed = true; });
  const [download] = await Promise.all([page.waitForEvent("download"), grid.panel.getByRole("button", { name: "승인됐는지 확인" }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.csv$/);
  await expect(grid.panel.getByRole("button", { name: "승인됐는지 확인" })).toBeHidden();

  // 거절하면 까닭을 적고 파일을 만들지 않는다.
  await page.evaluate(() => { window.refused = true; });
  await grid.panel.getByRole("button", { name: "새로 내보내기" }).click();
  await grid.panel.getByRole("button", { name: "파일 만들기" }).click();
  await expect(grid.panel.locator(".omgr-error")).toHaveText("승인받지 못했습니다.");

  // 창을 닫으면 기다리기를 그만두고 앱에 알린다.
  await page.evaluate(() => { window.refused = false; window.agreed = false; window.sent = []; });
  await grid.panel.getByRole("button", { name: "닫기" }).click();
  await page.evaluate(() => window.grid.openPrint());
  const dialog = page.getByRole("dialog", { name: "인쇄" });
  await dialog.getByRole("button", { name: "인쇄", exact: true }).click();
  await expect(dialog).toContainText("보안 담당의 승인을 기다리고 있습니다.");
  await dialog.getByRole("button", { name: "취소" }).click();
  await expect.poll(() => page.evaluate(() => sent)).toContain("그만둠");
});

test("예제 화면에서 한도를 보이고, 승인을 기다린 뒤 다른 사용자의 작업을 멈춘다", async ({ page, server }) => {
  const demo = (body) => page.request.post(`${server}/api/demo`, { data: body }).then((answer) => expect(answer.ok()).toBe(true));
  await demo({ reset: true });
  await page.goto(`${server}/jobs.html?user=lee`);
  await page.getByRole("button", { name: "한 사람이 한 번에 하나, 하루 5,000행까지" }).click();
  await expect(center(page)).toContainText("오늘 0 / 5,000행");
  await expect(center(page).getByLabel("누구의 작업")).toHaveCount(0);
  await page.getByRole("button", { name: "내보내기에 승인 받기" }).click();
  await page.getByRole("button", { name: "파일로 내보내기" }).click();
  const panel = page.locator(".omgr-export");
  await panel.getByRole("button", { name: "대상 확인" }).click();
  await panel.getByRole("button", { name: "파일 만들기" }).click();
  await expect(panel).toContainText("가상 책임자의 승인을 기다리고 있습니다.");

  await demo({ requires: [], exportDelayMs: 20000, exportMode: "queued" });
  await panel.getByRole("button", { name: "닫기" }).last().click();
  await page.getByRole("button", { name: "파일로 내보내기" }).click();
  await panel.getByRole("button", { name: "대상 확인" }).click();
  await panel.getByRole("button", { name: "파일 만들기" }).click();
  await expect(panel).toContainText("차례를 기다리고 있습니다.");

  await page.goto(`${server}/jobs.html`);
  await center(page).getByLabel("누구의 작업").selectOption("all");
  const other = center(page).locator(".omgr-jobs-item");
  await expect(other).toContainText("lee");
  await other.getByRole("button", { name: "취소" }).click();
  await other.getByRole("button", { name: "한 번 더 누르면 lee의 작업을 멈춥니다" }).click();
  await expect(other).toContainText(/취소/);
  await demo({ reset: true });
});
