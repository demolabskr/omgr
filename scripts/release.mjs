// 릴리스에 붙일 묶음을 만든다. 받는 쪽은 Rust와 esbuild 없이 설치하거나 dist만 꺼내 쓴다.
//   npm run release             release/omgr-<버전>.tgz와 .sha256. 버전과 같은 태그의 커밋에서만 만든다.
//   npm run release -- --try    태그와 고친 파일을 보지 않고 만들어 본다. 올리지 않는다.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";
const { name, version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

function refuse(reason) {
  console.error(reason);
  process.exit(1);
}

if (!process.argv.includes("--try")) {
  if (git("status", "--porcelain") !== "") refuse("커밋하지 않은 변경이 있습니다.");
  if (!git("tag", "--points-at", "HEAD").split("\n").includes(`v${version}`)) refuse(`지금 커밋에 v${version} 태그가 없습니다.`);
}
execFileSync(process.execPath, ["scripts/build.mjs"], { cwd: root, stdio: "inherit" });
const out = join(root, "release");
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
// Windows의 npm은 배치 파일이라 셸을 거친다. 폴더는 상대 경로라 빈칸이 들지 않는다.
execFileSync("npm", ["pack", "--ignore-scripts", "--silent", "--pack-destination", "release"], { cwd: root, shell: windows, stdio: "ignore" });
const file = `${name}-${version}.tgz`;
const hash = createHash("sha256").update(readFileSync(join(out, file))).digest("hex");
// shasum -a 256 -c와 sha256sum -c가 읽는 모양이다.
writeFileSync(join(out, `${file}.sha256`), `${hash}  ${file}\n`);
console.log(`release/${file}\nSHA-256 ${hash}`);
