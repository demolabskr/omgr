// 오른쪽에서 왼쪽으로 쓰는 언어
import { expect, test } from "./fixtures.mjs";

async function make(page, server, options = {}) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async (given) => {
    const omgr = await import("omgr");
    document.body.innerHTML = '<main id="own" style="max-width:none;padding:12px"></main>';
    const columns = Array.from({ length: 14 }, (_, at) => ({ key: `c${at}`, title: `항목 ${at}`, width: 130, type: at % 3 === 1 ? "number" : "text", pin: at === 0 ? "left" : at === 13 ? "right" : undefined, editable: true }));
    const rows = Array.from({ length: 60 }, (_, row) => Object.fromEntries([["id", `r${row}`], ...columns.map(({ key }, at) => [key, at % 3 === 1 ? row * 1000 + at : `가상 ${row}-${at}`])]));
    window.grid = await omgr.createGrid(document.querySelector("#own"), { columns, rows, rowKey: "id", paging: "all", height: 420, editing: { when: "manual" }, contextMenu: true, settings: {}, direction: "rtl", ...given });
  }, options);
  await expect(page.locator("#own tr[data-key]").first()).toBeVisible();
  return page.locator("#own");
}

const cell = (own, key, title) => own.locator(`tr[data-key="${key}"] td`).filter({ hasText: new RegExp(`^${title}$`) });
const current = (page) => page.evaluate(() => { const { row, column } = grid.getCells().current; return [row, column]; });

test("고정 열이 줄의 양 끝에 붙고 가로로 스크롤해도 잘리지 않는다", async ({ page, server }) => {
  const own = await make(page, server);
  const scroll = own.locator(".omgr-scroll");
  const sides = async () => {
    const [frame, first, last] = await Promise.all([scroll, cell(own, "r1", "가상 1-0"), cell(own, "r1", "13013|1013")].map((node) => node.boundingBox()));
    return [Math.round(first.x + first.width - frame.x - frame.width), Math.round(last.x - frame.x)];
  };
  const before = await sides();
  // 처음 열은 오른쪽, 마지막 열은 왼쪽이다. 테두리와 선택 칸만큼 떨어진다.
  expect(before[0]).toBeGreaterThan(-60);
  expect(before[1]).toBeLessThan(4);
  await page.evaluate(() => { document.querySelector(".omgr-scroll").scrollLeft = -500; });
  await expect(cell(own, "r1", "가상 1-9")).toBeInViewport();
  expect(await sides()).toEqual(before);
  // 끝까지 가면 마지막 앞의 열이 고정 열에 가리지 않는다.
  await page.evaluate(() => grid.focusCell(1, 12));
  const [shown, pinned] = await Promise.all([cell(own, "r1", "가상 1-12"), cell(own, "r1", "13013|1013")].map((node) => node.boundingBox()));
  expect(shown.x).toBeGreaterThanOrEqual(pinned.x + pinned.width - 1);
  await page.evaluate(() => grid.focusCell(1, 1));
  const [near, start] = await Promise.all([cell(own, "r1", "1001"), cell(own, "r1", "가상 1-0")].map((node) => node.boundingBox()));
  expect(near.x + near.width).toBeLessThanOrEqual(start.x + 1);
});

test("왼쪽 화살표가 다음 열로 가고 Shift로 넓힌다", async ({ page, server }) => {
  const own = await make(page, server);
  await cell(own, "r1", "1001").click();
  await page.keyboard.press("ArrowLeft");
  expect(await current(page)).toEqual([1, 2]);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  expect(await current(page)).toEqual([1, 0]);
  await page.keyboard.press("Shift+ArrowLeft");
  expect(await page.evaluate(() => grid.getCells().areas)).toEqual([{ top: 1, left: 0, bottom: 1, right: 1 }]);
  // Tab은 어느 방향에서나 다음 칸이다.
  await cell(own, "r1", "1001").dblclick();
  await page.keyboard.press("Tab");
  expect(await current(page)).toEqual([1, 2]);
});

test("열의 너비와 차례를 끌어 바꾸면 화면에 보이는 쪽을 따른다", async ({ page, server }) => {
  const own = await make(page, server);
  const head = own.locator('thead th[data-item="c1"]');
  const before = await head.boundingBox();
  const grip = await head.locator(".omgr-resizer").boundingBox();
  // 크기 손잡이는 열의 왼쪽 끝에 있고, 왼쪽으로 끌면 넓어진다.
  expect(Math.abs(grip.x - before.x)).toBeLessThan(10);
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 10);
  await page.mouse.down();
  await page.mouse.move(grip.x - 40, grip.y + 10, { steps: 4 });
  await page.mouse.up();
  const after = await head.boundingBox();
  expect(after.width - before.width).toBeGreaterThan(30);
  const third = await own.locator('thead th[data-item="c3"]').boundingBox();
  await page.mouse.move(after.x + after.width / 2, after.y + 12);
  await page.mouse.down();
  await page.mouse.move(third.x + 10, third.y + 12, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll("#own thead th[data-item]")].map((node) => node.dataset.item).slice(0, 4))).toEqual(["c0", "c2", "c3", "c1"]);
});

test("메뉴는 화면 안에 열리고 하위 메뉴는 왼쪽 화살표로 연다", async ({ page, server }) => {
  const own = await make(page, server);
  await cell(own, "r1", "1013").click({ button: "right" });
  const menu = page.getByRole("menu").first();
  const inside = async (node) => { const box = await node.boundingBox(); return box.x >= 0 && box.x + box.width <= page.viewportSize().width; };
  expect(await inside(menu)).toBe(true);
  await page.keyboard.press("Escape");
  // 메뉴를 연 직후 50ms 동안에는 이어지는 브라우저의 이벤트를 막는다.
  await page.waitForTimeout(100);
  await cell(own, "r1", "가상 1-0").click({ button: "right" });
  expect(await inside(menu)).toBe(true);
  await menu.getByRole("menuitem", { name: "행 고정" }).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("menu")).toHaveCount(2);
  const [outer, inner] = [await menu.boundingBox(), await page.getByRole("menu").nth(1).boundingBox()];
  expect(inner.x).toBeLessThan(outer.x);
  expect(await inside(page.getByRole("menu").nth(1))).toBe(true);
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("menu")).toHaveCount(1);
});

test("언어를 바꾸면 방향이 바뀌고 앱이 준 방향으로 돌아온다", async ({ page, server }) => {
  const own = await make(page, server, { direction: "auto" });
  const seen = () => own.evaluate((host) => { const root = host.querySelector(".omgr-root") ?? host; return [root.getAttribute("dir"), getComputedStyle(root).direction]; });
  expect(await seen()).toEqual([null, "ltr"]);
  await cell(own, "r1", "1001").click();
  await page.evaluate(async () => {
    const { registerLocale } = await import("omgr");
    registerLocale("ar", { extends: "en", messages: { settings: "إعدادات الجدول" } });
    grid.setLocale("ar");
  });
  expect(await seen()).toEqual(["rtl", "rtl"]);
  await expect(own.getByRole("button", { name: "إعدادات الجدول" })).toBeVisible();
  expect(await current(page)).toEqual([1, 1]);
  await page.evaluate(() => grid.focusCell(1, 1));
  await page.keyboard.press("ArrowLeft");
  expect(await current(page)).toEqual([1, 2]);
  await page.evaluate(() => grid.setLocale("ko"));
  expect(await seen()).toEqual([null, "ltr"]);
  await page.keyboard.press("ArrowLeft");
  expect(await current(page)).toEqual([1, 1]);
  // 페이지가 정한 방향은 그대로 이어받는다.
  await page.evaluate(() => { document.documentElement.dir = "rtl"; });
  expect(await seen()).toEqual([null, "rtl"]);
});

test("식을 적는 중의 화살표도 보이는 방향으로 셀을 가리킨다", async ({ page, server }) => {
  const input = page.locator("#quote omgr-grid .omgr-editor-input");
  await page.goto(`${server}/formulas.html`);
  const cell = page.locator('#quote omgr-grid [data-focus="cell:q-05:extra"]');
  await cell.click();
  for (const [dir, side] of [["ltr", "ArrowLeft"], ["rtl", "ArrowRight"]]) {
    await page.evaluate((dir) => { document.documentElement.dir = dir; }, dir);
    await page.keyboard.type("=");
    await page.keyboard.press(side);
    await expect(input).toHaveValue("=E5");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await cell.click();
  }
});
