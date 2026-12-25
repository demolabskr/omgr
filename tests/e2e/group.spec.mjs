// 행 묶기, 소계, 날짜 단위와 숫자 구간.
import { readFile } from "node:fs/promises";
import { expect, Grid, readSheet, test } from "./fixtures.mjs";

async function make(page, server, options, before = "") {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async ([text, before]) => {
    const { createGrid } = await import("omgr");
    document.body.innerHTML = '<main id="box"></main>';
    Object.assign(document.querySelector("#box").style, { width: "1100px", maxWidth: "none", margin: 0, padding: 0 });
    Object.assign(window, { calls: [], events: [] });
    new Function(before)();
    window.grid = await createGrid(document.querySelector("#box"), new Function(`return (${text})`)());
    window.grid.on("group", ({ source, by }) => { events.push(`${source}:${by.map(({ key }) => key).join(">")}`); });
  }, [options, before]);
  const grid = new Grid(page);
  await grid.settle();
  return grid;
}

const run = (page, code, ...args) => page.evaluate(code, ...args);
/** 서울 도서 3, 서울 문구 2, 부산 도서 1, 부산 문구 4 */
const ORDERS = `[["서울", "도서", 3], ["서울", "문구", 2], ["부산", "도서", 1], ["부산", "문구", 4]]
  .flatMap(([region, kind, count]) => Array.from({ length: count }, () => ({ region, kind }))).map((row, at) => ({ id: String(at + 1), qty: at + 1, ...row }))`;
const COLUMNS = `[{ key: "region", title: "지역" }, { key: "kind", title: "분류", searchable: true }, { key: "qty", title: "수량", type: "number", editable: true, rollup: "sum" }]`;
const orders = (group, extra = "") => `{ rows: ${ORDERS}, rowKey: "id", label: "주문", pageSize: 50, columns: ${COLUMNS}, group: ${group}, ${extra} }`;
const values = (rows, group, { kind = '"sum"', type = "number", extra = "" } = {}) =>
  `{ rows: ${JSON.stringify(rows.map((v, at) => ({ id: String(at + 1), g: "가", v })))}, rowKey: "id", label: "값", pageSize: 100, group: ${group}, ${extra}
    columns: [{ key: "g", title: "묶음" }, { key: "v", title: "값", type: "${type}", ${type === "date" ? "" : `rollup: ${kind},`} }] }`;

const headings = (page) => page.locator("tr.omgr-heading").evaluateAll((rows) => rows.map((row) => row.innerText.replace(/\s+/g, " ").trim()));
/** 묶음의 이름과 건수 */
const names = (page) => page.locator("tr.omgr-heading").evaluateAll((rows) => rows.map((row) => `${row.querySelector("strong").textContent} ${row.querySelector(".omgr-heading-count").textContent}`));
const heading = (page, name) => page.locator("tr.omgr-heading").filter({ has: page.locator("strong", { hasText: new RegExp(`^${name}$`) }) });
const chips = (page) => page.locator(".omgr-group-chip .omgr-chip-text");

test("기준의 순서를 바꾸고 접었다 펴도 원본, 선택과 소계가 그대로다", async ({ page, server }) => {
  const grid = await make(page, server, orders('["region"]'));
  expect(await headings(page)).toEqual(["지역 부산5건 40", "지역 서울5건 15"]);
  await heading(page, "서울").locator(".omgr-twisty").click();
  expect(await grid.keys()).toEqual(['omgr:group:["부산"]', 'omgr:group:["서울"]', "1", "2", "3", "4", "5"]);
  await grid.check("4");
  await run(page, () => grid.setGroup(["region", "kind"]));
  await run(page, () => grid.expandAll());
  expect(await headings(page)).toEqual(["지역 부산5건 40", "분류 도서1건 6", "분류 문구4건 34", "지역 서울5건 15", "분류 도서3건 6", "분류 문구2건 9"]);
  await run(page, () => grid.setGroup(["kind", "region"]));
  await run(page, () => grid.expandAll());
  expect(await headings(page)).toEqual(["분류 도서4건 12", "지역 부산1건 6", "지역 서울3건 6", "분류 문구6건 43", "지역 부산4건 34", "지역 서울2건 9"]);
  expect((await grid.state()).selection.keys).toEqual(["4"]);
  await expect(grid.row("4").getByRole("checkbox")).toBeChecked();
  // 상위 묶음에는 일부만 골랐다고 보인다.
  await expect(heading(page, "문구").getByRole("checkbox")).toBeChecked({ indeterminate: true });
  await run(page, () => grid.collapseAll());
  expect(await headings(page)).toEqual(["분류 도서4건 12", "분류 문구6건 43"]);
  await heading(page, "도서").getByRole("checkbox").click();
  expect((await grid.state()).selection.keys.toSorted()).toEqual(["1", "2", "3", "4", "6"]);
  await expect(grid.element).toContainText("전체 10건");
});

test("개발자 설정, 열 메뉴와 끌기가 같은 묶음을 만들고 같은 열은 두 번 들어가지 않는다", async ({ page, server }) => {
  const grid = await make(page, server, orders("[]"));
  await expect(page.locator(".omgr-group-area")).toContainText("머리글을 여기로");
  await page.getByRole("columnheader", { name: "지역" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "이 열로 묶기" }).click();
  await expect(chips(page)).toHaveText(["지역"]);
  const head = await page.getByRole("columnheader", { name: "분류" }).locator(".omgr-head-text").boundingBox();
  const area = await page.locator(".omgr-group-area").boundingBox();
  await page.mouse.move(head.x + 5, head.y + 5);
  await page.mouse.down();
  await page.mouse.move(head.x + 5, head.y - 10, { steps: 3 });
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2, { steps: 4 });
  await expect(page.locator(".omgr-group-over")).toBeVisible();
  await page.mouse.up();
  await expect(chips(page)).toHaveText(["지역", "분류"]);
  await grid.settle();
  expect((await grid.state()).group.by.map(({ key }) => key)).toEqual(["region", "kind"]);
  const by = await run(page, () => grid.getGroup().by);
  // 기준을 끌어 순서를 바꾼다.
  const [first, second] = [await chips(page).nth(0).boundingBox(), await chips(page).nth(1).boundingBox()];
  await page.mouse.move(second.x + 5, second.y + 5);
  await page.mouse.down();
  await page.mouse.move(first.x + 2, first.y + 8, { steps: 5 });
  await page.mouse.up();
  await expect(chips(page)).toHaveText(["분류", "지역"]);
  await page.keyboard.press("Escape");
  await run(page, () => grid.setGroup(["region", "kind"]));
  expect(await run(page, () => grid.getGroup().by)).toEqual(by);
  await expect(run(page, () => grid.setGroup(["region", "region"]))).rejects.toThrow("OPTION_INVALID");
  await page.getByRole("button", { name: "지역 묶기 풀기" }).click();
  await expect(chips(page)).toHaveText(["분류"]);
  await page.getByRole("button", { name: "모두 풀기" }).click();
  expect(await grid.keys()).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
  expect(await run(page, () => events)).toEqual(["user:region", "user:region>kind", "user:kind>region", "api:region>kind", "user:kind", "user:"]);
});

test("집계는 원본 값에서 계산한다", async ({ page, server }) => {
  const cases = [["sum", "100"], ["avg", "25"], ["median", "25"], ["varianceAll", "125"], ["min", "10"], ["max", "40"], ["count", "4"], ["first", "10"], ["last", "40"]];
  for (const [kind, shown] of cases) {
    await make(page, server, values([10, 20, 30, 40, null], '["g"]', { kind: `"${kind}"` }));
    await expect(page.locator(".omgr-heading-value"), kind).toHaveText(shown);
  }
  // 정렬을 뒤집으면 첫 값도 바뀐다.
  await make(page, server, values([10, 20, 30, 40], '["g"]', { kind: '"first"' }));
  await run(page, () => grid.setSort("v", "desc"));
  await expect(page.locator(".omgr-heading-value")).toHaveText("40");
  // 값이 하나면 표본 분산을 낼 수 없다.
  await make(page, server, values([10], '["g"]', { kind: '"variance"' }));
  await expect(page.locator(".omgr-heading-value")).toHaveText("–");
  await expect(page.locator("tr.omgr-heading td").last()).toHaveAttribute("title", /계산할 값이 모자랍니다/);
  await make(page, server, values([1, 2, 3], '["g"]', { kind: "(list) => list.reduce((one, other) => one * other * 10, 1)" }));
  await expect(page.locator(".omgr-heading-value")).toHaveText("6000");
  // 비율의 분모는 전체와 바로 위의 묶음이다.
  for (const [kind, shown] of [["share", ["72.7%", "10.9%", "61.8%", "27.3%", "10.9%", "16.4%"]], ["shareParent", ["72.7%", "15%", "85%", "27.3%", "40%", "60%"]]]) {
    await make(page, server, orders('{ by: ["region", "kind"], expanded: 1 }').replace('rollup: "sum"', `rollup: "${kind}"`));
    await expect(page.locator(".omgr-heading-value"), kind).toHaveText(shown);
  }
});

test("고유값과 중복은 글자 열에도 쓴다", async ({ page, server }) => {
  for (const [kind, shown] of [["distinct", "2"], ["duplicates", "2"]]) {
    await make(page, server, `{ rows: ["A", "A", "A", "B"].map((v, at) => ({ id: String(at), g: "가", v })), rowKey: "id", label: "값", group: ["g"], columns: [{ key: "g", title: "묶음" }, { key: "v", title: "값", rollup: "${kind}" }] }`);
    await expect(page.locator(".omgr-heading-value")).toHaveText(shown);
  }
});

test("소계의 다섯 자리", async ({ page, server }) => {
  const grid = await make(page, server, orders('{ by: ["region"] }', 'aggregates: { columns: { qty: ["sum"] } },'));
  const seoul = heading(page, "서울");
  await seoul.locator(".omgr-twisty").click();
  const above = seoul.locator(".omgr-heading-value");
  const below = page.locator("tr.omgr-subtotal");
  for (const [name, top, bottom] of [["묶음 위", 1, 0], ["묶음 아래", 0, 1], ["위와 아래", 1, 1], ["접었을 때만", 0, 0], ["보이지 않기", 0, 0]]) {
    await page.locator('[data-focus="group-subtotal"]').click();
    await page.getByRole("menuitemradio", { name }).or(page.getByRole("menuitemcheckbox", { name })).or(page.getByRole("menuitem", { name })).first().click();
    await expect(above, name).toHaveCount(top);
    await expect(below, name).toHaveCount(bottom);
    if (bottom) await expect(below).toHaveText(/서울 소계\s*15/);
    await expect(page.locator(".omgr-totals-row")).toHaveText(/합계\s*55/);
  }
  await run(page, () => grid.setGroup(["region"], { subtotal: "collapsed" }));
  await run(page, () => grid.collapseAll());
  await expect(above).toHaveText("15");
  expect((await grid.state()).group.subtotal).toBe("collapsed");
});

test("아홉 단위로 날짜를 묶고 경계를 지킨다", async ({ page, server }) => {
  const days = ["2025-12-31T23:59:00+09:00", "2026-01-01T00:00:00+09:00", "2026-03-31T23:30:00+09:00", "2026-04-01T00:00:00+09:00", "2026-07-05T09:00:00+09:00", "2026-07-06T09:00:00+09:00"];
  const grid = await make(page, server, values(days, '{ by: [{ key: "v", unit: "year" }], fiscalStart: "04-01" }', { type: "date", extra: 'region: { timeZone: "Asia/Seoul" },' }));
  const expected = {
    year: ["2025년 1건", "2026년 5건"],
    half: ["2025년 하반기 1건", "2026년 상반기 3건", "2026년 하반기 2건"],
    quarter: ["2025년 4분기 1건", "2026년 1분기 2건", "2026년 2분기 1건", "2026년 3분기 2건"],
    month: ["2025년 12월 1건", "2026년 1월 1건", "2026년 3월 1건", "2026년 4월 1건", "2026년 7월 2건"],
    fiscal: ["2025 회계연도 3건", "2026 회계연도 3건"],
    hour: ["0시 2건", "9시 2건", "23시 2건"],
  };
  for (const [unit, list] of Object.entries(expected)) {
    await run(page, (unit) => grid.setGroup([{ key: "v", unit }]), unit);
    expect((await names(page)).map((name) => name.replace(/^0(\d시)/, "$1")), unit).toEqual(list);
  }
  await run(page, () => grid.setGroup([{ key: "v", unit: "week" }]));
  // 7월 5일은 일요일이라 앞 주에, 6일은 월요일이라 다음 주에 든다.
  expect((await names(page)).map((name) => name.split(" ").at(-1))).toEqual(["2건", "2건", "1건", "1건"]);
  await run(page, () => grid.setGroup([{ key: "v", unit: "weekday" }]));
  expect(await names(page)).toEqual(["월요일 1건", "화요일 1건", "수요일 2건", "목요일 1건", "일요일 1건"]);
  await run(page, () => grid.setGroup([{ key: "v", unit: "day" }]));
  expect(await names(page)).toHaveLength(6);
  await grid.settle();
});

test("숫자 구간의 경계는 한 묶음에만 든다", async ({ page, server }) => {
  const rows = [5, 19, 20, 20, 29.5, 30, 31, null];
  await make(page, server, values(rows, '[{ key: "v", steps: { edges: [20, 30] } }]'));
  expect(await names(page)).toEqual(["20 미만 2건", "20 이상 30 미만 3건", "30 이상 2건", "(빈 값) 1건"]);
  await run(page, () => grid.setGroup([{ key: "v", steps: { size: 10 } }]));
  expect(await names(page)).toEqual(["0 이상 10 미만 1건", "10 이상 20 미만 1건", "20 이상 30 미만 3건", "30 이상 40 미만 2건", "(빈 값) 1건"]);
  // 같은 값이 몰려도 나누지 않는다.
  await make(page, server, values([1, 1, 1, 1, 1, 2, 3, 4], '[{ key: "v", steps: { percentile: 4 } }]', { extra: "" }));
  const counts = (await names(page)).map((name) => Number(name.match(/(\d+)건$/)[1]));
  expect(counts.reduce((one, other) => one + other)).toBe(8);
  expect(counts[0] >= 5 || counts[1] >= 5).toBe(true);
  // 화면에서 직접 정한다.
  await make(page, server, values(rows, '["v"]'));
  await chips(page).click();
  await page.getByRole("menuitem", { name: "숫자 구간" }).click();
  await page.getByText("직접 정하기…").click();
  await page.getByRole("radio", { name: "나누는 값" }).check();
  await page.getByRole("textbox", { name: "나누는 값" }).fill("30, 20");
  await page.getByRole("button", { name: "적용" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "작은 값부터" })).toBeVisible();
  await page.getByRole("textbox", { name: "나누는 값" }).fill("20, 30");
  await page.getByRole("button", { name: "적용" }).click();
  await expect(page.locator("tr.omgr-heading")).toHaveCount(4);
  expect((await names(page))[1]).toBe("20 이상 30 미만 3건");
});

test("두 번 누르는 사이 묶음이 접혀 다른 행이 올라와도 그 행을 고치지 않는다", async ({ page, server }) => {
  const grid = await make(page, server, orders('{ by: ["region"], expanded: true }', "editing: {},"));
  const box = await grid.row("1").locator("td").nth(3).boundingBox();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  // 묶음이 접힐 때처럼 두 번 누르는 사이에 같은 자리로 다른 행이 오게 한다.
  await page.mouse.click(x, y);
  const under = () => page.evaluate(([x, y]) => document.elementFromPoint(x, y).closest("tr").dataset.key, [x, y]);
  const before = await under();
  await run(page, () => { document.querySelector("omgr-grid").style.marginTop = "-40px"; });
  expect(await under()).not.toBe(before);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await expect(page.locator(".omgr-editor")).toHaveCount(0);
  await grid.row("1").locator("td").nth(3).dblclick();
  await expect(page.locator(".omgr-editor")).toHaveCount(1);
});

test("묶음의 줄은 원본이 아니다: 총계, 전체 선택, 파일과 편집에서 뺀다", async ({ page, server }) => {
  const grid = await make(page, server, orders('{ by: ["region"], expanded: true }', 'exporting: { fileName: "주문" }, editing: {}, find: true,'));
  await grid.element.evaluate((element) => element.selectAll?.());
  const seoul = 'omgr:group:["서울"]';
  await grid.row(seoul).locator("td").nth(3).dblclick();
  await expect(page.locator(".omgr-editor")).toHaveCount(0);
  await grid.row(seoul).locator("td").nth(3).press("Enter");
  await grid.row("1").locator("td").nth(3).dblclick();
  await page.locator(".omgr-editor input").fill("11");
  await page.keyboard.press("Enter");
  // 고친 값으로 소계를 다시 낸다.
  await expect(grid.row(seoul)).toContainText("25");
  await page.getByRole("button", { name: "파일로 내보내기" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), (async () => {
    const start = grid.panel.getByRole("button", { name: /내보내기|받기|만들기/ }).last();
    await start.click();
  })()]);
  const sheet = await readSheet(download);
  expect(sheet).toHaveLength(11);
});

test("묶음의 줄에서 Enter와 화살표로 펼치고 접는다", async ({ page, server }) => {
  const grid = await make(page, server, orders('["region"]'));
  await grid.row('omgr:group:["부산"]').locator("td").nth(1).click();
  await expect(grid.rows).toHaveCount(7);
  await page.keyboard.press("Enter");
  await expect(grid.rows).toHaveCount(2);
  await page.keyboard.press("ArrowRight");
  await expect(grid.rows).toHaveCount(7);
  await expect(grid.row('omgr:group:["부산"]')).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(grid.rows).toHaveCount(2);
});

test("쪽을 넘기면 이어지는 묶음을 알리고 소계는 묶음의 끝에만 둔다", async ({ page, server }) => {
  const grid = await make(page, server, orders('{ by: ["region"], expanded: true, subtotal: "bottom" }').replace("pageSize: 50", "pageSize: 4, pageSizes: [4]"));
  await expect(page.locator("tr.omgr-subtotal")).toHaveCount(0);
  await grid.goto(2);
  await grid.settle();
  await expect(grid.element).toContainText("앞쪽에서 이어지는 묶음: 부산");
  await expect(page.locator("tr.omgr-subtotal")).toHaveText(/부산 소계\s*40/);
});

test("묶기를 보기에 저장하고 볼 수 없는 열은 뺀다", async ({ page, server }) => {
  const store = 'storage: { user: "u", menu: "m" }, views: {},';
  const grid = await make(page, server, orders("[]", store));
  await run(page, () => grid.setGroup([{ key: "kind", direction: "desc" }, "region"], { subtotal: "both" }));
  await run(page, () => grid.expandAll({ depth: 1 }));
  const kept = await grid.state();
  await run(page, () => grid.setGroup([]));
  expect(kept.group).toMatchObject({ by: [{ key: "kind", direction: "desc" }, { key: "region" }], subtotal: "both" });
  const again = await make(page, server, orders("true", `initialState: ${JSON.stringify(kept)},`));
  expect(await names(page)).toEqual(["문구 6건", "부산 4건", "서울 2건", "도서 4건", "부산 1건", "서울 3건"]);
  expect((await again.state()).group).toEqual(kept.group);
  // 없어진 열로 묶은 상태를 열어도 남은 기준으로 묶는다.
  await make(page, server, orders("true", `initialState: ${JSON.stringify(kept)},`).replace('{ key: "region", title: "지역" }, ', ""));
  expect(await names(page)).toEqual(["문구 6건", "도서 4건"]);
});

test("서버에서 묶은 결과가 브라우저와 같고 접은 묶음의 원본은 오지 않는다", async ({ page, server }) => {
  const bodies = [];
  page.on("response", async (response) => { if (response.url().includes("/sales/query")) bodies.push(await response.json()); });
  await page.goto(`${server}/groups.html?open=0`);
  await expect(page.locator("html")).toHaveAttribute("data-ready", "");
  const of = (name) => page.locator(`#${name} tr.omgr-heading`).evaluateAll((rows) => rows.map((row) => row.innerText.replace(/\s+/g, " ")));
  for (const unit of ["year", "half", "quarter", "month", "week", "weekday", "hour", "fiscal"]) {
    await run(page, (unit) => { for (const grid of Object.values(grids)) grid.setGroup([{ key: "ordered", unit }, "state"]); }, unit);
    await expect(page.locator("#served omgr-grid, #served").first()).toBeVisible();
    await expect.poll(async () => JSON.stringify(await of("served")) === JSON.stringify(await of("sales")), { message: unit }).toBe(true);
  }
  expect(bodies.length).toBeGreaterThan(4);
  for (const { rows } of bodies) expect(rows.every(({ id }) => id.startsWith("omgr:group:"))).toBe(true);
  for (const steps of [{ size: 3 }, { edges: [3, 6] }, { percentile: 4 }, "auto"]) {
    await run(page, (steps) => { for (const grid of Object.values(grids)) grid.setGroup([{ key: "quantity", steps }]); }, steps);
    await expect.poll(async () => JSON.stringify(await of("served")) === JSON.stringify(await of("sales")), { message: JSON.stringify(steps) }).toBe(true);
  }
});

test("여러 값을 고르는 열은 값 하나로도 찾고 거르며 같은 조합끼리 묶는다", async ({ page, server }) => {
  const grid = await make(page, server, `{ rows: [{ id: "1", tags: ["급함", "정기"] }, { id: "2", tags: [] }, { id: "3", tags: ["정기", "급함"] }, { id: "4", tags: ["정기"] }], rowKey: "id", label: "주문", pageSize: 50,
    columns: [{ key: "id", title: "번호" }, { key: "tags", title: "꼬리표", type: "select", options: ["급함", "정기"].map((value) => ({ value, label: value })), searchable: true, filterable: true, sortable: true, format: (value) => (value ?? []).join(", ") }], group: [] }`);
  const keys = () => grid.keys();
  await grid.find("급함");
  await expect.poll(keys).toEqual(["1", "3"]);
  await grid.find("");
  await expect.poll(async () => (await keys()).length).toBe(4);
  await run(page, () => grid.setCondition({ key: "tags", op: "empty" }));
  await expect.poll(keys).toEqual(["2"]);
  await run(page, () => grid.setCondition({ key: "tags", op: "in", values: ["정기"] }));
  await expect.poll(keys).toEqual(["1", "3", "4"]);
  await run(page, () => grid.setCondition(null));
  await run(page, () => grid.setGroup(["tags"]));
  await run(page, () => grid.expandAll());
  // 고른 순서가 달라도 같은 조합이다.
  expect((await names(page)).toSorted()).toEqual(["(빈 값) 1건", "급함, 정기 2건", "정기 1건"].toSorted());
});

test("묶은 모습으로 내보낸 파일을 다시 가져오면 제목과 소계를 빼고 자료만 읽는다", async ({ page, server }) => {
  const grid = await make(page, server, `{ ...${orders('["region"]')}, exporting: { formats: ["csv", "xlsx"], grouped: true, totals: true }, importing: { modes: ["upsert"] }, columns: [{ key: "id", title: "번호", import: { identifier: true } }, ...${COLUMNS}] }`);
  await run(page, () => grid.expandAll());
  const dialog = page.locator(".omgr-import-dialog");
  for (const format of ["CSV", "엑셀 (XLSX)"]) {
    await run(page, () => grid.openExport());
    await grid.stage("choosing");
    await grid.panel.getByRole("radio", { name: format }).check();
    const [file] = await Promise.all([page.waitForEvent("download"), grid.panel.getByRole("button", { name: "파일 만들기" }).click()]);
    await grid.stage("done");
    await grid.panel.getByRole("button", { name: "닫기" }).first().click();
    await page.getByRole("button", { name: "파일 가져오기" }).click();
    await dialog.locator("input[type=file]").setInputFiles({ name: file.suggestedFilename(), mimeType: "application/octet-stream", buffer: await readFile(await file.path()) });
    await expect(dialog).toContainText(/합계, 소계나 묶음 제목으로 보이는 \d행을 뺐습니다/);
    await expect(dialog.locator(".omgr-primary")).not.toContainText("추가");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
});
