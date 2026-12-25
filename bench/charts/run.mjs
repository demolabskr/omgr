// ECharts를 직접 부르는 방식과 Charming을 거치는 방식을 같은 막대 차트로 견준다.
//   node bench/charts/run.mjs --charming 폴더 [--repeat 60]
// 폴더에는 bench/charts/charming을 wasm32로 빌드하고 `wasm-bindgen --target web`으로 만든 파일이 있어야 한다.
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const { values: given } = parseArgs({ options: { charming: { type: "string" }, repeat: { type: "string", default: "60" } } });
if (!given.charming) throw new Error("--charming에 빌드한 폴더를 적으세요.");
const TYPES = { ".js": "text/javascript", ".wasm": "application/wasm" };
const places = { engine: join(root, "examples/frameworks/node_modules/echarts/dist"), charming: resolve(given.charming) };

const server = createServer((request, response) => {
  const [, place, name] = new URL(request.url, "http://127.0.0.1").pathname.split("/");
  if (!place || place === "strict") {
    // 엄격한 보안 정책에서도 그려지는지 본다. WebAssembly는 허용한다.
    const policy = place === "strict" ? { "content-security-policy": "script-src 'self' 'wasm-unsafe-eval'" } : {};
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", ...policy }).end('<!doctype html><script src="/engine/echarts.min.js"></script><div id="place"></div>');
    return;
  }
  const file = Object.hasOwn(places, place) ? resolve(places[place], name ?? "") : null;
  if (!file?.startsWith(places[place] + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) return void response.writeHead(404).end();
  response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}`;

const { chromium } = createRequire(join(root, "tests/e2e/package.json"))("@playwright/test");
const browser = await chromium.launch({ args: ["--enable-precise-memory-info", "--js-flags=--expose-gc"] });

/** 화면에서 돈다. 두 방식에 같은 자료와 같은 크기를 준다. */
async function trial({ way, count, repeat }) {
  const place = document.querySelector("#place");
  place.style.cssText = "width:640px;height:320px";
  const names = Array.from({ length: count }, (_, at) => `항목 ${at + 1}`);
  const valuesOf = (turn) => names.map((_, at) => ((at * 37 + turn * 11) % 100) + 1);
  const option = (values) => ({
    animation: false, grid: { left: 60, right: 10, top: 10, bottom: 30 }, xAxis: { type: "category", data: names }, yAxis: { type: "value" }, series: [{ type: "bar", data: values }],
  });
  const frame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
  // 다음 화면을 기다리는 시간은 두 방식이 같으므로 빼고, 그리기까지 바로 끝내게 해서 잰다.
  const time = async (run) => {
    const from = performance.now();
    run();
    window.echarts.getInstanceByDom(place).getZr().flush();
    const took = performance.now() - from;
    await frame();
    return took;
  };
  const middle = (list) => list.sort((one, other) => one - other)[Math.floor(list.length / 2)];

  let ways;
  const started = performance.now();
  if (way === "charming") {
    const path = "/charming/omgr_charming_trial.js";
    const lib = await import(path);
    const { memory } = await lib.default();
    ways = { draw: (values) => lib.draw("place", names, Float64Array.from(values)), update: (drawn, values) => drawn.update(names, Float64Array.from(values)), convert: (values) => lib.convert(names, Float64Array.from(values)), memory: () => memory.buffer.byteLength };
  } else {
    ways = {
      draw(values) { const chart = window.echarts.init(place, null, { width: 640, height: 320 }); chart.setOption(option(values)); return chart; },
      update: (chart, values) => chart.setOption(option(values)), convert: (values) => JSON.stringify(option(values)).length, memory: () => 0,
    };
  }
  const ready = performance.now() - started;
  const clear = () => window.echarts.getInstanceByDom(place)?.dispose();
  const [first, update, convert] = [[], [], []];
  for (let turn = 0; turn < repeat; turn += 1) {
    let drawn;
    first.push(await time(() => { drawn = ways.draw(valuesOf(turn)); }));
    update.push(await time(() => ways.update(drawn, valuesOf(turn + 1))));
    const from = performance.now();
    for (let at = 0; at < 20; at += 1) ways.convert(valuesOf(turn));
    convert.push((performance.now() - from) / 20);
    clear();
  }
  // 만들고 치우기를 되풀이해도 클릭이 한 번만 오는지, 앞선 차트가 남는지 본다.
  let clicks = 0;
  for (let turn = 0; turn < 30; turn += 1) {
    ways.draw(valuesOf(turn));
    window.echarts.getInstanceByDom(place).on("click", () => { clicks += 1; });
    if (turn < 29) clear();
  }
  window.echarts.getInstanceByDom(place).trigger("click", {});
  const left = place.querySelectorAll("canvas").length;
  clear();
  window.gc?.();
  return { ready, first: middle(first), update: middle(update), convert: middle(convert), wasmMemory: ways.memory(), heap: performance.memory.usedJSHeapSize, clicks, left };
}

const results = [];
for (const count of [10, 200]) {
  for (const way of ["direct", "charming"]) {
    const page = await browser.newPage();
    await page.goto(url);
    results.push({ way, count, ...(await page.evaluate(trial, { way, count, repeat: Number(given.repeat) })) });
    await page.close();
  }
}
const strict = {};
for (const way of ["direct", "charming"]) {
  const page = await browser.newPage();
  await page.goto(`${url}/strict`);
  strict[way] = await page.evaluate(trial, { way, count: 10, repeat: 1 }).then(() => "그림", (error) => String(error.message).split("\n")[0].slice(0, 200));
  await page.close();
}
const size = (file) => { const bytes = readFileSync(file); return { bytes: bytes.length, gzip: gzipSync(bytes).length }; };
console.table(results.map((row) => Object.fromEntries(Object.entries(row).map(([name, value]) => [name, typeof value === "number" ? Math.round(value * 1000) / 1000 : value]))));
console.log("엄격한 보안 정책:", strict);
console.log("추가 전송 크기:", { wasm: size(join(places.charming, "omgr_charming_trial_bg.wasm")), js: size(join(places.charming, "omgr_charming_trial.js")) });
await browser.close();
server.close();
