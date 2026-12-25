// Rust 핵심 로직을 WebAssembly로 빌드하고 dist/에 배포 파일을 모은다.
// 필요한 것: Node와 rustup. wasm-bindgen은 Cargo.lock과 같은 버전이 없으면 빌드 폴더 안에 설치한다.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";
const cargo = (args, options = {}) =>
  execFileSync(windows ? "cargo" : "./cargo.sh", args, { cwd: root, stdio: "inherit", ...options });
const read = (args) => cargo(args, { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", maxBuffer: 1 << 26 });

const metadata = JSON.parse(read(["metadata", "--format-version", "1", "--locked"]));
const target = metadata.target_directory;
const version = metadata.packages.find((item) => item.name === "wasm-bindgen").version;

function findBindgen() {
  const local = join(target, "tools", "bin", windows ? "wasm-bindgen.exe" : "wasm-bindgen");
  for (const command of [local, "wasm-bindgen"]) {
    try {
      const found = execFileSync(command, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      if (found.trim() === `wasm-bindgen ${version}`) return command;
    } catch {
      // 없는 명령이면 다음 위치를 본다.
    }
  }
  console.log(`wasm-bindgen ${version}을 빌드 폴더에 설치합니다.`);
  cargo(["install", "wasm-bindgen-cli", "--version", version, "--locked", "--root", join(target, "tools")]);
  return local;
}

const bindgen = findBindgen();
/** 저장소의 예제까지 빌드한다. 패키지로 설치할 때는 만들지 않는다. */
const examples = process.argv.includes("--examples");
/** 파일 엔진과 수식 엔진은 따로 두어 처음 쓸 때만 내려받는다. */
const MODULES = ["omgr_web", "omgr_file_web", "omgr_formula_web"];
cargo(["build", ...[...MODULES, ...(examples ? ["omgr_example_filter"] : [])].flatMap((name) => ["-p", name.replaceAll("_", "-")]), "--target", "wasm32-unknown-unknown", "--release", "--locked"]);

// 빌드가 끝난 뒤에만 dist를 바꿔 실패한 빌드가 기존 결과를 망가뜨리지 않게 한다.
const next = join(root, "dist.next");
const dist = join(root, "dist");
rmSync(next, { recursive: true, force: true });
mkdirSync(next);
const bind = (name, at) => execFileSync(
  bindgen,
  ["--target", "web", "--remove-name-section", "--remove-producers-section", "--out-dir", at, join(target, "wasm32-unknown-unknown", "release", `${name}.wasm`)],
  { stdio: "inherit" },
);
for (const name of MODULES) bind(name, join(next, "wasm"));
if (examples) bind("omgr_example_filter", join(root, "examples", "filter-plugin", "pkg"));
cpSync(join(root, "crates", "omgr-web", "js"), next, {
  recursive: true,
  filter: (source) => !/[\\/]test$/.test(source),
});
cpSync(join(root, "LICENSE"), join(next, "LICENSE"));
if (existsSync(dist)) rmSync(dist, { recursive: true });
renameSync(next, dist);
const sizes = MODULES.map((name) => `${name} ${(readFileSync(join(dist, "wasm", `${name}_bg.wasm`)).length / 1024).toFixed(1)}KB`);
console.log(`dist 준비 완료. WebAssembly ${sizes.join(", ")}`);
