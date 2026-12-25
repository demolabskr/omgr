// 차트의 종류와 자료, 표와의 연결, 설정, 보기 저장, 그림과 갱신
import { readFileSync } from "node:fs";
import { expect, test } from "./fixtures.mjs";

/** 지역마다 3, 4, 3건인 주문 열 건 */
const ORDERS = `[["서울", "도서", 100], ["서울", "문구", 200], ["서울", "도서", 300], ["부산", "도서", 400], ["부산", "문구", 500], ["부산", "문구", 600], ["부산", "도서", 700], ["대구", "도서", 800], ["대구", "문구", 900], ["대구", "문구", 1000]]
  .map(([region, kind, amount], at) => ({ id: "o" + (at + 1), region, kind, amount, day: "2026-0" + (1 + at % 4) + "-15" }))`;
const COLUMNS = `[{ key: "region", title: "지역" }, { key: "kind", title: "분류" }, { key: "day", title: "주문일", type: "date" }, { key: "amount", title: "금액", type: "number" }]`;
const BLUE = "#257de0";

/** 표와 차트를 만든다. 함수가 든 옵션도 보낼 수 있게 글자로 받는다. */
async function make(page, server, grid = "{}", chart = "{}", { pivot = false } = {}) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([given, asked, orders, columns, isPivot]) => {
    const [omgr, { createChart }, engine, { createApi }] = await Promise.all([import("omgr"), import("/dist/charts.js"), import("/frameworks/echarts.js"), import("/api.js")]);
    document.body.innerHTML = '<main id="own"></main><div id="apart"></div>';
    Object.assign(document.querySelector("#own").style, { width: "1100px", maxWidth: "none", margin: 0 });
    Object.assign(window, { told: [], asks: [], omgr, createChart, engine, api: createApi });
    const read = (text) => new Function("orders", "columns", "api", `return (${text})`)(new Function(`return ${orders}`)(), new Function(`return ${columns}`)(), createApi);
    const own = read(given);
    const base = isPivot ? { fields: read("columns"), rows: read("orders"), rowKey: "id" } : { columns: read("columns"), rowKey: "id", pageSize: 20, ...(own.loadPage ? {} : { rows: read("orders") }) };
    window.grid = await omgr[isPivot ? "createPivot" : "createGrid"](document.querySelector("#own"), { ...base, ...own });
    window.chart = createChart(window.grid, { engine, ...read(asked) });
    for (const name of ["select", "change", "render", "error"]) chart.on(name, (event) => told.push([name, structuredClone(event)]));
  }, [grid, chart, ORDERS, COLUMNS, pivot]);
  return page.locator("#own");
}

const run = (page, code, ...args) => page.evaluate(code, ...args);
const total = (page) => run(page, () => grid.getState && document.querySelector("#own .omgr-count").textContent);
const bars = (own, color = BLUE) => own.locator(`.omgr-chart-canvas path[fill="${color}"]`);
/** 왼쪽부터 `at`번째 막대를 누른다. 짚은 막대는 SVG에서 맨 뒤로 옮겨지므로 요소의 순서로 찾지 않는다. */
async function press(page, own, at) {
  await expect(bars(own)).not.toHaveCount(0);
  const boxes = await bars(own).evaluateAll((list) => list.map((item) => item.getBoundingClientRect()).map(({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 })).sort((one, other) => one.x - other.x));
  await page.mouse.click(boxes[at].x, boxes[at].y);
}
/** 대체 표의 줄. 그린 값과 같다. */
const values = (page) => run(page, () => [...document.querySelectorAll(".omgr-chart-table tr")].map((row) => [...row.cells].map((cell) => cell.textContent).join(" ")));
const picks = (own) => own.locator(".omgr-chart-picks");
const tool = (own, name) => own.locator(".omgr-chart-actions").getByRole("button", { name, exact: true });

test("종류와 설정을 바꾸면 바로 반영되고 처음 구성으로 되돌린다", async ({ page, server }) => {
  const own = await make(page, server, "{}", '{ x: "region", values: ["amount"] }');
  await expect(bars(own)).toHaveCount(3);
  expect(await values(page)).toEqual(["지역 금액 합계", "대구 2,700", "부산 2,200", "서울 600"]);
  await tool(own, "차트 설정").click();
  const panel = own.locator(".omgr-chart-panel");
  await expect(panel.getByRole("radio")).toHaveCount(9);
  await panel.getByRole("radio", { name: "선", exact: true }).check();
  await expect(own.locator(`.omgr-chart-canvas path[stroke="${BLUE}"]`)).not.toHaveCount(0);
  await panel.getByRole("radio", { name: "도넛", exact: true }).check();
  await expect(own.locator(".omgr-chart-canvas")).toContainText("대구");
  await panel.getByRole("radio", { name: "가로 막대", exact: true }).check();
  await panel.getByLabel("X축").selectOption("day");
  await panel.getByRole("button", { name: /X축: 주문일/ }).click();
  await page.getByRole("menuitemradio", { name: "월" }).or(page.getByRole("menuitemcheckbox", { name: "월" })).first().click();
  await expect(own.locator(".omgr-chart-title")).toHaveText(/주문일 \(월\)별 금액 합계/);
  expect((await run(page, () => chart.getState())).x.unit).toBe("month");
  await panel.getByLabel("집계").selectOption("avg");
  await panel.getByLabel("계열로 나누기").selectOption("kind");
  await panel.getByLabel("순서").selectOption("desc");
  await panel.getByLabel("값 표시").selectOption("on");
  await panel.getByLabel("숫자 형식").selectOption("plain");
  await panel.getByLabel("범례").selectOption("right");
  await expect(own.locator(".omgr-chart-area")).toHaveAttribute("data-legend", "right");
  await panel.getByLabel("제목", { exact: true }).fill("월별 주문");
  await expect(own.locator(".omgr-chart-title")).toHaveText("월별 주문");
  await panel.getByLabel("도서 색").evaluate((input) => { input.value = "#aa3300"; input.dispatchEvent(new Event("change")); });
  await expect(bars(own, "#aa3300")).not.toHaveCount(0);
  await panel.getByLabel("위치").selectOption("bottom");
  await expect(own.locator(".omgr-stage > :last-child .omgr-chart")).toBeVisible();
  await panel.getByRole("button", { name: "처음 구성으로" }).click();
  await expect(own.locator(".omgr-chart-title")).toHaveText("지역별 금액 합계");
  await expect(bars(own)).toHaveCount(3);
});

test("검색 결과, 묶음, 고른 행, 셀 범위와 피벗의 값이 같다", async ({ page, server }) => {
  const own = await make(page, server, '{ group: { by: ["region"] }, selection: "cells" }', '{ x: "region", values: [{ key: "amount", kind: "sum" }], numbers: "plain" }');
  const whole = ["지역 금액 합계", "대구 2,700", "부산 2,200", "서울 600"];
  await expect.poll(() => values(page)).toEqual(whole);
  await run(page, () => chart.update({ data: "group" }));
  await expect.poll(() => values(page)).toEqual(whole);
  await run(page, () => chart.update({ data: "selected" }));
  await expect(own.locator(".omgr-chart-message")).toContainText("행을 고르면");
  await run(page, () => grid.setGroup([]));
  for (const key of ["o1", "o2", "o5"]) await own.locator(`tbody tr[data-key=${key}] input[type=checkbox]`).click();
  await expect.poll(() => values(page)).toEqual(["지역 금액 합계", "부산 500", "서울 300"]);
  // 셀 범위: 앞의 네 줄의 지역과 금액
  await own.locator("tbody tr[data-key=o1] td").nth(1).click();
  await own.locator("tbody tr[data-key=o4] td").nth(4).click({ modifiers: ["Shift"] });
  expect(await run(page, () => chart.fromCells())).toBe(true);
  await expect.poll(() => values(page)).toEqual(["지역 금액 합계", "부산 400", "서울 600"]);
  const second = await make(page, server, '{ pivot: { rows: ["region"], values: [{ key: "amount", kind: "sum" }] } }', '{ numbers: "plain" }', { pivot: true });
  await expect(bars(second)).toHaveCount(3);
  await expect.poll(() => values(page)).toEqual(whole);
});

test("네 자리와 앱의 요소에 두고 크기를 바꿔도 한 번만 눌린다", async ({ page, server }) => {
  const own = await make(page, server, "{ height: 900 }", '{ x: "region", values: ["amount"] }');
  for (const [place, first] of [["left", true], ["right", false], ["bottom", false], ["top", true]]) {
    await run(page, (next) => chart.update({ place: next, size: 380 }), place);
    const [box, body] = [await own.locator(".omgr-chart").boundingBox(), await own.locator(".omgr-body").boundingBox()];
    const beside = place === "left" || place === "right";
    expect(beside ? box.width : box.height).toBeCloseTo(380, 0);
    expect(beside ? box.x < body.x : box.y < body.y).toBe(first);
    await expect(bars(own)).toHaveCount(3);
    // 축의 이름과 값이 그림 안에 있다.
    // 크기가 바뀌면 다시 그리므로 한 번에 잰다.
    await expect.poll(() => own.locator(".omgr-chart-plot").evaluate((element) => {
      const plot = element.getBoundingClientRect();
      return [...element.querySelectorAll(".omgr-chart-canvas text")].map((text) => text.getBoundingClientRect())
        .filter((at) => at.x < plot.x - 1 || at.right > plot.right + 1 || at.bottom > plot.bottom + 2).length;
    })).toBe(0);
    await run(page, () => { told.length = 0; });
    await press(page, own, 0);
    await expect(picks(own)).toContainText("고른 항목 1개");
    expect((await run(page, () => told)).filter(([name]) => name === "select")).toHaveLength(1);
    await picks(own).getByRole("button", { name: "선택 초기화" }).click();
    await expect(picks(own)).toBeHidden();
  }
  await own.getByRole("separator", { name: "차트 크기" }).press("ArrowDown");
  expect((await run(page, () => chart.getState())).size).toBe(await run(page, () => Math.round(chart.element.getBoundingClientRect().height)));
  // 닫았다 열어도 구성이 그대로다.
  await tool(own, "차트 닫기").click();
  await expect(own.locator(".omgr-chart")).toBeHidden();
  await own.getByRole("button", { name: "차트", exact: true }).click();
  await expect(bars(own)).toHaveCount(3);
  await run(page, () => { chart.destroy(); window.chart = createChart(grid, { engine, x: "kind", place: document.querySelector("#apart") }); });
  await expect(page.locator("#apart .omgr-chart-canvas path[fill='#257de0']")).toHaveCount(2);
  await expect(own.locator(".omgr-stage")).toHaveCount(0);
  await run(page, () => chart.destroy());
  await expect(page.locator(".omgr-chart")).toHaveCount(0);
});

test("막대를 더하고 빼면 표가 좁혀지고 표에서 고른 행의 막대가 강조된다", async ({ page, server }) => {
  const own = await make(page, server, "{}", '{ x: "region", order: "asc" }');
  const bar = (name) => own.locator(".omgr-chart-table").locator("button", { hasText: name });
  await expect.poll(() => total(page)).toContain("10건");
  await press(page, own, 1);
  await expect.poll(() => total(page)).toContain("3건");
  await expect(own.locator(".omgr-chips")).toContainText("차트에서 고름: 지역 서울");
  await press(page, own, 2);
  await expect.poll(() => total(page)).toContain("7건");
  // 좁힌 표가 아니라 처음의 검색 결과로 그린 채다.
  await expect(bars(own)).toHaveCount(3);
  await expect(own.locator(".omgr-chart-canvas path[opacity='0.28'], .omgr-chart-canvas path[fill-opacity='0.28']")).toHaveCount(1);
  await picks(own).getByRole("button", { name: "선택 초기화" }).click();
  await expect.poll(() => total(page)).toContain("10건");
  await own.locator("tbody tr[data-key=o9] input[type=checkbox]").click();
  await expect(own.locator(".omgr-chart-canvas path[stroke-width='2'][stroke='#1f2933']")).toHaveCount(1);
  await tool(own, "표로 보기").click();
  await expect(bar("대구")).toHaveAttribute("data-linked", "");
  await bar("서울").click();
  await expect(bar("서울")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => total(page)).toContain("3건");
  // 표의 칩을 지워도 차트의 선택이 풀린다.
  await own.locator(".omgr-chips").getByRole("button", { name: /차트에서 고름/ }).click();
  await expect(picks(own)).toBeHidden();
  await expect.poll(() => total(page)).toContain("10건");
  // 사용자의 조건은 차트도 좁히고 고른 항목과 함께 적용한다.
  await run(page, () => grid.setCondition({ key: "kind", op: "in", values: ["문구"] }));
  await expect.poll(() => values(page)).toEqual(["지역 건수", "서울 1", "대구 2", "부산 2"]);
  await run(page, () => chart.select([{ x: "대구" }]));
  await expect.poll(() => total(page)).toContain("2건");
  const state = await run(page, () => grid.getState());
  expect([state.condition, state.focus]).toEqual([{ key: "kind", op: "in", values: ["문구"] }, { key: "region", op: "in", values: ["대구"] }]);
});

test("키보드로 항목을 옮기며 읽고 고른다", async ({ page, server }) => {
  const own = await make(page, server, "{}", '{ x: "region", series: "kind", values: ["amount"] }');
  await expect(own.locator(".omgr-chart-legend li")).toHaveText(["도서", "문구"]);
  const plot = own.locator(".omgr-chart-plot");
  await plot.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  const live = own.locator(".omgr-chart > .omgr-unseen");
  await expect(live).toHaveText(/^부산, 문구, 1,?100$/);
  await expect(own.locator(".omgr-chart-tip")).toContainText("부산");
  await page.keyboard.press("Enter");
  await expect.poll(() => total(page)).toContain("2건");
  await page.keyboard.press("Escape");
  await expect(own.locator(".omgr-chart-tip")).toBeHidden();
});

test("날짜와 숫자 묶음을 고르면 그 기간과 구간으로 좁힌다", async ({ page, server }) => {
  const own = await make(page, server, "{}", '{ x: { key: "day", unit: "month" } }');
  await press(page, own, 0);
  await expect.poll(() => total(page)).toContain("3건");
  await run(page, () => chart.update({ x: { key: "amount", steps: { size: 500 } } }));
  // 축을 바꾸면 앞서 고른 것은 풀린다.
  await expect.poll(() => total(page)).toContain("10건");
  await expect(bars(own)).toHaveCount(3);
  await press(page, own, 1);
  await expect.poll(() => total(page)).toContain("5건");
  await run(page, () => chart.update({ x: { key: "day", unit: "weekday" } }));
  await press(page, own, 0);
  await expect(own.locator(".omgr-chart-note")).toContainText("좁힐 수 없습니다");
  await expect.poll(() => total(page)).toContain("10건");
});

test("보기에 차트를 저장하고 색을 바꿔도 다른 보기는 그대로다", async ({ page, server }) => {
  const own = await make(page, server, '{ views: {}, storage: { user: "u", menu: "charts-e2e" } }', '{ x: "region", values: ["amount"] }');
  const kept = await run(page, async () => {
    chart.update({ type: "line", colors: { "금액 합계": "#aa3300" } });
    const first = await grid.saveView({ name: "선", scope: "private" });
    chart.update({ type: "column", colors: { "금액 합계": "#0055aa" } });
    const second = await grid.saveView({ name: "막대", scope: "private" });
    await grid.applyView(first.id);
    const one = chart.getState();
    await grid.applyView(second.id);
    return [one.type, one.colors, chart.getState().type, chart.getState().colors];
  });
  expect(kept).toEqual(["line", { "금액 합계": "#aa3300" }, "column", { "금액 합계": "#0055aa" }]);
  await expect(bars(own, "#0055aa")).toHaveCount(3);
  // 볼 수 없는 열을 쓴 보기는 그 부분만 처음 구성으로 둔다.
  await run(page, () => chart.restore({ x: "gone", series: "none", type: "bar" }));
  await expect(own.locator(".omgr-chart-note")).toContainText("볼 수 없는 열");
});

test("서버가 전체를 집계하고 권한이 없으면 차트도 지운다", async ({ page, server }) => {
  const sales = '{ ...api("kim").sales(1200).grid, columns: [{ key: "region", title: "지역" }, { key: "kind", title: "분류" }, { key: "amount", title: "금액", type: "number" }] }';
  const own = await make(page, server, sales, '{ x: "region", load: async (request, context) => { asks.push(request); if (window.denied) throw Object.assign(new Error(), { code: "ACCESS_DENIED" }); return api("kim").sales(1200).pivot.loadPivot(request, context); } }');
  await expect(bars(own)).toHaveCount(5);
  const counts = (await values(page)).slice(1).map((line) => Number(line.split(" ").at(-1)));
  expect(counts.reduce((sum, count) => sum + count, 0)).toBe(1200);
  await press(page, own, 0);
  await expect.poll(() => total(page)).toContain(`${counts[0]}건`);
  // 고른 항목은 표만 좁힌다. 차트는 다시 묻지 않는다.
  expect(await run(page, () => asks.length)).toBe(1);
  await run(page, () => { chart.clearSelection(); chart.update({ data: "selected" }); });
  for (const at of [0, 1]) await own.locator("tbody input[type=checkbox]").nth(at).click();
  await expect.poll(async () => (await values(page)).slice(1).reduce((sum, line) => sum + Number(line.split(" ").at(-1)), 0)).toBe(2);
  await run(page, () => { window.denied = true; chart.update({ data: "result" }); });
  await expect(own.locator(".omgr-chart-message")).toContainText("권한");
  await expect(own.locator(".omgr-chart-canvas")).toHaveCount(0);
  expect(await run(page, () => document.querySelector(".omgr-chart-table").textContent)).toBe("");
});

test("거른 뒤의 PNG와 SVG가 화면과 같고 내보낼 권한을 지킨다", async ({ page, server }) => {
  await make(page, server, "{ exporting: {} }", '{ x: "region", series: "kind", values: ["amount"], title: "지역별 <금액>", subtitle: "가상 자료", labels: true, numbers: "plain" }');
  await run(page, () => grid.setCondition({ key: "region", op: "in", values: ["서울", "부산"] }));
  await expect.poll(async () => (await values(page)).length).toBe(3);
  for (const type of ["column", "bar", "line", "pie", "donut"]) {
    const made = await run(page, async (next) => {
      chart.update({ type: next });
      await new Promise((done) => setTimeout(done, 300));
      const text = await (await chart.toImage("svg")).text();
      const doc = new DOMParser().parseFromString(text, "image/svg+xml");
      const png = new Uint8Array(await (await chart.toImage("png")).arrayBuffer());
      const seen = [...document.querySelectorAll(".omgr-chart-canvas text")].map((item) => item.textContent);
      const shades = (root, selector) => [...new Set([...root.querySelectorAll(selector)].map((item) => item.getAttribute("fill")).filter((fill) => /^#(257de0|f47230)$/.test(fill)))].sort();
      return { bad: doc.querySelector("parsererror") !== null, words: [...doc.querySelectorAll("text")].map((item) => item.textContent), seen, png: [...png.slice(1, 4)], size: png.length, legend: [...document.querySelectorAll(".omgr-chart-legend:not([hidden]) li")].map((item) => item.textContent), colors: [shades(doc, "svg > svg path"), shades(document, ".omgr-chart-canvas path")] };
    }, type);
    expect(made.bad).toBe(false);
    expect(made.words).toEqual(expect.arrayContaining(["지역별 <금액>", "가상 자료", ...made.legend]));
    // 화면에 적힌 값이 파일에도 있다. 한글도 글자 그대로다.
    for (const word of made.seen.filter((text) => /[가-힣]|^\d[\d,]{2,}$/.test(text))) expect(made.words).toContain(word);
    expect(made.colors[0]).toEqual(made.colors[1]);
    expect(String.fromCharCode(...made.png)).toBe("PNG");
    expect(made.size).toBeGreaterThan(3000);
  }
  const waiting = page.waitForEvent("download");
  await tool(page.locator("#own"), "그림으로 저장").click();
  await page.getByRole("menuitem", { name: "SVG로 저장" }).click();
  const file = await waiting;
  expect(file.suggestedFilename()).toBe("지역별 금액.svg");
  expect(readFileSync(await file.path(), "utf8")).toContain("지역별 &lt;금액&gt;");
  const own = await make(page, server, "{ permissions: { export: false } }", '{ x: "region" }');
  await expect(bars(own)).toHaveCount(3);
  await expect(tool(own, "그림으로 저장")).toBeHidden();
  expect(await run(page, () => chart.toImage().catch((error) => error.code))).toBe("ACCESS_DENIED");
});

test("수동과 주기 갱신이 표와 차트를 함께 맞추고 멈춘 동안은 받지 않는다", async ({ page, server }) => {
  const count = "loadRows: async () => { window.reads = (window.reads ?? 0) + 1; return Array.from({ length: window.size ?? 4 }, (_, at) => ({ id: 'r' + at, region: at % 2 ? '가' : '나', kind: '', amount: 1 })); }";
  const own = await make(page, server, `{ rows: undefined, ${count} }`, '{ x: "region", refresh: 1000 }');
  await expect.poll(() => values(page)).toEqual(["지역 건수", "가 2", "나 2"]);
  await run(page, () => { window.size = 6; });
  await expect.poll(() => values(page), { timeout: 5000 }).toEqual(["지역 건수", "가 3", "나 3"]);
  await expect.poll(() => total(page)).toContain("6건");
  const before = await run(page, () => { chart.pause(); window.size = 10; return window.reads; });
  await page.waitForTimeout(1500);
  expect(await run(page, () => window.reads)).toBe(before);
  await run(page, () => chart.resume());
  await expect.poll(() => values(page)).toEqual(["지역 건수", "가 5", "나 5"]);
  await expect.poll(() => total(page)).toContain("10건");
  await expect(own.locator(".omgr-chart-canvas")).toHaveCount(1);
});

test("저장한 편집은 차트에 한 번만 반영된다", async ({ page, server }) => {
  const own = await make(page, server, '{ permissions: { edit: true }, editing: { when: "cell" }, columns: columns.map((column) => ({ ...column, editable: true, editor: column.type === "number" ? "number" : "text" })) }', '{ x: "region", values: ["amount"], numbers: "plain" }');
  await expect(bars(own)).toHaveCount(3);
  await run(page, () => { told.length = 0; grid.setCells([{ key: "o1", column: "amount", value: 1100 }]); });
  await expect.poll(async () => (await values(page)).at(-1)).toMatch(/^서울 1,600$/);
  await page.waitForTimeout(300);
  expect((await run(page, () => told)).filter(([name]) => name === "render")).toHaveLength(1);
});

test("피벗의 막대를 고르면 그 행을 표시하고 축을 바꾸면 차트도 바뀐다", async ({ page, server }) => {
  const own = await make(page, server, '{ pivot: { rows: ["region"], columns: ["kind"], values: [{ key: "amount", kind: "sum" }] } }', '{ type: "column" }', { pivot: true });
  await expect(own.locator(".omgr-chart-legend li")).toHaveText(["도서", "문구"]);
  await press(page, own, 0);
  await expect(own.locator("[data-charted]")).toHaveCount(1);
  await expect(own.locator("[data-charted]")).toHaveText("800");
  await run(page, () => grid.swap());
  await expect(own.locator(".omgr-chart-legend li")).toHaveCount(3);
  await expect(own.locator("[data-charted]")).toHaveCount(0);
  await own.locator('[data-command="pivotChart"]').click();
  await expect(own.locator(".omgr-chart")).toBeHidden();
});

test("테마를 바꾸면 차트의 색도 바뀌고 표를 없애면 떨어진 차트도 사라진다", async ({ page, server }) => {
  const own = await make(page, server, "{}", '{ x: "region", place: document.querySelector("#apart") }');
  const apart = page.locator("#apart");
  await expect(bars(apart)).toHaveCount(3);
  await run(page, () => grid.setTheme("omgr-dark"));
  await expect(bars(apart, "#338ced")).toHaveCount(3);
  await run(page, () => { omgr.registerTheme("brand", { extends: "omgr-light", variables: { "--omgr-chart-1": "#7a1fa2" } }); grid.setTheme("brand"); });
  await expect(bars(apart, "#7a1fa2")).toHaveCount(3);
  await run(page, () => grid.setLocale("en"));
  await expect(apart.locator(".omgr-chart-title")).toHaveText(/ by 지역$/);
  await run(page, () => grid.destroy());
  await expect(apart.locator(".omgr-chart")).toHaveCount(0);
  await expect(own.locator("omgr-grid")).toHaveCount(0);
});

test("항목이 너무 많으면 그리지 않고 까닭을 알린다", async ({ page, server }) => {
  const own = await make(page, server, "{}", '{ x: "region", limits: { items: 2 } }');
  await expect(own.locator(".omgr-chart-message")).toContainText("항목이 2개를 넘어");
  await run(page, () => grid.setCondition({ key: "region", op: "in", values: ["서울"] }));
  await expect(bars(own)).toHaveCount(1);
  await run(page, () => grid.setCondition({ key: "region", op: "in", values: ["없음"] }));
  await expect(own.locator(".omgr-chart-message")).toContainText("자료가 없습니다");
  expect(await run(page, () => { try { createChart(grid, { engine, id: chart.id }); } catch (error) { return error.code; } })).toBe("OPTION_INVALID");
});

test("차트에서 고른 항목은 되돌린 화면에서도 이어진다", async ({ page, server }) => {
  await make(page, server, "{}", '{ x: "region" }');
  await run(page, () => chart.select([{ x: "서울" }, { x: "대구" }]));
  await expect.poll(() => total(page)).toContain("6건");
  await run(page, async () => {
    const initialState = grid.getState();
    const { columns, rows } = { columns: [{ key: "region", title: "지역" }, { key: "kind", title: "분류" }], rows: ["서울", "서울", "부산", "대구"].map((region, at) => ({ id: `n${at}`, region, kind: "" })) };
    chart.destroy();
    grid.destroy();
    window.grid = await omgr.createGrid(document.querySelector("#own"), { columns, rows, rowKey: "id", pageSize: 20, initialState });
    window.chart = createChart(grid, { engine, x: "region" });
  });
  await expect(picks(page.locator("#own"))).toContainText("고른 항목 2개");
  expect(await run(page, () => chart.selection.map(({ x }) => x).sort())).toEqual(["대구", "서울"]);
});

test("차트를 쓰지 않으면 차트 모듈과 엔진을 받지 않는다", async ({ page, server }) => {
  const asked = [];
  page.on("request", (request) => asked.push(new URL(request.url()).pathname));
  await page.goto(`${server}/pivot.html?small`);
  await expect(page.locator("html[data-ready]")).toHaveCount(1);
  expect(asked.filter((path) => /chart|echarts|charming/i.test(path))).toEqual([]);
  for (const path of asked.filter((name) => name.startsWith("/dist/") && name.endsWith(".js"))) {
    const text = await (await fetch(`${server}${path}`)).text();
    expect(text, path).not.toMatch(/from "[^"]*(echarts|charming|\/chart)/);
  }
});

test("고른 항목은 표의 조건과 어긋나지 않는다", async ({ page, server }) => {
  await make(page, server, "{}", '{ x: "region", series: "kind", type: "pie", values: [{ key: "amount", kind: "avg" }], numbers: "plain" }');
  // 계열이 있어도 원형의 조각은 지역 전체의 평균이고, 누르면 지역만으로 좁힌다.
  await expect.poll(() => values(page)).toEqual(["지역 금액 평균", "대구 900", "부산 550", "서울 200"]);
  await run(page, () => chart.select([{ x: "부산" }]));
  await expect.poll(() => total(page)).toContain("4건");
  expect(await run(page, () => { try { chart.select([{ x: "없는 지역" }]); } catch (error) { return error.code; } })).toBe("QUERY_INVALID");
  expect(await run(page, () => chart.selection)).toEqual([{ x: "부산", series: null }]);
  // 같은 항목을 다시 고른 뒤 다른 조건이 걸리면 그 조건의 항목을 고른 것으로 본다.
  await run(page, () => chart.select([{ x: "부산" }]));
  await run(page, () => chart.select([{ x: "서울" }]));
  await expect.poll(() => total(page)).toContain("3건");
  expect(await run(page, () => chart.selection)).toEqual([{ x: "서울", series: null }]);
  await run(page, () => chart.update({ type: "column" }));
  await expect.poll(() => total(page)).toContain("10건");
});

test("짚던 항목이 사라져도 키보드로 이어서 쓰고, 권한을 잃으면 읽은 값도 지운다", async ({ page, server }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const own = await make(page, server, '{ rows: undefined, loadRows: async () => { if (window.denied) throw Object.assign(new Error(), { code: "ACCESS_DENIED" }); return orders; } }', '{ x: "region", values: ["amount"] }');
  await expect(bars(own)).toHaveCount(3);
  await own.locator(".omgr-chart-plot").focus();
  await page.keyboard.press("End");
  await expect(own.locator(".omgr-chart > [role=status]")).toContainText("서울");
  await run(page, () => grid.setCondition({ key: "region", op: "in", values: ["대구"] }));
  await expect.poll(async () => (await values(page)).length).toBe(2);
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowRight");
  await expect(own.locator(".omgr-chart > [role=status]")).toContainText("대구");
  await run(page, () => { window.denied = true; return chart.refresh().catch(() => {}); });
  await expect(own.locator(".omgr-chart-message")).toContainText("권한");
  await expect(own.locator(".omgr-chart > [role=status]")).toHaveText("");
  await run(page, () => chart.destroy());
  expect(await run(page, () => { try { chart.on("select", () => {}); } catch (error) { return error.code; } })).toBe("PLUGIN_CLOSED");
  expect(errors).toEqual([]);
});

test("볼 수 있는 열이 줄면 앞서 집계한 값을 바로 지운다", async ({ page, server }) => {
  const own = await make(page, server, '{ loadPage: async ({ requestId, page, pageSize }) => ({ requestId, rows: orders, total: orders.length, page, pageSize, resultId: String(window.few), ...(window.few ? { columns: ["region", "day"] } : {}) }) }',
    '{ x: "kind", values: ["amount"], load: (request) => new Promise((done) => { window.answer = done; asks.push(request); if (!window.few) done({ rows: [{ path: ["도서"], leaf: true }], columns: [{ path: [], leaf: true }], cells: [[[2300]]] }); }) }');
  await expect(bars(own)).toHaveCount(1);
  await run(page, () => { window.few = true; return grid.refresh(); });
  await expect.poll(() => run(page, () => asks.length)).toBe(2);
  // 새 집계가 아직 오지 않았다.
  await expect(own.locator(".omgr-chart-canvas")).toHaveCount(0);
  expect(await run(page, () => document.querySelector(".omgr-chart-table").textContent)).toBe("");
  expect(await run(page, () => asks[1].plan.rows[0].key)).toBe("day");
  expect(await run(page, () => chart.toImage().catch((error) => error.code))).toBe("CHART_IMAGE_FAILED");
});

test("고른 항목의 줄이 생겨도 그림이 자리에 맞고 도움말에 빈 값이 글자로 나오지 않는다", async ({ page, server }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const own = await make(page, server, "{}", '{ x: "region", values: ["amount"] }');
  await page.evaluate(() => { document.querySelector("#own").style.width = "360px"; });
  const gap = () => own.locator(".omgr-chart-canvas").evaluate((plot) => Math.abs(plot.querySelector("svg, canvas").getBoundingClientRect().height - plot.clientHeight));
  await expect.poll(gap).toBeLessThanOrEqual(1);
  await press(page, own, 1);
  await expect(picks(own)).toBeVisible();
  await expect.poll(gap).toBeLessThanOrEqual(1);
  const tip = own.locator(".omgr-chart-tip");
  await expect(tip).toContainText("부산");
  await expect(tip).not.toContainText("false");
  await page.mouse.move(1, 1);
  await picks(own).getByRole("button").last().click();
  await expect(picks(own)).toBeHidden();
  await expect.poll(gap).toBeLessThanOrEqual(1);
});

test("시간대를 적은 일시는 차트의 날짜와 표의 조건이 같은 날로 센다", async ({ page, server }) => {
  const rows = '["2026-12-31T16:00:00Z", "2026-12-31T14:00:00Z", "2027-01-01T03:00:00Z", "2027-01-01", "2027-01-01T15:30:00Z"].map((day, at) => ({ id: "o" + at, region: "서울", kind: "도서", amount: 1, day }))';
  const own = await make(page, server, `{ rows: ${rows}, region: { timeZone: "Asia/Seoul" } }`, '{ x: { key: "day", unit: "day" } }');
  await expect.poll(async () => (await values(page)).slice(1).map((line) => line.split(" ").at(-1))).toEqual(["1", "3", "1"]);
  await press(page, own, 1);
  await expect(own.locator(".omgr-count")).toContainText("3건");
  await expect(own.locator("tbody tr[data-key]")).toHaveCount(3);
});

test("키보드로 짚은 뒤 마우스를 움직이고 자료가 바뀌어도 이어서 짚는다", async ({ page, server }) => {
  const own = await make(page, server, "{}", '{ x: "region", values: ["amount"], order: "name" }');
  await expect(bars(own)).toHaveCount(3);
  const plot = own.locator(".omgr-chart-plot");
  await plot.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  const live = own.locator("p.omgr-unseen[role=status]").filter({ hasText: /^(서울|부산|대구), / });
  const said = await live.textContent();
  const box = await plot.boundingBox();
  await page.mouse.move(box.x + 5, box.y + 5);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await run(page, () => { told.length = 0; return grid.applyChanges([{ type: "update", key: "o1", values: { amount: 150 } }]); });
  await expect.poll(() => values(page)).toContain("서울 650");
  expect(await run(page, () => told.filter(([name]) => name === "error"))).toEqual([]);
  await expect(bars(own)).toHaveCount(3);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowRight");
  await expect(live).toHaveText(said);
});

test("어느 길로 그리든 그림 도구의 오류는 부른 쪽으로 넘기지 않고 차트에 알린다", async ({ page, server }) => {
  const own = await make(page, server, '{ selection: true, views: {}, storage: { user: "u", menu: "broken" } }', '{ x: "region", values: ["amount"] }');
  await expect(bars(own)).toHaveCount(3);
  await run(page, () => {
    window.broken = false;
    window.told2 = [];
    window.loose = [];
    addEventListener("error", ({ message }) => loose.push(message));
    addEventListener("unhandledrejection", ({ reason }) => loose.push(String(reason)));
    window.other = createChart(grid, { engine: { ...engine, init: (...given) => {
      const made = engine.init(...given);
      const { setOption } = made;
      return Object.assign(made, { setOption(...option) { if (broken) throw new TypeError("그림 도구의 결함"); return setOption.apply(made, option); } });
    } }, x: "region", values: ["amount"] });
    other.on("error", ({ code }) => told2.push(code));
    other.on("render", () => told2.push("render"));
  });
  const drawn = () => run(page, () => other.element.querySelectorAll(".omgr-chart-canvas path").length);
  await expect.poll(() => run(page, () => told2)).toEqual(["render"]);
  const fails = async (act) => {
    await run(page, () => { told2.length = 0; broken = true; });
    await act();
    await expect.poll(() => run(page, () => told2)).toEqual(["HANDLER_FAILED"]);
    await expect(run(page, () => other.element.querySelector("p[role=status]").textContent)).resolves.toMatch(/.+/);
    expect(await drawn()).toBe(0);
    // 고친 뒤 구성을 바꾸면 자료부터 다시 받아 그린다.
    await run(page, () => { broken = false; });
  };
  await fails(() => run(page, () => other.update({ type: "line" })));
  await run(page, () => other.update({ type: "column" }));
  await expect.poll(drawn).toBeGreaterThan(0);
  // 표에서 고른 행을 도드라지게 할 때
  await fails(() => own.locator('tbody tr[data-key="o1"] input[type=checkbox]').check());
  await run(page, () => other.update({ type: "bar" }));
  await expect.poll(drawn).toBeGreaterThan(0);
  // 저장한 보기를 되돌릴 때. 표의 상태도 끝까지 바뀐다.
  const kept = await run(page, () => grid.saveView({ name: "막대", scope: "private" }));
  await run(page, () => other.update({ type: "column" }));
  await fails(async () => { expect(await run(page, (id) => grid.applyView(id), kept.id)).toBe(true); });
  expect(await run(page, () => loose)).toEqual([]);
  await expect(own.locator("tbody tr[data-key]").first()).toBeVisible();
});

test("그리다가 난 오류는 통신 오류로 알리지 않는다", async ({ page, server }) => {
  const own = await make(page, server, "{}", '{ x: "region", values: ["amount"] }');
  await expect(bars(own)).toHaveCount(3);
  await run(page, () => {
    told.length = 0;
    // 다음 그리기부터 그림 도구가 던지게 한다.
    const { init } = engine;
    window.other = createChart(grid, { engine: { ...engine, init: (...given) => Object.assign(init(...given), { setOption() { throw new TypeError("그림 도구의 결함"); } }) }, x: "region", values: ["amount"] });
    other.on("error", ({ code }) => told.push(["other", code]));
  });
  await expect.poll(() => run(page, () => told.filter(([name]) => name === "other"))).toEqual([["other", "HANDLER_FAILED"]]);
  await expect(bars(own).first()).toBeVisible();
});
