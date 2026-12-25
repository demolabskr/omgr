// Rust 핵심 로직을 WebAssembly로 빌드하고 dist/에 배포 파일을 모은다.
// 필요한 것: Node, rustup과 `npm install`이 받는 esbuild. wasm-bindgen은 Cargo.lock과 같은 버전이 없으면 빌드 폴더 안에 설치한다.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { notices } from "./notices.mjs";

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
/** 패닉 문구에 남는 소스의 위치에서 빌드한 컴퓨터의 경로를 뺀다. 어디서 빌드해도 결과가 같아진다. 겹치면 뒤의 것을 쓴다. */
const places = [...new Set(metadata.packages.filter((item) => item.source?.startsWith("registry+")).map((item) => dirname(dirname(item.manifest_path))))].map((at) => [at, "/cargo"]);
const given = process.env.CARGO_ENCODED_RUSTFLAGS?.split("\x1f") ?? process.env.RUSTFLAGS?.split(" ") ?? [];
const flags = [...given, ...[...places, [root, "/omgr"], [target, "/target"]].map(([from, to]) => `--remap-path-prefix=${from}=${to}`)].filter(Boolean);
cargo(["build", ...[...MODULES, ...(examples ? ["omgr_example_filter"] : [])].flatMap((name) => ["-p", name.replaceAll("_", "-")]), "--target", "wasm32-unknown-unknown", "--release", "--locked"], { env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f") } });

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

const js = join(root, "crates", "omgr-web", "js");
/** 앱이 부르는 파일. 함께 쓰는 부분은 나눠 두므로 여러 개를 불러도 한 번만 받는다. */
const ENTRIES = ["index", "charts", "devtools", "binding"];
/** 앱의 프레임워크와 만나는 얇은 연결. 앱의 도구가 처리하도록 묶지 않는다. */
const ADAPTERS = ["react.js", "vue.js", "svelte.js", "angular.js", "OmgrGrid.svelte"];
const shared = {
  absWorkingDir: js, outdir: next, bundle: true, format: "esm", minify: true, sourcemap: true, charset: "utf8", logLevel: "warning",
  // docs/support.md의 브라우저와 맞춘다.
  target: ["chrome114", "edge114", "safari17.4", "firefox125"],
  // WebAssembly는 옆에 따로 두고 처음 쓸 때 받는다.
  external: ["./wasm/*"],
};
await Promise.all([
  build({ ...shared, entryPoints: ENTRIES.map((name) => `${name}.js`), splitting: true, chunkNames: "shared-[hash]" }),
  // 작업자는 따로 불러오므로 화면의 파일과 나눠 쓰지 않는다.
  build({ ...shared, entryPoints: ["file-worker.js"] }),
]);
for (const name of [...ADAPTERS, "omgr.css", ...readdirSync(js).filter((file) => file.endsWith(".d.ts"))]) cpSync(join(js, name), join(next, name));
cpSync(join(root, "crates", "omgr-web", "schema"), join(next, "schema"), { recursive: true });
cpSync(join(root, "LICENSE"), join(next, "LICENSE"));
const used = JSON.parse(read(["metadata", "--format-version", "1", "--locked", "--filter-platform", "wasm32-unknown-unknown"]));
const sysroot = execFileSync("rustc", ["--print", "sysroot"], { cwd: root, encoding: "utf8" }).trim();
writeFileSync(join(next, "THIRD-PARTY-NOTICES.txt"), notices(used, { roots: MODULES.map((name) => name.replaceAll("_", "-")), sysroot }));
if (existsSync(dist)) rmSync(dist, { recursive: true });
renameSync(next, dist);
const sizes = MODULES.map((name) => `${name} ${(readFileSync(join(dist, "wasm", `${name}_bg.wasm`)).length / 1024).toFixed(1)}KB`);
const scripts = readdirSync(dist).filter((name) => extname(name) === ".js");
console.log(`dist 준비 완료. JavaScript ${scripts.length}개, WebAssembly ${sizes.join(", ")}`);
