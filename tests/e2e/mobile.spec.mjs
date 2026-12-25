// 카드형 보기, 화면을 채우는 편집 창과 화면 회전
import { expect, test } from "./fixtures.mjs";

const COLUMNS = `[
  { key: "code", title: "주문 코드" }, { key: "state", title: "상태", editable: true, options: [{ value: "wait", label: "준비 중" }, { value: "sent", label: "배송 중" }] },
  { key: "buyer", title: "주문자", editable: true, rules: { required: true } }, { key: "amount", title: "금액", type: "number", editable: true, rules: { min: 1 } },
  { key: "paid", title: "결제", cell: "check", editable: true }, { key: "memo", title: "메모", editable: true, editor: "textarea" }, { key: "place", title: "창고" }, { key: "note", title: "비고" }]`;
const ROWS = `Array.from({ length: 200 }, (_, at) => ({ id: "r" + (at + 1), code: "0" + (1000 + at), state: at % 2 ? "sent" : "wait", buyer: "가상 " + (at + 1), amount: 1000 + at, paid: at % 3 === 0, memo: "", place: "가", note: "" }))`;

async function make(page, server, options = "{}") {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([given, columns, rows]) => {
    const omgr = await import("omgr");
    document.body.innerHTML = '<main id="own" style="margin:0;padding:0;max-width:none"></main>';
    const read = (text) => new Function(`return (${text})`)();
    window.told = [];
    window.grid = await omgr.createGrid(document.querySelector("#own"), { columns: read(columns), rows: read(rows), rowKey: "id", paging: "all", height: 560, cards: { badge: "state", fields: 3 }, editing: { when: "manual" }, ...read(given) });
    grid.on("layout", (event) => told.push(event.kind));
  }, [options, COLUMNS, ROWS]);
  await expect(page.locator("#own tr[data-key]").first()).toBeVisible();
  return page.locator("#own");
}

const run = (page, code, ...args) => page.evaluate(code, ...args);
const field = (own, key, title) => own.locator(`tr[data-key="${key}"] td[data-label="${title}"]`);
const cards = (own) => own.locator("[data-cards]");

test.describe("휴대폰", () => {
  test.use({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true });

  test("화면을 돌려 카드와 표를 오가도 고른 행과 편집값이 남는다", async ({ page, server }) => {
    const own = await make(page, server);
    await expect(cards(own)).toHaveCount(1);
    // 가로로 넘치지 않는다.
    expect(await run(page, () => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll("#own .omgr-scroll")].every((node) => node.scrollWidth <= node.clientWidth))).toBe(true);
    await own.locator('tr[data-key="r2"] .omgr-check input').tap();
    await field(own, "r2", "주문자").tap();
    await page.waitForTimeout(400);
    await field(own, "r2", "주문자").tap();
    const sheet = page.getByRole("dialog", { name: "01001, 주문자" });
    await sheet.getByRole("textbox").fill("고친 이름");
    await sheet.getByRole("button", { name: "완료" }).tap();
    await expect(sheet).toHaveCount(0);
    await expect(field(own, "r2", "주문자")).toHaveText("고친 이름");
    const facts = () => run(page, () => ({ keys: grid.getState().selection.keys, cell: [grid.getCells().key, grid.getCells().column], changes: grid.getChanges().length }));
    const before = await facts();
    expect(before).toEqual({ keys: ["r2"], cell: ["r2", "buyer"], changes: 1 });
    await page.setViewportSize({ width: 760, height: 390 });
    await expect(cards(own)).toHaveCount(0);
    await expect(field(own, "r2", "주문자")).toHaveText("고친 이름");
    await expect(own.locator("thead th[data-column]").first()).toBeVisible();
    expect(await facts()).toEqual(before);
    await page.setViewportSize({ width: 390, height: 760 });
    await expect(cards(own)).toHaveCount(1);
    expect(await facts()).toEqual(before);
    await expect(own.locator('tr[data-key="r2"] .omgr-check input')).toBeChecked();
  });

  test("편집 창을 연 채로 돌려도 치던 값이 남는다", async ({ page, server }) => {
    const own = await make(page, server);
    await run(page, () => { grid.focusCell(0, 3); grid.runCommand("editCell"); });
    const sheet = page.locator(".omgr-edit-sheet");
    await sheet.getByRole("textbox").fill("77");
    await page.setViewportSize({ width: 760, height: 390 });
    await expect(sheet.getByRole("textbox")).toHaveValue("77");
    await sheet.getByRole("button", { name: "완료" }).tap();
    await expect(field(own, "r1", "금액")).toHaveText("77");
  });

  test("편집 창은 잘못된 값을 알리고, 이어서 고치고, 취소하면 버린다", async ({ page, server }) => {
    const own = await make(page, server);
    await run(page, () => { grid.focusCell(0, 1); grid.runCommand("editCell"); });
    const sheet = page.locator(".omgr-edit-sheet");
    // 고르는 값은 목록이 창 안에 이어진다.
    await expect(sheet.getByRole("option")).toHaveCount(3);
    const box = await sheet.getByRole("option", { name: "배송 중" }).boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    await sheet.getByRole("option", { name: "배송 중" }).tap();
    await expect(sheet).toHaveCount(0);
    await expect(field(own, "r1", "상태")).toHaveText("배송 중");
    await run(page, () => { grid.focusCell(0, 2); grid.runCommand("editCell"); });
    await sheet.getByRole("textbox").fill("");
    await sheet.getByRole("button", { name: "다음 칸" }).tap();
    await expect(sheet.getByRole("alert")).toBeVisible();
    await expect(sheet.getByRole("textbox")).toHaveAttribute("aria-invalid", "true");
    await sheet.getByRole("textbox").fill("이음");
    await sheet.getByRole("button", { name: "다음 칸" }).tap();
    await expect(sheet.locator("strong")).toHaveText("금액");
    // 켜고 끄는 칸은 값을 바꾸지 않고 지나간다.
    await sheet.getByRole("button", { name: "다음 칸" }).tap();
    await expect(sheet.locator("strong")).toHaveText("메모");
    await sheet.getByRole("textbox").fill("버릴 글");
    await sheet.getByRole("button", { name: "취소" }).tap();
    await expect(sheet).toHaveCount(0);
    const changes = await run(page, () => grid.getChanges().map((change) => Object.keys(change.values ?? change.cells ?? {})));
    expect(changes.flat().sort()).toEqual(["buyer", "state"]);
  });

  test("카드의 나머지 항목을 펼치고 정렬하며 먼 행까지 스크롤한다", async ({ page, server }) => {
    const own = await make(page, server);
    await expect(field(own, "r1", "창고")).toBeHidden();
    await own.locator('tr[data-key="r1"]').getByRole("button", { name: "항목 3개 더 보기" }).tap();
    await expect(field(own, "r1", "창고")).toBeVisible();
    await expect(field(own, "r2", "창고")).toBeHidden();
    await own.getByRole("button", { name: "정렬" }).tap();
    await page.getByRole("menuitemcheckbox", { name: "금액 내림차순" }).tap();
    await expect(own.locator("tr[data-key]").first()).toHaveAttribute("data-key", "r200");
    await expect(own.getByRole("button", { name: "금액 내림차순" })).toBeVisible();
    expect(await run(page, () => grid.scrollToRow(197))).toBe(true);
    await expect(own.locator('tr[data-key="r3"]')).toBeInViewport();
    expect(await own.locator("tr[data-key]").count()).toBeLessThan(40);
    // 접힌 항목으로 옮겨 가면 그 카드가 펼쳐진다.
    await run(page, () => grid.focusCell(197, 6));
    await expect(field(own, "r3", "창고")).toBeInViewport();
  });
});

test("마우스를 쓰는 화면에서는 단추로 카드와 표를 바꾸고 기기에 기억한다", async ({ page, server }) => {
  const options = '{ storage: { user: "u", menu: "cards" }, settings: {} }';
  let own = await make(page, server, options);
  await expect(cards(own)).toHaveCount(0);
  await own.getByRole("button", { name: "카드로 보기" }).click();
  await expect(cards(own)).toHaveCount(1);
  // 이름은 누르면 나올 화면이다.
  await expect(own.getByRole("button", { name: "카드로 보기" })).toHaveCount(0);
  await expect(own.getByRole("button", { name: "표로 보기" })).not.toHaveAttribute("aria-pressed", /.*/);
  expect(await run(page, () => [grid.getCards(), told])).toEqual([{ mode: "card", on: true }, ["cards"]]);
  // 작은 화면이 아니면 편집은 셀 안에서 한다.
  await field(own, "r1", "주문자").dblclick();
  await expect(own.locator("td .omgr-editor")).toBeVisible();
  await page.keyboard.press("Escape");
  own = await make(page, server, options);
  await expect(cards(own)).toHaveCount(1);
  await own.getByRole("button", { name: "표로 보기" }).click();
  await expect(cards(own)).toHaveCount(0);
  expect(await run(page, () => grid.getCards())).toEqual({ mode: "auto", on: false });
  // 표로 돌아오면 열 너비를 바르게 잰다.
  expect(await own.locator('thead th[data-column="code"]').evaluate((node) => node.offsetWidth)).toBeLessThan(300);
  expect(await run(page, () => { try { grid.setCards("wide"); } catch (error) { return error.code; } return null; })).toBe("OPTION_INVALID");
});

test("카드로 바뀔 때 초점이 있던 셀이 접힌 항목이면 그 카드를 펼친다", async ({ page, server }) => {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    document.body.innerHTML = '<main id="own" style="width:900px;max-width:none"></main>';
    const names = [..."abcdefgh"];
    window.grid = await createGrid(document.querySelector("#own"), { rowKey: "id", selection: "cells", cards: { below: 600, fields: 2 }, rows: ["1", "2"].map((id) => ({ id, ...Object.fromEntries(names.map((name) => [name, name + id])) })), columns: names.map((key) => ({ key, title: key })) });
  });
  await expect(page.locator("#own tbody tr[data-key]")).toHaveCount(2);
  await page.locator('#own [data-focus="cell:2:g"]').click();
  await page.evaluate(() => { document.querySelector("#own").style.width = "400px"; });
  await expect(page.locator("#own [data-card-open]")).toHaveCount(1);
  const cell = page.locator('#own [data-focus="cell:2:g"]');
  await expect(cell).toBeFocused();
  await expect(cell).toBeVisible();
});
