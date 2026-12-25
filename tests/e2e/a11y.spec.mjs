// WCAG 2.2 AA 자동 점검과 키보드, 고대비, 확대, 움직임 줄이기
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, test } from "./fixtures.mjs";

const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const RULES = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** 어긴 규칙과 그 요소. 없으면 빈 배열이다. */
async function audit(page, within = "#own") {
  await page.evaluate(axe);
  return page.evaluate(async ([place, rules]) => {
    const { violations } = await window.axe.run({ include: [place], exclude: [[".omgr-watermark"]] }, { runOnly: rules, resultTypes: ["violations"] });
    return violations.flatMap(({ id, nodes }) => nodes
      // «1쪽»은 보이는 글자 1을 담고 있다. 검사 도구는 낱말 단위로 견주어 다르다고 본다.
      .filter((node) => !(id === "label-content-name-mismatch" && node.html.includes("omgr-page")))
      // 고치는 칸은 그 칸의 편집기가 덮고 있다.
      .filter((node) => !(id === "target-size" && node.html.includes("omgr-editing")))
      .map((node) => `${id}: ${node.html.slice(0, 160)} | ${(node.any[0] ?? node.all[0] ?? node.none[0])?.message.slice(0, 170)}`));
  }, [within, RULES]);
}

const ROWS = Array.from({ length: 30 }, (_, at) => ({ id: `r${at}`, up: at % 3 === 0 ? null : `r${at - (at % 3)}`, code: String(1000 + at), state: ["wait", "sent"][at % 2], amount: at * 1300, paid: at % 2 === 0, day: `2026-07-${String((at % 27) + 1).padStart(2, "0")}`, memo: `가상 메모 ${at}` }));

async function make(page, server, options = {}) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([rows, given]) => {
    const omgr = await import("omgr");
    document.body.innerHTML = '<main id="own" style="max-width:none;padding:12px"></main>';
    document.body.style.background = given.theme?.includes("dark") ? "#171b1f" : "#fff";
    window.grid = await omgr.createGrid(document.querySelector("#own"), {
      rows, rowKey: "id", label: "주문", height: 460, pageSize: 10, editing: { when: "manual", rows: { add: true, remove: true } }, settings: {}, find: true, contextMenu: true,
      storage: { user: "u", menu: "a11y" }, toolbar: { show: "both", items: ["undo", "copy", "find", "settings", "maximize"] },
      filters: [{ key: "state", label: "상태", options: [{ value: "wait", label: "준비" }, { value: "sent", label: "배송" }] }],
      columns: [
        { key: "code", title: "주문 코드", searchable: true, pin: "left" }, { key: "state", title: "상태", editable: true, options: [{ value: "wait", label: "준비" }, { value: "sent", label: "배송" }], cell: { kind: "badge", tones: { wait: "warning", sent: "success" } } },
        { key: "amount", title: "금액", type: "number", editable: true, rules: { max: 90_000 } }, { key: "paid", title: "결제", cell: "check", editable: true }, { key: "day", title: "주문일", type: "date", editable: true }, { key: "memo", title: "메모", editable: true },
      ],
      ...given,
    });
  }, [ROWS, options]);
  await expect(page.locator("#own tr[data-key]").first()).toBeVisible();
  return page.locator("#own");
}

for (const theme of ["omgr-light", "omgr-dark", "minimal", "enterprise", "spreadsheet", "modern-dark"]) {
  test(`${theme} 테마의 목록, 선택, 편집과 메뉴가 WCAG 2.2 AA 자동 검사를 통과한다`, async ({ page, server }) => {
    const own = await make(page, server, { theme });
    expect(await audit(page)).toEqual([]);
    await own.locator('tr[data-key="r1"] .omgr-check input').click();
    await page.evaluate(() => { grid.setCells([{ key: "r2", column: "memo", value: "고침" }, { key: "r3", column: "amount", value: 99_999_999 }]); grid.deleteRows(["r4"]); grid.addRow({ code: "0" }); grid.focusCell(1, 2); });
    expect(await audit(page)).toEqual([]);
    await own.locator('tr[data-key="r5"] td').nth(2).click({ button: "right" });
    await expect(page.getByRole("menu")).toBeVisible();
    expect(await audit(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await page.evaluate(() => grid.editCell("r1", "state"));
    await expect(page.locator(".omgr-editor-drop").getByRole("option").first()).toBeVisible();
    expect(await audit(page)).toEqual([]);
  });
}

test("설정, 상세 조건, 찾기와 작업·인쇄 창이 자동 검사를 통과한다", async ({ page, server }) => {
  const own = await make(page, server, { advancedSearch: true, printing: true, height: 420 });
  await page.evaluate(() => grid.openFind({ text: "가상", replace: true }));
  expect(await audit(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await own.getByRole("button", { name: "표 설정" }).first().click();
  await expect(own.locator(".omgr-settings")).toBeVisible();
  expect(await audit(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await own.getByRole("button", { name: "상세 조건" }).click();
  expect(await audit(page)).toEqual([]);
  await page.evaluate(() => grid.openPrint());
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await audit(page)).toEqual([]);
});

test("계층, 묶기와 여러 단의 머리글이 자동 검사를 통과한다", async ({ page, server }) => {
  const own = await make(page, server, { tree: { parent: "up", expanded: true, select: "all" } });
  await expect(own.getByRole("treegrid")).toBeVisible();
  expect(await audit(page)).toEqual([]);
  // 단계, 형제의 수와 순번, 펼침을 알린다.
  await expect(own.locator('tr[data-key="r1"]')).toHaveAttribute("aria-level", "2");
  await expect(own.locator('tr[data-key="r1"]')).toHaveAttribute("aria-setsize", "2");
  await expect(own.locator('tr[data-key="r0"]')).toHaveAttribute("aria-expanded", "true");
  await make(page, server, { group: { by: ["state"], expanded: true, user: true }, columnGroups: [{ key: "g", title: "값", children: ["amount", "paid"] }] });
  expect(await audit(page)).toEqual([]);
});

test("카드형 보기와 편집 창이 자동 검사를 통과한다", async ({ page, server }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await make(page, server, { cards: { mode: "card", badge: "state", fields: 3 }, editing: { when: "manual", sheet: true } });
  expect(await audit(page)).toEqual([]);
  await page.evaluate(() => { grid.focusCell(1, 2); grid.runCommand("editCell"); });
  await expect(page.locator(".omgr-edit-sheet")).toBeVisible();
  expect(await audit(page)).toEqual([]);
});

test("현재 셀, 정렬, 범위와 입력 오류를 보조 기술에 알린다", async ({ page, server }) => {
  const own = await make(page, server, { paging: "all" });
  const grid = own.getByRole("grid");
  await expect(grid).toHaveAttribute("aria-label", "주문");
  await expect(grid).toHaveAttribute("aria-multiselectable", "true");
  await page.evaluate(() => window.grid.focusCell(1, 2));
  // 초점이 실제로 있는 요소가 현재 셀을 가리킨다.
  const current = await page.evaluate(() => { const at = document.activeElement; const cell = at.hasAttribute("aria-activedescendant") ? document.getElementById(at.getAttribute("aria-activedescendant")) : at; return cell?.textContent.trim(); });
  expect(current).toBe("1300");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(own.locator('td[aria-selected="true"]')).toHaveCount(2);
  await own.locator('th[data-item="amount"] button').first().click();
  await expect(own.locator('th[data-item="amount"]')).toHaveAttribute("aria-sort", "ascending");
  await page.evaluate(() => window.grid.setCells([{ key: "r0", column: "amount", value: 99_999_999 }]));
  await expect(own.locator('tr[data-key="r0"] td[aria-invalid="true"]')).toHaveCount(1);
});

test("Tab으로 표를 지나갈 수 있고 초점이 늘 보인다", async ({ page, server, browserName }) => {
  // Safari는 기본 설정에서 Option과 함께 눌러야 단추와 링크에도 멈춘다.
  const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
  const own = await make(page, server);
  await page.evaluate(() => { const after = document.createElement("button"); after.id = "after"; after.textContent = "뒤"; document.querySelector("#own").append(after); });
  await own.getByRole("grid").and(page.locator('[aria-description="Esc를 누른 다음 Tab을 누르면 표 밖으로 나갑니다."]')).waitFor();
  await page.evaluate(() => document.querySelector("#own input").focus());
  const stops = [];
  for (let step = 0; step < 40; step += 1) {
    const at = await page.evaluate(() => {
      const { activeElement: node } = document;
      const style = getComputedStyle(node);
      const ring = (one) => one.outlineStyle !== "none" && Number.parseFloat(one.outlineWidth) > 0;
      const box = node.getBoundingClientRect();
      return { id: node.id, cell: node.matches("td"), name: node.className, shown: ring(style) || style.boxShadow !== "none", inside: box.width > 0 && box.bottom > 0 };
    });
    stops.push(at);
    if (at.id === "after") break;
    // 셀에 들어가면 Tab은 다음 칸으로 간다. Esc를 누르면 표를 지나간다.
    if (at.cell) await page.keyboard.press("Escape");
    await page.keyboard.press(tab);
  }
  expect(stops.at(-1).id).toBe("after");
  expect(stops.filter(({ shown, inside }) => !shown || !inside)).toEqual([]);
  // 셀마다 멈추지 않는다.
  expect(stops.length).toBeLessThan(30);
  await expect(own).toBeVisible();
});

test("고대비와 움직임 줄이기에서도 상태가 남는다", async ({ page, server }) => {
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  const own = await make(page, server);
  await own.locator('tr[data-key="r1"] .omgr-check input').click();
  await page.evaluate(() => { grid.setCells([{ key: "r2", column: "memo", value: "고침" }]); grid.focusCell(3, 2); });
  const [picked, plain] = await page.evaluate(() => ["r1", "r5"].map((key) => { const style = getComputedStyle(document.querySelector(`tr[data-key="${key}"] td:nth-child(6)`)); return [style.backgroundColor, style.outlineStyle, style.boxShadow, style.borderInlineStartStyle].join(); }));
  expect(picked).not.toBe(plain);
  const moving = await page.evaluate(() => document.getAnimations().filter((one) => one.effect.getComputedTiming().duration > 1 && one.playState === "running").length);
  expect(moving).toBe(0);
});

test("400%로 확대한 너비에서 단추와 메뉴가 잘리지 않는다", async ({ page, server }) => {
  // 1280px 화면을 400%로 키우면 CSS로 320px이다.
  await page.setViewportSize({ width: 320, height: 640 });
  const own = await make(page, server);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const outside = await own.evaluate((host) => [...host.querySelectorAll("button, input, select")].filter((node) => !node.closest(".omgr-scroll") && node.checkVisibility()).filter((node) => { const box = node.getBoundingClientRect(); return box.width > 0 && (box.left < -1 || box.right > 321); }).map((node) => node.outerHTML.slice(0, 120)));
  expect(outside).toEqual([]);
  await own.locator('tr[data-key="r2"] td').nth(1).click({ button: "right" });
  const box = await page.getByRole("menu").first().boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
});

test("선택 건수가 바뀌면 알림 영역이 전한다", async ({ page, server }) => {
  const own = await make(page, server);
  const said = own.locator(".omgr-unseen[role=status]").first();
  await expect(said).toHaveText("");
  await own.locator('tr[data-key="r1"] .omgr-check input').click();
  await expect(said).toHaveText("1건 선택");
  await own.locator('tr[data-key="r3"] .omgr-check input').click();
  await expect(said).toHaveText("2건 선택");
  await page.evaluate(() => grid.selectAll());
  await expect(said).toHaveText("검색 결과 30건 선택");
  await page.evaluate(() => grid.clearSelection());
  await expect(said).toHaveText("선택한 행이 없습니다");
});

test("강제 색에서도 정렬 방향이 머리글 바탕과 다른 색으로 보인다", async ({ page, server }) => {
  await page.emulateMedia({ forcedColors: "active" });
  const own = await make(page, server, { defaultSort: { key: "amount", direction: "desc" } });
  const colors = await own.locator('th[aria-sort="descending"]').evaluate((head) => {
    const mark = getComputedStyle(head.querySelector(".omgr-sort-mark"));
    return [mark.backgroundColor, mark.opacity, getComputedStyle(head).backgroundColor];
  });
  expect(colors[0]).not.toBe(colors[2]);
  expect(colors[0]).not.toBe("rgba(0, 0, 0, 0)");
  expect(colors[1]).toBe("1");
});

test("입력칸의 안내 글은 모든 테마에서 4.5:1을 넘는다", async ({ page, server }) => {
  const own = await make(page, server);
  for (const theme of ["omgr-light", "omgr-dark", "minimal", "enterprise", "spreadsheet", "modern-dark"]) {
    await page.evaluate((name) => grid.setTheme(name), theme);
    const ratio = await own.locator(".omgr-search-input").evaluate((input) => {
      const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const light = (color) => {
        paint.fillStyle = color;
        paint.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...paint.getImageData(0, 0, 1, 1).data].map((value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      let back = input;
      while (getComputedStyle(back).backgroundColor === "rgba(0, 0, 0, 0)") back = back.parentElement;
      const { color, opacity } = getComputedStyle(input, "::placeholder");
      const [one, other] = [light(color), light(getComputedStyle(back).backgroundColor)].toSorted((a, b) => b - a);
      return opacity === "1" ? (one + 0.05) / (other + 0.05) : 0;
    });
    expect(ratio, theme).toBeGreaterThanOrEqual(4.5);
  }
});
