import { expect, Grid, test } from "./fixtures.mjs";

/** 주문 표를 열고 자주 쓰는 동작을 묶는다. */
async function open(page, server, { when = "cell", apply = "now", user = "kim" } = {}) {
  await page.goto(`${server}/editing.html?user=${user}&when=${when}&apply=${apply}`);
  const grid = new Grid(page, page.locator("#orders omgr-grid"));
  await grid.settle();
  const columns = ["code", "category", "item", "quantity", "amount", "status", "orderedOn", "buyer", "contact", "memo"];
  const cell = (key, column) => grid.row(key).locator("td").nth(columns.indexOf(column) + 1);
  const saves = [];
  page.on("request", (request) => { if (request.url().endsWith("/api/orders/save")) saves.push(request.postDataJSON()); });
  return {
    grid, cell, saves, bar: grid.element.locator(".omgr-edit-bar"), message: page.locator("#message"),
    input: grid.element.locator(".omgr-editor-input"),
    /** 다른 사용자가 고친 것처럼 서버의 자료를 바꾼다. `told`면 표에 알린다. */
    other: (body, told = false) => page.evaluate(async ([request, tell]) => {
      const response = await fetch("/api/demo/edit", { method: "POST", headers: { "content-type": "application/json", "x-demo-user": "kim" }, body: JSON.stringify({ by: "가상 사용자 2", ...request }) });
      const { id, changes } = await response.json();
      if (tell) window.grid.applyChanges(changes, { id });
      return { id, changes };
    }, [body, told]),
  };
}

const first = "ord-0001";
const second = "ord-0002";

test("두 번 눌러 고치고 Enter로 저장한 뒤 아래 행으로 간다", async ({ page, server, demo, traffic }) => {
  const { cell, input, saves, bar } = await open(page, server);
  await cell(first, "quantity").dblclick();
  await expect(input).toHaveValue("2");
  await input.fill("7");
  await input.press("Enter");
  await expect(cell(first, "quantity")).toHaveText("7");
  await expect(cell(second, "quantity")).toBeFocused();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].changes).toEqual([{ key: first, kind: "changed", version: 1, values: { quantity: 7 }, before: { quantity: 2 } }]);
  await expect(cell(first, "quantity")).not.toHaveAttribute("data-edit", /.*/);
  await expect(bar).toBeHidden();
  // 저장이 끝나도 목록을 다시 부르거나 상세를 열지 않는다.
  expect(traffic.queries).toHaveLength(1);
  await expect(page.locator("#message")).toHaveText("저장 1건");
});

test("바로 입력하면 친 글자부터 새 값이고 F2는 끝에서 이어 고친다. Esc는 되돌린다", async ({ page, server, demo, traffic }) => {
  const { cell, input, saves } = await open(page, server);
  await cell(first, "item").click();
  await page.keyboard.type("Atlas 2");
  await expect(input).toHaveValue("Atlas 2");
  await input.press("Escape");
  await expect(cell(first, "item")).toHaveText("가상 시집");
  await expect(cell(first, "item")).toBeFocused();
  await page.keyboard.press("F2");
  await expect(input).toHaveValue("가상 시집");
  await page.keyboard.type(" 2판");
  await page.keyboard.press("Tab");
  await expect(cell(first, "item")).toHaveText("가상 시집 2판");
  await expect(cell(first, "quantity")).toBeFocused();
  await expect.poll(() => saves.length).toBe(1);
  // 값이 그대로면 보내지 않는다.
  await page.keyboard.press("F2");
  await page.keyboard.press("Enter");
  await expect(cell(second, "quantity")).toBeFocused();
  expect(saves).toHaveLength(1);
});

test("한글은 첫 자모부터 편집기에서 조합하고, 조합 중의 Enter로 확정하지 않는다", async ({ page, server, demo, traffic }) => {
  const { cell, input } = await open(page, server);
  await cell(first, "item").click();
  const cdp = await page.context().newCDPSession(page);
  // 입력기가 처리하는 키는 229로 오고, 이어지는 글자는 그때 초점이 있는 입력란에 들어간다.
  const ime = (key, code) => cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: 229 });
  await ime("Process", "KeyR");
  for (const text of ["ㄱ", "가", "강"]) await cdp.send("Input.imeSetComposition", { text, selectionStart: 1, selectionEnd: 1 });
  await expect(input).toHaveValue("강");
  await ime("Enter", "Enter");
  await expect(input).toBeFocused();
  await cdp.send("Input.insertText", { text: "강" });
  await page.keyboard.press("Enter");
  await expect(cell(first, "item")).toHaveText("강");
});

test("잘못된 값은 편집기를 닫지 않고 까닭을 적는다. 다른 셀을 누르면 오류로 남긴다", async ({ page, server, demo, traffic }) => {
  const { grid, cell, input, saves, bar } = await open(page, server);
  await cell(first, "quantity").dblclick();
  await input.fill("많이");
  await input.press("Enter");
  await expect(grid.element.locator(".omgr-editor-problem")).toHaveText("숫자를 입력해 주세요.");
  await expect(input).toBeFocused();
  await cell(second, "item").click();
  await expect(cell(first, "quantity")).toHaveText("많이");
  await expect(cell(first, "quantity")).toHaveAttribute("aria-invalid", "true");
  await expect(bar).toContainText("오류가 있는 행 1개");
  await expect(cell(second, "item")).toBeFocused();
  await bar.getByRole("button", { name: "오류 보기" }).click();
  await expect(cell(first, "quantity")).toBeFocused();
  await page.keyboard.press("F2");
  await input.fill("1000");
  await input.press("Enter");
  await expect(grid.element.locator(".omgr-editor-problem")).toHaveText("999보다 클 수 없습니다.");
  await input.fill("3");
  await input.press("Enter");
  await expect.poll(() => saves.length).toBe(1);
  await expect(bar).toBeHidden();
});

test("고칠 수 없는 셀은 그대로이고, 고칠 수 있는 셀을 한 번 눌러도 상세가 열리지 않는다", async ({ page, server, demo, traffic }) => {
  const { cell, input, message } = await open(page, server);
  // 완료한 주문의 수량과 이미 있는 주문의 코드
  await cell("ord-0003", "quantity").focus();
  await page.keyboard.press("F2");
  await expect(input).toHaveCount(0);
  await expect(cell("ord-0003", "quantity")).toHaveAttribute("aria-readonly", "true");
  await cell(first, "item").click();
  await expect(cell(first, "item")).toBeFocused();
  await expect(message).not.toContainText("상세를 열었습니다");
  await cell(first, "code").click();
  await expect(message).toHaveText(`${first} 상세를 열었습니다.`);
});

test("조회만 되는 사용자에게는 편집과 추가가 없다", async ({ page, server, demo, traffic }) => {
  const { grid, cell, input } = await open(page, server, { user: "choi" });
  await cell(first, "quantity").dblclick();
  await page.keyboard.press("F2");
  await expect(input).toHaveCount(0);
  await expect(grid.element.getByRole("button", { name: "행 추가" })).toHaveCount(0);
});

test("단추로 저장하는 표는 여러 행을 모아 한 번에 보낸다", async ({ page, server, demo, traffic }) => {
  const { grid, cell, input, saves, bar } = await open(page, server, { when: "manual" });
  for (const [key, value] of [[first, "11"], [second, "12"]]) {
    await cell(key, "quantity").dblclick();
    await input.fill(value);
    await input.press("Enter");
  }
  await expect(cell(first, "quantity")).toHaveAttribute("data-edit", "idle");
  await expect(bar).toContainText("저장하지 않은 행 2개");
  // 쪽을 넘겼다 돌아와도 남는다.
  await grid.element.getByRole("button", { name: "다음", exact: true }).click();
  await expect(grid.row("ord-0011")).toBeVisible();
  await expect(bar).toContainText("저장하지 않은 행 2개");
  await grid.element.getByRole("button", { name: "이전", exact: true }).click();
  await expect(cell(first, "quantity")).toHaveText("11");
  expect(saves).toHaveLength(0);
  await cell(first, "quantity").focus();
  await page.keyboard.press("ControlOrMeta+s");
  await expect(bar).toBeHidden();
  expect(saves).toHaveLength(1);
  expect(saves[0].changes.map(({ key }) => key)).toEqual([first, second]);
});

test("모두 취소는 물어본 뒤 저장된 값으로 돌린다", async ({ page, server, demo, traffic }) => {
  const { grid, cell, input, saves, bar } = await open(page, server, { when: "manual" });
  await cell(first, "quantity").dblclick();
  await input.fill("11");
  await input.press("Enter");
  await bar.getByRole("button", { name: "모두 취소" }).click();
  const dialog = grid.element.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "돌아가기" })).toBeFocused();
  await dialog.getByRole("button", { name: "모두 취소" }).click();
  await expect(cell(first, "quantity")).toHaveText("2");
  await expect(bar).toBeHidden();
  expect(saves).toHaveLength(0);
});

test("행을 벗어나면 그 행의 셀을 함께 저장한다", async ({ page, server, demo, traffic }) => {
  const { cell, input, saves } = await open(page, server, { when: "row" });
  await cell(first, "quantity").dblclick();
  await input.fill("5");
  await input.press("Tab");
  await page.keyboard.press("F2");
  await input.fill("₩9,000");
  await input.press("Tab");
  await expect(cell(first, "amount")).toHaveText("9,000");
  expect(saves).toHaveLength(0);
  await cell(second, "item").click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].changes[0].values).toEqual({ quantity: 5, amount: 9000 });
});

test("새 행은 위에 따로 두고, 채운 뒤 벗어나면 저장한다", async ({ page, server, demo, traffic }) => {
  const { grid, saves, bar } = await open(page, server);
  await grid.element.getByRole("button", { name: "행 추가" }).click();
  const fresh = grid.element.locator("tr.omgr-new-row");
  await expect(fresh).toHaveCount(1);
  await expect(fresh.locator("td").nth(1)).toBeFocused();
  await expect(fresh.locator("[aria-invalid]")).toHaveCount(0);
  await page.keyboard.type("0001");
  await page.keyboard.press("Tab");
  // 서버가 이미 쓰는 코드라고 알린다.
  await expect(fresh.locator("td").nth(1)).toHaveAttribute("aria-invalid", "true");
  await fresh.locator("td").nth(1).dblclick();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("9001");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("F2");
  await page.keyboard.type("가상 새 책");
  await page.keyboard.press("Enter");
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].changes[0]).toMatchObject({ kind: "new", values: { code: "9001", item: "가상 새 책", quantity: 1 } });
  await expect(grid.row("ord-9001")).toContainText("가상 새 책");
  await expect(bar).toBeHidden();
  // 다시 조회하면 정렬한 자리의 보통 행이 된다.
  await grid.find("가상 새 책");
  await expect(grid.element.locator("tbody.omgr-rows tr[data-key='ord-9001']")).toBeVisible();
  await expect(fresh).toHaveCount(0);
});

test("비운 새 행은 오류로 알리고 첫 칸의 단추로 지운다", async ({ page, server, demo, traffic }) => {
  const { grid, cell, bar, saves } = await open(page, server);
  await grid.element.getByRole("button", { name: "행 추가" }).click();
  const fresh = grid.element.locator("tr.omgr-new-row");
  await cell(second, "item").click();
  await expect(bar).toContainText("오류가 있는 행 1개");
  await expect(fresh.locator("td").nth(1)).toHaveAttribute("aria-invalid", "true");
  expect(saves).toHaveLength(0);
  await fresh.locator(".omgr-edit-undo").click();
  await expect(fresh).toHaveCount(0);
  await expect(bar).toBeHidden();
});

test("고른 행은 물어본 뒤 지우고 목록과 건수를 다시 받는다", async ({ page, server, demo, traffic }) => {
  const { grid, cell, saves } = await open(page, server);
  await grid.check(first);
  await grid.check(second);
  await cell(first, "code").click({ button: "right" });
  await page.getByRole("menuitem", { name: "행 삭제" }).click();
  const dialog = grid.element.getByRole("dialog");
  await expect(dialog).toContainText("행 2개를 지웁니다");
  await dialog.getByRole("button", { name: "행 삭제" }).click();
  await expect(grid.row(first)).toHaveCount(0);
  await expect(grid.element.locator(".omgr-count")).toContainText("1,248");
  expect(saves[0].changes.map(({ kind }) => kind)).toEqual(["deleted", "deleted"]);
});

test("모아서 저장하는 표에서는 지울 행을 줄로 긋고 되살릴 수 있다", async ({ page, server, demo, traffic }) => {
  const { grid, cell, bar } = await open(page, server, { when: "manual" });
  await cell(first, "item").click({ button: "right" });
  await page.getByRole("menuitem", { name: "행 삭제" }).click();
  await expect(grid.row(first)).toHaveAttribute("data-edit", "deleted");
  await expect(bar).toContainText("저장하지 않은 행 1개");
  await grid.row(first).locator(".omgr-edit-undo").click();
  await expect(grid.row(first)).not.toHaveAttribute("data-edit", /.*/);
  await expect(bar).toBeHidden();
});

test("다른 열만 바뀌었으면 새 판으로 다시 저장하고, 같은 열이면 세 값을 견준다", async ({ page, server, demo, traffic }) => {
  const { grid, cell, input, saves, bar, other } = await open(page, server);
  await other({ key: first, values: { memo: "다른 사람의 메모" } });
  await cell(first, "quantity").dblclick();
  await input.fill("7");
  await input.press("Enter");
  await expect.poll(() => saves.length).toBe(2);
  await expect(cell(first, "memo")).toHaveText("다른 사람의 메모");
  await expect(bar).toBeHidden();

  await other({ key: first, values: { quantity: 50 } });
  await cell(first, "quantity").dblclick();
  await input.fill("8");
  await input.press("Enter");
  await expect(bar).toContainText("충돌 1개");
  await bar.getByRole("button", { name: "충돌 확인" }).click();
  const dialog = grid.element.getByRole("dialog");
  await expect(dialog.locator("tbody td")).toContainText(["7", "50", "8"]);
  await dialog.getByRole("button", { name: "내 입력으로 저장" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(cell(first, "quantity")).toHaveText("8");
  await expect(bar).toBeHidden();
  expect(saves.at(-1).changes[0]).toMatchObject({ version: 4, values: { quantity: 8 } });
});

test("충돌에서 지금 값을 쓰면 내 입력을 버리고 저장하지 않는다", async ({ page, server, demo, traffic }) => {
  const { grid, cell, input, saves, bar, other } = await open(page, server);
  await other({ key: first, values: { quantity: 50 } });
  await cell(first, "quantity").dblclick();
  await input.fill("8");
  await input.press("Enter");
  await bar.getByRole("button", { name: "충돌 확인" }).click();
  await grid.element.getByRole("dialog").getByRole("button", { name: "지금 값 쓰기" }).click();
  await expect(cell(first, "quantity")).toHaveText("50");
  await expect(bar).toBeHidden();
  expect(saves).toHaveLength(1);
});

test("서버에서 저장한 뒤 답을 잃으면 같은 요청 번호로 다시 보낸다", async ({ page, server, demo, traffic }) => {
  const { cell, input, saves, bar } = await open(page, server);
  await demo({ failNext: { route: "save", afterWork: true } });
  await cell(first, "quantity").dblclick();
  await input.fill("7");
  await input.press("Enter");
  await expect(bar).toContainText(/저장하지 못한 행 1개|보관하고 있습니다/);
  await expect(cell(first, "quantity")).toHaveText("7");
  await bar.getByRole("button", { name: "다시 시도" }).click();
  await expect(bar).toBeHidden();
  expect(saves).toHaveLength(2);
  expect(saves[1].requestId).toBe(saves[0].requestId);
});

test("끊긴 동안 고친 것은 보관했다가 이어지면 저장한다", async ({ page, server, demo, traffic }) => {
  const { cell, input, saves, bar } = await open(page, server);
  await page.getByRole("button", { name: "연결 끊기" }).click();
  await cell(first, "quantity").dblclick();
  await input.fill("7");
  await input.press("Enter");
  await expect(bar).toContainText("변경 1건을 보관하고 있습니다");
  expect(saves).toHaveLength(0);
  await page.locator("#connection").click();
  await expect.poll(() => saves.length).toBe(1);
  await expect(bar).toBeHidden();
  await expect(cell(first, "quantity")).toHaveText("7");
});

test("승인을 기다리는 값은 원래 값을 보이며 표시한다", async ({ page, server, demo, traffic }) => {
  const { cell, input } = await open(page, server);
  await cell(first, "amount").dblclick();
  await input.fill("20,000,000");
  await input.press("Enter");
  await expect(cell(first, "amount")).toHaveAttribute("data-edit", "waiting");
  await expect(cell(first, "amount")).toHaveText("8,000");
  await expect(cell(first, "amount")).toHaveAttribute("title", /20,000,000/);
});

test("다른 사람의 변경은 바뀐 셀만 강조하고 조회하지 않는다", async ({ page, server, demo, traffic }) => {
  const { cell, other } = await open(page, server);
  await cell(second, "item").click();
  const { id, changes } = await other({ key: first, values: { memo: "새 메모" } }, true);
  await expect(cell(first, "memo")).toHaveText("새 메모");
  await expect(cell(first, "memo")).toHaveClass(/omgr-live/);
  await expect(cell(first, "item")).not.toHaveClass(/omgr-live/);
  await expect(cell(first, "memo")).toHaveAttribute("title", /고치기 전: 가상 메모 1[\s\S]*바꾼 사람: 가상 사용자 2/);
  await expect(cell(second, "item")).toBeFocused();
  expect(traffic.queries).toHaveLength(1);
  expect(await page.evaluate(([list, name]) => window.grid.applyChanges(list, { id: name }), [changes, id])).toBe(false);
  await expect(cell(first, "memo")).not.toHaveClass(/omgr-live/, { timeout: 4000 });
});

test("고치는 중에 온 변경은 입력을 지우지 않고, 같은 셀이면 충돌로 알린다", async ({ page, server, demo, traffic }) => {
  const { cell, input, bar, other } = await open(page, server);
  await cell(first, "quantity").dblclick();
  await input.fill("8");
  await other({ key: first, values: { quantity: 50, memo: "새 메모" } }, true);
  await expect(cell(first, "memo")).toHaveText("새 메모");
  await expect(input).toHaveValue("8");
  await expect(input).toBeFocused();
  await input.press("Escape");
  await expect(cell(first, "quantity")).toHaveText("50");
  await expect(bar).toBeHidden();
});

test("눌러서 반영하는 표는 대기 건수를 보이고, 새 행과 지운 행은 보던 자리를 지키며 반영한다", async ({ page, server, demo, traffic }) => {
  const { grid, cell, other } = await open(page, server, { apply: "manual" });
  await cell(second, "item").click();
  await other({ key: first, remove: true }, true);
  const wait = grid.element.getByRole("button", { name: "바뀐 내용 1건 반영" });
  await expect(wait).toBeVisible();
  await expect(grid.row(first)).toBeVisible();
  await wait.click();
  await expect(grid.row(first)).toHaveAttribute("data-live", "remove");
  await expect(grid.row(first)).toHaveCount(0);
  await expect(grid.element.locator(".omgr-count")).toContainText("1,249");
  await expect(grid.element).toHaveAttribute("data-status", "ready");
});

test("집계는 검색 결과와 선택을 나눠 보이고 저장하면 다시 센다", async ({ page, server, demo, traffic }) => {
  const { grid, cell, input } = await open(page, server);
  const total = (id) => grid.element.locator(`[data-totals="omgr:${id}"] td`);
  await expect(total("result:sum").nth(1)).toHaveText("검색 결과 합계");
  await expect(total("result:sum").nth(5)).toHaveText("13,115,000");
  await expect(total("selected:sum").nth(5)).toHaveText("—");
  await grid.check(first);
  await grid.check(second);
  await expect(total("selected:sum").nth(5)).toHaveText("23,000");
  await expect(total("selected:avg").nth(5)).toHaveText("11,500");
  // 다른 쪽까지 고르면 서버가 센다.
  await grid.element.getByRole("button", { name: "다음", exact: true }).click();
  await grid.check("ord-0011");
  await expect(total("selected:sum").nth(5)).not.toHaveText("23,000");
  await grid.element.getByRole("button", { name: "이전", exact: true }).click();
  await cell(first, "amount").dblclick();
  await input.fill("9000");
  await input.press("Enter");
  await expect(total("result:sum").nth(5)).toHaveText("13,116,000");
  await expect(grid.row(first)).toBeVisible();
});

test("숫자 셀을 여러 개 고르면 상태 표시줄에 통계를 보인다", async ({ page, server, demo, traffic }) => {
  const { grid, cell } = await open(page, server);
  await cell(first, "amount").click();
  await page.keyboard.press("Shift+ArrowDown");
  await expect(grid.element.locator("[data-item='stats']")).toHaveText("합계 23,000 · 평균 11,500 · 최댓값 15,000 · 최솟값 8,000");
});

test("표를 옮겨 붙여도 저장하지 않은 변경이 남고, 권한을 잃으면 지운다", async ({ page, server, demo, traffic }) => {
  const { grid, cell, bar } = await open(page, server, { when: "manual" });
  const result = await page.evaluate(() => window.grid.setCells([{ key: "ord-0001", column: "quantity", value: 9 }, { key: "ord-0001", column: "code", value: "X" }]));
  expect(result).toEqual({ accepted: 1, refused: [{ key: first, column: "code" }] });
  await page.evaluate(() => { const box = document.createElement("div"); document.querySelector("#orders").append(box); box.append(window.grid); });
  await expect(cell(first, "quantity")).toHaveText("9");
  await expect(bar).toContainText("저장하지 않은 행 1개");
  expect(await page.evaluate(() => window.grid.getChanges())).toEqual([{ key: first, kind: "changed", state: "idle", values: { quantity: 9 }, before: { quantity: 2 }, errors: [] }]);
  await page.evaluate(() => window.grid.revokeAccess());
  await expect(grid.element).toHaveAttribute("data-status", "denied");
  expect(await page.evaluate(() => window.grid.getChanges())).toEqual([]);
});

test("아래에 떠 있는 저장 띠가 고치는 셀을 덮지 않는다", async ({ page, server, demo, traffic }) => {
  await page.setViewportSize({ width: 1360, height: 620 });
  const { cell, input, bar } = await open(page, server, { when: "manual" });
  await page.evaluate(() => { window.grid.setCells([{ key: "ord-0001", column: "quantity", value: 9 }]); window.scrollTo(0, 0); });
  await expect(bar).toBeVisible();
  for (const key of ["ord-0004", "ord-0009", "ord-0010"]) {
    await page.evaluate((name) => window.grid.editCell(name, "item"), key);
    await expect(input).toBeFocused();
    const [box, cover] = [await cell(key, "item").boundingBox(), await bar.boundingBox()];
    expect(box.y + box.height).toBeLessThanOrEqual(cover.y + 1);
    await page.keyboard.press("Escape");
  }
});

// ── 편집기 14가지 ─────────────────────────────────────────────

const EDITOR_COLUMNS = ["name", "note", "count", "price", "rate", "day", "moment", "time", "done", "state", "tags", "team", "color", "score"];

async function editors(page, server) {
  await page.goto(`${server}/editing.html`);
  const element = page.locator("#editors omgr-grid");
  await expect(element).toHaveAttribute("data-status", "ready");
  return {
    element, input: element.locator(".omgr-editor-input"),
    cell: (column, row = 1) => element.locator(`tr[data-key="row-${row}"] td`).nth(EDITOR_COLUMNS.indexOf(column) + 1),
  };
}

test("글자, 숫자, 날짜와 색 편집기는 보이는 모양으로 읽고 저장한다", async ({ page, server, demo, traffic }) => {
  const { cell, input } = await editors(page, server);
  const edit = async (column, before, text, shown) => {
    await cell(column).dblclick();
    await expect(input.last()).toHaveValue(before);
    await input.last().fill(text);
    await input.last().press(column === "note" ? "ControlOrMeta+Enter" : "Enter");
    await expect(cell(column)).toHaveText(shown);
  };
  await edit("name", "가상 항목 1", "바꾼 이름", "바꾼 이름");
  await edit("note", "첫 줄\n둘째 줄", "한 줄", "한 줄");
  await edit("price", "35000", "₩1,500", "₩1,500");
  await edit("rate", "12.5", "7", "7%");
  await edit("day", "2027-01-04", "2027-02-01", "2027-02-01");
  await edit("moment", "2027-01-04T09:30", "2027-02-01T13:05", "2027. 2. 1. 오후 1:05");
  await edit("time", "09:30", "18:00", "18:00");
  await edit("color", "#1f5fa8", "#A32020", "#a32020");
  await cell("count").dblclick();
  await input.press("ArrowUp");
  await expect(input).toHaveValue("1300");
  await input.press("Enter");
  await expect(cell("count")).toHaveText("1,300");
});

test("켜고 끄기, 선택, 여러 선택, 자동 완성과 직접 만든 편집기", async ({ page, server, demo, traffic }) => {
  const { element, cell } = await editors(page, server);
  const option = (name) => element.getByRole("option", { name, exact: true });
  const done = cell("done").locator(".omgr-cell-mark");
  // 셀의 빈 곳을 누르면 고르기만 하고, 표시를 누르거나 Space를 누르면 바뀐다.
  await cell("done").click({ position: { x: 4, y: 4 } });
  await expect(done).toHaveAttribute("data-on", "true");
  await page.keyboard.press("Space");
  await expect(done).toHaveAttribute("data-on", "false");
  await done.click();
  await expect(done).toHaveAttribute("data-on", "true");
  await cell("state").dblclick();
  await option("진행").click();
  await expect(cell("state")).toHaveText("진행");
  await cell("tags").dblclick();
  await option("긴급").click();
  await option("확인").click();
  await page.keyboard.press("Enter");
  await expect(cell("tags")).toHaveText("정기, 확인");
  await cell("team").click();
  await page.keyboard.press("F2");
  await page.keyboard.type("제주 별");
  await expect(option("제주 별빛팀")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(cell("team")).toHaveText("제주 별빛팀");
  await cell("score").dblclick();
  await element.getByRole("button", { name: "4점" }).click();
  await expect(cell("score")).toHaveText("★★★★");
});

test("브라우저 처리 표에서 고친 값은 표를 옮겨 붙여도 남고 다시 조회하면 정렬한 자리로 간다", async ({ page, server, demo, traffic }) => {
  const { element, cell, input } = await editors(page, server);
  await cell("count").dblclick();
  await input.fill("99999");
  await input.press("Enter");
  await expect(cell("count")).toHaveText("99,999");
  await page.evaluate(() => { const place = document.querySelector("#editors"); const box = document.createElement("div"); place.append(box); box.append(window.editors); });
  await expect(cell("count")).toHaveText("99,999");
  await element.getByRole("button", { name: /^숫자/ }).click();
  await expect(element.locator("tbody.omgr-rows tr").last()).toHaveAttribute("data-key", "row-1");
});

// ── 순서와 격리 ───────────────────────────────────────────────

test("자동 저장은 마지막으로 고친 뒤 한 번만 보낸다", async ({ page, server, demo, traffic }) => {
  const { cell, input, saves } = await open(page, server, { when: "auto" });
  for (const value of ["5", "6", "7"]) {
    await cell(first, "quantity").dblclick();
    await input.fill(value);
    await input.press("Enter");
  }
  expect(saves).toHaveLength(0);
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].changes[0].values).toEqual({ quantity: 7 });
  await expect(cell(first, "quantity")).not.toHaveAttribute("data-edit", /.*/);
  expect(saves).toHaveLength(1);
});

test("저장하는 동안 다시 고친 값은 늦은 답이 덮지 않고 새 판으로 이어서 저장한다", async ({ page, server, demo, traffic }) => {
  const { cell, input, saves, bar } = await open(page, server);
  await demo({ delayNextSaveMs: 700 });
  await cell(first, "quantity").dblclick();
  await input.fill("7");
  await input.press("Enter");
  await expect(cell(first, "quantity")).toHaveAttribute("data-edit", "saving");
  await cell(first, "quantity").dblclick();
  await input.fill("8");
  await input.press("Enter");
  expect(saves).toHaveLength(1);
  await expect.poll(() => saves.length).toBe(2);
  await expect(cell(first, "quantity")).toHaveText("8");
  await expect(cell(first, "quantity")).not.toHaveAttribute("data-edit", /.*/);
  expect(saves[1].changes[0]).toMatchObject({ version: 2, values: { quantity: 8 }, before: { quantity: 7 } });
  await expect(bar).toBeHidden();
});

test("충돌을 푸는 사이에 값이 또 바뀌면 덮어쓰지 않고 다시 견준다", async ({ page, server, demo, traffic }) => {
  const { grid, cell, input, bar, other } = await open(page, server);
  await other({ key: first, values: { quantity: 20 } });
  await cell(first, "quantity").dblclick();
  await input.fill("15");
  await input.press("Enter");
  await bar.getByRole("button", { name: "충돌 확인" }).click();
  await other({ key: first, values: { quantity: 22 } });
  const dialog = grid.element.getByRole("dialog");
  await dialog.getByRole("button", { name: "내 입력으로 저장" }).click();
  await expect(bar).toContainText("충돌 1개");
  if (!(await dialog.isVisible())) await bar.getByRole("button", { name: "충돌 확인" }).click();
  await expect(dialog.locator("tbody td")).toContainText(["22", "15"]);
});

/** 브라우저가 처리하는 표를 하나 더 만든다. 저장 요청은 `window.sent`에 모은다. */
async function make(page, server, options = {}) {
  await page.goto(`${server}/editing.html`);
  await expect(page.locator("#orders omgr-grid")).toHaveAttribute("data-status", "ready");
  await page.evaluate(async (given) => {
    const { createGrid } = await import("omgr");
    const box = document.createElement("div");
    box.id = "made";
    document.querySelector("main")?.prepend(box);
    window.sent = [];
    window.made = await createGrid(box, {
      rowKey: "key", rows: Array.from({ length: 200 }, (_, index) => ({ key: `r${index + 1}`, name: `이름 ${index + 1}`, count: 10 })),
      columns: [{ key: "name", title: "이름", editable: true }, { key: "count", title: "수량", type: "number", editable: true }],
      ...given,
      editing: { save: async ({ changes }) => { window.sent.push(changes); return { results: changes.map(({ key }) => ({ key, status: "saved" })) }; }, ...given.editing },
    });
  }, options);
  const element = page.locator("#made omgr-grid");
  await expect(element).toHaveAttribute("data-status", "ready");
  return { element, input: element.locator(".omgr-editor-input"), cell: (key, at) => element.locator(`tr[data-key="${key}"] td`).nth(at + 1), sent: () => page.evaluate(() => window.sent) };
}

for (const [way, act] of Object.entries({
  doubleClick: (cell) => cell.dblclick(), click: (cell) => cell.click(), F2: (cell) => cell.press("F2"), enter: (cell) => cell.press("Enter"), type: (cell) => cell.press("a"),
})) {
  test(`편집을 시작하는 방법은 켠 것만 쓴다: ${way}`, async ({ page, server, demo, traffic }) => {
    const on = await make(page, server, { editing: { start: [way] } });
    await act(on.cell("r1", 0));
    await expect(on.input).toBeFocused();
    const off = await make(page, server, { editing: { start: ["doubleClick", "click", "F2", "enter", "type"].filter((name) => name !== way && !(way === "doubleClick" && name === "click")) } });
    await act(off.cell("r1", 0));
    await expect(off.input).toHaveCount(0);
  });
}

test("두 표의 편집은 섞이지 않고, 떼었다 붙인 표도 한 번만 저장한다", async ({ page, server, demo, traffic }) => {
  const { cell, input, sent } = await make(page, server);
  await page.evaluate(() => { for (let turn = 0; turn < 3; turn += 1) { const { made } = window; const place = made.parentElement; made.remove(); place.append(made); } });
  await cell("r1", 1).dblclick();
  await input.fill("12");
  await input.press("Enter");
  await expect(cell("r1", 1)).toHaveText("12");
  await expect.poll(async () => (await sent()).length).toBe(1);
  expect(await page.evaluate(() => [window.grid.getChanges().length, window.editors.getChanges().length])).toEqual([0, 0]);
  expect(await sent()).toHaveLength(1);
});

test("끊기면 조회 전용인 표는 새 편집을 막고 고친 것은 남긴다", async ({ page, server, demo, traffic }) => {
  const { element, cell, input, sent } = await make(page, server, { editing: { when: "manual", offline: "readonly" } });
  await page.evaluate(() => { window.made.setCells([{ key: "r1", column: "count", value: 11 }]); window.made.setConnection("offline"); });
  await cell("r2", 1).focus();
  await page.keyboard.press("F2");
  await expect(input).toHaveCount(0);
  await expect(cell("r1", 1)).toHaveText("11");
  await page.evaluate(() => window.made.setConnection("online"));
  await cell("r2", 1).focus();
  await page.keyboard.press("F2");
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(element.locator(".omgr-edit-bar")).toContainText("저장하지 않은 행 1개");
  expect(await sent()).toHaveLength(0);
});

test("반영을 기다리는 동안 권한을 잃은 행은 바로 사라지고 되살아나지 않는다", async ({ page, server, demo, traffic }) => {
  const { grid, other } = await open(page, server, { apply: "manual" });
  const key = await grid.element.locator("tbody.omgr-rows tr").first().getAttribute("data-key");
  await grid.check(key);
  await other({ key, values: { memo: "새 메모" } }, true);
  const wait = grid.element.getByRole("button", { name: /바뀐 내용 1건 반영/ });
  await expect(wait).toBeVisible();
  await page.route("**/api/orders/query", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, rows: body.rows.map((row) => (row.key === key ? { ...row, key: "ord-other", code: "9999" } : row)) } });
  });
  await page.evaluate(() => window.grid.recheckAccess());
  await expect(grid.row(key)).toHaveCount(0);
  if (await wait.isVisible()) await wait.click();
  await grid.settle();
  await expect(grid.row(key)).toHaveCount(0);
});

test("묶어서 반영하는 표는 간격마다 한 번에 반영하고, 셀 하나를 바꾸면 다른 행은 그대로 둔다", async ({ page, server, demo, traffic }) => {
  const { cell } = await make(page, server, { live: { apply: "batch", interval: 400 } });
  const seen = await page.evaluate(async () => {
    const { made } = window;
    const touched = new Set();
    new MutationObserver((list) => { for (const { target } of list) { const row = (target.closest ? target : target.parentElement)?.closest("tr[data-key]"); if (row) touched.add(row.dataset.key); } }).observe(made.querySelector("tbody.omgr-rows"), { subtree: true, childList: true, characterData: true });
    for (const key of ["r1", "r2", "r3"]) made.applyChanges([{ type: "update", key, values: { count: 77 } }]);
    const before = made.querySelector('tr[data-key="r1"]').textContent.includes("77");
    await new Promise((resolve) => setTimeout(resolve, 700));
    return { before, touched: [...touched].sort() };
  });
  expect(seen).toEqual({ before: false, touched: ["r1", "r2", "r3"] });
  await expect(cell("r3", 1)).toHaveText("77");
});

test("고치는 중에 앞쪽에 행이 들어와도 편집기와 보던 자리, 선택이 남는다", async ({ page, server, demo, traffic }) => {
  const { element, cell, input } = await make(page, server, { height: 400, paging: "all", defaultSort: { key: "name", direction: "asc" } });
  await page.evaluate(() => window.made.scrollToKey("r150"));
  await cell("r150", 1).dblclick();
  await input.fill("33");
  // 찾는 일과 재는 일을 나누면 그 사이에 행을 다시 그렸을 때 자리를 잴 수 없다.
  const top = () => page.evaluate(() => window.made.querySelector('tr[data-key="r150"]')?.getBoundingClientRect().y ?? null);
  const before = await top();
  await page.evaluate(() => window.made.applyChanges([{ type: "add", key: "n1", values: { name: "가 새 이름", count: 1 } }, { type: "add", key: "n2", values: { name: "가 다른 이름", count: 1 } }]));
  await expect(input).toHaveValue("33");
  await expect(input).toBeFocused();
  // 자리를 옮기는 일은 편집을 마친 뒤로 미룬다.
  await input.press("Enter");
  await expect(element.locator(".omgr-live-note")).toBeVisible();
  await expect(cell("r150", 1)).toHaveText("33");
  for (let turn = 0; turn < 20; turn += 1) {
    const after = await top();
    expect(after).not.toBeNull();
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
  }
  await element.getByRole("button", { name: "새로 온 2건 보기" }).click();
  await expect(element.locator('tr[data-key="n1"], tr[data-key="n2"]').first()).toBeVisible();
});

// ── 답을 잃거나 늦게 받을 때 ──────────────────────────────────

/** 저장 요청마다 답을 하나씩 정한다. `answers`는 `(changes, turn) => results`의 글이고 `null`이면 연결 오류다. */
async function script(page, server, answers, options = {}) {
  const made = await make(page, server, options);
  await page.evaluate(async ([text, given]) => {
    const { createGrid } = await import("omgr");
    const reply = new Function("changes", "turn", `return (${text})(changes, turn)`);
    const box = window.made.parentElement;
    window.made.destroy();
    window.sent = [];
    window.gates = [];
    const editing = {
      version: "version", rows: { add: true, remove: true, defaults: () => ({ count: 1 }) }, ...given.editing,
      save: async (request) => {
        window.sent.push(request);
        const turn = window.sent.length;
        if (window.hold) await new Promise((resolve) => { window.gates.push(resolve); });
        const results = reply(request.changes, turn);
        if (results === null) throw Object.assign(new Error(), { code: "SERVER_ERROR" });
        return { results };
      },
    };
    window.made = await createGrid(box, {
      rowKey: "key", rows: Array.from({ length: 5 }, (_, index) => ({ key: `r${index + 1}`, name: `이름 ${index + 1}`, count: 10, version: 1 })),
      columns: [{ key: "name", title: "이름", editable: true }, { key: "count", title: "수량", type: "number", editable: true }],
      ...given, editing,
    });
  }, [answers, options]);
  await expect(made.element).toHaveAttribute("data-status", "ready");
  return { ...made, bar: made.element.locator(".omgr-edit-bar"), set: (key, column, value) => page.evaluate((cell) => window.made.setCells([cell]), { key, column, value }) };
}
const SAVED = "(changes) => changes.map(({ key }) => ({ key, status: 'saved' }))";

test("답을 잃은 저장을 멈췄다가 다시 보내도 요청 번호가 같다", async ({ page, server, demo, traffic }) => {
  const { sent, set, bar } = await script(page, server, `(changes, turn) => (turn === 1 ? null : (${SAVED})(changes))`);
  await set("r1", "count", 11);
  await expect(bar).toContainText("저장하지 못한 행 1개");
  await page.evaluate(() => { window.stop = window.made.on("beforeSave", () => false); return window.made.saveChanges(); });
  expect(await sent()).toHaveLength(1);
  await page.evaluate(() => { window.stop(); return window.made.saveChanges(); });
  const requests = await sent();
  expect(requests).toHaveLength(2);
  expect(requests[1].requestId).toBe(requests[0].requestId);
  await expect(bar).toBeHidden();
});

test("답에 빠진 새 행은 같은 번호로 다시 묻고 두 번 더하지 않는다", async ({ page, server, demo, traffic }) => {
  const { element, sent, bar } = await script(page, server, "(changes, turn) => changes.slice(0, turn).map(({ key }, index) => ({ key, status: 'saved', newKey: `s${index}` }))", { editing: { when: "manual" } });
  await page.evaluate(() => { window.made.addRow({ name: "하나" }); window.made.addRow({ name: "둘" }); return window.made.saveChanges(); });
  await expect(bar).toContainText("저장하지 못한 행 1개");
  await page.evaluate(() => window.made.saveChanges());
  await expect(bar).toBeHidden();
  const requests = await sent();
  expect(requests.map(({ requestId }) => requestId === requests[0].requestId)).toEqual([true, true]);
  expect(requests[1].changes).toEqual(requests[0].changes);
  await expect(element.locator("tr[data-key^='s']")).toHaveCount(2);
});

test("저장하는 동안 모두 취소하면 저장된 값을 보인다", async ({ page, server, demo, traffic }) => {
  const { cell, set, bar } = await script(page, server, SAVED);
  await page.evaluate(() => { window.hold = true; });
  await set("r1", "count", 11);
  await expect.poll(() => page.evaluate(() => window.gates.length)).toBe(1);
  await page.evaluate(() => window.made.discardChanges());
  await expect(cell("r1", 1)).toHaveText("10");
  await page.evaluate(() => window.gates[0]());
  await expect(cell("r1", 1)).toHaveText("11");
  await expect(bar).toBeHidden();
});

test("편집기를 연 셀을 다른 사람이 고치면 덮어쓰지 않고 충돌로 둔다", async ({ page, server, demo, traffic }) => {
  const { cell, input, sent, bar } = await script(page, server, SAVED);
  await cell("r1", 1).dblclick();
  await input.fill("2");
  await page.evaluate(() => window.made.applyChanges([{ type: "update", key: "r1", values: { count: 3 }, version: 2 }]));
  await input.press("Enter");
  await expect(bar).toContainText("충돌 1개");
  expect(await sent()).toHaveLength(0);
});

test("저장하는 동안 이어서 고친 새 행은 서버의 키로 저장한다", async ({ page, server, demo, traffic }) => {
  const { element, cell, input, sent, bar } = await script(page, server, "(changes) => changes.map(({ key, kind }) => ({ key, status: 'saved', ...(kind === 'new' ? { newKey: 's1' } : {}) }))");
  await page.evaluate(() => { window.hold = true; window.made.addRow({ name: "새 이름" }); });
  const fresh = element.locator("tr.omgr-new-row td");
  await fresh.nth(1).click();
  await cell("r1", 0).click();
  await expect.poll(() => page.evaluate(() => window.gates.length)).toBe(1);
  await fresh.nth(2).dblclick();
  await input.fill("8");
  await input.press("Enter");
  await page.evaluate(() => { window.hold = false; window.gates[0](); });
  await expect.poll(async () => (await sent()).length).toBe(2);
  expect((await sent())[1].changes[0]).toMatchObject({ key: "s1", kind: "changed", values: { count: 8 } });
  await expect(bar).toBeHidden();
});

test("끊긴 동안 고친 여러 행은 이어지면 모두 저장한다", async ({ page, server, demo, traffic }) => {
  const { cell, input, saves, bar } = await open(page, server);
  await demo({ failNext: { route: "save", afterWork: true } });
  for (const [key, value] of [[first, "5"], [second, "6"]]) {
    await cell(key, "quantity").dblclick();
    await input.fill(value);
    await input.press("Enter");
  }
  await bar.getByRole("button", { name: "다시 시도" }).click();
  await expect(bar).toBeHidden();
  await expect(cell(first, "quantity")).toHaveText("5");
  await expect(cell(second, "quantity")).toHaveText("6");
  await expect.poll(() => new Set(saves.map(({ requestId }) => requestId)).size).toBe(2);
});

test("행의 오류가 다른 셀 때문에 풀려도 서버의 확인을 거친다", async ({ page, server, demo, traffic }) => {
  const made = await make(page, server);
  await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const box = window.made.parentElement;
    window.made.destroy();
    window.asked = [];
    window.made = await createGrid(box, {
      rowKey: "key", rows: [{ key: "r1", name: "막힘", count: 1 }],
      columns: [{ key: "name", title: "이름", editable: true }, { key: "count", title: "수량", type: "number", editable: true }],
      editing: { validate: (row) => (row.name === "막힘" && row.count > 1 ? { count: "막힌 행입니다." } : null), check: async ({ column, value }) => { window.asked.push([column, value]); return null; } },
    });
    while (window.made.dataset.status !== "ready") await new Promise(requestAnimationFrame);
    window.made.setCells([{ key: "r1", column: "count", value: 5 }]);
  });
  await expect(made.cell("r1", 1)).toHaveAttribute("aria-invalid", "true");
  expect(await page.evaluate(() => window.asked)).toEqual([]);
  await page.evaluate(() => window.made.setCells([{ key: "r1", column: "name", value: "열림" }]));
  await expect.poll(() => page.evaluate(() => window.asked.length)).toBe(2);
  expect(await page.evaluate(() => window.asked)).toContainEqual(["count", 5]);
  await expect.poll(() => page.evaluate(() => window.made.getChanges().length)).toBe(0);
});

test("서버의 확인을 기다리다 표를 떼었다 붙여도 다시 묻고 저장한다", async ({ page, server, demo, traffic }) => {
  const made = await make(page, server);
  await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const box = window.made.parentElement;
    window.made.destroy();
    window.asked = 0;
    window.made = await createGrid(box, {
      rowKey: "key", rows: [{ key: "r1", name: "이름" }], columns: [{ key: "name", title: "이름", editable: true }],
      editing: { check: () => { window.asked += 1; return window.asked === 1 ? new Promise(() => {}) : Promise.resolve(null); } },
    });
    while (window.made.dataset.status !== "ready") await new Promise(requestAnimationFrame);
    window.made.setCells([{ key: "r1", column: "name", value: "새 이름" }]);
    window.made.remove();
    box.append(window.made);
  });
  await expect.poll(() => page.evaluate(() => [window.asked, window.made.getChanges().length])).toEqual([2, 0]);
  await expect(made.cell("r1", 0)).toHaveText("새 이름");
});

test("다시 확인한 권한에서 막힌 행의 변경은 보내지 않고 버린다", async ({ page, server, demo, traffic }) => {
  const { cell, input, saves, bar } = await open(page, server, { when: "manual" });
  await cell(first, "quantity").dblclick();
  await input.fill("5");
  await input.press("Enter");
  await expect(bar).toContainText("저장하지 않은 행 1개");
  await page.route("**/api/orders/query", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), access: { "ord-0001": { deny: ["edit"] } } } });
  });
  await page.evaluate(() => window.grid.recheckAccess());
  await expect(bar).toBeHidden();
  await expect(cell(first, "quantity")).toHaveText("2");
  expect(saves).toHaveLength(0);
});

test("청한 새 행을 더 고치면 다시 청하지 않고 행이 생긴 뒤에 저장한다", async ({ page, server, demo, traffic }) => {
  const { element, sent, bar } = await script(page, server, "(changes) => changes.map(({ key, kind }) => ({ key, status: kind === 'new' ? 'waiting' : 'saved', ...(kind === 'new' ? { newKey: 's1' } : {}) }))", { editing: { when: "manual" } });
  await page.evaluate(() => { window.hold = true; window.fresh = window.made.addRow({ name: "청함" }); window.saving = window.made.saveChanges(); });
  await expect.poll(() => page.evaluate(() => window.gates.length)).toBe(1);
  await page.evaluate(async () => { window.made.setCells([{ key: window.fresh, column: "count", value: 8 }]); window.hold = false; window.gates[0](); await window.saving; await window.made.saveChanges(); });
  expect(await sent()).toHaveLength(1);
  await expect(bar).toBeVisible();
  expect(await page.evaluate(() => window.made.getChanges()[0])).toMatchObject({ state: "waiting", values: { count: 8 } });
  await page.evaluate(() => window.made.setRows([{ key: "s1", name: "청함", count: 1, version: 1 }]));
  await expect(element.locator("tr.omgr-new-row")).toHaveCount(0);
  await page.evaluate(() => window.made.saveChanges());
  expect((await sent())[1].changes).toEqual([expect.objectContaining({ key: "s1", kind: "changed", values: { count: 8 }, before: { count: 1 } })]);
  await expect(bar).toBeHidden();
});

test("저장 직전의 확인을 기다리는 동안 취소하면 보내지 않는다", async ({ page, server, demo, traffic }) => {
  const { cell, sent, set, bar } = await script(page, server, SAVED, { editing: { when: "manual" } });
  await page.evaluate(() => { window.asks = []; window.made.on("beforeSave", ({ changes }) => new Promise((resolve) => { window.asks.push({ keys: changes.map(({ key }) => key), resolve }); })); });
  await set("r1", "count", 11);
  await set("r2", "count", 12);
  await page.evaluate(() => { window.saving = window.made.saveChanges(); });
  await expect.poll(() => page.evaluate(() => window.asks.length)).toBe(1);
  // 한 행만 취소하면 나머지로 다시 묻는다.
  await page.evaluate(() => window.made.discardChanges({ key: "r1" }));
  await expect.poll(() => page.evaluate(() => window.asks.map(({ keys }) => keys))).toEqual([["r1", "r2"], ["r2"]]);
  await page.evaluate(async () => { window.made.discardChanges(); for (const { resolve } of window.asks) resolve(true); await window.saving; });
  expect(await sent()).toHaveLength(0);
  await expect(cell("r2", 1)).toHaveText("10");
  await expect(bar).toBeHidden();
});

test("새 행의 키가 바뀌는 동안 열려 있던 편집기의 입력을 지킨다", async ({ page, server, demo, traffic }) => {
  const { element, input, sent, bar } = await script(page, server, "(changes) => changes.map(({ key, kind }) => ({ key, status: 'saved', ...(kind === 'new' ? { newKey: 's1' } : {}) }))", { editing: { when: "manual" } });
  await page.evaluate(() => { window.hold = true; window.made.addRow({ name: "새 이름" }); window.saving = window.made.saveChanges(); });
  await expect.poll(() => page.evaluate(() => window.gates.length)).toBe(1);
  await element.locator("tr.omgr-new-row td").nth(2).dblclick();
  await input.fill("8");
  await page.evaluate(async () => { window.hold = false; window.gates[0](); await window.saving; });
  await input.press("Enter");
  await expect(bar).toContainText("저장하지 않은 행 1개");
  await page.evaluate(() => window.made.saveChanges());
  expect((await sent())[1].changes[0]).toMatchObject({ key: "s1", kind: "changed", values: { count: 8 } });
  await expect(bar).toBeHidden();
});

test("저장하는 동안 같은 셀을 다시 열어도 내 값과 충돌하지 않는다", async ({ page, server, demo, traffic }) => {
  const { cell, input, sent, set, bar } = await script(page, server, SAVED);
  await page.evaluate(() => { window.hold = true; });
  await set("r1", "count", 11);
  await expect.poll(() => page.evaluate(() => window.gates.length)).toBe(1);
  await cell("r1", 1).dblclick();
  await input.fill("12");
  await page.evaluate(() => { window.hold = false; window.gates[0](); });
  await expect.poll(() => page.evaluate(() => window.made.getChanges().length)).toBe(0);
  await input.press("Enter");
  await expect.poll(async () => (await sent()).length).toBe(2);
  expect((await sent())[1].changes[0]).toMatchObject({ values: { count: 12 }, before: { count: 11 } });
  await expect(bar).toBeHidden();
  await expect(cell("r1", 1)).toHaveText("12");
});

test("늦게 온 확인이 그사이 생긴 규칙 오류를 지우지 않는다", async ({ page, server, demo, traffic }) => {
  const { cell, sent, set, bar } = await script(page, server, SAVED);
  await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const box = window.made.parentElement;
    window.made.destroy();
    window.checks = [];
    window.made = await createGrid(box, {
      rowKey: "key", rows: [{ key: "r1", name: "열림", count: 1 }],
      columns: [{ key: "name", title: "이름", editable: true }, { key: "count", title: "수량", type: "number", editable: true }],
      editing: {
        save: async (request) => { window.sent.push(request); return { results: request.changes.map(({ key }) => ({ key, status: "saved" })) }; },
        validate: (row) => (row.name === "막힘" && row.count > 1 ? { count: "막힌 행입니다." } : null),
        check: ({ column }) => (column === "count" ? new Promise((resolve) => { window.checks.push(resolve); }) : null),
      },
    });
    while (window.made.dataset.status !== "ready") await new Promise(requestAnimationFrame);
  });
  await set("r1", "count", 5);
  await set("r1", "name", "막힘");
  await page.evaluate(() => window.checks[0](null));
  await expect(bar).toContainText("오류가 있는 행 1개");
  await expect(cell("r1", 1)).toHaveAttribute("aria-invalid", "true");
  expect(await sent()).toHaveLength(0);
});

test("한 행의 저장이 실패해도 기다리던 다른 행은 저장한다", async ({ page, server, demo, traffic }) => {
  const { cell, sent, set, bar } = await script(page, server, `(changes, turn) => (turn === 1 ? null : (${SAVED})(changes))`);
  await page.evaluate(() => { window.hold = true; });
  await set("r1", "count", 11);
  await expect.poll(() => page.evaluate(() => window.gates.length)).toBe(1);
  await set("r2", "count", 12);
  await page.evaluate(() => { window.hold = false; window.gates[0](); });
  await expect.poll(async () => (await sent()).map(({ changes }) => changes.map(({ key }) => key))).toEqual([["r1"], ["r2"]]);
  await expect(bar).toContainText("저장하지 못한 행 1개");
  await expect(cell("r2", 1)).toHaveText("12");
});

test("다시 보낸 묶음이 또 끊겨도 저장을 시키지 않은 행은 보내지 않는다", async ({ page, server, demo, traffic }) => {
  const { sent, set } = await script(page, server, "(changes, turn) => (turn === 1 ? [{ key: 'r1', status: 'saved' }] : turn === 2 ? null : changes.map(({ key }) => ({ key, status: 'saved' })))", { editing: { when: "manual" } });
  await set("r1", "count", 11);
  await set("r2", "count", 12);
  await page.evaluate(async () => {
    await window.made.saveChanges();
    window.hold = true;
    window.saving = window.made.saveChanges();
  });
  await expect.poll(() => page.evaluate(() => window.gates.length)).toBe(1);
  await set("r1", "count", 13);
  await page.evaluate(async () => { window.hold = false; window.gates[0](); await window.saving; await window.made.refresh(); });
  await expect.poll(async () => (await sent()).length).toBe(3);
  await expect.poll(() => page.evaluate(() => window.made.getChanges().map(({ key, values }) => [key, values]))).toEqual([["r1", { count: 13 }]]);
  expect(new Set((await sent()).map(({ requestId }) => requestId)).size).toBe(1);
});

test("행 단위로 저장하는 표를 떼었다 붙여도 벗어난 행의 저장을 잇는다", async ({ page, server, demo, traffic }) => {
  const { cell, input, sent } = await script(page, server, SAVED, { editing: { when: "row" } });
  await page.evaluate(() => { window.made.on("beforeSave", () => (window.free ? true : new Promise(() => {}))); });
  await cell("r1", 1).dblclick();
  await input.fill("11");
  await input.press("Enter");
  await expect.poll(() => page.evaluate(() => window.made.getChanges()[0]?.state)).toBe("saving");
  await page.evaluate(() => { window.free = true; const box = window.made.parentElement; window.made.remove(); box.append(window.made); });
  await expect.poll(async () => (await sent()).length).toBe(1);
  await expect(cell("r1", 1)).toHaveText("11");
});

test("한 번에 더한 새 행끼리 같은 키를 쓰면 먼저 온 것만 저장한다", async ({ page, server, demo, traffic }) => {
  const { element } = await make(page, server);
  const saved = await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const box = window.made.parentElement;
    window.made.destroy();
    window.made = await createGrid(box, {
      rowKey: "id", rows: [{ id: "r1", name: "처음" }], columns: [{ key: "id", title: "번호", editable: true }, { key: "name", title: "이름", editable: true }],
      editing: { when: "manual", rows: { add: true } },
    });
    while (window.made.dataset.status !== "ready") await new Promise(requestAnimationFrame);
    window.made.addRows([{ id: "r9", name: "가" }, { id: "r9", name: "나" }]);
    return window.made.saveChanges();
  });
  expect(saved).toBe(false);
  expect(await page.evaluate(() => window.made.getChanges().map(({ values }) => values))).toEqual([{ id: "r9", name: "나" }]);
  await expect(element.locator('tr[data-key="r9"]')).toHaveCount(1);
  await expect(element.locator('tr[data-key="r9"]')).toContainText("가");
  await expect(element.locator("[aria-description*='이미 있는 값입니다.'], [title*='이미 있는 값입니다.']").first()).toBeVisible();
  await page.evaluate(() => window.made.setSort("name", "asc"));
  await expect(element).toHaveAttribute("data-status", "ready");
});

test("저장 함수가 준 키가 겹치면 둘째부터 저장하지 않은 것으로 둔다", async ({ page, server, demo, traffic }) => {
  const { element } = await script(page, server, "(changes) => changes.map(({ key }) => ({ key, status: 'saved', newKey: 's1' }))", { editing: { when: "manual" } });
  const told = await page.evaluate(async () => {
    const list = [];
    window.made.on("save", ({ saved, failed }) => { list.push([saved, failed.length]); });
    window.made.addRow({ name: "하나" });
    window.made.addRow({ name: "둘" });
    await window.made.saveChanges();
    return list;
  });
  expect(told).toEqual([[["s1"], 1]]);
  await expect(element.locator('tr[data-key="s1"]')).toHaveCount(1);
  expect(await page.evaluate(() => window.made.getChanges().length)).toBe(1);
});

for (const [name, answers] of Object.entries({ "성공 다음 실패": ["saved", "failed"], "실패 다음 성공": ["failed", "saved"] })) {
  test(`한 행에 답이 둘이면 믿지 않고 같은 번호로 다시 묻는다: ${name}`, async ({ page, server, demo, traffic }) => {
    const { set, sent, bar } = await script(page, server, `(changes, turn) => (turn === 1 ? ${JSON.stringify(answers)}.map((status) => ({ key: 'r1', status })) : (${SAVED})(changes))`, { editing: { when: "manual" } });
    await set("r1", "count", 11);
    expect(await page.evaluate(() => window.made.saveChanges())).toBe(false);
    expect(await page.evaluate(() => window.made.getChanges().map(({ key, values }) => [key, values]))).toEqual([["r1", { count: 11 }]]);
    await expect(bar).toContainText("저장하지 못한 행 1개");
    expect(await page.evaluate(() => window.made.saveChanges())).toBe(true);
    const [one, other] = await sent();
    expect(other.requestId).toBe(one.requestId);
  });
}

test("버린 값의 확인은 취소하고 저장을 붙잡지 않는다", async ({ page, server, demo, traffic }) => {
  await make(page, server);
  const result = await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const box = window.made.parentElement;
    window.made.destroy();
    const asked = [];
    window.made = await createGrid(box, {
      rowKey: "key", rows: [{ key: "r1", name: "가" }], columns: [{ key: "name", title: "이름", editable: true }],
      // 막힌 값은 취소할 때까지 답하지 않는다.
      editing: { when: "manual", check: ({ value }, { signal }) => { asked.push([value, signal]); return value.startsWith("막힘") ? new Promise(() => {}) : Promise.resolve(null); } },
    });
    while (window.made.dataset.status !== "ready") await new Promise(requestAnimationFrame);
    const name = (value) => window.made.setCells([{ key: "r1", column: "name", value }]);
    const within = (work) => Promise.race([work, new Promise((resolve) => { setTimeout(resolve, 2000, "멈춤"); })]);
    name("막힘 1");
    name("나");
    const first = await within(window.made.saveChanges());
    name("막힘 2");
    const waiting = window.made.saveChanges();
    window.made.discardChanges();
    const second = await within(waiting);
    name("막힘 3");
    window.made.destroy();
    return { first, second, asked: asked.map(([value, signal]) => [value, signal.aborted]) };
  });
  expect(result).toEqual({ first: true, second: true, asked: [["막힘 1", true], ["나", false], ["막힘 2", true], ["막힘 3", true]] });
});

test("서버 처리 표는 집계하지 않는 열을 저장해도 합계를 다시 받는다", async ({ page, server, demo, traffic }) => {
  const { element } = await make(page, server);
  await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const box = window.made.parentElement;
    window.made.destroy();
    window.data = [{ key: "r1", state: "접수", amount: 10 }, { key: "r2", state: "접수", amount: 20 }];
    window.asked = 0;
    const totals = () => ({ amount: { count: 1, sum: window.data.filter(({ state }) => state === "접수").reduce((sum, { amount }) => sum + amount, 0), avg: 1, min: 1, max: 1 } });
    window.made = await createGrid(box, {
      rowKey: "key", columns: [{ key: "state", title: "상태", editable: true }, { key: "amount", title: "금액", type: "number" }],
      aggregates: { columns: { amount: ["sum"] }, scopes: ["result"] },
      loadPage: async ({ page, pageSize }) => ({ rows: window.data.filter(({ state }) => state === "접수"), total: 2, page, pageSize, resultId: "r", aggregates: totals() }),
      aggregate: async () => { window.asked += 1; return totals(); },
      editing: { when: "manual", save: async ({ changes }) => {
        if (window.broken) throw Object.assign(new Error(), { code: "VALUE_INVALID" });
        for (const { key, values } of changes) Object.assign(window.data.find((row) => row.key === key), values);
        return { results: changes.map(({ key }) => ({ key, status: "saved" })) };
      } },
    });
  });
  const sum = element.locator("tr").filter({ hasText: "검색 결과" });
  await expect(sum).toContainText("30");
  await page.evaluate(() => { window.broken = true; window.made.setCells([{ key: "r1", column: "state", value: "완료" }]); return window.made.saveChanges(); });
  await expect(sum).toContainText("저장하지 않은 변경은 넣지 않았습니다");
  expect(await page.evaluate(() => window.asked)).toBe(0);
  await page.evaluate(() => { window.broken = false; return window.made.saveChanges(); });
  await expect(sum).toContainText("20");
  await expect(sum).not.toContainText("저장하지 않은 변경은");
  expect(await page.evaluate(() => window.asked)).toBe(1);
});

test("예제의 «다음 저장 실패»를 누르면 한 번 실패하고 다시 시도하면 저장된다", async ({ page, server, demo, traffic }) => {
  const { cell, input, bar } = await open(page, server);
  await page.locator("#fail-save").click();
  await expect(page.locator("#message")).toContainText("다음 저장이 한 번 실패합니다");
  await cell(first, "quantity").dblclick();
  await input.fill("7");
  await input.press("Enter");
  await expect(bar).toContainText("저장하지 못한 행 1개");
  await bar.getByRole("button", { name: "다시 시도" }).click();
  await expect(bar).toBeHidden();
  await expect(cell(first, "quantity")).toHaveText("7");
});

test("저장의 답이 오지 않으면 정한 시간 뒤에 끊고 같은 번호로 다시 묻는다", async ({ page, server, demo, traffic }) => {
  const { element, cell } = await make(page, server);
  await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const box = window.made.parentElement;
    window.made.destroy();
    window.asked = [];
    window.codes = [];
    window.made = await createGrid(box, {
      rowKey: "key", rows: [{ key: "r1", name: "하나", count: 10 }],
      columns: [{ key: "name", title: "이름" }, { key: "count", title: "수량", type: "number", editable: true }],
      editing: {
        when: "manual", timeout: 200,
        save: ({ requestId, changes }, { signal }) => new Promise((resolve) => {
          window.asked.push({ requestId, signal, done: () => resolve({ results: changes.map(({ key }) => ({ key, status: "saved" })) }) });
          if (window.asked.length > 1) window.asked.at(-1).done();
        }),
      },
    });
    window.made.on("error", ({ code }) => { window.codes.push(code); });
    window.made.setCells([{ key: "r1", column: "count", value: 11 }]);
    window.first = window.made.saveChanges();
  });
  const bar = element.locator(".omgr-edit-bar");
  expect(await page.evaluate(() => window.first)).toBe(false);
  expect(await page.evaluate(() => [window.codes, window.asked[0].signal.aborted, window.made.getChanges().map(({ values }) => values)])).toEqual([["SAVE_TIMEOUT"], true, [{ count: 11 }]]);
  await expect(cell("r1", 1)).toHaveText("11");
  // 뒤늦은 답은 버린다.
  await page.evaluate(() => { window.asked[0].done(); });
  await page.waitForTimeout(50);
  expect(await page.evaluate(() => window.made.getChanges().length)).toBe(1);
  await bar.getByRole("button", { name: "다시 시도" }).click();
  await expect(bar).toBeHidden();
  expect(await page.evaluate(() => [window.asked.length, window.asked[0].requestId === window.asked[1].requestId, window.made.getChanges().length])).toEqual([2, true, 0]);
  // 옵션 바꾸기도 그 시간까지만 기다린다. 표를 다시 만들면 같은 번호로 저절로 묻는다.
  const changed = await page.evaluate(async () => {
    window.asked.length = 0;
    window.made.setCells([{ key: "r1", column: "count", value: 12 }]);
    window.made.saveChanges();
    await window.made.setOptions({ density: "compact" });
    return window.asked[0].signal.aborted;
  });
  expect(changed).toBe(true);
  await expect.poll(() => page.evaluate(() => [window.asked.length, new Set(window.asked.map(({ requestId }) => requestId)).size, window.made.getChanges().length])).toEqual([2, 1, 0]);
});

for (const [name, statuses] of [["성공 다음 실패", ["saved", "failed"]], ["실패 다음 성공", ["failed", "saved"]]]) {
  test(`한 행에 결과가 둘이면 답 전체를 믿지 않는다: ${name}`, async ({ page, server, demo, traffic }) => {
    const { sent, set } = await script(page, server, `(changes, turn) => (turn > 1 ? changes.map(({ key }) => ({ key, status: "saved" })) : [...${JSON.stringify(statuses)}.map((status) => ({ key: "r1", status })), { key: "r2", status: "saved" }])`, { editing: { when: "manual" } });
    await set("r1", "count", 11);
    await set("r2", "count", 12);
    const first = await page.evaluate(async () => {
      window.told = [];
      window.made.on("error", ({ code, path }) => { window.told.push([code, path]); });
      window.made.on("save", ({ saved }) => { window.told.push(["save", saved]); });
      return [await window.made.saveChanges(), window.made.getChanges().map(({ key }) => key), window.told];
    });
    expect(first[0]).toBe(false);
    expect(first[1].toSorted()).toEqual(["r1", "r2"]);
    expect(first[2]).toContainEqual(["RESPONSE_INVALID", "save.results"]);
    expect(first[2].filter(([kind, saved]) => kind === "save" && saved.length > 0)).toEqual([]);
    expect(await page.evaluate(async () => [await window.made.saveChanges(), window.made.getChanges().length])).toEqual([true, 0]);
    expect(new Set((await sent()).map(({ requestId }) => requestId)).size).toBe(1);
  });
}

test("값을 지운 셀은 «비어 있음»으로 읽히고 되돌리면 이름을 남기지 않는다", async ({ page, server, demo, traffic }) => {
  const { cell } = await make(page, server, { editing: { when: "manual" } });
  await cell("r1", 1).click();
  await page.keyboard.press("Delete");
  await expect(cell("r1", 1)).toHaveAccessibleName("비어 있음");
  await expect(cell("r1", 1)).toHaveAttribute("aria-description", /고치기 전: 10/);
  await page.evaluate(() => window.made.undo());
  await expect(cell("r1", 1)).toHaveText("10");
  await expect(cell("r1", 1)).not.toHaveAttribute("aria-label", /.*/);
});

test("320px에서 충돌 비교의 값은 한 줄로 읽히고 편집 막대의 단추가 화면 안에 있다", async ({ page, server, demo, traffic }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const { grid, cell, bar, other } = await open(page, server, { when: "manual" });
  await other({ key: first, values: { quantity: 32 } });
  await page.evaluate((key) => { window.grid.setCells([{ key, column: "quantity", value: 8 }]); return window.grid.saveChanges(); }, first);
  await expect(bar).toContainText("충돌 1개");
  await cell(first, "code").scrollIntoViewIfNeeded();
  for (const name of ["충돌 확인", "저장"]) {
    const box = await bar.getByRole("button", { name, exact: true }).boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(box.y + box.height).toBeLessThanOrEqual(800);
  }
  await bar.getByRole("button", { name: "충돌 확인" }).click();
  const now = grid.element.getByRole("dialog").getByRole("cell", { name: /32$/ });
  await expect(now).toHaveCount(1);
  const [height, line] = await now.evaluate((element) => [element.clientHeight, Number.parseFloat(getComputedStyle(element).fontSize)]);
  expect(height).toBeLessThan(line * 2.2);
  await expect(grid.element.getByRole("dialog").getByRole("rowheader")).toHaveCount(1);
});

test("예제의 안내가 저장하는 동안 «저장 중»으로 바뀐다", async ({ page, server, demo, traffic }) => {
  const { cell, input } = await open(page, server);
  const message = page.locator("#message");
  const write = async (value) => { await cell(first, "quantity").dblclick(); await input.fill(value); await input.press("Enter"); };
  await write("7");
  await expect(message).toHaveText("저장 1건");
  let go;
  await page.route("**/api/orders/save", async (route) => { await new Promise((resolve) => { go = resolve; }); await route.continue(); });
  await write("8");
  await expect(message).toHaveText("저장 중 1건");
  await expect.poll(() => typeof go).toBe("function");
  go();
  await expect(message).toHaveText("저장 1건");
});

test("저장할 글자로 옮길 수 없는 값이 섞이면 그 셀만 거절하고 나머지는 되돌릴 수 있게 고친다", async ({ page, server }) => {
  await page.goto(`${server}/two.html`);
  const result = await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    document.body.replaceChildren();
    const grid = await createGrid(document.body.appendChild(document.createElement("div")), {
      rows: ["a", "b"].map((key) => ({ key, name: key })), columns: [{ key: "name", title: "이름", editable: true }], editing: { when: "manual", save: async () => ({ results: [] }) },
    });
    const circular = {};
    circular.self = circular;
    const answer = grid.setCells([{ key: "a", column: "name", value: "변경" }, { key: "b", column: "name", value: circular }]);
    const changes = grid.getChanges().map(({ key, values }) => [key, values]);
    grid.undo();
    return { answer, changes, left: grid.getChanges() };
  });
  expect(result).toEqual({ answer: { accepted: 1, refused: [{ key: "b", column: "name" }] }, changes: [["a", { name: "변경" }]], left: [] });
});
