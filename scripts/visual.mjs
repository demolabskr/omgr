// 화면을 기준 이미지와 비교한다.
//   npm run visual                 비교. 다르면 기준, 지금과 차이를 tests/visual/output에 남긴다.
//   npm run visual -- --update     지금 화면을 새 기준으로 삼는다.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";
const cargo = windows ? "cargo" : "./cargo.sh";
const e2e = join(root, "tests", "e2e");

/** 화면에 결과를 바로 보이고 `quiet`면 모아서 돌려준다. */
function run(command, args, { quiet = false, ...options } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: ["ignore", quiet ? "pipe" : "inherit", "inherit"], ...options });
    let output = "";
    child.stdout?.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(output) : reject(new Error(`${command} 실패`))));
  });
}

try {
  if (!existsSync(join(e2e, "node_modules"))) throw new Error("먼저 tests/e2e에서 npm ci와 npx playwright install chromium을 실행하세요.");
  if (!existsSync(join(root, "dist", "index.js"))) throw new Error("먼저 npm run build를 실행하세요.");
  await run(cargo, ["build", "-p", "omgr-example-orders", "--locked"]);
  const { target_directory: target } = JSON.parse(await run(cargo, ["metadata", "--format-version", "1", "--no-deps", "--locked"], { quiet: true }));
  const server = join(target, "debug", windows ? "omgr-example-orders.exe" : "omgr-example-orders");
  const update = process.argv.includes("--update") ? ["--update-snapshots"] : [];
  await run(windows ? "npx.cmd" : "npx", ["playwright", "test", "-c", join(root, "tests", "visual", "playwright.config.mjs"), ...update], { cwd: e2e, env: { ...process.env, OMGR_SERVER: server } });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
