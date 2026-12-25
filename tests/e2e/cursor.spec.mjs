// 커서로 이어 받는 목록과 조회 요청·응답의 스키마
import { readFileSync } from "node:fs";
import Ajv from "ajv";
import { expect, Grid, test } from "./fixtures.mjs";

const read = (name) => JSON.parse(readFileSync(new URL(`../../dist/schema/${name}.json`, import.meta.url), "utf8"));
const ajv = new Ajv({ allErrors: true });
const [request, result] = ["page-request", "page-result"].map((name) => ajv.compile(read(name)));
const fits = (check, value) => (check(value) ? [] : check.errors.map(({ dataPath, message }) => `${dataPath} ${message}`));

/** 앞에 행이 더해질 수 있는 가짜 서버. 커서는 앞 구간의 마지막 행의 번호다. */
async function make(page, server, extra = "", { total = 245, status = "ready" } = {}) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([extra, total]) => {
    const { createGrid } = await import("omgr");
    document.body.replaceChildren();
    const box = document.body.appendChild(document.createElement("div"));
    Object.assign(window, { asked: [], failures: [], newest: total });
    document.addEventListener("omgr-error", ({ detail }) => window.failures.push([detail.code, detail.path]));
    const loadPage = async (request) => {
      window.asked.push(request);
      const from = request.cursor === null ? window.newest : Number(request.cursor) - 1;
      const count = Math.min(from, request.pageSize);
      const rows = Array.from({ length: count }, (_, at) => ({ key: `n${from - at}`, name: `행 ${from - at}` }));
      const answer = { rows, next: count === request.pageSize && from > count ? String(from - count + 1) : null };
      return window.reply ? window.reply(request, answer) : answer;
    };
    window.grid = await createGrid(box, {
      columns: [{ key: "name", title: "이름", sortable: true }], loadPage, paging: "cursor", height: 400,
      ...new Function(`return ({ ${extra} })`)(),
    });
  }, [extra, total]);
  const grid = new Grid(page);
  await grid.settle(status);
  return grid;
}

const cursors = (page) => page.evaluate(() => window.asked.map(({ page, cursor }) => [page, cursor]));
const bottom = (page) => page.evaluate(() => { const scroll = document.querySelector(".omgr-scroll"); scroll.scrollTop = scroll.scrollHeight; });
const count = (grid) => grid.element.locator(".omgr-count");
const table = (grid) => grid.element.locator("table").first();

test("앞 구간의 커서로 이어 받고 끝까지 받으면 전체 건수를 보인다", async ({ page, server }) => {
  const grid = await make(page, server);
  await expect(count(grid)).toHaveText("100건까지 불러옴");
  await expect(table(grid)).toHaveAttribute("aria-rowcount", "-1");
  expect(await cursors(page)).toEqual([[1, null]]);
  await bottom(page);
  await expect(count(grid)).toHaveText("200건까지 불러옴");
  await bottom(page);
  await expect(count(grid)).toHaveText("총 245건");
  await bottom(page);
  await expect(grid.row("n1")).toBeVisible();
  await expect(table(grid)).toHaveAttribute("aria-rowcount", "246");
  expect(await cursors(page)).toEqual([[1, null], [2, "146"], [3, "46"]]);
  expect(await page.evaluate(() => window.failures)).toEqual([]);
});

test("전체 건수를 알 때만 모두 고를 수 있다", async ({ page, server }) => {
  const grid = await make(page, server, "", { total: 150 });
  const all = grid.element.locator("thead").getByRole("checkbox");
  await expect(all).toBeDisabled();
  await bottom(page);
  await expect(count(grid)).toHaveText("총 150건");
  await all.click();
  await expect(grid.element).toContainText("검색 결과 150건 선택");
});

test("보던 자리의 상태로 다시 열면 그 구간부터 받고 위로 올리면 앞 구간을 받는다", async ({ page, server }) => {
  const grid = await make(page, server, "", { total: 1000 });
  for (const loaded of [200, 300, 400]) {
    await bottom(page);
    await expect(count(grid)).toHaveText(`${loaded}건까지 불러옴`);
  }
  await page.evaluate(() => window.grid.scrollToRow(250));
  await expect(grid.row("n750")).toBeVisible();
  const state = await grid.state();
  expect([state.page, state.cursors]).toEqual([3, ["901", "801"]]);
  await make(page, server, `initialState: ${JSON.stringify(state)}`, { total: 1000 });
  await expect(grid.row("n750")).toBeVisible();
  expect(await cursors(page)).toEqual([[3, "801"]]);
  await page.evaluate(() => window.grid.scrollToRow(120));
  await expect(grid.row("n880")).toBeVisible();
  expect(await cursors(page)).toEqual([[3, "801"], [2, "901"]]);
});

test("앞에 행이 더해져도 겹치거나 빠지지 않는다", async ({ page, server }) => {
  const grid = await make(page, server);
  await bottom(page);
  await expect(count(grid)).toHaveText("200건까지 불러옴");
  // 이어 받는 동안 더해진 행은 지금 보는 구간에 끼어들지 않는다.
  await page.evaluate(() => { window.newest = 250; });
  await bottom(page);
  await expect(count(grid)).toHaveText("총 245건");
  // 맨 위에서 다시 조회하면 새 행부터 보이고 뒤의 구간은 새 커서로 잇는다.
  await page.evaluate(async () => { window.grid.scrollToRow(0); window.asked.length = 0; window.grid.refresh(); });
  await expect(grid.row("n250")).toBeVisible();
  await bottom(page);
  await expect(count(grid)).toHaveText("200건까지 불러옴");
  await bottom(page);
  await expect(count(grid)).toHaveText("총 250건");
  expect(await cursors(page)).toEqual([[1, null], [2, "151"], [3, "51"]]);
  expect(await page.evaluate(() => window.failures)).toEqual([]);
});

test("정렬을 바꾸면 커서를 버리고, 거절된 오래된 커서는 처음부터 다시 받는다", async ({ page, server }) => {
  const grid = await make(page, server, "", { total: 1000 });
  await bottom(page);
  await expect(count(grid)).toHaveText("200건까지 불러옴");
  await page.evaluate(() => { window.asked.length = 0; window.grid.setSort("name", "asc"); });
  await expect.poll(() => cursors(page)).toEqual([[1, null]]);
  await grid.settle();
  const state = { ...await grid.state(), page: 2, cursors: ["오래된 커서"], scroll: { row: 120 } };
  await page.evaluate((state) => { window.old = state; }, state);
  await make(page, server, `initialState: ${JSON.stringify(state)}, loadPage: async (request) => {
    window.asked.push(request);
    if (request.cursor !== null) throw Object.assign(new Error(), { code: "QUERY_INVALID" });
    return { rows: [{ key: "a", name: "하나" }], next: null };
  }`);
  expect(await cursors(page)).toEqual([[2, "오래된 커서"], [1, null]]);
  await expect(count(grid)).toHaveText("총 1건");
});

test("다음 커서가 없거나 덜 찬 답은 틀린 자리를 알리고 받지 않는다", async ({ page, server }) => {
  for (const [answer, path] of [
    ["{ rows: [{ key: 'a' }] }", "loadPage.next"], ["{ rows: [{ key: 'a' }], next: 'b' }", "loadPage.next"], ["{ rows: [], next: null, total: -1 }", "loadPage.total"],
  ]) {
    await make(page, server, `loadPage: async () => (${answer})`, { status: "failed" });
    expect(await page.evaluate(() => window.failures)).toEqual([["RESPONSE_INVALID", path]]);
  }
});

test("인쇄는 커서를 따라 끝까지 받는다", async ({ page, server }) => {
  await page.addInitScript(() => { window.print = () => {}; });
  await make(page, server, "printing: true");
  await page.evaluate(() => { window.asked.length = 0; });
  expect(await page.evaluate(async () => (await window.grid.print({ scope: "all" })).count)).toBe(245);
  expect((await cursors(page)).map(([, cursor]) => cursor)).toEqual([null, "146", "46"]);
});

test("예제 서버와 주고받는 조회가 배포한 스키마에 맞는다", async ({ page, server, demo }) => {
  const seen = { requests: [], results: [] };
  page.on("response", async (response) => {
    if (!response.url().endsWith("/orders/query")) return;
    seen.requests.push(response.request().postDataJSON());
    seen.results.push(await response.json().catch(() => null));
  });
  await page.goto(`${server}/long.html?rows=10&paging=cursor`);
  const grid = new Grid(page, page.locator("#orders omgr-grid"));
  await grid.settle();
  await expect(count(grid)).toHaveText("100건까지 불러옴");
  await grid.element.evaluate(async (element) => {
    element.setCondition({ all: [{ key: "quantity", op: "between", value: 1, to: 900 }, { any: [{ key: "code", op: "contains", value: "1" }, { key: "code", op: "in", values: ["없는 코드"] }] }] });
  });
  await expect.poll(() => seen.requests.some(({ condition }) => condition !== null)).toBe(true);
  await grid.settle();
  await grid.element.evaluate((element) => element.pinRows?.(["ord-0001"], "top"));
  await page.goto(`${server}/tree.html`);
  await expect.poll(() => seen.results.length).toBeGreaterThan(1);
  await page.goto(`${server}/`);
  const first = new Grid(page);
  await first.settle();
  await first.element.evaluate((element) => element.refresh());
  await first.settle();
  await expect.poll(() => seen.results.length).toBe(seen.requests.length);
  expect(seen.requests.length).toBeGreaterThan(3);
  for (const value of seen.requests) expect(fits(request, value), JSON.stringify(value)).toEqual([]);
  for (const value of seen.results.filter(Boolean)) expect(fits(result, value), JSON.stringify(value).slice(0, 300)).toEqual([]);
  expect(fits(request, { ...seen.requests[0], condition: { all: [], any: [] } })).not.toEqual([]);
  expect(fits(result, { rows: [], total: 3 })).not.toEqual([]);
});
