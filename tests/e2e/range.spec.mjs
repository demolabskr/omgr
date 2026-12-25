import { expect, Grid, test } from "./fixtures.mjs";

const mod = process.platform === "darwin" ? "Meta" : "Control";
const COLUMNS = ["code", "name", "state", "booked", "counted", "price", "countedOn", "turn", "done"];
const [first, second, third] = ["item-01", "item-02", "item-03"];

/** 재고 조정표를 연다. */
async function open(page, server) {
  await page.goto(`${server}/sheet.html`);
  const grid = new Grid(page, page.locator("#sheet omgr-grid"));
  await grid.settle();
  return tools(page, grid, COLUMNS);
}

/** 앱의 옵션을 바꿔 작은 표를 만든다. `make`는 페이지 안에서 옵션을 돌려준다. */
async function make(page, server, make, columns = ["a", "b", "c"]) {
  await page.goto(`${server}/sheet.html`);
  await page.waitForFunction(() => window.grid);
  await page.evaluate(async (source) => {
    const { createGrid } = await import("omgr");
    window.grid.destroy();
    window.log = [];
    const options = new Function(`return (${source})()`)();
    window.grid = await createGrid(document.querySelector("#sheet"), { rowKey: "id", ...options });
  }, String(make));
  const grid = new Grid(page, page.locator("#sheet omgr-grid"));
  await grid.settle();
  return tools(page, grid, columns);
}

function tools(page, grid, columns) {
  const cell = (key, column) => grid.element.locator(`tr[data-key="${key}"] > td`).nth(columns.indexOf(column) + 1);
  return {
    grid, cell,
    dialog: page.getByRole("dialog"), note: grid.element.locator(".omgr-batch-note"),
    paste: (text) => page.evaluate((given) => {
      const data = new DataTransfer();
      data.setData("text/plain", given);
      document.activeElement.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    }, text),
    /** 한 셀에서 다른 셀까지 고른다. */
    pick: async (from, to) => {
      await from.click();
      await to.click({ modifiers: ["Shift"] });
    },
    /** 고른 범위의 모서리를 그 셀까지 끈다. */
    fill: async (from, to, { drop = true } = {}) => {
      const [start, end] = [await from.boundingBox(), await to.boundingBox()];
      await page.mouse.move(start.x + start.width - 3, start.y + start.height - 3);
      await page.mouse.down();
      await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 4 });
      if (drop) await page.mouse.up();
    },
    texts: (keys, column) => Promise.all(keys.map((key) => cell(key, column).textContent())),
    changes: () => page.evaluate(() => window.grid.getChanges()),
    history: () => page.evaluate(() => window.grid.getHistory()),
  };
}

test("엑셀 범위를 붙이면 자료형에 맞춰 읽고 빈 칸의 자리를 지킨다. 한 번에 되돌린다", async ({ page, server, traffic }) => {
  const { cell, paste, note, texts, history, changes } = await open(page, server);
  await cell(first, "counted").click();
  await paste("1,200\t₩1,500\t2027. 1. 5.\r\n\t(0)\t2027/1/6\r\n35\t₩900\t2027년 1월 7일\r\n");
  await expect(note).toContainText("붙여넣기: 8칸을 바꿨습니다.");
  expect(await texts([first, second, third], "counted")).toEqual(["1,200", "", "35"]);
  expect(await texts([first, second, third], "price")).toEqual(["₩1,500", "₩0", "₩900"]);
  const values = Object.fromEntries((await changes()).map(({ key, values }) => [key, values]));
  expect(values[third]).toEqual({ counted: 35, price: 900, countedOn: "2027-01-07" });
  // 붙인 범위를 고른 채로 둔다.
  await expect(page.locator(".omgr-cell-selected")).toHaveCount(9);
  expect(await history()).toEqual({ undo: "paste", redo: null });
  await note.getByRole("button", { name: "실행 취소" }).click();
  expect(await changes()).toEqual([]);
  expect(await texts([first, second, third], "price")).toEqual(["₩500", "₩750", "₩1,000"]);
  await page.keyboard.press(`${mod}+Shift+z`);
  expect(await texts([first, second, third], "counted")).toEqual(["1,200", "", "35"]);
});

test("넣을 수 없는 칸이 있으면 바꾸기 전에 까닭을 보이고 고른 대로 한다", async ({ page, server, traffic }) => {
  const { cell, paste, dialog, note, texts, changes } = await open(page, server);
  await cell(first, "state").click();
  await paste("점검\t1\t10\r\n없는 상태\t105\t많음");
  await expect(dialog).toContainText("2칸은 바꿀 수 있고 3칸은 바꿀 수 없습니다. 아직 아무것도 바꾸지 않았습니다.");
  await expect(dialog.locator("tbody tr")).toHaveText([
    "1행 장부 수량1고칠 수 없는 칸입니다.", "2행 상태없는 상태목록에 있는 값을 골라 주세요.", "2행 실사 수량많음숫자를 입력해 주세요.",
  ]);
  expect(await changes()).toEqual([]);
  await dialog.getByRole("button", { name: "취소" }).click();
  expect(await changes()).toEqual([]);
  await expect(cell(first, "state")).toBeFocused();
  await paste("점검\t1\t10\r\n없는 상태\t105\t많음");
  await dialog.getByRole("button", { name: "2칸 바꾸기" }).click();
  await expect(note).toContainText("2칸을 바꿨습니다.");
  expect(await texts([first, second], "counted")).toEqual(["10", ""]);
  expect(await texts([first, second], "state")).toEqual(["점검", "점검"]);
});

test("표의 끝을 넘은 줄은 고를 때만 새 행이 된다", async ({ page, server, traffic }) => {
  const { cell, grid, paste, dialog, changes } = await open(page, server);
  await page.evaluate(() => window.grid.setPage(2));
  await expect(cell("item-40", "name")).toBeVisible();
  await cell("item-40", "name").click();
  await paste("가상 마지막\t점검\r\n가상 새 물건\t보류\r\n가상 다른 물건\t정상");
  await expect(dialog).toContainText("표의 마지막 행을 넘은 줄이 2개 있습니다.");
  await dialog.getByLabel("넘은 줄 2개를 새 행으로 추가").check();
  await dialog.getByRole("button", { name: "2칸 바꾸고 2행 추가" }).click();
  await expect(grid.element.locator("tr.omgr-new-row")).toHaveCount(2);
  const made = (await changes()).filter(({ kind }) => kind === "new");
  expect(made.map(({ values }) => [values.name, values.state])).toEqual([["가상 새 물건", "hold"], ["가상 다른 물건", "ok"]]);
  // 마지막 행의 바로 아래에 붙인 순서대로 보인다.
  const names = await grid.element.locator("tbody tr[data-key] > td:nth-child(3)").allTextContents();
  expect(names.slice(-3)).toEqual(["가상 마지막", "가상 새 물건", "가상 다른 물건"]);
  await page.evaluate(() => window.grid.undo());
  expect(await changes()).toEqual([]);
});

test("같은 표에서 복사한 것은 화면의 글자가 아니라 원래 값으로 붙인다", async ({ page, server, context, traffic }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server });
  const { cell, changes } = await make(page, server, () => ({
    rows: [{ id: "1", a: 1.23456, b: 0 }, { id: "2", a: 2, b: 0 }],
    columns: ["a", "b"].map((key) => ({ key, title: key, type: "number", format: { maximumFractionDigits: 1 }, editable: true })),
    editing: { when: "manual" },
  }), ["a", "b"]);
  await cell("1", "a").click();
  await page.keyboard.press(`${mod}+c`);
  await cell("2", "b").click();
  await page.keyboard.press(`${mod}+v`);
  await expect.poll(async () => (await changes())[0]?.values).toEqual({ b: 1.23456 });
});

test("떨어진 범위에는 한 칸만 붙고 지우기와 잘라내기는 값만 비운다", async ({ page, server, context, traffic }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server });
  const { cell, paste, texts, grid, note, history } = await open(page, server);
  await cell(first, "turn").click();
  await cell(third, "turn").click({ modifiers: [mod] });
  await paste("가\t나");
  await expect(grid.element.locator(".omgr-notice")).toContainText("떨어진 범위에는 한 칸만");
  await paste("화");
  expect(await texts([first, second, third], "turn")).toEqual(["화", "", "화"]);
  await page.keyboard.press("Delete");
  expect(await texts([first, second, third], "turn")).toEqual(["", "", ""]);
  await expect(note).toContainText("내용 지우기: 2칸");
  await page.keyboard.press(`${mod}+z`);
  expect(await texts([first, third], "turn")).toEqual(["화", "화"]);
  await cell(first, "turn").click();
  await page.keyboard.press(`${mod}+x`);
  expect(await texts([first], "turn")).toEqual([""]);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("화");
  expect(await history()).toEqual({ undo: "cut", redo: null });
  // 고칠 수 없는 칸이 섞이면 복사도 하지 않는다.
  await cell(first, "booked").click();
  await page.keyboard.press(`${mod}+x`);
  await expect(grid.element.locator(".omgr-notice")).toContainText("고칠 수 없는 칸 1개가 있어 잘라내지 않았습니다.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("화");
});

test("모서리를 끌면 들어갈 값을 미리 보이고 놓으면 이어지는 값을 채운다", async ({ page, server, traffic }) => {
  const { cell, pick, fill, paste, texts, grid, history } = await open(page, server);
  const keys = [first, second, third, "item-04", "item-05"];
  await cell(first, "counted").click();
  await paste("10\r\n15");
  await pick(cell(first, "counted"), cell(second, "counted"));
  await fill(cell(second, "counted"), cell("item-05", "counted"), { drop: false });
  await expect(cell("item-05", "counted")).toHaveAttribute("data-fill", "30");
  expect(await texts(keys, "counted")).toEqual(["10", "15", "", "", ""]);
  // 끌다가 Esc를 누르면 그만둔다.
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await texts(keys, "counted")).toEqual(["10", "15", "", "", ""]);
  await expect(page.locator("[data-fill]")).toHaveCount(0);
  await fill(cell(second, "counted"), cell("item-05", "counted"));
  expect(await texts(keys, "counted")).toEqual(["10", "15", "20", "25", "30"]);
  // 놓은 뒤에 같은 값으로 바꾼다.
  await grid.element.getByRole("button", { name: "채우는 방식" }).click();
  await page.getByRole("menuitemcheckbox", { name: "같은 값" }).click();
  await expect(cell("item-05", "counted")).toHaveText("10");
  expect(await texts(keys, "counted")).toEqual(["10", "15", "10", "15", "10"]);
  expect((await history()).undo).toBe("fill");
  await page.keyboard.press(`${mod}+z`);
  expect(await texts(keys, "counted")).toEqual(["10", "15", "", "", ""]);
});

test("날짜 하나는 하루씩, 규칙을 준 열은 그 규칙대로 채운다. Ctrl+D는 똑같이 복사한다", async ({ page, server, traffic }) => {
  const { cell, pick, fill, paste, texts, changes } = await open(page, server);
  await cell(first, "countedOn").click();
  await paste("2027-01-30\t토");
  await pick(cell(first, "countedOn"), cell(first, "turn"));
  await fill(cell(first, "turn"), cell(third, "turn"));
  expect(await texts([first, second, third], "turn")).toEqual(["토", "일", "월"]);
  expect((await changes()).map(({ values }) => values.countedOn)).toEqual(["2027-01-30", "2027-01-31", "2027-02-01"]);
  await pick(cell(first, "countedOn"), cell(third, "turn"));
  await page.keyboard.press("Control+d");
  expect(await texts([first, second, third], "turn")).toEqual(["토", "토", "토"]);
  expect((await changes()).map(({ values }) => values.countedOn)).toEqual(Array(3).fill("2027-01-30"));
});

test("그사이 다른 사람이 고친 셀은 두고 나머지만 되돌린다", async ({ page, server, traffic }) => {
  const { cell, paste, texts, note, history } = await open(page, server);
  await cell(first, "name").click();
  await paste("하나\r\n둘");
  await page.evaluate(() => window.grid.saveChanges());
  await expect(cell(first, "name")).not.toHaveAttribute("data-edit", /.*/);
  await page.evaluate((key) => window.grid.applyChanges([{ type: "update", key, values: { name: "남이 고침" } }]), second);
  await expect(cell(second, "name")).toHaveText("남이 고침");
  await cell(third, "name").click();
  await page.keyboard.press(`${mod}+z`);
  expect(await texts([first, second], "name")).toEqual(["가상 볼펜", "남이 고침"]);
  await expect(note).toContainText("붙여넣기 작업을 되돌렸습니다. 그 뒤에 값이 바뀐 1칸은 그대로 두었습니다.");
  expect(await history()).toEqual({ undo: null, redo: "paste" });
});

test("다른 쪽으로 넘어가도 되돌리고 편집기 안의 Ctrl+Z는 글자를 되돌린다", async ({ page, server, traffic }) => {
  const { cell, note, grid, history, changes } = await open(page, server);
  await cell(first, "name").dblclick();
  const input = grid.element.locator(".omgr-editor-input");
  await input.fill("새 이름");
  await input.press("Enter");
  await cell(second, "name").dblclick();
  await page.keyboard.type("가");
  await page.keyboard.press(`${mod}+z`);
  await expect(input).toBeVisible();
  expect((await history()).undo).toBe("edit");
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.grid.setPage(2));
  await expect(cell("item-21", "name")).toBeVisible();
  await cell("item-21", "name").click();
  await page.keyboard.press(`${mod}+z`);
  await expect(note).toContainText("지금 화면에 없는 1행도 바뀌었습니다.");
  expect(await changes()).toEqual([]);
});

test("고른 행의 위와 아래에 고른 수만큼 추가하고 복제한다", async ({ page, server, traffic }) => {
  const { cell, pick, grid, changes } = await open(page, server);
  const codes = () => grid.element.locator("tbody tr[data-key] > td:nth-child(3)").evaluateAll((cells) => cells.slice(0, 7).map((cell) => cell.textContent));
  await pick(cell(second, "name"), cell(third, "name"));
  await cell(third, "name").click({ button: "right" });
  await page.getByRole("menuitem", { name: "아래에 행 2개 추가" }).click();
  await expect(grid.element.locator("tr.omgr-new-row")).toHaveCount(2);
  expect(await codes()).toEqual(["가상 볼펜", "가상 공책", "가상 지우개", "", "", "가상 파일첩", "가상 색연필"]);
  expect((await changes()).length).toBe(2);
  await page.keyboard.press(`${mod}+z`);
  await expect(grid.element.locator("tr.omgr-new-row")).toHaveCount(0);
  await cell(second, "name").click({ button: "right" });
  await page.getByRole("menuitem", { name: "행 복제" }).click();
  expect(await codes()).toEqual(["가상 볼펜", "가상 공책", "가상 공책", "가상 지우개", "가상 파일첩", "가상 색연필", "가상 가위"]);
  const [copy] = await changes();
  // 겹치면 안 되는 품번과 옮기지 않기로 한 장부 수량은 비운다.
  expect([copy.values.name, copy.values.code, copy.values.price, "booked" in copy.values]).toEqual(["가상 공책", null, 750, false]);
  // 저장하면 원래 행의 바로 아래에 남는다.
  await grid.element.locator("tr.omgr-new-row > td").nth(1).dblclick();
  await page.keyboard.type("B-001");
  await page.keyboard.press("Enter");
  await page.evaluate(() => window.grid.saveChanges());
  expect(await changes()).toEqual([]);
  await page.evaluate(() => window.grid.refresh());
  await expect(grid.element.locator("tr.omgr-new-row")).toHaveCount(0);
  await grid.settle();
  expect((await codes()).slice(0, 4)).toEqual(["가상 볼펜", "가상 공책", "가상 공책", "가상 지우개"]);
});

test("저장 함수는 새 행의 옆자리를 받고 저장된 새 행의 추가도 되돌린다", async ({ page, server, traffic }) => {
  const { grid } = await make(page, server, () => ({
    rows: [{ id: "1", a: "가" }, { id: "2", a: "나" }],
    columns: [{ key: "a", title: "a", editable: true }],
    editing: {
      when: "manual", rows: { add: true, remove: true },
      save: async ({ changes }) => { window.log.push(structuredClone(changes)); return { results: changes.map(({ key, kind }, at) => ({ key, status: "saved", ...(kind === "new" ? { newKey: `n${window.log.length}-${at}` } : {}) })) }; },
    },
  }), ["a"]);
  await page.evaluate(() => { window.grid.addRows([{ a: "하나" }, { a: "둘" }], { near: { key: "2", side: "above" } }); return window.grid.saveChanges(); });
  const names = () => grid.element.locator("tbody tr[data-key] > td:nth-child(2)").allTextContents();
  expect((await page.evaluate(() => window.log[0])).map(({ values, near }) => [values.a, near])).toEqual([["하나", { key: "2", side: "above" }], ["둘", { key: "2", side: "above" }]]);
  await page.evaluate(() => window.grid.refresh());
  await expect.poll(names).toEqual(["가", "하나", "둘", "나"]);
  expect(await page.evaluate(() => window.grid.undo())).toBe(true);
  await page.evaluate(() => window.grid.saveChanges());
  await expect.poll(names).toEqual(["가", "나"]);
  expect((await page.evaluate(() => window.log.at(-1))).map(({ kind }) => kind)).toEqual(["deleted", "deleted"]);
});

test("앱은 여러 칸의 변경을 막을 수 있고 감사에는 값이 남지 않는다", async ({ page, server, traffic }) => {
  const { cell, paste, texts, note } = await make(page, server, () => ({
    rows: [{ id: "1", a: "가", b: "" }], columns: ["a", "b"].map((key) => ({ key, title: key, editable: true })),
    editing: { when: "manual" }, audit: (entry) => window.log.push(entry),
  }), ["a", "b"]);
  await page.evaluate(() => { window.off = window.grid.on("beforeBatch", ({ action, count, cells }) => { window.seen = { action, count, cells }; return false; }); });
  await cell("1", "a").click();
  await paste("비밀\t값");
  expect(await page.evaluate(() => window.seen)).toEqual({ action: "paste", count: 2, cells: [{ key: "1", column: "a", before: "가", value: "비밀" }, { key: "1", column: "b", before: "", value: "값" }] });
  expect(await texts(["1"], "a")).toEqual(["가"]);
  await page.evaluate(() => window.off());
  await paste("비밀\t값");
  await expect(note).toContainText("2칸");
  const entry = await page.evaluate(() => window.log.find(({ action }) => action === "edit.batch"));
  expect(entry).toMatchObject({ action: "edit.batch", result: "done", scope: "paste", count: 2 });
  expect(JSON.stringify(await page.evaluate(() => window.log))).not.toContain("비밀");
});

test("찾아서 옮겨 다니고 하나씩 또는 모두 바꾼다. 검색 조건은 그대로다", async ({ page, server, traffic }) => {
  const { cell, grid, dialog, note, changes } = await open(page, server);
  await cell(first, "name").click();
  await page.keyboard.press(`${mod}+f`);
  const bar = grid.element.locator(".omgr-find");
  const text = bar.getByRole("textbox", { name: "찾을 내용" });
  await expect(text).toBeFocused();
  await text.fill("공책");
  await expect(bar.locator(".omgr-find-count")).toHaveText("5곳 중 1번째");
  await expect(cell(second, "name")).toHaveClass(/omgr-found-now/);
  await expect(text).toBeFocused();
  // 다음 쪽의 일치로도 간다.
  for (let count = 0; count < 3; count += 1) await text.press("Enter");
  await expect(bar.locator(".omgr-find-count")).toHaveText("5곳 중 4번째");
  await expect(cell("item-26", "name")).toHaveClass(/omgr-found-now/);
  await expect.poll(() => page.evaluate(() => window.grid.getCells().current)).toEqual({ row: 5, column: 1 });
  await text.press("Shift+Enter");
  await expect(cell("item-18", "name")).toHaveClass(/omgr-found-now/);
  await bar.getByRole("button", { name: "바꾸기 펼치기" }).click();
  await bar.getByRole("textbox", { name: "바꿀 내용" }).fill("노트");
  await bar.getByRole("button", { name: "바꾸기", exact: true }).click();
  await expect(bar.locator(".omgr-find-count")).toHaveText("4곳 중 3번째");
  expect((await changes()).map(({ key, values }) => [key, values.name])).toEqual([["item-18", "가상 노트"]]);
  await bar.getByRole("button", { name: "모두 바꾸기" }).click();
  await expect(dialog).toContainText("4칸을 바꿉니다.");
  await expect(dialog.locator("tbody tr").first()).toContainText("가상 공책가상 노트");
  await dialog.getByRole("button", { name: "4칸 바꾸기" }).click();
  await expect(note).toContainText("바꾸기: 4칸을 바꿨습니다.");
  await expect(bar.locator(".omgr-find-count")).toHaveText("없음");
  expect((await changes()).length).toBe(5);
  await expect(text).toBeFocused();
  await text.press("Escape");
  await expect(bar).toBeHidden();
  await page.evaluate(() => window.grid.undo());
  expect((await changes()).length).toBe(1);
  expect(await page.evaluate(() => window.grid.getState().search)).toBe("");
});

test("틀린 정규식은 자리를 알리고 고른 셀에서만 찾는다", async ({ page, server, traffic }) => {
  const { cell, grid, pick } = await open(page, server);
  await pick(cell(first, "code"), cell(third, "name"));
  await page.keyboard.press(`${mod}+f`);
  const bar = grid.element.locator(".omgr-find");
  const text = bar.getByRole("textbox", { name: "찾을 내용" });
  await expect(bar.getByRole("combobox")).toHaveValue("selection");
  await expect(bar.getByRole("combobox")).toContainText("고른 6칸");
  await bar.getByRole("button", { name: "정규식" }).click();
  await text.fill("(공");
  await expect(bar.getByRole("alert")).toHaveText("정규식이 올바르지 않습니다. 1번째 글자를 확인해 주세요.");
  await text.fill("^A-00\\d$");
  await expect(bar.locator(".omgr-find-count")).toHaveText("3곳 중 1번째");
  await bar.getByRole("combobox").selectOption("page");
  await expect(bar.locator(".omgr-find-count")).toContainText("9곳");
  await bar.getByRole("combobox").selectOption("all");
  await bar.getByRole("button", { name: "정규식" }).click();
  await text.fill("a-01");
  await expect(bar.locator(".omgr-find-count")).toContainText("10곳");
  await bar.getByRole("button", { name: "대소문자 구분" }).click();
  await expect(bar.locator(".omgr-find-count")).toHaveText("없음");
});

test("서버 처리 표는 서버가 전체에서 찾고 다른 쪽으로 옮겨 준다", async ({ page, server, demo, traffic }) => {
  await page.goto(`${server}/editing.html?user=kim&when=manual`);
  const grid = new Grid(page, page.locator("#orders omgr-grid"));
  await grid.settle();
  const asked = [];
  page.on("request", (request) => { if (request.url().endsWith("/orders/find")) asked.push(request.postDataJSON()); });
  await page.evaluate(() => window.grid.openFind({ text: "가상 여행기" }));
  const bar = grid.element.locator(".omgr-find");
  await expect(bar.locator(".omgr-find-count")).toContainText("27곳");
  await expect(bar.getByRole("button", { name: "정규식" })).toHaveCount(0);
  expect(asked[0]).toMatchObject({ find: { text: "가상 여행기", caseSensitive: false, whole: false, regex: false }, limit: 1000, query: { search: "" } });
  const text = bar.getByRole("textbox", { name: "찾을 내용" });
  for (let count = 0; count < 3; count += 1) await text.press("Enter");
  await expect(grid.element.locator("td.omgr-found-now")).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => window.grid.getState().page)).toBeGreaterThan(1);
  // 다른 쪽의 셀까지 한 번에 바꾸고 저장한다.
  await bar.getByRole("button", { name: "바꾸기 펼치기" }).click();
  await bar.getByRole("textbox", { name: "바꿀 내용" }).fill("가상 안내서");
  await bar.getByRole("button", { name: "모두 바꾸기" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "27칸 바꾸기" }).click();
  expect((await page.evaluate(() => window.grid.getChanges())).length).toBe(27);
  await expect(bar.locator(".omgr-find-count")).toHaveText("없음");
  await page.evaluate(() => window.grid.saveChanges());
  expect(await page.evaluate(() => window.grid.getChanges())).toEqual([]);
  await page.evaluate(() => window.grid.undo());
  expect((await page.evaluate(() => window.grid.getChanges())).length).toBe(27);
});

test("글자 칸과 읽기 전용 표에서는 표의 단축키가 끼어들지 않는다", async ({ page, server, traffic }) => {
  const { cell, grid, texts } = await open(page, server);
  await grid.element.getByRole("button", { name: "행 추가" }).click();
  await cell(first, "name").click();
  const search = grid.element.locator(".omgr-search-input");
  await search.fill("가나");
  await search.press("Backspace");
  await expect(search).toHaveValue("가");
  await search.press(`${mod}+z`);
  await expect(grid.element.locator("tr.omgr-new-row")).toHaveCount(1);
  const made = await make(page, server, () => ({
    rows: [{ id: "1", a: "가" }], columns: [{ key: "a", title: "a", editable: true }], editing: true, interaction: "readonly", find: { replace: false },
  }), ["a"]);
  await made.cell("1", "a").click();
  await page.keyboard.press("Delete");
  await made.paste("나");
  expect(await made.texts(["1"], "a")).toEqual(["가"]);
  await page.keyboard.press(`${mod}+f`);
  await expect(made.grid.element.locator(".omgr-find")).toBeVisible();
  await expect(made.grid.element.getByRole("button", { name: "바꾸기 펼치기" })).toBeHidden();
  expect(texts).toBeTruthy();
});

test("다른 곳에서 복사한 같은 글자에는 원래 값을 쓰지 않고 빈 칸도 붙여 지운다", async ({ page, server, context, traffic }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server });
  const { cell, paste, changes } = await make(page, server, () => ({
    rows: [{ id: "1", a: 1.23456, b: null }, { id: "2", a: 2, b: 3 }],
    columns: ["a", "b"].map((key) => ({ key, title: key, type: "number", format: { maximumFractionDigits: 1 }, editable: true })),
    editing: { when: "manual" },
  }), ["a", "b"]);
  await cell("1", "a").click();
  await page.keyboard.press(`${mod}+c`);
  await cell("2", "b").click();
  await paste("1.2");
  expect((await changes())[0].values).toEqual({ b: 1.2 });
  // 메뉴로 붙여도 원래 값이다.
  // 표의 가운데에 뜬 알림이 글꼴에 따라 이 셀의 가운데까지 덮는다. 닿지 않는 오른쪽 위를 누른다.
  const { width } = await cell("2", "b").boundingBox();
  await cell("2", "b").click({ button: "right", position: { x: width - 20, y: 6 } });
  await page.getByRole("menuitem", { name: "붙여넣기" }).click();
  await expect.poll(async () => (await changes())[0].values).toEqual({ b: 1.23456 });
  await cell("1", "b").click();
  await page.keyboard.press(`${mod}+c`);
  await cell("2", "a").click();
  await page.keyboard.press(`${mod}+v`);
  await expect.poll(async () => (await changes())[0].values).toEqual({ a: null, b: 1.23456 });
});

test("후보를 기다리는 사이 정렬이 바뀌어도 처음 고른 행에 붙인다", async ({ page, server, traffic }) => {
  const { cell, paste, changes } = await make(page, server, () => ({
    rows: [{ id: "1", a: "x", b: 2 }, { id: "2", a: "x", b: 1 }],
    columns: [{ key: "a", title: "a", editable: true, editor: "autocomplete", searchOptions: async (word) => { await new Promise((resolve) => { window.release = resolve; }); return [{ value: word, label: word }]; } }, { key: "b", title: "b", type: "number" }],
    editing: { when: "manual" },
  }), ["a", "b"]);
  await cell("1", "a").click();
  await paste("새 값");
  await page.waitForFunction(() => window.release);
  await page.evaluate(() => window.grid.setSort("b", "asc"));
  await expect(page.locator("tbody tr[data-key]").first()).toHaveAttribute("data-key", "2");
  await page.evaluate(() => window.release());
  await expect.poll(async () => (await changes()).map(({ key, values }) => [key, values.a])).toEqual([["1", "새 값"]]);
});

test("확인하는 사이 다른 사람이 바꾼 셀은 덮지 않는다", async ({ page, server, traffic }) => {
  const { cell, paste, dialog, texts, note } = await open(page, server);
  await cell(first, "name").click();
  await paste("하나\t점검\n둘\t없는 상태");
  await page.evaluate((key) => window.grid.applyChanges([{ type: "update", key, values: { name: "남이 고침" } }]), first);
  await dialog.getByRole("button", { name: "3칸 바꾸기" }).click();
  await expect(note).toContainText("그 뒤에 값이 바뀐 1칸은 그대로 두었습니다.");
  expect(await texts([first, second], "name")).toEqual(["남이 고침", "둘"]);
});

test("앱의 답을 기다리는 사이 실행 취소를 거듭 눌러도 한 작업만 되돌린다", async ({ page, server, traffic }) => {
  const { cell, paste, texts, history } = await open(page, server);
  await cell(first, "name").click();
  await paste("하나");
  await cell(second, "name").click();
  await paste("둘");
  await page.evaluate(() => { window.grid.on("beforeBatch", () => new Promise((resolve) => { window.release = () => resolve(true); })); });
  await page.keyboard.press(`${mod}+z`);
  await page.keyboard.press(`${mod}+z`);
  expect(await texts([first, second], "name")).toEqual(["하나", "둘"]);
  await page.evaluate(() => window.release());
  await expect(cell(second, "name")).toHaveText("가상 공책");
  expect(await texts([first], "name")).toEqual(["하나"]);
  expect(await history()).toEqual({ undo: "paste", redo: "paste" });
});

test("저장하는 중에 새 행의 추가를 되돌리면 저장이 끝난 뒤 지운다. 남이 고친 새 행은 두고 다듬은 값은 되돌린다", async ({ page, server, traffic }) => {
  const { cell, grid } = await make(page, server, () => ({
    rows: [{ id: "1", a: "가" }], columns: [{ key: "a", title: "a", editable: true }],
    editing: {
      when: "manual", rows: { add: true, remove: true },
      save: async ({ changes }) => {
        window.log.push(changes.map(({ kind, values }) => [kind, values.a ?? null]));
        if (window.wait) await new Promise((resolve) => { window.release = resolve; });
        return { results: changes.map(({ key, kind, values }) => ({ key, status: "saved", ...(kind === "deleted" ? {} : { row: { a: values.a.trim() } }), ...(kind === "new" ? { newKey: `n${window.log.length}` } : {}) })) };
      },
    },
  }), ["a"]);
  const log = () => page.evaluate(() => window.log);
  const names = () => grid.element.locator("tbody tr[data-key] > td:nth-child(2)").allTextContents();
  await page.evaluate(() => { window.wait = true; window.grid.addRows([{ a: "하나" }]); window.grid.saveChanges(); });
  await page.waitForFunction(() => window.release);
  expect(await page.evaluate(() => window.grid.undo())).toBe(false);
  await page.evaluate(() => { window.wait = false; window.release(); });
  await expect.poll(() => page.evaluate(() => window.grid.getChanges().map(({ key, kind }) => [key, kind]))).toEqual([["n1", "deleted"]]);
  await page.evaluate(() => window.grid.saveChanges());
  await expect.poll(names).toEqual(["가"]);
  // 서버가 다듬은 값을 남이 고친 것으로 보지 않는다.
  await page.evaluate(() => { window.grid.setCells([{ key: "1", column: "a", value: " 나 " }]); return window.grid.saveChanges(); });
  await expect(cell("1", "a")).toHaveText("나");
  expect(await page.evaluate(() => window.grid.undo())).toBe(true);
  await expect(cell("1", "a")).toHaveText("가");
  await page.evaluate(async () => { await window.grid.saveChanges(); window.grid.addRows([{ a: "둘" }], { place: "last" }); await window.grid.saveChanges(); await window.grid.refresh(); });
  await expect.poll(names).toEqual(["가", "둘"]);
  const key = await grid.element.locator("tbody tr[data-key]").nth(1).getAttribute("data-key");
  await page.evaluate((key) => window.grid.applyChanges([{ type: "update", key, values: { a: "남이 고침" } }]), key);
  expect(await page.evaluate(() => window.grid.undo())).toBe(false);
  await expect(grid.element.locator(".omgr-notice")).toContainText("그 뒤에 값이 바뀐 새 행 1개는 지우지 않았습니다.");
  expect(await names()).toEqual(["가", "남이 고침"]);
  expect((await log()).length).toBe(5);
});

test("없앤 새 행을 되살리면 함께 있던 새 행들 사이의 자리로 돌아간다. 고정한 행의 옆에도 추가한다", async ({ page, server, traffic }) => {
  const { grid } = await make(page, server, () => ({
    rows: ["1", "2", "3"].map((id) => ({ id, a: id })), columns: [{ key: "a", title: "a", editable: true }],
    editing: { when: "manual", rows: { add: true, remove: true } }, pinnedRows: { bottom: ["3"] },
  }), ["a"]);
  const names = () => grid.element.locator("tbody tr[data-key] > td:nth-child(2)").allTextContents();
  await page.evaluate(() => {
    const near = { key: "1", side: "below" };
    [window.x] = window.grid.addRows([{ a: "x" }], { near });
    window.grid.addRows([{ a: "y" }], { near });
  });
  await expect.poll(names).toEqual(["1", "y", "x", "2", "3"]);
  await page.evaluate(() => { window.grid.deleteRows([window.x]); window.grid.undo(); });
  await expect.poll(names).toEqual(["1", "y", "x", "2", "3"]);
  await page.evaluate(() => window.grid.addRows([{ a: "z" }], { near: { key: "3", side: "above" } }));
  await expect.poll(names).toEqual(["1", "y", "x", "2", "z", "3"]);
});

test("떨어진 셀의 작업을 되돌리면 바뀐 셀만 고른다. 채우다가 자료가 바뀌면 채우지 않는다", async ({ page, server, traffic }) => {
  const { cell, paste, fill, changes } = await open(page, server);
  await cell(first, "turn").click();
  await cell(third, "turn").click({ modifiers: [mod] });
  await paste("화");
  await page.keyboard.press(`${mod}+z`);
  await expect(page.locator(".omgr-cell-selected")).toHaveCount(2);
  await cell(first, "price").click();
  await fill(cell(first, "price"), cell(third, "price"), { drop: false });
  await expect(cell(third, "price")).toHaveAttribute("data-fill", "₩500");
  await page.evaluate(() => window.grid.setPage(2));
  await expect(cell("item-21", "name")).toBeVisible();
  await page.mouse.up();
  await expect(page.locator(".omgr-filling")).toHaveCount(0);
  expect(await changes()).toEqual([]);
});

test("채우는 방식을 바꾸다 그만두면 앞의 값으로 돌아가고 다른 작업 뒤에는 단추가 사라진다", async ({ page, server, traffic }) => {
  const { cell, pick, fill, texts, dialog, grid } = await make(page, server, () => ({
    rows: [1, 2, null, null].map((a, at) => ({ id: String(at + 1), a, b: "" })),
    columns: [{ key: "a", title: "a", type: "number", editable: true, rules: { unique: true } }, { key: "b", title: "b", editable: true }],
    editing: { when: "manual" },
  }), ["a", "b"]);
  const keys = ["1", "2", "3", "4"];
  const choice = grid.element.getByRole("button", { name: "채우는 방식" });
  await pick(cell("1", "a"), cell("2", "a"));
  await fill(cell("2", "a"), cell("4", "a"));
  expect(await texts(keys, "a")).toEqual(["1", "2", "3", "4"]);
  await choice.click();
  await page.getByRole("menuitemcheckbox", { name: "같은 값" }).click();
  await dialog.getByRole("button", { name: "취소" }).click();
  await expect(cell("4", "a")).toHaveText("4");
  expect(await texts(keys, "a")).toEqual(["1", "2", "3", "4"]);
  await pick(cell("1", "a"), cell("2", "a"));
  await page.evaluate(() => window.grid.undo());
  await pick(cell("1", "a"), cell("2", "a"));
  await fill(cell("2", "a"), cell("4", "a"));
  await expect(choice).toBeVisible();
  await page.evaluate(() => window.grid.setCells([{ key: "1", column: "b", value: "다른 일" }]));
  await expect(choice).toBeHidden();
});

test("찾는 글자를 바꾼 직후에는 앞서 찾은 셀을 바꾸지 않고 다른 글자 칸의 찾기 키는 브라우저에 맡긴다", async ({ page, server, traffic }) => {
  const { cell, grid, changes } = await open(page, server);
  const bar = grid.element.locator(".omgr-find");
  await page.evaluate(() => window.grid.openFind({ text: "공책", replace: true }));
  await expect(bar.locator(".omgr-find-count")).toContainText("5곳");
  await bar.getByRole("textbox", { name: "바꿀 내용" }).fill("노트");
  await page.evaluate(() => {
    const text = document.querySelector(".omgr-find-text");
    text.value = "볼펜";
    text.dispatchEvent(new InputEvent("input", { bubbles: true }));
    [...document.querySelectorAll(".omgr-find button")].find(({ textContent }) => textContent === "바꾸기").click();
  });
  await expect(cell(first, "name")).toHaveClass(/omgr-found-now/);
  expect(await changes()).toEqual([]);
  // 조합하는 동안에는 셀로 옮기지 않는다.
  await page.evaluate(() => {
    const text = document.querySelector(".omgr-find-text");
    text.focus();
    text.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    text.value = "지우개";
    text.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
  });
  await expect(bar.locator(".omgr-find-count")).toHaveText("5곳");
  await expect(page.locator(".omgr-found-now")).toHaveCount(0);
  await page.evaluate(() => document.querySelector(".omgr-find-text").dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
  await expect(cell(third, "name")).toHaveClass(/omgr-found-now/);
  await page.evaluate(() => window.grid.closeFind());
  const search = grid.element.locator(".omgr-search-input");
  await search.focus();
  await page.keyboard.press(`${mod}+f`);
  await expect(bar).toBeHidden();
  await expect(search).toBeFocused();
});

test("붙여넣기를 꺼도 복사는 되고 고칠 수 없는 열의 값을 옆 열로 밀지 않는다", async ({ page, server, context, traffic }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server });
  const options = `() => ({
    rows: [{ id: "1", a: "a1", b: "b1", c: "c1" }, { id: "2", a: "a2", b: "b2", c: "c2" }],
    columns: ["a", "b", "c"].map((key) => ({ key, title: key, editable: key !== "b", editor: "textarea" })), editing: { when: "manual", paste: PASTE },
  })`;
  const on = await make(page, server, options.replace("PASTE", "true"));
  await on.cell("1", "a").click();
  await on.paste('가\t나\t"다\n라"\r\n\t마\t바');
  await expect(on.dialog.locator("tbody tr")).toHaveCount(2);
  await on.dialog.getByRole("button", { name: "4칸 바꾸기" }).click();
  expect((await on.changes()).map(({ key, values }) => [key, values])).toEqual([["1", { a: "가", c: "다\n라" }], ["2", { a: null, c: "바" }]]);
  const off = await make(page, server, options.replace("PASTE", "false"));
  await off.cell("1", "a").click();
  await off.paste("가");
  expect(await off.changes()).toEqual([]);
  await page.keyboard.press(`${mod}+c`);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("a1");
});

test("여섯 칸을 바꾸고 정렬한 뒤에도 한 번에 같은 행으로 되돌리고 다시 한다", async ({ page, server, traffic }) => {
  const { cell, paste, texts, grid } = await open(page, server);
  const keys = [first, second, third];
  await cell(first, "counted").click();
  await paste("30\t100\n20\t200\n10\t300");
  await page.evaluate(() => window.grid.setSort("booked", "desc"));
  await expect(grid.element.locator("tbody tr[data-key]").first()).toHaveAttribute("data-key", "item-40");
  expect(await page.evaluate(() => window.grid.undo())).toBe(true);
  await page.evaluate(() => window.grid.setSort("booked", "asc"));
  await expect(grid.element.locator("tbody tr[data-key]").first()).toHaveAttribute("data-key", first);
  expect([await texts(keys, "counted"), await texts(keys, "price")]).toEqual([["", "", ""], ["₩500", "₩750", "₩1,000"]]);
  expect(await page.evaluate(() => window.grid.redo())).toBe(true);
  expect([await texts(keys, "counted"), await texts(keys, "price")]).toEqual([["30", "20", "10"], ["₩100", "₩200", "₩300"]]);
});

test("여러 행을 추가하고 세 행을 지운 뒤 한 행을 되살리면 두 행만 지운다", async ({ page, server, traffic }) => {
  const { changes } = await open(page, server);
  const made = await page.evaluate(() => {
    const { grid } = window;
    const near = (side) => ({ near: { key: "item-05", side } });
    const keys = [...grid.addRows([{}], near("above")), ...grid.addRows([{}, {}], near("below")), ...grid.addRows([{}], { place: "last" }), ...grid.duplicateRows(["item-06"])];
    grid.deleteRows(["item-01", "item-02", "item-03"]);
    grid.restoreRows(["item-02"]);
    return keys;
  });
  expect(new Set(made).size).toBe(5);
  const list = await changes();
  expect(list.filter(({ kind }) => kind === "new")).toHaveLength(5);
  expect(list.filter(({ kind }) => kind === "deleted").map(({ key }) => key)).toEqual(["item-01", "item-03"]);
});

test("새 행 하나만 실패해도 다시 저장할 때 겹치지 않고 권한이 없으면 저장한 값을 되돌리지 않는다", async ({ page, server, traffic }) => {
  const { cell, grid, changes, history } = await make(page, server, () => ({
    rows: [{ id: "1", a: "가" }], columns: [{ key: "a", title: "a", editable: () => !window.shut }],
    editing: {
      when: "manual", rows: { add: true, remove: true },
      save: async ({ changes }) => {
        window.log.push(changes.map(({ values }) => values.a));
        return { results: changes.map(({ key, kind, values }) => (values.a === "둘" && window.log.length === 1 ? { key, status: "failed", errors: [{ message: "다시" }] } : { key, status: "saved", ...(kind === "new" ? { newKey: `n-${values.a}` } : {}) })) };
      },
    },
  }), ["a"]);
  await page.evaluate(async () => {
    window.grid.addRows([{ a: "하나" }, { a: "둘" }, { a: "셋" }]);
    await window.grid.saveChanges();
  });
  expect((await changes()).map(({ values }) => values.a)).toEqual(["둘"]);
  await page.evaluate(async () => { await window.grid.saveChanges(); await window.grid.refresh(); });
  expect(await page.evaluate(() => window.log)).toEqual([["하나", "둘", "셋"], ["둘"]]);
  await expect.poll(async () => (await grid.element.locator("tbody tr[data-key] > td:nth-child(2)").allTextContents()).toSorted()).toEqual(["가", "둘", "셋", "하나"]);
  await page.evaluate(async () => { window.grid.setCells([{ key: "1", column: "a", value: "나" }]); await window.grid.saveChanges(); window.shut = true; });
  expect(await page.evaluate(() => window.grid.undo())).toBe(false);
  await expect(cell("1", "a")).toHaveText("나");
  expect(await changes()).toEqual([]);
  expect((await history()).undo).toBe("addRows");
});

test("모두 바꾸기는 바꿀 수 있는 칸과 뺄 칸을 나눠 보이고 허용된 칸만 바꾼다", async ({ page, server, traffic }) => {
  const { grid, dialog, changes } = await make(page, server, () => ({
    rows: Array.from({ length: 8 }, (_, at) => ({ id: String(at + 1), a: `같은 말 ${at + 1}` })),
    columns: [{ key: "a", title: "a", editable: ({ id }) => !["3", "5"].includes(id) }], editing: { when: "manual" }, find: true,
  }), ["a"]);
  await page.evaluate(() => window.grid.openFind({ text: "같은", replace: true }));
  const bar = grid.element.locator(".omgr-find");
  await expect(bar.locator(".omgr-find-count")).toHaveText("8곳 중 1번째");
  await bar.getByRole("textbox", { name: "바꿀 내용" }).fill("다른");
  for (let count = 0; count < 2; count += 1) await bar.getByRole("button", { name: "다음" }).click();
  await bar.getByRole("button", { name: "바꾸기", exact: true }).click();
  await expect(bar.getByRole("alert")).toContainText("고칠 수 없는 칸입니다.");
  expect(await changes()).toEqual([]);
  await bar.getByRole("button", { name: "모두 바꾸기" }).click();
  await expect(dialog).toContainText("6칸은 바꿀 수 있고 2칸은 바꿀 수 없습니다.");
  await dialog.getByRole("button", { name: "6칸 바꾸기" }).click();
  expect((await changes()).map(({ key }) => key)).toEqual(["1", "2", "4", "6", "7", "8"]);
  await expect(bar.locator(".omgr-find-count")).toContainText("2곳");
});

test("편집 단축키는 초점이 있는 표에만 걸리고 행은 지우지 않는다", async ({ page, server, traffic }) => {
  await page.goto(`${server}/sheet.html`);
  await page.waitForFunction(() => window.grid);
  await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const box = document.createElement("div");
    box.id = "other";
    document.querySelector("#sheet").after(box);
    window.other = await createGrid(box, { rowKey: "id", rows: [{ id: "1", a: "그대로" }], columns: [{ key: "a", title: "a", editable: true }], editing: { when: "manual" } });
  });
  const grid = new Grid(page, page.locator("#sheet omgr-grid"));
  const { cell, paste, changes } = tools(page, grid, COLUMNS);
  await cell(first, "price").click();
  await page.keyboard.press("Delete");
  expect((await changes()).map(({ kind, values }) => [kind, values])).toEqual([["changed", { price: null }]]);
  await page.keyboard.press(`${mod}+z`);
  await page.locator("h1").click();
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Delete");
  await paste("밖");
  expect(await changes()).toEqual([]);
  await page.locator("#other td").nth(1).click();
  await page.keyboard.press("Backspace");
  expect(await changes()).toEqual([]);
  expect((await page.evaluate(() => window.other.getChanges())).length).toBe(1);
});

test("서버 표에서 저장하고 다른 쪽으로 넘어간 뒤에도 되돌리고, 조건에서 빠진 행은 모두 바꾸기에 넣지 않는다", async ({ page, server, demo, traffic }) => {
  await page.goto(`${server}/editing.html?user=kim&when=manual`);
  const grid = new Grid(page, page.locator("#orders omgr-grid"));
  await grid.settle();
  const save = () => page.evaluate(() => window.grid.saveChanges());
  await page.evaluate(() => window.grid.setCells([{ key: "ord-0001", column: "item", value: "고친 품목" }]));
  await save();
  await page.evaluate(() => window.grid.setPage(3));
  await expect(grid.element.locator('tr[data-key="ord-0001"]')).toHaveCount(0);
  await grid.settle();
  expect(await page.evaluate(() => window.grid.undo())).toBe(true);
  expect((await page.evaluate(() => window.grid.getChanges())).map(({ key, values }) => [key, values])).toEqual([["ord-0001", { item: "가상 시집" }]]);
  await save();
  await page.evaluate(() => window.grid.setPage(1));
  await expect(grid.element.locator('tr[data-key="ord-0001"]')).toContainText("가상 시집");
  // 고친 행이 빠지는 조건으로 바꾼다.
  await page.evaluate(() => { window.grid.setCells([{ key: "ord-0001", column: "memo", value: "찾을 말" }]); window.grid.setSearch("0002"); });
  await expect(grid.element.locator('tr[data-key="ord-0001"]')).toHaveCount(0);
  await grid.settle();
  await page.evaluate(() => window.grid.openFind({ text: "찾을 말" }));
  await expect(grid.element.locator(".omgr-find-count")).toHaveText("없음");
});

test("확인하는 처리기가 바로 답해도 그사이 바뀐 셀은 덮지 않는다. 채우는 방식을 바꿔도 남이 고친 셀은 둔다", async ({ page, server, traffic }) => {
  const { cell, pick, paste, fill, texts, grid } = await make(page, server, () => ({
    rows: [1, 2, null, null].map((a, at) => ({ id: String(at + 1), a, b: "" })),
    columns: [{ key: "a", title: "a", type: "number", editable: true }, { key: "b", title: "b", editable: true }], editing: { when: "manual" },
  }), ["a", "b"]);
  const keys = ["1", "2", "3", "4"];
  await page.evaluate(() => { window.off = window.grid.on("beforeBatch", () => { window.grid.applyChanges([{ type: "update", key: "1", values: { b: "남" } }]); return true; }); });
  await cell("1", "b").click();
  await paste("가\n나");
  await expect(cell("2", "b")).toHaveText("나");
  expect(await texts(keys, "b")).toEqual(["남", "나", "", ""]);
  await page.evaluate(() => window.off());
  await pick(cell("1", "a"), cell("2", "a"));
  await fill(cell("2", "a"), cell("4", "a"));
  await page.evaluate(() => window.grid.saveChanges());
  await page.evaluate(() => window.grid.applyChanges([{ type: "update", key: "4", values: { a: 99 } }]));
  await expect(cell("4", "a")).toHaveText("99");
  await grid.element.getByRole("button", { name: "채우는 방식" }).click();
  await page.getByRole("menuitemcheckbox", { name: "같은 값" }).click();
  await expect(cell("3", "a")).toHaveText("1");
  expect(await texts(keys, "a")).toEqual(["1", "2", "1", "99"]);
});

test("끝을 넘은 줄에도 기본값과 필수 규칙을 적용하고 서버가 정한 값이 바뀐 새 행은 지우지 않는다", async ({ page, server, traffic }) => {
  const { cell, paste, dialog, grid, changes } = await make(page, server, () => ({
    rows: [{ id: "1", a: "가", b: "", state: "접수" }],
    columns: [{ key: "a", title: "a", editable: true, rules: { required: true } }, { key: "b", title: "b", editable: true }, { key: "state", title: "상태" }],
    editing: {
      when: "manual", rows: { add: true, remove: true },
      save: async ({ changes }) => ({ results: changes.map(({ key, kind, values }) => ({ key, status: "saved", ...(kind === "new" ? { newKey: `n-${values.a}`, row: { ...values, state: "접수" } } : {}) })) }),
    },
  }), ["a", "b", "state"]);
  await cell("1", "b").click();
  await paste("하나\n둘");
  await expect(dialog).toContainText("그 가운데 1행은 추가한 뒤에 값을 고쳐야 저장됩니다.");
  await dialog.getByLabel("넘은 줄 1개를 새 행으로 추가").check();
  await dialog.getByRole("button", { name: "1칸 바꾸고 1행 추가" }).click();
  await page.evaluate(() => window.grid.saveChanges());
  expect((await changes()).map(({ kind, errors }) => [kind, errors.length])).toEqual([["new", 1]]);
  await page.evaluate(async () => {
    const [{ key }] = window.grid.getChanges();
    window.grid.setCells([{ key, column: "a", value: "나" }]);
    await window.grid.saveChanges();
  });
  await expect(grid.element.locator('tr[data-key="n-나"]')).toBeVisible();
  await page.evaluate(() => window.grid.applyChanges([{ type: "update", key: "n-나", values: { state: "완료" } }]));
  expect(await page.evaluate(() => window.grid.undo())).toBe(true);
  expect(await page.evaluate(() => window.grid.undo())).toBe(true);
  expect((await changes()).some(({ kind }) => kind === "deleted")).toBe(false);
});

test("브라우저가 자료를 다 가진 긴 목록에서는 아직 그리지 않은 행에도 붙인다", async ({ page, server, traffic }) => {
  const { cell, paste, dialog, changes } = await make(page, server, () => ({
    rows: Array.from({ length: 5000 }, (_, at) => ({ id: String(at + 1), a: "" })), columns: [{ key: "a", title: "a", editable: true }],
    paging: "all", height: 400, editing: { when: "manual" },
  }), ["a"]);
  await cell("1", "a").click();
  await paste(Array.from({ length: 1500 }, (_, at) => `값 ${at + 1}`).join("\n"));
  await expect(dialog).toHaveCount(0);
  const list = await changes();
  expect([list.length, list.find(({ key }) => key === "1500").values.a]).toEqual([1500, "값 1500"]);
});

test("채울 값 가운데 규칙에 어긋나는 것이 있으면 정할 때까지 하나도 바꾸지 않는다", async ({ page, server, traffic }) => {
  const { cell, pick, fill, texts, dialog, changes } = await make(page, server, () => ({
    rows: [1, 2, null, null].map((a, at) => ({ id: String(at + 1), a })),
    columns: [{ key: "a", title: "a", type: "number", editable: true, rules: { max: 3 } }], editing: { when: "manual" },
  }), ["a"]);
  const keys = ["1", "2", "3", "4"];
  await pick(cell("1", "a"), cell("2", "a"));
  await fill(cell("2", "a"), cell("4", "a"));
  await expect(dialog).toContainText("1칸은 바꿀 수 있고 1칸은 바꿀 수 없습니다.");
  expect(await texts(keys, "a")).toEqual(["1", "2", "", ""]);
  await dialog.getByRole("button", { name: "취소" }).click();
  expect(await texts(keys, "a")).toEqual(["1", "2", "", ""]);
  expect(await changes()).toEqual([]);
});

test("고른 셀의 통계는 화면의 값으로 세고 집계 행은 저장한 값임을 적는다", async ({ page, server, traffic }) => {
  const { grid, cell, pick, fill } = await make(page, server, () => ({
    rows: [500, 750, 1000, 1250, 1500].map((a, at) => ({ id: String(at + 1), name: `가상 ${at}`, a })), columns: [{ key: "name", title: "이름" }, { key: "a", title: "a", type: "number", editable: true }],
    aggregates: { columns: { a: ["sum"] }, scopes: ["result"] }, editing: { when: "manual" }, layout: { preset: "list", areas: { status: true } },
  }), ["name", "a"]);
  const total = grid.element.locator("tr").filter({ hasText: "검색 결과" });
  await expect(total).toContainText("5000");
  await expect(total).not.toContainText("저장하지 않은");
  await cell("1", "a").click();
  await fill(cell("1", "a"), cell("5", "a"));
  await page.evaluate(() => window.grid.setCells([2, 3, 4, 5].map((key) => ({ key: String(key), column: "a", value: 500 }))));
  await pick(cell("1", "a"), cell("5", "a"));
  await expect(grid.element.locator("[data-item='stats']")).toHaveText("합계 2500 · 평균 500 · 최댓값 500 · 최솟값 500");
  await expect(total).toContainText("5000");
  await expect(total).toContainText("저장하지 않은 변경은 넣지 않았습니다");
  await page.evaluate(() => window.grid.saveChanges());
  await expect(total).toContainText("2500");
  await expect(total).not.toContainText("저장하지 않은");
});

test("한 열의 마지막 빈칸까지 복사해 붙이면 그 자리도 비운다", async ({ page, server, traffic }) => {
  const { cell, pick, paste, texts } = await make(page, server, () => ({
    rows: [["가", "x"], ["", "y"]].map(([a, b], at) => ({ id: String(at + 1), a, b })), columns: ["a", "b"].map((key) => ({ key, title: key, editable: true })), editing: { when: "manual" },
  }), ["a", "b"]);
  await pick(cell("1", "a"), cell("2", "a"));
  const text = await page.evaluate(() => {
    const data = new DataTransfer();
    document.activeElement.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }));
    return data.getData("text/plain");
  });
  await cell("1", "b").click();
  await paste(text);
  expect(await texts(["1", "2"], "b")).toEqual(["가", ""]);
});
