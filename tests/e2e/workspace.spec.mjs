// 명령, 툴바, 화면 구성, 옆 패널, 크기, 보기, 우클릭과 터치, 단축키, 외부 컴포넌트
import { expect, Grid, test } from "./fixtures.mjs";

/** 빈 화면에 표 하나를 만든다. 함수가 든 옵션도 보낼 수 있도록 글자로 옮긴 식을 만든다. */
async function make(page, server, options, { width = 1200, status = "ready", before = "" } = {}) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([text, width, before]) => {
    const { createGrid } = await import("omgr");
    document.body.innerHTML = '<main id="box"></main>';
    Object.assign(document.querySelector("#box").style, { width: `${width}px`, maxWidth: "none", margin: 0, padding: 0 });
    window.ran = [];
    window.failures = [];
    document.addEventListener("omgr-error", (event) => window.failures.push(event.detail.code));
    new Function(before)();
    window.grid = await createGrid(document.querySelector("#box"), new Function(`return (${text})`)());
  }, [options, width, before]);
  const grid = new Grid(page);
  await grid.settle(status);
  return grid;
}

const table = (extra = "", count = 40) => `{
  rows: Array.from({ length: ${count} }, (_, at) => ({ key: "k" + (at + 1), name: "이름 " + (at + 1), kind: at % 2 ? "나" : "가", size: at + 1 })),
  columns: [{ key: "name", title: "이름" }, { key: "kind", title: "분류" }, { key: "size", title: "수량", type: "number" }],
  pageSize: 10, ${extra}
}`;
const cell = (grid, key, column) => grid.row(key).locator("td").nth(column);
const menu = (page) => page.locator(".omgr-menu").first();
const items = (page) => menu(page).locator(":scope > .omgr-menu-item .omgr-menu-text").allTextContents();
const call = (page, run, ...args) => page.evaluate(run, ...args);

test("구성을 바꿔도 자료, 선택과 테마가 남고 숨긴 영역은 자리를 차지하지 않는다", async ({ page, server }) => {
  const grid = await make(page, server, table('layout: { preset: "management", title: "주문" }, theme: "omgr-dark", interaction: "readonly", density: "compact", commands: { edit: { label: "수정", run: () => ran.push("edit") }, look: { label: "보기만", readonly: true, run: () => ran.push("look") } }, toolbar: { items: ["edit", "look"] }'));
  await expect(grid.element.locator(".omgr-title-area")).toHaveText("주문");
  await expect(grid.element.locator(".omgr-foot .omgr-count")).toContainText("40");
  await grid.check("k2");
  for (const preset of ["simple", "list", "management", "spreadsheet", "analytics", "dashboard", "compact", "custom"]) {
    await call(page, (name) => window.grid.setLayout(name), preset);
    expect((await grid.state()).selection.keys).toEqual(["k2"]);
    await expect(grid.element).toHaveAttribute("data-omgr-theme", "omgr-dark");
    await expect(grid.row("k2").getByRole("checkbox")).toBeChecked();
    expect((await grid.state()).layout.density).toBe("compact");
    // 읽기 전용은 구성과 관계없다.
    expect(await call(page, () => window.grid.runCommand("edit"))).toBe(false);
    expect(await call(page, () => window.grid.runCommand("look"))).toBe(true);
  }
  expect(await call(page, () => window.ran)).toEqual(Array(8).fill("look"));
  // 고른 행이 없으면 custom에는 표만 남는다.
  await call(page, () => window.grid.clearSelection());
  const gap = await call(page, () => document.querySelector(".omgr-scroll").getBoundingClientRect().top - window.grid.getBoundingClientRect().top);
  expect(gap).toBeLessThan(2);
  await expect(grid.pager).toHaveCount(0);
  await call(page, () => window.grid.setLayout({ preset: "simple" }));
  await expect(grid.pager).toBeVisible();
  await expect(grid.search).toBeHidden();
  await call(page, () => window.grid.setLayout({ preset: "simple", areas: { search: true, pager: "top" } }));
  await expect(grid.search).toBeVisible();
  await call(page, () => window.grid.setSearch("이름 7"));
  await grid.settle();
  // 쪽이 하나여도 pager를 직접 켰으면 보인다.
  await expect(grid.element.locator(".omgr-pager-top")).toBeVisible();
});

test("툴바, 메뉴, 단축키와 API가 같은 명령과 확인을 거친다", async ({ page, server }) => {
  const grid = await make(page, server, table('toolbar: { items: ["refresh", "sortAscending", "ok"] }, commands: { ok: { label: "확인", enabled: ({ keys }) => keys.length > 0, run: ({ source, keys, key, column }) => { ran.push([source, keys, key, column]); } } }, keys: { "Mod+K": "ok", "Mod+J": "sortAscending" }, permissions: { copy: false }'));
  const bar = (name) => grid.element.locator(`[data-command=${name}]`);
  await expect(bar("ok")).toBeDisabled();
  await expect(bar("sortAscending")).toBeDisabled();
  await grid.check("k3");
  await cell(grid, "k4", 2).click();
  await expect(bar("sortAscending")).toBeEnabled();
  await bar("ok").click();
  await cell(grid, "k4", 2).focus();
  await page.keyboard.press("ControlOrMeta+k");
  await cell(grid, "k4", 2).click({ button: "right" });
  await page.keyboard.press("Escape");
  await call(page, () => window.grid.runCommand("ok", { key: "k9", column: "size" }));
  expect(await call(page, () => window.ran)).toEqual([["user", ["k3"], "k4", "kind"], ["user", ["k3"], "k4", "kind"], ["api", ["k3"], "k9", "size"]]);

  // 거절하면 어느 길로도 실행되지 않는다.
  await call(page, () => { window.off = window.grid.on("beforeQuery", () => false); });
  await bar("sortAscending").click();
  await cell(grid, "k4", 2).focus();
  await page.keyboard.press("ControlOrMeta+j");
  expect(await call(page, () => window.grid.runCommand("sortAscending", { column: "name" }))).toBe(false);
  expect((await grid.state()).sort).toEqual([]);
  await call(page, () => window.off());
  expect(await call(page, () => window.grid.runCommand("sortAscending", { column: "name" }))).toBe(true);
  expect((await grid.state()).sort).toEqual([{ key: "name", direction: "asc" }]);
  // 권한이 없거나 연결하지 않은 명령은 거짓이고 모르는 이름은 던진다.
  expect(await call(page, () => [window.grid.runCommand("copy"), window.grid.runCommand("export"), window.grid.runCommand("openDetail", { key: "k1" })])).toEqual([false, false, false]);
  expect(await call(page, () => { try { window.grid.runCommand("없는 명령"); return ""; } catch (error) { return error.code; } })).toBe("OPTION_INVALID");
});

test("툴바를 좁히면 뒤의 항목부터 더보기로 가고 넓히면 돌아온다", async ({ page, server }) => {
  const grid = await make(page, server, table(`toolbar: { items: [{ align: "start", command: "refresh" }, "one", "|", "two", "resetQuery", "maximize", { align: "end", menu: "묶음", items: ["help", "one"] }, { render: ({ signal }) => { signal.addEventListener("abort", () => ran.push("aborted")); const b = document.createElement("b"); b.textContent = "직접"; return b; } }] },
    commands: { one: { label: "첫 번째 작업", run: () => { ran.push("one"); } }, two: { label: "두 번째 작업", run: () => new Promise((resolve) => { ran.push("two"); window.finish = resolve; }) } }`));
  const shown = () => grid.element.locator(".omgr-bar .omgr-command:visible").evaluateAll((list) => list.map((item) => item.dataset.command));
  const all = ["refresh", "one", "two", "resetQuery", "maximize"];
  expect(await shown()).toEqual(all);
  await expect(grid.element.locator(".omgr-more")).toBeHidden();
  await call(page, () => { document.querySelector("#box").style.width = "420px"; });
  await expect(grid.element.locator(".omgr-more")).toBeVisible();
  const kept = await shown();
  expect(kept.length).toBeLessThan(5);
  expect(all.slice(0, kept.length)).toEqual(kept);
  await expect(grid.element.locator(".omgr-bar b")).toBeVisible();
  await grid.element.locator(".omgr-more").click();
  const labels = await items(page);
  expect(labels.at(-1)).toBe("묶음");
  expect(labels.indexOf("조건 초기화")).toBeLessThan(labels.indexOf("최대화"));
  await expect(menu(page).getByRole("menuitem", { name: "조건 초기화" })).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await expect(grid.element.locator(".omgr-more")).toBeFocused();
  await call(page, () => { document.querySelector("#box").style.width = "1200px"; });
  await expect.poll(shown).toEqual(all);
  // 한 번 누르면 한 번 실행하고 끝나기 전에는 다시 실행하지 않는다.
  const two = grid.element.locator("[data-command=two]");
  await two.click();
  await expect(two).toBeDisabled();
  expect(await call(page, () => window.grid.runCommand("two"))).toBe(false);
  await call(page, () => window.finish());
  await expect(two).toBeEnabled();
  expect(await call(page, () => window.ran)).toEqual(["two"]);
  await call(page, () => window.grid.setLocale("en"));
  expect(await call(page, () => window.ran)).toEqual(["two", "aborted"]);
});

test("우클릭 메뉴는 누른 자리의 일만 담고 고른 범위를 지킨다", async ({ page, server }) => {
  const grid = await make(page, server, table('contextMenu: ({ area, defaults, key }) => area === "cell" ? [...defaults, "|", "no", { label: "묶음", items: ["ok"] }, { label: "직접", run: () => ran.push("direct " + key) }] : defaults, commands: { ok: { label: "확인", run: ({ key }) => ran.push("ok " + key) }, no: { label: "못 씀", enabled: () => false, run: () => ran.push("no") } }'));
  await cell(grid, "k2", 1).click();
  await cell(grid, "k3", 2).click({ modifiers: ["Shift"] });
  await cell(grid, "k3", 1).click({ button: "right" });
  expect(await items(page)).toEqual(["복사", "제목과 함께 복사", "이 값만 보기", "행 선택 또는 해제", "행 고정", "못 씀", "묶음", "직접"]);
  expect(await call(page, () => window.grid.getCells().count)).toBe(4);
  // 쓸 수 없는 항목은 눌러도 닫히지 않고 실행되지 않는다.
  await menu(page).getByText("못 씀").click({ force: true });
  await expect(menu(page)).toBeVisible();
  await menu(page).getByText("묶음").click();
  await page.locator(".omgr-menu .omgr-menu").getByText("확인").click();
  await expect(menu(page)).toHaveCount(0);
  // 범위 밖이면 그 셀로 옮긴다.
  await cell(grid, "k6", 2).click({ button: "right" });
  expect(await call(page, () => window.grid.getCells().current)).toEqual({ row: 5, column: 1 });
  await menu(page).getByText("직접").click();
  await expect(cell(grid, "k6", 2)).toBeFocused();
  expect(await call(page, () => window.ran)).toEqual(["ok k3", "direct k6"]);

  await cell(grid, "k6", 2).click({ button: "right" });
  await menu(page).getByText("이 값만 보기").click();
  await grid.settle();
  expect((await grid.state()).condition).toEqual({ key: "kind", op: "equals", value: "나" });
  await grid.element.locator('th[data-column="size"]').click({ button: "right" });
  expect(await items(page)).toEqual(["오름차순 정렬", "내림차순 정렬", "열 고정", "내용에 너비 맞추기", "열 숨기기", "이 열만 초기화", "표 설정"]);
  await menu(page).getByText("열 숨기기").click();
  await expect(grid.element.locator('th[data-column="size"]')).toHaveCount(0);
  // 바깥을 누르거나 스크롤하면 닫힌다.
  await cell(grid, "k2", 1).click({ button: "right" });
  await grid.search.click();
  await expect(menu(page)).toHaveCount(0);
});

test("입력 칸, 링크와 Shift 우클릭은 브라우저 메뉴를 쓰고 키보드로도 연다", async ({ page, server }) => {
  const grid = await make(page, server, table('detailHref: ({ key }) => "#/" + key, rowClick: "none"'));
  const prevented = (selector, extra = {}) => call(page, ([selector, extra]) => {
    const target = document.querySelector(selector);
    const box = target.getBoundingClientRect();
    return !target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, composed: true, cancelable: true, button: 2, clientX: box.x + 4, clientY: box.y + 4, ...extra }));
  }, [selector, extra]);
  expect(await prevented(".omgr-check input")).toBe(false);
  expect(await prevented(".omgr-detail-link")).toBe(false);
  expect(await prevented("tbody td:nth-child(3)", { shiftKey: true })).toBe(false);
  expect(await prevented("tbody td:nth-child(3)")).toBe(true);
  await page.keyboard.press("Escape");
  await cell(grid, "k3", 2).click();
  await page.keyboard.press("Shift+F10");
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(cell(grid, "k3", 2)).toBeFocused();
  await grid.element.evaluate((element) => element.setPermissions({ read: true, copy: false }));
  await grid.settle();
  await cell(grid, "k3", 2).click({ button: "right" });
  expect(await items(page)).not.toContain("복사");
});

test("주소와 제목을 포함한 셀을 복사한다", async ({ page, server, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const grid = await make(page, server, table('detailHref: ({ key }) => "/orders/" + key'));
  await cell(grid, "k2", 2).click({ button: "right" });
  await menu(page).getByText("주소 복사").click();
  expect(await call(page, () => navigator.clipboard.readText())).toBe(`${server}/orders/k2`);
  await expect(grid.element.locator(".omgr-notice")).toHaveText("주소를 복사했습니다.");
  await call(page, () => window.grid.focusCell(1, 1));
  await cell(grid, "k3", 3).click({ modifiers: ["Shift"] });
  await cell(grid, "k3", 3).click({ button: "right" });
  await menu(page).getByText("제목과 함께 복사").click();
  expect(await call(page, () => navigator.clipboard.readText())).toBe("분류\t수량\n나\t2\n가\t3");
});

test("최대화하면 표만 남고 Esc로 초점, 스크롤과 입력을 되돌린다", async ({ page, server }) => {
  const grid = await make(page, server, table('toolbar: { items: ["maximize", "settings"] }, pageSize: 30', 60), {
    before: 'document.body.insertAdjacentHTML("afterbegin", "<div style=\\"height: 700px; transform: none\\">위</div>"); document.body.insertAdjacentHTML("beforeend", "<a href=\\"#x\\" id=\\"after\\">뒤</a><div style=\\"height: 900px\\"></div>");',
  });
  await grid.search.fill("고치는 중");
  await call(page, () => window.scrollTo(0, 500));
  await cell(grid, "k3", 2).click();
  const before = await call(page, () => window.scrollY);
  await call(page, () => window.grid.runCommand("maximize"));
  const box = await grid.element.boundingBox();
  expect([box.x, box.y, box.width, box.height]).toEqual([0, 0, 1280, 900]);
  await expect(cell(grid, "k3", 2)).toBeFocused();
  await expect(grid.search).toHaveValue("고치는 중");
  await expect(grid.element.getByRole("button", { name: "원래 크기" })).toBeVisible();
  // 표 안에서 스크롤하고 Tab은 밖으로 나가지 않는다.
  await call(page, () => document.querySelector(".omgr-scroll").scrollTo(0, 300));
  expect(await call(page, () => document.querySelector(".omgr-scroll").scrollTop)).toBe(300);
  await grid.element.locator(".omgr-page-input").focus();
  for (let at = 0; at < 6; at += 1) {
    await page.keyboard.press("Tab");
    expect(await call(page, () => window.grid.contains(document.activeElement))).toBe(true);
  }
  // 열린 창을 먼저 닫고 그다음에 크기를 되돌린다.
  await grid.element.locator(".omgr-settings-open").click();
  await page.keyboard.press("Escape");
  await expect(grid.element).toHaveClass(/omgr-maximized/);
  await page.keyboard.press("Escape");
  await expect(grid.element).not.toHaveClass(/omgr-maximized/);
  expect(await call(page, () => window.scrollY)).toBe(before);
  expect(await call(page, () => [document.documentElement.style.overflow, window.grid.getAttribute("popover"), window.grid.getAttribute("role")])).toEqual(["", null, null]);
  // 최대화한 채로 떼어도 페이지가 잠기지 않는다.
  await call(page, () => { window.grid.runCommand("maximize"); window.grid.remove(); });
  expect(await call(page, () => document.documentElement.style.overflow)).toBe("");
});

test("전체 화면을 쓰고 브라우저가 거절하면 최대화로 바꿔 알린다", async ({ page, server }) => {
  const grid = await make(page, server, table());
  await call(page, () => window.grid.runCommand("fullscreen"));
  await expect.poll(() => call(page, () => document.fullscreenElement === window.grid)).toBe(true);
  await call(page, () => document.exitFullscreen());
  await expect(grid.element).not.toHaveClass(/omgr-maximized/);
  await call(page, () => { window.grid.requestFullscreen = () => Promise.reject(new Error("거절")); window.grid.runCommand("fullscreen"); });
  await expect(grid.element.locator(".omgr-notice")).toContainText("전체 화면을 허용하지 않아");
  await expect(grid.element).toHaveClass(/omgr-maximized/);
  await page.keyboard.press("Escape");
  await expect(grid.element).not.toHaveClass(/omgr-maximized/);
});

test("남은 높이를 채우고 최소와 최대를 지키며 끌어 바꾼 높이를 기억한다", async ({ page, server }) => {
  const height = () => call(page, () => Math.round(window.grid.getBoundingClientRect().height));
  await make(page, server, table('height: "fill", minHeight: 300, bottomGap: 20'), { before: 'document.body.style.margin = "0"; document.body.insertAdjacentHTML("afterbegin", "<div id=\\"top\\" style=\\"height: 100px\\"></div>");' });
  expect(await height()).toBe(780);
  await call(page, () => { document.querySelector("#top").style.height = "200px"; });
  await expect.poll(height).toBe(680);
  await page.setViewportSize({ width: 1280, height: 400 });
  await expect.poll(height).toBe(300);
  await page.setViewportSize({ width: 1280, height: 900 });

  const grid = await make(page, server, table('maxHeight: 260, pageSize: 30'));
  expect(await call(page, () => document.querySelector(".omgr-scroll").offsetHeight)).toBe(260);
  await call(page, () => window.grid.setSearch("이름 12"));
  await expect(grid.rows).toHaveCount(1);
  expect(await call(page, () => document.querySelector(".omgr-scroll").offsetHeight)).toBeLessThan(120);

  const options = table('resizableHeight: true, height: 400, minHeight: 320, storage: { user: "u", menu: "h" }');
  await make(page, server, options);
  const handle = page.locator(".omgr-height-handle");
  const at = await handle.boundingBox();
  await page.mouse.move(at.x + 100, at.y + 4);
  await page.mouse.down();
  await page.mouse.move(at.x + 100, at.y + 104, { steps: 4 });
  await page.mouse.up();
  expect(await height()).toBe(500);
  await make(page, server, options);
  expect(await height()).toBe(500);
  await handle.focus();
  await page.keyboard.press("ArrowUp");
  expect(await height()).toBe(476);
  await page.mouse.move(0, 0);
  const now = await handle.boundingBox();
  await page.mouse.move(now.x + 100, now.y + 4);
  await page.mouse.down();
  await page.mouse.move(now.x + 100, 0, { steps: 4 });
  await page.mouse.up();
  expect(await height()).toBe(320);
  await handle.dblclick();
  expect(await height()).toBe(400);
});

test("상세 패널은 마지막 행만 보이고 폭과 좌우를 기억한다", async ({ page, server }) => {
  const options = table(`storage: { user: "u", menu: "p" }, panel: { items: ["detail", "columns", "conditions", { id: "note", title: "메모", render: ({ keys }) => "고른 행 " + keys.join() }], open: "detail" },
    renderDetail: ({ key }, { signal }) => new Promise((resolve) => { signal.addEventListener("abort", () => ran.push("끊음 " + key)); setTimeout(() => resolve("내용 " + key), key === "k2" ? 300 : 20); })`);
  const grid = await make(page, server, options);
  const body = grid.element.locator(".omgr-panel-body");
  await expect(body).toHaveText("행을 누르면 내용이 여기에 보입니다.");
  await cell(grid, "k2", 2).click();
  await cell(grid, "k3", 2).click();
  await expect(body).toHaveText("내용 k3");
  await page.waitForTimeout(350);
  await expect(body).toHaveText("내용 k3");
  expect(await call(page, () => window.ran)).toEqual(["끊음 k2"]);

  // 화살표 키로 폭을, 단추로 좌우를 바꾼다.
  const box = grid.element.locator(".omgr-panel-box");
  const width = async () => Math.round((await box.boundingBox()).width);
  const before = await width();
  await grid.element.locator(".omgr-panel-divider").focus();
  await page.keyboard.press("ArrowLeft");
  expect(await width()).toBe(before + 24);
  await grid.element.getByRole("button", { name: "패널을 반대쪽으로 옮기기" }).click();
  expect((await box.boundingBox()).x).toBeLessThan((await grid.element.locator(".omgr-body").boundingBox()).x);
  await grid.element.getByRole("button", { name: "메모" }).click();
  await grid.check("k5");
  await expect(body).toHaveText("고른 행 k5");
  const again = await make(page, server, options);
  await expect(again.element.locator(".omgr-panel-title")).toHaveText("메모");
  await expect(again.element.locator(".omgr-panel")).toHaveAttribute("data-side", "left");
  expect(await width()).toBe(before + 24);

  // 설정과 상세 조건은 그 탭에서 연다. Esc는 패널을 닫고 탭으로 돌아간다.
  await again.element.locator(".omgr-settings-open").click();
  await expect(again.element.locator(".omgr-panel-title")).toHaveText("표 설정");
  await again.element.getByRole("checkbox", { name: "분류" }).uncheck();
  await expect(again.element.locator('th[data-column="kind"]')).toHaveCount(0);
  await again.element.locator(".omgr-toolbar").getByRole("button", { name: "상세 조건" }).click();
  await expect(again.element.locator(".omgr-panel-title")).toHaveText("상세 조건");
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();

  // 좁으면 표를 밀지 않고 겹친다.
  await call(page, () => { document.querySelector("#box").style.width = "700px"; window.grid.openPanel("detail"); });
  await expect(again.element.locator(".omgr-panel")).toHaveAttribute("data-mode", "over");
  const wide = (await again.element.locator(".omgr-body").boundingBox()).width;
  await call(page, () => window.grid.closePanel());
  expect((await again.element.locator(".omgr-body").boundingBox()).width).toBe(wide);
  // 권한을 잃으면 내용도 지운다.
  await call(page, () => { window.grid.openPanel("detail"); window.grid.focusCell(1, 1); });
  await expect(body).toHaveText("내용 k2");
  await call(page, () => window.grid.revokeAccess());
  await expect(again.element).not.toContainText("내용 k2");
});

test("단축키를 바꾸고 겹치면 알리며 도움말과 실제 키가 같다", async ({ page, server }) => {
  const options = table('storage: { user: "u", menu: "k" }, settings: { keys: ["refresh", "sortAscending"] }, keys: { "Mod+J": "sortAscending" }');
  const grid = await make(page, server, options);
  await cell(grid, "k1", 1).click();
  await page.keyboard.press("ControlOrMeta+/");
  const help = page.getByRole("dialog", { name: "단축키 도움말" });
  await expect(help).toBeVisible();
  // 허용하지 않은 명령에는 바꾸는 단추가 없다.
  await expect(help.getByRole("button", { name: "바꾸기" })).toHaveCount(2);
  await help.getByRole("button", { name: "새로 고침 바꾸기" }).click();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(help.locator(".omgr-help-message")).toContainText("«오름차순 정렬»에 쓰고 있어");
  await page.keyboard.press("Alt+r");
  await expect(help.locator(".omgr-help-message")).toContainText("새로 고침: Alt+R");
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);
  await expect(cell(grid, "k1", 1)).toBeFocused();
  const refreshed = () => call(page, () => new Promise((resolve) => { const off = window.grid.on("beforeQuery", ({ kind }) => { off(); resolve(kind); }); setTimeout(() => { off(); resolve(null); }, 400); }));
  const wait = refreshed();
  await page.keyboard.press("Alt+r");
  expect(await wait).toBe("refresh");
  // 다시 열어도 남고 되돌리면 사라진다.
  await make(page, server, options);
  expect(await call(page, () => window.grid.getKeys().filter(({ command }) => command === "refresh"))).toEqual([{ keys: "Alt+R", command: "refresh" }]);
  await call(page, () => window.grid.runCommand("help"));
  await help.getByRole("button", { name: "새로 고침 되돌리기" }).click();
  expect(await call(page, () => window.grid.getKeys().some(({ command }) => command === "refresh"))).toBe(false);
});

test("다섯 조작 방식의 키가 다르고 지정한 키만 바뀐다", async ({ page, server }) => {
  const keys = async (interaction, extra = "") => {
    await make(page, server, table(`interaction: "${interaction}", rowClick: "select", ${extra}`));
    return call(page, () => Object.fromEntries(window.grid.getKeys().map(({ keys, command }) => [keys, command])));
  };
  expect((await keys("standard")).Enter).toBe("moveDown");
  expect((await keys("spreadsheet")).Enter).toBe("moveDown");
  const entry = await keys("data-entry", 'keys: { Space: null }');
  expect([entry.Enter, entry["Shift+Enter"], entry.Tab, entry.Space]).toEqual(["moveNext", "movePrevious", "moveNext", undefined]);
  expect(await keys("custom", 'keys: { F2: "refresh" }')).toEqual({ F2: "refresh" });
  expect((await keys("readonly")).ArrowDown).toBe("moveDown");

  // 스프레드시트는 한 번 누르면 셀만 고르고 두 번 눌러야 실행한다.
  const grid = await make(page, server, table('interaction: "spreadsheet", rowClick: "select"'));
  await cell(grid, "k2", 2).click();
  expect((await grid.state()).selection.keys).toEqual([]);
  await cell(grid, "k2", 2).dblclick();
  expect((await grid.state()).selection.keys).toEqual(["k2"]);
  // 입력 방식은 줄 끝에서 다음 행의 처음으로 간다.
  const entryGrid = await make(page, server, table('interaction: "data-entry"'));
  await cell(entryGrid, "k1", 3).click();
  await page.keyboard.press("Enter");
  await expect(cell(entryGrid, "k2", 1)).toBeFocused();
});

test("보기를 저장하고 고르며 저장하지 않기로 한 항목은 되살리지 않는다", async ({ page, server }) => {
  const options = (save = "{}") => table(`storage: { user: "u", menu: "v" }, views: { save: ${save} }`);
  const grid = await make(page, server, options());
  await call(page, async () => {
    window.grid.setSearch("이름 1");
    window.grid.setSort("size", "desc");
    window.grid.setColumnWidth("name", 222);
    window.grid.setColumnHidden("kind", true);
    await window.grid.saveView({ name: "큰 순서" });
  });
  await grid.element.locator("[data-command=views]").click();
  await expect(grid.element.locator("[data-command=views]")).toContainText("보기: 큰 순서");
  await call(page, () => window.grid.setSearch(""));
  await expect(grid.element.locator("[data-command=views]")).toContainText("바뀜");
  await call(page, async () => { window.grid.resetColumns(); window.grid.resetQuery(); await window.grid.saveView({ name: "처음" }); });
  const { views } = await call(page, () => window.grid.getViews());
  expect(views.map(({ name }) => name).sort()).toEqual(["처음", "큰 순서"]);
  const id = views.find(({ name }) => name === "큰 순서").id;
  expect(await call(page, (value) => window.grid.applyView(value), id)).toBe(true);
  await grid.settle();
  const state = await grid.state();
  expect([state.search, state.sort, state.page]).toEqual(["이름 1", [{ key: "size", direction: "desc" }], 1]);
  await expect(grid.element.locator('th[data-column="kind"]')).toHaveCount(0);
  await expect(grid.element.locator("[data-command=views]")).not.toContainText("바뀜");
  // 같은 이름은 저장하지 않는다.
  expect(await call(page, () => window.grid.saveView({ name: " 처음 " }).then(() => "", (error) => error.code))).toBe("VIEW_NAME_TAKEN");

  // 기본 보기로 정하면 다시 열 때 적용한다.
  await grid.element.locator(".omgr-views").getByRole("button", { name: /큰 순서.*기본|기본.*큰 순서/ }).first().click();
  await expect.poll(() => call(page, () => window.grid.getViews().defaultId)).toBe(id);
  const again = await make(page, server, options());
  await expect(again.search).toHaveValue("이름 1");
  // 검색 저장을 끄면 전에 저장한 검색도 읽지 않는다.
  const off = await make(page, server, options("{ query: false }"));
  await expect(off.search).toHaveValue("");
  expect((await off.state()).sort).toEqual([{ key: "size", direction: "desc" }]);
  // 다른 사용자에게는 보이지 않는다.
  await make(page, server, table('storage: { user: "other", menu: "v" }, views: {}'));
  expect(await call(page, () => window.grid.getViews().views)).toEqual([]);
});

const shared = (user, extra = "") => `{
  columns: [{ key: "code", title: "주문 코드" }, { key: "category", title: "분류" }, { key: "contact", title: "연락처" }, { key: "amount", title: "금액", type: "number" }],
  loadPage: (request, { signal }) => window.api.grid.loadPage(request, { signal }), rowKey: "key", pageSize: 20,
  views: { store: window.stores.${user}, scopes: ["private", "group", "public", "common"], groups: [{ value: "team-a", label: "가상 1팀" }] }, ${extra}
}`;
async function serve(page, server, user) {
  await page.goto(`${server}/two.html`);
  await call(page, async (name) => {
    const [{ createGrid }, { createApi }, { createViewStore }] = await Promise.all([import("omgr"), import("/api.js"), import("/views.js")]);
    document.body.innerHTML = '<main id="box"></main>';
    window.api = createApi(name);
    window.stores = Object.fromEntries(["kim", "lee", "park"].map((user) => [user, createViewStore(user, "spec")]));
    window.createGrid = createGrid;
  }, user);
  await call(page, async (text) => { window.grid = await window.createGrid(document.querySelector("#box"), new Function(`return (${text})`)()); }, shared(user));
  const grid = new Grid(page);
  await expect(grid.element).not.toHaveAttribute("data-status", /loading|idle/);
  return grid;
}

test("공유 보기는 받는 사람의 권한을 따르고 빠진 조건으로 넓혀 조회하지 않는다", async ({ page, server, demo }) => {
  const kim = await serve(page, server, "kim");
  await call(page, () => window.grid.setCondition({ key: "contact", op: "contains", value: "0001" }));
  await kim.settle();
  const id = await call(page, async () => (await window.grid.saveView({ name: "연락처", scope: "group", groups: ["team-a"] })).id);

  await serve(page, server, "park");
  expect(await call(page, () => window.grid.getViews().views)).toEqual([]);
  expect(await call(page, (value) => window.grid.applyView(value).then(() => "", (error) => error.code), id)).toBe("ACCESS_DENIED");

  const lee = await serve(page, server, "lee");
  expect(await call(page, (value) => window.grid.applyView(value), id)).toBe(true);
  await lee.settle();
  await demo({ permissions: { user: "lee", hidden: ["contact"] } });
  await call(page, () => window.grid.refresh());
  await expect(lee.element).toHaveAttribute("data-status", "invalidQuery");
  await expect(lee.rows).toHaveCount(0);
  await expect(lee.element.locator(".omgr-notice")).toContainText("지금 볼 수 없는 것이 있어");
  await expect(lee.element).not.toContainText("0001");
  await expect(lee.element).not.toContainText("연락처:");
  await lee.element.getByRole("button", { name: "조건 초기화" }).first().click();
  await lee.settle();
  // 남의 보기를 연 채로 개인 설정을 초기화해도 원본은 그대로다.
  await call(page, () => window.grid.resetAll());
  await demo({ permissions: { user: "lee", hidden: [] } });
  await serve(page, server, "kim");
  await call(page, (value) => window.grid.applyView(value), id);
  await expect.poll(async () => (await kim.state()).condition).toEqual({ key: "contact", op: "contains", value: "0001" });
});

test("서버에 저장하지 못하면 성공으로 보이거나 기기에 남기지 않는다", async ({ page, server, demo }) => {
  const grid = await serve(page, server, "kim");
  await page.route("**/api/views", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 500, contentType: "application/json", body: '{"code":"SERVER_ERROR"}' }) : route.continue()));
  await grid.element.locator("[data-command=views]").click();
  await grid.element.getByRole("button", { name: "지금 화면 저장" }).click();
  await page.keyboard.type("실패할 보기");
  await page.keyboard.press("Enter");
  await expect(grid.element.locator(".omgr-views")).toContainText("다시 시도");
  expect(await call(page, () => [window.grid.getViews().views.length, JSON.stringify(localStorage).includes("실패할 보기")])).toEqual([0, false]);
  await page.unroute("**/api/views");
  await grid.element.locator(".omgr-views").getByRole("button", { name: "다시 시도" }).click();
  await expect.poll(() => call(page, () => window.grid.getViews().views.map(({ name }) => name))).toEqual(["실패할 보기"]);
  // 다른 화면에서도 같은 계정이면 보인다.
  await serve(page, server, "kim");
  expect(await call(page, () => window.grid.getViews().views.map(({ name }) => name))).toEqual(["실패할 보기"]);
  // 목록을 받지 못해도 표는 열린다.
  await page.route("**/api/views?**", (route) => route.abort());
  const later = await serve(page, server, "kim");
  await later.settle();
  await expect(later.element.locator(".omgr-notice")).toContainText("저장한 보기를 불러오지 못해");
});

test("보기의 확인, 권한과 늦은 응답", async ({ page, server }) => {
  const store = `{
    saved: [{ id: "a", name: "가", scope: "group", groups: ["t"], editable: true }, { id: "b", name: "나", scope: "private", editable: true }], hold: null,
    async list() { return { views: this.saved, defaultId: null }; },
    async read({ id }) { ran.push("read " + id); return { view: this.saved.find((view) => view.id === id), settings: { version: id === "old" ? 9 : 1, query: { search: "이름 " + (id === "a" ? 1 : 2), filters: {}, condition: null } } }; },
    async save(view) { if (this.hold) await this.hold; const { settings, ...info } = view; const next = { ...info, id: view.id ?? "new", editable: true }; this.saved = [...this.saved.filter(({ id }) => id !== next.id), next]; return next; },
    async remove() { throw { code: "ACCESS_DENIED" }; },
    async setDefault() {},
  }`;
  const grid = await make(page, server, table(`views: { store: (window.store = ${store}), scopes: ["private", "group"], groups: [{ value: "t", label: "팀" }] }`));
  const views = () => call(page, () => window.grid.getViews());
  const apply = (id) => call(page, (value) => window.grid.applyView(value), id);
  // 조건이나 배치를 바꾸지 못하게 한 화면에서는 보기로도 바꾸지 못한다.
  for (const name of ["beforeView", "beforeQuery", "beforeLayout"]) {
    await call(page, (event) => { window.off = window.grid.on(event, () => false); }, name);
    expect(await apply("a")).toBe(false);
    await call(page, () => window.off());
  }
  expect(await call(page, () => window.ran)).toEqual([]);
  // 확인을 기다리는 사이 다른 보기를 고르면 앞의 것은 거짓으로 끝난다.
  expect(await call(page, async () => {
    let open;
    const off = window.grid.on("beforeView", () => new Promise((resolve) => { open = resolve; }));
    const first = window.grid.applyView("a");
    const second = window.grid.applyView("b");
    open(true);
    const answers = await Promise.all([first, second]);
    off();
    return answers;
  })).toEqual([false, true]);
  // 저장의 답을 기다리는 사이 바꾼 것은 «바뀜»으로 남고, 그 사이 고른 보기를 되돌리지 않는다.
  await call(page, async () => {
    let done;
    window.store.hold = new Promise((resolve) => { done = resolve; });
    const saving = window.grid.saveView({ name: "다" });
    await window.grid.applyView("a");
    window.store.hold = null;
    done();
    await saving;
  });
  expect((await views()).currentId).toBe("a");
  await call(page, async () => {
    let done;
    window.store.hold = new Promise((resolve) => { done = resolve; });
    const saving = window.grid.saveView({ name: "라" });
    window.grid.setColumnWidth("name", 333);
    window.store.hold = null;
    done();
    await saving;
  });
  await expect(grid.element.locator("[data-command=views]")).toContainText("바뀜");
  // 고칠 권한을 잃은 보기는 목록에서 빼고 다시 받는다.
  await grid.element.locator("[data-command=views]").click();
  await call(page, () => { window.store.saved = window.store.saved.filter(({ id }) => id !== "a"); });
  await grid.element.getByRole("button", { name: "가 지우기" }).click();
  await grid.element.getByRole("button", { name: "가 지우기" }).click();
  await expect(grid.element.locator(".omgr-views")).toContainText("권한");
  await expect.poll(async () => (await views()).views.map(({ id }) => id)).not.toContain("a");
  // 모르는 판의 보기는 기본 조건으로 넓혀 열지 않는다.
  await call(page, () => { window.store.saved = [...window.store.saved, { id: "old", name: "옛것", scope: "private", editable: true }]; });
  expect(await call(page, () => window.grid.applyView("old").then(() => "", (error) => error.code))).toBe("RESPONSE_INVALID");
  // 표를 볼 수 없으면 보기도 쓸 수 없다.
  await grid.element.getByRole("button", { name: "지금 화면 저장" }).click();
  await page.keyboard.type("남기지 않을 이름");
  await call(page, () => window.grid.revokeAccess());
  expect(await call(page, async () => [await window.grid.applyView("b"), await window.grid.saveView({ name: "마" }), window.grid.getViews().views])).toEqual([false, null, []]);
  await call(page, () => window.grid.restoreAccess());
  await grid.settle();
  await grid.element.locator("[data-command=views]").click();
  await expect(grid.element.locator(".omgr-views-form")).toHaveCount(0);
});

test("상세 패널은 권한이 바뀌면 바로 비우고 복사도 막는다", async ({ page, server }) => {
  const grid = await make(page, server, table('panel: { items: ["detail"], open: "detail" }, detailHref: ({ key }) => "/o/" + key, rowClick: "none", commands: { only: { label: "사람만", enabled: ({ source }) => source === "user", run: () => ran.push("only") } }, keys: { F2: "openDetail" }, openDetail: ({ key }) => { ran.push("open " + key); }, renderDetail: ({ key }) => new Promise((resolve) => { window.answer = () => resolve("비밀 " + key); })'));
  const body = grid.element.locator(".omgr-panel-body");
  await cell(grid, "k2", 2).click();
  await call(page, () => window.answer());
  await expect(body).toHaveText("비밀 k2");
  expect(await call(page, () => window.grid.runCommand("only"))).toBe(false);
  await page.keyboard.press("F2");
  expect(await call(page, () => window.ran)).toEqual(["open k2"]);
  const copied = () => call(page, () => {
    document.querySelector(".omgr-panel-body").focus();
    document.getSelection().selectAllChildren(document.querySelector(".omgr-panel-body"));
    return !document.querySelector(".omgr-panel-body").dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, composed: true, clipboardData: new DataTransfer() }));
  });
  expect(await copied()).toBe(false);
  await cell(grid, "k3", 2).click();
  expect(await call(page, () => { window.grid.setPermissions({ detail: false, copy: false }); window.answer(); return document.querySelector(".omgr-panel-body").textContent; })).not.toContain("비밀");
  await grid.settle();
  await expect(body).not.toContainText("비밀");
  expect(await copied()).toBe(true);
  expect(await call(page, () => window.grid.runCommand("copyLink", { key: "k2" }))).toBe(false);
});

test("값 하나만 보기는 고르는 열에도 쓰고, 두 표를 최대화해도 페이지 스크롤이 풀린다", async ({ page, server }) => {
  const grid = await make(page, server, `{ rows: [{ key: "a", state: "x" }, { key: "b", state: "y" }], columns: [{ key: "state", title: "상태", type: "select", options: ["x", "y"].map((value) => ({ value, label: value })) }] }`);
  expect(await call(page, () => window.grid.runCommand("filterByValue", { key: "b", column: "state" }))).toBe(true);
  await grid.settle();
  expect(await grid.keys()).toEqual(["b"]);
  expect(await call(page, async () => {
    const { createGrid } = await import("omgr");
    const other = await createGrid(document.querySelector("#box"), { rows: [], columns: [{ key: "a", title: "a" }] });
    window.grid.runCommand("maximize");
    other.runCommand("maximize");
    window.grid.remove();
    const during = document.documentElement.style.overflow;
    other.remove();
    return [during, document.documentElement.style.overflow];
  })).toEqual(["hidden", ""]);
});

test("멈춘 보기는 저장하지 않고, 사라진 보기와 풀린 로그인은 이름과 행을 남기지 않는다", async ({ page, server }) => {
  const store = `{
    saved: [{ id: "a", name: "가", scope: "private", editable: true }, { id: "g", name: "팀 보기", scope: "group", groups: ["t"], editable: false }], hold: null, fail: null, kept: [],
    async list() { if (this.fail) throw { code: this.fail }; return { views: this.saved, defaultId: null }; },
    async read({ id }) {
      if (this.hold) await this.hold;
      const query = { search: "", filters: {}, condition: id === "broken" ? {} : null };
      return { view: { id, name: id === "g" ? "팀 보기" : id, scope: id === "g" ? "group" : "private", ...(id === "g" ? { groups: ["t"] } : {}), editable: id !== "g" }, settings: { version: 1, query, density: 300 }, blocked: id === "a" };
    },
    async save(view) { this.kept.push(view.name); return { ...view, id: "new", editable: true }; },
    async remove() {}, async setDefault({ id }) { ran.push("default " + id); },
  }`;
  const grid = await make(page, server, table(`settings: { rowHeight: { min: 24, max: 60 } }, views: { store: (window.store = ${store}), scopes: ["private", "group"], groups: [{ value: "t", label: "팀" }] }`));
  const code = (run) => call(page, `(${run})().then(() => "", (error) => error.code)`);
  // 읽을 수 없는 조건이면 앞선 보기와 화면을 그대로 둔다.
  expect(await code('() => window.grid.applyView("broken")')).toBe("RESPONSE_INVALID");
  expect(await call(page, () => window.grid.getViews().currentId)).toBeNull();
  // 볼 수 없는 조건을 뺀 나머지를 새 보기로 저장하지 못한다.
  await call(page, () => window.grid.applyView("a"));
  await grid.settle("invalidQuery");
  expect((await grid.state()).layout.density).toBe("standard");
  expect(await code('() => window.grid.saveView({ name: "넓은 보기" })')).toBe("QUERY_INVALID");
  await call(page, () => window.grid.setPermissions({ copy: true }));
  await grid.settle("invalidQuery");
  expect(await call(page, () => window.store.kept)).toEqual([]);
  await call(page, () => window.grid.resetQuery());
  await grid.settle();
  // 읽는 사이 목록에서 사라진 보기는 되살아나지 않는다.
  await call(page, () => window.grid.runCommand("views"));
  await grid.element.locator(".omgr-views").getByText("팀 보기").first().waitFor();
  await call(page, async () => {
    let open;
    window.store.hold = new Promise((resolve) => { open = resolve; });
    const reading = window.grid.applyView("g");
    await new Promise((resolve) => setTimeout(resolve));
    window.store.saved = window.store.saved.filter(({ id }) => id !== "g");
    window.grid.runCommand("views");
    window.grid.runCommand("views");
    await new Promise((resolve) => setTimeout(resolve, 20));
    window.store.hold = null;
    open();
    await reading;
  });
  expect(await call(page, () => window.grid.getViews().views.map(({ id }) => id))).not.toContain("g");
  await expect(grid.element.locator(".omgr-views")).not.toContainText("팀 보기");
  // 보기 저장소가 로그인이 풀렸다고 하면 표도 비운다.
  await call(page, () => { window.store.fail = "SESSION_EXPIRED"; window.grid.runCommand("views"); window.grid.runCommand("views"); });
  await expect(grid.element).toHaveAttribute("data-status", "denied");
  await expect(grid.element.locator("[data-key]")).toHaveCount(0);
});

test("보기 목록을 연 적이 없어도 전체 초기화는 기본 지정을 푼다", async ({ page, server }) => {
  const store = "{ async list() { return { views: [], defaultId: null }; }, async read() {}, async save() {}, async remove() {}, async setDefault({ id }) { ran.push('default ' + id); } }";
  const grid = await make(page, server, table(`initialState: { version: 2, search: "", filters: {}, condition: null, sort: [], page: 1, pageSize: 10, selection: { all: false, keys: [] } }, views: { store: ${store} }`));
  await call(page, () => window.grid.resetAll());
  await grid.settle();
  await expect.poll(() => call(page, () => window.ran)).toEqual(["default null"]);
});

test("복사는 확인한 뒤에도 권한을 다시 보고, 부른 쪽과 입력란을 가려서 다룬다", async ({ page, server }) => {
  const grid = await make(page, server, table('panel: { items: ["detail"], open: "detail" }, detailHref: ({ key }) => "/o/" + key, rowClick: "none", renderDetail: ({ key }) => Object.assign(document.createElement("textarea"), { readOnly: true, value: "비밀 " + key })'));
  await cell(grid, "k2", 2).click();
  await call(page, () => { window.off = window.grid.on("beforeCopy", ({ source }) => { window.ran.push(source); return source !== "api"; }); });
  await call(page, () => window.grid.runCommand("copy"));
  await call(page, () => { window.grid.on("beforeSelect", ({ source }) => { window.ran.push("select " + source); return source !== "api"; }); window.grid.runCommand("toggleRow", { key: "k2" }); });
  expect(await call(page, () => window.ran)).toEqual(["api", "select api"]);
  expect((await grid.state()).selection.keys).toEqual([]);
  const fromField = () => call(page, () => {
    const field = document.querySelector(".omgr-panel-body textarea");
    field.focus();
    field.select();
    return !field.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, composed: true, clipboardData: new DataTransfer() }));
  });
  expect(await fromField()).toBe(false);
  // 확인하는 처리기가 권한을 거두면 허용했어도 복사하지 않는다.
  await call(page, () => {
    window.off();
    window.copied = 0;
    window.grid.on("copy", () => { window.copied += 1; });
    window.stop = window.grid.on("beforeCopy", () => { window.grid.setPermissions({ copy: false }); return true; });
    window.grid.runCommand("copyLink", { key: "k2" });
    window.stop();
  });
  expect(await call(page, () => window.copied)).toBe(0);
  await grid.settle();
  await cell(grid, "k2", 2).click();
  expect(await fromField()).toBe(true);
  // 닫은 패널에는 행의 값이 남지 않는다.
  await call(page, () => window.grid.closePanel());
  await expect(grid.element.locator(".omgr-panel-body")).toBeEmpty();
});

test("저장하지 않는 표의 단축키, 읽기 전용 메뉴, 링크와 취소한 전체 화면", async ({ page, server }) => {
  const grid = await make(page, server, table('settings: { keys: true }, interaction: "spreadsheet", detailHref: ({ key }) => "#" + key, contextMenu: () => [{ label: "고치기", run: () => ran.push("고치기") }, { label: "보기", readonly: true, run: () => ran.push("보기") }]'));
  await cell(grid, "k1", 1).locator("a").click();
  expect(await call(page, () => location.hash)).toBe("");
  await cell(grid, "k1", 1).locator("a").dblclick();
  await expect.poll(() => call(page, () => location.hash)).toBe("#k1");
  await call(page, () => window.grid.runCommand("help"));
  await page.locator('[data-focus="keyChange:refresh"]').click();
  await page.keyboard.press("F8");
  expect((await call(page, () => window.grid.getKeys()))).toEqual(expect.arrayContaining([{ keys: "F8", command: "refresh" }]));
  await page.keyboard.press("Escape");
  // 전체 화면을 기다리는 사이 원래 크기로 돌리면 늦은 답이 되살리지 않는다.
  expect(await call(page, async () => {
    let open;
    window.grid.requestFullscreen = () => new Promise((resolve) => { open = resolve; });
    window.grid.runCommand("fullscreen");
    window.grid.runCommand("maximize");
    open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    return [document.documentElement.style.overflow, window.grid.classList.contains("omgr-maximized")];
  })).toEqual(["", false]);
  const readonly = await make(page, server, table('interaction: "readonly", contextMenu: () => [{ label: "고치기", run: () => ran.push("고치기") }, { label: "보기", readonly: true, run: () => ran.push("보기") }]'));
  await cell(readonly, "k1", 1).click({ button: "right" });
  expect(await items(page)).toEqual(["보기"]);
});

test("네 가지 초기화는 정한 범위만 되돌린다", async ({ page, server }) => {
  const grid = await make(page, server, table('storage: { user: "u", menu: "r" }, views: {}, settings: { keys: true }'));
  const arrange = () => call(page, () => { window.grid.setSearch("이름"); window.grid.setColumnWidth("name", 300); window.grid.setColumnWidth("size", 200); window.grid.moveColumn("size", { before: "name" }); });
  const now = async () => { const { search, layout } = await grid.state(); return [search, layout.columns.widths, layout.columns.order]; };
  await arrange();
  expect(await call(page, () => window.grid.resetColumn("name"))).toBe(true);
  // 경계를 옮기면 왼쪽 열의 너비도 지킨다.
  expect((await now()).slice(0, 2)).toEqual(["이름", { kind: expect.any(Number), size: 200 }]);
  await call(page, () => window.grid.resetColumns());
  expect(await now()).toEqual(["이름", {}, ["name", "kind", "size"]]);
  await arrange();
  await call(page, () => window.grid.resetQuery());
  expect((await now()).slice(0, 2)).toEqual(["", expect.objectContaining({ name: 300, size: 200 })]);
  await call(page, async () => { await window.grid.saveView({ name: "남길 보기" }); window.grid.setPageSize(20); });
  await grid.element.locator("[data-command=views]").click();
  await grid.element.getByRole("button", { name: "남길 보기, 기본으로 지정" }).click();
  await expect.poll(() => call(page, () => window.grid.getViews().defaultId)).not.toBeNull();
  await grid.element.getByRole("button", { name: "모든 개인 설정 초기화" }).click();
  // 한 번 더 묻는다.
  expect((await now())[1]).toMatchObject({ name: 300, size: 200 });
  await grid.element.locator(".omgr-views-resets").getByRole("button", { name: /^초기화/ }).click();
  await expect.poll(async () => (await now()).slice(1)).toEqual([{}, ["name", "kind", "size"]]);
  expect(await call(page, () => window.grid.getViews())).toMatchObject({ views: [{ name: "남길 보기" }], currentId: null, defaultId: null });
  expect((await grid.state()).pageSize).toBe(10);
});

test("바꾼 컴포넌트만 앱의 것을 쓰고 던지면 기본 요소로 돌아간다", async ({ page, server }) => {
  const grid = await make(page, server, table(`filters: [{ key: "kind", label: "분류", options: [{ value: "가", label: "가" }, { value: "나", label: "나" }] }],
    toolbar: { items: ["refresh", "settings"] }, commands: { broken: { label: "깨진 일", run: () => { throw new Error("실패"); } } },
    components: {
      button: ({ label, run }) => { const element = document.createElement("button"); element.className = "mine"; element.textContent = "[" + label + "]"; element.onclick = run; return { element, set: ({ disabled }) => { if (disabled !== undefined) element.disabled = disabled; } }; },
      select: ({ options, change }) => { const element = document.createElement("div"); element.className = "pick"; for (const { value, label } of options) { const b = document.createElement("button"); b.textContent = label; b.onclick = () => change(value); element.append(b); } return { element, set: ({ value }) => { element.dataset.value = value; } }; },
      dialog: () => { throw new Error("깨짐"); },
      toast: ({ text }) => ran.push(text),
    }`));
  await expect(grid.element.locator("button.mine")).toHaveText(["[새로 고침]", "[표 설정]"]);
  await grid.element.locator("button.mine").nth(1).click();
  await expect(grid.element.locator(".omgr-settings")).toBeVisible();
  await page.keyboard.press("Escape");
  await grid.element.locator(".pick button", { hasText: "나" }).click();
  await expect(grid.element.locator(".pick")).toHaveAttribute("data-value", "나");
  expect((await grid.state()).filters).toEqual({ kind: "나" });
  await expect(grid.search).toHaveClass(/omgr-search-input/);
  await call(page, () => window.grid.runCommand("broken"));
  expect(await call(page, () => window.ran.length)).toBe(1);
  await expect(grid.element.locator(".omgr-notice")).toHaveText(await call(page, () => window.ran[0]));
  await call(page, () => window.grid.runCommand("help"));
  await expect(page.locator("dialog.omgr-dialog")).toBeVisible();
  await expect.poll(() => call(page, () => window.failures)).toContain("HANDLER_FAILED");
});

test.describe("터치", () => {
  test.use({ hasTouch: true });

  test("길게 누르면 메뉴가 열리고 손잡이로 범위를 넓히며 스크롤과 겹치지 않는다", async ({ page, server }) => {
    const grid = await make(page, server, table('rowClick: "select", height: 420, pageSize: 30'));
    const touch = await page.context().newCDPSession(page);
    const send = (type, x, y) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    const box = await cell(grid, "k2", 2).boundingBox();
    const [x, y] = [box.x + 20, box.y + 10];
    await send("touchStart", x, y);
    await page.waitForTimeout(650);
    await expect(menu(page)).toBeVisible();
    await send("touchEnd");
    await page.waitForTimeout(150);
    await expect(menu(page)).toBeVisible();
    // 손을 뗐다고 행을 고르지 않는다.
    expect((await grid.state()).selection.keys).toEqual([]);
    await page.keyboard.press("Escape");

    // 움직이면 스크롤이고 메뉴는 열리지 않는다.
    await send("touchStart", x, y + 150);
    for (let at = 1; at <= 6; at += 1) await send("touchMove", x, y + 150 - at * 15);
    await page.waitForTimeout(600);
    await send("touchEnd");
    await expect(menu(page)).toHaveCount(0);
    expect(await call(page, () => document.querySelector(".omgr-scroll").scrollTop)).toBeGreaterThan(20);
    await call(page, () => document.querySelector(".omgr-scroll").scrollTo(0, 0));

    await page.touchscreen.tap(x, y);
    const handle = grid.element.locator(".omgr-touch-handle");
    await expect(handle).toBeVisible();
    const from = await handle.boundingBox();
    const to = await cell(grid, "k5", 3).boundingBox();
    await send("touchStart", from.x + 22, from.y + 22);
    for (let at = 1; at <= 5; at += 1) await send("touchMove", from.x + 22 + ((to.x + 20 - from.x - 22) * at) / 5, from.y + 22 + ((to.y + 10 - from.y - 22) * at) / 5);
    await send("touchEnd");
    expect(await call(page, () => window.grid.getCells().count)).toBe(8);
    // 화면을 돌려도 고른 범위가 남는다.
    await page.setViewportSize({ width: 900, height: 1280 });
    expect(await call(page, () => window.grid.getCells().count)).toBe(8);
  });
});

test("표 설정을 Tab으로 지나갈 때 아래의 단추 줄이 초점이 있는 항목을 가리지 않는다", async ({ page, server }) => {
  await page.setViewportSize({ width: 1300, height: 800 });
  const columns = 'Array.from({ length: 30 }, (_, at) => ({ key: "c" + at, title: "열 " + at }))';
  for (const extra of ["", 'panel: { items: ["columns"], open: "columns" }']) {
    const grid = await make(page, server, `{ rows: [{ key: "k1" }], columns: ${columns}, settings: {}, ${extra} }`);
    if (!extra) await grid.element.locator(".omgr-settings-open").click();
    const box = grid.element.locator(".omgr-settings");
    await expect(box).toBeVisible();
    await box.locator("input, button").first().focus();
    const covered = [];
    for (let at = 0; at < 70; at += 1) {
      await page.keyboard.press("Tab");
      const hidden = await box.evaluate((host) => {
        const active = document.activeElement;
        const foot = host.querySelector(".omgr-settings-foot");
        if (!host.contains(active) || foot.contains(active)) return null;
        return active.getBoundingClientRect().bottom > foot.getBoundingClientRect().top + 1 ? active.outerHTML.slice(0, 80) : null;
      });
      if (hidden) covered.push(hidden);
    }
    expect(covered).toEqual([]);
  }
});

test("예제의 위쪽 테마 선택이 되살린 테마와 표 설정에서 바꾼 테마를 따른다", async ({ page, server }) => {
  await page.goto(`${server}/workspace.html`);
  const choice = page.locator("#theme");
  await expect(page.locator("omgr-grid")).toHaveAttribute("data-status", "ready");
  await choice.selectOption("omgr-dark");
  await expect.poll(() => page.evaluate(() => window.grid.getState().layout.theme)).toBe("omgr-dark");
  await page.waitForTimeout(400);
  await page.reload();
  await expect(page.locator("omgr-grid")).toHaveAttribute("data-status", "ready");
  await expect(choice).toHaveValue("omgr-dark");
  await page.evaluate(() => window.grid.setTheme("minimal"));
  await expect(choice).toHaveValue("minimal");
});

test("저절로 기억하는 설정을 남기지 못하면 장애마다 한 번 알린다", async ({ page, server }) => {
  await page.goto(`${server}/two.html`);
  const seen = await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    document.body.innerHTML = '<div id="own"></div>';
    const grid = await createGrid(document.querySelector("#own"), { columns: [{ key: "key", title: "키" }, { key: "name", title: "이름" }], rows: [{ key: "a", name: "가" }], storage: { user: "kim", menu: "full" } });
    const codes = [];
    const counts = [];
    grid.on("error", ({ code }) => { codes.push(code); });
    const { setItem } = Storage.prototype;
    const full = () => { Storage.prototype.setItem = () => { throw new DOMException("", "QuotaExceededError"); }; };
    const widen = async (width) => { grid.setColumnWidth("name", width); await new Promise((resolve) => setTimeout(resolve, 60)); counts.push(codes.length); };
    await new Promise((resolve) => setTimeout(resolve, 60));
    full();
    await widen(150);
    const said = grid.textContent.includes("이 기기에 저장하지 못했습니다.");
    await widen(160);
    Storage.prototype.setItem = setItem;
    await widen(170);
    full();
    await widen(180);
    Storage.prototype.setItem = setItem;
    return { counts, said, codes: [...new Set(codes)] };
  });
  expect(seen).toEqual({ counts: [1, 1, 1, 2], said: true, codes: ["STORAGE_FAILED"] });
});

test("옆 패널에 넣지 않은 창은 언어를 바꿔도 열려 있고 초점을 가져가지 않는다", async ({ page, server }) => {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    document.body.replaceChildren();
    window.grid = await createGrid(document.body, { rows: [{ key: "a", name: "하나" }], columns: [{ key: "name", title: "이름" }], settings: {}, panel: { items: ["detail"] } });
    window.grid.openSettings();
  });
  const settings = page.locator(".omgr-settings:not([hidden])");
  await expect(settings).toHaveCount(1);
  await page.locator(".omgr-search-input").focus();
  await page.evaluate(() => window.grid.setLocale("en"));
  await expect(settings).toHaveCount(1);
  expect(await settings.evaluate((element) => element.contains(document.activeElement))).toBe(false);
  // 구성을 바꿔 옆 패널로 들어가면 그 탭으로 이어진다.
  await page.evaluate(() => window.grid.setOptions({ panel: { items: ["detail", "columns"] } }));
  await page.evaluate(() => window.grid.openSettings());
  await expect(page.locator(".omgr-panel-box .omgr-settings")).toBeVisible();
});

test("설정 창의 항목을 빼도 머리글의 조작은 남고 옮길 수 없는 열에는 순서 단추가 없다", async ({ page, server }) => {
  const columns = 'columns: [{ key: "name", title: "이름", movable: false }, { key: "kind", title: "분류" }, { key: "size", title: "수량", type: "number" }]';
  const grid = await make(page, server, table(`${columns}, settings: { pins: false }`));
  const settings = grid.element.locator(".omgr-settings");
  const row = (title) => settings.locator(".omgr-settings-row", { hasText: title });
  await call(page, () => window.grid.openSettings());
  await expect(row("이름").locator(".omgr-step")).toHaveCount(0);
  await expect(row("분류").locator(".omgr-step")).toHaveCount(2);
  // 단추가 없는 줄에서도 너비 칸의 자리가 맞는다.
  const edge = (title) => row(title).locator('input[type="number"]').evaluate((element) => Math.round(element.getBoundingClientRect().right));
  expect(await edge("이름")).toBe(await edge("분류"));
  const shown = async (option) => {
    await call(page, (value) => window.grid.setOptions({ settings: { pins: false, columns: value } }), option);
    await call(page, () => window.grid.openSettings());
    return Promise.all(['input[type="checkbox"]', 'input[type="number"]', ".omgr-step", ".omgr-settings-columns + .omgr-settings-actions button"].map((what) => settings.locator(what).count()));
  };
  expect(await shown({ width: false, order: false })).toEqual([3, 0, 0, 1]);
  await expect(grid.element.locator("thead .omgr-resizer")).toHaveCount(3);
  expect(await shown({ visibility: false })).toEqual([0, 3, 4, 1]);
  await expect(row("분류")).toContainText("분류");
  expect(await shown({ visibility: false, width: false })).toEqual([0, 0, 4, 0]);
  expect(await shown(false)).toEqual([0, 0, 0, 0]);
});

test("체크박스를 끈 표는 Space와 메뉴로 행을 고르지 않는다", async ({ page, server }) => {
  const picked = async (extra) => {
    const grid = await make(page, server, table(extra));
    await cell(grid, "k2", 2).click({ button: "right" });
    const names = await items(page);
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    // 누르면 고르는 표에서는 누르지 않고 셀로 옮긴다.
    await call(page, () => window.grid.focusCell(1, 1));
    await page.keyboard.press("Space");
    return [names.includes("행 선택 또는 해제"), (await grid.state()).selection.keys.length];
  };
  expect(await picked("")).toEqual([true, 1]);
  expect(await picked("checkboxes: false")).toEqual([false, 0]);
  expect(await picked('checkboxes: false, rowClick: "select"')).toEqual([true, 1]);
  expect(await picked('checkboxes: false, keys: { Space: "toggleRow" }')).toEqual([false, 1]);
});

test("함께 정렬할 열의 수가 차면 맨 뒤의 정렬을 바꾸고 지역이 붙은 언어도 받는다", async ({ page, server }) => {
  const grid = await make(page, server, table('maxSortKeys: 2, locale: "en-US", messages: { "status.noMatch": "Nothing here." }'));
  const click = (key, modifiers = ["Shift"]) => grid.element.locator(`thead th[data-column="${key}"] .omgr-sort`).click({ modifiers });
  for (const key of ["name", "kind", "size"]) await click(key);
  await grid.settle();
  expect((await grid.state()).sort.map(({ key }) => key)).toEqual(["name", "size"]);
  expect(await call(page, () => { try { window.grid.setSorts(["name", "kind", "size"].map((key) => ({ key, direction: "asc" }))); } catch (error) { return error.code; } return "ok"; })).not.toBe("");
  expect((await grid.state()).sort.length).toBe(2);
  await expect(grid.element).toHaveAttribute("lang", "en-US");
  await call(page, () => window.grid.setSearch("없는 글자"));
  await grid.settle("noMatch");
  await expect(grid.element.locator(".omgr-state")).toContainText("Nothing here.");
  await expect(grid.element.locator(".omgr-state-text")).toHaveCount(0);
});
