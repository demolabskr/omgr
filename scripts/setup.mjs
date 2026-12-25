// 전체 검사에 필요한 것을 받는다. Rust 도구 모음은 rust-toolchain.toml에 적힌 판을 rustup이 스스로 받는다.
//   npm run setup                  시험과 예제의 의존성, Chromium
//   npm run setup -- --browsers    Firefox와 WebKit까지
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";
const engines = process.argv.includes("--browsers") ? ["chromium", "firefox", "webkit"] : ["chromium"];

/** Windows의 npm과 npx는 배치 파일이라 셸을 거쳐야 실행된다. 인수는 모두 이 파일에 적힌 글자다. */
function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: join(root, cwd), stdio: "inherit", shell: windows });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cwd}: ${command} ${args.join(" ")}`))));
  });
}

try {
  await Promise.all([
    // 여기서 받자마자 빌드하지 않는다. 빌드는 검사할 때 한다.
    run("npm", ["ci", "--ignore-scripts"], "."),
    ...["tests/e2e", "examples/frameworks", "examples/angular"].map((cwd) => run("npm", ["ci"], cwd)),
  ]);
  // Linux에서는 브라우저가 쓰는 시스템 라이브러리도 함께 받는다.
  await run("npx", ["playwright", "install", ...(process.platform === "linux" && process.env.CI ? ["--with-deps"] : []), ...engines], "tests/e2e");
  console.log("\n준비했습니다. npm run check로 전체 검사를 실행하세요.");
} catch (error) {
  console.error(`\n준비 실패: ${error.message}`);
  process.exitCode = 1;
}
