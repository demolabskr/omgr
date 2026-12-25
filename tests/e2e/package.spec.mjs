// 앱이 받는 것과 같은 패키지를 만들어 빈 앱에 설치하고, 저장소의 파일 없이 불러와지는지 본다.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test as base } from "@playwright/test";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const { exports: entries } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const windows = process.platform === "win32";
const call = promisify(execFile);
/** Windows의 npm은 배치 파일이라 셸을 거친다. 인수는 모두 이 파일이 만든 경로와 글자다. */
const npm = (args, cwd) => call("npm", args, { cwd, shell: windows, maxBuffer: 1 << 26 });
const KINDS = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };

const test = base.extend({
  /** 패키지를 설치한 앱의 폴더. 시험 파일에서 한 번만 만든다. */
  app: [async ({}, use) => {
    const home = await realpath(await mkdtemp(join(tmpdir(), "omgr-package-")));
    const app = join(home, "app");
    await mkdir(app);
    const { stdout } = await npm(["pack", "--ignore-scripts", "--json", "--pack-destination", home], root);
    const packed = JSON.parse(stdout);
    // npm의 판에 따라 배열이거나 이름으로 찾는 객체다.
    const [{ filename }] = Object.values(packed);
    await writeFile(join(app, "package.json"), JSON.stringify({ name: "app", private: true, type: "module" }));
    await npm(["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "--legacy-peer-deps", join("..", filename)], app);
    await use(app);
    await rm(home, { recursive: true, force: true });
  }, { scope: "worker", timeout: 60_000 }],
  /** 앱의 폴더만 내주는 서버의 주소 */
  site: async ({ app }, use) => {
    const server = createServer(async (request, response) => {
      const path = join(app, decodeURIComponent(new URL(request.url, "http://localhost").pathname));
      const body = path.startsWith(app + sep) ? await readFile(path).catch(() => null) : null;
      response.writeHead(body ? 200 : 404, { "content-type": KINDS[extname(path)] ?? "application/octet-stream" }).end(body);
    });
    await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    await use(`http://127.0.0.1:${server.address().port}`);
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  },
});

test("공개한 모든 경로의 파일이 패키지에 들고 시험과 예제는 들지 않는다", async ({ app }) => {
  const at = join(app, "node_modules", "omgr");
  const files = Object.values(entries).flatMap((entry) => (typeof entry === "string" ? [entry] : Object.values(entry)));
  expect(files.filter((file) => !existsSync(join(at, file)))).toEqual([]);
  expect(["crates", "examples", "tests", "dist/test"].filter((name) => existsSync(join(at, name)))).toEqual([]);
  // WebAssembly에 든 라이브러리의 고지를 함께 나눠 준다.
  const notices = await readFile(join(at, "dist", "THIRD-PARTY-NOTICES.txt"), "utf8");
  for (const name of ["encoding_rs", "wasm-bindgen", "zip", "Rust standard library"]) expect(notices).toMatch(new RegExp(`^${name} .*\\(`, "m"));
  // 공개하는 파일이므로 빌드한 컴퓨터의 경로를 담지 않는다. 엄격한 보안 정책이 막는 eval도 쓰지 않는다.
  const all = (await readdir(join(at, "dist"), { recursive: true, withFileTypes: true })).filter((item) => item.isFile());
  const texts = await Promise.all(all.map(async (item) => [item.name, await readFile(join(item.parentPath, item.name), "latin1")]));
  const having = (pattern, kind = "") => texts.filter(([name, text]) => name.endsWith(kind) && pattern.test(text)).map(([name]) => name);
  expect(texts.length).toBeGreaterThan(30);
  expect(having(/\/(?:Users|home|Volumes|private\/(?:tmp|var))\/|[A-Z]:\\\\?Users|index\.crates\.io-/)).toEqual([]);
  expect(having(/\beval\s*\(|\bFunction\s*\(/, ".js")).toEqual([]);
  // 서버에서 그리는 앱은 브라우저가 없는 곳에서도 모듈을 읽는다.
  await writeFile(join(app, "read.js"), 'const read = await Promise.all(["omgr", "omgr/charts", "omgr/devtools"].map((name) => import(name)));\nconsole.log(read.map((item) => ["createGrid", "createChart", "attachDevtools"].filter((name) => name in item).join()).join(" "));\n');
  const { stdout } = await call(process.execPath, ["read.js"], { cwd: app });
  expect(stdout.trim()).toBe("createGrid createChart attachDevtools");
});

test("설치한 앱에서 모든 경로의 타입을 읽는다", async ({ app }) => {
  const modules = join(app, "node_modules");
  const peers = [["frameworks", ["react", "react-dom", "@types/react", "@types/react-dom", "vue", "svelte", "echarts"]], ["angular", ["@angular/core"]]];
  for (const [example, names] of peers) {
    for (const name of names) {
      await mkdir(dirname(join(modules, name)), { recursive: true });
      await symlink(join(root, "examples", example, "node_modules", name), join(modules, name), windows ? "junction" : "dir");
    }
  }
  const names = Object.keys(entries).filter((name) => !/\.(css|json)$/.test(name)).map((name) => name.replace(".", "omgr"));
  await writeFile(join(app, "app.ts"), `${names.map((name, index) => `import * as m${index} from "${name}";`).join("\n")}
import { createGrid, type GridOptions } from "omgr";
const options: GridOptions<{ id: string }> = { rowKey: "id", rows: [{ id: "1" }], columns: [{ key: "id", title: "번호" }] };
export const grid = createGrid(document.body, options);
// @ts-expect-error 열에는 제목이 있어야 한다. 타입이 any로 풀렸으면 이 줄이 걸린다.
export const wrong: GridOptions<{ id: string }> = { rowKey: "id", rows: [], columns: [{ key: "id" }] };
export const used = [${names.map((_, index) => `m${index}`).join(", ")}];
`);
  for (const [module, resolution] of [["nodenext", "nodenext"], ["esnext", "bundler"]]) {
    await writeFile(join(app, "tsconfig.json"), JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, module, moduleResolution: resolution, target: "es2023", lib: ["es2023", "dom", "dom.iterable"], types: [], skipLibCheck: true },
      files: ["app.ts"],
    }));
    const failure = await call(process.execPath, [join(root, "tests/e2e/node_modules/typescript/bin/tsc"), "-p", app], { cwd: app }).then(() => null, ({ stdout }) => stdout);
    expect(failure, resolution).toBeNull();
  }
});

test("설치한 패키지만으로 표, 파일 작업자, 수식과 모양을 불러온다", async ({ page, app, site }) => {
  const missing = [];
  page.on("response", (response) => { if (!response.ok() && !response.url().endsWith("/favicon.ico")) missing.push(response.url()); });
  const at = (name) => `/node_modules/omgr/${entries[name].default}`;
  await writeFile(join(app, "index.html"), `<!DOCTYPE html><html lang="ko"><meta charset="utf-8"><title>앱</title>
<link rel="stylesheet" href="/node_modules/omgr/${entries["./omgr.css"]}">
<script type="importmap">${JSON.stringify({ imports: { omgr: at("."), "omgr/charts": at("./charts"), "omgr/devtools": at("./devtools") } })}</script>
<main id="box"></main>
<script type="module">
  import { createGrid } from "omgr";
  import "omgr/charts";
  import "omgr/devtools";
  window.grid = await createGrid(document.querySelector("#box"), {
    rows: [{ id: "1", qty: 2 }, { id: "2", qty: 3 }], rowKey: "id", label: "주문",
    columns: [{ key: "id", title: "번호" }, { key: "qty", title: "수량", type: "number" }, { key: "twice", title: "두 배", type: "number", formula: "=[수량]*2" }],
    exporting: { formats: ["xlsx"] },
  });
</script></html>`);
  await page.goto(`${site}/index.html`);
  const row = page.locator('tr[data-key="2"]');
  await expect(row).toContainText("6");
  expect(await page.locator("omgr-grid").evaluate((element) => getComputedStyle(element.querySelector("table")).borderCollapse)).not.toBe("");
  await page.evaluate(() => window.grid.openExport());
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "파일 만들기" }).click()]);
  expect((await readFile(await file.path())).subarray(0, 2).toString()).toBe("PK");
  expect(missing).toEqual([]);
});
