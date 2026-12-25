// 인쇄 문서: 머리글과 바닥글, 합계, 묶음, 테마, 미리보기, 차트, 피벗과 여러 표
import { expect, test } from "./fixtures.mjs";

/** `source`는 `{ createGrid, rows, box }`를 받아 `window.grid` 등을 만드는 함수의 글자다. */
const open = (page, server, make, given = {}) => page.goto(`${server}/two.html`).then(() => page.evaluate(async ({ make, given }) => {
  const omgr = await import("omgr");
  document.body.replaceChildren();
  window.printed = [];
  window.omgr = omgr;
  window.box = (name = "box", width = 1000) => {
    const box = document.createElement("div");
    Object.assign(box, { id: name });
    box.style.width = `${width}px`;
    document.body.append(box);
    return box;
  };
  window.print = (made) => { window.printed.push(made); };
  window.rows = Array.from({ length: given.count ?? 90 }, (_, at) => ({ id: `k${at + 1}`, item: `품목 ${at + 1}`, region: ["서울", "부산", "대구"][at % 3], kind: ["가", "나"][at % 2], amount: (at + 1) * 10, cost: at + 1 }));
  window.columns = [{ key: "item", title: "품목", width: 180, pin: "left" }, { key: "region", title: "지역", width: 100 }, { key: "kind", title: "갈래", width: 80 }, { key: "amount", title: "금액", type: "number", width: 120 }];
  window.rolled = window.columns.map((column) => (column.key === "amount" ? { ...column, rollup: { kind: "sum" } } : column));
  window.settle = () => new Promise((resolve) => { requestAnimationFrame(() => setTimeout(resolve, 60)); });
  await new Function("given", `return (${make})(given)`)(given);
  await window.settle();
}, { make: String(make), given }));

/** 인쇄하고 마지막 문서를 쪽마다의 글자로 읽는다. */
async function printed(page, options = {}, call = "grid") {
  const result = await page.evaluate(async ({ options, call }) => {
    try {
      return await window[call].print(options);
    } catch (error) {
      return { code: error.code };
    }
  }, { options, call });
  return { result, ...(await read(page)) };
}

const read = (page) => page.evaluate(() => {
  const made = window.printed.at(-1);
  if (!made) return {};
  const parsed = new DOMParser().parseFromString(made.html, "text/html");
  const lines = (root) => [...root?.rows ?? []].map((row) => [...row.cells].map((cell) => cell.textContent));
  return {
    html: made.html, setup: made.setup, title: made.title,
    pages: [...parsed.querySelectorAll(".sheet")].map((sheet) => ({
      bands: [...sheet.querySelectorAll(".band")].map((band) => [...band.children].map((spot) => spot.querySelector("img") ? "그림" : spot.textContent)),
      titles: [...sheet.querySelectorAll("h1")].map((title) => title.textContent),
      tables: [...sheet.querySelectorAll("table")].map((table) => ({ band: table.dataset.band, head: lines(table.tHead), rows: lines(table.tBodies[0]), sums: lines(table.tFoot) })),
      figures: sheet.querySelectorAll(".figure").length, marks: sheet.querySelectorAll(".omgr-watermark").length,
    })),
  };
});

const pdfPages = async (page) => {
  const { html } = await read(page);
  const other = await page.context().newPage();
  await other.setContent(html);
  const text = (await other.pdf({ preferCSSPageSize: true })).toString("latin1");
  await other.close();
  return text.match(/\/Type \/Page\b(?!s)/g).length;
};
const number = (text) => Number(text.replace(/[^\d.-]/g, ""));

test("머리글과 바닥글의 여섯 자리에 항목을 놓고 출력자와 조건을 따라간다", async ({ page, server }) => {
  await open(page, server, async () => {
    window.grid = await window.omgr.createGrid(window.box(), {
      rows: window.rows, columns: window.columns, rowKey: "id", label: "가상 주문", watermark: { user: "가상 사용자", company: "가상 회사" },
      printing: {
        print: window.print, subtitle: "부제목입니다", logo: "/logo-없음.svg",
        header: { left: "{logo}", center: "{title} | {subtitle}", right: "{user} {date} {time}" },
        footer: { left: "{filters}", center: "{page} / {pages}", right: ({ count, company }) => `${company} ${count}건` },
      },
    });
  });
  const first = await printed(page);
  expect(first.pages.length).toBeGreaterThan(1);
  expect(await pdfPages(page)).toBe(first.result.pages);
  first.pages.forEach(({ bands: [header, footer] }, at) => {
    expect(header[0]).toBe("그림");
    expect(header[1]).toBe("가상 주문 | 부제목입니다");
    expect(header[2]).toMatch(/^가상 사용자 \d{4}.+\d/);
    expect(footer).toEqual(["", `${at + 1} / ${first.pages.length}`, "가상 회사 90건"]);
  });
  // 조건과 출력자를 바꾸면 따라간다.
  await page.evaluate(async () => {
    await window.grid.setOptions({ watermark: { user: "다른 사람", company: "가상 회사" } });
    window.grid.setSearch("부산");
  });
  await expect(page.locator(".omgr-count")).toContainText("30");
  const second = await printed(page);
  expect(second.pages[0].bands[0][2]).toContain("다른 사람");
  expect(second.pages[0].bands[1][0]).toContain("부산");
  expect(second.pages[0].bands[1][2]).toBe("가상 회사 30건");
  // 창이나 API에서 고른 자리만 바뀐다.
  const third = await printed(page, { footer: { left: "{count}개", center: null } });
  expect(third.pages[0].bands[1]).toEqual(["30개", "", "가상 회사 30건"]);
  expect((await printed(page, { header: null, footer: null })).pages[0].bands).toEqual([]);
});

test("쪽 소계와 전체 합계에 같은 행이 겹치지 않는다", async ({ page, server }) => {
  await open(page, server, async () => {
    window.grid = await window.omgr.createGrid(window.box(), {
      rows: window.rows.map((row, at) => (at === 20 ? { ...row, region: "긴 글 ".repeat(1400) } : row)), columns: window.columns, rowKey: "id", label: "가상 주문",
      aggregates: { columns: { amount: ["sum", "max"] } }, printing: { print: window.print, totals: { page: true } },
    });
  });
  const total = (90 * 91 / 2) * 10;
  const plain = await printed(page);
  expect(await pdfPages(page)).toBe(plain.result.pages);
  const sums = plain.pages.map(({ tables: [{ sums }] }) => sums);
  expect(sums.at(-1).map(([label]) => label)).toEqual([expect.stringMatching(/쪽 합계$/), expect.stringMatching(/쪽 최댓값$/), "전체 합계", "전체 최댓값"]);
  // 한 쪽보다 긴 행은 시작한 쪽에서만 센다.
  const each = sums.map((lines) => (lines.length > 0 && !lines[0][0].includes("전체") ? number(lines[0].at(-1)) : 0));
  expect(each.reduce((sum, value) => sum + value, 0)).toBe(total);
  expect(number(sums.at(-1).at(-2).at(-1))).toBe(total);
  // 옆으로 나눠도 묶음마다 합이 같다.
  const wide = await printed(page, { scale: 250 });
  const bands = wide.pages.flatMap(({ tables }) => tables).filter(({ head }) => head[0].includes("금액"));
  expect(bands.length).toBeGreaterThan(1);
  expect(bands.reduce((sum, { sums: lines }) => sum + (lines.length > 0 && !lines[0][0].startsWith("전체") ? number(lines[0].at(-1)) : 0), 0)).toBe(total);
  expect((await printed(page, { totals: { page: false, all: false } })).pages.at(-1).tables[0].sums).toEqual([]);
});

test("묶은 표는 제목과 소계를 함께 인쇄하고 묶음마다 새 쪽에서 시작한다", async ({ page, server }) => {
  await open(page, server, async () => {
    window.grid = await window.omgr.createGrid(window.box(), {
      rows: window.rows, columns: window.rolled, rowKey: "id", label: "가상 주문", group: { by: ["region", "kind"], subtotal: "bottom", expanded: true }, aggregates: { columns: { amount: ["sum"] } }, printing: { print: window.print },
    });
  });
  const all = await printed(page);
  const lines = all.pages.flatMap(({ tables: [{ rows }] }) => rows);
  const regions = lines.filter(([text]) => /^지역 /.test(text));
  expect(regions.map(([text]) => text.replace(/\s+/g, " "))).toEqual(["대구", "부산", "서울"].map((name) => expect.stringContaining(`${name} (30`)));
  const subtotal = (name) => number(lines.find(([text]) => text.startsWith(name) && !text.includes("("))?.at(-1) ?? "");
  const expected = (at) => Array.from({ length: 30 }, (_, step) => (at + step * 3 + 1) * 10).reduce((sum, value) => sum + value, 0);
  expect([subtotal("서울"), subtotal("부산"), subtotal("대구")]).toEqual([expected(0), expected(1), expected(2)]);
  // 제목 줄이 쪽의 마지막에 홀로 남지 않는다.
  for (const { tables: [{ rows }] } of all.pages) expect(rows.at(-1)[0]).not.toMatch(/^(지역|갈래) /);
  const split = await printed(page, { groupPages: true });
  expect(split.pages.filter(({ tables: [{ rows }] }) => /^지역 /.test(rows[0][0]))).toHaveLength(3);
  // 고른 행만 인쇄하면 소계도 그 행의 것이다.
  await page.evaluate(() => window.grid.selectRows?.(["k1", "k4"]));
  await page.evaluate(() => window.grid.collapseAll());
  await page.evaluate(() => window.settle());
  const folded = await printed(page, { folded: true, scope: "all" });
  expect(folded.pages).toHaveLength(1);
  expect(folded.pages[0].tables[0].rows.map((row) => number(row.at(-1)))).toEqual([expected(2), expected(1), expected(0)]);
});

test("화면의 테마와 상관없이 흰 바탕에 흑백이고 숨긴 열을 더해도 화면은 그대로다", async ({ page, server }) => {
  await open(page, server, async () => {
    window.grid = await window.omgr.createGrid(window.box(), {
      rows: window.rows.slice(0, 5), columns: [...window.columns, { key: "cost", title: "원가", type: "number", hidden: true }, { key: "kind2", title: "비밀", hidden: true, printable: false }], rowKey: "id", label: "가상 주문", theme: "omgr-dark",
      formats: [{ id: "big", column: "amount", when: { op: "gte", value: 40 }, style: { tone: "danger", bold: true } }],
      printing: { print: window.print, columns: ["amount", { key: "item", width: 300 }, "cost", "kind2"] },
    });
  });
  const shot = () => page.evaluate(() => [...document.querySelectorAll("omgr-grid th")].map((cell) => [cell.textContent, cell.getBoundingClientRect().width]));
  const before = await shot();
  const plain = await printed(page);
  expect(plain.pages[0].tables[0].head).toEqual([["금액", "품목", "원가"]]);
  const paint = async () => {
    const other = await page.context().newPage();
    await other.setContent((await read(page)).html);
    const found = await other.evaluate(() => {
      const style = (element) => getComputedStyle(element);
      const cells = [...document.querySelectorAll("tbody td")].filter((cell) => cell.textContent === "50" || cell.textContent === "￦50");
      const [cell] = cells;
      return { sheet: style(document.querySelector(".sheet")).backgroundColor, ink: style(cell).color, fill: style(cell).backgroundColor, weight: style(cell).fontWeight, side: style(cell).borderLeftWidth, size: style(cell).fontSize, head: style(document.querySelector("th")).backgroundColor };
    });
    await other.close();
    return found;
  };
  expect(await paint()).toMatchObject({ sheet: "rgb(255, 255, 255)", ink: "rgb(0, 0, 0)", fill: "rgba(0, 0, 0, 0)", side: "1px" });
  await printed(page, { theme: { formats: true } });
  expect(await paint()).toMatchObject({ ink: "rgb(0, 0, 0)", fill: "rgba(0, 0, 0, 0)", weight: "700" });
  await printed(page, { scale: 100, theme: { formats: true, color: true, borders: "rows", size: 20, background: false } });
  expect(await paint()).toMatchObject({ fill: "rgb(253, 226, 225)", side: "0px", size: "20px", head: "rgba(0, 0, 0, 0)" });
  expect(await shot()).toEqual(before);
});

test("미리보기에서 쪽을 옮기고 설정을 바꾸면 다시 나눈다", async ({ page, server }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await open(page, server, async () => {
    window.grid = await window.omgr.createGrid(window.box(), { rows: window.rows, columns: window.columns, rowKey: "id", label: "가상 주문", printing: { print: window.print } });
    await window.settle();
    window.grid.openPrint();
  });
  const dialog = page.getByRole("dialog", { name: "인쇄" });
  await dialog.getByRole("button", { name: "미리보기", exact: true }).click();
  const place = dialog.locator(".omgr-print-place");
  const status = dialog.locator(".omgr-print-number");
  await expect(status).toHaveText(/^1 \/ \d쪽$/);
  const pages = Number(/\/ (\d+)/.exec(await status.textContent())[1]);
  expect(pages).toBeGreaterThan(1);
  await expect(dialog.getByRole("status")).toContainText(`90건 · ${pages}쪽`);
  await dialog.getByRole("button", { name: "다음 쪽" }).click();
  await expect(status).toHaveText(`2 / ${pages}쪽`);
  // 보는 크기를 바꿔도 분량은 그대로다.
  await dialog.getByLabel("보는 크기").selectOption("1.5");
  await expect(status).toContainText(`/ ${pages}쪽`);
  const wide = (await place.boundingBox()).width;
  expect(Math.round(wide)).toBe(Math.round((210 * 96 / 25.4) * 1.5));
  await dialog.getByLabel("보는 크기").selectOption("fit");
  // 방향과 배율은 쪽을 다시 나눈다.
  await dialog.getByLabel("방향").selectOption("landscape");
  await expect(status).not.toContainText(`/ ${pages}쪽`);
  const turned = await place.boundingBox();
  expect(turned.width).toBeGreaterThan(300);
  await dialog.locator(".omgr-print-scale select").selectOption("page");
  await expect(status).toHaveText("1 / 1쪽");
  await dialog.locator(".omgr-print-scale select").selectOption("width");
  await expect(status).not.toHaveText("1 / 1쪽");
  const shown = Number(/\/ (\d+)/.exec(await status.textContent())[1]);
  await dialog.getByRole("button", { name: "인쇄", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect((await read(page)).pages).toHaveLength(shown);
  await expect(page.locator("iframe")).toHaveCount(0);
});

test("미리보기를 보는 사이 열의 권한을 잃으면 그 미리보기로 인쇄할 수 없다", async ({ page, server }) => {
  await open(page, server, async () => {
    window.allowed = ["item", "region", "kind", "amount"];
    const only = (row) => Object.fromEntries(["id", ...window.allowed].map((key) => [key, row[key]]));
    window.grid = await window.omgr.createGrid(window.box(), {
      columns: window.rolled, rowKey: "id", label: "가상 주문", pageSize: 30, group: { by: ["region"], subtotal: "both", expanded: 1 }, aggregates: { columns: { amount: ["sum"] } },
      // 묶은 줄은 흉내만 낸다. 인쇄할 행은 따로 받아 브라우저에서 다시 묶는다.
      loadPage: async ({ requestId, page: at, pageSize }) => ({ requestId, page: at, pageSize, resultId: "r1", total: 90, rows: window.rows.slice(0, 30).map(only), nodes: window.rows.slice(0, 30).map(() => ({ parent: null, depth: 0, children: 0, position: 1, siblings: 1 })), columns: window.allowed }),
      printing: { print: window.print, loadRows: async () => window.rows.map(only) },
    });
    await window.settle();
    window.grid.openPrint();
  });
  const dialog = page.getByRole("dialog", { name: "인쇄" });
  await dialog.getByRole("button", { name: "미리보기", exact: true }).click();
  await expect(dialog.locator(".omgr-print-number")).toHaveText(/쪽$/);
  await expect(dialog.frameLocator("iframe").locator("tr.heading")).toHaveCount(3);
  await expect(dialog.frameLocator("iframe").locator("tfoot").last()).toContainText("40950");
  await page.evaluate(() => {
    window.allowed = ["item", "region", "kind"];
    window.grid.refresh();
  });
  await expect(dialog.locator("iframe")).toHaveCount(0);
  await expect(dialog.getByRole("status")).toContainText("바뀌었습니다");
  expect(await page.evaluate(() => window.printed.length)).toBe(0);
  const after = await printed(page);
  expect(after.result.count).toBe(90);
  expect(["금액", "40950", "13350"].filter((text) => after.html.includes(text))).toEqual([]);
  expect(after.pages.flatMap(({ tables: [{ sums }] }) => sums)).toEqual([]);
});

test("세 표를 순서대로 한 문서에 넣고 정한 표만 새 쪽에서 시작한다", async ({ page, server }) => {
  await open(page, server, async () => {
    for (const [at, name] of ["첫 표", "둘째 표", "셋째 표"].entries()) {
      window[`grid${at}`] = await window.omgr.createGrid(window.box(`box${at}`), { rows: window.rows.slice(at * 5, at * 5 + 5), columns: window.columns, rowKey: "id", label: name, watermark: at === 1 ? { print: { text: "가상", required: true } } : null, printing: { print: window.print } });
    }
  });
  const together = (order, second = {}) => page.evaluate(async ({ order, second }) => {
    window.last = await window.omgr.printGrids(order.map((at, place) => (place === 1 ? { grid: window[`grid${at}`], ...second } : window[`grid${at}`])), { title: "묶은 문서" });
    return window.last;
  }, { order, second });
  expect(await together([0, 1, 2])).toEqual({ count: 15, pages: 1, excluded: 0 });
  expect((await read(page)).pages[0].titles).toEqual(["첫 표", "둘째 표", "셋째 표"]);
  // 워터마크가 필수인 표가 들면 문서 전체에 넣는다.
  expect((await read(page)).pages[0].marks).toBe(1);
  expect(await together([2, 0, 1], { newPage: true })).toEqual({ count: 15, pages: 2, excluded: 0 });
  const { pages, title } = await read(page);
  expect(title).toBe("묶은 문서");
  expect(pages.map(({ titles }) => titles)).toEqual([["셋째 표"], ["첫 표", "둘째 표"]]);
  expect(await pdfPages(page)).toBe(2);
  // 한 표라도 인쇄할 수 없으면 문서를 만들지 않는다.
  await page.evaluate(() => window.grid2.setPermissions({ print: false }));
  expect(await page.evaluate(() => window.omgr.printGrids([window.grid0, window.grid2]).catch((error) => error.code))).toBe("PRINT_DENIED");
  // 표마다 따로 인쇄하는 길도 그대로다.
  expect((await printed(page, {}, "grid0")).result).toMatchObject({ count: 5, pages: 1 });
});

test("필수 워터마크의 그림을 받지 못하면 인쇄하지 않고 아니면 글자만 넣는다", async ({ page, server }) => {
  await open(page, server, async () => {
    window.grid = await window.omgr.createGrid(window.box(), { rows: window.rows.slice(0, 3), columns: window.columns, rowKey: "id", label: "가상 주문", watermark: { user: "가상 사용자", print: { text: "{user} · {date}", image: "/없는-그림.png", required: true } }, printing: { print: window.print } });
  });
  expect((await printed(page)).result).toEqual({ code: "PRINT_WATERMARK" });
  await expect(page.locator("iframe")).toHaveCount(0);
  await page.evaluate(() => window.grid.setOptions({ watermark: { user: "가상 사용자", print: { text: "{user} 전용", image: "/없는-그림.png" } } }));
  const { html, pages } = await printed(page);
  expect(pages[0].marks).toBe(1);
  expect(html).toContain("가상 사용자 전용");
});

test("화면과 인쇄물의 워터마크는 따로 정하고 하나를 꺼도 다른 것은 그대로다", async ({ page, server }) => {
  await open(page, server, async () => {
    window.grid = await window.omgr.createGrid(window.box(), { rows: window.rows, columns: window.columns, rowKey: "id", label: "가상 주문", watermark: { user: "가상 사용자", userId: "u-7", screen: "{userId} {date}", print: "{user}" }, printing: { print: window.print } });
  });
  const screen = page.locator("omgr-grid .omgr-body > .omgr-watermark");
  await expect(screen).toContainText("u-7");
  // 워터마크 아래의 셀을 누를 수 있다.
  await page.locator('tbody tr[data-key="k2"] .omgr-check input').click();
  await expect(page.locator('tbody tr[data-key="k2"]')).toHaveClass(/omgr-selected/);
  expect((await printed(page, { scope: "page" })).pages[0].marks).toBe(1);
  await page.evaluate(() => window.grid.setOptions({ watermark: { user: "가상 사용자", print: "{user}" } }));
  await expect(screen).toHaveCount(0);
  expect((await printed(page, { scope: "page" })).pages[0].marks).toBe(1);
});

test("차트와 피벗을 인쇄하고 차트의 자료가 바뀐 미리보기는 치운다", async ({ page, server }) => {
  await open(page, server, async () => {
    const [{ createChart }, engine] = await Promise.all([import("/dist/charts.js"), import("/frameworks/echarts.js")]);
    window.grid = await window.omgr.createGrid(window.box(), { rows: window.rows, columns: window.columns, rowKey: "id", label: "가상 주문", height: 700, printing: { print: window.print } });
    window.chart = createChart(window.grid, { engine, x: "region", values: ["amount"], open: true });
    window.pivot = await window.omgr.createPivot(window.box("other"), { rows: window.rows, rowKey: "id", fields: window.columns.map(({ pin, width, ...column }) => column), label: "가상 피벗", pivot: { rows: ["region", "kind"], values: [{ key: "amount", kind: "sum" }] }, printing: { print: window.print } });
  });
  await expect(page.locator(".omgr-chart-canvas").first()).toContainText("서울");
  const both = await printed(page, { scope: "page" });
  // 차트가 첫 쪽의 자리를 차지해 행은 다음 쪽으로 이어진다.
  expect(both.pages.map(({ figures }) => figures)).toEqual([1, 0]);
  expect(both.pages.flatMap(({ tables }) => tables.flatMap(({ rows }) => rows))).toHaveLength(30);
  const alone = await printed(page, { content: "chart" });
  expect(alone.result).toMatchObject({ count: 0, pages: 1 });
  expect([alone.pages[0].figures, alone.pages[0].tables.length]).toEqual([1, 0]);
  expect((await printed(page, { content: "table" })).pages[0].figures).toBe(0);
  // 미리보기를 연 채로 차트를 바꾸면 그 미리보기로 인쇄할 수 없다.
  await page.evaluate(() => window.grid.openPrint());
  const dialog = page.getByRole("dialog", { name: "인쇄" });
  await dialog.getByRole("button", { name: "미리보기", exact: true }).click();
  await expect(dialog.locator(".omgr-print-number")).toHaveText(/쪽$/);
  await page.evaluate(() => window.chart.update({ values: [{ key: "amount", kind: "max" }] }));
  await expect(page.locator(".omgr-chart-title").first()).toContainText("최대");
  await dialog.getByRole("button", { name: "인쇄", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("바뀌었습니다");
  await page.keyboard.press("Escape");
  // 피벗: 화면의 묶은 머리글, 단계와 합계를 그대로 인쇄한다.
  await page.locator("omgr-pivot").getByRole("button", { name: "인쇄", exact: true }).click();
  await dialog.getByRole("button", { name: "인쇄", exact: true }).click();
  await expect(dialog).toBeHidden();
  const { pages: [{ tables: [table] }] } = await read(page);
  expect(table.rows).toHaveLength(10);
  expect([table.rows[0][0], table.rows.at(-1)[0], number(table.rows.at(-1).at(-1))]).toEqual(["대구", "합계", 40950]);
});

test("필수 워터마크가 빈 글자가 되면 막고, 여러 표를 묶으면 표마다의 것을 모두 넣는다", async ({ page, server }) => {
  await open(page, server, async () => {
    for (const [at, mark] of [{ user: "", print: { text: "{user}", required: true } }, { user: "김가상", print: { text: "{user} 전용", required: true } }, { user: "이가상", print: { text: "{user} 전용", required: true } }].entries()) {
      window[`grid${at}`] = await window.omgr.createGrid(window.box(`box${at}`), { rows: window.rows.slice(0, 3), columns: window.columns, rowKey: "id", label: `표 ${at}`, watermark: mark, printing: { print: window.print } });
    }
  });
  expect((await printed(page, {}, "grid0")).result).toEqual({ code: "PRINT_WATERMARK" });
  const together = (newPage) => page.evaluate((newPage) => window.omgr.printGrids([window.grid1, { grid: window.grid2, newPage }]), newPage);
  await together(false);
  const one = await read(page);
  expect(one.pages.map(({ marks }) => marks)).toEqual([2]);
  expect(["김가상 전용", "이가상 전용"].every((text) => one.html.includes(text))).toBe(true);
  await together(true);
  expect((await read(page)).pages.map(({ marks }) => marks)).toEqual([1, 1]);
});

test("방향을 바꾸고 바로 인쇄해도 바꾼 방향으로 나온다", async ({ page, server }) => {
  await open(page, server, async () => {
    window.grid = await window.omgr.createGrid(window.box(), { rows: window.rows, columns: window.columns, rowKey: "id", label: "가상 주문", printing: { print: window.print } });
    await window.settle();
    window.grid.openPrint();
  });
  const dialog = page.getByRole("dialog", { name: "인쇄" });
  await dialog.getByRole("button", { name: "미리보기", exact: true }).click();
  await expect(dialog.locator(".omgr-print-number")).toHaveText(/쪽$/);
  await dialog.getByLabel("방향").selectOption("landscape");
  await dialog.getByRole("button", { name: "인쇄", exact: true }).click();
  await expect(dialog).toBeHidden();
  const { html } = await read(page);
  expect(html).toContain("size: 297mm 210mm");
});

test("쪽의 합계가 전체보다 길어 줄이 늘어도 바닥글과 겹치지 않는다", async ({ page, server }) => {
  await open(page, server, async () => {
    const rows = Array.from({ length: 80 }, (_, at) => ({ id: `k${at}`, item: `품목 ${at}`, amount: at < 40 ? 123456789012 : -123456789012 }));
    window.grid = await window.omgr.createGrid(window.box(), {
      rows, rowKey: "id", label: "가상", columns: [{ key: "item", title: "품목", width: 700 }, { key: "amount", title: "금", type: "number", width: 60 }],
      aggregates: { columns: { amount: ["sum"] } }, printing: { totals: { page: true } },
    });
    await window.settle();
    window.grid.openPrint();
  });
  const dialog = page.getByRole("dialog", { name: "인쇄" });
  await dialog.getByRole("button", { name: "미리보기", exact: true }).click();
  await expect(dialog.locator(".omgr-print-number")).toHaveText(/쪽$/);
  const over = await dialog.locator("iframe").evaluate((frame) => [...frame.contentDocument.querySelectorAll(".sheet")].map((sheet) => {
    const footer = [...sheet.querySelectorAll(".band")].at(-1);
    return sheet.querySelector("main .part").getBoundingClientRect().bottom - footer.getBoundingClientRect().top;
  }));
  expect(over.length).toBeGreaterThan(1);
  for (const gap of over) expect(gap).toBeLessThanOrEqual(1);
});

test("서버가 고른 행을 일부만 주면 인쇄하지 않는다", async ({ page, server }) => {
  await open(page, server, async () => {
    window.grid = await window.omgr.createGrid(window.box(), {
      columns: window.columns, rowKey: "id", label: "가상", pageSize: 30,
      loadPage: async ({ requestId, page: at, pageSize }) => ({ requestId, page: at, pageSize, resultId: "r1", total: 90, rows: window.rows.slice(0, 30) }),
      printing: { print: window.print, loadRows: async ({ keys }) => window.rows.filter(({ id }) => id !== "k2" && (!keys || keys.includes(id))) },
    });
    await window.settle();
  });
  for (const key of ["k1", "k2"]) await page.locator(`tbody tr[data-key="${key}"] .omgr-check input`).click();
  expect((await printed(page, { scope: "selected" })).result).toEqual({ code: "PRINT_SCOPE_CHANGED" });
});

test("인쇄를 막은 셀의 값은 묶음의 제목에도 나오지 않는다", async ({ page, server }) => {
  await open(page, server, async () => {
    const access = { k2: { cells: { region: ["print"] } }, k5: { cells: { region: ["print"] } } };
    window.grid = await window.omgr.createGrid(window.box(), {
      columns: window.columns, rowKey: "id", label: "가상", pageSize: 30, group: { by: ["region"] },
      loadPage: async ({ requestId, page: at, pageSize }) => ({ requestId, page: at, pageSize, resultId: "r1", total: 6, rows: window.rows.slice(0, 6), nodes: window.rows.slice(0, 6).map(() => ({ parent: null, depth: 0, children: 0, position: 1, siblings: 1 })) }),
      printing: { print: window.print, loadRows: async () => ({ rows: window.rows.slice(0, 6), access }) },
    });
  });
  const { html, result } = await printed(page);
  expect(result.count).toBe(6);
  expect(html).toContain("서울");
  expect(html).not.toContain("부산");
});
