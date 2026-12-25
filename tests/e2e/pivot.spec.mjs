// 피벗의 구성, 집계, 원본 보기와 보기 저장.
import { expect, readSheet, test } from "./fixtures.mjs";

/** 예제 화면을 연다. `served`는 아래 피벗의 자료 크기다. */
async function open(page, server, query = "small") {
  await page.goto(`${server}/pivot.html?${query}`);
  await expect(page.locator("html[data-ready]")).toHaveCount(1);
  return page.locator("#own");
}

async function make(page, server, options) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async (text) => {
    const [{ createPivot }, { fields, pivot }, { SMALL, sales }, { createApi }] = await Promise.all([import("omgr"), import("/pivot-fields.js"), import("/sales.js"), import("/api.js")]);
    document.body.innerHTML = '<main id="own"></main>';
    Object.assign(window, { told: [] });
    const options = new Function("fields", "pivot", "SMALL", "sales", "api", `return (${text})`)(fields, pivot, SMALL, sales, createApi);
    window.pivot = await createPivot(document.querySelector("#own"), { rowKey: "id", ...options });
    for (const name of ["change", "detail", "view", "error"]) window.pivot.on(name, (event) => { told.push([name, structuredClone(event)]); });
  }, options);
  return page.locator("#own");
}

const run = (page, code, ...args) => page.evaluate(code, ...args);
const table = (own) => own.locator(".omgr-pivot-place omgr-grid .omgr-table");
/** 결과의 줄: 이름과 값 */
const lines = (own) => table(own).locator("tbody tr[data-key]").evaluateAll((rows) => rows.map((row) => [...row.cells].filter((cell) => cell.dataset.focus?.startsWith("cell:")).map((cell) => cell.textContent.trim()).filter(Boolean).join(" ")));
const heads = (own) => table(own).locator("thead th[data-item]").evaluateAll((cells) => cells.map((cell) => cell.querySelector(".omgr-head-text").textContent));
const cell = (own, row, column) => own.locator(`.omgr-pivot-place tr[data-key='${row}'] td[data-focus$='${column}']`);
const chip = (own, area, name) => own.locator(`.omgr-pivot-zone[data-area=${area}]`).getByRole("button", { name: new RegExp(`${name}.*눌러서 바꾸기`) });
const field = (own, name) => own.locator(".omgr-pivot-field").filter({ hasText: new RegExp(`${name}$`) });
const menu = (page, name) => page.getByRole("menuitem", { name, exact: true }).or(page.getByRole("menuitemcheckbox", { name, exact: true })).or(page.getByRole("menuitemradio", { name, exact: true }));
const EXAMPLE = ["부산 1 4 5", "서울 3 2 5", "합계 4 6 10"];
const SEOUL = 'r:["서울"]';
const BOOKS = 'v:["도서"]:0';

/** 필드를 영역으로 끈다. */
async function drag(page, from, to) {
  const [start, end] = [await from.boundingBox(), await to.boundingBox()];
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width - 20, end.y + end.height / 2, { steps: 6 });
  await page.mouse.up();
}

test("개발자가 정한 구성과 사용자가 만든 구성의 결과가 같다", async ({ page, server }) => {
  const own = await open(page, server);
  await expect.poll(() => lines(own)).toEqual(EXAMPLE);
  expect(await heads(own)).toEqual(["지역", "분류 · 건수", "합계", "도서", "문구"]);
  await expect(own.locator(".omgr-pivot-note")).toContainText("원본 10건");
  const built = await open(page, server, "small&empty");
  await expect(built).toContainText("필드를 넣으면 여기에 결과가 보입니다");
  await drag(page, field(built, "지역"), built.locator(".omgr-pivot-zone[data-area=rows]"));
  await field(built, "분류").click();
  await menu(page, "열에 넣기").click();
  await field(built, "건수").click();
  await menu(page, "값에 넣기").click();
  await drag(page, field(built, "상태"), built.locator(".omgr-pivot-zone[data-area=filters]"));
  const dialog = page.getByRole("dialog", { name: "상태 필터" });
  await dialog.getByRole("button", { name: "모두 풀기" }).click();
  await dialog.getByRole("checkbox", { name: /배송 완료/ }).check();
  await dialog.getByRole("button", { name: "적용" }).click();
  await expect.poll(() => lines(built)).toEqual(EXAMPLE);
  await expect(chip(built, "filters", "상태: 배송 완료")).toBeVisible();
});

test("집계, 계산 필드와 축을 바꾸고 처음 구성으로 되돌린다", async ({ page, server }) => {
  const own = await open(page, server);
  await own.getByRole("button", { name: "행과 열 바꾸기" }).click();
  await expect.poll(() => lines(own)).toEqual(["도서 1 3 4", "문구 4 2 6", "합계 5 5 10"]);
  await expect(cell(own, 'r:["도서"]', 'v:["서울"]:0')).toHaveText("3");
  await own.getByRole("button", { name: "행과 열 바꾸기" }).click();
  await field(own, "금액").click();
  await menu(page, "값에 넣기").click();
  await expect.poll(() => heads(own)).toEqual(["지역", "분류", "합계", "도서", "문구", "건수", "금액 합계", "건수", "금액 합계", "건수", "금액 합계"]);
  await chip(own, "values", "금액 합계").click();
  await menu(page, "집계 방법").click();
  await menu(page, "최대").click();
  await expect(cell(own, SEOUL, 'v:["도서"]:1')).toHaveText("₩3,000");
  // 계산 필드: 집계한 값으로 나눈 평균 단가
  await own.getByRole("button", { name: "계산 필드 추가" }).click();
  const dialog = page.getByRole("dialog", { name: "계산 필드 추가" });
  await dialog.getByLabel("이름").fill("평균 단가");
  await dialog.getByLabel("식", { exact: true }).fill("[금액 합계] / [없는 것]");
  await dialog.getByRole("button", { name: "적용" }).click();
  await expect(dialog).toContainText("식을 읽지 못했습니다");
  await dialog.getByLabel("식", { exact: true }).fill("[금액 합계] / ");
  await dialog.getByLabel("식에 필드 넣기").selectOption("수량 합계");
  await dialog.getByRole("button", { name: "적용" }).click();
  await expect(dialog).toHaveCount(0);
  // 1~3번 주문의 금액은 6,000, 수량은 6이다.
  await expect(cell(own, SEOUL, 'v:["도서"]:2')).toHaveText("1,000");
  await expect(cell(own, "total", "v:[]:0")).toHaveText("10");
  await own.getByRole("button", { name: "처음 구성으로" }).click();
  await expect.poll(() => lines(own)).toEqual(EXAMPLE);
  await expect(field(own, "평균 단가")).toHaveCount(0);
});

test("행마다 계산한 필드는 여느 숫자처럼 집계한다", async ({ page, server }) => {
  const own = await make(page, server, `{ fields, rows: SMALL, pivot: { rows: ["region"], calculated: [{ id: "x", title: "합", expr: "[quantity] * [price] + 1", mode: "row" }], values: [{ key: "calc:x", kind: "sum" }, { key: "amount", kind: "avg" }] } }`);
  // 부산 6~10번: 40,000 + 5. 서울 1~5번과 11번: 20,000 + 6
  await expect.poll(() => lines(own)).toEqual(["부산 40,005 ₩8,000", "서울 20,006 ₩3,333.33", "합계 60,011 ₩5,454.55"]);
});

const SPOTS = [[SEOUL, BOOKS, 3], [SEOUL, "v:[]:0", 5], ["total", BOOKS, 4], ["total", "v:[]:0", 10]];

for (const how of ["modal", "replace", "below"]) {
  test(`원본 보기 ${how}: 교차 셀과 합계의 원본 범위`, async ({ page, server }) => {
    const own = await open(page, server, `small&open=${how}`);
    for (const [row, column, count] of SPOTS) {
      await cell(own, row, column).click();
      const place = own.locator(".omgr-pivot-source");
      await expect(place.locator("tbody tr[data-key]")).toHaveCount(count);
      await expect(place).not.toContainText("준비 중");
      await expect(own.locator(".omgr-pivot-main")).toBeVisible({ visible: how !== "replace" });
      if (how === "modal") await page.keyboard.press("Escape");
      else await own.getByRole("button", { name: how === "replace" ? "피벗으로 돌아가기" : "원본 닫기" }).click();
      await expect(place).toHaveCount(0);
      // 보던 셀로 돌아온다.
      await expect(cell(own, row, column)).toBeFocused();
    }
  });
}

test("원본 보기 page: 별도 화면에서 돌아오면 구성, 펼침과 셀이 그대로다", async ({ page, server }) => {
  const own = await open(page, server, "small&open=page");
  await field(own, "담당").click();
  await menu(page, "행에 넣기").click();
  await expect.poll(async () => (await lines(own)).length).toBe(5);
  await own.locator(`tr[data-key='r:["부산"]'] .omgr-twisty`).click();
  await expect.poll(async () => (await lines(own)).length).toBe(4);
  await own.locator("thead th[data-column='v:[]:0'] .omgr-sort").click();
  await cell(own, SEOUL, BOOKS).click();
  await page.waitForURL(/pivot-detail/);
  await expect(page.locator("#detail tbody tr[data-key]")).toHaveCount(3);
  await expect(page.locator("h1")).toContainText("서울 · 도서");
  await page.getByRole("link", { name: "피벗으로 돌아가기" }).click();
  await expect(page.locator("html[data-ready]")).toHaveCount(1);
  await expect.poll(async () => (await lines(own)).length).toBe(4);
  await expect(chip(own, "rows", "담당")).toBeVisible();
  expect((await run(page, () => pivots.own.getState())).sort).toEqual([{ key: "v:[]:0", direction: "asc" }]);
  await expect(cell(own, SEOUL, BOOKS)).toBeFocused();
});

test("원본 보기 event: 자리만 알리고 원본은 싣지 않는다", async ({ page, server }) => {
  const own = await open(page, server, "small&open=event");
  await cell(own, SEOUL, "v:[]:0").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#told")).toHaveText("서울 · 건수 5");
  await expect(own.locator(".omgr-pivot-source")).toHaveCount(0);
});

test("원본 권한이 없으면 어느 길로도 원본을 받지 못한다", async ({ page, server }) => {
  for (const how of ["modal", "replace", "below", "event"]) {
    const own = await make(page, server, `{ ...api("choi").sales(11).pivot, fields, pivot, detail: "${how}" }`);
    await expect.poll(() => lines(own)).toEqual(EXAMPLE);
    const asked = [];
    page.on("request", (request) => { if (request.url().includes("/sales/detail")) asked.push(request.url()); });
    await cell(own, SEOUL, BOOKS).click();
    await expect(own.locator(".omgr-pivot-note")).toContainText("원본을 볼 권한이 없습니다");
    expect([asked, await run(page, () => told)]).toEqual([[], []]);
  }
  // 화면을 거치지 않고 직접 물어도 서버가 거절한다.
  const status = await run(page, async () => (await fetch("/api/sales/detail?rows=11", { method: "POST", headers: { "content-type": "application/json", "x-demo-user": "choi" }, body: "{}" })).status);
  expect(status).toBe(403);
  // 보는 사이에 권한을 거두면 이미 받은 원본도 남지 않는다.
  const own = await make(page, server, `{ ...api("kim").sales(11).pivot, fields, pivot, detail: "below" }`);
  await page.route("**/api/sales/detail*", (route) => route.fulfill({ status: 403, contentType: "application/json", body: '{"code":"ACCESS_DENIED"}' }));
  await cell(own, SEOUL, BOOKS).click();
  await expect(own.locator(".omgr-pivot-source omgr-grid")).toHaveAttribute("data-status", "denied");
  await expect(own.locator(".omgr-pivot-source tbody tr[data-key]")).toHaveCount(0);
});

test("보기를 저장하고 복제본의 필터를 고쳐도 원본 보기는 그대로다", async ({ page, server }) => {
  const own = await open(page, server);
  await field(own, "금액").click();
  await menu(page, "값에 넣기").click();
  await chip(own, "values", "금액 합계").click();
  await menu(page, "표시 형식").click();
  await menu(page, "정수").click();
  const save = async (name) => {
    await own.locator(".omgr-views-box").getByRole("button", { name: "지금 화면 저장" }).click();
    await own.locator(".omgr-views-name-input").fill(name);
    await own.locator(".omgr-views-form").getByRole("button", { name: "저장", exact: true }).click();
    await expect(own.locator(".omgr-views-title").filter({ hasText: name })).toBeVisible();
  };
  await own.locator("[data-command=pivotViews]").click();
  await save("처음 분석");
  const first = await run(page, () => pivots.own.getState());
  await save("복제본");
  await own.getByRole("button", { name: /상태.*빼기/ }).click();
  await expect(own.locator(".omgr-pivot-note")).toContainText("원본 11건");
  await expect(own.locator(".omgr-views-dirty")).toBeVisible();
  await own.locator(".omgr-views-title").filter({ hasText: "처음 분석" }).click();
  await expect(own.locator(".omgr-pivot-note")).toContainText("원본 10건");
  expect(await run(page, () => pivots.own.getState())).toEqual(first);
  // 결과의 값과 행은 저장하지 않는다.
  const kept = await run(page, () => JSON.stringify(localStorage));
  expect(kept).toContain("처음 분석");
  expect(kept).not.toMatch(/cells|3000|6000|김하늘/);
});

test("공유받은 사용자가 볼 수 없는 필드는 구성에서 빼고 다시 계산한다", async ({ page, server }) => {
  const state = `{ version: 1, rows: ["region", "manager"], columns: [], values: [{ key: "manager", kind: "distinct" }, { key: "amount", kind: "sum" }], filters: [{ key: "manager", values: ["김하늘"] }] }`;
  const own = await make(page, server, `{ ...api("park").sales(11).pivot, fields, pivot: { rows: ["kind"] }, initialState: ${state} }`);
  await expect.poll(() => lines(own)).toEqual(["부산 ₩40,000", "서울 ₩20,000", "합계 ₩60,000"]);
  await expect(own.locator(".omgr-pivot-note")).toContainText("지금 볼 수 없는 항목을 뺐습니다: 담당");
  await run(page, () => pivot.togglePanel(true));
  await expect(field(own, "담당")).toHaveCount(0);
  expect(await own.innerText()).not.toContain("김하늘");
});

test("브라우저와 서버의 피벗이 같다", async ({ page, server }) => {
  const layouts = [
    `{ rows: ["region", "kind"], columns: ["state"], values: [{ kind: "rows" }, { key: "amount", kind: "sum" }, { key: "amount", kind: "avg" }, { key: "manager", kind: "distinct" }] }`,
    `{ rows: [{ key: "ordered", unit: "quarter" }, { key: "ordered", unit: "month" }], columns: ["region"], values: [{ key: "quantity", kind: "median" }, { key: "amount", kind: "share" }, { key: "amount", kind: "stdev" }] }`,
    `{ rows: [{ key: "price", steps: "auto" }], columns: ["kind", "region"], values: [{ key: "calc:a" }, { key: "calc:b", kind: "sum" }], filters: [{ key: "quantity", from: 2, to: 6 }, { key: "manager", values: [null, "김하늘"] }], calculated: [{ id: "a", title: "평균 단가", expr: "[amount:sum] / [quantity:sum]" }, { id: "b", title: "반값", expr: "[price] / 2 * [quantity]", mode: "row" }] }`,
  ];
  for (const layout of layouts) {
    const seen = [];
    for (const source of ["rows: sales(1200)", '...api("kim").sales(1200).pivot']) {
      const own = await make(page, server, `{ fields, ${source}, fiscalStart: "04-01", height: 4000, pivot: ${layout} }`);
      await expect.poll(async () => (await lines(own)).length).toBeGreaterThan(3);
      seen.push([await heads(own), await lines(own), await own.locator(".omgr-pivot-note").innerText()]);
    }
    expect(seen[1]).toEqual(seen[0]);
  }
});

test("서버의 100만 행: 첫 응답에 원본이 없고 상세는 물은 구간만 받는다", async ({ page, server }) => {
  test.setTimeout(180_000);
  const answers = [];
  page.on("response", async (response) => { if (response.url().includes("/api/sales/")) answers.push([response.url().split("/").at(-1), await response.text()]); });
  const own = await make(page, server, `{ ...api("kim").sales(1000000).pivot, fields, pivot: { rows: ["region"], columns: ["kind"], values: [{ kind: "rows" }] }, detail: { open: "below", grid: { pageSize: 50 } } }`);
  await expect(own.locator(".omgr-pivot-note")).toContainText("원본 1,000,000건", { timeout: 120_000 });
  await expect.poll(async () => answers.length).toBe(1);
  expect(answers[0][1]).not.toMatch(/s-\d{6}/);
  expect(answers[0][1].length).toBeLessThan(5_000);
  await cell(own, SEOUL, BOOKS).click();
  await expect(own.locator(".omgr-pivot-source tbody tr[data-key]")).toHaveCount(50, { timeout: 120_000 });
  const { rows, total } = JSON.parse(answers.find(([name]) => name.startsWith("detail"))[1]);
  expect(rows).toHaveLength(50);
  expect(total).toBeGreaterThan(40_000);
});

test("앞선 구성의 늦은 답은 버리고 실패하면 다시 시도할 수 있다", async ({ page, server }) => {
  const own = await make(page, server, `{ ...api("kim").sales(11).pivot, fields, pivot }`);
  await expect.poll(() => lines(own)).toEqual(EXAMPLE);
  let first = true;
  await page.route("**/api/sales/pivot*", async (route) => {
    if (first) {
      first = false;
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
    await route.continue().catch(() => {});
  });
  await run(page, () => { pivot.setPivot({ rows: ["manager"] }); pivot.setPivot({ rows: ["kind"], columns: [] }); });
  await expect.poll(() => lines(own)).toEqual(["도서 4", "문구 6", "합계 10"]);
  await page.waitForTimeout(700);
  expect(await lines(own)).toEqual(["도서 4", "문구 6", "합계 10"]);
  await page.unroute("**/api/sales/pivot*");
  await page.route("**/api/sales/pivot*", (route) => route.fulfill({ status: 500, contentType: "application/json", body: '{"code":"SERVER_ERROR"}' }));
  await run(page, () => pivot.refresh());
  await expect(own.locator(".omgr-pivot-message")).toBeVisible();
  await page.unroute("**/api/sales/pivot*");
  await own.getByRole("button", { name: "다시 시도" }).click();
  await expect.poll(() => lines(own)).toEqual(["도서 4", "문구 6", "합계 10"]);
});

test("너무 큰 결과는 그리지 않고 크기를 알린다", async ({ page, server }) => {
  const own = await make(page, server, `{ fields, rows: sales(1200), limits: { rows: 20 }, pivot: { rows: [{ key: "ordered", unit: "day" }], values: [{ kind: "rows" }] } }`);
  await expect(own.locator(".omgr-pivot-message")).toContainText("행 20개, 열 200개까지");
  await run(page, () => pivot.setPivot({ rows: ["region"] }));
  await expect.poll(async () => (await lines(own)).length).toBe(6);
});

test("정렬, 하위 합계, 언어와 내보내기", async ({ page, server }) => {
  const own = await make(page, server, `{ fields, rows: SMALL, label: "판매", pivot: { rows: ["region", "kind"], columns: ["state"], values: [{ kind: "rows" }] } }`);
  await expect.poll(() => lines(own)).toEqual(["부산 5 5", "도서 1 1", "문구 4 4", "서울 1 5 6", "도서 1 3 4", "문구 2 2", "합계 1 10 11"]);
  // 형제끼리만 정렬하고 합계는 맨 아래에 둔다.
  await own.locator("thead th[data-column='v:[]:0'] .omgr-sort").click();
  await own.locator("thead th[data-column='v:[]:0'] .omgr-sort").click();
  await expect.poll(() => lines(own)).toEqual(["서울 1 5 6", "도서 1 3 4", "문구 2 2", "부산 5 5", "문구 4 4", "도서 1 1", "합계 1 10 11"]);
  await own.locator("[data-command=export]").click();
  const [file] = await Promise.all([page.waitForEvent("download"), own.locator(".omgr-export").getByRole("button", { name: /내보내기|받기|만들기/ }).last().click()]);
  const sheet = await readSheet(file);
  expect(sheet.flat().map(({ value }) => value)).toContain("서울");
  await run(page, () => pivot.setLocale("en"));
  await expect(own.locator("[data-command=pivotSwap]")).toContainText("Swap rows and columns");
  await expect.poll(async () => (await lines(own)).at(-1)).toBe("Total 1 10 11");
});

test("표를 만드는 사이에 구성을 되돌리고 또 바꿔도 마지막 구성으로 보인다", async ({ page, server }) => {
  await page.goto(`${server}/pivot.html?small`);
  await expect(page.locator("html")).toHaveAttribute("data-ready", "");
  const shown = await page.evaluate(async () => {
    const pivot = window.pivots.own;
    const state = pivot.getState();
    const { region, kind } = { region: { key: "region" }, kind: { key: "kind" } };
    pivot.setState({ ...state, rows: [region], columns: [], open: null });
    pivot.setState({ ...state, rows: [region, kind], columns: [], open: null });
    await pivot.setPivot({ rows: [kind], columns: [], values: [{ key: null }] });
    await new Promise((resolve) => setTimeout(resolve, 200));
    return { grids: pivot.querySelectorAll("omgr-grid").length, rows: [...pivot.querySelectorAll("omgr-grid tbody tr[data-key]")].map((row) => row.cells[1].textContent.trim()) };
  });
  expect(shown.grids).toBe(1);
  expect(shown.rows.sort()).toEqual(["도서", "문구", "합계"].sort());
});

test("값을 더한 뒤 행과 열을 바꿔도 해제한 화면을 건드리지 않는다", async ({ page, server }) => {
  const failures = [];
  page.on("pageerror", (error) => failures.push(error.message));
  const own = await open(page, server);
  await field(own, "금액").click();
  await menu(page, "값에 넣기").click();
  await own.getByRole("button", { name: "행과 열 바꾸기" }).click();
  await expect.poll(async () => (await heads(own))[0]).toBe("분류");
  await page.waitForTimeout(100);
  expect(failures).toEqual([]);
});
