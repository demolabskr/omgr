import { expect, open, readSheet, test } from "./fixtures.mjs";

const button = (grid, name) => grid.panel.getByRole("button", { name });

async function start(grid, scope) {
  await grid.element.getByRole("button", { name: "내보내기" }).first().click();
  await grid.stage("choosing");
  if (scope) await grid.panel.getByRole("radio", { name: scope }).check();
}
async function confirm(grid, count) {
  await button(grid, "대상 확인").click();
  await grid.stage("confirming");
  await expect(grid.panel).toContainText(`${count}`);
}
async function save(page, grid) {
  await grid.stage("ready");
  const [download] = await Promise.all([page.waitForEvent("download"), button(grid, "받기").click()]);
  await grid.stage("done");
  return readSheet(download);
}

test("검색 결과 전체 135건과 선택 3건을 XLSX로 받는다", async ({ page, server, demo, traffic }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.books();
  await expect(grid.rows).toHaveCount(30);
  await start(grid);
  await confirm(grid, 135);
  await button(grid, "파일 만들기").click();
  const all = await save(page, grid);
  expect(all.length).toBe(136);
  const codes = all.slice(1).map((row) => row[0].value);
  expect(new Set(codes).size).toBe(135);
  expect(codes[0]).toBe("0001");
  expect(codes.at(-1)).toBe("0135");
  expect(all.flat().some((cell) => cell.formula)).toBe(false);
  await button(grid, "닫기").click();

  await grid.check("ord-0002");
  await grid.goto(2);
  await expect(grid.row("ord-0060")).toBeVisible();
  await grid.check("ord-0060");
  await grid.check("ord-0032");
  await start(grid, /선택/);
  // 세 열만 남긴다.
  for (const box of await grid.panel.getByRole("checkbox").all()) {
    const name = await box.evaluate((node) => node.closest("label")?.innerText.trim());
    await box.setChecked(["주문 코드", "수량", "메모"].includes(name));
  }
  await confirm(grid, 3);
  await button(grid, "파일 만들기").click();
  const some = await save(page, grid);
  expect(some.length).toBe(4);
  expect(some[0].map((cell) => cell.value)).toEqual(["주문 코드", "수량", "메모"]);
  expect(some.slice(1).map((row) => row[0].value)).toEqual(["0002", "0032", "0060"]);
  expect(some[1][0].type).toBe("string");
  expect(some[1][2]).toEqual({ value: "=1+1", type: "string", formula: false });
  expect(some[2][1]).toEqual({ value: -2, type: "number", formula: false });
  expect(traffic.starts.length).toBe(2);
});

test("제한 계정의 파일에 비공개 열이 없다", async ({ page, server, demo }) => {
  const grid = await open(page, server, "park");
  await grid.settle();
  await grid.books();
  await start(grid);
  await expect(grid.panel).not.toContainText("연락처");
  await confirm(grid, 135);
  await button(grid, "파일 만들기").click();
  const sheet = await save(page, grid);
  expect(JSON.stringify(sheet)).not.toMatch(/연락처|010-0000/);
});

test("출력 열이 없으면 요청하지 않고, 건수가 같아도 대상이 바뀌면 다시 확인한다", async ({ page, server, demo, traffic }) => {
  const prepares = [];
  page.on("request", (request) => request.url().endsWith("/exports/prepare") && prepares.push(request));
  const grid = await open(page, server);
  await grid.settle();
  await grid.books();
  await start(grid);
  const boxes = await grid.panel.getByRole("checkbox").all();
  for (const box of boxes) await box.uncheck();
  if (await button(grid, "대상 확인").isEnabled()) await button(grid, "대상 확인").click();
  await page.waitForTimeout(150);
  expect(prepares.length).toBe(0);
  for (const box of boxes) await box.check();
  await confirm(grid, 135);
  await demo({ swap: true });
  await button(grid, "파일 만들기").click();
  await grid.stage("failed");
  await expect(button(grid, "받기")).toHaveCount(0);
  expect(traffic.starts.length).toBe(1);
});

test("응답을 잃은 요청과 상태 확인 실패를 기존 작업으로 이어 간다", async ({ page, server, demo, traffic }) => {
  await demo({ exportMode: "queued", exportDelayMs: 1500 });
  const grid = await open(page, server);
  await grid.settle();
  await grid.books();
  await start(grid);
  await confirm(grid, 135);
  await demo({ failNext: { route: "start", code: "NETWORK_ERROR", afterWork: true } });
  await button(grid, "파일 만들기").click();
  await grid.stage("failed");
  // 잠깐의 연결 오류는 저절로 다시 묻는다. 여기서는 그 밖의 오류를 본다.
  await demo({ failNext: { route: "status", code: "RESPONSE_INVALID" } });
  await button(grid, "다시 시도").click();
  await grid.stage("waiting");
  expect(traffic.starts.length).toBe(2);
  expect(traffic.starts[0].requestKey).toBe(traffic.starts[1].requestKey);
  await grid.stage("failed");
  // 작업이 진행되는 동안 목록은 계속 쓸 수 있고 대상은 바뀌지 않는다.
  await grid.find("0200");
  await expect.poll(async () => (await grid.state()).search).toBe("0200");
  await button(grid, "다시 시도").click();
  await grid.stage("ready");
  await expect(grid.panel).toContainText("이전");
  const sheet = await save(page, grid);
  expect(sheet.length).toBe(136);
  expect(traffic.starts.length).toBe(2);
});

test("생성이 실패하면 파일을 주지 않고 새 요청으로 다시 만든다", async ({ page, server, demo, traffic }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.books();
  await start(grid);
  await confirm(grid, 135);
  await demo({ failGeneration: true });
  await button(grid, "파일 만들기").click();
  await grid.stage("failed");
  await expect(button(grid, "받기")).toHaveCount(0);
  await button(grid, "다시 만들기").click();
  const sheet = await save(page, grid);
  expect(sheet.length).toBe(136);
  expect(traffic.starts[0].requestKey).not.toBe(traffic.starts[1].requestKey);
});

test("권한을 회수하거나 만료되면 이전 주소로도 받을 수 없다", async ({ page, server, demo }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.books();
  await start(grid);
  await confirm(grid, 135);
  const [response] = await Promise.all([
    page.waitForResponse((item) => item.url().endsWith("/api/exports")),
    button(grid, "파일 만들기").click(),
  ]);
  const { jobId } = await response.json();
  await grid.stage("ready");
  const file = (user) => fetch(`${server}/api/exports/${jobId}/file`, { headers: { "x-demo-user": user } });
  expect((await file("kim")).status).toBe(200);
  expect((await file("lee")).status).toBe(404);
  await demo({ permissions: { user: "kim", export: false } });
  expect((await file("kim")).status).toBe(403);
  await button(grid, "받기").click();
  await grid.stage("failed");
  await expect(button(grid, "다시 시도")).toHaveCount(0);
  await demo({ permissions: { user: "kim", export: true } });
  await demo({ expireFiles: true });
  expect((await file("kim")).status).toBe(410);
});

test("승인 절차를 거치지 않으면 요청을 막는다", async ({ page, server, demo, traffic }) => {
  await demo({ requires: ["approval"] });
  await open(page, server);
  await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const container = document.body.appendChild(document.createElement("div"));
    container.id = "blocked";
    const post = async (url, body) => {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-demo-user": "kim" }, body: JSON.stringify(body) });
      const value = await response.json();
      if (!response.ok) throw value;
      return value;
    };
    await createGrid(container, {
      columns: [{ key: "code", title: "코드" }],
      loadPage: (request) => post("/api/orders/query", request),
      prepareExport: (request) => post("/api/exports/prepare", request),
      startExport: (request) => post("/api/exports", request),
      getExportStatus: async () => ({}),
      downloadExport: async () => ({}),
    });
  });
  const grid = new (await import("./fixtures.mjs")).Grid(page, page.locator("#blocked omgr-grid"));
  await grid.settle();
  await start(grid);
  await button(grid, "대상 확인").click();
  await expect(grid.panel).toHaveAttribute("data-stage", /confirming|failed/);
  const make = button(grid, "파일 만들기");
  if ((await make.count()) && (await make.isEnabled())) await make.click();
  await page.waitForTimeout(200);
  expect(traffic.starts.length).toBe(0);
  await expect(grid.panel).toContainText("승인");
});

test("내보내기 영역은 Esc로 닫고 연 단추로 돌아간다", async ({ page, server, demo, traffic }) => {
  const grid = await open(page, server);
  await grid.settle();
  const opener = grid.element.getByRole("button", { name: "엑셀 내보내기" });
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(grid.panel).toBeVisible();
  await expect.poll(() => grid.panel.evaluate((panel) => panel.contains(document.activeElement))).toBe(true);
  // 한글 조합을 끝내는 Esc로는 닫지 않는다.
  await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true })));
  await expect(grid.panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(grid.panel).toBeHidden();
  await expect(opener).toBeFocused();
});
