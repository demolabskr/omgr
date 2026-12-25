// 열 배치, 셀 표현, 조건부 서식, 테마와 언어
import { expect, Grid, open, test } from "./fixtures.mjs";

const heads = (grid) => grid.element.locator("thead th[data-column]").evaluateAll((cells) => cells
  .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((cell) => cell.dataset.column));
const width = (grid, key) => grid.element.locator(`thead th[data-column="${key}"]`).evaluate((cell) => Math.round(cell.getBoundingClientRect().width));

/** 빈 화면에 표 하나를 만든다. `size`는 표를 담는 영역의 너비다. */
async function make(page, server, options, size = 942) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([text, size]) => {
    const { createGrid } = await import("omgr");
    document.body.replaceChildren();
    const box = document.createElement("div");
    box.style.width = `${size}px`;
    document.body.append(box);
    // 함수가 든 옵션도 보낼 수 있도록 글자로 옮긴 식을 만든다.
    window.grid = await createGrid(box, new Function(`return (${text})`)());
  }, [options, size]);
  const grid = new Grid(page);
  await grid.settle();
  return grid;
}

const plain = (columns, extra = "") => `{ rows: [{ key: "k1", a: "가", b: "나", c: "다", d: "라" }, { key: "k2", a: "마", b: "바", c: "사", d: "아" }], columns: ${columns}, ${extra} }`;
const four = plain(`["a", "b", "c", "d"].map((key) => ({ key, title: key.toUpperCase() }))`);

async function drag(page, from, to, { x = 0.5, tx = 0.5 } = {}) {
  const [a, b] = [await from.boundingBox(), await to.boundingBox()];
  await page.mouse.move(a.x + a.width * x, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * tx, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
}

test("너비 배분과 한계, 끌기와 내용 맞춤", async ({ page, server, demo }) => {
  const grid = await make(page, server, plain(`[{ key: "a", title: "고정", width: 180, minWidth: 80, maxWidth: 240 }, { key: "b", title: "하나", flex: 1 }, { key: "c", title: "둘", flex: 2 }, { key: "d", title: "잠김", width: 60, resizable: false, hidden: true }]`));
  // 942px에서 테두리 2px과 체크박스 열 40px을 뺀 900px을 나눈다.
  expect([await width(grid, "a"), await width(grid, "b"), await width(grid, "c")]).toEqual([180, 240, 480]);
  const edge = grid.element.locator('th[data-column="a"] .omgr-resizer');
  const box = await edge.boundingBox();
  const pull = async (distance) => {
    const now = await edge.boundingBox();
    await page.mouse.move(now.x + 5, now.y + 10);
    await page.mouse.down();
    await page.mouse.move(now.x + 5 + distance, now.y + 10, { steps: 5 });
    await page.mouse.up();
  };
  await pull(300);
  expect(await width(grid, "a")).toBe(240);
  // 창 밖까지 끌면 Firefox의 시험 도구가 단추를 놓은 것으로 알린다.
  await pull(-230);
  expect(await width(grid, "a")).toBe(80);
  // 남은 폭은 오른쪽 열이 그대로 나눠 쓴다.
  expect([await width(grid, "b"), await width(grid, "c")]).toEqual([273, 547]);
  expect((await grid.state()).sort).toEqual([]);
  expect(box.width).toBeGreaterThan(5);

  // 끄는 도중 Esc를 누르면 되돌린다.
  const now = await edge.boundingBox();
  await page.mouse.move(now.x + 5, now.y + 10);
  await page.mouse.down();
  await page.mouse.move(now.x + 100, now.y + 10, { steps: 3 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await width(grid, "a")).toBe(80);
  await grid.element.locator('th[data-column="b"] .omgr-resizer').dblclick();
  expect(await width(grid, "b")).toBeLessThan(120);
  expect(await width(grid, "a")).toBe(80);
});

test("머리글과 설정 창의 순서와 표시가 같다", async ({ page, server, demo }) => {
  const grid = await make(page, server, plain(`[{ key: "a", title: "A", movable: false, hideable: false }, { key: "b", title: "B" }, { key: "c", title: "C" }, { key: "d", title: "D" }]`));
  await grid.check("k2");
  const head = (key) => grid.element.locator(`thead th[data-column="${key}"]`);
  await drag(page, head("d"), head("b"), { tx: 0.2 });
  expect(await heads(grid)).toEqual(["a", "d", "b", "c"]);
  expect((await grid.state()).sort).toEqual([]);
  // 옮길 수 없는 열의 앞으로는 갈 수 없다.
  await drag(page, head("c"), head("a"), { tx: 0.2 });
  expect(await heads(grid)).toEqual(["a", "d", "b", "c"]);

  await grid.element.getByRole("button", { name: "표 설정" }).click();
  const dialog = grid.element.getByRole("dialog", { name: "표 설정" });
  await expect(dialog.locator(".omgr-settings-column .omgr-settings-label")).toHaveText(["A", "D", "B", "C"]);
  await expect(dialog.getByRole("checkbox", { name: "A" })).toBeDisabled();
  await dialog.getByRole("button", { name: "C 앞으로" }).click();
  await dialog.getByRole("button", { name: "C 앞으로" }).click();
  await expect(dialog.getByRole("button", { name: "C 앞으로" })).toBeDisabled();
  await dialog.getByRole("checkbox", { name: "B" }).uncheck();
  expect(await heads(grid)).toEqual(["a", "c", "d"]);
  await expect(grid.row("k2").locator("td").nth(2)).toHaveText("사");
  // 열을 바꿔도 행 키와 선택은 그대로다.
  expect((await grid.state()).selection.keys).toEqual(["k2"]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(grid.element.getByRole("button", { name: "표 설정" })).toBeFocused();
});

test("여섯 단계 묶음에서 접힘과 숨긴 열이 유지된다", async ({ page, server, demo }) => {
  const grid = await make(page, server, plain(
    `[{ key: "a", title: "도시" }, { key: "b", title: "상세 주소" }, { key: "c", title: "우편번호" }, { key: "d", title: "메모" }]`,
    `columnGroups: [["g4", "g3", "g2", "g1"].reduceRight((child, key) => ({ key, title: key, children: [child] }), { key: "place", title: "받는 곳", representative: "a", children: ["a", "b", "c"] })]`,
  ));
  expect(await grid.element.locator("thead tr").count()).toBe(6);
  await grid.element.evaluate((element) => element.setColumnHidden("c", true));
  await grid.element.getByRole("button", { name: "받는 곳 접기" }).click();
  expect(await heads(grid)).toEqual(["a", "d"]);
  await grid.element.getByRole("button", { name: "g4 접기" }).click();
  await grid.element.getByRole("button", { name: "g4 펼치기" }).click();
  expect(await heads(grid)).toEqual(["a", "d"]);
  await grid.element.getByRole("button", { name: "받는 곳 펼치기" }).click();
  expect(await heads(grid)).toEqual(["a", "b", "d"]);
});

test("대표 열의 권한을 잃으면 제목과 값이 남지 않는다", async ({ page, server, demo }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.element.getByRole("button", { name: "구매자 정보 접기" }).click();
  expect(await heads(grid)).toContain("buyer");
  expect(await heads(grid)).not.toContain("contact");
  await demo({ permissions: { user: "kim", hidden: ["buyer"] } });
  await grid.element.evaluate((element) => element.refresh());
  await expect.poll(() => heads(grid)).not.toContain("buyer");
  expect(await heads(grid)).toContain("contact");
  await grid.element.getByRole("button", { name: "표 설정" }).click();
  await expect(grid.element.locator(".omgr-settings-row", { hasText: /^구매자$/ })).toHaveCount(0);
});

test("상세에 다녀오거나 새로 열어도 열 배치와 행 높이가 남고 사용자마다 다르다", async ({ page, server, demo }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.element.evaluate((element) => { element.setColumnHidden("memo", true); element.moveColumn("status", { before: "category" }); element.setDensity("compact"); });
  const before = await heads(grid);
  await grid.row("ord-0001").getByRole("link").click();
  await page.locator("#back").click();
  await grid.settle();
  expect(await heads(grid)).toEqual(before);
  await page.reload();
  await grid.settle();
  expect(await heads(grid)).toEqual(before);
  expect(await grid.row("ord-0001").evaluate((row) => row.getBoundingClientRect().height)).toBeLessThan(32);
  await page.getByRole("combobox", { name: "사용자" }).selectOption({ index: 1 });
  await grid.settle();
  expect((await grid.state()).layout.density).toBe("standard");
});

test("내보내기는 화면의 순서를 따르고 숨긴 열을 처음에 뺀다", async ({ page, server, demo, traffic }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.element.evaluate((element) => { element.setColumnHidden("memo", true); element.moveColumn("status", { after: "code" }); });
  await grid.element.getByRole("button", { name: "엑셀 내보내기" }).click();
  const names = await grid.panel.locator(".omgr-export-form fieldset").nth(1).locator("label").allTextContents();
  expect(names.slice(0, 2)).toEqual(["주문 코드", "상태"]);
  await expect(grid.panel.getByRole("checkbox", { name: "메모" })).not.toBeChecked();
  await expect(grid.panel.getByRole("checkbox", { name: "상태" })).toBeChecked();
});

test("행 높이와 테마를 바꿔도 다른 표는 그대로다", async ({ page, server, demo }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(`${server}/two.html`);
  await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    document.body.replaceChildren();
    const options = { columns: [{ key: "name", title: "이름" }], rows: Array.from({ length: 60 }, (_, n) => ({ key: `k${n}`, name: `이름 ${n}` })), pageSize: 100, height: 400 };
    window.grids = [];
    for (const theme of ["omgr-light", "omgr-dark", "system", "inherit"]) window.grids.push(await createGrid(document.body, { ...options, theme }));
  });
  const themes = () => page.locator("omgr-grid").evaluateAll((grids) => grids.map((grid) => grid.dataset.omgrTheme.replace("omgr-", "")));
  const first = new Grid(page, page.locator("omgr-grid").nth(0));
  await first.settle();
  expect(await themes()).toEqual(["light", "dark", "light", "light"]);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(themes).toEqual(["light", "dark", "dark", "light"]);
  await page.evaluate(() => { document.body.dataset.theme = "dark"; });
  await expect.poll(themes).toEqual(["light", "dark", "dark", "dark"]);
  await page.evaluate(() => window.grids[1].setTheme("unstyled"));
  expect(await themes()).toEqual(["light", "unstyled", "dark", "dark"]);

  const result = await page.evaluate(async () => {
    const [grid, other] = window.grids;
    grid.toggleRow("k3");
    const scroll = grid.querySelector(".omgr-scroll");
    scroll.scrollTop = 760;
    const edge = () => scroll.getBoundingClientRect().top + grid.querySelector("thead").offsetHeight;
    const top = () => [...grid.querySelectorAll("tbody tr")].find((row) => row.getBoundingClientRect().bottom > edge() + 1).dataset.key;
    const rows = {};
    const before = top();
    for (const density of ["extraCompact", "compact", "standard", "comfortable", "large", 70]) {
      grid.setDensity(density);
      rows[density] = [Math.round(grid.querySelector("tbody tr").getBoundingClientRect().height), top() === before];
    }
    return { rows, picked: grid.getState().selection.keys, other: Math.round(other.querySelector("tbody tr").getBoundingClientRect().height), head: Math.round(grid.querySelector("thead").getBoundingClientRect().top - scroll.getBoundingClientRect().top) };
  });
  expect(result.rows).toEqual({ extraCompact: [24, true], compact: [30, true], standard: [38, true], comfortable: [46, true], large: [54, true], 70: [70, true] });
  expect(result).toMatchObject({ picked: ["k3"], other: 38 });
});

test("언어를 바꿔도 조건, 선택과 쪽이 남는다", async ({ page, server, demo }) => {
  await page.goto(`${server}/cells.html`);
  const grid = new Grid(page);
  await grid.settle();
  await grid.element.evaluate((element) => { element.setSearch("이바다"); });
  await expect(grid.element).toContainText("총 16건");
  await grid.element.evaluate((element) => { element.toggleRow("item-002"); element.setColumnHidden("trend", true); });
  const before = await grid.state();
  await page.getByRole("combobox", { name: "언어" }).selectOption("en");
  await expect(grid.element.locator('th[data-column="name"]')).toContainText("Product");
  await expect(grid.element).toContainText("1 selected");
  await expect(grid.row("item-002").locator("td").nth(3)).toHaveText(/On sale|Low stock|Stopped/);
  expect(await grid.state()).toEqual(before);
  await expect(grid.search).toHaveValue("이바다");
  await expect(grid.element.locator("mark").first()).toHaveText("이바다");
});

test("셀 표현을 복사하면 화면의 글자가 나오고 단추는 행을 열지 않는다", async ({ page, server, demo }) => {
  await page.goto(`${server}/cells.html`);
  const grid = new Grid(page);
  await grid.settle();
  const cell = (key, column) => grid.row(key).locator(`td[data-focus$=":${column}"]`);
  await expect(cell("item-002", "owner")).toHaveText("이바다");
  await expect(cell("item-002", "price")).toHaveText("₩4,900");
  await expect(cell("item-001", "stock")).toHaveText("");
  await expect(cell("item-002", "trend")).toHaveText(/^-?\d+(, ?-?\d+)*$/);
  await expect(cell("item-016", "trend")).toHaveText("");
  // 원래 값으로 정렬한다.
  await grid.element.evaluate((element) => element.setSort("price", "desc"));
  const prices = await grid.rows.evaluateAll((rows) => rows.map((row) => Number(row.querySelector('td[data-focus$=":price"]').textContent.replace(/[^\d]/g, ""))));
  expect(prices).toEqual([...prices].sort((a, b) => b - a));
  await grid.element.evaluate((element) => element.setSort("price", null));

  const menu = cell("item-002", "menu").getByRole("button");
  await menu.click();
  await page.getByRole("menuitem", { name: "가격 확인" }).click();
  await expect(page.locator("#log")).toHaveText("바다 펜 2 가격을 확인합니다.");
  // 셀에서 Enter로도 실행하고 이동 키로 셀에 돌아온다.
  await grid.element.evaluate((element) => element.focusCell(1, element.getCells().current?.column ?? 12));
  await cell("item-002", "sheet").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#log")).toHaveText("상품-2.pdf 미리보기를 열었습니다.");
});

test("서식의 순서를 바꾸면 우선순위가 바뀐다", async ({ page, server, demo }) => {
  const grid = await make(page, server, `{
    rows: [{ key: "k1", n: 5, day: "2026-01-02" }, { key: "k2", n: 50, day: "2026-02-02" }, { key: "k3", n: null, day: null }],
    columns: [{ key: "n", title: "수량", type: "number" }, { key: "day", title: "날짜", type: "date" }],
    formats: [
      { id: "warn", column: "n", when: { op: "gte", value: 5 }, style: { tone: "warning" } },
      { id: "big", column: "n", when: { op: "gte", value: 10 }, style: { tone: "danger" } },
      { id: "day", column: "day", when: { op: "onOrAfter", value: "2026-02-01" }, style: { tone: "info" }, target: "row" },
    ] }`);
  const back = (key, at) => grid.row(key).locator("td").nth(at).evaluate((cell) => getComputedStyle(cell).backgroundColor);
  const [warning, day] = [await back("k2", 1), await back("k2", 2)];
  expect(await back("k1", 1)).toBe(warning);
  expect(await back("k3", 1)).not.toBe(warning);
  expect(day).not.toBe(await back("k1", 2));
  await grid.element.evaluate((element) => { const [warn, big, ...rest] = element.getFormats(); element.setFormats([big, warn, ...rest]); });
  expect(await back("k2", 1)).not.toBe(warning);
  expect(await back("k1", 1)).toBe(warning);
});

test("배치를 바꾸기 전에 물어 취소할 수 있고 펼친 행과 현재 셀이 남는다", async ({ page, server, demo }) => {
  const grid = await make(page, server, four.replace("columns:", `renderExpanded: ({ key }) => "펼친 " + key, columns:`));
  await grid.element.evaluate((element) => { element.toggleExpanded("k1"); element.focusCell(1, 1); });
  await expect(grid.element).toContainText("펼친 k1");
  await grid.element.evaluate((element) => { element.moveColumn("b", { after: "d" }); });
  await expect(grid.element).toContainText("펼친 k1");
  expect(await grid.element.evaluate((element) => element.getCells().current)).toEqual({ row: 1, column: 3 });
  const kinds = await grid.element.evaluate(async (element) => {
    const kinds = [];
    element.on("beforeLayout", (event) => { kinds.push([event.kind, event.key ?? null, event.source]); return event.kind !== "hide"; });
    element.setColumnHidden("a", true);
    element.setDensity("large");
    element.resetLayout();
    return kinds;
  });
  expect(kinds).toEqual([["hide", "a", "api"], ["density", null, "api"], ["reset", null, "api"]]);
  expect(await heads(grid)).toEqual(["a", "b", "c", "d"]);
});

test("셀 표현이 있어도 행 높이가 같고 고정한 머리글이 틈 없이 이어진다", async ({ page, server, demo }) => {
  await page.goto(`${server}/cells.html`);
  const grid = new Grid(page);
  await grid.settle();
  const result = await grid.element.evaluate((element) => ["extraCompact", "standard", "large"].map((density) => {
    element.setDensity(density);
    const scroll = element.querySelector(".omgr-scroll");
    scroll.scrollTop = 300;
    const rows = [...element.querySelectorAll("tbody tr")].map((row) => Math.round(row.getBoundingClientRect().height));
    const heads = [...element.querySelectorAll("thead tr")].map((row) => row.querySelector("th.omgr-group, th[data-column=sold]").getBoundingClientRect());
    return [[...new Set(rows)], heads.slice(1).map((box, at) => Math.round(box.top - heads[at].bottom))];
  }));
  expect(result).toEqual([[[24], [0, 0]], [[38], [0, 0]], [[54], [0, 0]]]);
});

test("볼 수 없는 열의 제목, 배치와 서식 조건이 화면, 상태와 저장소에 남지 않는다", async ({ page, server, demo }) => {
  await page.route("**/api/orders/query", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue();
  });
  const grid = await open(page, server);
  // 첫 응답 전에는 어떤 열을 볼 수 있는지 모른다.
  await expect(grid.element).toHaveAttribute("data-status", "loading");
  await grid.element.evaluate((element) => element.openSettings());
  expect(await grid.element.locator("thead").textContent()).toBe("");
  await expect(grid.element.locator(".omgr-settings-row")).toHaveCount(0);
  await grid.settle();
  await expect(grid.element.locator(".omgr-settings-row").first()).toBeVisible();
  await grid.element.evaluate((element) => {
    element.setColumnWidth("contact", 200);
    element.setFormats([{ id: "secret", column: "contact", when: { op: "contains", value: "비밀번호" }, style: { tone: "danger" } }]);
    element.openExport();
  });
  await page.keyboard.press("Escape");
  await grid.panel.getByRole("button", { name: "닫기" }).click();
  await demo({ permissions: { user: "kim", hidden: ["contact"] } });
  await grid.element.evaluate((element) => element.refresh());
  await expect.poll(() => heads(grid)).not.toContain("contact");
  const left = await grid.element.evaluate((element) => {
    return JSON.stringify([element.getState(), element.getFormats(), Object.values(localStorage), element.innerHTML]);
  });
  expect(left).not.toContain("contact");
  expect(left).not.toContain("비밀번호");
  expect(left).not.toContain("연락처");
});

test("같은 배열을 다시 줘도 새로 그리고 숨긴 열만 남으면 그 열을 보인다", async ({ page, server, demo }) => {
  const grid = await make(page, server, `(() => {
    const rows = [{ key: "k1", a: "가", b: "나" }];
    let round = 0;
    return {
      columns: [{ key: "a", title: "A", format: (value, row) => value + (row.b ?? "없음") }, { key: "b", title: "B", hidden: true }],
      loadPage: async ({ page, pageSize }) => {
        round += 1;
        if (round === 2) delete rows[0].b;
        return { rows, total: 1, page, pageSize, resultId: String(round), columns: round === 3 ? ["b"] : round === 2 ? ["a"] : null };
      },
    };
  })()`);
  await expect(grid.row("k1").locator("td").nth(1)).toHaveText("가나");
  await grid.element.evaluate((element) => element.refresh());
  await expect(grid.row("k1").locator("td").nth(1)).toHaveText("가없음");
  await grid.element.evaluate((element) => element.refresh());
  await expect.poll(() => heads(grid)).toEqual(["b"]);
});

test("허용받지 않은 너비와 숨김은 다음 변경에 섞이지 않는다", async ({ page, server, demo }) => {
  const grid = await make(page, server, plain(`[{ key: "a", title: "A", width: 200 }, { key: "b", title: "B" }, { key: "c", title: "C" }]`));
  await grid.element.evaluate((element) => {
    window.answers = [];
    element.on("beforeLayout", (event) => (event.kind === "density" ? true : new Promise((resolve) => window.answers.push(resolve))));
  });
  const edge = await grid.element.locator('th[data-column="a"] .omgr-resizer').boundingBox();
  await page.mouse.move(edge.x + 5, edge.y + 10);
  await page.mouse.down();
  await page.mouse.move(edge.x + 85, edge.y + 10, { steps: 4 });
  await page.mouse.up();
  expect(await width(grid, "a")).toBe(280);
  await grid.element.evaluate((element) => element.setDensity("large"));
  await page.evaluate(() => window.answers.splice(0).forEach((answer) => answer(true)));
  expect(await width(grid, "a")).toBe(200);
  expect((await grid.state()).layout).toMatchObject({ density: "large", columns: { widths: {} } });

  await grid.element.getByRole("button", { name: "표 설정" }).click();
  const box = grid.element.getByRole("checkbox", { name: "B" });
  await box.click();
  await page.evaluate(() => window.answers.splice(0).forEach((answer) => answer(false)));
  await expect(box).toBeChecked();
  expect(await heads(grid)).toEqual(["a", "b", "c"]);
});

test("앱이 정한 행 높이와 테마를 복귀 상태로 되살리고 언어를 바꿔도 셀 범위가 남는다", async ({ page, server, demo }) => {
  const grid = await make(page, server, plain(`["a", "b"].map((key) => ({ key, title: key }))`, 'height: 200, rows: Array.from({ length: 6 }, (_, at) => ({ key: "k" + (at + 1), a: "가", b: "나" }))'));
  const areas = await grid.element.evaluate(async (element) => {
    element.setDensity(100);
    element.setTheme("omgr-dark");
    const { createGrid } = await import("omgr");
    const next = await createGrid(element.parentElement, { rows: [{ key: "k1", a: "1" }], columns: [{ key: "a", title: "A" }], initialState: element.getState() });
    const { layout } = next.getState();
    next.remove();
    element.focusCell(0, 0);
    return layout;
  });
  expect(areas).toMatchObject({ density: 100, theme: "omgr-dark" });
  await page.keyboard.press("Shift+ArrowDown");
  const result = await grid.element.evaluate((element) => {
    const scroll = () => element.querySelector(".omgr-scroll");
    scroll().scrollTop = 40;
    element.setLocale("en");
    return [element.getCells().areas, scroll().scrollTop];
  });
  expect(result).toEqual([[{ top: 0, left: 0, bottom: 1, right: 0 }], 40]);
});

test("고치지 않은 서식은 기억하지 않아 나중에 더한 규칙이 나타나고 닫은 설정은 되살리지 않는다", async ({ page, server, demo }) => {
  const options = (extra) => plain(`["a", "b"].map((key) => ({ key, title: key }))`, `storage: { user: "u", menu: "m" }, ${extra}`);
  const rule = (id) => `{ id: "${id}", column: "a", when: { op: "equals", value: "가" }, style: { bold: true } }`;
  let grid = await make(page, server, options(`formats: [${rule("one")}]`));
  await grid.element.evaluate((element) => { element.setDensity("compact"); element.setColumnHidden("b", true); });
  grid = await make(page, server, options(`formats: [${rule("one")}, ${rule("two")}]`));
  expect(await grid.element.evaluate((element) => element.getFormats().map(({ id }) => id))).toEqual(["one", "two"]);
  expect(await heads(grid)).toEqual(["a"]);
  // 받은 규칙을 고쳐도 표의 규칙은 그대로다.
  expect(await grid.element.evaluate((element) => {
    const [first] = element.getFormats();
    first.when.value = "나";
    first.style.bold = false;
    return element.getFormats()[0];
  })).toMatchObject({ when: { value: "가" }, style: { bold: true } });
  await grid.element.evaluate((element) => element.setFormats(element.getFormats().slice(1)));
  grid = await make(page, server, options(`formats: [${rule("one")}, ${rule("two")}]`));
  expect(await grid.element.evaluate((element) => element.getFormats().map(({ id }) => id))).toEqual(["two"]);
  grid = await make(page, server, options(`formats: [${rule("one")}, ${rule("two")}], settings: { columns: false, formats: false }`));
  expect(await grid.element.evaluate((element) => element.getFormats().map(({ id }) => id))).toEqual(["one", "two"]);
  expect(await heads(grid)).toEqual(["a", "b"]);
});

test("내보내기 창을 연 뒤 옮긴 열의 순서로 요청하고 언어를 바꿔도 고른 열이 남는다", async ({ page, server, demo, traffic }) => {
  const grid = await open(page, server);
  await grid.settle();
  await grid.element.evaluate((element) => { element.setFilter("category", "도서"); });
  await grid.settle();
  await grid.element.getByRole("button", { name: "엑셀 내보내기" }).click();
  await grid.panel.getByRole("checkbox", { name: "메모" }).uncheck();
  await grid.element.evaluate((element) => element.moveColumn("status", { before: "category" }));
  const asked = page.waitForRequest((request) => request.url().endsWith("/api/exports/prepare"));
  await grid.panel.locator(".omgr-primary").click();
  expect((await asked).postDataJSON().columns.slice(0, 3)).toEqual(["code", "status", "category"]);
  await grid.stage("confirming");
  await grid.panel.locator(".omgr-primary").click();
  await grid.stage("ready");
  await expect(grid.panel.locator(".omgr-choice", { hasText: "연락처" })).toHaveCount(0);
  const saved = page.waitForEvent("download");
  await grid.panel.locator(".omgr-primary").click();
  await saved;
  await grid.stage("done");
  await grid.element.evaluate((element) => element.setLocale("en"));
  await grid.panel.locator(".omgr-primary").click();
  await grid.stage("choosing");
  await expect(grid.panel.getByRole("checkbox", { name: "상태" })).toBeChecked();
  await expect(grid.panel.getByRole("checkbox", { name: "메모" })).not.toBeChecked();
});

test("높이를 정한 표가 좁아져도 제목 줄과 세 행은 보이고, 넓어지면 정한 높이로 돌아온다", async ({ page, server }) => {
  const rows = 'Array.from({ length: 60 }, (_, at) => ({ key: "k" + (at + 1), a: "가상 " + (at + 1), kind: "가" }))';
  const base = `rows: ${rows}, columns: [{ key: "a", title: "이름", searchable: true }, { key: "kind", title: "분류" }], searchable: true, pageSize: 20, exporting: true, importing: true, printing: true, settings: {}, label: "좁은 화면에서 여러 줄이 되는 표의 이름",
    filters: ["하나", "둘", "셋", "넷"].map((label, at) => ({ key: "f" + at, label, options: [{ value: "y", label: "예" }], test: () => true }))`;
  for (const extra of ['layout: { preset: "management" }, height: "fill", minHeight: 420', 'layout: { preset: "management" }, height: 420, theme: "omgr-dark"', "height: 300, maxHeight: 320"]) {
    await page.setViewportSize({ width: 1300, height: 800 });
    const grid = await make(page, server, `{ ${base}, ${extra} }`, 1200);
    const heights = () => grid.element.evaluate((host) => {
      const size = (selector) => host.querySelector(selector).getBoundingClientRect().height;
      return { host: host.offsetHeight, scroll: size(".omgr-scroll"), least: size("thead") + 3 * size("tbody tr[data-key]") };
    });
    const before = await heights();
    await page.evaluate(() => { document.querySelector("body > div").style.width = "340px"; });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => { const { scroll, least } = await heights(); return scroll >= least - 1; }).toBe(true);
    await grid.goto(2);
    await expect(grid.row("k21")).toBeVisible();
    // 줄이 겹치지 않는다. 쪽 이동은 본문 아래에 있다.
    await expect.poll(() => grid.element.evaluate((host) => Math.max(...[...host.children].map((element) => element.getBoundingClientRect().bottom)) - host.getBoundingClientRect().bottom)).toBeLessThanOrEqual(1);
    await grid.goto(1);
    await page.evaluate(() => { document.querySelector("body > div").style.width = "1200px"; });
    await page.setViewportSize({ width: 1300, height: 800 });
    await expect.poll(async () => (await heights()).host).toBe(before.host);
  }
});

test("페이지가 단추를 키워도 높이를 정한 표의 본문은 세 행 이상 보인다", async ({ page, server }) => {
  await page.goto(`${server}/two.html`);
  await page.addStyleTag({ content: "button { min-height: 48px; }" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    document.body.innerHTML = '<div id="own"></div>';
    await createGrid(document.querySelector("#own"), {
      height: 260, toolbar: { items: ["undo", "copy", "settings"] }, columns: [{ key: "key", title: "키" }], rows: Array.from({ length: 40 }, (_, at) => ({ key: `k${at}` })),
    });
  });
  await expect(page.locator("#own tr[data-key]").first()).toBeVisible();
  await expect.poll(() => page.locator("#own .omgr-scroll").evaluate((scroll) => {
    const row = scroll.querySelector("tbody tr[data-key]").offsetHeight;
    return scroll.clientHeight >= scroll.querySelector("thead").offsetHeight + 3 * row;
  })).toBe(true);
});
