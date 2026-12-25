// 인쇄와 파일의 프리셋
import { readFile } from "node:fs/promises";
import { expect, Grid, test } from "./fixtures.mjs";

const COLUMNS = `[{ key: "code", title: "번호" }, { key: "item", title: "품목" }, { key: "secret", title: "비밀 메모" }, { key: "amount", title: "금액", type: "number" }]`;
const SHARED = `[
  { id: "s1", kind: "print", name: "가로 보고서", scope: "shared", editable: false, version: 1, columns: { known: ["code", "item", "secret", "amount"], chosen: ["code", "amount"] }, settings: { paper: "A3", orientation: "landscape" } },
  { id: "s2", kind: "export", name: "회계용", scope: "shared", editable: false, version: 1, columns: { known: ["code", "item", "gone"], chosen: ["code", "gone"] }, settings: { format: "csv", header: false, csv: { encoding: "cp949", delimiter: ";" } } },
]`;

async function make(page, server, extra = "") {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async (text) => {
    const { createGrid } = await import("omgr");
    document.body.innerHTML = '<main id="box"></main>';
    Object.assign(document.querySelector("#box").style, { width: "1100px", maxWidth: "none", margin: 0 });
    window.grid = await createGrid(document.querySelector("#box"), new Function(`return (${text})`)());
  }, `{ rows: [{ code: "1", item: "연필", secret: "셀에만 있는 값", amount: 3 }], columns: ${COLUMNS}, rowKey: "code", label: "가상 주문", printing: true, exporting: true, storage: { user: "kim", menu: "orders" }, presets: true, ${extra} }`);
  const grid = new Grid(page);
  await grid.settle();
  return grid;
}

/** 이 기기의 저장소에 공통 프리셋을 섞은 앱의 저장소 */
const store = `presets: { scopes: ["private", "shared"], store: (() => {
  let list = ${SHARED};
  return {
    list: async ({ kind }) => ({ presets: list.filter((item) => item.kind === kind) }),
    save: async ({ id, ...preset }) => { const saved = { ...preset, id: id ?? "n" + list.length, revision: "r" }; list = [...list.filter((item) => item.id !== id), saved]; window.saved = saved; return saved; },
    remove: async ({ id }) => { list = list.filter((item) => item.id !== id); },
  };
})() }`;

const bar = (root) => ({
  pick: root.getByLabel("저장한 설정"), open: () => root.getByText("설정 저장과 관리").click(), name: root.getByRole("textbox", { name: "이름" }),
  press: (name) => root.getByRole("button", { name, exact: true }).click(), status: root.locator(".omgr-preset-status"),
});

test("인쇄 설정을 둘 저장하고 공통 설정과 번갈아 쓴 뒤 기본값으로 되돌린다", async ({ page, server }) => {
  await make(page, server, store);
  await page.evaluate(() => window.grid.openPrint());
  const dialog = page.getByRole("dialog", { name: "인쇄" });
  const preset = bar(dialog);
  const paper = dialog.getByLabel("용지").first();
  const direction = dialog.getByLabel("방향");
  await preset.open();
  await paper.selectOption("A5");
  await preset.press("새로 저장");
  await expect(preset.status).toHaveText("이름을 적어 주세요.");
  await preset.name.fill("작은 종이");
  await preset.press("새로 저장");
  await expect(preset.status).toHaveText("«작은 종이»을(를) 저장했습니다.");
  await paper.selectOption("B4");
  await expect(preset.pick.locator("option:checked")).toHaveText("작은 종이 (바꿈)");
  await preset.name.fill("큰 종이");
  await preset.name.press("Enter");
  await expect(preset.pick.locator("option:checked")).toHaveText("큰 종이");

  await preset.pick.selectOption({ label: "가로 보고서" });
  await expect(paper).toHaveValue("A3");
  await expect(direction).toHaveValue("landscape");
  await expect(dialog.locator(".omgr-print-columns summary")).toContainText("2");
  // 공통 설정은 고치거나 지우지 못하고 복제만 할 수 있다.
  await expect(dialog.getByRole("button", { name: "바꾼 내용 저장" })).toBeDisabled();
  await preset.press("새로 저장");
  await expect(preset.pick.locator("optgroup[label='내 설정'] option")).toHaveText(["작은 종이", "큰 종이", "가로 보고서"]);
  await preset.pick.selectOption({ label: "작은 종이" });
  await expect(paper).toHaveValue("A5");
  await expect(direction).toHaveValue("portrait");
  await preset.pick.selectOption({ label: "기본값" });
  await expect(paper).toHaveValue("A4");
  await expect(dialog.locator(".omgr-print-columns summary")).toContainText("4");
  await page.keyboard.press("Escape");
  // 화면의 열은 그대로다.
  await expect(page.getByRole("columnheader", { name: "비밀 메모" })).toBeVisible();
});

test("파일 설정을 복제하고 JSON으로 옮기며 판과 바뀐 열을 확인한다", async ({ page, server }) => {
  const grid = await make(page, server, store);
  await page.evaluate(() => window.grid.openExport());
  await grid.stage("choosing");
  const preset = bar(grid.panel);
  await preset.pick.selectOption({ label: "회계용" });
  await expect(grid.panel.getByRole("radio", { name: "CSV" })).toBeChecked();
  // 없어진 열은 빼고, 저장한 뒤에 생긴 열은 처음처럼 고른다.
  await expect(preset.status).toHaveText("지금 쓸 수 없는 항목 1개는 뺐습니다. 저장한 뒤에 생긴 열이 2개 있습니다.");
  await expect(grid.panel.getByRole("checkbox", { name: "품목" })).not.toBeChecked();
  await expect(grid.panel.getByRole("checkbox", { name: "금액" })).toBeChecked();
  await grid.panel.getByText("세부 옵션").click();
  await expect(grid.panel.getByLabel("구분자")).toHaveValue(";");
  await preset.open();
  await preset.name.fill("내 회계용");
  await preset.press("새로 저장");
  await expect(preset.status).toHaveText("«내 회계용»을(를) 저장했습니다.");
  await grid.panel.getByRole("checkbox", { name: "금액" }).uncheck();
  await expect(preset.pick.locator("option:checked")).toHaveText("내 회계용 (바꿈)");
  await preset.press("바꾼 내용 저장");
  await expect.poll(() => page.evaluate(() => saved.columns.chosen)).toEqual(["code", "secret"]);

  const [download] = await Promise.all([page.waitForEvent("download"), preset.press("파일로 저장 (JSON)")]);
  expect(download.suggestedFilename()).toBe("내 회계용.json");
  const text = await readFile(await download.path(), "utf8");
  expect(text).not.toContain("셀에만 있는 값");
  const kept = JSON.parse(text);
  expect(Object.keys(kept)).toEqual(["format", "kind", "name", "version", "columns", "settings"]);

  await preset.pick.selectOption({ label: "기본값" });
  await expect(grid.panel.getByRole("radio", { name: "엑셀 (XLSX)" })).toBeChecked();
  await expect(grid.panel.getByRole("checkbox", { name: "품목" })).toBeChecked();
  const file = grid.panel.locator(".omgr-preset input[type=file]");
  const load = (value) => file.setInputFiles({ name: "설정.json", mimeType: "application/json", buffer: Buffer.from(typeof value === "string" ? value : JSON.stringify(value)) });
  await load(kept);
  await expect(preset.status).toContainText("«내 회계용»을(를) 불러왔습니다.");
  await expect(grid.panel.getByRole("radio", { name: "CSV" })).toBeChecked();
  for (const [given, message] of [["[", "설정 파일이 아니거나"], [{ ...kept, version: 9 }, "더 새로운 버전"], [{ ...kept, kind: "print" }, "다른 창에서 쓰는 설정"], [{ ...kept, columns: { known: [1] } }, "설정 파일이 아니거나"]]) {
    await load(given);
    await expect(preset.status).toContainText(message);
  }
  await preset.pick.selectOption({ label: "내 회계용" });
  await preset.press("지우기");
  await preset.press("한 번 더 누르면 지웁니다");
  await expect(preset.status).toHaveText("«내 회계용»을(를) 지웠습니다.");
  await expect(preset.pick.locator("option")).toHaveText(["기본값", "회계용"]);
});

test("이 기기에 저장한 설정은 사용자마다 따로 있고 다시 열어도 남는다", async ({ page, server }) => {
  let grid = await make(page, server);
  const open = async () => {
    await page.evaluate(() => window.grid.openExport());
    await grid.stage("choosing");
    return bar(grid.panel);
  };
  let preset = await open();
  await preset.open();
  await grid.panel.getByRole("radio", { name: "JSON" }).check();
  await preset.name.fill("받아 볼 것");
  await preset.press("새로 저장");
  await expect(preset.status).toContainText("저장했습니다");
  grid = await make(page, server);
  preset = await open();
  await preset.pick.selectOption({ label: "받아 볼 것" });
  await expect(grid.panel.getByRole("radio", { name: "JSON" })).toBeChecked();
  grid = await make(page, server, `storage: { user: "lee", menu: "orders" }`);
  preset = await open();
  await expect(preset.pick.locator("option")).toHaveText(["기본값"]);
});
