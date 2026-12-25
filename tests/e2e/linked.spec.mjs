import { expect, Grid, test } from "./fixtures.mjs";

async function open(page, server) {
  await page.goto(`${server}/linked.html`);
  await page.locator("html[data-ready]").waitFor();
  const at = (id) => new Grid(page, page.locator(`#${id} omgr-grid`));
  return { customers: at("customers"), contracts: at("contracts"), lines: at("lines"), west: at("west"), east: at("east") };
}

/** 표 둘을 만든다. `make`는 `omgr`를 받아 `[옵션, 옵션]`을 돌려준다. */
async function pair(page, server, make) {
  await page.goto(`${server}/linked.html`);
  await page.locator("html[data-ready]").waitFor();
  await page.evaluate(async (source) => {
    const omgr = await import("omgr");
    window.omgr = omgr;
    window.log = [];
    for (const element of document.querySelectorAll("omgr-grid")) element.destroy();
    const [one, other] = new Function("omgr", `return (${source})(omgr)`)(omgr);
    window.one = await omgr.createGrid(document.querySelector("#west"), { rowKey: "id", label: "하나", ...one });
    window.other = await omgr.createGrid(document.querySelector("#east"), { rowKey: "id", label: "둘", ...other });
  }, String(make));
  const [one, other] = [new Grid(page, page.locator("#west omgr-grid")), new Grid(page, page.locator("#east omgr-grid"))];
  await one.settle();
  return { one, other };
}

const cell = (grid, key, at = 1) => grid.row(key).locator("td").nth(at);

test("고객을 고르면 계약이, 계약을 고르면 내역이 보이고 고르기 전에는 안내한다", async ({ page, server, traffic }) => {
  const { customers, contracts, lines } = await open(page, server);
  await contracts.settle("needsInput");
  await expect(contracts.element).toContainText("고객을 고르면 계약이 보입니다.");
  await expect(contracts.element.locator(".omgr-toolbar")).toBeHidden();
  await cell(customers, "cu-4").click();
  await contracts.settle();
  expect(await contracts.keys()).toEqual(["cu-4-ct-1", "cu-4-ct-2", "cu-4-ct-3"]);
  await expect(customers.row("cu-4")).toHaveAttribute("aria-current", "true");
  await cell(contracts, "cu-4-ct-2").click();
  await lines.settle();
  expect((await lines.keys())[0]).toBe("cu-4-ct-2-ln-1");
  // 고객을 바꾸면 계약의 내역도 비운다.
  await cell(customers, "cu-1").click();
  await contracts.settle("empty");
  await expect(contracts.element).toContainText("이 고객과 맺은 계약이 없습니다.");
  await lines.settle("needsInput");
  // 상위가 정한 조건은 초기화할 조건으로 보이지 않는다.
  expect(await contracts.element.evaluate((grid) => { grid.resetQuery(); return grid.getState().filters; })).toEqual({ customer: "cu-1" });
});

test("고객을 연속으로 바꾸면 앞선 계약을 바로 지우고 마지막 것만 보인다", async ({ page, server, traffic }) => {
  const { one, other } = await pair(page, server, () => [
    { rows: ["a", "b", "c"].map((id) => ({ id })), columns: [{ key: "id", title: "고객" }] },
    { parent: { column: "of" }, columns: [{ key: "id", title: "계약" }], loadPage: async ({ filters, page, pageSize }) => {
      window.log.push(filters.of);
      await new Promise((resolve) => { window[`answer_${filters.of}`] = resolve; });
      return { rows: [{ id: `${filters.of}-1` }], total: 1, page, pageSize, resultId: filters.of };
    } },
  ]);
  await expect(other.element).toContainText("위 목록에서 하나를 고르면 내용이 보입니다.");
  await page.evaluate(() => { window.link = window.omgr.linkGrids(window.one, window.other, { detail: true }); });
  await cell(one, "a").click();
  await page.waitForFunction(() => window.answer_a);
  await page.evaluate(() => window.answer_a());
  await other.settle();
  await cell(one, "b").click();
  await expect(other.rows).toHaveCount(0);
  await page.waitForFunction(() => window.answer_b);
  await cell(one, "c").click();
  await page.waitForFunction(() => window.answer_c);
  await page.evaluate(() => { window.answer_c(); });
  await other.settle();
  await page.evaluate(() => { window.answer_b(); });
  await page.waitForTimeout(50);
  expect(await other.keys()).toEqual(["c-1"]);
  // 잇기를 풀면 더 전하지 않는다.
  await page.evaluate(() => window.link.unlink());
  await cell(one, "a").click();
  await page.waitForTimeout(250);
  expect(await page.evaluate(() => window.log)).toEqual(["a", "b", "c"]);
  await expect(one.element.locator(".omgr-linked")).toHaveCount(0);
});

test("브라우저 처리 표는 상위의 키로 거르고, 체크한 여러 상위의 내역을 함께 보인다", async ({ page, server, traffic }) => {
  const { one, other } = await pair(page, server, () => [
    { rows: ["a", "b", "c"].map((id) => ({ id })), columns: [{ key: "id", title: "고객" }] },
    { parent: { column: "of", many: true }, columns: [{ key: "n", title: "계약" }], rows: ["a", "b", "b", "c"].map((of, at) => ({ id: `k${at}`, of, n: `${of}${at}` })) },
  ]);
  await page.evaluate(() => window.omgr.linkGrids(window.one, window.other, { detail: "select" }));
  await one.check("b");
  await other.settle();
  expect(await other.keys()).toEqual(["k1", "k2"]);
  await one.check("a");
  await expect.poll(() => other.keys()).toEqual(["k0", "k1", "k2"]);
  // 상세에서 돌아올 때처럼 상태를 넣어 다시 만들면 고른 상위도 돌아온다.
  const state = await other.state();
  expect(JSON.parse(state.filters.of)).toEqual(["a", "b"]);
  await page.evaluate(() => window.one.clearSelection());
  await other.settle("needsInput");
  await expect(other.rows).toHaveCount(0);
});

test("적은 것만 전하고, 양쪽으로 이어도 되풀이하지 않는다", async ({ page, server, traffic }) => {
  const rows = "Array.from({ length: 60 }, (_, at) => ({ id: 'r' + (at + 1), name: '이름 ' + (at + 1) }))";
  const options = `{ rows: ${rows}, height: 300, paging: "all", columns: [{ key: "name", title: "이름", width: 200 }] }`;
  const { one, other } = await pair(page, server, `() => [${options}, ${options}]`);
  const states = () => page.evaluate(() => [window.one, window.other].map((grid) => { const { search, selection, layout } = grid.getState(); return [search, selection.keys, layout.columns.widths.name ?? null]; }));
  await page.evaluate(() => {
    for (const [name, grid] of Object.entries({ one: window.one, other: window.other })) for (const event of ["select", "query", "layout"]) grid.on(event, () => window.log.push(`${name}.${event}`));
    window.link = window.omgr.linkGrids(window.one, window.other, { select: true, both: true, events: ["select"] });
    window.other.on("linked", ({ event }) => window.log.push(`linked.${event.name}`));
  });
  await one.check("r2");
  expect(await page.evaluate(() => window.log)).toEqual(["one.select", "other.select", "linked.select"]);
  await other.check("r3");
  await page.evaluate(() => { window.one.setSearch("이름 2"); window.one.setColumnWidth("name", 333); });
  await expect.poll(states).toEqual([["이름 2", [], 333], ["", [], null]]);
  await page.evaluate(() => { window.link.unlink(); window.log.length = 0; window.link = window.omgr.linkGrids(window.one, window.other, { search: true, widths: true, both: true }); });
  await expect.poll(states).toEqual([["이름 2", [], 333], ["이름 2", [], 333]]);
  await page.evaluate(() => { window.log.length = 0; window.other.setSearch(""); });
  await expect.poll(async () => (await states())[0][0]).toBe("");
  await page.evaluate(() => window.other.setColumnWidth("name", 250));
  await expect.poll(async () => (await states())[0][2]).toBe(250);
  await one.check("r5");
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => window.log)).toEqual(["other.query", "one.query", "other.layout", "one.layout", "one.select"]);
  expect((await states()).map(([, keys]) => keys)).toEqual([["r5"], []]);
});

test("스크롤을 맞추고 상대의 끝에 닿아도 되돌아오지 않는다", async ({ page, server, traffic }) => {
  const options = (count) => `{ rows: Array.from({ length: ${count} }, (_, at) => ({ id: "r" + (at + 1) })), height: 300, paging: "all", columns: [{ key: "id", title: "키" }] }`;
  const { one, other } = await pair(page, server, `() => [${options(300)}, ${options(100)}]`);
  await page.evaluate(() => window.omgr.linkGrids(window.one, window.other, { scroll: true, both: true }));
  const top = (grid) => grid.element.evaluate((element) => {
    const edge = element.querySelector("thead").getBoundingClientRect().bottom;
    return [...element.querySelectorAll("tbody tr[data-key]")].find((row) => row.getBoundingClientRect().bottom > edge + 1)?.dataset.key;
  });
  const roll = (grid, y) => grid.element.evaluate((element, to) => { element.querySelector(".omgr-scroll").scrollTop = to; }, y);
  await roll(one, 38 * 40);
  await expect.poll(() => top(other)).toBe("r41");
  await page.waitForTimeout(600);
  await roll(one, 38 * 97);
  await expect.poll(() => other.keys()).toContain("r100");
  await page.waitForTimeout(600);
  expect(await top(one)).toBe("r98");
  // 상대에 없는 행이면 제자리에 둔다.
  const before = await top(other);
  await roll(one, 38 * 200);
  await page.waitForTimeout(200);
  expect(await top(other)).toBe(before);
});

const STORE = `() => {
  const store = (place, more = {}) => ({ rows: ["1", "2", "3"].map((n) => ({ id: place + n, name: place + n, n: Number(n) })), columns: [{ key: "name", title: "이름", editable: true, rules: { required: true } }, { key: "n", title: "수", type: "number", editable: true }],
    editing: { when: "manual", rows: { add: true, remove: true }, save: (batch) => (window[place + "Save"] ?? ((given) => ({ results: given.changes.map(({ key, kind }) => ({ key, status: "saved", ...(kind === "new" ? { newKey: "새-" + (window.count = (window.count ?? 0) + 1) } : {}) })) })))(batch) }, ...more });
  return [store("가"), store("나")];
}`;
const move = (page, keys, options = { move: true }) => page.evaluate(async ([given, how]) => {
  window.result = await window.omgr.transferRows(window.one, window.other, given, how);
  const { status, done, failed, left } = window.result;
  return { status, done: done.map(({ from }) => from), failed: failed.map(({ key, code }) => [key, code]), left: left.map(({ key, code }) => [key, code]) };
}, [keys, options]);

test("복사하면 원본이 남고, 옮기면 상대가 저장한 뒤에 지운다", async ({ page, server, traffic }) => {
  const { one, other } = await pair(page, server, STORE);
  expect(await move(page, ["가1"], {})).toEqual({ status: "done", done: ["가1"], failed: [], left: [] });
  expect(await one.keys()).toHaveLength(3);
  await expect(other.element).toContainText("가1");
  await page.evaluate(() => window.one.setCells([{ key: "가3", column: "n", value: 33 }]));
  expect(await move(page, ["가2", "가3", "없음"])).toEqual({ status: "partial", done: ["가2", "가3"], failed: [["없음", "ROW_NOT_FOUND"]], left: [] });
  await expect.poll(() => one.keys()).toEqual(["가1"]);
  expect(await page.evaluate(() => window.other.getRow("새-3"))).toMatchObject({ name: "가3", n: 33 });
  expect(await page.evaluate(() => [window.one.getChanges(), window.other.getChanges()])).toEqual([[], []]);
});

test("상대가 저장하지 못하면 원본을 두고 상대에 더한 행을 거둔다. 다른 변경은 저장하지 않는다", async ({ page, server, traffic }) => {
  const { one, other } = await pair(page, server, STORE);
  await page.evaluate(() => {
    window.other.setCells([{ key: "나1", column: "n", value: 7 }]);
    window.나Save = ({ changes }) => { window.log.push(changes.map(({ kind }) => kind)); return { results: changes.map(({ key, values }) => (values.n === 2 ? { key, status: "failed", errors: [{ message: "받지 않습니다." }] } : { key, status: "saved", newKey: `새-${values.n}` })) }; };
  });
  expect(await move(page, ["가1", "가2"])).toEqual({ status: "partial", done: ["가1"], failed: [["가2", "VALUE_INVALID"]], left: [] });
  await expect.poll(() => one.keys()).toEqual(["가2", "가3"]);
  expect(await page.evaluate(() => [window.log, window.other.getChanges().map(({ key }) => key)])).toEqual([[["new", "new"]], ["나1"]]);
  await expect(other.element).not.toContainText("가2");
});

test("원본을 지우지 못하면 양쪽에 남았다고 알리고 지우는 일만 다시 한다", async ({ page, server, traffic }) => {
  const { one, other } = await pair(page, server, STORE);
  await page.evaluate(() => { window.가Save = ({ changes }) => ({ results: changes.map(({ key }) => ({ key, status: "failed", code: "SERVER_ERROR" })) }); });
  expect(await move(page, ["가1"])).toEqual({ status: "partial", done: [], failed: [], left: [["가1", "SERVER_ERROR"]] });
  expect(await other.keys()).toHaveLength(4);
  await page.evaluate(() => { window.가Save = undefined; });
  expect(await page.evaluate(async () => { const { status, done } = await window.result.retry(); return [status, done.map(({ from }) => from)]; })).toEqual(["done", ["가1"]]);
  await expect.poll(() => one.keys()).toEqual(["가2", "가3"]);
  expect(await other.keys()).toHaveLength(4);
});

test("상대의 답을 잃으면 거두지 않고 이어서 확인하며, 두 번 눌러도 한 번만 옮긴다", async ({ page, server, traffic }) => {
  const { one, other } = await pair(page, server, STORE);
  await page.evaluate(() => { window.나Save = () => { throw Object.assign(new Error(), { code: "NETWORK_ERROR" }); }; });
  expect(await move(page, ["가1"])).toEqual({ status: "partial", done: [], failed: [], left: [["가1", "SAVE_UNKNOWN"]] });
  expect(await one.keys()).toHaveLength(3);
  await page.evaluate(() => { window.나Save = undefined; });
  expect(await page.evaluate(async () => (await window.result.retry()).status)).toBe("done");
  await expect.poll(() => one.keys()).toEqual(["가2", "가3"]);
  const both = await page.evaluate(async () => (await Promise.all([1, 2].map(() => window.omgr.transferRows(window.one, window.other, ["가2"], { move: true })))).map(({ status, done }) => [status, done.length]));
  expect(both).toEqual([["done", 1], ["done", 0]]);
  await expect.poll(async () => (await other.keys()).length).toBe(5);
});

test("볼 수 없거나 가린 값이 있으면 옮기지 않고, 복사할 때는 그 값을 뺀다", async ({ page, server, traffic }) => {
  const { one } = await pair(page, server, `() => { const [one, other] = (${STORE})(); one.columns[0] = { ...one.columns[0], mask: "name" }; return [one, other]; }`);
  expect(await move(page, ["가1"])).toEqual({ status: "failed", done: [], failed: [["가1", "VALUE_HIDDEN"]], left: [] });
  expect(await one.keys()).toHaveLength(3);
  const copied = await page.evaluate(async () => (await window.omgr.transferRows(window.one, window.other, ["가1"], { map: (row) => { window.log.push(row); return { ...row, name: "이름 없음" }; } })).status);
  expect([copied, await page.evaluate(() => window.log)]).toEqual(["done", [{ n: 1 }]]);
  await page.evaluate(() => window.one.setPermissions({ copy: false }));
  expect(await page.evaluate(() => window.omgr.transferRows(window.one, window.other, ["가2"]).catch(({ code }) => code))).toBe("ACCESS_DENIED");
});

test("두 창고 예제에서 단추로 옮긴다", async ({ page, server, traffic }) => {
  const { west, east } = await open(page, server);
  await west.check("west-1");
  await west.check("west-2");
  await page.getByRole("button", { name: "동쪽으로 옮기기" }).click();
  await expect(page.locator("#message")).toHaveText("2개를 옮겼습니다.");
  await expect(west.row("west-1")).toHaveCount(0);
  await expect(east.element).toContainText("가상 물품 01");
});

test("다른 쪽에 있거나 한 번에 넣을 수 없을 만큼 많은 행도 순서대로 모두 옮긴다", async ({ page, server, traffic }) => {
  const { one, other } = await pair(page, server, `() => {
    const [given, target] = (${STORE})();
    given.rows = Array.from({ length: 45 }, (_, at) => ({ id: "가" + (at + 1), name: "가" + (at + 1), n: at + 1 }));
    return [{ ...given, pageSize: 10, pageSizes: [10] }, { ...target, height: 260, view: "scroll" }];
  }`);
  await other.settle();
  const keys = Array.from({ length: 23 }, (_, at) => `가${at + 5}`);
  expect(await move(page, keys)).toEqual({ status: "done", done: keys, failed: [], left: [] });
  await expect.poll(() => page.evaluate(() => window.one.getState().total ?? null)).not.toBe(45);
  expect(await page.evaluate(() => window.one.getRow("가5"))).toBeNull();
  await one.settle();
  expect(await one.keys()).toEqual(["가1", "가2", "가3", "가4", ...Array.from({ length: 6 }, (_, at) => `가${at + 28}`)]);
  await expect.poll(() => page.evaluate(() => window.other.getRow(window.result.done[0].to)?.name)).toBe("가5");
});

test("저장하는 사이 원본이 다른 쪽을 보이면 지웠다고 하지 않고, 원본을 다시 세워도 이어서 지운다", async ({ page, server, traffic }) => {
  const { one } = await pair(page, server, `() => {
    const [given, target] = (${STORE})();
    window.stored = Array.from({ length: 6 }, (_, at) => ({ id: "가" + (at + 1), name: "가" + (at + 1), n: at + 1 }));
    const { rows, ...rest } = given;
    return [{ ...rest, pageSize: 3, pageSizes: [3], loadPage: async ({ page, pageSize }) => ({ rows: window.stored.slice((page - 1) * pageSize, page * pageSize), total: window.stored.length, page, pageSize, resultId: "r" }) }, target];
  }`);
  await page.evaluate(() => {
    window.가Save = ({ changes }) => { window.stored = window.stored.filter(({ id }) => !changes.some(({ key }) => key === id)); return { results: changes.map(({ key }) => ({ key, status: "saved" })) }; };
    window.나Save = async ({ changes }) => { await new Promise((resolve) => { window.answer = resolve; }); return { results: changes.map(({ key }) => ({ key, status: "saved", newKey: `새-${key}` })) }; };
    window.moving = window.omgr.transferRows(window.one, window.other, ["가1"], { move: true });
  });
  await expect.poll(() => page.evaluate(() => typeof window.answer)).toBe("function");
  await one.goto(2);
  await one.settle();
  expect(await page.evaluate(async () => { window.answer(); const { status, left, done } = await window.moving; return [status, left, done]; })).toEqual(["partial", [{ key: "가1", code: "ROW_NOT_FOUND" }], []]);
  await page.evaluate(() => window.one.setOptions({ density: "compact" }));
  await one.goto(1);
  await one.settle();
  expect(await page.evaluate(async () => { const { status, left, done } = await (await window.moving).retry(); return [status, left, done.map(({ from }) => from), window.stored.length]; })).toEqual(["done", [], ["가1"], 5]);
});

test("상위 표를 다시 세워도 어느 행의 내역인지 보이고, 떼어 둔 하위는 다시 붙일 때 따라온다", async ({ page, server, traffic }) => {
  const { customers, contracts } = await open(page, server);
  await cell(customers, "cu-4").click();
  await contracts.settle();
  await customers.element.evaluate((grid) => grid.setOptions({ density: "compact" }));
  await customers.settle();
  await expect(customers.row("cu-4")).toHaveAttribute("aria-current", "true");
  expect(await contracts.keys()).toHaveLength(3);
  await contracts.element.evaluate((grid) => { window.away = [grid, grid.parentElement]; grid.remove(); });
  await cell(customers, "cu-3").click();
  await expect(customers.row("cu-3")).toHaveAttribute("aria-current", "true");
  await page.evaluate(() => window.away[1].append(window.away[0]));
  await expect.poll(() => contracts.keys()).toEqual(["cu-3-ct-1", "cu-3-ct-2"]);
});
