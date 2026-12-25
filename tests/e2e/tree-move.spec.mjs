// 계층 이동
import { expect, Grid, test } from "./fixtures.mjs";

const ROWS = `[
  { id: "1", name: "문구", up: null, qty: null }, { id: "2", name: "필기구", up: "1", qty: null }, { id: "3", name: "연필", up: "2", qty: 3 }, { id: "4", name: "볼펜", up: "2", qty: 7 },
  { id: "5", name: "종이", up: "1", qty: null }, { id: "6", name: "공책", up: "5", qty: 5 }, { id: "7", name: "가구", up: null, qty: null }, { id: "8", name: "의자", up: "7", qty: 1 },
]`;
const COLUMNS = `[{ key: "name", title: "이름", searchable: true, sortable: true, width: 300 }, { key: "qty", title: "수량", type: "number", rollup: "sum", width: 120 }]`;

async function make(page, server, { tree = "", extra = "", before = "" } = {}) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([text, before]) => {
    const { createGrid } = await import("omgr");
    document.body.innerHTML = '<main id="box"></main>';
    Object.assign(document.querySelector("#box").style, { width: "900px", maxWidth: "none", margin: 0, padding: 0 });
    Object.assign(window, { events: [], sent: [], errors: [] });
    addEventListener("error", (event) => errors.push(event.message));
    new Function(before)();
    window.grid = await createGrid(document.querySelector("#box"), new Function(`return (${text})`)());
    grid.on("move", ({ source, action, keys }) => events.push(`${source}:${action}:${keys}`));
  }, [`{ rows: ${ROWS}, rowKey: "id", label: "자료", pageSize: 30, columns: ${COLUMNS}, tree: { parent: "up", expanded: true, move: { ${tree} } }, ${extra} }`, before]);
  const grid = new Grid(page);
  await grid.settle();
  return grid;
}

const shape = (page) => page.evaluate(() => [...document.querySelectorAll(".omgr-table tbody tr[data-key]")].map((row) => `${"-".repeat(Number(row.getAttribute("aria-level")) - 1)}${row.dataset.key}`));
const START = ["1", "-2", "--3", "--4", "-5", "--6", "7", "-8"];
const line = (page, key) => page.locator(`.omgr-table tr[data-key="${key}"]`);
const qty = (page, key) => line(page, key).locator("td").last();
const move = (page, ...args) => page.evaluate((args) => grid.moveRows(...args), args);

/** 손잡이를 잡아 `key`의 행으로 끈다. `at`은 행 높이에서의 자리, `dx`는 옆으로 옮긴 거리다. */
async function drag(page, from, key, at, { drop = true, dx = 0 } = {}) {
  await line(page, from).hover();
  const grip = await line(page, from).locator(".omgr-grip").boundingBox();
  const to = await line(page, key).boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + dx, to.y + to.height * at, { steps: 6 });
  if (drop) await page.mouse.up();
}

test("다른 부모로 옮기면 두 소계가 바뀌고 전체 합계는 같으며 취소하면 돌아온다", async ({ page, server }) => {
  await make(page, server, { extra: 'aggregates: { columns: { qty: ["sum"] } },' });
  await expect(qty(page, "2")).toHaveText("10");
  await expect(qty(page, "5")).toHaveText("5");
  const total = await page.locator(".omgr-totals, .omgr-status").first().textContent().catch(() => "");
  expect(await move(page, ["3"], { parent: "5" })).toBe(true);
  await expect(qty(page, "2")).toHaveText("7");
  await expect(qty(page, "5")).toHaveText("8");
  await expect(qty(page, "1")).toHaveText("15");
  expect(await page.locator(".omgr-totals, .omgr-status").first().textContent().catch(() => "")).toBe(total);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(qty(page, "2")).toHaveText("10");
  await expect(qty(page, "5")).toHaveText("5");
  expect(await shape(page)).toEqual(START);
});

test("여러 행을 다른 부모로 옮기고 취소와 다시 실행을 한다", async ({ page, server }) => {
  await make(page, server);
  // 필기구를 함께 골랐으므로 연필은 따라간다.
  expect(await move(page, ["8", "2", "3"], { parent: "5", place: "first" })).toBe(true);
  const moved = ["1", "-5", "--2", "---3", "---4", "--8", "--6", "7"];
  expect(await shape(page)).toEqual(moved);
  await page.evaluate(() => grid.undo());
  await expect.poll(() => shape(page)).toEqual(START);
  await page.evaluate(() => grid.redo());
  await expect.poll(() => shape(page)).toEqual(moved);
  expect(await page.evaluate(() => events)).toEqual(["api:move:2,8", "api:undo:2,8", "api:redo:2,8"]);
  expect(await page.evaluate(() => errors)).toEqual([]);
});

test("자신과 하위 행 아래, 비허용 화면, 거절과 확인 취소에서는 그대로다", async ({ page, server }) => {
  const grid = await make(page, server, { tree: `
    can: ({ parent }) => (parent === "7" ? "가구에는 넣을 수 없습니다." : true),
    save: async ({ moves }) => { sent.push(moves); if (window.refuse) return { refused: "서버에서 거절했습니다." }; if (window.cut) throw Object.assign(new Error(), { code: "SERVER_ERROR" }); },` });
  expect(await move(page, ["1"], { parent: "3" })).toBe(false);
  await expect(page.locator(".omgr-notice")).toContainText("하위 행 아래로는 옮길 수 없습니다");
  expect(await move(page, ["1"], { parent: "1" })).toBe(false);
  expect(await move(page, ["3"], { parent: "7" })).toBe(false);
  await expect(page.locator(".omgr-notice")).toContainText("가구에는 넣을 수 없습니다.");
  expect(await page.evaluate(() => sent)).toEqual([]);
  await page.evaluate(() => { window.refuse = true; });
  expect(await move(page, ["3"], { parent: "5" })).toBe(false);
  await expect(page.locator(".omgr-notice")).toContainText("서버에서 거절했습니다.");
  await page.evaluate(() => { window.refuse = false; window.cut = true; });
  expect(await move(page, ["3"], { parent: "5" })).toBe(false);
  await expect(page.locator(".omgr-notice")).toContainText("원래 자리에 두었습니다");
  await page.evaluate(() => { window.cut = false; });
  await drag(page, "3", "5", 0.5);
  await expect(page.getByRole("dialog")).toContainText("«종이» 아래");
  await page.getByRole("dialog").getByRole("button", { name: "돌아가기" }).or(page.getByRole("dialog").locator(".omgr-reason-actions button").last()).first().click();
  expect(await shape(page)).toEqual(START);
  expect(await page.evaluate(() => grid.getHistory())).toEqual({ undo: null, redo: null });
  // 켜지 않은 화면에는 손잡이도 명령도 없다.
  await page.evaluate(async (text) => {
    grid.destroy();
    const { createGrid } = await import("omgr");
    window.grid = await createGrid(document.querySelector("#box"), new Function(`return (${text})`)());
  }, `{ rows: ${ROWS}, rowKey: "id", label: "자료", columns: ${COLUMNS}, tree: { parent: "up", expanded: true } }`);
  await grid.settle();
  await expect(page.locator(".omgr-grip")).toHaveCount(0);
  expect(await page.evaluate(() => { try { grid.moveRows(["3"]); return null; } catch (error) { return error.code; } })).toBe("FEATURE_NOT_CONNECTED");
});

test("끌어서 형제 사이, 다른 행 아래와 바깥 단계로 옮긴다", async ({ page, server }) => {
  await make(page, server, { tree: "confirm: false" });
  await drag(page, "4", "3", 0.1, { drop: false });
  await expect(page.locator(".omgr-move-line")).toBeVisible();
  await expect(page.locator(".omgr-move-chip")).toContainText("«연필» 앞");
  await page.mouse.up();
  await expect.poll(() => shape(page)).toEqual(["1", "-2", "--4", "--3", "-5", "--6", "7", "-8"]);
  await expect(page.locator(".omgr-move-line")).toHaveCount(0);
  await drag(page, "4", "5", 0.5);
  await expect.poll(() => shape(page)).toEqual(["1", "-2", "--3", "-5", "--6", "--4", "7", "-8"]);
  // 마지막 하위 행의 아래에서 왼쪽으로 옮기면 바깥 단계다.
  await drag(page, "4", "4", 0.9, { dx: -18 });
  await expect.poll(() => shape(page)).toEqual(["1", "-2", "--3", "-5", "--6", "-4", "7", "-8"]);
  // 자신의 하위 행 위에서는 까닭을 보이고 놓아도 그대로다.
  await drag(page, "1", "3", 0.5, { drop: false });
  await expect(page.locator(".omgr-move-chip")).toContainText("하위 행 아래로는");
  await page.keyboard.press("Escape");
  await expect(page.locator(".omgr-move-chip")).toHaveCount(0);
  await page.mouse.up();
  expect(await page.evaluate(() => events.length)).toBe(3);
});

test("접힌 행 위에 머물면 펼치고, 정렬한 동안에는 부모만 바꾼다", async ({ page, server }) => {
  await make(page, server, { tree: "confirm: false" });
  await page.evaluate(() => grid.collapseRow("7"));
  await expect.poll(() => shape(page)).toEqual(["1", "-2", "--3", "--4", "-5", "--6", "7"]);
  await drag(page, "3", "7", 0.5, { drop: false });
  await expect.poll(() => shape(page)).toEqual(START);
  await page.mouse.up();
  await expect.poll(() => shape(page)).toEqual(["1", "-2", "--4", "-5", "--6", "7", "-8", "-3"]);
  await page.evaluate(() => grid.setSort("name", "asc"));
  await expect.poll(async () => (await shape(page))[0]).toBe("7");
  await drag(page, "3", "2", 0.05, { drop: false });
  await expect(page.locator(".omgr-move-chip span")).toHaveText("«필기구» 아래");
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => events.length)).toBe(2);
  await page.evaluate(() => grid.setSorts([]));
  await expect.poll(() => shape(page)).toEqual(["1", "-2", "--4", "--3", "-5", "--6", "7", "-8"]);
});

test("키보드와 메뉴로 옮긴다", async ({ page, server }) => {
  await make(page, server, { tree: "confirm: false" });
  await line(page, "4").locator(".omgr-tree-cell").click();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => shape(page)).toEqual(["1", "-2", "--4", "--3", "-5", "--6", "7", "-8"]);
  // 초점이 옮긴 행을 따라간다.
  await expect(line(page, "4").locator(".omgr-tree-cell")).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(() => shape(page)).toEqual(START);
  const menu = async (key, name) => {
    await line(page, key).locator(".omgr-tree-cell").click({ button: "right" });
    await page.getByRole("menuitem", { name: "행 옮기기" }).hover();
    await page.getByRole("menuitem", { name: "행 옮기기" }).press("ArrowRight");
    await page.getByRole("menuitem", { name }).click();
  };
  await menu("4", "한 단계 밖으로 꺼내기");
  await expect.poll(() => shape(page)).toEqual(["1", "-2", "--3", "-4", "-5", "--6", "7", "-8"]);
  await menu("4", "위 행의 하위로 넣기");
  await expect.poll(() => shape(page)).toEqual(START);
  await menu("4", "옮길 행으로 집기");
  await menu("8", "집은 행을 아래에 넣기");
  await expect.poll(() => shape(page)).toEqual(["1", "-2", "--3", "-5", "--6", "7", "-8", "--4"]);
});

test("하위 행을 배열로 준 자료와 경로로 준 자료도 옮기고 되돌린다", async ({ page, server }) => {
  await make(page, server);
  for (const [rows, tree] of [
    ['[{ id: "a", name: "가", qty: null, sub: [{ id: "a1", name: "가1", qty: 1 }, { id: "a2", name: "가2", qty: 2 }] }, { id: "b", name: "나", qty: null }]', 'children: "sub"'],
    ['[{ id: "a", name: "가", qty: null, path: "가" }, { id: "a1", name: "가1", qty: 1, path: "가/하나" }, { id: "a2", name: "가2", qty: 2, path: "가/둘" }, { id: "b", name: "나", qty: null, path: "나" }]', 'path: "path"'],
  ]) {
    await page.evaluate(async (text) => {
      grid.destroy();
      const { createGrid } = await import("omgr");
      window.grid = await createGrid(document.querySelector("#box"), new Function(`return (${text})`)());
    }, `{ rows: ${rows}, rowKey: "id", label: "자료", columns: ${COLUMNS}, tree: { ${tree}, expanded: true, move: true } }`);
    await expect.poll(() => shape(page)).toEqual(["a", "-a1", "-a2", "b"]);
    expect(await move(page, ["a1"], { parent: "b" })).toBe(true);
    await expect.poll(() => shape(page)).toEqual(["a", "-a2", "b", "-a1"]);
    expect(await move(page, ["b"], { parent: "a", place: "first" })).toBe(true);
    await expect.poll(() => shape(page)).toEqual(["a", "-b", "--a1", "-a2"]);
    await page.evaluate(() => grid.undo());
    await expect.poll(() => shape(page)).toEqual(["a", "-a2", "b", "-a1"]);
    await page.evaluate(() => grid.undo());
    await expect.poll(() => shape(page)).toEqual(["a", "-a1", "-a2", "b"]);
  }
});

test("서버 처리는 저장이 끝난 뒤에 두 부모를 다시 받고, 받지 않은 곳으로의 순환은 서버가 막는다", async ({ page, server }) => {
  await make(page, server);
  await page.evaluate(async (rows) => {
    grid.destroy();
    const { createGrid } = await import("omgr");
    window.data = new Function(`return ${rows}`)();
    const kids = (key) => data.filter(({ up }) => up === key);
    const give = (list) => ({ rows: list.map((row) => ({ ...row })), nodes: list.map(({ id, up }) => ({ parent: up, children: kids(id).length })), total: list.length });
    window.grid = await createGrid(document.querySelector("#box"), {
      rowKey: "id", label: "자료", columns: [{ key: "name", title: "이름", width: 300 }],
      loadPage: async ({ page, pageSize }) => ({ ...give(kids(null)), matched: data.length, page, pageSize, resultId: "r" }),
      tree: {
        loadChildren: async ({ parentKey }) => give(kids(parentKey)),
        move: { save: async ({ moves, action }) => {
          sent.push([action, ...moves.map(({ key, parent, place, near }) => [key, parent, place, near].join(" "))]);
          await new Promise((done) => setTimeout(done, 300));
          for (const { key, parent, place, near } of moves) {
            for (let at = parent; at !== null; at = data.find(({ id }) => id === at).up) if (at === key) throw Object.assign(new Error(), { code: "QUERY_INVALID" });
            const [row] = data.splice(data.findIndex(({ id }) => id === key), 1);
            row.up = parent;
            const spot = data.findIndex(({ id }) => id === near);
            data.splice(place === "first" ? 0 : spot < 0 ? data.length : place === "before" ? spot : spot + 1, 0, row);
          }
        } },
      },
    });
  }, ROWS);
  await expect.poll(() => shape(page)).toEqual(["1", "7"]);
  await page.evaluate(async () => { await grid.expandRow("1"); await grid.expandRow("2"); });
  await expect.poll(() => shape(page)).toEqual(["1", "-2", "--3", "--4", "-5", "7"]);
  const going = move(page, ["4"], { parent: "5", place: "first" });
  await expect(line(page, "4")).toHaveClass(/omgr-row-moving/);
  expect(await going).toBe(true);
  await expect.poll(() => shape(page)).toEqual(["1", "-2", "--3", "-5", "--4", "--6", "7"]);
  await page.evaluate(() => grid.undo());
  await expect.poll(() => shape(page)).toEqual(["1", "-2", "--3", "--4", "-5", "--6", "7"]);
  expect(await page.evaluate(() => sent)).toEqual([["move", "4 5 first "], ["undo", "4 2 after 3"]]);
  // 의자(8)는 받지 않았다. 화면은 모르지만 서버가 막는다.
  expect(await move(page, ["7"], { parent: "8" })).toBe(false);
  await expect.poll(() => shape(page)).toEqual(["1", "-2", "--3", "--4", "-5", "--6", "7"]);
});

test("서버가 업무 규칙으로 거절하면 옮기지 않고 까닭을 보이고, 맞으면 옮겨 저장한다", async ({ page, server }) => {
  // 옮긴 결과는 서버에 사용자마다 남으므로 다른 시험이 쓰지 않는 사용자로 본다.
  await page.goto(`${server}/tree.html?user=choi`);
  const places = page.locator("#places omgr-grid");
  const row = (key) => places.locator(`tr[data-key="${key}"]`);
  await expect(row("w02")).toBeVisible();
  for (const key of ["w02", "w03", "w02-z001"]) await page.evaluate((key) => grids.places.expandRow(key), key);
  expect(await page.evaluate(() => grids.places.moveRows(["w02-z001-s1"], { parent: "w02" }))).toBe(false);
  await expect(places.locator(".omgr-notice")).toContainText("선반은 구역 아래에만 둘 수 있습니다.");
  await expect(row("w02-z001-s1")).toHaveAttribute("aria-level", "3");
  expect(await page.evaluate(() => grids.places.moveRows(["w03-z001"], { parent: "w02", place: "last" }))).toBe(true);
  await page.reload();
  await expect(row("w02")).toBeVisible();
  await page.evaluate(() => grids.places.expandRow("w02"));
  await expect(row("w03-z001")).toHaveAttribute("aria-level", "2");
});

test("앱의 답을 기다리는 사이 권한을 잃으면 옮기지 않고, 되돌리기를 거절당해도 이력이 남는다", async ({ page, server }) => {
  const grid = await make(page, server, { tree: "save: ({ action }) => window.saving?.(action)", extra: "editing: {}, columns: [{ key: 'name', title: '이름', width: 300 }, { key: 'qty', title: '수량', type: 'number', editable: true, width: 120 }]," });
  const start = await shape(page);
  await page.evaluate(() => { window.off = grid.on("beforeMove", () => new Promise((answer) => { window.answer = answer; })); });
  const going = move(page, ["4"], { parent: "5" });
  await page.waitForFunction(() => window.answer);
  await page.evaluate(() => { grid.setPermissions({ commands: { move: false } }); answer(true); });
  expect(await going).toBe(false);
  expect(await shape(page)).toEqual(start);
  await page.evaluate(() => { off(); grid.setPermissions({ commands: { move: true } }); });
  expect(await move(page, ["4"], { parent: "5" })).toBe(true);
  const moved = await shape(page);
  // 되돌리기를 기다리는 동안 고친 셀은 그 위에 쌓인다.
  await page.evaluate(() => { window.saving = () => new Promise((answer) => { window.answer = () => answer({ refused: "지금은 안 됩니다." }); }); window.answer = null; grid.undo(); });
  await page.waitForFunction(() => window.answer);
  await page.evaluate(() => grid.setCells([{ key: "3", column: "qty", value: 4 }]));
  await expect(grid.row("3")).toContainText("연필4");
  await page.evaluate(() => { answer(); window.saving = null; });
  await expect(grid.element).toContainText("지금은 안 됩니다.");
  expect(await shape(page)).toEqual(moved);
  await page.evaluate(() => grid.undo());
  await expect(grid.row("3")).toContainText("연필3");
  expect(await shape(page)).toEqual(moved);
  await page.evaluate(() => grid.undo());
  await expect.poll(() => shape(page)).toEqual(start);
});

test("숫자로 적은 부모와 글자로 적은 부모가 섞여도 옮긴 관계가 남는다", async ({ page, server }) => {
  await make(page, server);
  await page.evaluate(async () => {
    grid.destroy();
    const { createGrid } = await import("omgr");
    window.grid = await createGrid(document.querySelector("#box"), {
      rowKey: "id", label: "자료", columns: [{ key: "name", title: "이름" }], tree: { parent: "up", expanded: true, move: true },
      rows: [{ id: "1", name: "하나", up: null }, { id: "2", name: "둘", up: 1 }, { id: "abc", name: "셋", up: null }],
    });
  });
  await expect.poll(() => shape(page)).toEqual(["1", "-2", "abc"]);
  expect(await move(page, ["2"], { parent: "abc" })).toBe(true);
  await expect.poll(() => shape(page)).toEqual(["1", "abc", "-2"]);
  await page.evaluate(() => grid.undo());
  await expect.poll(() => shape(page)).toEqual(["1", "-2", "abc"]);
});
