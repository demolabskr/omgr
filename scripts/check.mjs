// 전체 검사. 서로 기다릴 필요가 없는 검사는 동시에 실행한다.
//   npm run setup          처음 한 번: 시험과 예제의 의존성, 시험용 브라우저
//   npm run check:browsers  위의 검사를 마친 뒤 같은 브라우저 시험을 Firefox와 WebKit에서도 돌린다
//   npm run check          형식, 린트, Rust 시험, 배포 빌드, 타입과 브라우저 시험
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";
const cargo = windows ? "cargo" : "./cargo.sh";
const e2e = join(root, "tests", "e2e");
const frameworks = join(root, "examples", "frameworks");
const angular = join(root, "examples", "angular");

function run(name, command, args, options = {}) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    // Windows의 npx는 배치 파일이라 셸을 거쳐야 실행된다.
    const child = spawn(command, args, { cwd: root, shell: command.endsWith(".cmd"), ...options });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      console.log(`\n== ${name}: ${code === 0 ? "통과" : "실패"} (${seconds}초)\n${output.trimEnd()}`);
      if (code === 0) resolve(output);
      else reject(new Error(name));
    });
  });
}

async function all(checks) {
  const failed = (await Promise.allSettled(checks)).filter((item) => item.status === "rejected");
  if (failed.length) throw new Error(failed.map((item) => item.reason.message).join(", "));
}

try {
  if (!existsSync(join(e2e, "node_modules"))) throw new Error("먼저 npm run setup을 실행하세요.");
  if (![frameworks, angular].every((at) => existsSync(join(at, "node_modules")))) throw new Error("먼저 npm run setup을 실행하세요.");
  const metadata = JSON.parse(await new Promise((resolve, reject) => {
    const child = spawn(cargo, ["metadata", "--format-version", "1", "--no-deps", "--locked"], { cwd: root });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", () => resolve(output));
  }));
  const target = metadata.target_directory;
  const server = join(target, "debug", windows ? "omgr-example-orders.exe" : "omgr-example-orders");
  await all([
    run("형식", cargo, ["fmt", "--all", "--check"]),
    run("린트", cargo, ["clippy", "--workspace", "--all-targets", "--locked", "--target-dir", join(target, "clippy"), "--", "-D", "warnings"]),
    run("JavaScript 린트", process.execPath, [join(e2e, "node_modules", "eslint", "bin", "eslint.js"), "."]),
    run("Rust 시험", cargo, ["test", "--workspace", "--locked"]).then(() =>
      run("예제 서버 빌드", cargo, ["build", "-p", "omgr-example-orders", "--locked"])),
    run("JavaScript 시험", process.execPath, ["--test", "crates/omgr-web/js/test/*.test.js", "bench/test/*.test.js"]),
    run("배포 빌드", process.execPath, ["scripts/build.mjs", "--examples"]),
  ]);
  const npx = windows ? "npx.cmd" : "npx";
  // 묶은 예제를 브라우저 시험이 연다.
  await run("React, Vue와 Svelte 예제 묶기", npx, ["vite", "build", "--logLevel", "warn"], { cwd: frameworks });
  await run("Angular 예제 컴파일", npx, ["ngc", "-p", "."], { cwd: angular });
  await run("Angular 예제 묶기", npx, ["vite", "build", "--logLevel", "warn"], { cwd: angular });
  await all([
    run("프레임워크 타입", npx, ["tsc", "-p", "."], { cwd: frameworks }),
    run("타입", npx, ["tsc", "-p", "."], { cwd: e2e }),
    run("브라우저 시험", npx, ["playwright", "test"], { cwd: e2e, env: { ...process.env, OMGR_SERVER: server } }),
  ]);
  if (process.argv.includes("--browsers")) {
    await all(["firefox", "webkit"].map((engine) =>
      run(`브라우저 시험 (${engine})`, npx, ["playwright", "test"], { cwd: e2e, env: { ...process.env, OMGR_SERVER: server, OMGR_BROWSER: engine } })));
  }
  console.log("\n모든 검사를 통과했습니다.");
} catch (error) {
  console.error(`\n검사 실패: ${error.message}`);
  process.exitCode = 1;
}
