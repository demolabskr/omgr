import { expect, Grid, test } from "./fixtures.mjs";

/** 두 표를 만드는 빈 화면. `source`는 페이지 안에서 `(createGrid, boxes)`로 부른다. */
async function make(page, server, source, given = null) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([text, given]) => {
    const omgr = await import("omgr");
    document.body.innerHTML = '<main id="one"></main><main id="two"></main>';
    const boxes = [...document.querySelectorAll("main")];
    for (const box of boxes) Object.assign(box.style, { width: "1000px", maxWidth: "none", margin: 0, padding: 0 });
    await new Function("omgr", "boxes", "given", `return (${text})(omgr, boxes, given)`)(omgr, boxes, given);
  }, [String(source), given]);
  const grids = ["#one", "#two"].map((name) => new Grid(page, page.locator(`${name} omgr-grid`)));
  await grids[0].settle();
  return grids;
}
const cells = (grid, column) => grid.element.locator("tbody tr[data-key]").evaluateAll((rows, at) => rows.map((row) => row.cells[at].textContent), column);

test("다른 표는 연결했고 볼 수 있을 때만 식에서 읽고 그 표가 바뀌면 다시 계산한다", async ({ page, server }) => {
  const [orders, prices] = await make(page, server, async ({ createGrid }, boxes) => {
    window.events = [];
    const number = (key, title, more = {}) => ({ key, title, type: "number", ...more });
    window.orders = await createGrid(boxes[0], {
      rowKey: "id", editing: { when: "manual" }, rows: [{ id: "1", kind: "책", qty: 2 }, { id: "2", kind: "펜", qty: 3 }],
      columns: [{ key: "kind", title: "분류" }, number("qty", "수량", { editable: true, formulas: true }), number("amount", "금액", { formula: "=[수량]*SUMIF(단가표![분류],[분류],단가표![단가])" }), number("other", "모르는 표", { formula: "=SUM(없는표![단가])" })],
      formulas: { grids: { 단가표: () => window.prices } },
    });
    window.orders.on("calculate", ({ source }) => window.events.push(source));
    window.open = async () => { window.prices = await createGrid(boxes[1], {
      rowKey: "id", editing: { when: "manual" }, saveChanges: async ({ changes }) => ({ results: changes.map(({ key }) => ({ key, ok: true })) }),
      rows: [{ id: "a", kind: "책", price: 100 }, { id: "b", kind: "펜", price: 10 }],
      columns: [{ key: "kind", title: "분류" }, number("price", "단가", { editable: true })],
    }); };
  });
  // 아직 없던 표는 다시 계산할 때 찾는다.
  expect(await cells(orders, 3)).toEqual(["#REF!", "#REF!"]);
  await page.evaluate(async () => { await window.open(); window.orders.recalculate(); });
  await expect.poll(() => cells(orders, 3)).toEqual(["200", "30"]);
  expect(await cells(orders, 4)).toEqual(["#REF!", "#REF!"]);
  // 저장하지 않은 값은 확정된 것이 아니므로 읽지 않는다.
  await page.evaluate(() => window.prices.applyChanges([{ type: "update", key: "a", values: { price: 150 } }]));
  await expect.poll(() => cells(orders, 3)).toEqual(["300", "30"]);
  expect(await page.evaluate(() => window.events)).toContain("link");
  await prices.element.locator('tr[data-key="b"] td').nth(2).click();
  await page.keyboard.type("99");
  await page.keyboard.press("Enter");
  await expect(prices.element.locator('tr[data-key="b"] td').nth(2)).toContainText("99");
  expect(await cells(orders, 3)).toEqual(["300", "30"]);
  // 정렬하거나 검색해도 이 표의 답은 같다.
  await page.evaluate(() => window.prices.setSort("price", "desc"));
  await prices.settle();
  expect(await cells(orders, 3)).toEqual(["300", "30"]);
  // 그 표에서 권한을 잃으면 여기서도 볼 수 없다.
  await page.evaluate(() => window.prices.revokeAccess());
  await expect.poll(() => cells(orders, 3)).toEqual(["#PERMISSION!", "#PERMISSION!"]);
});

test("서로 가리키는 표는 순환 오류로 멈추고 다 받지 않은 표의 합계는 내지 않는다", async ({ page, server }) => {
  const [one, two] = await make(page, server, async ({ createGrid }, boxes) => {
    const columns = (name) => [{ key: "v", title: "값", type: "number" }, { key: "sum", title: "합", type: "number", formula: `=SUM(${name}![합])+[값]` }, { key: "all", title: "전체", type: "number", formula: "=SUM(서버![값])" }];
    const far = await createGrid(document.body.appendChild(document.createElement("div")), { rowKey: "id", pageSize: 20, columns: [{ key: "v", title: "값", type: "number" }], loadPage: async ({ page, pageSize }) => ({ rows: Array.from({ length: 20 }, (_, at) => ({ id: String(at), v: 1 })), total: window.total ?? 50, page, pageSize, resultId: "r" }) });
    window.far = far;
    const make = (box, name, other) => createGrid(box, { rowKey: "id", rows: [{ id: "1", v: 1 }], columns: columns(name), formulas: { grids: { [name]: other, 서버: far } } });
    window.one = await make(boxes[0], "둘째", () => window.two);
    window.two = await make(boxes[1], "첫째", () => window.one);
    window.one.recalculate();
  });
  await expect.poll(() => cells(one, 2)).toEqual(["#CIRC!"]);
  await expect.poll(() => cells(two, 2)).toEqual(["#CIRC!"]);
  expect(await cells(one, 3)).toEqual(["#N/A"]);
});

test("식을 적을 때 연결한 표의 열을 추천한다", async ({ page, server }) => {
  const [orders] = await make(page, server, async ({ createGrid }, boxes) => {
    const number = (key, title, more = {}) => ({ key, title, type: "number", ...more });
    window.prices = await createGrid(boxes[1], { rowKey: "id", rows: [{ id: "a", price: 100 }, { id: "b", price: 20 }], columns: [number("price", "단가")] });
    window.orders = await createGrid(boxes[0], { rowKey: "id", editing: { when: "manual" }, rows: [{ id: "1", qty: 2 }], columns: [number("qty", "수량", { editable: true, formulas: true })], formulas: { grids: { 단가표: window.prices } } });
  });
  await orders.element.locator('tr[data-key="1"] td').nth(1).click();
  await page.keyboard.type("=SUM(단가");
  await expect(orders.element.locator(".omgr-formula-drop, .omgr-formula-list").first()).toContainText("단가표![단가]");
  await page.keyboard.press("Tab");
  await page.keyboard.type(")");
  await page.keyboard.press("Enter");
  await expect(orders.element.locator('tr[data-key="1"] td').nth(1)).toHaveText("120");
});

test("다섯 범위의 합계를 따로 내고 볼 수 없는 행은 어디에도 넣지 않는다", async ({ page, server }) => {
  const [grid] = await make(page, server, async ({ createGrid }, boxes) => {
    // 서버가 1,200행 가운데 볼 수 있는 1,000행만 센다.
    const all = Array.from({ length: 1_200 }, (_, at) => ({ id: String(at), name: at < 120 ? "봄" : "그 밖", one: 1, hidden: at >= 1_000 }));
    window.asked = [];
    window.grid = await createGrid(boxes[0], {
      rowKey: "id", pageSize: 30, pageSizes: [30], searchable: true,
      columns: [{ key: "name", title: "이름", searchable: true }, { key: "one", title: "값", type: "number" }],
      aggregates: { columns: { one: ["sum"] }, scopes: ["all", "result", "loaded", "page", "selected"] },
      loadPage: async ({ page, pageSize, search }) => {
        const found = all.filter(({ hidden, name }) => !hidden && name.includes(search));
        const total = { count: found.length, sum: found.length, avg: 1, min: 1, max: 1 };
        return { rows: found.slice((page - 1) * pageSize, page * pageSize).map(({ hidden, ...row }) => row), total: found.length, page, pageSize, resultId: `r:${search}`, aggregates: { one: total } };
      },
      aggregate: async (request) => {
        window.asked.push(request);
        const count = request.scope === "all" ? all.filter(({ hidden }) => !hidden).length : request.keys.length;
        return { one: { count, sum: count, avg: 1, min: 1, max: 1 } };
      },
    });
  });
  await grid.find("봄");
  await grid.settle();
  for (const key of ["0", "1", "2", "3"]) await grid.check(key);
  const rows = () => grid.element.locator("tr").filter({ hasText: /합계/ }).allInnerTexts().then((list) => list.map((text) => text.replace(/\s+/g, " ").trim()));
  await expect.poll(rows).toEqual(["원본 전체 합계 1000", "검색 결과 합계 120", "불러온 행 합계 30", "이 쪽 합계 30", "선택 합계 4"]);
  expect(await page.evaluate(() => window.asked.filter(({ scope }) => scope === "all").map(({ query }) => query))).toEqual([{ search: "", filters: {}, condition: null, sort: [] }]);
});

test("이어 불러오는 표는 불러온 데까지의 합계를 낸다", async ({ page, server }) => {
  const [grid] = await make(page, server, async ({ createGrid }, boxes) => {
    window.grid = await createGrid(boxes[0], {
      rowKey: "id", paging: "infinite", pageSize: 30, height: 400, searchable: true, columns: [{ key: "name", title: "이름", searchable: true }, { key: "one", title: "값", type: "number" }],
      rows: Array.from({ length: 1_000 }, (_, at) => ({ id: String(at), name: at < 120 ? "봄" : "그 밖", one: 1 })),
      aggregates: { columns: { one: ["sum"] }, scopes: ["all", "result", "loaded"] },
    });
  });
  await grid.find("봄");
  await grid.settle();
  const rows = () => grid.element.locator("tr").filter({ hasText: /합계/ }).allInnerTexts().then((list) => list.map((text) => text.replace(/\s+/g, " ").trim()));
  // 보이는 데보다 조금 앞까지 미리 받는다.
  await expect.poll(rows).toEqual(["원본 전체 합계 1000", "검색 결과 합계 120", "불러온 행 합계 60"]);
  await grid.element.locator(".omgr-scroll").evaluate((area) => { area.scrollTop = area.scrollHeight; });
  await expect.poll(rows).toEqual(["원본 전체 합계 1000", "검색 결과 합계 120", "불러온 행 합계 90"]);
});

test("IndexedDB에 보관한 행도 다른 사용자와 권한을 잃은 사용자에게 남지 않는다", async ({ page, server }) => {
  const names = () => page.evaluate(() => new Promise((resolve) => {
    const opening = indexedDB.open("omgr");
    opening.onupgradeneeded = () => opening.transaction.abort();
    opening.onerror = () => resolve([]);
    opening.onsuccess = () => {
      const asking = opening.result.transaction("rows").objectStore("rows").getAllKeys();
      asking.onsuccess = () => { opening.result.close(); resolve(asking.result); };
    };
  }));
  const open = (user) => make(page, server, async ({ createGrid }, boxes, given) => {
    window.asked = [];
    window.grid = await createGrid(boxes[0], {
      rowKey: "id", columns: [{ key: "name", title: "이름" }], storage: { user: given, menu: "orders" }, cache: { store: "indexed" },
      loadPage: async (request) => {
        window.asked.push(Boolean(request.cached));
        return request.cached ? { unchanged: true, resultId: "r1" } : { rows: [{ id: "1", name: "비밀" }], total: 1, page: 1, pageSize: request.pageSize, resultId: "r1" };
      },
    });
  }, user);
  await open("u1");
  await expect.poll(async () => (await names()).length).toBe(3);
  await open("u1");
  expect(await page.evaluate(() => window.asked)).toEqual([true]);
  await expect(page.locator("#one omgr-grid")).toContainText("비밀");
  await open("u2");
  expect(await page.evaluate(() => window.asked)).toEqual([false]);
  await expect.poll(async () => (await names()).some((name) => name.includes(":u1:"))).toBe(false);
  await expect.poll(async () => (await names()).filter((name) => name.includes(":u2:")).length).toBe(2);
  await page.evaluate(() => window.grid.revokeAccess());
  await expect.poll(async () => (await names()).filter((name) => name.includes(":u2:")).length).toBe(0);
});

test("배열, 함수, JSON, IndexedDB와 WebAssembly 메모리가 같은 조회에 같은 키와 건수로 답한다", async ({ page, server }) => {
  await page.route("**/rows.json", (route) => route.fulfill({ json: [{ id: "a", city: "서울", qty: 3 }, { id: "b", city: "부산", qty: 1 }, { id: "c", city: "서울", qty: 2 }] }));
  await make(page, server, async ({ createGrid, fromJson, fromIndexedDb, fromMemory }, boxes) => {
    const rows = await (await fetch("/rows.json")).json();
    await new Promise((resolve) => {
      const opening = indexedDB.open("shop", 1);
      opening.onupgradeneeded = () => { const store = opening.result.createObjectStore("orders", { keyPath: "id" }); for (const row of rows) store.put(row); };
      opening.onsuccess = () => { opening.result.close(); resolve(); };
    });
    const memory = new WebAssembly.Memory({ initial: 1 });
    let end = 0;
    const column = (texts) => {
      const parts = texts.map((text) => new TextEncoder().encode(text));
      const offsets = end;
      const ends = new Uint32Array(memory.buffer, offsets, parts.length + 1);
      parts.forEach((part, at) => { ends[at + 1] = ends[at] + part.length; });
      const data = offsets + ends.byteLength;
      parts.forEach((part, at) => new Uint8Array(memory.buffer).set(part, data + ends[at]));
      end = Math.ceil((data + ends[parts.length]) / 8) * 8;
      return { kind: "text", offsets, data };
    };
    const columns = { id: column(rows.map(({ id }) => id)), city: column(rows.map(({ city }) => city)), qty: { kind: "f64", data: end } };
    new Float64Array(memory.buffer, end, 3).set(rows.map(({ qty }) => qty));
    const ways = {
      rows: { rows }, custom: { loadRows: async () => rows }, json: { loadRows: fromJson("/rows.json") },
      indexed: { loadRows: fromIndexedDb({ database: "shop", store: "orders" }) }, memory: { loadRows: fromMemory(() => ({ memory, count: 3, columns })) },
    };
    window.answers = {};
    const common = { rowKey: "id", columns: [{ key: "city", title: "도시", searchable: true }, { key: "qty", title: "수량", type: "number" }], defaultSort: [{ key: "qty", direction: "desc" }] };
    for (const [name, way] of Object.entries(ways)) {
      const box = document.createElement("div");
      boxes[1].append(box);
      const grid = await createGrid(box, { ...common, ...way });
      grid.setSearch("서울");
      const keys = () => [...grid.querySelectorAll("tbody tr[data-key]")].map((row) => row.dataset.key).join();
      // 받는 데 걸리는 시간은 방법마다 다르다. 끝내 다르면 마지막에 본 것을 남긴다.
      for (let at = 0; at < 100 && keys() !== "a,c"; at += 1) await new Promise((resolve) => setTimeout(resolve, 20));
      window.answers[name] = keys();
    }
    // 없는 데이터베이스는 만들지 않고 까닭을 알린다.
    window.codes = [];
    boxes[0].addEventListener("omgr-error", ({ detail }) => window.codes.push(detail.code));
    await createGrid(boxes[0], { ...common, loadRows: fromIndexedDb({ database: "none", store: "orders" }) }).catch(() => {});
    while (window.codes.length === 0) await new Promise((resolve) => setTimeout(resolve, 20));
    window.databases = (await indexedDB.databases()).map(({ name }) => name);
    boxes[0].replaceChildren();
    await createGrid(boxes[0], { ...common, rows });
  });
  expect(await page.evaluate(() => window.answers)).toEqual({ rows: "a,c", custom: "a,c", json: "a,c", indexed: "a,c", memory: "a,c" });
  expect(await page.evaluate(() => [window.codes, window.databases.includes("none")])).toEqual([["SOURCE_NOT_FOUND"], false]);
});

test("묶음을 접고 펴면 아래 행이 움직이고 마지막 모습은 움직임을 줄였을 때와 같다", async ({ page, server }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const see = async (motion) => {
    await make(page, server, async ({ createGrid }, boxes, given) => {
      window.moved = 0;
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...args) { if (this.matches("tr")) window.moved += 1; return animate.apply(this, args); };
      window.grid = await createGrid(boxes[0], { rowKey: "id", motion: given, group: { by: ["g"], expanded: 0 }, columns: [{ key: "g", title: "묶음" }, { key: "v", title: "값" }], rows: Array.from({ length: 12 }, (_, at) => ({ id: String(at), g: `묶음 ${at % 3}`, v: `값 ${at}` })) });
    }, motion);
    await page.waitForTimeout(400);
    await page.evaluate(() => { window.moved = 0; });
    await page.locator("tr.omgr-heading").first().click();
    await expect(page.locator("#one tbody tr[data-key]:not(.omgr-heading)")).toHaveCount(4);
    const moved = await page.evaluate(() => window.moved);
    await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
    return [moved > 0, await page.locator("#one tbody").innerText()];
  };
  const [moves, shown] = await see("auto");
  const [still, same] = await see("none");
  expect([moves, still, same === shown]).toEqual([true, false, true]);
});
