// 테마 편집 도구(npm run themes)에서 바꾸고, 내보내고, 다시 여는 흐름.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, test as base } from "./fixtures.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "themes.mjs");
const FRESH = `<!doctype html><html lang="ko"><link rel="stylesheet" href="/dist/omgr.css"><script type="importmap">{ "imports": { "omgr": "/dist/index.js" } }</script><body></body></html>`;

const test = base.extend({
  tool: [
    async ({}, use) => {
      const child = spawn(process.execPath, [script, "--port", "0"], { stdio: ["ignore", "pipe", "inherit"] });
      const url = await new Promise((resolve, reject) => {
        createInterface({ input: child.stdout }).once("line", resolve);
        child.once("exit", (code) => reject(new Error(`테마 편집 서버가 종료됐습니다: ${code}`)));
      });
      await use(url);
      child.kill();
    },
    { scope: "worker" },
  ],
  editor: async ({ page, tool }, use) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.goto(tool);
    await expect(page.locator("body[data-ready]")).toBeVisible();
    await use(page);
    expect(errors).toEqual([]);
  },
});

const field = (page, name) => page.getByRole("textbox", { name: `${name} 값`, exact: true });
const choose = (page, family) => page.getByLabel("바탕 테마").selectOption(family);
const shown = (page, side) => page.locator(`.pane[data-side="${side}"] omgr-grid`).first();
const read = (grid, name) => grid.evaluate((element, key) => getComputedStyle(element).getPropertyValue(key).trim(), name);

/** 단추를 눌러 받은 파일의 이름과 내용 */
async function download(page, name) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: `${name} 내려받기` }).click()]);
  return { name: file.suggestedFilename(), text: await readFile(await file.path(), "utf8") };
}

async function exportAll(page, name) {
  await page.getByRole("button", { name: "내보내기" }).click();
  const files = [];
  for (const file of [`${name}.css`, `${name}.json`, `${name}-dark.json`]) files.push(await download(page, file));
  await page.keyboard.press("Escape");
  return files;
}

const upload = (page, files) => page.locator("#files").setInputFiles(files.map(({ name, text }) => ({ name, mimeType: "application/json", buffer: Buffer.from(text) })));

/** 편집 도구 없이 표를 만들어 계산된 변수와 모양을 읽는다. */
async function apply(context, tool, { css = "", configs = [], tables }) {
  const page = await context.newPage();
  await page.route("**/fresh.html", (route) => route.fulfill({ contentType: "text/html", body: FRESH }));
  await page.goto(`${tool}fresh.html`);
  if (css) await page.addStyleTag({ content: css });
  const result = await page.evaluate(async ({ configs, tables }) => {
    const { createGrid, registerTheme } = await import("omgr");
    for (const { name, ...definition } of configs) registerTheme(name, definition);
    const looks = [];
    for (const { theme, className } of tables) {
      const place = document.body.appendChild(document.createElement("div"));
      const grid = await createGrid(place, { columns: [{ key: "name", title: "이름" }], rows: [{ key: "k1", name: "가" }, { key: "k2", name: "나" }], theme, density: "standard" });
      while (grid.dataset.status !== "ready") await new Promise((resolve) => setTimeout(resolve, 10));
      if (className) grid.classList.add(className);
      const names = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).flatMap((rule) => [...(rule.cssText.match(/--omgr-[\w-]+(?=:)/g) ?? [])]);
      const root = getComputedStyle(grid);
      const cell = getComputedStyle(grid.querySelector("tbody tr[data-key] td:last-child"));
      looks.push({
        ...Object.fromEntries([...new Set(names)].sort().map((name) => [name, root.getPropertyValue(name).trim()]).filter(([, value]) => value !== "")),
        shown: [root.color, root.backgroundColor, root.colorScheme, root.fontSize, root.fontFamily, cell.paddingLeft, cell.height, cell.borderBottomColor],
      });
    }
    return looks;
  }, { configs, tables });
  await page.close();
  return result;
}

test("글꼴, 색, 간격과 크기를 바꾸고 내보낸 CSS와 JSON을 새 표에 적용하고 다시 연다", async ({ editor: page, tool, context }) => {
  await page.getByLabel("이름", { exact: true }).fill("acme");
  await field(page, "강조 라이트").fill("#8a2be2");
  await page.getByLabel("강조 다크 색 고르기").fill("#ffb347");
  await page.getByRole("combobox", { name: "글꼴", exact: true }).selectOption({ label: "고정폭" });
  await field(page, "글자 크기").fill("16");
  await page.locator("summary", { hasText: "셀" }).first().click();
  await page.getByRole("slider", { name: "좌우 여백" }).fill("18");

  // 두 화면에 바로 보이고, 색은 고친 쪽만 바뀐다.
  for (const [side, accent] of [["light", "#8a2be2"], ["dark", "#ffb347"]]) {
    expect(await read(shown(page, side), "--omgr-accent")).toBe(accent);
    expect(await read(shown(page, side), "--omgr-cell-x")).toBe("18px");
    await expect(shown(page, side)).toHaveCSS("font-size", "16px");
  }

  const files = await exportAll(page, "acme");
  expect(files.map(({ name }) => name)).toEqual(["acme.css", "acme.json", "acme-dark.json"]);
  const configs = files.slice(1).map(({ text }) => JSON.parse(text));
  expect(configs[0]).toEqual({
    name: "acme", extends: "omgr-light", mode: "light",
    variables: { "--omgr-accent": "#8a2be2", "--omgr-font": expect.stringContaining("monospace"), "--omgr-font-size": "16px", "--omgr-cell-x": "18px" },
  });

  const [light, dark, classLight, classDark] = await apply(context, tool, {
    css: files[0].text, configs,
    tables: [{ theme: "acme" }, { theme: "acme-dark" }, { theme: "omgr-light", className: "acme" }, { theme: "omgr-dark", className: "acme" }],
  });
  expect(light["--omgr-accent"]).toBe("#8a2be2");
  expect(dark["--omgr-accent"]).toBe("#ffb347");
  expect([light.shown[3], light.shown[5], dark.shown[3]]).toEqual(["16px", "18px", "16px"]);
  expect(classLight).toEqual(light);
  expect(classDark).toEqual(dark);

  // 새로 연 도구에서 두 파일을 열면 편집값과 다시 내보낸 파일이 같다.
  await page.reload();
  await expect(page.locator("body[data-ready]")).toBeVisible();
  await upload(page, files.slice(1));
  await expect(page.getByRole("status").first()).toContainText("acme(라이트), acme-dark(다크)");
  await expect(field(page, "강조 라이트")).toHaveValue("#8a2be2");
  await expect(field(page, "강조 다크")).toHaveValue("#ffb347");
  await expect(field(page, "글자 크기")).toHaveValue("16px");
  await expect(page.locator("#only-text")).toHaveText("바꾼 것만 (4)");
  expect(await exportAll(page, "acme")).toEqual(files);
});

test("모든 바탕 테마에서 클래스로 붙인 CSS와 등록한 JSON의 결과가 같다", async ({ editor: page, tool, context }) => {
  const names = await page.getByLabel("바탕 테마").locator("option").evaluateAll((options) => options.map(({ value }) => value));
  expect(names).toEqual(expect.arrayContaining(["omgr-light", "minimal", "enterprise", "spreadsheet", "modern", "unstyled"]));
  await field(page, "안내 상자 라이트").fill("#fff4d6");
  for (const name of names) {
    await choose(page, name);
    const [css, ...configs] = await exportAll(page, "my-theme");
    const [light, dark, classLight, classDark] = await apply(context, tool, {
      css: css.text, configs: configs.map(({ text }) => JSON.parse(text)),
      tables: [{ theme: "my-theme" }, { theme: "my-theme-dark" }, { theme: "omgr-light", className: "my-theme" }, { theme: "omgr-dark", className: "my-theme" }],
    });
    expect(classLight, name).toEqual(light);
    expect(classDark, name).toEqual(dark);
  }
});

test("같은 자료의 여섯 상태를 라이트와 다크로 나란히 보인다", async ({ editor: page }) => {
  for (const side of ["light", "dark"]) {
    const pane = page.locator(`.pane[data-side="${side}"]`);
    await expect(pane.locator("tr.omgr-selected")).toHaveCount(2);
    await expect(pane.locator("td.omgr-cell-selected")).toHaveCount(2);
    await expect(pane.locator('td[data-edit="invalid"]')).toHaveCount(1);
    await expect(pane.locator('td[data-edit]:not([data-edit="invalid"])')).toHaveCount(1);
    await expect(pane.locator("omgr-grid")).toHaveCount(4);
    for (const [at, status] of ["ready", "loading", "failed", "empty"].entries()) await expect(pane.locator("omgr-grid").nth(at)).toHaveAttribute("data-status", status);
  }
  const rows = await Promise.all(["light", "dark"].map((side) => shown(page, side).locator("tbody tr[data-key]").allInnerTexts()));
  expect(rows[0]).toEqual(rows[1]);
  await choose(page, "spreadsheet");
  await expect(page.locator("#density")).toHaveValue("compact");
  expect(await read(shown(page, "dark"), "--omgr-row-height")).toBe("30px");
  await choose(page, "modern");
  expect(await read(shown(page, "light"), "--omgr-row-height")).toBe("46px");
});

test("잘못된 값은 넣지 않고, 하나씩 또는 전부 되돌리고, 실행을 취소한다", async ({ editor: page }) => {
  const text = field(page, "글자 라이트");
  const start = await text.inputValue();
  await text.fill("blah");
  await expect(text).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("group", { name: "글자", exact: true })).toContainText("색으로 읽을 수 없습니다.");
  await text.blur();
  await expect(text).toHaveValue(start);
  await text.fill("url(x)");
  await expect(page.getByRole("group", { name: "글자", exact: true })).toContainText("쓸 수 없습니다");
  await text.fill("rgb(20 20 60)");
  await field(page, "글자 다크").fill("white");
  await field(page, "글자 크기").fill("18px");
  await expect(page.locator("#only-text")).toHaveText("바꾼 것만 (2)");

  await page.getByText("바꾼 것만").click();
  await expect(page.locator(".field:visible")).toHaveCount(2);
  await page.getByRole("button", { name: "글자 되돌리기", exact: true }).click();
  await expect(text).toHaveValue(start);
  await expect(text).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(text).toHaveValue("rgb(20 20 60)");
  await expect(field(page, "글자 다크")).toHaveValue("white");

  await page.getByRole("button", { name: "전부 되돌리기" }).click();
  await expect(page.locator("#only-text")).toHaveText("바꾼 것만 (0)");
  await expect(shown(page, "light")).not.toHaveCSS("font-size", "18px");
  await page.getByRole("button", { name: "실행 취소" }).click();
  await expect(shown(page, "light")).toHaveCSS("font-size", "18px");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(shown(page, "light")).toHaveCSS("font-size", "14px");
  // 비우면 그쪽만 바탕 테마의 값으로 돌아간다.
  await page.getByText("바꾼 것만").click();
  await field(page, "글자 라이트").fill("#000000");
  await field(page, "글자 라이트").fill("");
  await expect(page.locator("#only-text")).toHaveText("바꾼 것만 (0)");
});

test("낮은 명암비를 알리고 누르면 그 변수로 간다", async ({ editor: page }) => {
  const panel = page.getByRole("region", { name: "명암비" });
  await expect(panel).toContainText("모두 기준 이상");
  await field(page, "보조 글자 라이트").fill("#aab4be");
  await expect(panel).toContainText("명암비가 낮은 곳");
  await page.getByLabel("변수 찾기").fill("모서리");
  await expect(field(page, "보조 글자 라이트")).toBeHidden();
  await panel.getByRole("button", { name: /라이트: ‘바탕’ 위의 ‘보조 글자’ *2\.10:1, 기준 4\.5:1/ }).click();
  await expect(field(page, "보조 글자 라이트")).toBeFocused();
  await expect(page.getByRole("group", { name: "보조 글자", exact: true })).toContainText("2.10:1");
});

test("저장하지 않은 변경이 있을 때만 닫기 전에 묻는다", async ({ editor: page, tool, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const asked = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.type());
    return dialog.accept();
  });
  await page.goto(tool);
  expect(asked).toEqual([]);
  await expect(page.locator("body[data-ready]")).toBeVisible();
  await field(page, "강조 라이트").fill("#8a2be2");
  await expect(page).toHaveTitle(/^●/);
  await page.reload();
  expect(asked).toEqual(["beforeunload"]);
  await expect(page.locator("body[data-ready]")).toBeVisible();
  await field(page, "강조 라이트").fill("#8a2be2");
  await page.getByRole("button", { name: "내보내기" }).click();
  // CSS만으로는 다시 열어 고칠 수 없으므로 아직 저장한 것이 아니다.
  await download(page, "my-theme.css");
  await expect(page).toHaveTitle(/^●/);
  await download(page, "my-theme.json");
  await expect(page).toHaveTitle(/^my-theme/);
  await page.getByRole("button", { name: "my-theme.css 복사" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(".omgr-root.my-theme {");
  await page.reload();
  expect(asked).toEqual(["beforeunload"]);
});

test("파일을 끌어 놓아 열고, 읽을 수 없는 파일이면 편집하던 것을 지킨다", async ({ editor: page }) => {
  const drop = (name, text) => page.evaluate(([file, body]) => {
    const data = new DataTransfer();
    data.items.add(new File([body], file, { type: "application/json" }));
    for (const type of ["dragover", "drop"]) document.querySelector("#panes").dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
  }, [name, text]);
  const status = page.locator("#message");
  await drop("night.json", JSON.stringify({ name: "night", extends: "modern", mode: "dark", variables: { "--omgr-text": "#ffffff", "--omgr-extra": "3px" } }));
  await expect(status).toContainText("night(다크)");
  await expect(page.getByLabel("바탕 테마")).toHaveValue("modern");
  await expect(field(page, "글자 다크")).toHaveValue("#ffffff");
  await page.locator("summary", { hasText: "그 밖의 변수" }).click();
  await expect(field(page, "extra 다크")).toHaveValue("3px");
  for (const [name, text, why] of [
    ["a.json", "{", "JSON 파일이 아닙니다"],
    ["b.json", "[]", "테마로 읽을 수 없습니다"],
    ["c.json", '{"name":"c","variables":{"--omgr-text":"url(x)"}}', "theme.variables.--omgr-text"],
    ["d.json", '{"name":"d","extends":"other"}', "기본 테마가 아니어서"],
  ]) {
    await drop(name, text);
    await expect(status).toContainText(why);
    await expect(field(page, "글자 다크")).toHaveValue("#ffffff");
  }
});

test("서버는 이 컴퓨터에만 열고 편집 도구와 dist 밖의 파일은 내보내지 않는다", async ({ tool }) => {
  expect(new URL(tool).hostname).toBe("127.0.0.1");
  // fetch는 `..`을 먼저 줄이므로 주소를 그대로 보낸다.
  const get = (path, method = "GET") => new Promise((resolve, reject) => {
    const { hostname, port } = new URL(tool);
    httpRequest({ hostname, port, path, method }, (response) => {
      response.resume();
      resolve([response.statusCode, response.headers["content-type"]]);
    }).on("error", reject).end();
  });
  expect(await get("/")).toEqual([200, "text/html; charset=utf-8"]);
  expect((await get("/dist/index.js"))[0]).toBe(200);
  expect((await get("/", "POST"))[0]).toBe(405);
  for (const path of ["/../../package.json", "/%2e%2e/%2e%2e/package.json", "/dist/../package.json", "/dist/..%2fpackage.json", "/..%5c..%5cpackage.json", "//etc/hosts", "/dist/", "/%", "/%00", "/package.json"]) {
    expect((await get(path))[0], path).toBe(404);
  }
});
