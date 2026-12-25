// 분할과 합계, 묶은 모습, 엑셀 서식, 넓힌 JSON과 파일의 워터마크
import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import { expect, Grid, readSheet, test } from "./fixtures.mjs";

const ROWS = `Array.from({ length: 12 }, (_, at) => ({ id: "k" + at, code: "00" + (10 + at), region: ["서울", "부산", "대구"][at % 3], day: "2026-0" + (1 + at % 2) + "-1" + (at % 9), amount: (at + 1) / 10, site: "https://example.test/" + at }))`;
const COLUMNS = `[
  { key: "code", title: "주문 번호", import: { identifier: true } }, { key: "region", title: "지역" }, { key: "day", title: "주문일", type: "date" },
  { key: "amount", title: "금액", type: "number" },
]`;

async function make(page, server, extra) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async (text) => {
    const omgr = await import("omgr");
    document.body.innerHTML = '<main id="box"></main>';
    Object.assign(document.querySelector("#box").style, { width: "1100px", maxWidth: "none", margin: 0 });
    window.audits = [];
    window.grid = await omgr.createGrid(document.querySelector("#box"), new Function(`return (${text})`)());
  }, `{ rows: ${ROWS}, columns: ${COLUMNS}, rowKey: "id", label: "가상 주문", pageSize: 20, aggregates: { columns: { amount: ["sum"] } }, audit: (entry) => { audits.push(entry); }, ${extra} }`);
  const grid = new Grid(page);
  await grid.settle();
  await page.evaluate(() => window.grid.openExport());
  await grid.stage("choosing");
  await grid.panel.getByText("세부 옵션").click();
  return grid;
}

async function take(page, grid) {
  const [download] = await Promise.all([page.waitForEvent("download"), grid.panel.getByRole("button", { name: "파일 만들기" }).click()]);
  await grid.stage("done");
  const bytes = new Uint8Array(await readFile(await download.path()));
  const text = (data) => strFromU8(data).replace(/^\uFEFF/, "");
  return { name: download.suggestedFilename(), download, bytes, get text() { return text(bytes); }, files: () => Object.fromEntries(Object.entries(unzipSync(bytes)).map(([name, data]) => [name, text(data)])) };
}

/** 이 값을 고를 수 있는 선택 상자 */
const choiceOf = (grid, value) => grid.panel.locator("select").filter({ has: grid.panel.page().locator(`option[value="${value}"]`) });
const values = (sheet) => sheet.map((row) => row.map(({ value }) => value));

test("지역이나 달마다 파일을 나누고 파일마다의 합계와 전체 합계를 넣는다", async ({ page, server }) => {
  const grid = await make(page, server, `exporting: { formats: ["csv", "xlsx"], fileName: "주문", totals: true, split: { choices: ["region", "day", { label: "큰 주문", of: ({ row }) => (row.amount > 0.6 ? "큰 것" : "작은 것") }] } }`);
  const by = grid.panel.getByLabel("나누기");
  await expect(by.locator("option")).toHaveText(["나누지 않음", "지역마다", "주문일 (월)마다", "큰 주문마다"]);
  await by.selectOption({ label: "지역마다" });
  await expect(grid.panel).toContainText("지역마다 파일을 나눠 ZIP 하나로 받습니다.");
  const { name, files } = await take(page, grid);
  expect(name).toBe("주문.zip");
  const found = files();
  expect(Object.keys(found)).toEqual(["주문_대구.csv", "주문_부산.csv", "주문_서울.csv", "주문_합계.csv"]);
  // 0.1, 0.4, 0.7, 1을 더해도 이진 실수의 오차가 없다.
  expect(found["주문_서울.csv"].trim().split("\r\n").at(-1)).toBe("합계,,,2.2");
  expect(found["주문_합계.csv"].trim().split("\r\n")).toEqual(["지역,건수,금액", "대구,4,3", "부산,4,2.6", "서울,4,2.2", "전체,12,7.8"]);

  await grid.panel.getByRole("button", { name: "새로 내보내기" }).click();
  await grid.stage("choosing");
  await by.selectOption({ label: "주문일 (월)마다" });
  await grid.panel.getByRole("radio", { name: "엑셀 (XLSX)" }).check();
  await grid.panel.getByLabel("담는 곳").selectOption("sheets");
  const book = await take(page, grid);
  expect(book.name).toBe("주문.xlsx");
  const names = [...book.files()["xl/workbook.xml"].matchAll(/<sheet name="([^"]+)"/g)].map(([, sheet]) => sheet);
  expect(names).toEqual(["2026년 1월", "2026년 2월", "합계"]);

  await grid.panel.getByRole("button", { name: "새로 내보내기" }).click();
  await grid.stage("choosing");
  await by.selectOption({ label: "큰 주문마다" });
  await grid.panel.getByLabel("담는 곳").selectOption("files");
  expect(Object.keys((await take(page, grid)).files())).toHaveLength(3);
});

test("묶은 모습, 여러 단의 제목, 필터와 링크를 엑셀 파일에 남긴다", async ({ page, server }) => {
  const extra = `group: { by: ["region"], subtotal: "both", expanded: 1 }, exporting: { formats: ["xlsx", "json"], grouped: true, totals: true, keep: { filter: true, links: true, protect: true } },
    columns: [{ key: "code", title: "주문 번호", import: { identifier: true } }, { key: "region", title: "지역" }, { key: "amount", title: "금액", type: "number", rollup: { kind: "sum" } }, { key: "site", title: "안내", cell: { kind: "link", href: ({ value }) => value } }], columnGroups: [{ key: "deal", title: "거래", children: ["region", "amount"] }]`;
  const grid = await make(page, server, extra);
  const { download, files } = await take(page, grid);
  const lines = values(await readSheet(download));
  expect(lines[0].filter(Boolean)).toEqual(["주문 번호", "거래", "안내"]);
  expect(lines[2][0]).toBe("지역 대구 (4건)");
  // 비운 칸은 파일에 적지 않는다.
  expect(lines[2]).toEqual(["지역 대구 (4건)", 3]);
  expect(lines[7].slice(0, 1)).toEqual(["대구 소계"]);
  // 전체 합계에 소계를 다시 더하지 않는다.
  expect(lines.at(-1)[0]).toBe("합계");
  expect(lines.at(-1)).toContain(7.8);
  const sheet = files()["xl/worksheets/sheet1.xml"];
  for (const part of ['<mergeCell ref="A1:A2"/>', '<mergeCell ref="B1:C1"/>', "<autoFilter", "<sheetProtection", "<hyperlink ", 'outlineLevel="1"']) expect(sheet).toContain(part);
  // JSON에는 자료만 담는다.
  await grid.panel.getByRole("button", { name: "새로 내보내기" }).click();
  await grid.stage("choosing");
  await grid.panel.getByRole("radio", { name: "JSON" }).check();
  await expect(grid.panel.getByLabel("화면처럼 묶어서")).toBeHidden();
  expect(JSON.parse((await take(page, grid)).text)).toHaveLength(12);
});

test("JSON Lines와 열 정의를 담은 JSON을 내보내고 다시 읽는다", async ({ page, server }) => {
  const grid = await make(page, server, `exporting: { formats: ["json"], fileName: "주문" }, importing: { modes: ["compare"], key: "code" }, permissions: { import: true }`);
  await grid.panel.getByLabel("구조").selectOption("lines");
  await grid.panel.getByRole("checkbox", { name: "금액" }).uncheck();
  const lines = await take(page, grid);
  expect(lines.name).toBe("주문.jsonl");
  const read = lines.text.trim().split("\n").map((line) => JSON.parse(line));
  expect([read.length, read[0]]).toEqual([12, { code: "0010", region: "서울", day: "2026-01-10" }]);
  await grid.panel.getByRole("button", { name: "새로 내보내기" }).click();
  await grid.stage("choosing");
  await grid.panel.getByLabel("구조").selectOption("columns");
  const whole = JSON.parse((await take(page, grid)).text);
  // 고른 열만 있다.
  expect(whole.columns).toEqual([{ key: "code", title: "주문 번호", type: "text" }, { key: "region", title: "지역", type: "text" }, { key: "day", title: "주문일", type: "date" }]);
  expect(Object.keys(whole.rows[0])).toEqual(["code", "region", "day"]);
  await page.evaluate((text) => window.grid.openImport([new File([text], "주문.jsonl")]), lines.text);
  await expect(page.locator(".omgr-import")).toContainText("12행");
});

test("엑셀 파일에 워터마크를 깔고, 꼭 넣어야 하면 CSV는 만들지 않는다", async ({ page, server }) => {
  const grid = await make(page, server, `exporting: { formats: ["xlsx", "csv"] }, watermark: { user: "가상 사용자", print: "인쇄용", xlsx: { text: "{user}", required: true } }`);
  const parts = Object.keys((await take(page, grid)).files());
  expect(parts.filter((name) => name.includes("media/"))).not.toHaveLength(0);
  await grid.panel.getByRole("button", { name: "새로 내보내기" }).click();
  await grid.stage("choosing");
  await grid.panel.getByRole("radio", { name: "CSV" }).check();
  await expect(grid.panel).toContainText("워터마크를 꼭 넣어야");
  await grid.panel.getByRole("button", { name: "파일 만들기" }).click();
  await expect(grid.panel.locator(".omgr-error")).toContainText("엑셀(XLSX)로 받아 주세요");
  await grid.stage("choosing");
  expect(await page.evaluate(() => audits.filter(({ code }) => code === "EXPORT_WATERMARK").length)).toBe(1);
  // 꼭 넣지 않아도 되면 CSV는 워터마크 없이 받는다.
  await page.evaluate(() => window.grid.setOptions({ watermark: { xlsx: "사내용" } }).then(() => window.grid.openExport()));
  await grid.stage("choosing");
  await grid.panel.getByRole("radio", { name: "CSV" }).check();
  await grid.panel.getByRole("button", { name: "파일 만들기" }).click();
  await grid.stage("done");
});

test("셀에 넣은 그림을 다시 읽어 자리를 보이고 반영할 때 함께 넘긴다", async ({ page, server }) => {
  const dot = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="teal"/></svg>');
  const grid = await make(page, server, `exporting: { formats: ["xlsx"], images: { region: ({ row }) => (row.code === "0011" || row.code === "0013" ? ${JSON.stringify(dot)} : null) } },
    importing: { modes: ["append"], images: true, apply: async (request) => { window.request = request; return { applied: request.rows.length }; } }`);
  const { bytes, files } = await take(page, grid);
  expect(Object.keys(files()).filter((name) => name.startsWith("xl/media/"))).toHaveLength(1);
  await page.evaluate((data) => window.grid.openImport([new File([new Uint8Array(data)], "그림.xlsx")]), [...bytes]);
  const dialog = page.locator(".omgr-import");
  await dialog.getByText("그림 2개를 함께 가져옵니다").click();
  await expect(dialog.locator(".omgr-import-pictures li")).toHaveText(["가상 주문 B3 · 지역", "가상 주문 B5 · 지역"]);
  await expect.poll(() => dialog.locator(".omgr-import-pictures img").evaluateAll((list) => list.map(({ naturalWidth }) => naturalWidth))).toEqual([40, 40]);
  const button = dialog.locator(".omgr-import-foot .omgr-primary");
  await expect(button).toHaveText("12행 추가");
  await button.click();
  await expect(dialog).toContainText("가져왔습니다");
  const images = await page.evaluate(() => request.images.map(({ sheet, row, column, key, index, type, blob }) => [sheet, row, column, key, request.rows.find((item) => item.index === index).row.code, type, blob.size > 50]));
  expect(images).toEqual([["가상 주문", 3, 2, "region", "0011", "image/png", true], ["가상 주문", 5, 2, "region", "0013", "image/png", true]]);
});

test("여러 값을 고르는 열은 저장된 값의 JSON에 배열로 담긴다", async ({ page, server }) => {
  const grid = await make(page, server, `rows: [{ id: "a", tags: ["v1", "v2"] }, { id: "b", tags: [] }], columns: [{ key: "id", title: "번호" }, { key: "tags", title: "꼬리표", editable: true, options: [{ value: "v1", label: "긴급" }, { value: "v2", label: "확인" }], editor: { kind: "select", multiple: true } }], aggregates: undefined, exporting: { formats: ["json", "csv"] }`);
  await grid.panel.getByRole("radio", { name: "JSON", exact: true }).check();
  await choiceOf(grid, "raw").selectOption("raw");
  expect(JSON.parse((await take(page, grid)).text)).toEqual([{ id: "a", tags: ["v1", "v2"] }, { id: "b", tags: [] }]);
});

test("계층을 담은 JSON은 최상위 행에서만 나누고, 값으로 나누면 계층 없이 담는다", async ({ page, server }) => {
  const rows = '[{ id: "1", name: "문구", kind: "가" }, { id: "2", name: "연필", up: "1", kind: "나" }, { id: "3", name: "종이", up: "1", kind: "가" }, { id: "4", name: "가구", kind: "나" }]';
  const grid = await make(page, server, `rows: ${rows}, columns: [{ key: "name", title: "이름" }, { key: "kind", title: "분류" }], aggregates: undefined, tree: { parent: "up", expanded: true }, exporting: { formats: ["json"], split: { rows: 1, choices: ["kind"] } }`);
  const shape = choiceOf(grid, "tree");
  await shape.selectOption("tree");
  const files = Object.values((await take(page, grid)).files()).map((text) => JSON.parse(text));
  expect(files.map((list) => list.map(({ children = [] }) => children.length))).toEqual([[2], [0]]);
  await grid.panel.getByRole("button", { name: "새로 내보내기" }).click();
  await grid.stage("choosing");
  await grid.panel.getByLabel("나누기").selectOption({ label: "분류마다" });
  await expect(shape).toHaveValue("objects");
  await expect(shape.locator('option[value="tree"]')).toBeDisabled();
  await expect(grid.panel).toContainText("값으로 나누면 계층 없이 행만 담습니다.");
});
