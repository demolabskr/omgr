// 긴 목록, 가상 렌더링과 고정
import { expect, Grid, test } from "./fixtures.mjs";

/** 빈 화면에 표 하나를 만든다. `options`는 함수가 들 수 있어 글자로 옮긴 식이다. */
async function make(page, server, options, { width = 942, height = null, status = "ready" } = {}) {
  await page.goto(`${server}/two.html`);
  if (page.listenerCount("pageerror") === 0) page.on("pageerror", (error) => { throw error; });
  await page.evaluate(async ([text, width, height]) => {
    const { createGrid } = await import("omgr");
    document.body.replaceChildren();
    const box = document.createElement("div");
    box.id = "box";
    box.style.width = `${width}px`;
    if (height) box.style.height = `${height}px`;
    document.body.append(box);
    window.asked = [];
    window.failures = [];
    document.addEventListener("omgr-error", (event) => window.failures.push(event.detail.code));
    window.grid = await createGrid(box, new Function(`return (${text})`)());
  }, [options, width, height]);
  const grid = new Grid(page);
  await grid.settle(status);
  return grid;
}

/** 요청을 `asked`에 적는 가짜 서버. 행은 요청한 만큼만 만든다. */
const served = (total, extra = "", { delay = 0, columns = '["a", "b", "c"]' } = {}) => `(() => {
  const keys = ${columns};
  const make = (n) => ({ key: "k" + n, ...Object.fromEntries(keys.map((key) => [key, key + n])) });
  return {
    columns: keys.map((key) => ({ key, title: key.toUpperCase(), width: 160 })),
    loadPage: async (request, { signal }) => {
      asked.push(request);
      if (${delay}) await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, ${delay});
        signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); });
      });
      const total = request.search ? 7 : ${total};
      const from = (request.page - 1) * request.pageSize;
      const count = Math.max(Math.min(request.pageSize, total - from), 0);
      return {
        rows: Array.from({ length: count }, (_, at) => make(from + at + 1)), total, page: request.page, pageSize: request.pageSize,
        resultId: "r" + request.search, permissions: { read: true, select: true, selectAll: true, copy: true },
      };
    },
    ${extra}
  };
})()`;

const local = (count, columns, extra = "") => `{
  rows: Array.from({ length: ${count} }, (_, at) => ({ key: "k" + (at + 1), ...Object.fromEntries(Array.from({ length: ${columns} }, (_, c) => ["c" + c, "r" + (at + 1) + "c" + c])) })),
  columns: Array.from({ length: ${columns} }, (_, c) => ({ key: "c" + c, title: "C" + c, width: 120 })), ${extra} }`;

const top = (page, value) => page.evaluate((value) => {
  const scroll = document.querySelector(".omgr-scroll");
  if (value !== undefined) scroll.scrollTop = value;
  return scroll.scrollTop;
}, value);
const asked = (page) => page.evaluate(() => window.asked.map((request) => request.page));
const shown = (page) => page.evaluate(() => {
  const area = document.querySelector(".omgr-scroll").getBoundingClientRect();
  return [...document.querySelectorAll("tbody.omgr-rows tr[data-key]")].filter((row) => {
    const box = row.getBoundingClientRect();
    return box.bottom > area.top + 1.5 + document.querySelector("thead").offsetHeight && box.top < area.bottom;
  }).map((row) => row.dataset.key);
});
const lefts = (grid) => grid.element.locator("thead th[data-column]").evaluateAll((cells) => cells
  .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((cell) => cell.dataset.column));
const pinned = (grid, zone) => grid.element.locator(`.omgr-rows-${zone} tr[data-key]`).evaluateAll((rows) => rows.map((row) => row.dataset.key));

test("같은 자료를 페이지, 이어 불러오기와 전체 목록으로 읽으면 순서와 건수가 같다", async ({ page, server }) => {
  const read = async (paging) => {
    const grid = await make(page, server, served(245, `paging: "${paging}", pageSize: 30, height: 400`));
    const seen = [];
    if (paging === "pages") {
      for (let number = 1; number <= 9; number += 1) {
        if (number > 1) await page.evaluate((number) => window.grid.setPage(number), number);
        await expect.poll(async () => (await grid.state()).page).toBe(number);
        await grid.settle();
        seen.push(...await page.evaluate(() => [...document.querySelectorAll("tr[data-key]")].map((row) => row.dataset.key)));
      }
    } else {
      for (let step = 0; step < 60 && seen.at(-1) !== "k245"; step += 1) {
        await expect(page.locator(".omgr-placeholder")).toHaveCount(0);
        for (const key of await shown(page)) if (!seen.includes(key)) seen.push(key);
        await page.evaluate(() => document.querySelector(".omgr-scroll").scrollBy(0, 250));
        // 스크롤을 알리고 그 자리를 그릴 때까지 기다린다.
        await page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 20))); }));
      }
    }
    const pages = await asked(page);
    await page.waitForTimeout(150);
    expect(await asked(page)).toEqual(pages);
    expect(pages).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    return seen;
  };
  const expected = Array.from({ length: 245 }, (_, at) => `k${at + 1}`);
  for (const paging of ["pages", "infinite", "all"]) expect(await read(paging)).toEqual(expected);
});

test("80만 번째 행으로 바로 가고 앞선 구간은 받지 않으며 늦게 온 응답을 버린다", async ({ page, server }) => {
  const grid = await make(page, server, served(1_000_000, 'paging: "all", height: 400', { delay: 40 }));
  await page.evaluate(() => window.grid.scrollToRow(799_999));
  await expect(grid.row("k800000")).toBeVisible();
  expect((await shown(page))[0]).toBe("k800000");
  expect((await asked(page)).length).toBeLessThanOrEqual(3);
  expect(await grid.state()).toMatchObject({ page: 8000, scroll: { row: 799_999 } });

  await page.evaluate(() => {
    window.grid.scrollToRow(300_000);
    return new Promise((resolve) => setTimeout(resolve, 80));
  });
  await grid.find("가");
  await expect(grid.rows).toHaveCount(7);
  await page.waitForTimeout(120);
  await expect(grid.rows).toHaveCount(7);
  expect(await top(page)).toBe(0);
});

test("행과 열이 늘어도 그린 셀 수는 화면 크기를 따르고 선택은 같은 행에 남는다", async ({ page, server }) => {
  const cells = async (rows, columns) => {
    await make(page, server, local(rows, columns, 'paging: "all", height: 500, settings: false'));
    return page.locator("tbody td").count();
  };
  const small = await cells(1000, 40);
  const large = await cells(20_000, 200);
  expect(Math.abs(large - small)).toBeLessThan(small * 0.2);
  expect(large).toBeLessThan(500);

  const grid = new Grid(page);
  await grid.check("k3");
  await grid.row("k5").locator("td").nth(2).click();
  await page.evaluate(() => document.querySelector(".omgr-scroll").scrollTo(9000, 200_000));
  await expect(grid.row("k3")).toHaveCount(0);
  // 오른쪽 끝 열도 제목과 같은 자리에 있다.
  const matched = await page.evaluate(() => {
    const head = document.querySelector('th[data-column="c78"]').getBoundingClientRect();
    const cell = [...document.querySelectorAll("tbody.omgr-rows td")].find((item) => /c78$/.test(item.textContent)).getBoundingClientRect();
    return [Math.round(head.left - cell.left), Math.round(head.width - cell.width)];
  });
  expect(matched).toEqual([0, 0]);
  // 화면 밖의 현재 셀에서 이어서 움직인다.
  await page.keyboard.press("ArrowDown");
  await expect(grid.row("k6").locator("td").nth(2)).toBeFocused();
  await expect(grid.row("k3").getByRole("checkbox")).toBeChecked();
  await expect(grid.row("k4").getByRole("checkbox")).not.toBeChecked();
  expect(await page.evaluate(() => window.grid.getCells().current)).toEqual({ row: 5, column: 1 });
});

test("키로 끝까지 이동하고 받지 않은 행이 섞인 범위는 복사하거나 고르지 않는다", async ({ page, server, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const grid = await make(page, server, served(5000, 'paging: "all", height: 400'));
  await grid.row("k1").locator("td").nth(1).click();
  await page.keyboard.press("ControlOrMeta+End");
  await expect(grid.row("k5000").locator("td").nth(3)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Shift+Home");
  await page.keyboard.press("ControlOrMeta+c");
  await expect(grid.element.locator(".omgr-notice")).toContainText("불러오지 않은 행");
  await page.evaluate(() => window.grid.scrollToRow(0));
  await grid.check("k2");
  await page.evaluate(() => window.grid.scrollToRow(4000));
  await expect(grid.row("k4002")).toBeVisible();
  await page.keyboard.down("Shift");
  await grid.check("k4002");
  await page.keyboard.up("Shift");
  await expect(grid.element.locator(".omgr-notice")).toContainText("다시 골라");
  await expect(grid.row("k4002").getByRole("checkbox")).not.toBeChecked();
  await grid.element.locator("thead input[type=checkbox]").click();
  await expect(grid.element.locator(".omgr-selection")).toContainText("검색 결과 5,000건 선택");
});

test("구간 하나를 받지 못하면 그 자리에서 다시 시도한다", async ({ page, server }) => {
  const grid = await make(page, server, served(1000, 'paging: "all", height: 400'));
  await page.evaluate(() => {
    window.broken = true;
    const { push } = Array.prototype;
    window.asked.push = function record(request) {
      push.call(this, request);
      if (window.broken && request.page === 6) throw Object.assign(new Error("가상 오류"), { code: "SERVER_ERROR" });
    };
    window.grid.scrollToRow(520);
  });
  const retry = grid.element.locator(".omgr-placeholder button");
  await expect(retry.first()).toBeVisible();
  expect(await page.evaluate(() => window.failures)).toEqual(["SERVER_ERROR"]);
  await page.evaluate(() => { window.broken = false; });
  await retry.first().click();
  await expect(grid.row("k521")).toBeVisible();
  await expect(grid.element).toHaveAttribute("data-status", "ready");
});

test("양쪽 열과 위아래 행을 고정하고 움직여도 자리와 동작이 하나다", async ({ page, server }) => {
  const grid = await make(page, server, local(300, 12, `paging: "all", height: 400, rowClick: "none",
    columns: Array.from({ length: 12 }, (_, c) => ({ key: "c" + c, title: "C" + c, width: 120, pin: c === 1 || c === 3 ? "left" : c === 5 || c === 7 ? "right" : null, ...(c === 1 ? { cell: { kind: "actions", items: () => [{ label: "실행", run: () => { window.ran = (window.ran ?? 0) + 1; } }] } } : {}) })),
    pinnedRows: { top: ["k2"] }, summaryRows: [{ id: "sum", label: "합계", cells: ({ rows }) => ({ c5: rows.length }) }]`));
  expect((await lefts(grid)).slice(0, 2)).toEqual(["c1", "c3"]);
  expect((await lefts(grid)).slice(-2)).not.toContain("c0");
  await page.evaluate(() => document.querySelector(".omgr-scroll").scrollTo(300, 2000));
  await expect(grid.element).toHaveAttribute("data-edges", "left right top bottom");
  const boxes = await page.evaluate(() => {
    const area = document.querySelector(".omgr-scroll").getBoundingClientRect();
    const at = (selector) => { const box = document.querySelector(selector).getBoundingClientRect(); return [Math.round(box.left - area.left), Math.round(area.right - box.right), Math.round(box.top - area.top)]; };
    return { left: at('th[data-column="c3"]'), right: at('th[data-column="c5"]'), top: at(".omgr-rows-top tr") };
  });
  expect(boxes.left[0]).toBe(41 + 120);
  expect(boxes.top[2]).toBeGreaterThan(30);
  expect(boxes.top[2]).toBeLessThan(45);
  await expect(grid.element.locator(".omgr-summary-row")).toContainText("합계");
  await expect(grid.element.locator(".omgr-summary-row")).toContainText("300");
  // 위쪽 고정 행과 왼쪽 고정 열이 만나는 셀의 단추
  await grid.row("k2").locator(".omgr-cell-action").click();
  await page.getByRole("menuitem", { name: "실행" }).click();
  expect(await page.evaluate(() => window.ran)).toBe(1);
  const keys = await page.evaluate(() => [...document.querySelectorAll("tr[data-key]")].map((row) => row.dataset.key));
  expect(new Set(keys).size).toBe(keys.length);

  await page.evaluate(() => { window.grid.pinColumns(["c3"], "right"); window.grid.pinColumns(["c7", "c1"], null); });
  const order = await lefts(grid);
  expect(new Set(order).size).toBe(12);
  const { layout } = await grid.state();
  expect(layout.columns.pins).toEqual([{ key: "c3", side: "right" }, { key: "c5", side: "right" }]);
  await page.evaluate(() => { window.grid.unpinAll(); document.querySelector(".omgr-scroll").scrollTo(0, 0); });
  expect(await lefts(grid)).toEqual(Array.from({ length: 12 }, (_, c) => `c${c}`));
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll("tr[data-key]")].slice(0, 3).map((row) => row.dataset.key))).toEqual(["k1", "k2", "k3"]);
});

test("고정한 행은 한 번만 세고 검색에서 빠지면 함께 사라진다", async ({ page, server }) => {
  const grid = await make(page, server, `{
    rows: [10, 20, 30].map((value) => ({ key: "k" + value, name: "행" + value, value })),
    columns: [{ key: "name", title: "이름" }, { key: "value", title: "값", type: "number" }],
    pinnedRows: { top: ["k20"] },
    summaryRows: [{ id: "sum", label: "합계", cells: ({ rows }) => ({ value: rows.reduce((sum, row) => sum + row.value, 0) }) }],
    searchable: true }`);
  expect(await grid.keys()).toEqual(["k20", "k10", "k30"]);
  await expect(grid.element.locator(".omgr-count")).toHaveText("총 3건 중 1–3건");
  await expect(grid.element.locator(".omgr-summary-row")).toContainText("60");
  await grid.element.locator("thead input[type=checkbox]").click();
  await expect(grid.element.locator(".omgr-selection")).toContainText("3건 선택");
  await page.evaluate(() => window.grid.setCondition({ any: [{ key: "value", op: "lt", value: 20 }, { key: "value", op: "gt", value: 20 }] }));
  await expect(grid.element.locator(".omgr-count")).toHaveText("총 2건 중 1–2건");
  expect(await grid.keys()).toEqual(["k10", "k30"]);
  await expect(grid.element.locator(".omgr-summary-row")).toContainText("40");

  await make(page, server, local(60, 2, 'pageSize: 30, pageSizes: [30], pinnedRows: { top: ["k4"] }'));
  for (const [number, first, count] of [[1, "k4", 30], [2, "k4", 31], [1, "k4", 30]]) {
    await page.evaluate((number) => window.grid.setPage(number), number);
    await grid.settle();
    const keys = await grid.keys();
    expect([keys[0], keys.length, new Set(keys).size]).toEqual([first, count, count]);
    await expect(grid.element.locator(".omgr-count")).toContainText("총 60건");
  }
  await grid.check("k4");
  await page.evaluate(() => window.grid.setPage(2));
  await expect(grid.element.locator(".omgr-selection")).toContainText("1건 선택");
  await expect(grid.row("k4").getByRole("checkbox")).toBeChecked();
});

test("줄바꿈 설정이 달라도 행의 경계가 맞고 너비를 바꿔도 첫 행이 남는다", async ({ page, server }) => {
  const long = '"여러 줄로 이어지는 가상 메모 ".repeat(1 + (at % 4))';
  const options = (extra) => `{
    rows: Array.from({ length: 400 }, (_, at) => ({ key: "k" + (at + 1), a: ${long}, b: ${long}, c: "값", d: "값" })),
    columns: [{ key: "a", title: "A", width: 200, pin: "left", wrap: false }, { key: "b", title: "B", width: 200 }, { key: "c", title: "C", width: 500 }, { key: "d", title: "D", width: 500 }],
    paging: "all", height: 400, ${extra} }`;
  const grid = await make(page, server, options(""));
  await page.evaluate(() => window.grid.scrollToRow(200));
  await expect.poll(async () => (await shown(page))[0]).toBe("k201");
  await page.evaluate(() => { document.querySelector(".omgr-scroll").scrollLeft = 300; });
  const heights = await page.evaluate(() => [...document.querySelectorAll("tbody.omgr-rows tr")].map((row) => new Set([...row.cells].map((cell) => Math.round(cell.getBoundingClientRect().height))).size));
  expect(new Set(heights)).toEqual(new Set([1]));
  await page.evaluate(() => window.grid.setColumnWidth("b", 420));
  expect((await shown(page))[0]).toBe("k201");
  expect(await grid.row("k204").locator("td").nth(1).evaluate((cell) => [getComputedStyle(cell).whiteSpaceCollapse, cell.title.length > 20])).toEqual(["collapse", true]);

  await make(page, server, options('rowSizing: "fixed", density: 40'));
  const fixed = await page.evaluate(() => [...document.querySelectorAll("tbody.omgr-rows tr")].map((row) => row.getBoundingClientRect().height));
  expect(new Set(fixed)).toEqual(new Set([40]));
});

test("처음 몇 줄, 떨어진 열과 현재 셀을 기준으로 고정하고 필수 고정은 남는다", async ({ page, server }) => {
  const grid = await make(page, server, local(100, 8, `paging: "all", height: 600,
    columns: Array.from({ length: 8 }, (_, c) => ({ key: "c" + c, title: "C" + c, width: 120, pin: c === 6 ? { side: "right", required: true } : null })),
    pinnedRows: { required: ["k9"] }`));
  expect(await pinned(grid, "top")).toEqual(["k9"]);
  expect(await page.evaluate(() => window.grid.pinFirst({ columns: 2 }))).toBe(true);
  expect((await lefts(grid)).slice(0, 2)).toEqual(["c0", "c1"]);
  expect(await page.evaluate(() => window.grid.pinColumns(["c3", "c5"], "left"))).toBe(true);
  expect((await lefts(grid)).slice(0, 4)).toEqual(["c0", "c1", "c3", "c5"]);
  await page.evaluate(() => window.grid.unpinAll());
  expect((await grid.state()).layout).toMatchObject({ columns: { pins: [{ key: "c6", side: "right" }] }, pins: { top: ["k9"] } });

  // C4: 세 번째 열의 네 번째 행. 필수로 고정한 행이 맨 위에 있어 한 줄 아래에서 센다.
  await page.evaluate(() => window.grid.focusCell(3, 2));
  await grid.element.locator(".omgr-settings-open").click();
  await grid.element.getByRole("button", { name: "현재 셀까지 고정" }).click();
  expect((await lefts(grid)).slice(0, 2)).toEqual(["c0", "c1"]);
  expect(await pinned(grid, "top")).toEqual(["k9", "k1", "k2"]);
  await grid.element.getByRole("button", { name: "모두 해제" }).click();
  expect(await pinned(grid, "top")).toEqual(["k9"]);
  await expect(grid.row("k9").locator(".omgr-unpin")).toHaveCount(0);

  // 고른 행을 고정하고 머리글과 행의 단추로 푼다.
  await grid.element.locator(".omgr-settings-close").click();
  await grid.check("k3");
  await grid.check("k5");
  await grid.element.getByRole("button", { name: "선택한 2행 고정" }).click();
  expect(await pinned(grid, "top")).toEqual(["k9", "k3", "k5"]);
  await grid.row("k3").locator(".omgr-unpin").click();
  expect(await pinned(grid, "top")).toEqual(["k9", "k5"]);
});

test("모든 쪽에 고정하거나 있던 쪽에만 고정한다", async ({ page, server, demo }) => {
  for (const [scope, second] of [["all", ["ord-0003"]], ["page", []]]) {
    const grid = await make(page, server, `{ ...window.api, pinnedRows: { top: ["ord-0003"], scope: "${scope}" }, columns: [{ key: "code", title: "코드" }, { key: "category", title: "분류", type: "select", options: [{ value: "도서", label: "도서" }, { value: "문구", label: "문구" }] }], filters: [{ key: "category", label: "분류", options: [{ value: "문구", label: "문구" }] }],
      loadPage: (request, { signal }) => fetch("/api/orders/query", { method: "POST", headers: { "content-type": "application/json", "x-demo-user": "kim" }, body: JSON.stringify(request), signal }).then(async (response) => { if (!response.ok) throw await response.json(); return response.json(); }) }`);
    expect(await pinned(grid, "top")).toEqual(["ord-0003"]);
    await page.evaluate(() => window.grid.setPage(2));
    await expect.poll(async () => (await grid.state()).page).toBe(2);
    await grid.settle();
    expect(await pinned(grid, "top")).toEqual(second);
    await page.evaluate(() => window.grid.setFilter("category", "문구"));
    await grid.settle();
    expect(await pinned(grid, "top")).toEqual([]);
    await page.evaluate(() => { window.grid.resetQuery(); });
    await grid.settle();
    expect(await pinned(grid, "top")).toEqual(["ord-0003"]);
    await page.evaluate(() => window.grid.revokeAccess());
    await expect(page.locator("tr[data-key]")).toHaveCount(0);
    expect(await page.evaluate(() => window.grid.getState().layout.pins)).toBeUndefined();
  }
});

test("한도를 넘는 고정은 막고 좁아지면 잠시 풀었다가 되돌린다", async ({ page, server }) => {
  const grid = await make(page, server, local(100, 10, `height: "parent", paging: "all", settings: {},
    columns: Array.from({ length: 10 }, (_, c) => ({ key: "c" + c, title: "C" + c, width: 160, pin: c === 0 ? { side: "left", required: true } : c === 1 ? { side: "left", priority: 2 } : null }))`), { width: 1000, height: 600 });
  expect(await page.evaluate(() => [window.grid.pinColumns(["c2"], "left"), window.grid.pinColumns(["c3"], "right"), window.grid.pinColumns(["c4"], "left")])).toEqual([true, true, false]);
  await expect(grid.element.locator(".omgr-notice")).toContainText("더 고정하면");
  const all = (await grid.state()).layout.columns.pins;
  expect(all.map(({ key }) => key)).toEqual(["c0", "c1", "c2", "c3"]);

  await page.evaluate(() => { document.querySelector("#box").style.width = "620px"; });
  await expect(grid.element.locator(".omgr-pin-note")).toContainText("2개를 잠시 풀었습니다");
  expect((await grid.state()).layout.columns.pins).toEqual(all);
  expect((await lefts(grid)).slice(0, 2)).toEqual(["c0", "c1"]);
  // 필수 고정만으로도 모자라면 표 안쪽 바깥 영역에서 움직인다.
  await page.evaluate(() => { document.querySelector("#box").style.width = "300px"; });
  await expect(grid.element.locator(".omgr-body")).toHaveClass(/omgr-over/);
  await page.evaluate(() => { document.querySelector("#box").style.width = "1000px"; });
  await expect(grid.element.locator(".omgr-pin-note")).toBeHidden();
  await expect(grid.element.locator(".omgr-body")).not.toHaveClass(/omgr-over/);
  expect((await lefts(grid)).slice(0, 3)).toEqual(["c0", "c1", "c2"]);

  // 낮아지면 나중에 고정한 행부터 푼다.
  await page.evaluate(() => window.grid.pinRows(["k1", "k2", "k3", "k4"], "top"));
  expect(await pinned(grid, "top")).toEqual(["k1", "k2", "k3", "k4"]);
  await page.evaluate(() => { document.querySelector("#box").style.height = "330px"; });
  await expect.poll(async () => (await pinned(grid, "top")).length).toBeLessThan(4);
  expect((await pinned(grid, "top"))[0]).toBe("k1");
  await page.evaluate(() => { document.querySelector("#box").style.height = "600px"; });
  await expect.poll(() => pinned(grid, "top")).toEqual(["k1", "k2", "k3", "k4"]);
});

test("고정을 접었다 펼쳐도 순서가 남고 기기에는 행의 키를 남기지 않는다", async ({ page, server }) => {
  const options = local(100, 6, 'paging: "all", height: 500, storage: { user: "u", menu: "m" }');
  const grid = await make(page, server, options);
  await page.evaluate(() => { window.grid.pinColumns(["c2", "c1"], "left"); window.grid.pinRows(["k7", "k3"], "top"); });
  await grid.element.locator(".omgr-settings-open").click();
  await grid.element.getByLabel("고정 접기").check();
  expect(await pinned(grid, "top")).toEqual([]);
  expect((await lefts(grid))[0]).toBe("c0");
  await grid.element.getByRole("button", { name: "펼치기", exact: true }).click();
  expect(await pinned(grid, "top")).toEqual(["k7", "k3"]);
  expect((await lefts(grid)).slice(0, 2)).toEqual(["c1", "c2"]);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("k7");
  await make(page, server, options);
  expect((await lefts(grid)).slice(0, 2)).toEqual(["c1", "c2"]);
  expect(await pinned(grid, "top")).toEqual([]);
});

test("보던 자리로 돌아오고 다시 조회해도 자리가 남는다", async ({ page, server }) => {
  const grid = await make(page, server, served(5000, 'paging: "all", height: 400'));
  await page.evaluate(() => window.grid.scrollToRow(2500));
  await expect(grid.row("k2501")).toBeVisible();
  const state = await grid.state();
  await page.evaluate(() => window.grid.refresh());
  await expect(grid.row("k2501")).toBeVisible();
  expect((await shown(page))[0]).toBe("k2501");
  await make(page, server, served(5000, `paging: "all", height: 400, initialState: ${JSON.stringify(state)}`));
  await expect(grid.row("k2501")).toBeVisible();
  expect((await asked(page))[0]).toBe(26);
  expect((await shown(page))[0]).toBe("k2501");
});

test("긴 목록 예제에서 서버의 합계와 고정 열이 함께 보인다", async ({ page, server, demo, traffic }) => {
  await page.goto(`${server}/long.html?rows=2000`);
  const grid = new Grid(page, page.locator("#orders omgr-grid"));
  await grid.settle();
  await expect(grid.element.locator(".omgr-summary-row")).toContainText("13,115,000");
  await page.locator("#orders .omgr-scroll").evaluate((scroll) => { scroll.scrollTop = scroll.scrollHeight; });
  await expect(grid.row("ord-1250")).toBeVisible();
  expect(traffic.queries.map(({ page }) => page).toSorted((a, b) => a - b)).toEqual([1, 13]);
  await expect(page.locator("#records omgr-grid")).toHaveAttribute("data-status", "ready");
});

/** 구간마다 응답을 바꿀 수 있는 서버. `reply(request, result)`가 돌려준 것을 쓴다. */
const changing = (extra = "", total = 5000) => `(() => {
  const base = ${served(total, extra)};
  const { loadPage } = base;
  return { ...base, loadPage: async (request, context) => {
    const result = { ...await loadPage(request, context), summary: { sum: { b: "비밀 합계" } } };
    return window.reply ? window.reply(request, result) : result;
  } };
})()`;
/** 멀리 있는 구간을 차례로 지나가 처음 받은 구간을 버리게 한다. */
const wander = async (page, grid, from = 1) => {
  for (let block = from; block < from + 24; block += 1) {
    await page.evaluate((row) => window.grid.scrollToRow(row), block * 100 + 50);
    await expect(grid.row(`k${block * 100 + 51}`)).toBeVisible();
  }
};

test("구간 응답에서 권한이나 결과가 달라지면 앞서 받은 값을 바로 지우고 다시 조회한다", async ({ page, server }) => {
  const options = changing('paging: "all", height: 400, summaryRows: [{ id: "sum", label: "합계" }]');
  for (const change of ["columns", "resultId"]) {
    const grid = await make(page, server, options);
    await page.evaluate(() => window.grid.pinRows(["k2"], "top"));
    await expect(page.locator("omgr-grid")).toContainText("비밀 합계");
    await page.evaluate((change) => {
      window.hold = new Promise((resolve) => { window.release = resolve; });
      let reloads = 0;
      window.reply = async (request, result) => {
        reloads += 1;
        if (reloads > 1) await window.hold;
        return { ...result, summary: {}, ...(change === "columns" ? { columns: ["a"] } : { resultId: "달라진 결과" }) };
      };
      window.grid.scrollToRow(2000);
    }, change);
    await expect.poll(async () => (await asked(page)).length).toBeGreaterThan(2);
    await expect(grid.element).not.toContainText("비밀 합계");
    await expect(grid.element).not.toContainText("b2");
    await page.evaluate(() => window.release());
    await expect(grid.row("k2001")).toBeVisible();
    await expect(grid.row("k2001")).toContainText("a2001");
    if (change === "columns") await expect(grid.element).not.toContainText("b2001");
    expect(await page.evaluate(() => window.failures)).toEqual([]);
  }
});

test("화면에 구간이 많이 필요해도 같은 구간을 되풀이해 받지 않는다", async ({ page, server }) => {
  const grid = await make(page, server, served(1000, 'paging: "all", pageSize: 1, height: 1600'));
  await expect(grid.row("k30")).toContainText("a30");
  await expect(page.locator(".omgr-placeholder")).toHaveCount(0);
  await page.waitForTimeout(200);
  const pages = await asked(page);
  expect(new Set(pages).size).toBe(pages.length);
});

test("권한을 모두 잃으면 기기에 남긴 서식과 고정한 행의 키도 지운다", async ({ page, server }) => {
  const grid = await make(page, server, served(1000, 'paging: "all", height: 400, storage: { user: "u", menu: "m" }'));
  await page.evaluate(() => {
    window.grid.setFormats([{ id: "x", column: "b", when: { op: "contains", value: "비밀 조건" }, style: { tone: "danger" } }]);
    window.grid.pinRows(["k5"], "top");
  });
  await grid.settle();
  await page.evaluate(() => window.grid.revokeAccess());
  expect(await page.evaluate(() => JSON.stringify([window.grid.getFormats(), window.grid.getState(), Object.entries(localStorage)]))).not.toMatch(/비밀 조건|k5/);
  await page.evaluate(() => { window.asked.length = 0; window.grid.restoreAccess(); });
  await expect.poll(async () => (await asked(page)).length).toBeGreaterThan(0);
  expect(await page.evaluate(() => JSON.stringify(window.asked))).not.toContain("k5");
});

test("키가 겹친 행은 펼치지 않는다", async ({ page, server }) => {
  const grid = await make(page, server, `{ columns: [{ key: "a", title: "A" }], renderExpanded: ({ row }) => "펼친 내용 " + row.a,
    loadPage: async ({ page, pageSize }) => ({ rows: [{ key: "x", a: "하나" }, { key: "x", a: "둘" }], total: 2, page, pageSize, resultId: "r" }) }`, { status: "invalidKeys" });
  await page.evaluate(() => window.grid.toggleExpanded("x"));
  await expect(grid.element).not.toContainText("펼친 내용");
});

test("멀리 스크롤해 버린 행의 현재 셀은 행을 고정해도 그 행에 남는다", async ({ page, server }) => {
  const grid = await make(page, server, served(5000, 'paging: "all", height: 400'));
  await grid.row("k3").locator("td").nth(1).click();
  await wander(page, grid);
  await page.evaluate(() => window.grid.pinRows(["k2452"], "top"));
  expect(await pinned(grid, "top")).toEqual(["k2452"]);
  expect((await page.evaluate(() => window.grid.getCells())).current).toEqual({ row: 3, column: 0 });
});

test("고정 확인을 기다리는 사이 다시 조회하면 앞선 결과의 행을 고정하지 않는다", async ({ page, server }) => {
  const grid = await make(page, server, served(1000, 'paging: "all", height: 400'));
  await page.evaluate(() => { window.grid.on("beforeLayout", () => new Promise((resolve) => { window.allow = resolve; })); window.grid.pinFirst({ rows: 3 }); window.grid.setSearch("다른 검색"); });
  await expect.poll(async () => (await grid.state()).search).toBe("다른 검색");
  await grid.settle();
  await page.evaluate(() => window.allow(true));
  await page.waitForTimeout(50);
  expect(await pinned(grid, "top")).toEqual([]);
});

test("새로 검색한 뒤 늦게 온 앞선 구간은 오류로 알리지 않는다", async ({ page, server }) => {
  const grid = await make(page, server, `(() => { const base = ${served(5000, 'paging: "all", height: 400')}; const { loadPage } = base;
    return { ...base, loadPage: async (request, context) => { const result = await loadPage(request, context); if (request.page > 1) await new Promise((r) => setTimeout(r, 120)); if (request.search) await new Promise((r) => setTimeout(r, 250)); return result; } }; })()`);
  await page.evaluate(() => window.grid.scrollToRow(3000));
  await expect.poll(async () => (await asked(page)).length).toBeGreaterThan(1);
  await page.evaluate(() => window.grid.setSearch("새 검색"));
  await expect(grid.element.locator(".omgr-count")).toContainText("7");
  expect(await page.evaluate(() => window.failures)).toEqual([]);
});

test("접어 둔 채로 행을 고정하면 열 고정도 함께 펼쳐진다", async ({ page, server }) => {
  const grid = await make(page, server, local(100, 6, 'paging: "all", height: 500'));
  await page.evaluate(() => { window.grid.pinColumns(["c3"], "left"); window.grid.setPinsCollapsed(true); });
  expect((await lefts(grid))[0]).toBe("c0");
  await page.evaluate(() => window.grid.pinRows(["k3"], "top"));
  expect((await lefts(grid))[0]).toBe("c3");
  expect(await pinned(grid, "top")).toEqual(["k3"]);
});

test("Shift 선택의 시작 행을 버렸으면 한 행만 고르지 않고 알린다", async ({ page, server }) => {
  const grid = await make(page, server, served(5000, 'paging: "all", height: 400'));
  await grid.check("k1");
  await wander(page, grid);
  await page.keyboard.down("Shift");
  await grid.check("k2452");
  await page.keyboard.up("Shift");
  await expect(grid.element.locator(".omgr-notice")).toContainText("다시 골라");
  await expect(grid.row("k2452").getByRole("checkbox")).not.toBeChecked();
});

test("숨겼던 열을 다시 보이면 그 열의 서식도 보인다", async ({ page, server }) => {
  for (const paging of ["pages", "all"]) {
    const grid = await make(page, server, `{ ...${served(60, `paging: "${paging}", height: 400`)}, columns: [{ key: "a", title: "A" }, { key: "b", title: "B", hidden: true }],
      formats: [{ id: "x", column: "b", when: { op: "contains", value: "b" }, style: { tone: "danger" } }] }`);
    await page.evaluate(() => window.grid.setColumnHidden("b", false));
    const cell = grid.row("k2").locator("td").last();
    await expect(cell).toContainText("b2");
    expect(await cell.evaluate((node) => node.outerHTML)).toMatch(/danger|fmt/);
  }
});

test("머리글 체크박스로 전체 선택을 풀고, 1억 건에서도 끝으로 바로 간다", async ({ page, server }) => {
  const grid = await make(page, server, served(100_000_000, 'paging: "all", height: 400'));
  const head = grid.element.locator("thead input[type=checkbox]");
  await head.click();
  await expect(grid.row("k1").getByRole("checkbox")).toBeChecked();
  await expect(head).toBeEnabled();
  await head.click();
  await expect(grid.row("k1").getByRole("checkbox")).not.toBeChecked();
  await grid.row("k1").locator("td").nth(1).click();
  await page.evaluate(() => {
    let started = 0;
    addEventListener("keydown", (event) => { if (event.key === "ArrowDown") started = performance.now(); }, true);
    addEventListener("keydown", (event) => { if (event.key === "ArrowDown") window.spent = performance.now() - started; });
  });
  await page.keyboard.press("ControlOrMeta+ArrowDown");
  expect((await page.evaluate(() => window.grid.getCells())).current.row).toBe(99_999_999);
  expect(await page.evaluate(() => window.spent)).toBeLessThan(200);
});

test("고정한 행도 화면 낭독기에는 보이는 순서대로 센다", async ({ page, server }) => {
  await make(page, server, local(200, 3, 'paging: "all", height: 400'));
  await page.evaluate(() => window.grid.pinRows(["k80"], "top"));
  expect(await page.evaluate(() => [...document.querySelectorAll("tr[data-key]")].slice(0, 3).map((row) => [row.dataset.key, row.getAttribute("aria-rowindex")])))
    .toEqual([["k80", "2"], ["k1", "3"], ["k2", "4"]]);
});

test("숨겼던 고정 열을 다시 보여도 고정 개수의 한도를 지킨다", async ({ page, server }) => {
  const grid = await make(page, server, local(100, 6, 'paging: "all", height: 400, pinLimits: { columns: 1 }'), { width: 1000 });
  await page.evaluate(() => {
    window.grid.pinColumns(["c2"], "left");
    window.grid.setColumnHidden("c2", true);
    window.grid.pinColumns(["c3"], "left");
    window.grid.setColumnHidden("c2", false);
  });
  await expect(grid.element.locator(".omgr-pin-note")).toContainText("1개를 잠시 풀었습니다");
});

test("구간에서 권한이 줄면 다시 받기 전에 선택을 푼다", async ({ page, server }) => {
  const grid = await make(page, server, changing('paging: "all", height: 400', 5000));
  await page.evaluate(() => {
    window.hold = new Promise((resolve) => { window.release = resolve; });
    let count = 0;
    window.reply = async (request, result) => {
      count += 1;
      if (count > 1) await window.hold;
      return { ...result, permissions: { read: true, copy: false, export: false } };
    };
  });
  await grid.check("k2");
  await page.evaluate(() => window.grid.scrollToRow(2000));
  await expect.poll(async () => (await asked(page)).length).toBeGreaterThan(2);
  expect((await grid.state()).selection).toEqual({ all: false, keys: [] });
  await page.evaluate(() => window.release());
  await expect(grid.row("k2001")).toBeVisible();
});

test("이어 불러와도 아래에 고정한 셀의 초점과 복사는 같은 행을 가리킨다", async ({ page, server, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const grid = await make(page, server, served(1000, 'paging: "infinite", height: 400'));
  await page.evaluate(() => window.grid.pinRows(["k1"], "bottom"));
  await grid.row("k1").locator("td").nth(1).click();
  await top(page, 100_000);
  await expect(grid.row("k101")).toHaveCount(1);
  await grid.row("k1").locator("td").nth(1).focus();
  await page.keyboard.press("ControlOrMeta+c");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("a1");
});

test("뒤늦게 받은 구간에서 키가 겹치면 펼친 내용과 고정을 거둔다", async ({ page, server }) => {
  const grid = await make(page, server, changing('paging: "all", height: 400, renderExpanded: ({ row }) => "펼친 내용 " + row.a'));
  await page.evaluate(() => { window.grid.pinRows(["k2"], "top"); window.grid.toggleExpanded("k3"); });
  await expect(grid.element).toContainText("펼친 내용 a3");
  await page.evaluate(() => {
    window.reply = (request, result) => ({ ...result, rows: result.rows.map((row, at) => (at === 0 ? { ...row, key: null } : row)) });
    window.grid.scrollToRow(1000);
  });
  await expect(grid.element).toHaveAttribute("data-status", "invalidKeys");
  await page.evaluate(() => { window.grid.scrollToRow(0); window.grid.toggleExpanded("k4"); });
  await page.waitForTimeout(100);
  await expect(grid.element).not.toContainText("펼친 내용");
  expect(await pinned(grid, "top")).toEqual([]);
});

test("늘 어긋나는 구간이 있으면 몇 번 뒤에 멈추고, 읽을 수 없는 구간은 다시 시도하게 한다", async ({ page, server }) => {
  await make(page, server, `(() => { const base = ${served(1000, 'paging: "all", pageSize: 1, height: 1600')}; const { loadPage } = base;
    return { ...base, loadPage: async (request, context) => { const result = await loadPage(request, context);
      if (request.page === 3) await new Promise((r) => setTimeout(r, 30)); return request.page === 3 ? { ...result, resultId: "다름" } : result; } }; })()`, { status: "failed" });
  const count = (await asked(page)).length;
  await page.waitForTimeout(300);
  expect((await asked(page)).length).toBe(count);

  const other = await make(page, server, changing('paging: "all", height: 400'));
  await page.evaluate(() => { window.reply = (request, result) => ({ ...result, rows: null }); window.grid.scrollToRow(2000); });
  const retry = other.element.locator(".omgr-placeholder button").first();
  await expect(retry).toBeVisible();
  expect(await page.evaluate(() => window.failures)).toContain("RESPONSE_INVALID");
  await page.evaluate(() => { window.reply = null; });
  await retry.click();
  await expect(other.row("k2001")).toBeVisible();
});

test("새 조회를 기다리는 동안 허용한 행 고정은 버리고 열 고정은 받아들인다", async ({ page, server }) => {
  const grid = await make(page, server, served(1000, 'paging: "all", height: 400', { delay: 60 }));
  const ask = (run) => page.evaluate((run) => {
    window.off?.();
    window.off = window.grid.on("beforeLayout", () => new Promise((resolve) => { window.allow = resolve; }));
    if (run === "rows") window.grid.pinFirst({ rows: 3 }); else window.grid.pinColumns(["b"], "left");
    window.grid.refresh();
    window.allow(true);
  }, run);
  await ask("rows");
  await grid.settle();
  await page.waitForTimeout(100);
  expect(await pinned(grid, "top")).toEqual([]);
  await ask("columns");
  await expect.poll(async () => (await lefts(grid))[0]).toBe("b");
});

test("떨어진 범위를 함께 골라 복사할 칸이 너무 많으면 만들기 전에 알린다", async ({ page, server }) => {
  const grid = await make(page, server, local(9000, 60, 'paging: "all", height: 400'));
  await grid.row("k1").locator("td").nth(1).click();
  await page.keyboard.press("ControlOrMeta+Shift+ArrowDown");
  await page.evaluate(() => window.grid.scrollToRow(0));
  await grid.row("k1").locator("td").nth(2).click({ modifiers: ["ControlOrMeta"] });
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("ControlOrMeta+c");
  await expect(grid.element.locator(".omgr-notice")).toContainText("셀");
  await expect(grid.element.locator(".omgr-notice")).toBeVisible();
});

test("처음부터 정한 고정도 개수 한도를 지키고 위아래를 통틀어 나중 것부터 푼다", async ({ page, server }) => {
  let grid = await make(page, server, local(20, 3, 'pinLimits: { rows: 1 }, pinnedRows: { top: ["k3", "k5"] }'));
  expect(await pinned(grid, "top")).toEqual(["k3"]);
  await expect(grid.element.locator(".omgr-pin-note")).toContainText("1개를 잠시 풀었습니다");
  grid = await make(page, server, local(200, 3, 'paging: "all", height: "parent"'), { height: 600 });
  await page.evaluate(() => { window.grid.pinRows(["k1", "k2"], "bottom"); window.grid.pinRows(["k3", "k4"], "top"); document.querySelector("#box").style.height = "330px"; });
  await expect.poll(async () => (await pinned(grid, "top")).length).toBeLessThan(2);
  expect(await pinned(grid, "bottom")).toEqual(["k1", "k2"]);
});

test("이어 불러오는 목록에서도 정한 구간으로 바로 간다", async ({ page, server }) => {
  const grid = await make(page, server, served(10_000, 'paging: "infinite", height: 400'));
  await page.evaluate(() => window.grid.setPage(50));
  await expect(grid.row("k4901")).toBeVisible();
  expect((await shown(page))[0]).toBe("k4901");
  expect((await asked(page)).length).toBeLessThanOrEqual(4);
});
