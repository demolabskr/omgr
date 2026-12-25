// 더한 종류, 쌓기와 축, 기준선, 크게 보기, 한 표의 여러 차트와 실시간 갱신
import { readFileSync } from "node:fs";
import { expect, test } from "./fixtures.mjs";

const ROWS = `[["서울", "도서", 100, 1], ["서울", "문구", 200, 2], ["서울", "도서", 300, 3], ["부산", "도서", 400, 4], ["부산", "문구", 500, 5], ["부산", "문구", 600, 6], ["부산", "도서", 700, 7], ["대구", "도서", 800, 8], ["대구", "문구", 900, 9], ["대구", "문구", 1000, 10]]
  .map(([region, kind, amount, count], at) => ({ id: "o" + (at + 1), region, kind, amount, count, day: "2026-0" + (1 + at % 4) + "-15" }))`;
const COLUMNS = `[{ key: "region", title: "지역" }, { key: "kind", title: "분류" }, { key: "day", title: "주문일", type: "date" }, { key: "amount", title: "금액", type: "number" }, { key: "count", title: "수량", type: "number" }]`;
const BLUE = "#257de0";

async function make(page, server, grid = "{}", ...charts) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([given, asked, rows, columns]) => {
    const [omgr, { createChart, getCharts }, engine] = await Promise.all([import("omgr"), import("/dist/charts.js"), import("/frameworks/echarts.js")]);
    document.body.innerHTML = '<main id="own"></main><div id="apart"></div>';
    Object.assign(document.querySelector("#own").style, { width: "1100px", maxWidth: "none", margin: 0 });
    const read = (text) => new Function(`return (${text})`)();
    // 움직임을 기다리지 않게 정한 대로만 그린다. 엔진이 받은 구성을 그대로 살핀다.
    window.drawn = new Map();
    const spy = { ...engine, init: (...args) => { const made = engine.init(...args); const set = made.setOption.bind(made); made.setOption = (option, ...rest) => { drawn.set(args[0]?.closest?.(".omgr-chart") ?? "image", option); return set(option, ...rest); }; return made; } };
    Object.assign(window, { told: [], omgr, createChart, getCharts, engine: spy });
    window.grid = await omgr.createGrid(document.querySelector("#own"), { columns: read(columns), rows: read(rows), rowKey: "id", pageSize: 20, ...read(given) });
    window.charts = asked.map((text) => createChart(grid, { engine: spy, motion: false, ...read(text) }));
    window.chart = charts[0];
    chart.on("error", (event) => told.push(["error", structuredClone(event)]));
  }, [grid, charts, ROWS, COLUMNS]);
  await expect(page.locator("#own .omgr-chart-canvas svg").first()).toBeVisible();
  return page.locator("#own");
}

const run = (page, code, ...args) => page.evaluate(code, ...args);
const option = (page, at = 0) => run(page, (index) => JSON.parse(JSON.stringify(drawn.get(charts[index].element) ?? null)), at);
const values = (page, at = 0) => run(page, (index) => [...charts[index].element.querySelectorAll(".omgr-chart-table tr")].map((row) => [...row.cells].map((cell) => cell.textContent).join(" ")), at);
const more = async (page, chart, name) => {
  await chart.getByRole("button", { name: "차트 더보기" }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
};
const chartsIn = (own) => own.locator(".omgr-chart:visible");

test("더한 종류도 같은 자료를 같은 값으로 그린다", async ({ page, server }) => {
  await make(page, server, "{}", '{ x: "region", series: "kind", values: ["amount"] }');
  const plain = await values(page);
  expect(plain).toEqual(["지역 도서 문구", "대구 800 1,900", "부산 1,100 1,100", "서울 400 200"]);
  for (const type of ["area", "heatmap"]) {
    await run(page, (next) => chart.update({ type: next }), type);
    await expect.poll(async () => (await option(page)).series[0].type).toBe(type === "area" ? "line" : "heatmap");
    expect(await values(page)).toEqual(plain);
  }
  expect((await option(page)).series[0].data.map((item) => (Array.isArray(item) ? item : item.value)[2]).sort((one, other) => one - other)).toEqual([200, 400, 800, 1100, 1100, 1900]);
  await run(page, () => chart.update({ type: "scatter", series: null, values: ["count", "amount"] }));
  await expect.poll(async () => (await option(page)).series[0].type).toBe("scatter");
  expect(await values(page)).toEqual(["지역 수량 합계 금액 합계", "대구 27 2,700", "부산 22 2,200", "서울 6 600"]);
  await run(page, () => chart.update({ type: "combo", values: [{ key: "amount", kind: "sum" }, { key: "count", kind: "sum", axis: "right" }] }));
  await expect.poll(async () => (await option(page)).series.map(({ type }) => type)).toEqual(["bar", "line"]);
  expect((await option(page)).yAxis).toHaveLength(2);
  await expect(page.locator("#own .omgr-chart-legend")).toContainText("수량 합계 (오른쪽 축)");
  expect(await run(page, () => told)).toEqual([]);
});

test("쌓기는 더할 수 있는 값에만 쓰고, 표에는 원래 값을 남긴다", async ({ page, server }) => {
  const own = await make(page, server, "{}", '{ x: "region", series: "kind", values: ["amount"], stack: "full" }');
  await expect.poll(async () => (await option(page)).yAxis.max).toBe(1);
  expect((await values(page))[1]).toBe("대구 800 1,900");
  await run(page, () => chart.update({ values: [{ key: "amount", kind: "avg" }] }));
  await expect(own.locator(".omgr-chart-note")).toContainText("더할 수 없어");
  expect((await option(page)).series.every(({ stack }) => !stack)).toBe(true);
  await own.getByRole("button", { name: "차트 설정" }).click();
  await expect(own.getByLabel("쌓기").locator('option[value="stack"]')).toBeDisabled();
});

test("잘못된 축 범위는 저장하지 않고 그 자리에서 알린다", async ({ page, server }) => {
  const own = await make(page, server, "{}", '{ x: "region", values: ["amount"] }');
  await own.getByRole("button", { name: "차트 설정" }).click();
  const range = own.getByRole("group", { name: "값 축의 범위" });
  await range.getByLabel("최댓값").fill("3,000");
  await range.getByLabel("최댓값").press("Enter");
  expect(await run(page, () => chart.getState().range)).toEqual({ min: null, max: 3000 });
  await range.getByLabel("최솟값").fill("5000");
  await range.getByLabel("최솟값").press("Enter");
  await expect(range.getByRole("alert")).toHaveText("최솟값은 최댓값보다 작아야 합니다.");
  await expect(range.getByLabel("최솟값")).toHaveAttribute("aria-invalid", "true");
  expect(await run(page, () => chart.getState().range)).toEqual({ min: null, max: 3000 });
  await range.getByLabel("최솟값").fill("500");
  await range.getByLabel("최솟값").press("Enter");
  await expect(range.getByRole("alert")).toHaveCount(0);
  await expect(own.locator(".omgr-chart-note")).toContainText("0에서 시작하지 않습니다");
  // 기준선은 자료보다 커도 보인다.
  await own.getByRole("button", { name: "처음 구성으로" }).click();
  await own.getByRole("button", { name: "기준선 추가" }).click();
  const line = own.getByRole("group", { name: "기준선", exact: true });
  await line.getByLabel("값", { exact: true }).fill("9000");
  await line.getByLabel("값", { exact: true }).press("Enter");
  await line.getByLabel("이름", { exact: true }).fill("올해 목표");
  await line.getByLabel("이름", { exact: true }).press("Enter");
  await expect(own.locator(".omgr-chart-canvas")).toContainText("올해 목표 9,000");
  await own.getByRole("button", { name: "올해 목표 빼기" }).click();
  await expect(own.locator(".omgr-chart-canvas")).not.toContainText("올해 목표");
});

test("창, 전체 화면과 새 창으로 옮겨도 한 번만 눌리고 닫으면 제자리로 온다", async ({ page, server }) => {
  const own = await make(page, server, "{}", '{ x: "region", values: ["amount"] }');
  await run(page, () => { window.picked = 0; chart.on("select", () => { picked += 1; }); });
  await more(page, own.locator(".omgr-chart"), "창에서 크게 보기");
  const dialog = page.locator("dialog.omgr-chart-stage");
  await expect(dialog.locator(".omgr-chart-canvas svg")).toBeVisible();
  await expect.poll(async () => dialog.locator(`path[fill="${BLUE}"]`).count()).toBe(3);
  await dialog.locator(`path[fill="${BLUE}"]`).first().click();
  await expect(own.locator(".omgr-count")).toContainText("3건");
  expect(await run(page, () => picked)).toBe(1);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(own.locator(".omgr-chart-canvas svg")).toBeVisible();
  expect(await run(page, () => chart.staged)).toBe(null);
  // 크게 보는 중에 표를 없애면 창도 닫힌다.
  await run(page, () => chart.expand("full"));
  await expect(dialog).toHaveCount(1);
  await run(page, () => chart.collapse());
  await expect(dialog).toHaveCount(0);
  const [other] = await Promise.all([page.waitForEvent("popup"), run(page, () => chart.expand("window"))]);
  await expect(other.locator(".omgr-chart-canvas svg")).toBeVisible();
  await expect(other.locator(".omgr-chart-title")).toHaveCSS("font-weight", /[67]00/);
  await run(page, () => grid.resetQuery());
  await other.locator(`path[fill="${BLUE}"]`).first().click();
  await expect.poll(() => run(page, () => picked)).toBeGreaterThan(1);
  await other.close();
  await expect(own.locator(".omgr-chart-canvas svg")).toBeVisible();
  // 막힌 새 창은 까닭을 알리고 제자리에 둔다.
  await run(page, () => { window.open = () => null; });
  expect(await run(page, () => chart.expand("window"))).toBe(false);
  await expect(own.locator(".omgr-chart-note")).toContainText("브라우저가 새 창을 막았습니다");
  await expect(own.locator(".omgr-chart-canvas svg")).toBeVisible();
});

test("두 차트의 크기와 순서를 저장하고 되돌리며 조건이 함께 반영된다", async ({ page, server }) => {
  const own = await make(page, server, '{ views: {}, storage: { user: "u", menu: "board" } }', '{ id: "a", x: "region", values: ["amount"] }', '{ id: "b", x: "kind", values: ["count"] }');
  await expect(chartsIn(own)).toHaveCount(2);
  expect(await run(page, () => getCharts(grid).map(({ id }) => id))).toEqual(["a", "b"]);
  const divider = own.locator(".omgr-chart-divider:visible");
  await expect(divider).toHaveCount(1);
  await divider.focus();
  for (let at = 0; at < 4; at += 1) await page.keyboard.press("ArrowRight");
  const sizes = await chartsIn(own).evaluateAll((list) => list.map((item) => item.offsetWidth));
  expect(sizes[0]).toBeGreaterThan(sizes[1] + 40);
  await more(page, chartsIn(own).nth(1), "앞으로 옮기기");
  expect(await run(page, () => getCharts(grid).map(({ id }) => id))).toEqual(["b", "a"]);
  // 하나 더 만들고 저장한다.
  await more(page, chartsIn(own).nth(0), "차트 하나 더 만들기");
  await expect(chartsIn(own)).toHaveCount(3);
  const before = await run(page, async () => { window.kept = await grid.saveView({ name: "셋", scope: "private" }); return getCharts(grid).map((one) => one.getState()); });
  const order = await run(page, () => getCharts(grid).map(({ id, from }) => [id, from]));
  expect(order[1][1] ?? order[2][1]).toBe("b");
  await run(page, () => grid.setCondition({ key: "region", op: "in", values: ["서울"] }));
  for (const at of [0, 1]) await expect.poll(async () => (await values(page, at)).slice(1).map((line) => line.split(" ")[0])).toEqual([["서울"], ["도서", "문구"]][at]);
  await expect.poll(async () => (await values(page, 1)).slice(1)).toEqual(["도서 4", "문구 2"]);
  // 다시 연 화면에서도 배치가 같다.
  await run(page, async () => {
    for (const one of getCharts(grid)) if (one.from) one.destroy();
    getCharts(grid)[0].update({ share: 3, type: "pie" });
    await grid.applyView(kept.id);
  });
  await expect(chartsIn(own)).toHaveCount(3);
  expect(await run(page, () => getCharts(grid).map(({ id, from }) => [id, from]))).toEqual(order);
  expect(await run(page, () => getCharts(grid).map((one) => one.getState()))).toEqual(before);
  // 사용자가 만든 것만 지울 수 있다.
  await chartsIn(own).nth(0).getByRole("button", { name: "차트 더보기" }).click();
  await expect(page.getByRole("menuitem", { name: "이 차트 지우기" })).toHaveCount(0);
});

test("닫은 차트는 다른 차트의 더보기와 표의 단추로 다시 연다", async ({ page, server }) => {
  const own = await make(page, server, "{}", '{ id: "a", x: "region", values: ["amount"] }', '{ id: "b", x: "kind", values: ["count"] }');
  await chartsIn(own).nth(1).getByRole("button", { name: "차트 닫기" }).click();
  await expect(chartsIn(own)).toHaveCount(1);
  await more(page, chartsIn(own), "닫은 차트 열기: 분류별 수량 합계");
  await expect(chartsIn(own)).toHaveCount(2);
  for (const count of [0, 2]) {
    await run(page, () => grid.run?.("chart") ?? document.querySelector('#own [data-command="chart"]').click());
    await expect(chartsIn(own)).toHaveCount(count);
  }
});

test("실시간 변경은 한 번만 더하고 멈췄다 이으면 표와 같다", async ({ page, server }) => {
  await make(page, server, "{}", '{ x: "region", values: ["amount"] }');
  const send = (id, amount) => run(page, ([event, next]) => grid.applyChanges([{ type: "update", key: "o1", values: { amount: next } }], { id: event }), [id, amount]);
  expect(await send("e1", 1100)).toBe(true);
  await expect.poll(async () => (await values(page)).at(-1)).toBe("서울 1,600");
  // 같은 소식이 다시 와도 더하지 않는다.
  expect(await send("e1", 1100)).toBe(false);
  await run(page, () => chart.pause());
  await send("e2", 2100);
  await send("e3", 3100);
  await page.waitForTimeout(500);
  expect((await values(page)).at(-1)).toBe("서울 1,600");
  await run(page, () => chart.resume());
  await expect.poll(async () => (await values(page)).at(-1)).toBe("서울 3,600");
});

test("JPEG와 클립보드에도 화면의 그림이 담긴다", async ({ page, server, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const own = await make(page, server, "{ exporting: {} }", '{ x: "region", values: ["amount"] }');
  const [download] = await Promise.all([page.waitForEvent("download"), (async () => {
    await own.getByRole("button", { name: "그림으로 저장" }).click();
    await page.getByRole("menuitem", { name: "JPEG로 저장" }).click();
  })()]);
  expect(download.suggestedFilename()).toMatch(/\.jpg$/);
  expect([...readFileSync(await download.path()).subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  await own.getByRole("button", { name: "그림으로 저장" }).click();
  await page.getByRole("menuitem", { name: "그림을 클립보드로 복사" }).click();
  await expect.poll(() => run(page, async () => (await navigator.clipboard.read())[0]?.types)).toContain("image/png");
});

test("한 표의 차트를 모두 함께 인쇄하고, 차트 수를 넘기지 않는다", async ({ page, server }) => {
  const own = await make(page, server, "{ printing: {} }", '{ id: "a", x: "region", values: ["amount"], limits: { charts: 2 } }', '{ id: "b", x: "kind", values: ["count"], limits: { charts: 2 } }');
  await chartsIn(own).nth(0).getByRole("button", { name: "차트 더보기" }).click();
  await expect(page.getByRole("menuitem", { name: "차트 하나 더 만들기" })).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await expect(own.locator(".omgr-chart-canvas svg")).toHaveCount(2);
  const code = await run(page, () => { try { for (let at = 0; at < 9; at += 1) createChart(grid, { engine, id: `n${at}`, x: "region", open: false }); } catch (error) { return error.code; } return null; });
  expect(code).toBe("OPTION_INVALID");
});

test("RTL에서도 막대가 오른쪽에서 시작하고 축이 오른쪽에 있다", async ({ page, server }) => {
  await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => { document.documentElement.dir = "rtl"; }));
  await make(page, server, "{}", '{ type: "bar", x: "region", values: ["amount"] }');
  const made = await option(page);
  expect(made.xAxis.inverse).toBe(true);
  expect(made.yAxis.position).toBe("right");
});

test("모든 값을 오른쪽 축에 붙이면 오른쪽 범위와 기준선을 쓴다", async ({ page, server }) => {
  await make(page, server, "{}", '{ type: "combo", x: "region", values: [{ key: "amount", kind: "sum", axis: "right" }], range: { max: 10 }, rangeSecond: { max: 9000 }, lines: [{ value: 5000, axis: "right" }] }');
  const drawn = await run(page, () => { const { yAxis, series } = window.drawn.get(chart.element); return { max: yAxis.max, position: yAxis.position, line: series[0].markLine.data[0].yAxis }; });
  expect(drawn).toEqual({ max: 9000, position: "right", line: 5000 });
});

test("복제한 차트는 고른 셀의 범위를 이어 받고, 지워도 원본이 좁힌 표는 그대로다", async ({ page, server }) => {
  await make(page, server, '{ selection: "cells" }', '{ id: "one", x: "region", values: ["amount"] }');
  await run(page, () => { const clone = chart.copy(); chart.select([{ x: "서울" }]); window.clone = clone; });
  await expect(page.locator("#own tbody tr[data-key]")).toHaveCount(3);
  await expect.poll(() => run(page, () => clone.selection.length)).toBe(1);
  await run(page, () => clone.destroy());
  await expect(page.locator("#own tbody tr[data-key]")).toHaveCount(3);
  await run(page, () => { chart.clearSelection(); chart.update({ data: "cells", cells: { keys: ["o1", "o2"], columns: ["region", "amount"] } }); window.second = chart.copy(); });
  expect(await run(page, () => second.chart.cells)).toEqual({ keys: ["o1", "o2"], columns: ["region", "amount"] });
  expect(await run(page, () => second.getState().data)).toBe("result");
});

test("차트가 가득 차 있어도 저장한 복제본을 되살리고, 닫힌 채 저장한 차트의 큰 창은 닫는다", async ({ page, server }) => {
  await make(page, server, '{ views: {}, storage: { user: "u", menu: "full" } }', '{ id: "one", x: "region", values: ["amount"], limits: { charts: 8 } }');
  const result = await run(page, async () => {
    const clone = chart.copy();
    const saved = await grid.saveView({ name: "둘", scope: "private" });
    clone.destroy();
    for (let at = 0; at < 7; at += 1) chart.copy();
    const full = getCharts(grid).length;
    await grid.applyView(saved.id);
    const ids = getCharts(grid).map(({ id }) => id);
    chart.hide();
    const closed = await grid.saveView({ name: "닫음", scope: "private" });
    chart.show();
    chart.expand("dialog");
    await grid.applyView(closed.id);
    return { full, ids, wanted: clone.id, staged: chart.staged, open: chart.isOpen, dialogs: document.querySelectorAll("dialog[open]").length };
  });
  expect(result).toEqual({ full: 8, ids: ["one", result.wanted], wanted: result.wanted, staged: null, open: false, dialogs: 0 });
});

test("닫은 차트의 늦은 답과 색의 이름에 볼 수 없게 된 값이 남지 않는다", async ({ page, server }) => {
  await make(page, server, "{}", '{ x: "region", values: ["amount"], type: "pie", colors: { "서울": "#112233" } }');
  await run(page, () => grid.setOptions({ columns: [{ key: "kind", title: "분류" }, { key: "amount", title: "금액", type: "number" }] }));
  await expect.poll(() => run(page, () => JSON.stringify(chart.getState()).includes("서울"))).toBe(false);
  expect(await run(page, () => document.querySelector(".omgr-chart").textContent.includes("서울"))).toBe(false);
});
