// 계층 모양
import { expect, Grid, test } from "./fixtures.mjs";

const MAKE = `() => {
  const rows = [];
  for (let a = 1; a <= 4; a += 1) {
    rows.push({ id: "a" + a, name: "분류 " + a, up: null, qty: null });
    for (let b = 1; b <= 5; b += 1) {
      rows.push({ id: "a" + a + "b" + b, name: "묶음 " + a + "-" + b, up: "a" + a, qty: null });
      for (let c = 1; c <= 6; c += 1) rows.push({ id: "a" + a + "b" + b + "c" + c, name: "상품 " + a + "-" + b + "-" + c, up: "a" + a + "b" + b, qty: 1 });
    }
  }
  return rows;
}`;

async function make(page, server, { tree = "", extra = "", css = "" } = {}) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([text, css]) => {
    const { createGrid } = await import("omgr");
    document.body.innerHTML = '<main id="box"></main>';
    document.head.append(Object.assign(document.createElement("style"), { textContent: css }));
    Object.assign(document.querySelector("#box").style, { width: "800px", maxWidth: "none", margin: 0, padding: 0 });
    window.errors = [];
    addEventListener("error", (event) => errors.push(event.message));
    window.grid = await createGrid(document.querySelector("#box"), new Function(`return (${text})`)());
  }, [`{ rows: (${MAKE})(), rowKey: "id", label: "상품", storage: null, pageSize: 500, pageSizes: [500], columns: [{ key: "name", title: "이름", width: 320 }, { key: "qty", title: "수량", type: "number", rollup: "sum", width: 120 }], tree: { parent: "up", expanded: true, ${tree} }, ${extra} }`, css]);
  const grid = new Grid(page);
  await grid.settle();
  return grid;
}

const line = (page, key) => page.locator(`.omgr-rows tr[data-key="${key}"]`);
const kinds = (page, key) => line(page, key).locator(".omgr-tree-lines i").evaluateAll((list) => list.map(({ dataset }) => dataset.line));
const trail = (page) => page.locator(".omgr-tree-trail li").allInnerTexts();
const stuck = (page) => page.locator(".omgr-tree-stick tr .omgr-tree-text").allInnerTexts();

test("연결선은 형제가 남았는지를 따르고 폴더와 문서 아이콘을 구분한다", async ({ page, server }) => {
  await make(page, server, { tree: 'lines: true, icon: "folder"' });
  expect(await kinds(page, "a1")).toEqual([]);
  expect(await kinds(page, "a1b1")).toEqual(["tee"]);
  expect(await kinds(page, "a1b1c6")).toEqual(["pass", "end"]);
  expect(await kinds(page, "a1b5")).toEqual(["end"]);
  expect(await kinds(page, "a1b5c1")).toEqual(["none", "tee"]);
  const icon = (key) => line(page, key).locator(".omgr-tree-icon").getAttribute("data-kind");
  expect([await icon("a1"), await icon("a1b1c1")]).toEqual(["folderOpen", "file"]);
  await line(page, "a1").locator(".omgr-twisty").click();
  await expect(line(page, "a1").locator(".omgr-tree-icon")).toHaveAttribute("data-kind", "folder");
});

test("단계마다 바탕, 글자와 높이를 테마 변수로 정한다", async ({ page, server }) => {
  const css = "#box .omgr-root { --omgr-level-1-background: rgb(10, 20, 30); --omgr-level-1-text: rgb(250, 250, 250); --omgr-level-1-weight: 700; --omgr-level-1-height: 56px; --omgr-level-3-size: 11px; --omgr-indent: 30px }";
  await make(page, server, { css, extra: 'theme: "minimal", height: 500' });
  const look = (key) => line(page, key).evaluate((row) => { const style = getComputedStyle(row); return [style.backgroundColor, style.fontWeight, Math.round(row.getBoundingClientRect().height)]; });
  expect(await look("a1")).toEqual(["rgb(10, 20, 30)", "700", 56]);
  const [, weight, height] = await look("a1b1");
  expect([weight, height < 56]).toEqual(["400", true]);
  expect(await line(page, "a1b1c1").evaluate((row) => getComputedStyle(row.cells[1]).fontSize)).toBe("11px");
  // 고른 표시와 마우스를 올린 표시는 단계의 색 위에 온다.
  await line(page, "a1").locator("input").first().check();
  expect((await look("a1"))[0]).not.toBe("rgb(10, 20, 30)");
});

test("다른 갈래로 스크롤하면 경로와 위에 남는 상위 행이 바뀌고 소계는 겹치지 않는다", async ({ page, server }) => {
  await make(page, server, { tree: "trail: true, stick: true", extra: 'height: 420, aggregates: { columns: { qty: ["sum"] } }' });
  const scroll = page.locator(".omgr-scroll").first();
  const top = (key) => scroll.evaluate((element, key) => { const row = element.querySelector(`.omgr-rows tr[data-key="${key}"]`); if (row) element.scrollTop += row.getBoundingClientRect().top - element.getBoundingClientRect().top - element.querySelector("thead").offsetHeight; return Boolean(row); }, key);
  expect(await trail(page)).toEqual(["분류 1"]);
  expect(await stuck(page)).toEqual([]);
  await top("a1b1c3");
  await expect.poll(() => stuck(page)).toEqual(["분류 1", "묶음 1-1"]);
  await expect.poll(() => trail(page)).toEqual(["분류 1", "묶음 1-1", "상품 1-1-5"]);
  await scroll.evaluate((element) => { element.scrollTop = element.scrollHeight * 0.6; });
  await expect.poll(async () => (await stuck(page))[0]).toBe("분류 3");
  await expect.poll(async () => (await trail(page))[0]).toBe("분류 3");
  // 본뜬 줄은 행 수, 선택과 소계에 들지 않는다.
  await expect(page.locator(".omgr-tree-stick [data-key], .omgr-tree-stick button, .omgr-tree-stick [tabindex]")).toHaveCount(0);
  await expect(page.locator(".omgr-tree-stick tr").first().locator("td").last()).toHaveText("30");
  // 누르면 그 행으로 간다.
  await page.locator(".omgr-tree-stick tr").first().click();
  await expect(line(page, "a3").locator("td").nth(1)).toBeFocused();
  await expect.poll(() => stuck(page)).toEqual([]);
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => trail(page)).toEqual(["분류 3", "묶음 3-1"]);
  await page.locator(".omgr-tree-trail button", { hasText: "분류 3" }).click();
  await expect(line(page, "a3").locator("td").nth(1)).toBeFocused();
  // 위로 옮겨 간 셀이 남은 줄 뒤에 숨지 않는다.
  await scroll.evaluate((element) => { element.scrollTop += 330; });
  const frame = await scroll.boundingBox();
  await page.mouse.click(frame.x + 200, frame.y + frame.height - 50);
  for (let count = 0; count < 9; count += 1) await page.keyboard.press("ArrowUp");
  const hidden = await page.evaluate(() => document.activeElement.getBoundingClientRect().top < (document.querySelector(".omgr-tree-stick > table").getBoundingClientRect().bottom ?? 0) - 1);
  expect(hidden).toBe(false);
  expect(await page.evaluate(() => errors)).toEqual([]);
});
