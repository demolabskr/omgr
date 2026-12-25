// 화면 분할
import { expect, test } from "./fixtures.mjs";

/** 가상 행 `count`개를 가진 표를 만든다. `options`는 브라우저에서 평가하는 식이다. */
async function make(page, server, options, { count = 2000, remote = false } = {}) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([text, count, remote]) => {
    const { createGrid } = await import("omgr");
    const style = document.createElement("div");
    document.body.replaceChildren(style);
    window.errors = [];
    addEventListener("error", (event) => errors.push(event.message));
    window.asked = [];
    window.saved = [];
    const names = Array.from({ length: 14 }, (_, at) => `d${at}`);
    window.rows = Array.from({ length: count }, (_, at) => ({ key: `k${at}`, name: `가상 업무 ${at}`, ...Object.fromEntries(names.map((name, day) => [name, (at * 7 + day) % 9])) }));
    const source = remote ? {
      loadPage: async ({ page, pageSize }) => {
        asked.push(page);
        return { rows: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize, resultId: "r", permissions: { edit: true } };
      },
    } : { rows };
    window.grid = await createGrid(document.body.appendChild(document.createElement("div")), {
      rowKey: "key", label: "업무", paging: "all", height: 520,
      columns: [{ key: "name", title: "업무", width: 160, pin: "left", editable: true, searchable: true }, ...names.map((name, at) => ({ key: name, title: `${at + 1}일`, type: "number", width: 90, editable: true }))],
      ...source, ...new Function(`return (${text})`)(),
    });
  }, [options, count, remote]);
  await expect(page.locator(".omgr-table tr[data-key]").first()).toBeVisible();
}

const pane = (page, at) => page.locator(".omgr-pane").nth(at);
const scrollTo = (page, at, top, left = 0) => pane(page, at).locator(".omgr-scroll").evaluate((element, [top, left]) => { element.scrollTo(left, top); }, [top, left]);
const cell = (page, at, key, column) => pane(page, at).locator(`td[data-focus="cell:${key}:${column}"]`);
const choose = async (page, name) => {
  await page.getByRole("button", { name: "화면 나누기" }).click();
  await page.getByRole("menuitemradio", { name, exact: true }).or(page.getByRole("menuitemcheckbox", { name, exact: true })).or(page.getByRole("menuitem", { name, exact: true })).click();
};
const tops = (page) => page.evaluate(() => [...document.querySelectorAll(".omgr-pane")].map((element) => element.querySelector(".omgr-rows tr[data-key]")?.dataset.key ?? null));

test.afterEach(async ({ page }) => {
  expect(await page.evaluate(() => window.errors ?? [])).toEqual([]);
});

test("위아래, 좌우와 네 영역으로 나눠 다른 곳을 보고, 분할선을 옮기고, 풀었다가 되돌린다", async ({ page, server }) => {
  await make(page, server, "{ split: true, settings: {} }");
  await expect(page.locator(".omgr-pane")).toHaveCount(0);
  for (const [name, count] of [["위아래로", 2], ["좌우로", 2], ["네 영역으로", 4]]) {
    await choose(page, name);
    await expect(page.locator(".omgr-pane")).toHaveCount(count);
  }
  await scrollTo(page, 2, 20_000);
  await scrollTo(page, 3, 60_000, 700);
  await expect.poll(async () => new Set(await tops(page)).size).toBe(3);
  expect(await pane(page, 3).locator(".omgr-scroll").evaluate((element) => element.scrollLeft)).toBe(700);
  expect(await pane(page, 0).locator(".omgr-scroll").evaluate((element) => [element.scrollTop, element.scrollLeft])).toEqual([0, 0]);

  // 끌기와 화살표로 옮긴다.
  const line = page.getByRole("separator", { name: "좌우 분할선" });
  const before = await pane(page, 0).boundingBox();
  const at = await line.boundingBox();
  await page.mouse.move(at.x + 4, at.y + 40);
  await page.mouse.down();
  await page.mouse.move(at.x + 204, at.y + 40, { steps: 4 });
  await page.mouse.up();
  expect((await pane(page, 0).boundingBox()).width).toBeCloseTo(before.width + 200, -1);
  await page.getByRole("separator", { name: "위아래 분할선" }).press("ArrowDown");
  const kept = await page.evaluate(() => grid.getSplit());
  expect(kept.y).toBeCloseTo(0.55, 5);
  expect(JSON.stringify(kept)).not.toContain("가상");

  // 풀어도 보던 자리가 남고, 저장한 상태로 되돌리면 화면 크기에 맞는 비율로 돌아온다.
  await choose(page, "나누지 않음");
  await expect(page.locator(".omgr-pane")).toHaveCount(0);
  await page.setViewportSize({ width: 900, height: 700 });
  await page.evaluate((state) => grid.setSplit(state), kept);
  await expect(page.locator(".omgr-pane")).toHaveCount(4);
  const [left, all] = [await pane(page, 0).boundingBox(), await page.locator(".omgr-panes").boundingBox()];
  expect(left.width / all.width).toBeCloseTo(kept.x, 1);

  // 두 번 누르면 그 분할선만 사라지고, 끝까지 밀면 합쳐진다.
  await page.getByRole("separator", { name: "좌우 분할선" }).dblclick();
  await expect(page.locator(".omgr-pane")).toHaveCount(2);
  const row = page.getByRole("separator", { name: "위아래 분할선" });
  const place = await row.boundingBox();
  await page.mouse.move(place.x + 90, place.y + 4);
  await page.mouse.down();
  await page.mouse.move(place.x + 90, all.y - 30, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator(".omgr-pane")).toHaveCount(0);
});

test("정렬, 검색, 선택, 편집과 열 너비는 함께 바뀌고 스크롤만 따로다", async ({ page, server }) => {
  await make(page, server, '{ split: { direction: "columns" }, editing: { undo: true }, settings: {} }');
  await scrollTo(page, 1, 0, 500);
  expect(await pane(page, 0).locator(".omgr-scroll").evaluate((element) => element.scrollLeft)).toBe(0);
  await pane(page, 1).locator('th[data-column="d8"] .omgr-sort').click();
  for (const at of [0, 1]) await expect(pane(page, at).locator('th[data-column="d8"]')).toHaveAttribute("aria-sort", "ascending");
  expect(new Set(await tops(page)).size).toBe(1);
  await page.evaluate(() => grid.setSort("d8", null));

  await pane(page, 1).locator('tr[data-key="k2"] .omgr-check input').click();
  await expect(pane(page, 0).locator('tr[data-key="k2"]')).toHaveClass(/omgr-selected/);

  // 한쪽에서 고치면 다른 쪽의 같은 셀에도 보인다.
  await page.evaluate(() => grid.scrollToKey?.("k0"));
  await cell(page, 0, "k1", "d1").dblclick();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("77");
  await page.keyboard.press("Enter");
  await scrollTo(page, 1, 0, 0);
  for (const at of [0, 1]) await expect(cell(page, at, "k1", "d1")).toHaveText("77");

  await page.evaluate(() => grid.setColumnWidth("d0", 150));
  const widths = () => page.locator('.omgr-pane th[data-column="d0"]').evaluateAll((cells) => cells.map((item) => Math.round(item.getBoundingClientRect().width)));
  expect(await widths()).toEqual([150, 150]);
  await page.evaluate(() => grid.setSearch("업무 19"));
  await expect.poll(async () => (await tops(page)).join()).toBe("k19,k19");
  await page.evaluate(() => grid.setSearch(""));

  // 함께 스크롤하고 열 배치만 따로 두어도 자료와 고친 값은 같다.
  await choose(page, "함께 스크롤");
  await pane(page, 0).locator(".omgr-scroll").hover();
  await page.mouse.wheel(0, 4000);
  await expect.poll(async () => { const [one, other] = await tops(page); return one === other && one !== "k0"; }).toBe(true);
  await choose(page, "열 배치 따로");
  await cell(page, 0, (await tops(page))[0], "d0").count();
  await page.evaluate(() => { grid.scrollToRow?.(0); });
  await pane(page, 1).locator("td").nth(1).click();
  await page.evaluate(() => { grid.setColumnHidden("d2", true); grid.setColumnWidth("d0", 60); });
  await expect(pane(page, 1).locator('th[data-column="d2"]')).toHaveCount(0);
  await expect(pane(page, 0).locator('th[data-column="d2"]')).toHaveCount(1);
  expect(await widths()).toEqual([150, 60]);
  await pane(page, 0).locator(".omgr-scroll").evaluate((element) => { element.dispatchEvent(new WheelEvent("wheel", { bubbles: true })); element.scrollTop = 0; });
  for (const at of [0, 1]) await expect(cell(page, at, "k1", "d1")).toHaveText("77");
  // 고친 것은 한 번이므로 한 번 되돌리면 두 영역이 함께 돌아간다.
  await page.evaluate(() => grid.undo());
  for (const at of [0, 1]) await expect(cell(page, at, "k1", "d1")).toHaveText("8");
});

test("네 영역에 같은 셀이 있어도 저장과 실행 취소는 한 번이고, 사이의 행은 받지 않는다", async ({ page, server }) => {
  await make(page, server, '{ split: { direction: "both" }, pageSize: 50, pageSizes: [50], editing: { undo: true, when: "cell", save: async ({ changes }) => { saved.push(changes.length); return { results: changes.map(({ key }) => ({ key, status: "saved" })) }; } } }', { count: 20_000, remote: true });
  for (const at of [0, 1, 2, 3]) await expect(cell(page, at, "k1", "d0")).toBeVisible();
  await cell(page, 3, "k1", "d0").dblclick();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("55");
  await page.keyboard.press("Enter");
  for (const at of [0, 1, 2, 3]) await expect(cell(page, at, "k1", "d0")).toHaveText("55");
  await expect.poll(() => page.evaluate(() => saved.length)).toBe(1);

  await page.evaluate(() => { asked.length = 0; });
  await scrollTo(page, 2, 150_000);
  await scrollTo(page, 1, 600_000);
  await expect.poll(async () => { const keys = await tops(page); return keys.includes(null) ? 0 : new Set(keys).size; }).toBe(3);
  // 세 곳에서 보이는 구간만 받는다. 전체는 400구간이다.
  await expect.poll(() => page.evaluate(() => asked.length)).toBeGreaterThanOrEqual(2);
  expect(await page.evaluate(() => new Set(asked).size)).toBeLessThanOrEqual(6);
  await expect(cell(page, 0, "k1", "d0")).toHaveText("55");
});

test("지금 영역에서만 단축키와 범위 선택이 움직이고 F6으로 옮긴다", async ({ page, server }) => {
  await make(page, server, '{ split: { direction: "rows" }, editing: { undo: true, paste: true, fill: true } }');
  await scrollTo(page, 1, 20_000);
  await expect.poll(async () => new Set(await tops(page)).size).toBe(2);
  await cell(page, 0, "k2", "d1").click();
  await expect(pane(page, 0)).toHaveAttribute("data-active", "");
  await page.keyboard.press("F6");
  await expect(pane(page, 1)).toHaveAttribute("data-active", "");
  expect(await page.evaluate(() => document.activeElement.closest(".omgr-pane") === document.querySelectorAll(".omgr-pane")[1])).toBe(true);
  // 화면 밖에 있던 현재 셀로 돌아가 이어서 움직인다.
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1, "k3", "d1")).toBeFocused();
  await expect(cell(page, 0, "k3", "d1")).toHaveClass(/omgr-cell-here/);
  // 위에서 고르고 아래에서 Shift로 넓힌다.
  await cell(page, 0, "k1", "d0").click();
  await cell(page, 1, "k5", "d2").click({ modifiers: ["Shift"] });
  expect(await page.evaluate(() => grid.getCells().count)).toBe(15);
  await expect(pane(page, 0).locator("td.omgr-cell-selected").first()).toBeVisible();
});

test("나눈 방향과 비율은 상태와 보기에 남고 자료의 값은 남지 않는다", async ({ page, server }) => {
  await make(page, server, '{ split: { direction: "rows" }, storage: { user: "u1", menu: "split" }, settings: {} }');
  await page.getByRole("separator", { name: "위아래 분할선" }).press("ArrowUp");
  await page.evaluate(() => grid.setSplit({ scroll: "linked" }));
  const state = await page.evaluate(() => grid.getState());
  expect(state.layout.split).toEqual({ direction: "rows", x: 0.5, y: 0.45, scroll: "linked", columns: "shared" });
  const stored = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
  expect(stored).toContain("linked");
  expect(stored).not.toContain("가상 업무");
  await page.evaluate(() => grid.destroy());
  await make(page, server, '{ split: true, storage: { user: "u1", menu: "split" }, settings: {} }');
  await expect(page.locator(".omgr-pane")).toHaveCount(2);
  expect(await page.evaluate(() => grid.getSplit())).toMatchObject({ direction: "rows", scroll: "linked" });
});

test("허용을 기다리는 사이 다른 영역을 눌러도 처음 청한 영역의 열을 바꾼다", async ({ page, server }) => {
  await make(page, server, '{ split: { direction: "columns", columns: "each" }, settings: {} }');
  await cell(page, 0, "k1", "d0").click();
  await page.evaluate(() => {
    window.asked = [];
    grid.on("beforeLayout", () => new Promise((resolve) => asked.push(resolve)));
    grid.setColumnWidth("d0", 200);
  });
  await cell(page, 1, "k1", "d0").click();
  await page.evaluate(() => asked[0](true));
  const width = (at) => pane(page, at).locator('th[data-column="d0"]').evaluate((element) => Math.round(element.getBoundingClientRect().width));
  await expect.poll(() => width(0)).toBe(200);
  expect(await width(1)).toBe(90);
  // 고정도 처음 청한 영역의 열에 한다.
  await page.evaluate(() => { grid.pinColumns(["d3"], "left"); });
  await cell(page, 0, "k1", "d0").click();
  await page.evaluate(() => asked[1](true));
  const first = (at) => pane(page, at).locator("th[data-column]").evaluateAll((list) => list.slice(0, 2).map((element) => element.dataset.column));
  await expect.poll(() => first(1)).toEqual(["name", "d3"]);
  expect(await first(0)).toEqual(["name", "d0"]);
});

test("다른 영역을 누른 채 보기를 바꿔도 저장하지 않기로 한 첫 영역의 너비는 그대로다", async ({ page, server }) => {
  await make(page, server, '{ split: { direction: "columns", columns: "each" }, settings: {}, storage: { user: "u", menu: "each" }, views: { save: { widths: false, split: false } } }');
  const width = (at) => pane(page, at).locator('th[data-column="d0"]').evaluate((element) => Math.round(element.getBoundingClientRect().width));
  await cell(page, 0, "k1", "d0").click();
  await page.evaluate(() => grid.setColumnWidth("d0", 200));
  await cell(page, 1, "k1", "d0").click();
  await page.evaluate(() => grid.setColumnWidth("d0", 120));
  expect([await width(0), await width(1)]).toEqual([200, 120]);
  await page.evaluate(async () => { const { id } = await grid.saveView({ name: "너비 없이", scope: "private" }); await grid.applyView(id); });
  expect([await width(0), await width(1)]).toEqual([200, 120]);
  expect(await page.evaluate(() => grid.getState().layout.columns.widths.d0)).toBe(200);
});

/** 지금 초점이 있는 곳에서 클립보드 이벤트를 보내고 담긴 것을 돌려준다. */
const clip = (page, type, data = {}) => page.evaluate(([type, data]) => {
  const given = new DataTransfer();
  for (const [name, value] of Object.entries(data)) given.setData(name, value);
  const event = new ClipboardEvent(type, { bubbles: true, cancelable: true, composed: true, clipboardData: given });
  document.activeElement.dispatchEvent(event);
  return { taken: event.defaultPrevented, ...Object.fromEntries(["text/plain", "text/html"].map((name) => [name, given.getData(name)])) };
}, [type, data]);

test("복사는 누른 표의 지금 영역에서만 하고, 원래 값은 그 표에서 복사한 것에만 쓴다", async ({ page, server }) => {
  await make(page, server, '{ split: { direction: "columns" }, editing: { undo: true, paste: true, when: "manual" } }');
  await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const box = document.body.appendChild(document.createElement("div"));
    window.other = await createGrid(box, {
      rowKey: "key", label: "다른 표", editing: { paste: true, when: "manual" }, rows: [{ key: "x1", a: 1.25, b: 0 }, { key: "x2", a: 2.25, b: 0 }],
      columns: ["a", "b"].map((key) => ({ key, title: key, type: "number", format: { maximumFractionDigits: 0 }, editable: true })),
    });
    window.copies = [];
    grid.on("copy", ({ count }) => copies.push(["one", count]));
    other.on("copy", ({ count }) => copies.push(["other", count]));
  });
  const far = (key, column) => page.locator(`td[data-focus="cell:${key}:${column}"]`);
  // 두 번째 영역에서 고른 셀도 그 영역에 초점을 둔 채 복사한다.
  await cell(page, 0, "k1", "d0").click();
  await cell(page, 1, "k2", "d1").click();
  const first = await clip(page, "copy");
  expect([first.taken, first["text/plain"]]).toEqual([true, "6"]);
  await far("x1", "a").click();
  const second = await clip(page, "copy");
  expect(second["text/plain"]).toBe("1");
  expect(await page.evaluate(() => copies)).toEqual([["one", 1], ["other", 1]]);
  // 같은 표에는 원래 값으로, 다른 표에는 보인 글자로 붙인다.
  await far("x2", "b").click();
  await clip(page, "paste", { "text/plain": second["text/plain"], "text/html": second["text/html"] });
  await cell(page, 1, "k3", "d1").click();
  await clip(page, "paste", { "text/plain": second["text/plain"], "text/html": second["text/html"] });
  const edited = (name) => page.evaluate((name) => window[name].getChanges().flatMap(({ key, values }) => Object.entries(values).map(([column, value]) => [key, column, value])), name);
  await expect.poll(() => edited("other")).toEqual([["x2", "b", 1.25]]);
  await expect.poll(() => edited("grid")).toEqual([["k3", "d1", 1]]);
  // 표시가 다르면 글자가 같아도 원래 값을 쓰지 않는다.
  await far("x2", "a").click();
  await clip(page, "paste", { "text/plain": "1", "text/html": second["text/html"].replace(/data-omgr-copy="[^"]+"/, 'data-omgr-copy="gone"') });
  await expect.poll(async () => (await edited("other")).find(([, column]) => column === "a")).toEqual(["x2", "a", 1]);
  // 확인하는 처리기가 권한을 거두면 담지 않는다. 다른 표에는 미치지 않는다.
  await page.evaluate(() => { copies.length = 0; other.on("beforeCopy", () => { other.setPermissions({ copy: false }); return true; }); });
  await far("x1", "a").click();
  expect((await clip(page, "copy"))["text/plain"]).toBe("");
  await cell(page, 0, "k1", "d0").click();
  expect((await clip(page, "copy"))["text/plain"]).toBe("7");
  expect(await page.evaluate(() => copies)).toEqual([["one", 1]]);
});
