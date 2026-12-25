// 자료를 기다리는 영역의 막과 스피너
import { expect, test } from "./fixtures.mjs";

/** 이름이 `pattern`에 맞는 요청을 `go()`를 부를 때까지 붙잡는다. */
async function stall(page, pattern) {
  let go;
  const gate = new Promise((resolve) => { go = resolve; });
  await page.route(pattern, async (route) => {
    await gate;
    await route.continue().catch(() => {});
  });
  return go;
}

const spinner = (area) => area.locator(".omgr-veil .omgr-spinner");

test("엔진을 내려받는 동안과 첫 조회에는 표의 자리를, 다시 조회할 때는 보던 행 위를 덮는다", async ({ page, server }) => {
  const engine = await stall(page, /omgr_web_bg\.wasm/);
  await page.goto(`${server}/two.html`);
  await expect(spinner(page.locator(".omgr-pending").first())).toBeVisible();
  const query = await stall(page, /orders\/query/);
  engine();
  const body = page.locator(".omgr-body").first();
  await expect(spinner(body)).toBeVisible();
  expect((await body.boundingBox()).height).toBeGreaterThanOrEqual(240);
  await expect(page.locator(".omgr-pending")).toHaveCount(0);
  query();
  await expect(body.locator("tr[data-key]").first()).toBeVisible();
  await expect(spinner(body)).toHaveCount(0);

  const again = await stall(page, /orders\/query/);
  await page.locator(".omgr-sort").first().click();
  await expect(spinner(body)).toBeVisible();
  // 막은 표를 다 덮고 뒤의 행은 남아 있다.
  await expect(body.locator("tr[data-key]").first()).toBeVisible();
  const [cover, area] = [await body.locator(".omgr-veil").boundingBox(), await body.boundingBox()];
  expect([Math.round(cover.width), Math.round(cover.height)]).toEqual([Math.round(area.width), Math.round(area.height)]);
  again();
  await expect(spinner(body)).toHaveCount(0);
});

test("금방 온 답에는 막이 보이지 않는다", async ({ page, server }) => {
  await page.goto(`${server}/two.html`);
  await expect(page.locator("tr[data-key]").first()).toBeVisible();
  const seen = await page.evaluate(async () => {
    const { createGrid } = await import("/dist/index.js");
    const place = document.querySelector("main").appendChild(document.createElement("div"));
    const grid = await createGrid(place, {
      rowKey: "key", storage: null, columns: [{ key: "key", title: "키" }],
      loadPage: async ({ pageSize }) => { await new Promise((done) => setTimeout(done, 30)); return { rows: [{ key: "a" }], total: 1, page: 1, pageSize, resultId: "r" }; },
    });
    await new Promise((done) => setTimeout(done, 200));
    let shown = 0;
    const watch = setInterval(() => { const veil = grid.querySelector(".omgr-veil"); if (veil && getComputedStyle(veil).visibility === "visible") shown += 1; }, 2);
    await grid.refresh();
    await new Promise((done) => setTimeout(done, 200));
    clearInterval(watch);
    return shown;
  });
  expect(seen).toBe(0);
});

test("화면 전체를 불러올 때는 전체를 덮고, 끝나거나 실패하면 걷는다", async ({ page, server }) => {
  const script = await stall(page, /dist\/index\.js/);
  const going = page.goto(`${server}/#/orders/ord-0006`);
  const full = page.locator(".omgr-veil-full");
  await expect(full).toContainText("화면을 준비하는 중입니다.");
  const order = await stall(page, /api\/orders\/ord-0006/);
  script();
  await going;
  await expect(full).toHaveText("주문을 불러오는 중입니다.");
  const { width, height } = page.viewportSize();
  expect(await full.boundingBox()).toEqual({ x: 0, y: 0, width, height });
  // 뒤의 단추로는 들어가지 못한다.
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  order();
  await expect(page.locator("#detail-fields")).toContainText("0006");
  await expect(full).toHaveCount(0);
  await expect(page.locator("#detail-title")).toBeFocused();

  await page.route(/api\/orders\/ord-0007/, (route) => route.abort());
  await page.goto(`${server}/#/orders/ord-0007`);
  await expect(page.locator("#detail-status")).toContainText("불러오지 못했습니다");
  await expect(full).toHaveCount(0);
});

test("긴 목록에서 멀리 옮겨 가면 받을 때까지 스피너가 보이고 스크롤은 막지 않는다", async ({ page, server }) => {
  await page.goto(`${server}/long.html`);
  const area = page.locator(".omgr-body").first();
  await expect(area.locator("tr[data-key]").first()).toBeVisible();
  const go = await stall(page, /orders\/query/);
  await area.locator(".omgr-scroll").evaluate((element) => { element.scrollTop = element.scrollHeight / 2; });
  await expect(spinner(area)).toBeVisible();
  expect(await area.locator(".omgr-loading").evaluate((element) => getComputedStyle(element).pointerEvents)).toBe("none");
  go();
  await expect(spinner(area)).toHaveCount(0);
  await expect(area.locator("tr[data-key]").first()).toBeVisible();
});

test("펼친 상세, 차트와 피벗도 기다리는 동안 저마다 돈다", async ({ page, server }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`${server}/two.html`);
  await expect(page.locator("tr[data-key]").first()).toBeVisible();
  const drawn = (selector) => page.locator(selector).first().evaluate((element) => {
    const [dim, ring] = ["::before", "::after"].map((name) => getComputedStyle(element, name));
    return [dim.visibility, dim.backgroundColor !== "rgba(0, 0, 0, 0)", ring.visibility, ring.animationName.includes("omgr-spin")];
  });
  await page.evaluate(async () => {
    const { createGrid } = await import("/dist/index.js");
    const place = document.querySelector("main").appendChild(Object.assign(document.createElement("div"), { id: "own" }));
    window.own = await createGrid(place, { rowKey: "key", storage: null, columns: [{ key: "key", title: "키" }], rows: [{ key: "a" }], renderExpanded: () => new Promise(() => {}) });
  });
  await page.locator("#own .omgr-expander").click();
  await expect.poll(() => drawn("#own .omgr-expanded .omgr-wait")).toEqual(["visible", true, "visible", true]);

  await page.goto(`${server}/pivot.html`);
  await expect(page.locator(".omgr-pivot-board tr[data-key]").first()).toBeVisible();
  await page.locator(".omgr-pivot-board").first().evaluate((element) => element.setAttribute("aria-busy", "true"));
  await expect.poll(() => drawn(".omgr-pivot-body")).toEqual(["visible", true, "visible", true]);
  await page.goto(`${server}/charts.html`);
  await expect(page.locator(".omgr-chart-canvas").first()).toBeVisible();
  await page.locator(".omgr-chart-area").first().evaluate((element) => element.setAttribute("aria-busy", "true"));
  await expect.poll(() => drawn(".omgr-chart-area")).toEqual(["visible", true, "visible", true]);
});

test("딤 색상, 짙기와 스피너를 앱 전체와 표마다 정하고 뒤의 화면은 그대로 비친다", async ({ page, server }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`${server}/two.html`);
  await expect(page.locator("tr[data-key]").first()).toBeVisible();
  const look = (selector) => page.locator(selector).last().evaluate((element) => [getComputedStyle(element).backgroundColor, getComputedStyle(element.querySelector(".omgr-spinner")).animationName]);
  await page.evaluate(async () => {
    const { createGrid, setLoadingStyle, showLoading } = await import("/dist/index.js");
    Object.assign(window, { setLoadingStyle, showLoading });
    setLoadingStyle({ spinner: "dots", dimColor: "#ff0000", dimOpacity: 0.5 });
    window.finish = showLoading();
    const place = document.querySelector("main").appendChild(Object.assign(document.createElement("div"), { id: "own" }));
    window.wait = null;
    window.own = await createGrid(place, {
      rowKey: "key", storage: null, columns: [{ key: "key", title: "키" }], loading: { spinner: "bars", dimColor: "blue" },
      loadPage: async ({ pageSize }) => { await wait; return { rows: [{ key: "a" }], total: 1, page: 1, pageSize, resultId: "r" }; },
    });
  });
  expect(await look("body > .omgr-veil")).toEqual(["color(srgb 1 0 0 / 0.5)", "omgr-spinner-dots"]);
  await page.evaluate(() => { finish(); wait = new Promise((done) => { window.go = done; }); own.refresh(); });
  // 적지 않은 짙기는 앱 전체의 값을 따른다.
  await expect.poll(() => look("#own .omgr-veil")).toEqual(["color(srgb 0 0 1 / 0.5)", "omgr-spinner-bars"]);
  // 막만 덮고 행은 따로 흐리게 하지 않는다.
  expect(await page.locator("#own .omgr-rows").evaluate((element) => getComputedStyle(element).opacity)).toBe("1");
  await page.evaluate(() => { go(); setLoadingStyle({ spinner: () => Object.assign(document.createElement("b"), { textContent: "잠시만" }) }); window.finish = showLoading(); });
  await expect(page.locator("body > .omgr-veil b")).toHaveText("잠시만");
  await page.evaluate(() => { finish(); setLoadingStyle(); });
  expect(await page.evaluate(() => { try { setLoadingStyle({ spinner: "wheel" }); return "ok"; } catch (error) { return error.name; } })).toBe("TypeError");
});

test("목록에서 주문을 열면 답이 올 때까지 목록이 막 뒤에 남는다", async ({ page, server }) => {
  await page.goto(`${server}/`);
  await expect(page.locator("tr[data-key]").first()).toBeVisible();
  const go = await stall(page, /api\/orders\/ord-/);
  await page.locator(".omgr-detail-link").first().click();
  await expect(page.locator(".omgr-veil-full")).toHaveText("주문을 불러오는 중입니다.");
  await expect(page.locator("tr[data-key]").first()).toBeVisible();
  go();
  await expect(page.locator("#detail-fields")).toContainText("0001");
  await expect(page.locator("tr[data-key]")).toHaveCount(0);
});

for (const [name, reducedMotion, options] of [["움직임 줄이기", "reduce", {}], ["motion: none", "no-preference", { motion: "none" }]]) {
  test(`${name}에서는 대기 표시가 돌지 않고 보인다`, async ({ page, server }) => {
    await page.emulateMedia({ reducedMotion });
    await page.goto(`${server}/two.html`);
    await page.evaluate(async (given) => {
      const { createGrid } = await import("omgr");
      const place = document.querySelector("main").appendChild(Object.assign(document.createElement("div"), { id: "own" }));
      window.own = await createGrid(place, { rowKey: "key", columns: [{ key: "key", title: "키" }], loadPage: () => new Promise(() => {}), ...given });
    }, options);
    const spinner = page.locator("#own .omgr-spinner").first();
    await expect(spinner).toBeVisible();
    await page.waitForTimeout(200);
    const running = await page.evaluate(() => window.own.getAnimations({ subtree: true }).filter((one) => one.playState === "running" && one.effect.getComputedTiming().iterations === Infinity).length);
    expect(running).toBe(0);
    await expect(page.locator("#own")).toContainText("불러오는 중");
  });
}

test("다른 시스템의 HTML과 CSS로 스피너를 만들고, 그 CSS는 밖으로 새지 않으며 실행하는 것은 넣지 않는다", async ({ page, server }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`${server}/two.html`);
  await expect(page.locator("tr[data-key]").first()).toBeVisible();
  const look = await page.evaluate(async () => {
    const { createGrid, setLoadingStyle, showLoading } = await import("omgr");
    const html = '<div class="wheel" onclick="window.ran = 1"><b class="omgr-button"></b><script>window.ran = 1</scr' + 'ipt><img src="javascript:window.ran=1" onerror="window.ran = 1"></div>';
    const css = ":root { --size: 24px } .wheel { width: var(--size); animation: turn 1s linear infinite } body, .omgr-button { color: red } @keyframes turn { to { rotate: 1turn } }";
    const before = getComputedStyle(document.body).color;
    setLoadingStyle({ spinner: { html, css } });
    const finish = showLoading();
    const place = document.querySelector("body > .omgr-veil .omgr-spinner-given");
    const wheel = place.shadowRoot.querySelector(".wheel");
    const shown = [getComputedStyle(wheel).width, getComputedStyle(wheel).animationName, getComputedStyle(document.body).color === before];
    const kept = place.shadowRoot.innerHTML;
    finish();
    // CSS가 없으면 페이지의 클래스를 쓴다. 표에 적은 것이 앱 전체보다 먼저다.
    const box = document.querySelector("main").appendChild(Object.assign(document.createElement("div"), { id: "own" }));
    await createGrid(box, { rowKey: "key", storage: null, columns: [{ key: "key", title: "키" }], loading: { spinner: { html: '<i class="page-name"></i>' } }, loadPage: () => new Promise(() => {}) });
    const failed = [];
    for (const spinner of [{ html: "" }, { css: "a {}" }, { html: "<i></i>", css: 3 }]) {
      try { setLoadingStyle({ spinner }); } catch (error) { failed.push(error.name); }
      await createGrid(document.createElement("div"), { rows: [], rowKey: "key", columns: [{ key: "key", title: "키" }], loading: { spinner } }).catch(({ path }) => failed.push(path));
    }
    // 남는 것이 없으면 기본 고리가 돈다.
    setLoadingStyle({ spinner: { html: "<script>1</scr" + "ipt>" } });
    const end = showLoading();
    const fallback = document.querySelectorAll("body > .omgr-veil .omgr-spinner").length;
    end();
    setLoadingStyle();
    return { shown, kept, failed, fallback, ran: window.ran ?? null };
  });
  expect(look).toEqual({
    shown: ["24px", "turn", true], kept: '<div class="wheel"><b class="omgr-button"></b><img></div>',
    failed: ["TypeError", "loading.spinner", "TypeError", "loading.spinner", "TypeError", "loading.spinner"], fallback: 1, ran: null,
  });
  await expect(page.locator("#own .omgr-spinner-given > i.page-name")).toHaveCount(1);
  await expect(page.locator("#own .omgr-spinner-given")).toBeVisible();
  await expect(page.locator("#own .omgr-spinner-still").first()).toBeHidden();
  // 움직임을 줄인 기기에서는 멈춘 고리가 대신 보인다.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator("#own .omgr-spinner-given")).toBeHidden();
  await expect(page.locator("#own .omgr-spinner-still").first()).toBeVisible();
});

test("화면 구성 예제에서 다른 시스템의 스피너를 고르거나 붙여 넣어 바로 본다", async ({ page, server }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`${server}/workspace.html`);
  await expect(page.locator("omgr-grid")).toHaveAttribute("data-status", "ready");
  const form = page.locator("#waiting");
  await expect(form.getByLabel("HTML")).toBeHidden();
  await form.getByLabel("스피너").selectOption("custom");
  await form.getByLabel("예시").selectOption({ label: "SVG 호 (Material 방식)" });
  await form.getByRole("button", { name: "표에서 보기" }).click();
  await expect(page.locator("#orders .omgr-veil .omgr-spinner-given svg.arc")).toBeVisible();
  await expect(page.locator("#orders .omgr-veil")).toHaveCount(0);
  await form.getByLabel("HTML").fill('<strong class="mark">잠깐만요</strong>');
  await form.getByLabel("CSS").fill(".mark { color: rgb(1, 2, 3); }");
  await form.getByRole("button", { name: "전체 화면에서 보기" }).click();
  await expect(page.locator("body > .omgr-veil strong")).toHaveCSS("color", "rgb(1, 2, 3)");
});
