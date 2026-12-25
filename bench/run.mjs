// 성능 측정.  npm run bench -- --rows 100000,1000000 --repeat 5 --mode local
//   --compare A.json B.json   두 결과를 나란히 본다
//   --serve                   측정 화면을 연다
//   --dist 폴더, --out 폴더   측정할 배포 파일과 결과를 둘 곳. 결과에는 남기지 않는다
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { parseArgs } from "./data.js";
import { compare, createSteps, finishStep, formatCompare, formatSteps, noteStep, startStep } from "./report.js";

const bench = dirname(fileURLToPath(import.meta.url));
const root = join(bench, "..");
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm", ".json": "application/json",
};

function serve(dist) {
  const places = { bench: resolve(bench), dist: resolve(dist) };
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://127.0.0.1");
    if (pathname === "/") {
      response.writeHead(302, { location: "/bench/index.html" }).end();
      return;
    }
    const [, place, ...rest] = pathname.split("/");
    const base = Object.hasOwn(places, place) ? places[place] : null;
    const file = base && resolve(base, ...rest);
    if (!file?.startsWith(base + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
      response.writeHead(404).end();
      return;
    }
    // 교차 출처 격리를 해야 전체 메모리를 잴 수 있다.
    response.writeHead(200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "content-length": statSync(file).size,
      "cache-control": "no-store",
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-embedder-policy": "require-corp",
    });
    createReadStream(file).pipe(response);
  });
  return new Promise((done, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => done({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

function git() {
  const run = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    return { commit: run("rev-parse", "HEAD"), dirty: run("status", "--porcelain") !== "" };
  } catch {
    return { commit: null, dirty: null };
  }
}

function environment(config) {
  const cpu = cpus();
  return {
    version: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version,
    git: git(),
    os: { platform: platform(), release: release(), arch: arch() },
    cpu: { model: cpu[0]?.model ?? null, cores: cpu.length, memoryBytes: totalmem() },
    screen: config.viewport,
  };
}

/** 단계 하나를 새 브라우저에서 실행한다. 페이지가 죽거나 시간을 넘기면 그 단계만 실패한다. */
async function runIsolated(chromium, url, config, rows, onNote, signal) {
  const browser = await chromium.launch({ args: ["--enable-precise-memory-info"] });
  let timer;
  try {
    const context = await browser.newContext({ viewport: config.viewport, locale: "ko-KR" });
    const page = await context.newPage();
    const stopped = new Promise((_, reject) => {
      page.on("crash", () => reject(new Error("페이지가 종료됐습니다. (원인 미상)")));
      browser.on("disconnected", () => reject(new Error("브라우저가 종료됐습니다. (원인 미상)")));
      timer = setTimeout(() => reject(new Error(`시간 한도 ${config.timeoutMs / 1000}초를 넘겼습니다.`)), config.timeoutMs);
      signal.addEventListener("abort", () => reject(new Error("사용자가 중단했습니다.")), { once: true });
    });
    const work = (async () => {
      await page.exposeFunction("benchNote", onNote);
      await page.goto(`${url}/bench/index.html?worker`);
      await page.waitForFunction(() => window.bench);
      const metrics = await page.evaluate(([given, count]) => window.bench.runStep(given, count, window.benchNote), [config, rows]);
      return { metrics, browser: browser.version() };
    })();
    work.catch(() => {});
    stopped.catch(() => {});
    return await Promise.race([work, stopped]);
  } finally {
    clearTimeout(timer);
    await browser.close().catch(() => {});
  }
}

/** 첫 줄만 남긴다. 호출 위치에는 로컬 경로가 섞일 수 있다. */
const reasonOf = (error) => String(error?.message ?? "원인 미상").split("\n")[0].replace(/^page\.evaluate: /, "").slice(0, 300);

async function measure(config, { dist, out }) {
  if (!existsSync(join(dist, "wasm", "omgr_web_bg.wasm"))) throw new Error("배포 파일이 없습니다. 먼저 npm run build를 실행하세요.");
  const require = createRequire(join(root, "tests", "e2e", "package.json"));
  const { chromium } = require("@playwright/test");
  const startedAt = new Date().toISOString();
  const result = { schema: 1, startedAt, ...environment(config), browser: { name: "chromium", version: null }, config, steps: createSteps(config.rows) };
  mkdirSync(out, { recursive: true });
  const file = join(out, `${startedAt.slice(0, 19).replaceAll(":", "-")}.json`);
  // 쓰다가 꺼져도 앞선 기록이 깨지지 않게 바꿔 끼운다.
  const save = () => {
    writeFileSync(`${file}.part`, `${JSON.stringify(result, null, 2)}\n`);
    renameSync(`${file}.part`, file);
  };
  save();

  const abort = new AbortController();
  const onSignal = () => abort.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  const { server, url } = await serve(dist);
  try {
    for (let index = 0; index < config.rows.length && !abort.signal.aborted; index += 1) {
      const rows = config.rows[index];
      console.log(`${rows.toLocaleString("en-US")}행을 측정합니다.`);
      result.steps = startStep(result.steps, index);
      save();
      try {
        const done = await runIsolated(chromium, url, config, rows, (note) => {
          result.steps = noteStep(result.steps, index, note);
          save();
        }, abort.signal);
        result.browser.version = done.browser;
        result.steps = finishStep(result.steps, index, "done", { metrics: done.metrics });
      } catch (error) {
        const status = abort.signal.aborted ? "aborted" : "failed";
        result.steps = finishStep(result.steps, index, status, { reason: reasonOf(error) });
      }
      save();
    }
  } finally {
    server.close();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
  console.log(`\n${formatSteps(result)}\n\n결과: ${file}`);
  if (result.steps.some((step) => step.status !== "done")) process.exitCode = 1;
}

async function main(args) {
  const rest = [...args];
  const take = (name, count) => {
    const at = rest.indexOf(name);
    return at < 0 ? null : rest.splice(at, count + 1).slice(1);
  };
  const files = take("--compare", 2);
  if (files) {
    if (files.length !== 2) throw new Error("--compare에는 결과 파일 두 개를 줍니다.");
    const [a, b] = files.map((path) => JSON.parse(readFileSync(path, "utf8")));
    console.log(formatCompare(compare(a, b)));
    return;
  }
  const dist = resolve(take("--dist", 1)?.[0] ?? join(root, "dist"));
  const out = resolve(take("--out", 1)?.[0] ?? join(bench, "results"));
  if (take("--serve", 0)) {
    console.log(`${(await serve(dist)).url}/bench/index.html 을 여세요. Ctrl+C로 끝냅니다.`);
    return;
  }
  await measure(parseArgs(rest), { dist, out });
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
