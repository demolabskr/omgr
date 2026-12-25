// 수식의 다섯 목표를 네이티브와 WebAssembly, 실수와 십진수로 잰다.  npm run bench:formulas -- --repeat 5
//   --native 파일   `cargo build --release -p omgr-formula --example speed`로 만든 실행 파일. 없으면 네이티브는 미측정이다
//   --out 파일      결과 JSON을 둘 곳
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, platform } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { median } from "./report.js";

/** 부분 재계산은 1ms보다 짧아 소수 둘째 자리까지 적는다. */
const round = (value) => (Number.isFinite(value) ? Math.round(value * 100) / 100 : null);

const here = fileURLToPath(import.meta.url);
const root = join(dirname(here), "..");
/** 종류, 수식의 수와 목표(ms) */
const GOALS = [["full", 10_000, 100], ["full", 100_000, 1_000], ["full", 1_000_000, 10_000], ["partial", 100, 16], ["partial", 1_000, 100]];
const OTHERS = 10_000;

const quantity = (at) => (at % 9) + 1;
// 두 방식에서 모두 정확히 나타낼 수 있는 단가
const price = (at) => 1000 + (at % 5) * 0.25;
const valueOf = (value) => (typeof value === "object" && value !== null ? Number(value.decimal ?? Number.NaN) : value);

/** 화면이 쓰는 길 그대로 JSON으로 넘긴다. `calculate`는 엔진 안의 계산만, `total`은 넘기고 받는 시간까지다. */
function runWasm({ FormulaSheet }, kind, count, decimal) {
  const settings = JSON.stringify({ strict: false, coerce: false, extend: false, rounding: "halfUp", functions: null, limits: {} });
  const sheet = new FormulaSheet(settings);
  const partial = kind === "partial";
  const rows = partial ? OTHERS : count;
  const column = (key, more = {}) => ({ key, title: key, decimal, ...more });
  const keys = Array.from({ length: rows }, (_, at) => `r${at}`);
  const begun = performance.now();
  sheet.setColumns(JSON.stringify([column("a"), column("b"), column("c", { formula: "=[a]*[b]" }), ...(partial ? [column("rate"), column("d")] : [])]));
  const target = [{ rows: ["r0"], columns: ["rate"] }];
  const formulas = partial ? Array.from({ length: count }, (_, at) => [at, "d", "=$D$1*[a]", target]) : [];
  sheet.load(JSON.stringify(keys), JSON.stringify(["a", "b", ...(partial ? ["rate"] : [])]), JSON.stringify([keys.map((_, at) => quantity(at)), keys.map((_, at) => price(at)), ...(partial ? [[2]] : [])]), JSON.stringify(formulas));
  if (partial) sheet.recalculate();
  const load = performance.now() - begun;
  const started = performance.now();
  if (partial) sheet.apply(JSON.stringify([{ key: "r0", column: "rate", value: 3 }]));
  const { cells, elapsed, stopped } = JSON.parse(sheet.recalculate());
  const total = performance.now() - started;
  sheet.free();
  const sum = cells.reduce((all, [, , value]) => all + valueOf(value), 0);
  let wanted = 0;
  for (let at = 0; at < count; at += 1) wanted += quantity(at) * (partial ? 3 : price(at));
  return { load, calculate: elapsed, total, cells: cells.length, right: !stopped && sum === wanted && cells.length === count };
}

/** 시나리오마다 새 프로세스에서 재서 앞의 메모리가 섞이지 않게 한다. */
async function child([kind, count, mode, repeat]) {
  const engine = await import(join(root, "dist", "wasm", "omgr_formula_web.js"));
  const wasm = engine.initSync({ module: readFileSync(join(root, "dist", "wasm", "omgr_formula_web_bg.wasm")) });
  const runs = Array.from({ length: Number(repeat) }, () => runWasm(engine, kind, Number(count), mode === "decimal"));
  const list = (name) => runs.map((run) => run[name]);
  console.log(JSON.stringify({ load: list("load"), calculate: list("calculate"), total: list("total"), cells: runs[0].cells, right: runs.every(({ right }) => right), memory: wasm.memory.buffer.byteLength }));
}

function measure(command, args) {
  // macOS의 time만 최대 메모리를 바이트로 알려 준다.
  const timed = platform() === "darwin";
  const { status, stdout, stderr } = spawnSync(timed ? "/usr/bin/time" : command, timed ? ["-l", command, ...args] : args, { encoding: "utf8", maxBuffer: 1 << 26 });
  if (status !== 0) return { failed: stderr.trim().split("\n")[0] };
  const memory = Number(/(\d+)\s+maximum resident set size/.exec(stderr)?.[1]) || null;
  return { memory, ...JSON.parse(stdout) };
}

function main() {
  const { values: { repeat, native, out } } = parseArgs({ options: { repeat: { type: "string", default: "5" }, native: { type: "string" }, out: { type: "string" } } });
  const results = [];
  for (const [kind, count, goal] of GOALS) {
    for (const mode of ["float", "decimal"]) {
      for (const engine of ["native", "wasm"]) {
        const given = [kind, String(count), mode, repeat];
        const usable = engine === "wasm" || (native && existsSync(native));
        const found = !usable ? { failed: "미측정" } : engine === "native" ? measure(native, given) : measure(process.execPath, [here, "--child", ...given]);
        const time = found.failed ? null : median(found.calculate);
        // 틀린 결과는 빨라도 달성이 아니다.
        const verdict = found.failed ? found.failed : !found.right ? "정확성 실패" : time <= goal ? "달성" : "미달";
        results.push({ kind, count, goal, mode, engine, verdict, time: round(time), slowest: found.failed ? null : round(Math.max(...found.calculate)), total: found.total ? round(median(found.total)) : null, load: found.load ? round(median(found.load)) : null, cells: found.cells ?? null, memoryMiB: found.memory ? round(found.memory / 1_048_576) : null });
      }
    }
  }
  const report = { cpu: cpus()[0]?.model ?? null, node: process.version, repeat: Number(repeat), results };
  console.table(results);
  if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  if (results.some(({ verdict }) => verdict === "정확성 실패")) process.exitCode = 1;
}

if (process.argv[2] === "--child") await child(process.argv.slice(3));
else main();
