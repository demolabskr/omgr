// 계층형 표. 앞은 브라우저 처리, 뒤는 필요한 하위 행만 받는 서버 처리다.
import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import { expect, Grid, test } from "./fixtures.mjs";

async function make(page, server, options, before = "") {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([text, before]) => {
    const { createGrid } = await import("omgr");
    document.body.innerHTML = '<main id="box"></main>';
    Object.assign(document.querySelector("#box").style, { width: "1100px", maxWidth: "none", margin: 0, padding: 0 });
    Object.assign(window, { calls: [], events: [] });
    new Function(before)();
    window.grid = await createGrid(document.querySelector("#box"), new Function(`return (${text})`)());
    window.grid.on("expand", ({ source, key, open }) => { events.push(`${source}:${key}:${open}`); });
  }, [options, before]);
  const grid = new Grid(page);
  await grid.settle();
  return grid;
}

const run = (page, code, ...args) => page.evaluate(code, ...args);
const columns = '[{ key: "name", title: "이름", searchable: true }, { key: "qty", title: "수량", type: "number" }]';
const local = (rows, tree, extra = "") => `{ rows: ${rows}, rowKey: "id", label: "자료", pageSize: 10, columns: ${columns}, tree: ${tree}, ${extra} }`;
/** 문구 → 필기구 → 연필과 다른 가지 */
const GOODS = `[
  { id: "1", name: "문구", up: null, qty: 1 }, { id: "2", name: "필기구", up: "1", qty: 5 }, { id: "3", name: "연필", up: "2", qty: 7 },
  { id: "4", name: "종이", up: "1", qty: 3 }, { id: "5", name: "가구", up: null, qty: 9 }, { id: "6", name: "의자", up: "5", qty: 2 },
]`;
/** 최상위 10행마다 하위 10행 */
const HUNDRED = `Array.from({ length: 10 }, (_, a) => [{ id: "r" + a, name: "상위 " + a, qty: a }, ...Array.from({ length: 10 }, (_, b) => ({ id: "r" + a + "-" + b, up: "r" + a, name: "하위 " + a + "-" + b, qty: b }))]).flat()`;

/** 부모마다 하위 행을 나눠 주는 서버. 부른 내용은 calls에 남는다. */
const SERVER = `
  window.data = ${HUNDRED};
  window.slow = 0; window.broken = new Set();
  const childrenOf = (key) => data.filter(({ up = null }) => up === key);
  const node = (row) => ({ parent: row.up ?? null, children: childrenOf(row.id).length, leaves: Math.max(childrenOf(row.id).length, 1) });
  const deep = (rows, depth) => rows.flatMap((row) => [row, ...(depth === null || depth > 1 ? deep(childrenOf(row.id), depth === null ? null : depth - 1) : [])]);
  const pick = (rows, total) => ({ rows: rows.map((row) => ({ ...row })), nodes: rows.map(node), total });
  const wait = (signal) => new Promise((done) => setTimeout(done, slow));
  window.link = { rowKey: "id", label: "자료", pageSize: 10, columns: ${columns},
    loadPage: async ({ page, pageSize, tree, search }) => {
      calls.push({ page, tree, search });
      const roots = childrenOf(null).filter(({ name }) => name.includes(search) || search === "");
      return { ...pick(deep(roots.slice((page - 1) * pageSize, page * pageSize), tree.depth), roots.length), matched: data.length, page, pageSize, resultId: "r" + calls.length };
    } };
  window.kids = {
    loadChildren: async ({ parentKey, offset, limit, depth }) => {
      calls.push({ parentKey, offset, limit });
      await wait();
      if (broken.has(parentKey)) throw Object.assign(new Error(), { code: "NETWORK_ERROR" });
      const all = childrenOf(parentKey);
      return pick(window.lying ? [] : deep(all.slice(offset, offset + limit), depth), all.length);
    },
    loadLeaves: async ({ parentKeys, keys }) => {
      calls.push({ parentKeys, keys });
      const wanted = data.filter(({ id, up }) => childrenOf(id).length === 0 && !window.hidden?.includes(id) && (keys ? keys.includes(id) : parentKeys === null || parentKeys.includes(up) || parentKeys.includes(id)));
      return { leaves: wanted.map(({ id, up }) => ({ key: id, parents: up ? [up] : [] })) };
    },
  };`;
const remote = (tree = "", extra = "") => `{ ...link, tree: { ...kids, ${tree} }, ${extra} }`;

const twisty = (grid, key) => grid.row(key).locator(".omgr-twisty");
const box = (grid, key) => grid.row(key).getByRole("checkbox");
const cell = (grid, key, column) => grid.row(key).locator("td").nth(column);
const names = (grid) => grid.rows.locator(".omgr-tree-text").allTextContents();
const children = (page) => run(page, () => calls.filter(({ parentKey }) => parentKey).map(({ parentKey, offset, limit }) => `${parentKey}:${offset}:${limit}`));

async function save(page, format) {
  await page.getByRole("button", { name: "파일로 내보내기" }).click();
  await page.getByRole("radio", { name: format }).check();
  const [file] = await Promise.all([page.waitForEvent("download"), page.locator(".omgr-export .omgr-primary").click()]);
  return readFile(await file.path());
}

test("깊이에 상한이 없고, 정하면 그 단계에서 멈추고, 순환하는 행은 최상위에 둔다", async ({ page, server }) => {
  const deep = 'Array.from({ length: 21 }, (_, at) => ({ id: "d" + at, up: at ? "d" + (at - 1) : null, name: "단계 " + (at + 1), qty: at }))';
  let grid = await make(page, server, local(deep, '{ parent: "up" }', "pageSize: 50,"));
  await expect(grid.rows).toHaveCount(1);
  await run(page, () => grid.expandAll());
  await expect(grid.rows).toHaveCount(21);
  await expect(grid.row("d20")).toHaveAttribute("aria-level", "21");

  grid = await make(page, server, local(deep, '{ parent: "up", maxDepth: 3, expanded: true }'));
  expect(await grid.keys()).toEqual(["d0", "d1", "d2"]);
  await expect(twisty(grid, "d2")).toHaveCount(0);
  await expect(grid.row("d2").locator(".omgr-tree-count")).toHaveText("1");
  expect(await run(page, () => grid.expandRow("d2"))).toBe(false);

  const loop = '[{ id: "a", up: "c", name: "가" }, { id: "b", up: "a", name: "나" }, { id: "c", up: "b", name: "다" }, { id: "self", up: "self", name: "나 자신" }, { id: "lost", up: "없음", name: "길 잃음" }, { id: "ok", up: "lost", name: "정상" }]';
  grid = await make(page, server, local(loop, '{ parent: "up", expanded: true }'));
  expect((await grid.keys()).sort()).toEqual(["a", "b", "c", "lost", "ok", "self"]);
  await expect(page.locator(".omgr-tree-note")).toContainText("5건을 맨 위 단계에");
});

test("세 가지 자료 모양이 같은 계층이 되고, 이름이 같은 행도 따로 고른다", async ({ page, server }) => {
  const shapes = [
    ['[{ id: "1", boss: null, name: "문구" }, { id: "2", boss: "1", name: "같은 이름" }, { id: "3", boss: "1", name: "같은 이름" }]', '{ parent: "boss", expanded: true }'],
    ['[{ id: "1", name: "문구", items: [{ id: "2", name: "같은 이름" }, { id: "3", name: "같은 이름" }] }]', '{ children: "items", expanded: true }'],
    ['[{ id: "1", at: "문구", name: "문구" }, { id: "2", at: "문구>가", name: "같은 이름" }, { id: "3", at: "문구>나", name: "같은 이름" }]', '{ path: "at", separator: ">", expanded: true }'],
  ];
  for (const [rows, tree] of shapes) {
    const grid = await make(page, server, local(rows, tree));
    expect(await grid.rows.evaluateAll((list) => list.map((row) => [row.dataset.key, row.getAttribute("aria-level")]))).toEqual([["1", "1"], ["2", "2"], ["3", "2"]]);
    await box(grid, "2").click();
    expect((await grid.state()).selection.keys).toEqual(["2"]);
    // 다시 붙여도 관계가 남는다.
    await run(page, () => { document.querySelector("main").append(grid); });
    await grid.settle();
    await expect(grid.row("3")).toHaveAttribute("aria-level", "2");
  }
});

test("펼친 부모의 하위 행만 요청하고, 접었다 펼치거나 이어 받아도 되풀이하지 않는다", async ({ page, server }) => {
  const grid = await make(page, server, remote("childPageSize: 4"), SERVER);
  expect(await children(page)).toEqual([]);
  await twisty(grid, "r1").click();
  await expect(grid.rows).toHaveCount(14);
  const more = page.getByRole("button", { name: "6건 더 보기" });
  await more.click();
  await expect(grid.rows).toHaveCount(18);
  await page.getByRole("button", { name: "2건 더 보기" }).click();
  await expect(grid.rows).toHaveCount(20);
  await expect(page.locator(".omgr-tree-end")).toHaveCount(0);
  await twisty(grid, "r1").click();
  await expect(grid.rows).toHaveCount(10);
  await twisty(grid, "r1").click();
  await expect(grid.rows).toHaveCount(20);
  expect(await children(page)).toEqual(["r1:0:4", "r1:4:4", "r1:8:2"]);
  expect(new Set(await grid.keys()).size).toBe(20);
  expect(await run(page, () => calls.filter(({ tree }) => tree).length)).toBe(1);
  // 새로 고치면 보던 만큼 다시 받는다.
  await run(page, () => { grid.refresh(); });
  await expect.poll(() => children(page)).toEqual(["r1:0:4", "r1:4:4", "r1:8:2", "r1:0:10"]);
  await expect(grid.rows).toHaveCount(20);

  for (const [load, asked] of [['"all"', null], ["2", 2]]) {
    const all = await make(page, server, remote(`load: ${load}, expanded: 1`), SERVER);
    await expect(all.rows).toHaveCount(110);
    expect(await children(page)).toEqual([]);
    expect(await run(page, () => calls[0].tree.depth)).toBe(asked);
  }
});

test("한 가지가 늦거나 실패해도 나머지는 그대로 쓴다", async ({ page, server }) => {
  const grid = await make(page, server, remote(), `${SERVER} slow = 400; broken.add("r2");`);
  await twisty(grid, "r2").click();
  await expect(twisty(grid, "r2")).toHaveAttribute("aria-busy", "true");
  await expect(grid.element).toHaveAttribute("data-status", "ready");
  await twisty(grid, "r3").click();
  await expect(page.locator(".omgr-tree-end")).toContainText("하위 행을 불러오지 못했습니다.");
  await expect(grid.row("r3-0")).toBeVisible();
  await run(page, () => { broken.clear(); });
  await page.getByRole("button", { name: "다시 시도" }).click();
  await expect(grid.row("r2-0")).toBeVisible();
  await expect(page.locator(".omgr-tree-end")).toHaveCount(0);
});

test("모두, 단계까지, 한 가지를 펼치고 상태를 되돌린다", async ({ page, server }) => {
  let grid = await make(page, server, local(GOODS, '{ parent: "up", icon: ({ depth, count, open }) => (count ? (open ? "열림" : "닫힘") : "점") + depth }', 'contextMenu: true,'));
  await expect(grid.row("1").locator(".omgr-tree-icon")).toHaveText("닫힘0");
  await page.getByRole("button", { name: "모두 펼치기" }).click();
  await expect(grid.rows).toHaveCount(6);
  await expect(grid.row("1").locator(".omgr-tree-icon")).toHaveText("열림0");
  await expect(grid.row("1").locator(".omgr-tree-count")).toHaveText("2");
  await run(page, () => grid.expandAll({ depth: 1 }));
  expect(await grid.keys()).toEqual(["1", "2", "4", "5", "6"]);
  await page.getByRole("button", { name: "모두 접기" }).click();
  expect(await grid.keys()).toEqual(["1", "5"]);
  await grid.row("1").click({ button: "right" });
  await page.getByRole("menuitem", { name: "하위 행" }).click();
  await page.getByRole("menuitem", { name: "아래까지 모두 펼치기" }).click();
  expect(await grid.keys()).toEqual(["1", "2", "3", "4", "5"]);
  const state = await grid.state();
  expect(state.tree).toEqual({ depth: 0, except: ["1", "2"] });
  expect(await run(page, () => events)).toEqual(["user:null:true", "api:null:true", "user:null:false", "user:1:true"]);

  grid = await make(page, server, local(GOODS, '{ parent: "up" }', `initialState: ${JSON.stringify(state)},`));
  expect(await grid.keys()).toEqual(["1", "2", "3", "4", "5"]);
  grid = await make(page, server, local(GOODS, '{ parent: "up", accordion: true }'));
  await twisty(grid, "1").click();
  await expect(grid.row("4")).toBeVisible();
  await twisty(grid, "5").click();
  await expect(grid.row("4")).toHaveCount(0);
  expect(await grid.keys()).toEqual(["1", "5", "6"]);
});

test("한도에 닿으면 멈추고 다음 행을 요청하지 않으며, 이어서 펼친다", async ({ page, server }) => {
  const grid = await make(page, server, remote("expandLimit: 50"), SERVER);
  await page.getByRole("button", { name: "모두 펼치기" }).click();
  await expect(page.locator(".omgr-tree-note")).toContainText("50건까지만 펼쳤습니다");
  await expect(grid.rows).toHaveCount(60);
  expect(await run(page, () => calls.filter(({ parentKey }) => parentKey).reduce((sum, { limit }) => sum + limit, 0))).toBe(50);
  await page.getByRole("button", { name: "이어서 펼치기" }).click();
  await expect(grid.rows).toHaveCount(110);
  await expect(page.locator(".omgr-tree-note")).toBeHidden();

  const own = await make(page, server, local(HUNDRED, '{ parent: "up", expandLimit: 50 }'));
  await page.getByRole("button", { name: "모두 펼치기" }).click();
  await expect(own.rows).toHaveCount(60);
  await expect(page.locator(".omgr-tree-note")).toContainText("50건까지만");
});

test("네 가지 쪽 기준", async ({ page, server }) => {
  let grid = await make(page, server, local(HUNDRED, '{ parent: "up", expanded: true }'));
  await expect(grid.rows).toHaveCount(110);
  await expect(grid.pager).toContainText("/ 1쪽");
  await expect(page.locator(".omgr-count, .omgr-summary").first()).toContainText("최상위 10건 중 1–10건 · 전체 110건");

  grid = await make(page, server, local(HUNDRED, '{ parent: "up", expanded: true, page: "rows" }'));
  await expect(grid.rows).toHaveCount(10);
  await expect(grid.pager).toContainText("/ 11쪽");

  grid = await make(page, server, local(HUNDRED, '{ parent: "up", expanded: true, page: "children", childPageSize: 5 }'));
  await expect(grid.rows).toHaveCount(60);
  await page.getByRole("button", { name: "다음 하위 행" }).first().click();
  await expect(grid.row("r0-5")).toBeVisible();
  await expect(grid.row("r0-0")).toHaveCount(0);
  await expect(grid.row("r1-0")).toBeVisible();
  await expect(page.locator(".omgr-tree-end").nth(0)).toContainText("2 / 2쪽");
  await expect(page.locator(".omgr-tree-end").nth(1)).toContainText("1 / 2쪽");
  await expect(page.getByRole("button", { name: "다음 하위 행" }).first()).toBeDisabled();

  grid = await make(page, server, local(HUNDRED, '{ parent: "up", expanded: true }', 'paging: "all", height: 400,'));
  await expect(grid.pager).toHaveCount(0);
  await expect(grid.element).toContainText("총 110건");
  await run(page, () => { document.querySelector(".omgr-scroll").scrollTop = 1e6; });
  await expect(grid.row("r9-9")).toBeVisible();
  expect(await grid.rows.count()).toBeLessThan(60);

  grid = await make(page, server, remote('page: "children", childPageSize: 5'), SERVER);
  await twisty(grid, "r0").click();
  await twisty(grid, "r1").click();
  await page.getByRole("button", { name: "다음 하위 행" }).first().click();
  await expect(grid.row("r0-5")).toBeVisible();
  await expect(grid.row("r1-0")).toBeVisible();
  expect(await children(page)).toEqual(["r0:0:5", "r1:0:5", "r0:5:5"]);
});

test("따로, 보이는 하위 행, 모든 하위 행을 고른다", async ({ page, server }) => {
  const picked = async (grid) => (await grid.state()).selection.keys.length;
  let grid = await make(page, server, remote("childPageSize: 3"), SERVER);
  await twisty(grid, "r0").click();
  await box(grid, "r0").click();
  expect(await picked(grid)).toBe(1);

  grid = await make(page, server, remote('childPageSize: 3, select: "shown"'), SERVER);
  await twisty(grid, "r0").click();
  await box(grid, "r0").click();
  await expect.poll(() => picked(grid)).toBe(3);
  await expect(box(grid, "r0")).toBeChecked();
  // 접힌 행을 고르면 펼쳐 보인 뒤 고른다.
  await box(grid, "r1").click();
  await expect(grid.row("r1-0")).toBeVisible();
  await expect.poll(() => picked(grid)).toBe(6);

  grid = await make(page, server, remote('childPageSize: 3, select: "all"'), SERVER);
  await twisty(grid, "r0").click();
  await box(grid, "r0").click();
  await expect.poll(() => picked(grid)).toBe(10);
  await expect(box(grid, "r0")).toBeChecked();
  await expect(page.locator(".omgr-foot, .omgr-summary").filter({ hasText: "10건 선택" }).first()).toBeVisible();
  await box(grid, "r0-1").click();
  await expect(box(grid, "r0")).not.toBeChecked();
  expect(await box(grid, "r0").evaluate((input) => input.indeterminate)).toBe(true);
  await box(grid, "r0").click();
  await expect.poll(() => picked(grid)).toBe(10);
  await box(grid, "r0").click();
  await expect.poll(() => picked(grid)).toBe(0);
  expect(await box(grid, "r0").evaluate((input) => input.indeterminate)).toBe(false);
  // 권한이 없는 행은 서버가 빼고 준다.
  await run(page, () => { window.hidden = ["r2-9"]; });
  await box(grid, "r2").click();
  await expect.poll(() => picked(grid)).toBe(9);
});

test("브라우저 처리의 전체 선택과 머리글, 돌아온 선택", async ({ page, server }) => {
  let grid = await make(page, server, local(HUNDRED, '{ parent: "up", select: "all" }'));
  const head = page.locator("thead input[type=checkbox]");
  await box(grid, "r3").click();
  expect((await grid.state()).selection.keys).toHaveLength(10);
  expect(await head.evaluate((input) => input.indeterminate)).toBe(true);
  await head.click();
  expect((await grid.state()).selection.keys).toHaveLength(100);
  await expect(head).toBeChecked();
  await twisty(grid, "r3").click();
  await box(grid, "r3-0").click();
  expect(await box(grid, "r3").evaluate((input) => input.indeterminate)).toBe(true);

  // 다른 화면에서 돌아왔을 때는 어느 가지의 행인지 서버에 묻는다.
  const state = { version: 2, search: "", filters: {}, condition: null, sort: [], page: 1, pageSize: 10, selection: { all: false, keys: ["r5-3"] } };
  grid = await make(page, server, remote('select: "all"', `verifySelection: async ({ keys }) => keys, initialState: ${JSON.stringify(state)},`), SERVER);
  await expect.poll(() => box(grid, "r5").evaluate((input) => input.indeterminate)).toBe(true);
  expect(await run(page, () => calls.filter(({ keys }) => keys).length)).toBe(1);
});

test("찾은 행의 세 가지 표시와 검색을 지운 뒤의 펼침", async ({ page, server }) => {
  const shown = async (match) => {
    const grid = await make(page, server, local(GOODS, `{ parent: "up", match: "${match}" }`));
    await twisty(grid, "5").click();
    await grid.find("필기구");
    await expect(grid.element).toContainText("총 1건");
    return grid;
  };
  let grid = await shown("only");
  expect(await names(grid)).toEqual(["필기구"]);
  grid = await shown("subtree");
  expect(await names(grid)).toEqual(["문구", "필기구", "연필"]);
  grid = await shown("path");
  expect(await names(grid)).toEqual(["문구", "필기구"]);
  await expect(grid.row("1")).toHaveClass(/omgr-tree-path/);
  await expect(grid.row("2")).not.toHaveClass(/omgr-tree-path/);
  await expect(grid.row("2").locator("mark")).toHaveText("필기구");
  await twisty(grid, "1").click();
  expect(await names(grid)).toEqual(["문구"]);
  expect((await grid.state()).tree).toEqual({ depth: 0, except: ["5"] });
  await page.getByRole("button", { name: "초기화" }).click();
  await expect(grid.rows).toHaveCount(3);
  expect(await grid.keys()).toEqual(["1", "5", "6"]);
});

test("형제끼리, 최상위만, 하위만, 계층별, 전체와 받은 순서", async ({ page, server }) => {
  const rows = '[{ id: "a", up: null, name: "A", qty: 2 }, { id: "a1", up: "a", name: "A1", qty: 9 }, { id: "a2", up: "a", name: "A2", qty: 1 }, { id: "b", up: null, name: "B", qty: 5 }, { id: "b1", up: "b", name: "B1", qty: 3 }, { id: "b2", up: "b", name: "B2", qty: 4 }]';
  const order = async (sort, by = "desc") => {
    const grid = await make(page, server, local(rows, `{ parent: "up", expanded: true, sort: ${sort} }`));
    if (by) await run(page, (direction) => { grid.setSort("qty", direction); }, by);
    await grid.settle();
    return (await grid.keys()).join(" ");
  };
  expect(await order('"siblings"')).toBe("b b2 b1 a a1 a2");
  expect(await order('"roots"')).toBe("b b1 b2 a a1 a2");
  expect(await order('"children"')).toBe("a a1 a2 b b2 b1");
  expect(await order('"flat"')).toBe("a1 b b2 b1 a a2");
  expect(await order('[{ key: "qty", direction: "desc" }, { key: "qty", direction: "asc" }]', null)).toBe("b b1 b2 a a2 a1");
  const grid = await make(page, server, local(rows, '{ parent: "up", expanded: true, sort: "given" }'));
  await expect(page.locator("thead .omgr-sort")).toHaveCount(0);
  expect((await grid.keys()).join(" ")).toBe("a a1 a2 b b1 b2");
});

const ROLLUP = (rollup, digits = "") => `columns: [{ key: "name", title: "이름", searchable: true }, { key: "qty", title: "수량", type: "number", editable: true, rollup: ${rollup}, ${digits} }],`;

test("소계는 원본을 한 번씩 세고, 빈 값은 빼고 0은 넣는다", async ({ page, server }) => {
  const rows = '[{ id: "p", name: "상위", qty: 2 }, { id: "a", up: "p", name: "가", qty: null }, { id: "b", up: "p", name: "나", qty: 0 }, { id: "c", up: "p", name: "다", qty: 10 }]';
  const value = async (rollup, digits) => {
    const grid = await make(page, server, local(rows, '{ parent: "up", expanded: true }', `${ROLLUP(rollup, digits)} editing: true,`));
    return { grid, text: await cell(grid, "p", 2).textContent() };
  };
  expect((await value('"avg"')).text).toBe("5");
  expect((await value('{ kind: "sum", own: true }')).text).toBe("12");
  expect((await value('"count"')).text).toBe("2");
  const { grid, text } = await value('"sum"', "format: { maximumFractionDigits: 0 }");
  expect(text).toBe("10");
  await expect(cell(grid, "p", 2)).toHaveAttribute("title", /이 행에 적힌 값: 2/);
  // 소계는 고칠 수 없고, 하위 값을 고치면 바로 따라 바뀐다.
  expect(await run(page, () => grid.editCell("p", "qty"))).toBe(false);
  await run(page, () => { grid.setCells([{ key: "b", column: "qty", value: 4.6 }]); });
  await expect(cell(grid, "p", 2)).toHaveText("15");
  expect((await run(page, () => grid.getState())).tree.depth).toBe(null);
});

test("다섯 범위와 앱의 함수로 센 소계", async ({ page, server }) => {
  const rows = '[{ id: "p", name: "상위" }, { id: "a", up: "p", name: "중간", qty: 2 }, { id: "b", up: "a", name: "찾는 것", qty: 3 }]';
  const sum = async (rollup, { find = null, collapse = null } = {}) => {
    const grid = await make(page, server, local(rows, '{ parent: "up", expanded: true }', ROLLUP(rollup)));
    if (find) await grid.find(find);
    if (collapse) await twisty(grid, collapse).click();
    if (find) await expect(grid.element).toContainText("총 1건");
    await expect(grid.rows).toHaveCount(collapse ? 2 : 3);
    return cell(grid, "p", 2).textContent();
  };
  expect(await sum('{ kind: "sum", scope: "matched" }', { find: "찾는 것" })).toBe("3");
  expect(await sum('{ kind: "sum", scope: "descendants" }', { find: "찾는 것" })).toBe("5");
  expect(await sum('{ kind: "sum", scope: "children" }')).toBe("2");
  expect(await sum('{ kind: "sum", scope: "leaves" }')).toBe("3");
  expect(await sum('{ kind: "sum", scope: "shown" }')).toBe("5");
  expect(await sum('{ kind: "sum", scope: "shown" }', { collapse: "a" })).toBe("2");
  expect(await sum('{ kind: (values, { key }) => key === "p" ? values.reduce((a, b) => a * b, 1) : null }')).toBe("6");
});

test("접힌 하위 행까지 내보내고, 엑셀에서 묶고, JSON은 children에 담는다", async ({ page, server }) => {
  const grid = await make(page, server, local(GOODS, '{ parent: "up" }', "exporting: true, importing: true,"));
  await expect(grid.rows).toHaveCount(2);
  const json = JSON.parse(strFromU8(await save(page, "JSON")));
  expect(json).toEqual([
    { name: "문구", qty: 1, children: [{ name: "필기구", qty: 5, children: [{ name: "연필", qty: 7 }] }, { name: "종이", qty: 3 }] },
    { name: "가구", qty: 9, children: [{ name: "의자", qty: 2 }] },
  ]);
  await page.locator(".omgr-export").getByRole("button", { name: "닫기" }).click();
  const sheet = strFromU8(unzipSync(await save(page, "XLSX"))["xl/worksheets/sheet1.xml"]);
  expect([...sheet.matchAll(/<row r="(\d+)"[^>]*?(?:outlineLevel="(\d)")?[^>]*>/g)].map((row) => /outlineLevel="(\d)"/.exec(row[0])?.[1] ?? "0")).toEqual(["0", "0", "1", "2", "1", "0", "1"]);

  // 같은 파일을 다시 읽으면 하위 행도 행마다 하나씩 들어온다.
  await page.getByRole("button", { name: "파일 가져오기" }).click();
  await page.locator(".omgr-import-dialog input[type=file]").setInputFiles({ name: "goods.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(json)) });
  await expect(page.locator(".omgr-import-dialog")).toContainText("6행");
});

test("볼 수 없는 하위 행은 결과, 건수와 소계에 없다", async ({ page, server }) => {
  await page.goto(`${server}/tree.html?user=lee`);
  const grid = new Grid(page, page.locator("#places omgr-grid"));
  await grid.settle();
  await expect(grid.element).toContainText("최상위 31건 중");
  await page.goto(`${server}/tree.html`);
  await grid.settle();
  await expect(grid.element).toContainText("최상위 32건 중");
  await twisty(grid, "w02").click();
  await expect(grid.row("w02-z001")).toBeVisible();
  await expect(cell(grid, "w02", 4)).toHaveText("61");
  for (let time = 0; time < 2; time += 1) await twisty(grid, "w02").click();
  await expect(grid.rows).toHaveCount(12);
});

test("서버가 펴 주는 목록과 한 목록에서도 펼치고 접는다", async ({ page, server }) => {
  await page.goto(`${server}/tree.html`);
  const grid = new Grid(page, page.locator("#places omgr-grid"));
  await grid.settle();
  await page.locator('#paging select[name="page"]').selectOption("rows");
  await grid.settle();
  await twisty(grid, "w01").click();
  await expect(grid.row("w01-z001")).toBeVisible();
  await expect(grid.rows).toHaveCount(10);
  await expect(grid.pager).toContainText("/ 16쪽");
  await page.locator('#paging select[name="page"]').selectOption("all");
  await grid.settle();
  await twisty(grid, "w01").click();
  await expect(grid.row("w01-z001")).toBeVisible();
  await grid.element.evaluate((element) => { element.querySelector(".omgr-scroll").scrollTop = 1e6; });
  await expect(grid.row("w32")).toBeVisible();
  await twisty(grid, "w32").click();
  await expect(grid.row("w32-z001")).toBeVisible();
});

test("키보드로 펼치고 접고 상위 행으로 가며 초점이 남는다", async ({ page, server }) => {
  const grid = await make(page, server, local(GOODS, '{ parent: "up" }'));
  const where = () => run(page, () => document.activeElement.closest("tr")?.dataset.key);
  await expect(page.locator(".omgr-table")).toHaveAttribute("role", "treegrid");
  await cell(grid, "1", 1).click();
  await page.keyboard.press("ArrowRight");
  await expect(grid.row("2")).toBeVisible();
  await expect(grid.row("1")).toHaveAttribute("aria-expanded", "true");
  expect(await where()).toBe("1");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Alt+Shift+ArrowRight");
  await expect(grid.row("3")).toBeVisible();
  await expect(grid.row("3")).toHaveAttribute("aria-level", "3");
  await expect(grid.row("4")).toHaveAttribute("aria-posinset", "2");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowLeft");
  expect(await where()).toBe("2");
  await page.keyboard.press("ArrowLeft");
  await expect(grid.row("3")).toHaveCount(0);
  await page.keyboard.press("ArrowLeft");
  expect(await where()).toBe("1");
  await page.keyboard.press("ArrowLeft");
  await expect(grid.rows).toHaveCount(2);
});

test("상위 행을 지우면 하위 행 수를 알리고 함께 지운다", async ({ page, server }) => {
  const grid = await make(page, server, local(GOODS, '{ parent: "up", expanded: true }', "editing: { rows: { remove: true } },"));
  await grid.row("1").click({ button: "right" });
  await page.getByRole("menuitem", { name: "행 삭제" }).click();
  const ask = page.getByRole("dialog").filter({ hasText: "하위 행" });
  await expect(ask).toContainText("그 아래의 하위 행 3건도 함께 삭제됩니다.");
  await ask.locator(".omgr-primary, .omgr-danger").first().click();
  await expect(grid.rows).toHaveCount(2);
  expect(await grid.keys()).toEqual(["5", "6"]);
});

test("복사에는 개수와 아이콘이 들지 않는다", async ({ page, server, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const grid = await make(page, server, local(GOODS, '{ parent: "up", icon: () => "📦" }'));
  await cell(grid, "1", 1).click();
  await page.keyboard.press("ControlOrMeta+c");
  expect(await run(page, () => navigator.clipboard.readText())).toBe("문구");
});

test("저장한 보기에 펼침이 남고, 설정을 처음으로 돌리면 접힌다", async ({ page, server }) => {
  const grid = await make(page, server, local(GOODS, '{ parent: "up" }', 'views: {}, storage: { user: "u", menu: "tree" },'));
  await twisty(grid, "1").click();
  await expect(grid.rows).toHaveCount(4);
  const id = await run(page, async () => (await grid.saveView({ name: "펼친 보기" })).id);
  await page.getByRole("button", { name: "모두 접기" }).click();
  await expect(grid.rows).toHaveCount(2);
  await run(page, (view) => grid.applyView(view), id);
  await expect(grid.rows).toHaveCount(4);
  await run(page, () => { grid.resetAll(); });
  await expect(grid.rows).toHaveCount(2);
});

test("한 목록에서도 그리지 않은 하위 행까지 센다", async ({ page, server }) => {
  const picked = async (grid) => (await grid.state()).selection.keys.length;
  const head = page.locator("thead input[type=checkbox]");
  for (const [select, first, all] of [["all", 10, 100], ["shown", 10, 20]]) {
    const grid = await make(page, server, local(HUNDRED, `{ parent: "up", select: "${select}" }`, 'paging: "all", height: 300,'));
    await twisty(grid, "r1").click();
    await twisty(grid, "r0").click();
    await box(grid, "r0").click();
    await expect.poll(() => picked(grid)).toBe(first);
    await expect(box(grid, "r0")).toBeChecked();
    await head.click();
    await expect.poll(() => picked(grid)).toBe(all);
    await expect(head).toBeChecked();
    await head.click();
    await expect.poll(() => picked(grid)).toBe(0);
  }
  await page.goto(`${server}/tree.html`);
  const grid = new Grid(page, page.locator("#places omgr-grid"));
  await grid.settle();
  await page.locator('#paging select[name="page"]').selectOption("all");
  await grid.settle();
  await box(grid, "w02").click();
  await expect.poll(() => picked(grid)).toBe(3);
  await expect(box(grid, "w02")).toBeChecked();
  await twisty(grid, "w02").click();
  await expect(box(grid, "w02-z002")).toBeChecked();
});

test("서버가 가린 셀에는 소계를 겹쳐 보이지 않는다", async ({ page, server }) => {
  const grid = await make(page, server, `{ ...link, columns: [{ key: "name", title: "이름" }, { key: "qty", title: "수량", type: "number", rollup: "sum" }], tree: kids,
    loadPage: async (request) => {
      const answer = await link.loadPage(request);
      answer.nodes.forEach((node) => { node.rollup = { qty: 45 }; });
      answer.rows.forEach((row) => { if (row.id === "r1") row.qty = "**"; });
      return { ...answer, masked: { r1: ["qty"] } };
    } }`, SERVER);
  await expect(cell(grid, "r0", 2)).toHaveText("45");
  await expect(cell(grid, "r0", 2)).toHaveClass(/omgr-rollup/);
  await expect(cell(grid, "r1", 2)).toHaveText("**");
  await expect(cell(grid, "r1", 2)).not.toHaveClass(/omgr-rollup/);
});

test("하위 자료가 줄어도 있는 쪽을 보이고 되풀이해 묻지 않는다", async ({ page, server }) => {
  const grid = await make(page, server, remote('page: "children", childPageSize: 4'), SERVER);
  await twisty(grid, "r0").click();
  const next = page.getByRole("button", { name: "다음 하위 행" });
  await next.click();
  await expect(grid.row("r0-4")).toBeVisible();
  await next.click();
  await expect(grid.row("r0-9")).toBeVisible();
  await run(page, () => { window.data = data.filter(({ id }) => !/^r0-[5-9]$/.test(id)); calls.length = 0; });
  await run(page, () => grid.refresh());
  await expect(grid.row("r0-4")).toBeVisible();
  await expect(grid.row("r0-3")).toHaveCount(0);
  expect((await children(page)).length).toBeLessThanOrEqual(2);
  // 있다고 한 행을 주지 않는 서버에도 멈추지 않고 묻지 않는다.
  await run(page, () => { calls.length = 0; window.lying = true; });
  await twisty(grid, "r1").click();
  await grid.settle();
  expect((await children(page)).length).toBeLessThanOrEqual(2);
});

test("한도는 쪽과 한 가지 펼치기에도 걸리고 늦은 펼치기는 모두 접기를 되돌리지 않는다", async ({ page, server }) => {
  const total = () => run(page, () => calls.filter(({ parentKey }) => parentKey).reduce((sum, { limit }) => sum + limit, 0));
  let grid = await make(page, server, remote('page: "children", childPageSize: 4, expandLimit: 10'), SERVER);
  await run(page, () => grid.expandAll());
  await grid.settle();
  expect(await total()).toBeLessThanOrEqual(10);
  await expect(page.locator(".omgr-tree-note")).toBeVisible();
  grid = await make(page, server, remote("expandLimit: 5, childPageSize: 10"), SERVER);
  await run(page, () => grid.expandAll({ key: "r0" }));
  expect(await children(page)).toEqual(["r0:0:5"]);
  await run(page, () => { window.slow = 300; });
  await twisty(grid, "r1").click();
  await run(page, () => grid.collapseAll());
  await page.waitForTimeout(500);
  await expect(grid.row("r1-0")).toHaveCount(0);
  await expect(twisty(grid, "r1")).toHaveAttribute("aria-expanded", "false");
});

test("찾는 동안 모두 접으면 다음 쪽도 접혀 있다", async ({ page, server }) => {
  const grid = await make(page, server, local(HUNDRED, '{ parent: "up" }').replace("pageSize: 10", "pageSize: 5, pageSizes: [5]"));
  await run(page, () => grid.setSearch("하위"));
  await grid.settle();
  await expect(grid.row("r0-0")).toBeVisible();
  await run(page, () => grid.collapseAll());
  await expect(grid.row("r0-0")).toHaveCount(0);
  await run(page, () => grid.setPage(2));
  await expect(grid.row("r5")).toBeVisible();
  await expect(grid.row("r5-0")).toHaveCount(0);
  await run(page, () => grid.expandAll());
  await expect(grid.row("r5-0")).toBeVisible();
});

test("서버에 저장한 값은 접었다 펼쳐도 남고 소계를 다시 받는다", async ({ page, server }) => {
  const columns = '[{ key: "name", title: "이름" }, { key: "qty", title: "수량", type: "number", editable: true, rollup: "sum" }]';
  const grid = await make(page, server, `{ ...link, columns: ${columns}, tree: kids, editing: { save: async ({ changes }) => ({ results: changes.map(({ key, values }) => {
      Object.assign(data.find(({ id }) => id === key), values);
      return { key, status: "saved", values };
    }) }) },
    loadPage: async (request) => {
      const answer = await link.loadPage(request);
      answer.nodes.forEach((node, at) => { node.rollup = { qty: data.filter(({ up }) => up === answer.rows[at].id).reduce((sum, { qty }) => sum + qty, 0) }; });
      return answer;
    } }`, SERVER);
  await twisty(grid, "r0").click();
  await expect(cell(grid, "r0", 2)).toHaveText("45");
  await cell(grid, "r0-1", 2).dblclick();
  await page.locator(".omgr-editor input").fill("101");
  await page.keyboard.press("Enter");
  await expect(cell(grid, "r0", 2)).toHaveText("145");
  await twisty(grid, "r0").click();
  await twisty(grid, "r0").click();
  await expect(cell(grid, "r0-1", 2)).toHaveText("101");
});

test("한 목록에서 다른 구간에 있는 상위 행의 소계도 바뀐다", async ({ page, server }) => {
  const rows = '[{ id: "p", name: "부모", qty: null }, ...Array.from({ length: 300 }, (_, at) => ({ id: "c" + at, up: "p", name: "하위 " + at, qty: 1 }))]';
  const grid = await make(page, server, `{ rows: ${rows}, rowKey: "id", label: "자료", paging: "all", height: 300, editing: true, tree: { parent: "up", expanded: true },
    columns: [{ key: "name", title: "이름" }, { key: "qty", title: "수량", type: "number", rollup: "sum" }] }`);
  await expect(cell(grid, "p", 2)).toHaveText("300");
  await run(page, () => { document.querySelector(".omgr-scroll").scrollTop = 9000; });
  await expect(grid.row("c240")).toBeVisible();
  await run(page, () => grid.applyChanges([{ type: "update", key: "c240", values: { qty: 11 } }]));
  await expect(cell(grid, "c240", 2)).toHaveText("11");
  await run(page, () => { document.querySelector(".omgr-scroll").scrollTop = 0; });
  await expect(cell(grid, "p", 2)).toHaveText("310");
});

test("기다리는 사이에 해제한 선택은 되살아나지 않고 고른 하위 행은 파일에 든다", async ({ page, server }) => {
  let grid = await make(page, server, remote('select: "all"'), SERVER);
  const picked = async () => (await grid.state()).selection.keys.length;
  await box(grid, "r0").click();
  await expect.poll(picked).toBe(10);
  grid = await make(page, server, `{ ...link, tree: { ...kids, select: "all", loadLeaves: async (request) => { await new Promise((done) => setTimeout(done, window.late ?? 0)); return kids.loadLeaves(request); } } }`, SERVER);
  await box(grid, "r0").click();
  await expect.poll(picked).toBe(10);
  await run(page, () => { window.late = 300; });
  await box(grid, "r1").click();
  await run(page, () => grid.clearSelection());
  await page.waitForTimeout(500);
  expect(await picked()).toBe(0);
  expect(await run(page, () => calls.filter(({ parentKeys }) => parentKeys).length)).toBe(2);
  // 찾은 행의 아래까지 보일 때 고른 하위 행
  grid = await make(page, server, local(GOODS, '{ parent: "up", match: "subtree", select: "all" }', 'exporting: { formats: ["csv"] },'));
  await run(page, () => grid.setSearch("필기구"));
  await grid.settle();
  await box(grid, "2").click();
  await expect.poll(picked).toBe(1);
  await run(page, () => grid.refresh());
  await grid.settle();
  expect(await picked()).toBe(1);
  await page.getByRole("button", { name: "파일로 내보내기" }).click();
  await page.getByRole("radio", { name: "CSV" }).check();
  await page.getByRole("radio", { name: /선택/ }).check();
  const [file] = await Promise.all([page.waitForEvent("download"), page.locator(".omgr-export .omgr-primary").click()]);
  expect((await readFile(await file.path())).toString()).toContain("연필");
});

test("중첩 배열로 준 자료에 가져와도 앞선 계층이 남는다", async ({ page, server }) => {
  const nested = '[{ id: "1", name: "문구", qty: 1, items: [{ id: "2", name: "연필", qty: 5 }] }]';
  const grid = await make(page, server, local(nested, '{ children: "items", expanded: true }', 'importing: { key: "id" },').replace(/columns: \[/, 'columns: [{ key: "id", title: "번호" }, '));
  await expect(grid.row("2")).toHaveAttribute("aria-level", "2");
  await page.getByRole("button", { name: "파일 가져오기" }).click();
  await page.locator('.omgr-import input[type="file"]').setInputFiles({ name: "a.csv", mimeType: "text/csv", buffer: Buffer.from("번호,이름,수량\n9,지우개,3\n") });
  const go = page.locator(".omgr-import .omgr-primary");
  for (let step = 0; step < 4 && await grid.row("9").count() === 0; step += 1) {
    await expect(go).toBeEnabled();
    await go.click();
    await page.waitForTimeout(200);
  }
  await expect(grid.row("9")).toHaveCount(1);
  await expect(grid.row("2")).toHaveAttribute("aria-level", "2");
});

test("보이는 행으로 나누는 서버에도 단계 제한과 한 가지 펼치기가 걸린다", async ({ page, server }) => {
  await page.goto(`${server}/tree.html`);
  const grid = new Grid(page, page.locator("#places omgr-grid"));
  await grid.settle();
  await page.locator('#paging select[name="page"]').selectOption("rows");
  await grid.settle();
  await run(page, () => grids.places.expandAll({ key: "w02" }));
  await expect(grid.row("w02-z002-s2")).toHaveCount(1);
  await expect(page.locator("#places .omgr-count")).toHaveText(/보이는 [\d,]+행 중 1–\d+행 · 전체 493건/);
});

test("펼치는 사이의 해제, 중간 구간과 지워진 하위 행에서도 선택이 맞는다", async ({ page, server }) => {
  const count = async (grid) => (await grid.state()).selection.keys.length;
  // 접힌 행을 고르면 펼친 뒤에 고른다. 그 사이 모두 해제하면 고르지 않는다.
  let grid = await make(page, server, remote('select: "shown"'), SERVER);
  await box(grid, "r1").click();
  await expect.poll(() => count(grid)).toBe(10);
  await run(page, () => { window.slow = 300; });
  await box(grid, "r0").click();
  await run(page, () => grid.clearSelection());
  await page.waitForTimeout(500);
  expect(await count(grid)).toBe(0);
  // 서버에서 지워진 행은 다시 조회하면 건수에서 빠진다.
  grid = await make(page, server, remote('select: "all"'), SERVER);
  await box(grid, "r0").click();
  await expect.poll(() => count(grid)).toBe(10);
  await run(page, () => { window.data = data.filter(({ id }) => id !== "r0-3"); return grid.refresh(); });
  await expect.poll(() => count(grid)).toBe(9);
  await expect(box(grid, "r0")).toBeChecked();
});

test("하위 행의 쪽을 받는 사이에 다른 것을 찾으면 첫 쪽을 보인다", async ({ page, server }) => {
  const grid = await make(page, server, remote('page: "children", childPageSize: 4'), SERVER);
  await twisty(grid, "r0").click();
  await expect(grid.row("r0-0")).toBeVisible();
  await run(page, () => { window.slow = 300; });
  await page.getByRole("button", { name: "다음 하위 행" }).click();
  await run(page, () => grid.setSearch("상위 0"));
  await page.waitForTimeout(800);
  await expect(grid.row("r0-0")).toBeVisible();
  await expect(grid.row("r0-4")).toHaveCount(0);
});

test("한 가지 펼치기를 한도 뒤에 잇고 다른 쪽의 펼침까지 접는다", async ({ page, server }) => {
  const deep = `${SERVER} window.data = [{ id: "p", name: "맨 위" }, ...[0, 1, 2, 3].flatMap((a) => [{ id: "m" + a, up: "p", name: "중간 " + a }, ...[0, 1].map((b) => ({ id: "m" + a + "-" + b, up: "m" + a, name: "끝" }))])];`;
  let grid = await make(page, server, remote("expandLimit: 4"), deep);
  await run(page, () => grid.expandAll({ key: "p" }));
  await expect(grid.row("m3")).toBeVisible();
  await expect(grid.row("m0-0")).toHaveCount(0);
  await page.getByRole("button", { name: "이어서 펼치기" }).click();
  await expect(grid.row("m1-1")).toBeVisible();
  await expect(grid.row("m2-0")).toHaveCount(0);
  await page.getByRole("button", { name: "이어서 펼치기" }).click();
  await expect(grid.row("m3-1")).toBeVisible();
  await expect(page.locator(".omgr-tree-note")).toBeHidden();

  for (const options of [remote('page: "children", childPageSize: 2'), `{ rows: data, rowKey: "id", label: "자료", pageSize: 10, columns: link.columns, tree: { parent: "up", page: "children", childPageSize: 2 } }`]) {
    grid = await make(page, server, options, deep);
    await twisty(grid, "p").click();
    await twisty(grid, "m0").click();
    await expect(grid.row("m0-1")).toBeVisible();
    await page.getByRole("button", { name: "다음 하위 행" }).last().click();
    await expect(grid.row("m2")).toBeVisible();
    await cell(grid, "p", 1).click({ button: "right" });
    await page.getByRole("menuitem", { name: "하위 행" }).click();
    await page.getByRole("menuitem", { name: "아래까지 모두 접기" }).click();
    await expect(grid.row("m2")).toHaveCount(0);
    await twisty(grid, "p").click();
    await expect(grid.row("m2")).toBeVisible();
    await page.getByRole("button", { name: "이전 하위 행" }).last().click();
    await expect(grid.row("m0")).toBeVisible();
    await expect(grid.row("m0-0")).toHaveCount(0);
  }
});

test("상위 행 여럿을 한꺼번에 지우면 하위 행도 모두 지워진다", async ({ page, server }) => {
  const grid = await make(page, server, local(GOODS, '{ parent: "up", expanded: true }', "editing: { rows: { remove: true } },"));
  await run(page, () => { grid.deleteRows(["2", "5"]); return grid.saveChanges(); });
  await expect(grid.rows).toHaveCount(2);
  await run(page, () => grid.refresh());
  await grid.settle();
  expect(await names(grid)).toEqual(["문구", "종이"]);
});

test("현재 쪽 파일은 화면에서 본 행이고 전체의 건수는 접힌 행까지 센다", async ({ page, server }) => {
  const grid = await make(page, server, local(GOODS, '{ parent: "up" }', 'exporting: { formats: ["csv"] },'));
  await page.getByRole("button", { name: "파일로 내보내기" }).click();
  await expect(page.locator(".omgr-export")).toContainText(/전체[^0-9]*6/);
  await page.keyboard.press("Escape");
  await run(page, () => grid.setSearch("연필"));
  await grid.settle();
  await page.getByRole("button", { name: "파일로 내보내기" }).click();
  await page.getByRole("radio", { name: /쪽/ }).check();
  const [file] = await Promise.all([page.waitForEvent("download"), page.locator(".omgr-export .omgr-primary").click()]);
  expect((await readFile(await file.path())).toString().trim().split(/\r?\n/)).toHaveLength(4);
});

test("쪽에 놓인 상위 행을 범위에 적고, 화면의 글자로 받으면 소계를 담는다", async ({ page, server }) => {
  const summed = local(GOODS, '{ parent: "up", expanded: true }', 'exporting: { formats: ["csv"] },').replace(/columns: .*?, tree:/s, 'columns: [{ key: "name", title: "이름", searchable: true }, { key: "qty", title: "수량", type: "number", rollup: "sum" }], searchable: true, tree:');
  const grid = await make(page, server, summed);
  await run(page, () => grid.setSearch("연필"));
  await grid.settle();
  const panel = page.locator(".omgr-export");
  const take = async (values) => {
    await page.getByRole("button", { name: "파일로 내보내기" }).click();
    await panel.getByRole("radio", { name: "지금 쪽 3건(찾은 1건과 상위 행 2건)" }).check();
    const choice = panel.locator("select").filter({ has: page.locator('option[value="display"]') });
    if (!(await choice.isVisible())) await panel.getByText("세부 옵션").click();
    await choice.selectOption(values);
    const note = panel.getByText("상위 행의 소계는 계산한 값이라");
    await expect(note).toHaveCount(values === "raw" ? 1 : 0);
    const [file] = await Promise.all([page.waitForEvent("download"), panel.locator(".omgr-primary").click()]);
    await grid.stage("done");
    await panel.getByRole("button", { name: "닫기" }).first().click();
    return (await readFile(await file.path())).toString().replace(/^\uFEFF/, "").trim().split(/\r?\n/).slice(1);
  };
  const shown = await grid.element.locator("tbody tr[data-key]").evaluateAll((list) => list.map((row) => row.lastElementChild.textContent.trim()));
  expect((await take("display")).map((line) => line.split(",").at(-1))).toEqual(shown);
  expect((await take("raw")).map((line) => line.split(",").at(-1))).toEqual(["1", "5", "7"]);
});
