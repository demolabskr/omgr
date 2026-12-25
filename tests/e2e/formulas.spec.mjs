import { readFileSync } from "node:fs";
import { expect, Grid, readSheet, test } from "./fixtures.mjs";

const mod = process.platform === "darwin" ? "Meta" : "Control";
const QUOTE = ["name", "quantity", "price", "discount", "amount", "extra"];

function tools(page, grid, columns) {
  const cell = (key, column) => grid.element.locator(`tr[data-key="${key}"] > td`).nth(columns.indexOf(column) + 1);
  const input = grid.element.locator(".omgr-editor-input");
  return {
    grid, cell, input,
    bar: grid.element.locator(".omgr-formula-text"), place: grid.element.locator(".omgr-formula-place"), status: grid.element.locator(".omgr-formula-status"),
    drop: grid.element.locator(".omgr-formula-drop"),
    texts: (keys, column) => Promise.all(keys.map((key) => cell(key, column).textContent())),
    changes: () => page.evaluate(() => window.grid.getChanges()),
    /** 셀을 고르고 글자를 쳐서 넣는다. */
    write: async (key, column, text) => {
      await cell(key, column).click();
      await page.keyboard.type(text);
      await page.keyboard.press("Enter");
      await expect(input).toHaveCount(0);
    },
    paste: (text) => page.evaluate((given) => {
      const data = new DataTransfer();
      data.setData("text/plain", given);
      document.activeElement.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    }, text),
    copy: () => page.evaluate(() => {
      const data = new DataTransfer();
      document.activeElement.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }));
      return { text: data.getData("text/plain"), html: data.getData("text/html") };
    }),
    fill: async (from, to) => {
      const [start, end] = [await from.boundingBox(), await to.boundingBox()];
      await page.mouse.move(start.x + start.width - 3, start.y + start.height - 3);
      await page.mouse.down();
      await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 4 });
      await page.mouse.up();
    },
  };
}

async function open(page, server) {
  await page.goto(`${server}/formulas.html`);
  const grid = new Grid(page, page.locator("#quote omgr-grid"));
  await grid.settle();
  return tools(page, grid, QUOTE);
}

/** `make`는 페이지 안에서 옵션을 돌려준다. 저장 요청은 `window.saves`에 모인다. */
async function make(page, server, source, columns = ["a", "b", "c"]) {
  await page.goto(`${server}/formulas.html`);
  await page.waitForFunction(() => window.grid && window.remote);
  await page.evaluate(async (text) => {
    const { createGrid } = await import("omgr");
    window.grid.destroy();
    window.remote.destroy();
    Object.assign(window, { saves: [], events: [], errors: [] });
    const number = (key, more = {}) => ({ key, title: key.toUpperCase(), type: "number", editable: true, width: 120, ...more });
    const options = new Function("number", `return (${text})(number)`)(number);
    window.grid = await createGrid(document.querySelector("#quote"), { rowKey: "id", pageSize: 20, ...options });
    window.grid.on("calculate", (event) => window.events.push(event));
    window.grid.on("error", (event) => window.errors.push(event.code));
  }, String(source));
  const grid = new Grid(page, page.locator("#quote omgr-grid"));
  await grid.settle();
  return tools(page, grid, columns);
}

test("값을 고치면 이어진 셀만 다시 계산하고 되돌리면 결과도 돌아온다", async ({ page, server, traffic }) => {
  const { cell, write, texts, changes } = await make(page, server, (number) => ({
    rows: [{ id: "x", a: 3, b: 2000 }, { id: "y", a: 1, b: 700 }],
    columns: [number("a"), number("b"), number("c", { editable: false, formula: "=[A]*[B]" }), number("d", { formulas: true })],
    editing: { when: "manual" },
  }), ["a", "b", "c", "d"]);
  expect(await texts(["x", "y"], "c")).toEqual(["6000", "700"]);
  await write("x", "d", "=C1+500");
  await expect(cell("x", "d")).toHaveText("6500");
  await write("x", "a", "4");
  expect([await cell("x", "c").textContent(), await cell("x", "d").textContent(), await cell("y", "c").textContent()]).toEqual(["8000", "8500", "700"]);
  await page.keyboard.press(`${mod}+z`);
  expect(await texts(["x"], "d")).toEqual(["6500"]);
  await expect(cell("x", "c")).toHaveText("6000");
  // 정렬하고 열을 옮겨도 같은 행을 가리킨다.
  await page.evaluate(() => window.grid.setSort("a", "asc"));
  await expect(page.locator("#quote tbody tr").first()).toHaveAttribute("data-key", "y");
  await expect(cell("x", "d")).toHaveText("6500");
  expect(await page.evaluate(() => window.grid.getFormula("x", "d"))).toBe("=C2+500");
  expect((await changes())[0].values.formulas.d.refs).toEqual([{ row: "x", column: "c" }]);
});

test("셀 안에서 추천, 인수 안내와 참조 색을 보고 잘못된 괄호의 자리를 알려 준다", async ({ page, server, traffic }) => {
  const { cell, input, drop, bar, place } = await open(page, server);
  await cell("q-04", "extra").click();
  await expect(place).toHaveText("F4 · 메모 계산");
  await page.keyboard.type("=su");
  await expect(drop.getByRole("option")).toHaveText([/^SUM/, /^SUMIF/]);
  await page.keyboard.press("Tab");
  await expect(input).toHaveValue("=SUM(");
  await expect(drop.locator(".omgr-formula-help strong")).toHaveText("숫자…");
  await expect(drop.locator(".omgr-formula-help")).toContainText("모두 더하기. 예: =SUM(A1:A5)");
  await page.keyboard.type("B1:B3,3");
  await expect(bar).toHaveValue("=SUM(B1:B3,3");
  await expect(page.locator("#quote td[data-ref]")).toHaveCount(3);
  await page.keyboard.press("Enter");
  // 닫지 않은 괄호는 닫지 않고 자리를 고른다.
  await expect(page.locator(".omgr-editor-problem")).toHaveText("괄호를 닫아 주세요.");
  await expect(input).toBeFocused();
  await page.keyboard.type(")");
  await expect(drop.locator(".omgr-formula-result")).toHaveText("결과: 54");
  await page.keyboard.press("Escape");
  await expect(cell("q-04", "extra")).toHaveText("");
  await expect(page.locator("#quote td[data-ref]")).toHaveCount(0);
});

test("수식 입력줄에서 고쳐도 셀과 같은 식을 함께 고친다", async ({ page, server, traffic }) => {
  const { cell, input, bar, status } = await open(page, server);
  await cell("q-02", "extra").click();
  await expect(bar).toHaveValue("=E2/0");
  await expect(status).toContainText("#DIV/0! 0으로 나눴습니다. 나누는 셀이 비었거나 0인지");
  await bar.click();
  await expect(input).toHaveValue("=E2/0");
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("2");
  await expect(input).toHaveValue("=E2/2");
  await expect(bar).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(cell("q-02", "extra")).toHaveText("6,056.5");
  await expect(cell("q-03", "extra")).toBeFocused();
});

test("식을 적는 중에 셀을 누르거나 끌면 참조를 넣고 F4로 고정한다", async ({ page, server, traffic }) => {
  const { cell, input } = await open(page, server);
  await cell("q-05", "extra").click();
  await page.keyboard.type("=SUM(");
  const [from, to] = [await cell("q-01", "quantity").boundingBox(), await cell("q-03", "price").boundingBox()];
  await page.mouse.move(from.x + 10, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(to.x + 10, to.y + 10, { steps: 4 });
  await page.mouse.up();
  await expect(input).toHaveValue("=SUM(B1:C3");
  await expect(input).toBeFocused();
  await page.keyboard.press("F4");
  await expect(input).toHaveValue("=SUM($B$1:$C$3");
  // 이어서 누르면 앞의 참조를 바꾼다.
  await cell("q-02", "quantity").click();
  await expect(input).toHaveValue("=SUM(B2");
  await page.keyboard.type(")+");
  await page.keyboard.press("ArrowUp");
  await expect(input).toHaveValue("=SUM(B2)+F4");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(input).toHaveValue("=SUM(B2)+E4:F4");
  await page.keyboard.press("Escape");
});

test("식을 채우고 복사하면 자리에 맞춰 옮겨 적는다", async ({ page, server, traffic }) => {
  const { cell, write, fill, copy, texts } = await make(page, server, (number) => ({
    rows: Array.from({ length: 6 }, (_, at) => ({ id: `r${at + 1}`, a: at + 1, b: 10 * (at + 1) })),
    columns: [number("a"), number("b"), number("c", { formulas: true }), number("d", { formulas: true })],
    editing: { when: "manual" },
  }), ["a", "b", "c", "d"]);
  await write("r2", "c", "=A1+$A$1+A$1+$A1");
  await cell("r2", "c").click();
  await copy();
  await cell("r3", "d").click();
  await cell("r3", "d").click({ button: "right" });
  await page.getByRole("menuitem", { name: "수식 붙여넣기" }).click();
  expect(await page.evaluate(() => window.grid.getFormula("r3", "d"))).toBe("=B2+$A$1+B$1+$A2");
  await write("r1", "c", "=A1*B1");
  await cell("r1", "c").click();
  await fill(cell("r1", "c"), cell("r4", "c"));
  expect(await texts(["r1", "r2", "r3", "r4"], "c")).toEqual(["10", "40", "90", "160"]);
  await page.keyboard.press(`${mod}+z`);
  expect(await texts(["r1", "r3"], "c")).toEqual(["10", ""]);
  // 보통 붙여넣기는 값을 넣는다.
  await cell("r1", "c").click();
  await copy();
  await page.evaluate(() => window.grid.setFormula("r5", "c", "=SUM(A:A)"));
  await expect(cell("r5", "c")).toHaveText("21");
});

test("순환 참조와 오류를 구분하고 볼 수 없는 값은 식으로도 보이지 않는다", async ({ page, server, traffic }) => {
  const { cell, write } = await make(page, server, (number) => ({
    rows: [{ id: "x", a: 1, b: 0 }, { id: "y", a: 5, b: 5 }],
    columns: [number("a"), number("b"), number("c", { formulas: true }), number("d", { formulas: true })],
    formulas: { functions: ["SUM"], errors: { "#STOCK!": { title: "재고가 없습니다", help: "입고를 확인하세요" } } },
    editing: { when: "manual" },
  }), ["a", "b", "c", "d"]);
  await write("x", "c", "=D1");
  await write("x", "d", "=C1");
  await write("y", "c", "=A1/B1");
  await write("y", "d", "=A2*2");
  await expect(cell("x", "c")).toHaveText("#CIRC!");
  await expect(cell("y", "c")).toHaveText("#DIV/0!");
  await expect(cell("y", "c")).toHaveAttribute("title", /0으로 나눴습니다/);
  await expect(cell("y", "d")).toHaveText("10");
  await cell("x", "c").click();
  await page.keyboard.type("=IF(1,2,3)");
  await page.keyboard.press("Enter");
  await expect(page.locator(".omgr-editor-problem")).toHaveText("IF 함수는 쓸 수 없습니다.");
  await page.keyboard.press("Escape");
});

test("가린 열을 가리키면 결과도 보이지 않는다", async ({ page, server, traffic }) => {
  const { cell } = await make(page, server, (number) => ({
    columns: [number("a"), number("b", { editable: false }), number("c", { formulas: true })],
    async loadPage() {
      return { rows: [{ id: "x", a: 1, b: null, c: 9, formulas: { c: { text: "=B1*2" } } }], total: 1, page: 1, pageSize: 20, resultId: "one", masked: ["b"] };
    },
    editing: { when: "manual", async save() { return { results: [] }; } },
  }));
  await expect(cell("x", "c")).toHaveText("#PERMISSION!");
});

test("붙여넣은 수식 모양의 글자는 계산하지 않고 복사하면 결과를 준다", async ({ page, server, traffic }) => {
  const { cell, paste, copy, write } = await make(page, server, (number) => ({
    rows: [{ id: "x", a: 1, b: 2, t: null }],
    columns: [number("a"), number("b", { formulas: true }), { key: "t", title: "글", editable: true, formulas: true, width: 160 }],
    editing: { when: "manual" },
  }), ["a", "b", "t"]);
  await cell("x", "t").click();
  await paste("=1+1");
  await expect(cell("x", "t")).toHaveText("=1+1");
  expect(await page.evaluate(() => window.grid.getFormula("x", "t"))).toBeNull();
  // 직접 적는 글자는 작은따옴표로 구분한다.
  await write("x", "t", "'=뜻");
  await expect(cell("x", "t")).toHaveText("=뜻");
  await write("x", "b", "=A1+4");
  await cell("x", "b").click();
  const { text, html } = await copy();
  expect(text).toBe("5");
  expect(html).not.toContain("A1");
});

test("직접 계산하는 표는 바뀐 값을 알리고 F9에서 계산한다", async ({ page, server, traffic }) => {
  const { cell, write, status } = await make(page, server, (number) => ({
    rows: [{ id: "x", a: 1, b: 2 }],
    columns: [number("a"), number("b", { formulas: true }), number("c", { editable: false, formula: "=[A]*10" })],
    formulas: { mode: "manual" }, editing: { when: "manual" },
  }));
  await write("x", "a", "3");
  await expect(cell("x", "c")).toHaveText("10");
  await expect(cell("x", "c")).toHaveAttribute("data-formula", "late");
  // 새로 적은 식은 바로 계산한다.
  await write("x", "b", "=A1+1");
  await expect(cell("x", "b")).toHaveText("4");
  await cell("x", "c").click();
  await expect(status).toHaveText("값이 바뀌어 다시 계산해야 합니다.");
  await page.keyboard.press("F9");
  await expect(cell("x", "c")).toHaveText("30");
  await expect(cell("x", "c")).toHaveAttribute("data-formula", "column");
  // 저장해도 미룬 계산은 그대로 미룬다.
  await write("x", "a", "7");
  await page.keyboard.press(`${mod}+s`);
  await expect(page.locator("#quote .omgr-edit-bar")).toBeHidden();
  await expect(cell("x", "c")).toHaveText("30");
  expect(await page.evaluate(() => window.grid.recalculate())).toBeGreaterThan(0);
  await expect(cell("x", "c")).toHaveText("70");
  await expect(cell("x", "b")).toHaveText("8");
});

test("결과만 볼 수 있으면 원문이 어디에도 나오지 않고 고칠 수 없다", async ({ page, server, traffic }) => {
  const { cell, bar, copy } = await open(page, server);
  await page.locator("#hidden").check();
  await expect(cell("q-01", "extra")).toHaveText("38,713");
  await cell("q-01", "extra").click();
  await expect(bar).toHaveValue("식을 볼 권한이 없습니다");
  await expect(bar).toHaveJSProperty("readOnly", true);
  await page.keyboard.press("F2");
  await expect(page.locator(".omgr-editor")).toHaveCount(0);
  await page.keyboard.press("Delete");
  await expect(cell("q-01", "extra")).toHaveText("38,713");
  expect(JSON.stringify(await copy())).not.toContain("SUM");
  expect(await page.evaluate(() => [window.grid.getFormula("q-01", "extra"), window.grid.setFormula("q-01", "extra", "=1")])).toEqual([null, false]);
  expect(await page.locator("#quote omgr-grid").evaluate((element) => element.outerHTML.includes("SUM("))).toBe(false);
});

test("행을 끼우면 범위가 넓어지고 저장된 식도 옮겨 적는다", async ({ page, server, traffic }) => {
  const { cell, write } = await make(page, server, (number) => ({
    rows: [...Array.from({ length: 10 }, (_, at) => ({ id: `r${at + 1}`, a: 1, b: null })), { id: "end", a: 0, b: null, formulas: { b: { text: "=SUM(A1:A10)" } } }],
    columns: [number("a"), number("b", { formulas: true })],
    editing: { when: "manual", rows: { add: true, remove: true } },
  }), ["a", "b"]);
  await expect(cell("end", "b")).toHaveText("10");
  await cell("r5", "a").click();
  await page.evaluate(() => window.grid.addRows([{ a: 5 }], { near: { key: "r5", side: "below" } }));
  await expect(cell("end", "b")).toHaveText("15");
  await page.keyboard.press(`${mod}+s`);
  await expect(page.locator("#quote .omgr-edit-bar")).toBeHidden();
  await expect(cell("end", "b")).toHaveText("15");
  expect(await page.evaluate(() => window.grid.getFormula("end", "b"))).toBe("=SUM(A1:A11)");
  expect((await page.evaluate(() => window.events)).flatMap(({ formulas }) => formulas).map(({ text }) => text)).toEqual(["=SUM(A1:A11)"]);
  await page.evaluate(() => { window.grid.deleteRows(["r1"]); return window.grid.saveChanges(); });
  await expect(cell("end", "b")).toHaveText("14");
  await write("r2", "a", "3");
  await expect(cell("end", "b")).toHaveText("16");
});

for (const store of ["both", "source", "result"]) {
  test(`저장 방식 ${store}`, async ({ page, server, traffic }) => {
    const { cell, write } = await make(page, server, `(number) => ({
      columns: [number("a"), number("b", { formulas: true }), number("c", { editable: false, formula: "=[A]+[B]" })],
      formulas: { store: "${store}", extras: ["refs", "error", "version"] },
      async loadPage() { return { rows: [{ id: "x", a: 2, b: 1, c: 3 }], total: 1, page: 1, pageSize: 20, resultId: "one" }; },
      editing: { when: "manual", async save(batch) {
        window.saves.push(batch);
        if (window.saves.length === 1) throw new TypeError("network");
        return { results: batch.changes.map(({ key }) => ({ key, status: "saved" })) };
      } },
    })`);
    await write("x", "b", "=A1*5");
    await expect(cell("x", "c")).toHaveText("12");
    await page.evaluate(() => window.grid.saveChanges());
    await page.evaluate(() => window.grid.saveChanges());
    const [first, again] = await page.evaluate(() => window.saves);
    // 답을 잃은 저장은 처음과 똑같이 보낸다.
    expect(again).toEqual(first);
    const { values } = first.changes[0];
    const written = { formulas: { b: { text: "=A1*5", refs: [{ row: "x", column: "a" }], version: 1 } } };
    expect(values).toEqual({ ...(store === "result" ? {} : written), ...(store === "source" ? {} : { b: 10, c: 12 }) });
    await expect(page.locator("#quote .omgr-edit-bar")).toBeHidden();
    expect(await cell("x", "b").textContent()).toBe("10");
    expect(await page.evaluate(() => window.grid.getFormula("x", "b"))).toBe(store === "result" ? null : "=A1*5");
  });
}

test("답을 잃은 저장은 표를 옮겨 붙인 뒤에도 처음 보낸 그대로 다시 보낸다", async ({ page, server, traffic }) => {
  const { cell, write } = await make(page, server, `(number) => ({
    columns: [number("a"), number("b", { formulas: true }), number("c", { editable: false, formula: "=[A]+[B]" })],
    formulas: { extras: ["refs", "error", "version", "calculatedAt"] },
    async loadPage() { return { rows: [{ id: "x", a: 2, b: 1, c: 3 }, { id: "y", a: 5, b: 1, c: 6 }], total: 2, page: 1, pageSize: 20, resultId: "one" }; },
    editing: { when: "manual", async save(batch) {
      window.saves.push(structuredClone(batch));
      // 처음에는 한 행의 답만 주고, 다음에는 끊긴다.
      if (window.saves.length === 1) return { results: [{ key: "x", status: "saved" }] };
      if (window.saves.length === 2) throw new TypeError("network");
      return { results: batch.changes.map(({ key }) => ({ key, status: "saved" })) };
    } },
  })`);
  await write("x", "b", "=A1*5");
  await write("y", "b", "=A2*5");
  await expect(cell("y", "c")).toHaveText("30");
  await page.evaluate(() => window.grid.saveChanges());
  const move = () => page.evaluate(async () => {
    const home = window.grid.parentElement;
    window.grid.remove();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    home.append(window.grid);
  });
  await move();
  await page.evaluate(() => window.grid.saveChanges());
  await move();
  await page.evaluate(() => window.grid.saveChanges());
  await expect.poll(() => page.evaluate(() => window.grid.getChanges().length)).toBe(0);
  const saves = await page.evaluate(() => window.saves);
  expect(saves.length).toBeGreaterThanOrEqual(3);
  expect(saves[0].changes.map(({ values }) => typeof values.formulas.b.calculatedAt)).toEqual(["string", "string"]);
  for (const again of saves.slice(1, 3)) expect(again).toEqual(saves[0]);
});

test("한도를 넘긴 식은 구분해 알리고 결과를 저장하지 않는다", async ({ page, server, traffic }) => {
  const { cell, write, input } = await make(page, server, (number) => ({
    columns: [number("a"), number("b", { formulas: true })],
    formulas: { limits: { cells: 3, length: 20 } },
    async loadPage() { return { rows: ["x", "y", "z", "w"].map((id) => ({ id, a: 1, b: null })), total: 4, page: 1, pageSize: 20, resultId: "one" }; },
    editing: { when: "manual", async save(batch) {
      window.saves.push(batch);
      return { results: batch.changes.map(({ key }) => ({ key, status: "saved" })) };
    } },
  }), ["a", "b"]);
  await write("x", "b", "=SUM(A1:A4)");
  await expect(cell("x", "b")).toHaveText("#LIMIT!");
  await write("y", "b", "=SUM(A1:A3)");
  await expect(cell("y", "b")).toHaveText("3");
  await page.evaluate(() => window.grid.saveChanges());
  const [{ changes }] = await page.evaluate(() => window.saves);
  expect(changes.map(({ key, values }) => [key, "b" in values])).toEqual([["x", false], ["y", true]]);
  await cell("z", "b").click();
  await page.keyboard.type("=1+1+1+1+1+1+1+1+1+1+1");
  await page.keyboard.press("Enter");
  await expect(page.locator(".omgr-editor-problem")).toContainText("20자까지");
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
});

test("내보낸 파일에는 계산 결과만 있고 표의 식은 그대로다", async ({ page, server, traffic }) => {
  const { cell } = await make(page, server, (number) => ({
    rows: [{ id: "x", a: 2, b: null, formulas: { b: { text: "=A1*5" } } }, { id: "y", a: 3, b: null, formulas: { b: { text: "=SUM(A1:A2)" } } }],
    columns: [number("a"), number("b", { formulas: true }), number("c", { editable: false, formula: "=[A]+[B]" })],
    editing: { when: "manual" }, exporting: true,
  }));
  await expect(cell("x", "c")).toHaveText("12");
  await page.locator("#quote").getByRole("button", { name: "파일로 내보내기" }).click();
  await page.getByRole("radio", { name: "XLSX" }).check();
  const [file] = await Promise.all([page.waitForEvent("download"), page.locator("#quote .omgr-export .omgr-primary").click()]);
  const [, ...body] = await readSheet(file);
  expect(body.map((row) => row.map(({ value }) => value))).toEqual([[2, 10, 12], [3, 5, 8]]);
  expect(body.flat().some(({ formula }) => formula)).toBe(false);
  expect(await page.evaluate(() => window.grid.getFormula("x", "b"))).toBe("=A1*5");
});

test("새 행도 바로 계산하고 복제하면 자기 행을 가리키는 식이 된다", async ({ page, server, traffic }) => {
  const { cell, write } = await make(page, server, (number) => ({
    rows: [{ id: "x", a: 2, b: 5, c: null }, { id: "y", a: 1, b: 1, c: null }],
    columns: [number("a"), number("b"), number("c", { formulas: true }), number("d", { editable: false, formula: "=[A]+[B]" })],
    editing: { when: "manual", rows: { add: true } },
  }), ["a", "b", "c", "d"]);
  await write("x", "c", "=A1*B1");
  const [made] = await page.evaluate(() => window.grid.duplicateRows(["x"]));
  await expect(cell(made, "c")).toHaveText("10");
  await expect(cell(made, "d")).toHaveText("7");
  await write(made, "a", "3");
  await expect(cell(made, "c")).toHaveText("15");
  await expect(cell(made, "d")).toHaveText("8");
  await page.evaluate(() => window.grid.saveChanges());
  await expect(page.locator("#quote .omgr-edit-bar")).toBeHidden();
  const key = await page.evaluate(() => [...document.querySelectorAll("#quote tbody tr")].map((row) => row.dataset.key).find((item) => !["x", "y"].includes(item)));
  await expect(cell(key, "c")).toHaveText("15");
  await write(key, "b", "7");
  await expect(cell(key, "c")).toHaveText("21");
});

test("식을 지우거나 취소하면 저장된 값으로 돌아가고 변경 목록에 식을 보인다", async ({ page, server, traffic }) => {
  const { cell, write, changes } = await open(page, server);
  await cell("q-01", "extra").click();
  await page.keyboard.press("Delete");
  await expect(cell("q-01", "extra")).toHaveText("");
  expect((await changes())[0].values).toEqual({ extra: null, formulas: {} });
  await page.keyboard.press(`${mod}+z`);
  await expect(cell("q-01", "extra")).toHaveText("38,713");
  expect(await changes()).toEqual([]);
  await write("q-01", "extra", "=E1");
  await page.getByRole("button", { name: "변경 보기" }).click();
  const row = page.getByRole("dialog").getByRole("row", { name: /메모 계산/ });
  await expect(row.getByRole("cell")).toHaveText(["=SUM(E1:E3)", "=E1"]);
  await page.keyboard.press("Escape");
  // 결과와 같은 값을 적어도 식은 지워진다.
  await write("q-01", "extra", "5000");
  expect(await page.evaluate(() => window.grid.getFormula("q-01", "extra"))).toBeNull();
  await cell("q-01", "extra").click({ button: "right" });
  await page.getByRole("menuitem", { name: "이 셀의 수정 취소" }).click();
  expect(await page.evaluate(() => window.grid.getFormula("q-01", "extra"))).toBe("=SUM(E1:E3)");
  expect(await changes()).toEqual([]);
});

test("다른 사람이 같은 행의 다른 식을 바꾸면 합치고 같은 식이면 충돌로 둔다", async ({ page, server, traffic }) => {
  const { cell, write, changes } = await make(page, server, (number) => ({
    rows: [{ id: "x", a: 2, b: null, c: null, formulas: { b: { text: "=A1" } } }],
    columns: [number("a"), number("b", { formulas: true }), number("c", { formulas: true })],
    editing: { when: "manual" },
  }));
  await write("x", "c", "=A1*3");
  await page.evaluate(() => window.grid.applyChanges([{ type: "update", key: "x", values: { formulas: { b: { text: "=A1*2" } } } }]));
  await expect(cell("x", "b")).toHaveText("4");
  await expect(cell("x", "c")).toHaveText("6");
  expect((await changes())[0].state).toBe("idle");
  await page.evaluate(() => window.grid.applyChanges([{ type: "update", key: "x", values: { a: 5, formulas: { b: { text: "=A1*2" }, c: { text: "=A1*9" } } } }]));
  await expect.poll(async () => (await changes())[0].state).toBe("conflict");
  await expect(cell("x", "b")).toHaveText("10");
  await page.locator("#quote").getByRole("button", { name: "충돌 확인" }).click();
  await expect(page.getByRole("dialog").getByRole("row", { name: /^C/ }).getByRole("cell")).toContainText(["식 없음", "=A1*9", "=A1*3"]);
  await page.getByRole("dialog").getByRole("button", { name: "지금 값 쓰기" }).click();
  await expect(cell("x", "c")).toHaveText("45");
});

test("서버 처리 표는 받은 행만으로 셀 수 없는 식에 서버의 결과를 보인다", async ({ page, server, traffic }) => {
  await open(page, server);
  const grid = new Grid(page, page.locator("#remote omgr-grid"));
  const cell = (key, at) => grid.element.locator(`tr[data-key="${key}"] > td`).nth(at + 1);
  const before = await cell("r-001", 4).textContent();
  expect(before).toMatch(/%$/);
  await cell("r-001", 1).click();
  await page.keyboard.type("100");
  await page.keyboard.press("Enter");
  await expect(cell("r-001", 3)).toHaveText("₩100,000");
  await expect.poll(() => page.evaluate(() => window.requests.length)).toBe(1);
  await expect(cell("r-001", 4)).not.toHaveText(before);
  expect(await page.evaluate(() => window.requests[0].changes[0].values)).toEqual({ quantity: 100, amount: 100000 });
});

test("수식을 쓰지 않는 표는 엔진을 내려받지 않고, 내려받지 못하면 다시 시도할 수 있다", async ({ page, server, traffic }) => {
  const asked = [];
  page.on("request", (request) => { if (request.url().includes("omgr_formula")) asked.push(request.url()); });
  await page.goto(`${server}/sheet.html`);
  await new Grid(page, page.locator("#sheet omgr-grid")).settle();
  expect(asked).toEqual([]);
  await page.route("**/omgr_formula_web_bg.wasm", (route) => route.abort());
  await page.goto(`${server}/formulas.html`);
  const alert = page.locator("#quote").getByRole("button", { name: "다시 시도" });
  await expect(alert).toBeVisible();
  await page.unroute("**/omgr_formula_web_bg.wasm");
  await alert.click();
  await expect(page.locator('#quote tr[data-key="q-01"] > td').nth(6)).toHaveText("38,713");
});

test("네이티브 엔진과 같은 예시를 웹에서 계산하면 결과가 같다", async ({ page, server, traffic }) => {
  const examples = readFileSync(new URL("../../crates/omgr-formula/tests/examples.tsv", import.meta.url), "utf8").trim().split("\n").map((line) => line.split("\t"));
  expect(examples.length).toBeGreaterThan(20);
  const { cell } = await make(page, server, (number) => ({
    rows: [{ id: "x", a: 2, b: 3, c: null, d: null }, { id: "y", a: 3, b: 20, c: "글자", d: null }, { id: "z", a: 5, b: 30, c: null, d: null }],
    columns: [number("a"), number("b"), { key: "c", title: "C", editable: true }, number("d", { formulas: true, format: { maximumFractionDigits: 20, useGrouping: false } })],
    editing: { when: "manual" },
  }), ["a", "b", "c", "d"]);
  const found = [];
  for (const [text] of examples) {
    expect(await page.evaluate((formula) => window.grid.setFormula("x", "d", formula), text)).toBe(true);
    const shown = await cell("x", "d").textContent();
    found.push([text, shown.startsWith("#") ? shown : Number(shown)]);
  }
  expect(found).toEqual(examples.map(([text, expected]) => [text, expected.startsWith("#") ? expected : Number(expected)]));
});

test("뒤쪽 쪽부터 열어도 주소는 화면의 행 번호를 따르고, 받지 않은 행은 이어 받으면 계산한다", async ({ page, server, traffic }) => {
  // `held`면 놓아줄 때까지 다음 쪽을 주지 않는다.
  const source = (more, held = false) => `(number) => ({
    columns: [number("a"), number("b", { formulas: true }), number("c", { editable: false, formula: "=A1*10" }), number("d", { editable: false, formula: "=$A$22" })],
    async loadPage({ page, pageSize }) {
      while (${held} && page > 1 && !window.released) await new Promise((done) => setTimeout(done, 10));
      const rows = Array.from({ length: 60 }, (_, at) => ({ id: "r" + (at + 1), a: at + 1, b: null, formulas: at === 20 ? { b: { text: "=A23+1" } } : at === 21 ? { b: { text: "=A45" } } : null }));
      return { rows: rows.slice((page - 1) * pageSize, page * pageSize), total: 60, page, pageSize, resultId: "one" };
    },
    editing: { when: "manual", save: async () => ({ results: [] }) }, ${more}
  })`;
  const columns = ["a", "b", "c", "d"];
  let { cell } = await make(page, server, source("initialState: { version: 2, search: \"\", filters: {}, sort: [], page: 2, pageSize: 20, selection: { all: false, keys: [] } }"), columns);
  expect([await cell("r21", "b").textContent(), await cell("r21", "c").textContent(), await cell("r21", "d").textContent()]).toEqual(["24", "210", "22"]);
  await expect(cell("r22", "b")).toHaveText("#N/A");
  expect(await page.evaluate(() => [window.grid.getFormula("r21", "b"), window.grid.getFormula("r23", "c")])).toEqual(["=A23+1", "=A23*10"]);
  ({ cell } = await make(page, server, source('paging: "infinite", height: 400', true), columns));
  await expect(cell("r1", "d")).toHaveText("#N/A");
  await page.evaluate(() => { window.released = true; });
  await page.locator("#quote .omgr-scroll").evaluate(async (element) => {
    for (let at = 0; at < 30; at += 1) { element.scrollTop += 120; await new Promise((done) => setTimeout(done, 30)); }
    element.scrollTop = 0;
  });
  await expect(cell("r1", "d")).toHaveText("22");
});

test("식을 고치는 중에 권한을 잃으면 편집기가 멈추지 않고 닫힌다", async ({ page, server, traffic }) => {
  const { cell } = await make(page, server, (number) => ({
    columns: [number("a"), number("b", { formulas: true })],
    async loadPage() {
      if (window.lost) throw Object.assign(new Error("denied"), { code: "ACCESS_DENIED" });
      return { rows: [{ id: "x", a: 1, b: null }], total: 1, page: 1, pageSize: 20, resultId: "one" };
    },
    editing: { when: "manual", save: async () => ({ results: [] }) },
  }), ["a", "b"]);
  await cell("x", "b").click();
  await page.keyboard.type("=A1+");
  await page.evaluate(() => { window.lost = true; window.grid.refresh(); });
  await page.keyboard.type("1");
  await expect(page.locator("#quote omgr-grid")).toHaveAttribute("data-status", "denied");
  await expect(page.locator(".omgr-formula-drop")).toHaveCount(0);
  await expect(page.locator(".omgr-formula-bar")).toBeHidden();
});

test("멀리 스크롤해 앞의 구간을 치워도 앞 행의 주소는 그대로다", async ({ page, server, traffic }) => {
  const { cell } = await make(page, server, (number) => ({
    columns: [number("a"), number("b", { formulas: true })], paging: "infinite", height: 400,
    async loadPage({ page, pageSize }) {
      const rows = Array.from({ length: pageSize }, (_, at) => (page - 1) * pageSize + at + 1).map((at) => ({ id: "r" + at, a: at, b: null, formulas: at === 1190 ? { b: { text: "=A5+A1190" } } : null }));
      return { rows, total: 1200, page, pageSize, resultId: "one" };
    },
    editing: { when: "manual", save: async () => ({ results: [] }) },
  }), ["a", "b"]);
  for (let at = 20; at <= 1200; at += 20) {
    await page.evaluate((row) => window.grid.scrollToRow(row), at);
    await expect(cell(`r${Math.min(at, 1200)}`, "a")).toHaveText(String(at));
  }
  await expect(cell("r1190", "b")).toHaveText("1195");
  expect(await page.evaluate(() => { window.grid.setFormula("r1191", "b", "=A6*2"); return window.grid.getFormula("r1190", "b"); })).toBe("=A5+A1190");
  await expect(cell("r1191", "b")).toHaveText("12");
});

test("오류 열 가지와 개발자의 오류는 두 언어에서 코드가 같고 문구만 다르다", async ({ page, server, traffic }) => {
  const seen = {};
  for (const locale of ["ko", "en"]) {
    const { FORMULA_MESSAGES } = await import("../../crates/omgr-web/js/messages-formulas.js");
    const words = Object.entries(FORMULA_MESSAGES[locale]).filter(([key]) => key.startsWith("formulaError."));
    seen[locale] = new Map(words);
    expect(new Set(seen[locale].values()).size).toBe(11);
    const { cell, write } = await make(page, server, `(number) => ({
      locale: "${locale}", rows: [{ id: "x", a: 1, b: 0 }],
      columns: [number("a"), number("b"), number("c", { formulas: true })],
      editing: { when: "manual" },
    })`);
    for (const [code, name] of [["#DIV/0!", "divide"], ["#VALUE!", "value"], ["#CIRC!", "circular"]]) {
      await write("x", "c", { divide: "=A1/B1", value: '="글"+1', circular: "=C1" }[name]);
      await expect(cell("x", "c")).toHaveText(code);
      expect(await cell("x", "c").getAttribute("title")).toContain(seen[locale].get(`formulaError.${name}`));
    }
  }
  expect([...seen.ko.keys()].sort()).toEqual([...seen.en.keys()].sort());
  for (const [key, text] of seen.ko) expect(seen.en.get(key)).not.toBe(text);
});

test("개발자가 정한 오류는 정한 문구를 보인다", async ({ page, server, traffic }) => {
  const { cell } = await make(page, server, (number) => ({
    rows: [{ id: "x", a: "#STOCK!" }], columns: [number("a"), number("b", { editable: false, formula: "=A1+1" })],
    formulas: { errors: { "#STOCK!": { title: "재고가 없습니다", help: "입고를 확인하세요" } } },
  }), ["a", "b"]);
  await expect(cell("x", "b")).toHaveText("#STOCK!");
  await expect(cell("x", "b")).toHaveAttribute("title", "재고가 없습니다. 입고를 확인하세요");
});

test("수동 계산의 낡은 결과는 표 밖으로 내보내기 전에 계산한다", async ({ page, server, traffic }) => {
  const { grid, cell, write, copy } = await make(page, server, (number) => ({
    rows: [{ id: "x", a: 10, b: 500 }], columns: [number("a"), number("b"), number("c", { editable: false, formula: "=[A]*[B]" })],
    formulas: { mode: "manual" }, editing: { when: "cell" }, exporting: { formats: ["csv"] },
  }));
  const bar = grid.element.locator(".omgr-late-bar");
  await expect(bar).toBeHidden();
  await write("x", "a", "5");
  await expect.poll(() => page.evaluate(() => window.grid.getChanges().length)).toBe(0);
  await expect(bar).toContainText("다시 계산할 셀 1개");
  await expect(cell("x", "c")).toHaveText("5000");
  await cell("x", "c").click();
  expect((await copy()).text).toBe("2500");
  await expect(bar).toBeHidden();
  await expect(grid.element).toContainText("값을 가져가기 전에 셀 1개를 다시 계산했습니다.");
  await expect(cell("x", "c")).toHaveText("2500");

  await write("x", "a", "4");
  await expect(bar).toBeVisible();
  await page.evaluate(() => window.grid.openExport());
  await grid.stage("choosing");
  const [download] = await Promise.all([page.waitForEvent("download"), grid.panel.getByRole("button", { name: "파일 만들기" }).click()]);
  expect(readFileSync(await download.path(), "utf8")).toContain("4,500,2000");
  await expect(bar).toBeHidden();

  // 단추로 바로 계산할 수도 있고, 줄이 사라져도 초점은 표에 남는다.
  await write("x", "a", "3");
  await bar.getByRole("button", { name: "다시 계산" }).click();
  await expect(cell("x", "c")).toHaveText("1500");
  await expect(bar).toBeHidden();
  expect(await page.evaluate(() => window.grid.contains(document.activeElement))).toBe(true);
});

test("수동 계산에서 빼고 저장한 결과는 F9로 계산한 뒤 서버에 보낸다", async ({ page, server, traffic }) => {
  const source = (when) => `(number) => ({
    columns: [number("a"), number("b"), number("c", { editable: false, required: true, formula: "=[A]*[B]" })],
    formulas: { mode: "manual" },
    async loadPage() {
      window.stored ??= { id: "x", a: 10, b: 500, c: 5000 };
      return { rows: [{ ...window.stored }], total: 1, page: 1, pageSize: 20, resultId: String(Math.random()) };
    },
    editing: { when: "${when}", async save(batch) {
      window.saves.push(batch);
      for (const { values } of batch.changes) Object.assign(window.stored, values);
      return { results: batch.changes.map(({ key }) => ({ key, status: "saved" })) };
    } },
  })`;
  const sent = () => page.evaluate(() => window.saves.map(({ changes }) => changes.map(({ values, before }) => ({ values, before }))));
  const stored = () => page.evaluate(() => window.stored.c);

  // 바로 저장하는 표는 계산하면 이어서 보낸다.
  let { cell, write } = await make(page, server, source("cell"));
  await write("x", "a", "5");
  await expect.poll(sent).toEqual([[{ values: { a: 5 }, before: { a: 10 } }]]);
  await cell("x", "c").click();
  await page.keyboard.press("F9");
  await expect(cell("x", "c")).toHaveText("2500");
  await expect.poll(stored).toBe(2500);
  expect((await sent()).slice(1)).toEqual([[{ values: { c: 2500 }, before: { c: 5000 } }]]);
  await expect.poll(() => page.evaluate(() => window.grid.getChanges().length)).toBe(0);
  // 보낸 뒤에는 다시 계산해도 보낼 것이 없다.
  await page.keyboard.press("F9");
  // 계산하기 전에 새로 받으면 받은 행을 모두 계산하므로 그때 보낸다.
  await write("x", "a", "4");
  await expect.poll(async () => (await sent()).length).toBe(3);
  await page.evaluate(() => window.grid.refresh());
  await expect(cell("x", "c")).toHaveText("2000");
  await expect.poll(stored).toBe(2000);
  expect(await sent()).toHaveLength(4);

  // 모아서 저장하는 표는 저장하지 않은 변경으로 보이고, 다시 조회해도 남는다.
  ({ cell, write } = await make(page, server, source("manual")));
  await write("x", "a", "5");
  expect(await page.evaluate(() => window.grid.saveChanges())).toBe(true);
  await page.evaluate(() => window.grid.recalculate());
  await expect(cell("x", "c")).toHaveAttribute("data-edit", "idle");
  await page.evaluate(() => window.grid.refresh());
  await expect(cell("x", "c")).toHaveAttribute("data-edit", "idle");
  expect(await page.evaluate(() => window.grid.getChanges())).toMatchObject([{ key: "x", values: { c: 2500 }, before: { c: 5000 } }]);
  // 그 뒤에 고쳐 낡은 결과는 빼고, 계산하면 지금 결과를 보낸다.
  await write("x", "a", "3");
  await expect(cell("x", "c")).toHaveAttribute("data-formula", "late");
  await page.evaluate(() => window.grid.saveChanges());
  expect((await sent()).at(-1)).toEqual([{ values: { a: 3 }, before: { a: 5 } }]);
  await page.evaluate(() => window.grid.recalculate());
  await expect(cell("x", "c")).toHaveText("1500");
  await write("x", "a", "2");
  await page.evaluate(() => window.grid.recalculate());
  await expect(cell("x", "c")).toHaveText("1000");
  expect(await page.evaluate(() => window.grid.saveChanges())).toBe(true);
  expect((await sent()).at(-1)).toEqual([{ values: { a: 2, c: 1000 }, before: { a: 3, c: 5000 } }]);
  await expect(cell("x", "c")).toHaveText("1000");
  await page.evaluate(() => window.grid.recalculate());
  expect(await page.evaluate(() => window.grid.getChanges().length)).toBe(0);
});

test("수동 계산에서 새로 적은 식은 앞의 식까지 지금 값으로 계산한다", async ({ page, server, traffic }) => {
  const { cell, write } = await make(page, server, (number) => ({
    rows: [{ id: "x", a: 1 }], columns: [number("a"), number("b", { formulas: true }), number("c", { editable: false, formula: "=[A]*10" })],
    formulas: { mode: "manual" }, editing: { when: "manual" },
  }));
  await write("x", "a", "3");
  await expect(cell("x", "c")).toHaveText("10");
  await write("x", "b", "=C1+1");
  await expect(cell("x", "b")).toHaveText("31");
});
