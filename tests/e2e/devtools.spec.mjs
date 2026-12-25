import { readFileSync } from "node:fs";
import { expect, Grid, test } from "./fixtures.mjs";

/** 예제의 두 표에 붙인 개발 도구를 연다. */
async function open(page, server) {
  await page.goto(`${server}/devtools.html`);
  await page.locator("html[data-ready]").waitFor();
  const grid = new Grid(page, page.locator("#orders omgr-grid"));
  await grid.settle();
  return { grid, panel: page.getByRole("region", { name: "omgr 개발 도구" }) };
}

const tab = (panel, name) => panel.getByRole("tab", { name }).click();
/** 그 뒤의 기록 `[종류, 이름, 결과]` */
const since = (page, seq) => page.evaluate((from) => window.tools.log().filter(({ seq, kind }) => seq > from && kind !== "draw").map(({ kind, name, outcome }) => [kind, name, outcome]), seq);
const last = (page) => page.evaluate(() => window.tools.log().at(-1)?.seq ?? 0);

/** 예제의 표를 없애고 준 옵션으로 하나만 만든다. */
async function make(page, server, options, tools = {}) {
  await open(page, server);
  await page.evaluate(async ([source, given]) => {
    const [{ createGrid }, { attachDevtools }] = await Promise.all([import("omgr"), import("omgr/devtools")]);
    window.tools.detach();
    window.grid.destroy();
    window.itemsGrid.destroy();
    window.grid = await createGrid(document.querySelector("#orders"), new Function(`return (${source})()`)());
    window.tools = attachDevtools(window.grid, given);
  }, [String(options), tools]);
  return { grid: new Grid(page, page.locator("#orders omgr-grid")), panel: page.getByRole("region", { name: "omgr 개발 도구" }) };
}

// 과정을 남기면 시험 도구가 요소에 표시를 붙인다. 흔적이 없는지 보는 시험과 섞이지 않게 끈다.
test.use({ trace: "off" });

test("호출, 이벤트, 조회와 렌더링이 일어난 차례와 결과대로 남는다", async ({ page, server, traffic }) => {
  const { grid, panel } = await open(page, server);
  let from = await last(page);
  await grid.element.evaluate((element) => element.setSort("amount", "desc"));
  await expect.poll(() => since(page, from)).toEqual([
    ["call", "setSort", "done"], ["event", "beforeQuery", "allowed"], ["query", "loadPage", "done"], ["event", "query", "sent"],
  ]);
  const [call, , query] = await page.evaluate((seq) => window.tools.log().filter((entry) => entry.seq > seq && entry.kind !== "draw"), from);
  expect(call.args).toEqual([{ type: "column", name: "amount" }, { type: "word", name: "desc" }]);
  expect(query).toMatchObject({ rows: 10, total: 240, detail: { page: 1, pageSize: 10 } });
  expect(query.ms).toBeGreaterThan(40);
  await expect(panel.getByRole("row").filter({ hasText: "setSort(열 amount, desc)" })).toContainText("마침");

  // 처리기가 막은 동작은 조회로 이어지지 않는다.
  await page.getByRole("button", { name: "정렬 막기" }).click();
  await grid.settle();
  await expect.poll(async () => (await since(page, from)).filter(([kind]) => kind === "query").length).toBe(2);
  from = await last(page);
  await grid.element.evaluate((element) => element.setSort("day", "asc"));
  expect(await since(page, from)).toEqual([["call", "setSort", "done"], ["event", "beforeQuery", "blocked"]]);
  await panel.getByRole("combobox", { name: "보기" }).selectOption("failed");
  await expect(panel.getByRole("row").filter({ hasText: "beforeQuery" })).toContainText("막음");

  await tab(panel, "성능");
  const speed = await page.evaluate(() => window.tools.export().speed);
  const drawn = await page.evaluate(() => window.tools.log().filter(({ kind, name }) => kind === "draw" && name === "full").length);
  expect(speed.full.count).toBe(drawn);
  expect(speed.query.rows).toBe(10);
  await expect(panel.getByRole("row", { name: /^렌더링\(전체\)/ }).first()).toBeVisible();
  await expect(panel.getByRole("row", { name: /^omgr 핵심/ })).toContainText("MB");
  // 표가 그린 행 수와 같다.
  await tab(panel, "상태");
  expect(await page.evaluate(() => window.tools.snapshot(window.grid).rows.drawn)).toBe(await grid.rows.count());
  await expect(panel.getByRole("tabpanel")).toContainText("amount desc");
});

test("플러그인의 상태와 실패한 까닭을 표와 같게 보인다", async ({ page, server, traffic }) => {
  const { grid, panel } = await open(page, server);
  await tab(panel, "플러그인");
  await expect(panel.getByRole("row", { name: /sample\.notes/ })).toContainText("켜짐");
  await expect(panel.getByRole("row", { name: /sample\.broken/ })).toContainText("OPTION_INVALID plugins.sample.broken.commands.…");
  await grid.element.evaluate((element) => element.disablePlugin("sample.notes"));
  await expect(panel.getByRole("row", { name: /sample\.notes/ })).toContainText("꺼짐");
  const [mine, own] = await page.evaluate(() => [window.tools.plugins(window.grid), window.grid.getPlugins()].map((list) => list.map(({ id, version, status }) => [id, version, status])));
  expect(mine).toEqual(own);
  // 옵션이 바뀌어 표를 다시 세워도 이어서 기록한다.
  const from = await last(page);
  await grid.element.evaluate((element) => element.setPage(2));
  await expect.poll(() => since(page, from)).toContainEqual(["query", "loadPage", "done"]);
});

test("잘못된 옵션을 두 언어로 확인하면 코드가 같고 문구는 각 언어다", async ({ page, server, traffic }) => {
  const { panel } = await open(page, server);
  await page.getByRole("button", { name: "잘못된 옵션" }).click();
  await expect(page.locator("#message")).toContainText("OPTION_INVALID pageSize");
  await tab(panel, "경고");
  const row = panel.getByRole("row").filter({ hasText: "setOptions" });
  await expect(row).toContainText("OPTION_INVALID");
  await expect(row).toContainText("옵션이나 인수의 값이 맞지 않습니다.");
  await expect(row).toContainText("An option or argument has an invalid value.");
  await expect(panel.getByRole("row").filter({ hasText: "searchDelay" })).toContainText("지금 설정에서는 효과가 없습니다.");
  await panel.getByRole("combobox", { name: "언어" }).selectOption("en");
  const english = page.getByRole("region", { name: "omgr DevTools" });
  await expect(english.getByRole("row").filter({ hasText: "searchDelay" })).toContainText("It has no effect with the current options.");
  await expect(english.getByRole("row").filter({ hasText: "searchDelay" })).toContainText("OPTION_NO_EFFECT");
  const found = await page.evaluate(async () => {
    const { checkOptions, explainError } = await import("omgr/devtools");
    const { createGrid } = await import("omgr");
    const options = { rows: [], columns: [{ key: "a", title: 3 }] };
    const thrown = await createGrid(document.body, options).catch((error) => error);
    return ["ko", "en"].map((locale) => [checkOptions(options, { locale })[0], explainError(thrown, locale)]);
  });
  for (const [checked, explained] of found) {
    expect([checked.code, checked.path, checked.text]).toEqual([explained.code, explained.path, explained.text]);
    expect([checked.code, checked.path]).toEqual(["OPTION_INVALID", "columns[0].title"]);
  }
  expect(found[0][0].text).not.toBe(found[1][0].text);
});

test("기록과 내려받은 파일에 셀 값, 검색어, 조건의 값과 행 키가 없다", async ({ page, server, traffic }) => {
  const { panel } = await make(page, server, () => ({
    rowKey: "id", editing: { when: "manual", save: async () => ({ results: [] }) }, pageSizes: [10], pageSize: 10, reveal: { load: async () => ({ values: [] }), reason: "required" }, getRowNote: "비밀글자Z",
    columns: [{ key: "name", title: "이름", editable: true }, { key: "phone", title: "전화", mask: "phone" }],
    filters: [{ key: "team", label: "팀", options: [{ value: "비밀글자F", label: "하나" }] }],
    loadPage: async ({ page, pageSize }) => ({ rows: [{ id: "비밀글자K1", name: "비밀글자V1", phone: "010-9999-8888" }, { id: "비밀글자K2", name: "비밀글자V2", phone: "" }], total: 2, page, pageSize, resultId: "비밀글자R" }),
  }));
  await page.evaluate(async () => {
    const { grid } = window;
    grid.on("select", () => {});
    grid.on("beforeSave", () => {});
    grid.setSearch("비밀글자S");
    grid.setFilter("team", "비밀글자F");
    grid.setCondition({ all: [{ key: "name", op: "contains", value: "비밀글자C" }] });
    await new Promise((resolve) => setTimeout(resolve, 200));
    grid.toggleRow("비밀글자K1");
    grid.getRow("비밀글자K1");
    grid.scrollToKey("비밀글자K2");
    grid.editCell("비밀글자K1", "name");
    grid.setCells([{ key: "비밀글자K1", column: "name", value: "비밀글자N" }]);
    grid.addRow({ name: "비밀글자A" });
    await grid.reveal([{ key: "비밀글자K1", column: "phone" }], { reason: "비밀글자W" }).catch(() => {});
    await grid.saveChanges().catch(() => {});
    await grid.setOptions({ defaultFilters: { 비밀글자O: 1 } }).catch(() => {});
    try { grid.runCommand("비밀글자M"); } catch { /* 없는 명령 */ }
    grid.setSort("비밀글자X", "asc");
  }).catch(() => {});
  await expect.poll(() => page.evaluate(() => window.tools.log().map(({ name }) => name))).toContain("runCommand");
  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: "JSON 내려받기" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("omgr-devtools.json");
  const text = readFileSync(await file.path(), "utf8");
  const report = JSON.parse(text);
  expect(report.format).toBe("omgr-devtools/1");
  expect(report.log.length).toBeGreaterThan(20);
  expect(report.log.find(({ name }) => name === "setSearch").args).toEqual([{ type: "text", count: 5 }]);
  expect(report.log.find(({ name }) => name === "editCell").args).toEqual([{ type: "text", count: 6 }, { type: "column", name: "name" }]);
  expect(report.grids[0].warnings.map(({ code }) => code)).toContain("OPTION_UNKNOWN");
  for (const secret of ["비밀글자", "9999", "8888", "****"]) expect(text).not.toContain(secret);
  // 화면의 기록도 같다.
  await expect(panel.getByRole("tabpanel")).toContainText("setSearch(글자 5자)");
  expect(await panel.getByRole("tabpanel").textContent()).not.toContain("비밀글자");
});

test("운영 모드에서는 자세한 기록이 꺼져 있고 켜야 모은다", async ({ page, server, traffic }) => {
  const options = () => ({ rowKey: "id", rows: [{ id: "a", n: 1 }], columns: [{ key: "n", title: "수", type: "number" }], searchDelai: 3 });
  const { grid, panel } = await make(page, server, options, { mode: "production", panel: true });
  await grid.settle();
  const run = () => page.evaluate(() => {
    window.grid.setSort("n", "asc");
    return [window.tools.recording, window.tools.log().length, Object.getOwnPropertyNames(window.grid).length];
  });
  expect(await run()).toEqual([false, 0, 0]);
  await expect(panel).toContainText("운영 모드라 호출, 이벤트와 시간을 모으지 않습니다.");
  await tab(panel, "상태");
  await expect(panel.getByRole("tabpanel")).toContainText("n asc");
  await tab(panel, "경고");
  await expect(panel.getByRole("tabpanel")).toContainText("searchDelay을(를) 뜻했는지");
  await panel.getByRole("button", { name: "기록 시작" }).click();
  await page.evaluate(() => window.grid.setSort("n", "desc"));
  expect(await page.evaluate(() => window.tools.log().length)).toBeGreaterThan(0);
  // 적지 않으면 운영 모드에서 화면도 띄우지 않는다.
  await page.evaluate(async () => {
    const { attachDevtools } = await import("omgr/devtools");
    window.tools.detach();
    window.tools = attachDevtools(window.grid, { mode: "production" });
  });
  await expect(panel).toHaveCount(0);
});

test("떼면 훅, 화면과 여백이 남지 않고 다시 붙여도 한 번만 기록한다", async ({ page, server, traffic }) => {
  const { grid, panel } = await open(page, server);
  const traces = () => page.evaluate(async () => {
    const { PROBE } = await import("/dist/events.js");
    const { view } = window.grid[PROBE]();
    return {
      own: [window.grid, window.itemsGrid].flatMap((element) => Object.getOwnPropertyNames(element)), shadows: [Object.hasOwn(view.source, "loadPage"), Object.hasOwn(view.rows, "onScroll")],
      probe: view.events.probe === null, panels: document.querySelectorAll("[data-omgr-devtools]").length, style: document.documentElement.getAttribute("style"),
    };
  });
  expect(await traces()).toMatchObject({ shadows: [true, true], probe: false, panels: 1 });
  await page.evaluate(() => window.tools.detach());
  expect(await traces()).toEqual({ own: [], shadows: [false, false], probe: true, panels: 0, style: null });
  await expect(panel).toHaveCount(0);
  await grid.goto(2);
  await grid.settle();
  expect(await page.evaluate(() => window.tools.log())).toEqual([]);

  // 두 번 붙이면 나중 것이 넘겨받는다.
  await page.evaluate(async () => {
    const { attachDevtools } = await import("omgr/devtools");
    window.first = attachDevtools(window.grid);
    window.tools = attachDevtools(window.grid, { panel: false });
    window.grid.getState();
  });
  expect(await page.evaluate(() => [window.first.grids.length, window.first.log().length, window.tools.log().map(({ name }) => name)])).toEqual([0, 0, ["getState"]]);
  // 없앤 표는 저절로 놓는다.
  await page.evaluate(() => window.grid.destroy());
  expect(await page.evaluate(() => [window.tools.grids.length, Object.getOwnPropertyNames(window.grid)])).toEqual([0, []]);
});

test("붙여도 돌려주는 값과 오류가 그대로다", async ({ page, server }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.code ?? error.message));
  await open(page, server);
  const run = () => page.evaluate(async () => {
    const { grid, itemsGrid } = window;
    const caught = (run) => { try { return run(); } catch ({ code, path }) { return [code, path]; } };
    return [
      caught(() => grid.pinColumns(["code"], "up")), caught(() => grid.undo()), caught(() => grid.on("없음", () => {})), typeof grid.on("select", () => {}),
      await grid.setOptions({ pageSize: -1 }).catch(({ code, path }) => [code, path]), itemsGrid.editCell("없는 행", "name"), itemsGrid.getRow("it-1"), grid.getPlugins().length,
    ];
  });
  const attached = await run();
  // 처리하지 않은 거절은 브라우저가 그대로 알린다.
  await page.evaluate(() => { window.grid.saveView({ name: 3 }); });
  await expect.poll(() => errors.length).toBe(1);
  await page.evaluate(() => window.tools.detach());
  expect(await run()).toEqual(attached);
  await page.evaluate(() => { window.grid.saveView({ name: 3 }); });
  await expect.poll(() => errors.length).toBe(2);
});

test("개발 도구를 부르지 않은 예제는 그 모듈을 받지 않는다", async ({ page, server, traffic }) => {
  const asked = [];
  page.on("request", (request) => asked.push(request.url()));
  await page.goto(`${server}/plugins.html`);
  await page.locator("html[data-ready]").waitFor();
  const grid = new Grid(page, page.locator("#grid omgr-grid"));
  await grid.settle();
  expect(asked.some((url) => url.endsWith("/dist/index.js"))).toBe(true);
  expect(asked.filter((url) => url.includes("devtools"))).toEqual([]);
  expect(await grid.element.evaluate((element) => Object.getOwnPropertyNames(element))).toEqual([]);
});

test("자주 하는 실수를 찾아 알린다", async ({ page, server, traffic }) => {
  const codes = () => page.evaluate(() => window.tools.warnings(window.grid).map(({ code, count, name }) => [code, count ?? name ?? null]));
  const { grid } = await make(page, server, () => ({ rowKey: "id", rows: [{ id: "a" }, { id: "a" }, { id: "b" }], columns: [{ key: "id", title: "키" }] }));
  await grid.settle("invalidKeys");
  expect(await codes()).toEqual([["ROW_KEY_DUPLICATE", 1]]);
  await make(page, server, () => ({ rows: [{ id: 1 }, { id: 2 }], rowKey: "id", columns: [{ key: "id", title: "키" }] }));
  await grid.settle("invalidKeys");
  expect(await codes()).toEqual([["ROW_KEY_MISSING", 2]]);
  await make(page, server, () => {
    document.querySelector("#orders").style.height = "0px";
    return { rowKey: "id", height: "parent", rows: [{ id: "a" }], columns: [{ key: "id", title: "키" }] };
  });
  await grid.settle();
  expect(await codes()).toEqual([["HEIGHT_ZERO", null]]);
  await page.evaluate(() => { document.querySelector("#orders").style.height = "300px"; });
  await expect.poll(codes).toEqual([]);
  await make(page, server, () => ({ rowKey: "id", pageSize: 500, pageSizes: [500], rows: Array.from({ length: 400 }, (_, at) => ({ id: String(at) })), columns: [{ key: "id", title: "키" }] }));
  await grid.settle();
  expect(await codes()).toEqual([["ROWS_MANY", 400]]);

  const { panel } = await open(page, server);
  await page.getByRole("button", { name: "느린 처리기" }).click();
  await page.getByRole("button", { name: "매번 새 resultId" }).click();
  for (let at = 0; at < 5; at += 1) {
    await grid.element.evaluate((element) => new Promise((resolve) => { element.once("query", () => resolve()); element.refresh(); }));
  }
  await expect.poll(codes).toContainEqual(["RESULT_ID_UNSTABLE", null]);
  expect(await codes()).toContainEqual(["HANDLER_SLOW", "query"]);
  await tab(panel, "경고");
  await expect(panel.getByRole("tabpanel")).toContainText("query 이벤트의 처리기가 화면을");
});

test("키보드로 탭, 높이와 접기를 다루고 페이지의 끝이 가려지지 않는다", async ({ page, server, traffic }) => {
  const { panel } = await open(page, server);
  await panel.getByRole("tab", { name: "기록" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(panel.getByRole("tab", { name: "성능" })).toBeFocused();
  await expect(panel.getByRole("tab", { name: "성능" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("End");
  await expect(panel.getByRole("tab", { name: "경고" })).toBeFocused();
  const height = () => panel.evaluate((element) => element.getBoundingClientRect().height);
  const before = await height();
  await panel.getByRole("separator", { name: "개발 도구의 높이" }).focus();
  await page.keyboard.press("ArrowUp");
  expect(await height()).toBe(before + 24);
  const clear = () => page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    return document.querySelector("#items").getBoundingClientRect().bottom <= document.querySelector("[data-omgr-devtools]").getBoundingClientRect().top;
  });
  expect(await clear()).toBe(true);
  await panel.getByRole("button", { name: "접기" }).focus();
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("tab")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "펼치기" })).toBeFocused();
  expect(await height()).toBeLessThan(60);
  await page.keyboard.press("Enter");
  expect(await height()).toBe(before + 24);
});

test("기록이 늘어도 표의 초점과 스크롤, 읽던 자리가 움직이지 않는다", async ({ page, server, traffic }) => {
  const { grid, panel } = await open(page, server);
  const inner = panel.getByRole("tabpanel").locator(".scroller");
  for (let at = 0; at < 30; at += 1) await grid.element.evaluate((element) => element.setDensity("standard"));
  // 머리글까지 센다. 다 그린 뒤에 위로 올려야 자리를 견줄 수 있다.
  await expect(panel.getByRole("row")).toHaveCount(1 + await page.evaluate(() => window.tools.log().filter(({ kind }) => kind !== "draw").length));
  await expect.poll(() => inner.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(8);
  await inner.evaluate((element) => { element.scrollTop = 40; });
  const cell = page.locator("#items omgr-grid tbody tr[data-key] td").nth(1);
  await cell.click();
  const place = () => page.evaluate(() => [window.scrollY, document.querySelector("#items .omgr-scroll").scrollTop, document.activeElement.closest("omgr-grid") !== null]);
  const before = await place();
  expect(before[2]).toBe(true);
  for (let at = 0; at < 5; at += 1) await grid.element.evaluate((element) => element.setDensity("standard"));
  const fresh = panel.getByRole("button", { name: /새 기록 .*건 보기/ });
  await expect(fresh).toBeVisible();
  expect(await inner.evaluate((element) => element.scrollTop)).toBe(40);
  expect(await place()).toEqual(before);
  await fresh.click();
  await expect(fresh).toBeHidden();
  await expect.poll(() => inner.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(8);
});

test("인라인 스타일을 막은 페이지에서도 모양이 있고 위반을 만들지 않는다", async ({ page, server, traffic }) => {
  await page.route("**/devtools.html", async (route) => {
    const response = await route.fetch();
    // 가져오기 지도만 허용하도록 본문의 스크립트는 남기고 스타일을 막는다.
    await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": "style-src 'self'" } });
  });
  const blocked = [];
  page.on("console", (message) => { if (/Content Security Policy/.test(message.text())) blocked.push(message.text()); });
  const { panel } = await open(page, server);
  expect(await panel.evaluate((element) => [getComputedStyle(element).display, getComputedStyle(element.getRootNode().host).position])).toEqual(["flex", "fixed"]);
  await tab(panel, "성능");
  expect(blocked.filter((text) => /devtools/.test(text))).toEqual([]);
});
