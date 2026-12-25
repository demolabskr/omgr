import { readFile } from "node:fs/promises";
import { expect, Grid, test } from "./fixtures.mjs";

/** 플러그인 예제를 연다. */
async function open(page, server) {
  await page.goto(`${server}/plugins.html`);
  await page.locator("html[data-ready]").waitFor();
  const grid = new Grid(page, page.locator("#grid omgr-grid"));
  await grid.settle();
  return grid;
}

/** 페이지 안에서 표를 만든다. `make`는 `{ createGrid, definePlugin, … }`를 받아 옵션을 돌려준다. */
async function make(page, server, make) {
  await page.goto(`${server}/plugins.html`);
  await page.locator("html[data-ready]").waitFor();
  const failure = await page.evaluate(async (source) => {
    const omgr = await import("omgr");
    window.omgr = omgr;
    window.grid.destroy();
    window.log = [];
    try {
      window.grid = await omgr.createGrid(document.querySelector("#grid"), { rowKey: "id", ...new Function("omgr", `return (${source})(omgr)`)(omgr) });
      window.grid.on("error", ({ code, plugin }) => window.log.push([code, plugin ?? null]));
      return null;
    } catch (error) {
      return { code: error.code, path: error.path };
    }
  }, String(make));
  return { failure, grid: new Grid(page, page.locator("#grid omgr-grid")) };
}

const texts = (grid, column) => grid.element.locator(`tr[data-key] > td:nth-child(${column + 1})`).allTextContents();

test("플러그인의 셀, 필터, 정렬과 명령을 쓰고 끄면 기본 동작으로 돌아온다", async ({ page, server, traffic }) => {
  const grid = await open(page, server);
  await expect(grid.element.getByRole("img", { name: "5점 가운데 2점" }).first()).toBeVisible();
  await grid.element.evaluate((element) => element.setSort("size", "asc"));
  expect(new Set(await texts(grid, 3))).toEqual(new Set(["소", "중"]));
  await grid.element.getByRole("combobox", { name: "평가" }).selectOption("3");
  expect((await grid.state()).filters).toEqual({ "sample.stars/good": "3" });
  await expect(grid.element).toContainText("총 8건");
  await grid.element.getByRole("button", { name: "최고점 보기" }).click();
  await expect(grid.element).toContainText("총 0건");
  await grid.element.evaluate((element) => element.setFilter("sample.stars/good", null));

  // 기댄 플러그인이 있으면 끄지 않고 알린다.
  await page.getByRole("checkbox", { name: "별점" }).click();
  await expect(page.locator("#message")).toContainText("최고점 단추이(가) 쓰고 있어 끄지 못했습니다.");
  await page.getByRole("checkbox", { name: "최고점 단추" }).click();
  await expect(grid.element.getByRole("button", { name: "최고점 보기" })).toHaveCount(0);
  await page.getByRole("checkbox", { name: "별점" }).click();
  await expect(page.locator("#message")).toContainText("별점: 껐습니다.");
  await expect(grid.element.getByRole("combobox", { name: "평가" })).toHaveCount(0);
  await expect(grid.element.getByRole("img")).toHaveCount(0);
  // 정렬은 남아 있고 다른 플러그인의 순서로 정렬한다.
  expect(new Set(await texts(grid, 3))).toEqual(new Set(["소", "중"]));
  await page.getByRole("checkbox", { name: "크기 순서와 품번 규칙" }).click();
  await expect(page.locator("#message")).toContainText("껐습니다");
  // 글자 순서로 돌아온다: 대, 소, 중, 특대
  await expect.poll(async () => [...new Set(await texts(grid, 3))]).toEqual(["대", "소"]);
});

test("검증 플러그인이 꺼져 있으면 저장하지 않는다", async ({ page, server, traffic }) => {
  const { grid } = await make(page, server, ({ definePlugin }) => ({
    rows: [{ id: "a", code: "B100" }],
    plugins: [definePlugin({ id: "x.rules", version: "1.0.0", setup: () => ({ functions: { code: (value) => (value.startsWith("B") ? null : "B로 시작합니다.") } }) })],
    columns: [{ key: "code", title: "품번", editable: true, rules: { validate: "x.rules/code" } }],
    editing: { when: "manual", save: async ({ changes }) => { window.log.push("저장"); return { results: changes.map(({ key }) => ({ key, status: "saved" })) }; } },
  }));
  const save = async (value) => {
    await page.evaluate((given) => window.grid.setCells([{ key: "a", column: "code", value: given }]), value);
    return page.evaluate(async () => [await window.grid.saveChanges(), window.grid.getChanges()[0]?.errors[0]?.message ?? null]);
  };
  expect(await save("A1")).toEqual([false, "B로 시작합니다."]);
  await page.evaluate(() => window.grid.disablePlugin("x.rules"));
  await grid.settle();
  // 입력은 남아 있고, 확인하지 못한 값은 보내지 않는다.
  expect(await save("B2")).toEqual([false, "지금은 이 값을 확인할 수 없어 저장하지 않습니다."]);
  expect(await page.evaluate(() => window.log)).toEqual([]);
  await page.evaluate(() => window.grid.enablePlugin("x.rules"));
  expect(await save("B3")).toEqual([true, null]);
  expect(await page.evaluate(() => window.log)).toEqual(["저장"]);
});

test("겹치거나 맞지 않는 플러그인은 하나도 시작하지 않고, 하나가 실패하면 나머지로 연다", async ({ page, server }) => {
  const columns = "columns: [{ key: 'id', title: '키' }], rows: [{ id: 'a' }]";
  const bad = await make(page, server, `({ definePlugin }) => ({ ${columns}, plugins: [
    definePlugin({ id: "one", version: "1.0.0", setup: () => { window.log.push("시작"); return {}; } }),
    definePlugin({ id: "two", version: "1.0.0", omgr: "^9.0.0", setup: () => ({}) }),
  ] })`);
  expect(bad.failure).toEqual({ code: "PLUGIN_VERSION", path: "two: omgr ^9.0.0" });
  expect(await page.evaluate(() => window.log)).toEqual([]);
  const { failure, grid } = await make(page, server, `({ definePlugin }) => ({ ${columns.replace("'키' }", "'키', cell: 'two/mark' }")}, plugins: [
    definePlugin({ id: "one", version: "1.0.0", setup: async () => ({ commands: { hi: { label: "인사", run() {} } }, toolbar: ["hi"] }) }),
    definePlugin({ id: "two", version: "1.0.0", setup: () => { throw new Error("비밀 값"); } }),
  ] })`);
  expect(failure).toBeNull();
  await grid.settle();
  await expect(grid.element.getByRole("button", { name: "인사" })).toBeVisible();
  await expect(grid.row("a")).toContainText("a");
  await expect.poll(() => page.evaluate(() => window.log)).toEqual([["PLUGIN_FAILED", "two"]]);
  expect(await page.evaluate(() => window.grid.getPlugins().map(({ id, status, uses }) => [id, status, uses]))).toEqual([["one", "active", []], ["two", "failed", ["columns[0].cell"]]]);
});

test("셀을 그리다 던진 플러그인은 그 셀만 글자로 보이고 다른 표는 그대로다", async ({ page, server }) => {
  const { grid } = await make(page, server, ({ definePlugin }) => ({
    rows: [{ id: "a", n: 1 }, { id: "b", n: 2 }],
    plugins: [definePlugin({ id: "p", version: "1.0.0", setup: () => ({ cells: { boom: { mount(element, { value }) { if (value === 1) throw new Error("깨짐"); element.textContent = `<${value}>`; } } } }) })],
    columns: [{ key: "n", title: "수", type: "number", cell: "p/boom" }],
  }));
  await grid.settle();
  await expect(grid.row("a")).toContainText("1");
  await expect(grid.row("b")).toContainText("<2>");
  await expect.poll(() => page.evaluate(() => window.log.length)).toBeGreaterThan(0);
});

test("자료를 공급하는 플러그인은 끄지 않고, 지운 플러그인은 구독과 신호를 거둔다", async ({ page, server, traffic }) => {
  const { grid } = await make(page, server, ({ definePlugin }) => ({
    loadRows: "data/rows", columns: [{ key: "id", title: "키" }],
    plugins: [
      definePlugin({ id: "data", version: "1.0.0", setup: () => ({ functions: { rows: async () => [{ id: "a" }, { id: "b" }] } }) }),
      definePlugin({ id: "watch", version: "1.0.0", setup: ({ on, signal }) => { on("select", () => window.log.push("고름")); signal.addEventListener("abort", () => window.log.push("끊김")); return { dispose: () => window.log.push("치움") }; } }),
    ],
  }));
  await grid.settle();
  expect(await page.evaluate(() => window.grid.disablePlugin("data").catch(({ code, path }) => [code, path]))).toEqual(["PLUGIN_IN_USE", "data: loadRows"]);
  await grid.check("a");
  expect(await page.evaluate(async () => [await window.grid.removePlugin("watch"), window.grid.getPlugins().map(({ id }) => id)])).toEqual([true, ["data"]]);
  await grid.settle();
  await grid.check("b");
  expect(await page.evaluate(() => window.log)).toEqual(["고름", "끊김", "치움"]);
  expect((await grid.state()).selection.keys).toEqual(["a", "b"]);
});

test("플러그인의 편집기, 테마와 메뉴를 쓴다", async ({ page, server, traffic }) => {
  const { grid } = await make(page, server, ({ definePlugin }) => ({
    rows: [{ id: "a", n: 1 }], theme: "p/night",
    plugins: [definePlugin({ id: "p", version: "1.0.0", setup: () => ({
      themes: { night: { extends: "omgr-dark", variables: { "--omgr-accent": "#ff8800" } } },
      commands: { ping: { label: "신호", run: ({ key }) => { window.log.push(key); } } }, menu: ["ping"],
      editors: { step: { open({ value, element, options }) { const input = document.createElement("input"); input.value = value + options.by; element.append(input); return { value: () => Number(input.value), focus: () => input.focus() }; } } },
    }) })],
    columns: [{ key: "n", title: "수", type: "number", editable: true, editor: { kind: "p/step", by: 10 } }], editing: { when: "manual" },
  }));
  await grid.settle();
  expect(await grid.element.evaluate((element) => getComputedStyle(element).getPropertyValue("--omgr-accent").trim())).toBe("#ff8800");
  const cell = grid.row("a").locator("td").nth(1);
  await cell.dblclick();
  await expect(cell.locator("input")).toHaveValue("11");
  await page.keyboard.press("Enter");
  await expect(cell).toHaveText("11");
  await cell.click({ button: "right" });
  await page.getByRole("menuitem", { name: "신호" }).click();
  expect(await page.evaluate(() => window.log)).toEqual(["a"]);
});

test("앱의 필터와 정렬을 쪽, 합계, 선택과 내보내기가 함께 쓴다", async ({ page, server, traffic }) => {
  const { grid } = await make(page, server, () => ({
    rows: Array.from({ length: 50 }, (_, at) => ({ id: `r${at + 1}`, size: ["대", "소", "중", null][at % 4], n: at + 1 })), pageSize: 10, pageSizes: [10],
    columns: [{ key: "size", title: "크기", compare: (one, other) => "소중대".indexOf(one) - "소중대".indexOf(other) }, { key: "n", title: "수", type: "number" }],
    filters: [{ key: "even", label: "짝수", options: [{ value: "2", label: "짝수만" }, { value: "x", label: "깨짐" }], test: ({ n }, value) => { if (value === "x") throw new Error("깨짐"); return n % 2 === 0; } }],
    defaultFilters: { even: "2" }, defaultSort: [{ key: "size", direction: "desc" }], aggregates: { scope: "all", columns: { n: ["count", "sum"] } }, exporting: true,
  }));
  await grid.settle();
  // 짝수 번째는 소(2, 6, …)와 빈 값(4, 8, …)뿐이다. 빈 값은 내림차순에서도 뒤에 둔다.
  expect(await texts(grid, 1)).toEqual(Array(10).fill("소"));
  await grid.goto(3);
  await expect.poll(() => texts(grid, 1)).toEqual(Array(5).fill(""));
  expect((await grid.state()).page).toBe(3);
  await page.evaluate(() => { window.grid.setSort("size", "asc"); });
  await grid.settle();
  await page.evaluate(() => window.grid.selectAll());
  await expect(grid.element).toContainText("검색 결과 25건 선택");
  await page.evaluate(() => window.grid.setFilter("even", "x"));
  await grid.settle("noMatch");
  await expect.poll(() => page.evaluate(() => window.log)).toEqual([["HANDLER_FAILED", null]]);
});

test("서버 처리에서는 앱의 함수를 부르지 않고 이름과 값을 그대로 보낸다", async ({ page, server, traffic }) => {
  const { grid } = await make(page, server, () => ({
    columns: [{ key: "n", title: "수", type: "number", compare: () => { throw new Error("부르면 안 됨"); } }],
    filters: [{ key: "band", label: "구간", options: [{ value: "1", label: "하나" }], test: () => { throw new Error("부르면 안 됨"); } }],
    loadPage: async ({ filters, sort, page, pageSize }) => { window.log.push([filters, sort]); return { rows: [{ id: "a", n: 1 }], total: 1, page, pageSize, resultId: String(window.log.length) }; },
  }));
  await grid.settle();
  await page.evaluate(() => { window.log.length = 0; window.grid.setFilter("band", "1"); });
  await grid.settle();
  await page.evaluate(() => window.grid.setSort("n", "desc"));
  await expect.poll(() => page.evaluate(() => window.log.at(-1))).toEqual([{ band: "1" }, [{ key: "n", direction: "desc" }]]);
});

const SHEET = `() => ({
  rows: Array.from({ length: 200 }, (_, at) => ({ id: "r" + (at + 1), name: "이름 " + (at + 1), n: at + 1 })), height: 300, paging: "all",
  columns: [{ key: "name", title: "이름", width: 200, editable: true }, { key: "n", title: "수", type: "number", width: 1500 }],
  editing: { when: "manual", rows: { add: true } },
})`;

test("옵션을 바꿔도 조건, 선택, 자리, 초점, 입력과 실행 취소가 남는다", async ({ page, server, traffic }) => {
  const { grid } = await make(page, server, SHEET);
  await grid.settle();
  await page.evaluate(() => {
    window.grid.setCells([{ key: "r60", column: "name", value: "고친 이름" }]);
    window.grid.addRow({ name: "새 행" });
    window.grid.toggleRow("r3");
    window.grid.setColumnWidth("name", 260);
    window.grid.setSorts([{ key: "n", direction: "asc" }]);
  });
  await grid.settle();
  await page.evaluate(() => window.grid.scrollToKey("r60"));
  await grid.row("r61").locator("td").nth(1).click();
  await grid.element.evaluate((element) => { element.querySelector(".omgr-scroll").scrollLeft = 120; });
  await page.evaluate(() => window.grid.setOptions({ columns: [{ key: "name", title: "새 제목", width: 200, editable: true }, { key: "n", title: "수", type: "number", width: 1500 }], density: "compact" }));
  await grid.settle();
  await expect(grid.element.getByRole("columnheader", { name: "새 제목" })).toBeVisible();
  const state = await grid.state();
  expect([state.selection.keys, state.sort, state.layout.density, state.layout.columns.widths.name]).toEqual([["r3"], [{ key: "n", direction: "asc" }], "compact", 260]);
  await expect(grid.row("r60")).toContainText("고친 이름");
  await expect(grid.row("r61").locator("td").nth(1)).toBeFocused();
  expect(await grid.element.evaluate((element) => element.querySelector(".omgr-scroll").scrollLeft)).toBe(120);
  expect(await page.evaluate(() => window.grid.getChanges().map(({ kind }) => kind))).toEqual(["changed", "new"]);
  await page.evaluate(() => { window.grid.undo(); window.grid.undo(); });
  expect(await page.evaluate(() => window.grid.getChanges())).toEqual([]);
});

test("틀린 옵션이면 앞선 표를 그대로 두고, 실행 중에 바꾼 언어와 권한은 이어받는다", async ({ page, server }) => {
  const { grid } = await make(page, server, SHEET);
  await grid.settle();
  const node = await grid.row("r1").elementHandle();
  const refused = (patch) => page.evaluate((given) => window.grid.setOptions(given).then(() => null, ({ code, path }) => [code, path]), patch);
  expect(await refused({ columns: [{ key: "name" }] })).toEqual(["OPTION_INVALID", "columns[0].title"]);
  expect(await refused({ plugins: [] })).toEqual(["OPTION_INVALID", "setOptions"]);
  // 열 묶음은 핵심 로직이 마지막에 거절한다. 그때도 고치던 표는 그대로다.
  await page.evaluate(() => { window.grid.setCells([{ key: "r1", column: "name", value: "고치던 이름" }]); });
  for (const children of [["name", "name"], ["name", "none"]]) {
    const [code] = await refused({ columnGroups: [{ key: "g", title: "묶음", children }] });
    expect(code).toBe("OPTION_INVALID");
    await expect(grid.row("r1")).toContainText("고치던 이름");
    expect(await page.evaluate(() => window.grid.getChanges().length)).toBe(1);
  }
  await page.evaluate(() => { window.grid.undo(); });
  expect(await node.evaluate((element) => element.isConnected)).toBe(true);
  await page.evaluate(async () => {
    window.grid.setLocale("en");
    window.grid.setPermissions({ copy: false });
    window.grid.setSort("n", "desc");
    await window.grid.setOptions({ columns: [{ key: "name", title: "Name" }] });
  });
  await grid.settle();
  await expect(grid.element).toContainText("200");
  await expect(grid.element.getByRole("button", { name: "Search" })).toBeVisible();
  // 없어진 열의 정렬은 뺀다.
  expect((await grid.state()).sort).toEqual([]);
  expect(await page.evaluate(() => window.grid.getRow("r1"))).toEqual({ id: "r1", name: "이름 1", n: 1 });
  await page.evaluate(() => { window.grid.setPermissions({ read: false }); return window.grid.setOptions({ density: "compact" }); });
  await grid.settle("denied");
  await expect(grid.rows).toHaveCount(0);
});

test("저장을 기다렸다가 옵션을 바꾸고, 그동안 없앤 표에는 아무 일도 하지 않는다", async ({ page, server, traffic }) => {
  const { grid } = await make(page, server, () => ({
    rows: [{ id: "a", n: 1 }], columns: [{ key: "n", title: "수", type: "number", editable: true }],
    editing: { when: "cell", save: ({ changes }) => new Promise((resolve) => { window.answer = () => resolve({ results: changes.map(({ key }) => ({ key, status: "saved" })) }); }) },
  }));
  await grid.settle();
  await page.evaluate(() => {
    window.grid.setCells([{ key: "a", column: "n", value: 5 }]);
    window.done = false;
    window.work = window.grid.setOptions({ density: "compact" }).then(() => { window.done = true; });
  });
  await page.waitForFunction(() => window.answer);
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => window.done)).toBe(false);
  await page.evaluate(async () => { window.answer(); await window.work; });
  await grid.settle();
  await expect(grid.row("a")).toContainText("5");
  expect(await page.evaluate(() => window.grid.getChanges())).toEqual([]);
  expect(await page.evaluate(() => { const work = window.grid.setOptions({ density: "standard" }); window.grid.destroy(); return work.then(() => null, ({ code }) => code); })).toBe("PLUGIN_CLOSED");
  await expect(page.locator("omgr-grid")).toHaveCount(0);
});

test("필터 함수가 기대는 바깥의 값이 바뀌면 새로 고침으로 다시 거른다", async ({ page, server, traffic }) => {
  await page.goto(`${server}/plugins.html`);
  const keys = await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    let least = 2;
    const at = document.createElement("div");
    document.body.append(at);
    const grid = await createGrid(at, { rowKey: "id", label: "바깥 값", rows: ["1", "2", "3"].map((id) => ({ id })), columns: [{ key: "id", title: "키" }], filters: [{ key: "big", label: "큰 것", options: [{ value: "y", label: "예" }], test: (row) => Number(row.id) >= least }] });
    const next = () => new Promise((resolve) => { grid.once("query", resolve); });
    const read = () => [...grid.querySelectorAll("[data-key]")].map((row) => row.dataset.key);
    let wait = next();
    grid.setFilter("big", "y");
    await wait;
    const before = read();
    least = 3;
    wait = next();
    grid.refresh();
    await wait;
    return [before, read()];
  });
  expect(keys).toEqual([["2", "3"], ["3"]]);
});

test("설정을 바꾸는 사이 표를 없애면 앞의 것과 새것을 모두 거둔다", async ({ page, server, traffic }) => {
  await page.goto(`${server}/plugins.html`);
  const log = await page.evaluate(async () => {
    const { createGrid, definePlugin } = await import("omgr");
    const seen = [];
    let go;
    const plugin = definePlugin({ id: "slow", version: "1.0.0", setup: async ({ settings, signal }) => {
      signal.addEventListener("abort", () => seen.push(`멈춤 ${settings.n}`));
      if (settings.n === 2) await new Promise((resolve) => { go = resolve; });
      return { dispose: () => seen.push(`정리 ${settings.n}`) };
    } });
    const at = document.createElement("div");
    document.body.append(at);
    const grid = await createGrid(at, { rowKey: "id", rows: [], columns: [{ key: "id", title: "키" }], plugins: [[plugin, { n: 1 }]] });
    const work = grid.configurePlugin("slow", { n: 2 }).catch(() => false);
    await new Promise((resolve) => { setTimeout(resolve); });
    grid.destroy();
    go();
    await work;
    return seen.sort();
  });
  expect(log).toEqual(["멈춤 1", "멈춤 2", "정리 1", "정리 2"]);
});

test("플러그인이 더한 형식으로 내보내고 가져오며, 끄면 기본 형식만 남는다", async ({ page, server }) => {
  const grid = await open(page, server);
  await grid.element.getByRole("button", { name: "파일 만들기" }).or(grid.element.getByRole("button", { name: "내보내기" })).first().click();
  await grid.panel.getByRole("radio", { name: "마크다운 표" }).check();
  // 한 파일에 자료만 담으므로 나누기와 합계는 고르지 못한다.
  await expect(grid.panel.getByText("합계 행")).toBeHidden();
  const [file] = await Promise.all([page.waitForEvent("download"), grid.panel.getByRole("button", { name: "파일 만들기" }).click()]);
  expect(file.suggestedFilename()).toMatch(/^상자 목록_.*\.md$/);
  const text = await readFile(await file.path(), "utf8");
  const lines = text.trim().split("\n");
  expect(lines.length).toBe(26);
  expect(lines[0]).toBe("| 이름 | 품번 | 크기 | 평가 | 단가 |");
  expect(lines[2]).toBe("| 가상 상자 1 | B100 | 소 | 0 | 1000 |");
  await grid.panel.getByRole("button", { name: "닫기" }).first().click();

  await page.getByRole("button", { name: "파일 가져오기" }).click();
  const dialog = page.locator(".omgr-import-dialog");
  await expect(dialog.locator("input[type=file]")).toHaveAttribute("accept", /\.md/);
  await dialog.locator("input[type=file]").setInputFiles({ name: "상자.md", mimeType: "text/markdown", buffer: Buffer.from("| 품번 | 이름 |\n| --- | --- |\n| B100 | 바꾼 \\| 이름 |\n") });
  await expect(dialog.locator(".omgr-primary")).toHaveText("1행 수정");
  await dialog.locator(".omgr-primary").click();
  await dialog.locator(".omgr-primary").click();
  await expect(grid.row("it-1")).toContainText("바꾼 | 이름");

  await page.getByRole("checkbox", { name: "마크다운 파일" }).click();
  await expect(page.locator("#message")).toContainText("껐습니다");
  await grid.element.getByRole("button", { name: "내보내기" }).first().click();
  await expect(grid.panel.getByRole("radio", { name: "XLSX" }).or(grid.panel.getByRole("radio", { name: /엑셀/ })).first()).toBeVisible();
  await expect(grid.panel.getByRole("radio", { name: "마크다운 표" })).toHaveCount(0);
});

test("플러그인의 형식도 반출 제한을 따르고, 실패하면 값을 드러내지 않는다", async ({ page, server }) => {
  const { failure } = await make(page, server, ({ definePlugin }) => ({
    columns: [{ key: "a", title: "가" }, { key: "secret", title: "비밀", masked: true }], rows: [{ id: "1", a: "x", secret: "숨김" }], exporting: true,
    egress: { csv: false },
    plugins: [definePlugin({ id: "f", version: "1.0.0", setup: () => ({ files: { one: { extension: "one", write: () => "가" } } }) })],
  }));
  expect(failure).toBeNull();
  // 기본 형식 하나를 막았으면 더한 형식도 막는다.
  const labels = () => page.evaluate(async () => { await grid.openExport?.(); return [...document.querySelectorAll(".omgr-choices label")].filter((node) => node.checkVisibility() && node.querySelector("[type=radio][value]")).map((node) => node.textContent); });
  expect((await labels()).some((text) => text.includes("one"))).toBe(false);
  const bad = await make(page, server, ({ definePlugin }) => ({
    columns: [{ key: "a", title: "가" }], rows: [], plugins: [definePlugin({ id: "f", version: "1.0.0", setup: () => ({ files: { one: { extension: "../x", write: () => "" } } }) })],
  }));
  expect(await page.evaluate(() => grid.getPlugins()[0].status)).toBe("failed");
  expect(bad.failure).toBeNull();
});

test("플러그인의 형식에는 가린 값이 그대로 가지 않고, 그 형식만 허용한 표에서 끄면 내보내기를 닫는다", async ({ page, server }) => {
  await make(page, server, ({ definePlugin }) => ({
    label: "명단", columns: [{ key: "a", title: "가" }, { key: "phone", title: "연락처", mask: "phone" }], rows: [{ id: "1", a: "x", phone: "010-1234-5678" }],
    exporting: { formats: ["f/one"] },
    plugins: [definePlugin({ id: "f", version: "1.0.0", setup: () => ({ files: { one: { extension: "one", write: ({ rows }) => { window.wrote = rows; return "가"; } } } }) })],
  }));
  await page.locator("#grid").getByRole("button", { name: "내보내기" }).first().click();
  const [file] = await Promise.all([page.waitForEvent("download"), page.locator("#grid").getByRole("button", { name: "파일 만들기" }).click()]);
  expect(file.suggestedFilename()).toMatch(/\.one$/);
  const wrote = await page.evaluate(() => window.wrote);
  expect(wrote[0][0]).toBe("x");
  expect(JSON.stringify(wrote)).not.toContain("1234");
  await page.evaluate(() => grid.disablePlugin("f"));
  await expect(page.locator("#grid").getByRole("button", { name: "내보내기" })).toHaveCount(0);
});

test("플러그인의 형식도 이유와 행 수의 제한, 필수 워터마크를 지키고 감사 기록에 남는다", async ({ page, server }) => {
  const open = (extra) => make(page, server, `({ definePlugin }) => ({
    label: "명단", columns: [{ key: "a", title: "가" }], rows: [{ id: "1", a: "x" }, { id: "2", a: "y" }], exporting: { formats: ["f/one"] }, audit: (entry) => { (window.audits ??= []).push(entry); }, ${extra},
    plugins: [definePlugin({ id: "f", version: "1.0.0", setup: () => ({ files: { one: { extension: "one", write: () => "가" } } }) })],
  })`);
  const host = page.locator("#grid");
  const start = async () => {
    await host.getByRole("button", { name: "내보내기" }).first().click();
    await host.getByRole("button", { name: "파일 만들기" }).click();
  };
  await open('egress: { csv: { reason: "required" } }');
  await start();
  await expect(host).toContainText("내보내는 이유를 적어 주세요");
  await host.getByLabel("내보내는 이유 (필수)").fill("월말 정산");
  await Promise.all([page.waitForEvent("download"), host.getByRole("button", { name: "파일 만들기" }).click()]);
  const audits = await page.evaluate(() => window.audits.filter(({ action }) => action.startsWith("export")).map(({ result, count, reason }) => [result, count, reason]));
  expect(audits.length).toBeGreaterThan(0);
  expect(audits.every(([, count, reason]) => count === 2 && reason === "월말 정산")).toBe(true);
  for (const limit of ['egress: { "f/one": { max: 1 } }', 'watermark: { user: "가", xlsx: { text: "{user}", required: true } }']) {
    await open(limit);
    let got = false;
    page.once("download", () => { got = true; });
    await start().catch(() => {});
    await page.waitForTimeout(500);
    expect(got).toBe(false);
  }
});

test("한꺼번에 거르는 함수의 답이 행 수와 다르면 응답이 틀렸다고 알린다", async ({ page, server }) => {
  const answer = async (body) => {
    const { grid } = await make(page, server, `() => ({ rows: [{ id: "1" }, { id: "2" }], columns: [{ key: "id", title: "키" }],
      filters: [{ key: "own", label: "거르기", options: [{ value: "y", label: "예" }], testAll: () => ${body} }] })`);
    await grid.settle();
    await grid.element.evaluate((element) => element.setFilter("own", "y"));
    await expect.poll(() => page.evaluate(() => window.log.length)).toBeGreaterThan(0);
    await expect(grid.rows).toHaveCount(0);
    return page.evaluate(() => [...new Set(window.log.map(([code]) => code))]);
  };
  expect(await answer("[true]")).toEqual(["RESPONSE_INVALID"]);
  expect(await answer('{ throw new Error("깨짐"); }')).toEqual(["HANDLER_FAILED"]);
});
