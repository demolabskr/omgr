// 행 비교
import { readFile } from "node:fs/promises";
import { expect, test } from "./fixtures.mjs";

const ORDERS = `[
  { key: "A", name: "주문 A", count: 10, state: "완료", way: "택배" }, { key: "B", name: "주문 B", count: 20, state: "진행", way: "택배" },
  { key: "C", name: "주문 C", count: 10, state: "완료", way: "택배" }, { key: "D", name: "주문 D", count: 0, state: "취소", way: "방문" },
  { key: "E", name: "주문 E", count: 5, state: "진행", way: "방문" }, { key: "F", name: "주문 F", count: null, state: "진행", way: "방문" },
]`;

async function make(page, server, options = "{}") {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([text, orders]) => {
    const { createGrid } = await import("omgr");
    document.body.replaceChildren();
    window.errors = [];
    addEventListener("error", (event) => errors.push(event.message));
    window.asked = [];
    window.printed = [];
    window.all = new Function(`return ${orders}`)();
    window.allowed = new Set(all.map(({ key }) => key));
    window.serve = {
      loadPage: async ({ page, pageSize }) => {
        const rows = all.filter(({ key }) => allowed.has(key));
        return { rows: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize, resultId: "r", permissions: { export: true, print: true, copy: true } };
      },
    };
    const given = new Function(`return (${text})`)();
    window.grid = await createGrid(document.body.appendChild(document.createElement("div")), {
      rowKey: "key", label: "주문", ...(given.loadPage ? {} : { rows: all }), compare: true, settings: {},
      columns: [{ key: "name", title: "주문" }, { key: "count", title: "수량", type: "number" }, { key: "state", title: "상태" }, { key: "way", title: "배송 방식" }],
      printing: { print: async (sheet) => { printed.push(sheet); } }, ...given,
    });
  }, [options, ORDERS]);
  await expect(page.locator(".omgr-table tr[data-key]").first()).toBeVisible();
}

const box = (page) => page.locator(".omgr-compare");
const table = (page) => page.locator(".omgr-compare-table tr").evaluateAll((lines) => lines.map((line) => [...line.cells].map((cell) => (cell.querySelector(".omgr-compare-name span") ?? cell.querySelector("span") ?? cell).textContent + (cell.querySelector("small") ? ` ${cell.querySelector("small").textContent}` : ""))));
const pick = (page, key) => page.locator(`tr[data-key="${key}"] .omgr-check input`).click();

test.afterEach(async ({ page }) => {
  expect(await page.evaluate(() => window.errors ?? [])).toEqual([]);
});

test("고른 주문을 견주고, 전환하고, 기준과 대상을 바꾼 결과를 인쇄하고 내보낸다", async ({ page, server }) => {
  await make(page, server);
  for (const key of ["A", "B", "C"]) await pick(page, key);
  await page.getByRole("button", { name: "행 비교", exact: true }).click();
  await expect(box(page).getByRole("heading")).toHaveText("행 비교 3건");
  expect(await table(page)).toEqual([
    ["항목", "주문 A", "주문 B", "주문 C"], ["수량", "10", "20 +10 (+100%)", "10 0 (0%)"], ["상태", "완료", "진행", "완료"], ["배송 방식", "택배", "택배", "택배"],
  ]);
  await expect(box(page).locator(".omgr-compare-differs")).toHaveCount(2);

  await box(page).getByLabel("같은 항목 숨기기").check();
  await expect(box(page).locator("tbody tr")).toHaveCount(2);
  await expect(box(page).locator(".omgr-compare-note")).toHaveText("값이 모두 같은 항목 1개를 숨겼습니다.");
  await box(page).getByRole("button", { name: "행과 열 바꾸기" }).click();
  expect(await table(page)).toEqual([["대상", "수량", "상태"], ["주문 A", "10", "완료"], ["주문 B", "20 +10 (+100%)", "진행"], ["주문 C", "10 0 (0%)", "완료"]]);

  // 기준을 바꾸고 하나를 빼고 하나를 더한다.
  await box(page).getByRole("button", { name: "주문 B 기준으로 비교" }).click();
  await box(page).getByRole("button", { name: "주문 C 비교에서 빼기" }).click();
  await page.evaluate(() => grid.clearSelection?.());
  await page.locator('td[data-focus="cell:D:name"]').click({ button: "right" });
  await page.getByRole("menuitemcheckbox", { name: "비교에 넣기" }).click();
  const want = [["대상", "수량", "상태", "배송 방식"], ["주문 A", "10 -10 (-50%)", "완료", "택배"], ["주문 B", "20", "진행", "택배"], ["주문 D", "0 -20 (-100%)", "취소", "방문"]];
  expect(await table(page)).toEqual(want);

  await box(page).getByRole("button", { name: "인쇄" }).click();
  await expect.poll(() => page.evaluate(() => printed.length)).toBe(1);
  const sheet = await page.evaluate(() => {
    const parsed = new DOMParser().parseFromString(printed[0].html, "text/html");
    return [...parsed.querySelectorAll("tr")].map((line) => [...line.cells].map((cell) => cell.textContent));
  });
  expect(sheet[0]).toEqual(["대상", "수량", "기준 대비 수량 차이", "기준 대비 수량 증감률", "상태", "배송 방식"]);
  expect(sheet[2]).toEqual(["주문 B (기준)", "20", "0", "", "진행", "택배"]);
  expect(sheet[3]).toEqual(["주문 D", "0", "-20", "-100%", "취소", "방문"]);

  await box(page).getByRole("button", { name: "내보내기" }).click();
  const waiting = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "CSV 파일" }).click();
  const file = await waiting;
  expect(file.suggestedFilename()).toBe("주문 행 비교.csv");
  const text = await readFile(await file.path(), "utf8");
  expect(text).toContain("주문 D,0,-20,-100,취소,방문");

  // 기준이 0이면 차이는 그대로 보이고 증감률은 정하지 않는다. 빈 값은 빼지 않는다.
  await page.evaluate(() => grid.setCompare({ keys: ["D", "E", "F"], base: "D", hideSame: false }));
  expect((await table(page)).slice(1).map((line) => line[1])).toEqual(["0", "5 +5 (계산 불가)", ""]);
  await box(page).getByRole("button", { name: "비교 닫기" }).click();
  await expect(box(page)).toBeHidden();
});

test("비교 설정을 보기에 저장하고, 다시 열면 지금 값으로 비교한다", async ({ page, server }) => {
  await make(page, server);
  await page.evaluate(() => { grid.openCompare(["A", "B"]); grid.setCompare({ base: "B", orientation: "rows", hideSame: true }); });
  const state = await page.evaluate(() => grid.getState());
  expect(state.layout.compare).toEqual({ open: true, keys: ["A", "B"], base: "B", orientation: "rows", highlight: true, hideSame: true, difference: true });
  expect(JSON.stringify(state)).not.toMatch(/주문 A|완료|택배/);
  await page.evaluate(() => grid.destroy());
  await make(page, server, `{ rows: all.map((row) => (row.key === "A" ? { ...row, count: 30 } : row)), initialState: ${JSON.stringify(state)} }`);
  expect(await table(page)).toEqual([["대상", "수량", "상태"], ["주문 A", "30 +10 (+50%)", "완료"], ["주문 B", "20", "진행"]]);
});

test("기준 행을 볼 수 없게 되면 값과 계산 결과가 모든 곳에서 사라진다", async ({ page, server }) => {
  await make(page, server, '{ loadPage: serve.loadPage, pageSize: 2, pageSizes: [2], split: { direction: "columns" }, compare: { loadRows: async ({ keys }) => { asked.push(keys); return { rows: all.filter(({ key }) => keys.includes(key) && allowed.has(key)) }; } } }');
  // 쪽을 넘기며 고른 행과, 고르지 않고 키로 더한 행을 함께 견준다.
  await page.locator('.omgr-pane tr[data-key="A"] .omgr-check input').first().click();
  await page.evaluate(() => grid.setPage(2));
  await page.locator('.omgr-pane tr[data-key="C"] .omgr-check input').first().click();
  await page.getByRole("button", { name: "행 비교", exact: true }).click();
  await page.evaluate(() => grid.setCompare({ keys: ["A", "C", "E"], base: "A" }));
  await expect.poll(async () => (await table(page))[0]).toEqual(["항목", "주문 A", "주문 C", "주문 E"]);
  expect(await page.evaluate(() => asked)).toEqual([["E"]]);
  expect((await table(page))[1]).toEqual(["수량", "10", "10 0 (0%)", "5 -5 (-50%)"]);

  await page.evaluate(() => { allowed.delete("A"); grid.setPermissions({ read: true, export: true, print: true, copy: true }); });
  await expect(box(page).locator(".omgr-compare-note")).toHaveText("기준 행을 볼 수 없어 계산 결과를 지웠습니다. 기준을 다시 골라 주세요.");
  await expect(page.locator("body")).not.toContainText("주문 A");
  await expect(box(page).locator("small")).toHaveCount(0);
  await expect(box(page).locator(".omgr-compare-differs")).toHaveCount(0);
  await page.evaluate(() => grid.printCompare());
  expect(await page.evaluate(() => printed[0].html)).not.toMatch(/주문 A|기준 대비/);
  await box(page).getByRole("button", { name: "주문 E 기준으로 비교" }).click();
  expect((await table(page))[1]).toEqual(["수량", "", "10 +5 (+100%)", "5"]);

  // 표 전체의 조회 권한을 잃으면 비교도 사라진다.
  await page.evaluate(() => grid.setPermissions({ read: false }));
  await expect(box(page)).toBeHidden();
  await expect(page.locator("body")).not.toContainText("주문 E");
});

test("막은 값은 차이, 강조와 숨기기로도 드러나지 않고 인쇄와 파일에서 빈칸이다", async ({ page, server }) => {
  await make(page, server, '{ can: ({ action, key, column }) => !(["export", "print", "copy"].includes(action) && key === "B" && column === "count"), compare: { hideSame: true } }');
  await page.evaluate(() => grid.openCompare(["A", "B", "C"]));
  await page.evaluate(() => grid.printCompare());
  const cells = await page.evaluate(() => [...new DOMParser().parseFromString(printed[0].html, "text/html").querySelectorAll("tr")].map((line) => [...line.cells].map((cell) => cell.textContent)));
  expect(cells.find(([title]) => title === "수량")).toEqual(["수량", "10", "", "10"]);
  expect(cells.find(([title]) => title.endsWith("차이"))).toEqual(["기준 대비 수량 차이", "0", "", "0"]);
  await expect(box(page).locator(".omgr-compare-body")).toHaveClass(/omgr-no-copy/);
  // 이 행이 가려지면 항목이 같은지도 알 수 없으므로 숨기지 않는다.
  await page.evaluate(() => grid.destroy());
  await make(page, server, '{ rows: undefined, loadPage: async (request) => ({ ...(await serve.loadPage(request)), masked: { B: ["way"] } }), compare: { hideSame: true }, columns: [{ key: "name", title: "주문" }, { key: "count", title: "수량", type: "number" }, { key: "way", title: "배송 방식", mask: () => "***" }] }');
  await page.evaluate(() => grid.openCompare(["A", "B", "C"]));
  await expect(box(page).locator("tbody tr")).toHaveCount(2);
  const { items } = await page.evaluate(() => grid.getCompare());
  expect(items.find(({ column }) => column === "way").cells[1]).toEqual({ key: "B", value: null, seen: false, differs: false, delta: null, rate: null });
});

test("파일을 만드는 사이 내보낼 권한을 잃은 열은 내려받은 파일에 없다", async ({ page, server }) => {
  await make(page, server, `{ can: ({ action, column }) => !(window.shut && action === "export" && column === "state") }`);
  await page.evaluate(() => { grid.openCompare(["A", "B"]); });
  let held = 0;
  await page.route(/\.wasm$/, async (route) => {
    held += 1;
    await page.evaluate(() => { window.shut = true; });
    await route.continue();
  });
  const waiting = page.waitForEvent("download");
  await box(page).getByRole("button", { name: "내보내기" }).click();
  await page.getByRole("menuitem", { name: "CSV 파일" }).click();
  const text = await readFile(await (await waiting).path(), "utf8");
  expect(held).toBeGreaterThan(0);
  expect(text).toContain("수량,10,20");
  expect(text).not.toContain("진행");
});
