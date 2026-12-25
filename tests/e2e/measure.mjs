// WebAssembly 경계의 비용을 잰다. 빌드한 dist와 예제 서버로 실행하며 1분 안에 끝난다.
//   OMGR_SERVER=<예제 서버 실행 파일> node measure.mjs
// WebAssembly 경계 비용을 같은 결과를 내는 JavaScript와 비교한다. 성능 목표나 보장이 아니다.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const child = spawn(process.env.OMGR_SERVER, ["--port", "0", "--root", root], { stdio: ["ignore", "pipe", "inherit"] });
const server = await new Promise((resolve) => createInterface({ input: child.stdout }).once("line", (line) => resolve(line.trim())));
const browser = await chromium.launch();

const summary = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (rate) => Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * rate))].toFixed(4));
  return { 표본: sorted.length, 중앙값ms: at(0.5), 느린5퍼센트ms: at(0.95) };
};
const size = (path) => {
  const body = readFileSync(join(root, "dist", path));
  return { KB: Number((body.length / 1024).toFixed(1)), gzipKB: Number((gzipSync(body).length / 1024).toFixed(1)) };
};

const first = [];
for (let count = 0; count < 15; count += 1) {
  // 새 컨텍스트마다 HTTP 캐시가 비어 있다.
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(server);
  await page.locator("omgr-grid tbody tr[data-key]").first().waitFor();
  first.push(await page.evaluate(() => performance.now()));
  await context.close();
}

const page = await browser.newPage();
await page.goto(server);
const boundary = await page.evaluate(async () => {
  const { default: init, GridCore } = await import("/dist/wasm/omgr_web.js");
  const load = [];
  for (let count = 0; count < 15; count += 1) {
    const start = performance.now();
    const bytes = await (await fetch("/dist/wasm/omgr_web_bg.wasm", { cache: "no-store" })).arrayBuffer();
    await WebAssembly.compile(bytes);
    load.push(performance.now() - start);
  }
  await init();
  const cases = {};
  for (const pageSize of [30, 500]) {
    const keys = Array.from({ length: pageSize }, (_, index) => `ord-${String(index + 1).padStart(4, "0")}`);
    const config = {
      columns: [{ key: "code", sortable: true, exportable: true }], filters: [], pageSize, pageSizes: [30, 500],
      defaultSort: null, permissions: { read: true, detail: true, copy: true, export: true },
      exportConnected: true, detailConnected: true, approvalConnected: false,
    };
    const core = new GridCore(JSON.stringify(config));
    const state = { request: 0, selected: new Set() };
    const wasm = [];
    const script = [];
    // 한 번은 타이머 정밀도보다 짧다. 50번씩 묶어 재고 한 번 평균을 표본으로 쓴다.
    const batch = 50;
    for (let count = 0; count < 110; count += 1) {
      let left;
      let right;
      let start = performance.now();
      for (let step = 0; step < batch; step += 1) {
        const { requestId } = JSON.parse(core.beginLoad());
        core.acceptPage(requestId, JSON.stringify({ keys, total: 1250, page: 1, pageSize, resultId: "r", columns: null, permissions: null }));
        core.toggleRow(keys[step % 30]);
        left = JSON.parse(core.snapshot());
      }
      wasm.push((performance.now() - start) / batch);

      start = performance.now();
      for (let step = 0; step < batch; step += 1) {
        state.request += 1;
        const valid = keys.every((key) => typeof key === "string" && key) && new Set(keys).size === keys.length;
        const key = keys[step % 30];
        if (!state.selected.delete(key)) state.selected.add(key);
        right = { valid, pageSelected: keys.map((item) => state.selected.has(item)), selectedCount: state.selected.size };
      }
      script.push((performance.now() - start) / batch);
      if (left.selectedCount !== right.selectedCount || left.pageSelected.some((value, index) => value !== right.pageSelected[index])) {
        throw new Error("두 방식의 결과가 다릅니다.");
      }
    }
    // 처음 10묶음은 최적화 전이므로 뺀다.
    cases[pageSize] = { wasm: wasm.slice(10), script: script.slice(10) };
    core.free();
  }
  return { load, cases };
});
const isolated = await page.evaluate(() => crossOriginIsolated);
const version = browser.version();
await browser.close();
child.kill();

console.log(JSON.stringify({
  환경: { 기기: cpus()[0].model, 운영체제: `${process.platform} ${release()}`, 브라우저: `Chromium ${version} 헤드리스`, 네트워크: "같은 기기", 타이머정밀도: isolated ? "5µs" : "100µs" },
  크기: { "omgr_web_bg.wasm": size("wasm/omgr_web_bg.wasm"), "omgr_web.js": size("wasm/omgr_web.js") },
  "빈 캐시에서 첫 행까지": summary(first),
  "모듈 받기와 컴파일": summary(boundary.load),
  "조회 반영, 한 행 선택, 상태 읽기": Object.fromEntries(
    Object.entries(boundary.cases).map(([rows, value]) => [`${rows}행`, { WebAssembly: summary(value.wasm), JavaScript: summary(value.script) }]),
  ),
}, null, 2));
