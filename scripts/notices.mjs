// WebAssembly 파일에 들어가는 외부 라이브러리의 저작권 고지를 한 파일로 모은다.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const NAMES = /^(licen[cs]e|copying|copyright|notice|unlicense)/i;
const RULE = "=".repeat(80);

/** `roots`의 실행 코드에 들어가는 외부 라이브러리. 빌드할 때만 쓰는 것과 매크로는 뺀다. `metadata`는 wasm32로 좁힌 cargo metadata다. */
export function linked(metadata, roots) {
  const packages = new Map(metadata.packages.map((item) => [item.id, item]));
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const isMacro = (id) => packages.get(id).targets.some(({ kind }) => kind.includes("proc-macro"));
  const seen = new Set();
  const visit = (id) => {
    if (seen.has(id) || isMacro(id)) return;
    seen.add(id);
    for (const { pkg, dep_kinds: kinds } of nodes.get(id).deps) if (kinds.some(({ kind }) => kind === null)) visit(pkg);
  };
  for (const { id, name } of metadata.packages) if (roots.includes(name)) visit(id);
  return [...seen].map((id) => packages.get(id)).filter(({ source }) => source !== null).sort((a, b) => a.name.localeCompare(b.name, "en"));
}

/** 그 라이브러리가 준 고지 파일. 고를 수 있으면 이 패키지와 같은 MIT를 고른다. */
function filesOf({ name, version, license, license_file: own, manifest_path: manifest }) {
  const at = dirname(manifest);
  const names = readdirSync(at).filter((file) => NAMES.test(file));
  if (own && !names.includes(own)) names.push(own);
  const chosen = / OR |\//.test(license ?? "") && names.some((file) => /mit/i.test(file)) ? names.filter((file) => !/apache|unlicense/i.test(file)) : names;
  if (chosen.length === 0) throw new Error(`${name} ${version}의 고지 파일이 없습니다.`);
  return chosen.sort().map((file) => readFileSync(join(at, file), "utf8").replaceAll("\r\n", "\n").trim());
}

const SIGNS = { lt: "<", gt: ">", amp: "&", quot: '"', nbsp: " " };
const plain = (html) => html.replace(/<[^>]+>/g, "").replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (sign, ten, hex, name) => (name ? SIGNS[name] ?? sign : String.fromCodePoint(ten ? Number(ten) : Number.parseInt(hex, 16))))
  .replace(/[ \t]+$/gm, "").replace(/^ {4,}(?=\S)/gm, "").replace(/\n{3,}/g, "\n\n").trim();

/** Rust 도구 모음이 적어 둔 표준 라이브러리의 고지. 함께 적힌 라이브러리 가운데 wasm32의 표준 라이브러리에 든 것만 남긴다. */
function standard(sysroot) {
  const docs = join(sysroot, "share", "doc", "rust");
  const file = join(docs, "COPYRIGHT-library.html");
  // 도구 모음을 가장 작게 설치하면 없을 수 있다.
  if (!existsSync(file)) return "Copyright (c) The Rust Project Developers. https://github.com/rust-lang/rust/blob/master/COPYRIGHT";
  const page = readFileSync(file, "utf8");
  const [own, others] = page.slice(page.indexOf('<h2 id="in-tree-files">')).split('<h2 id="out-of-tree-dependencies">');
  if (!others) throw new Error("표준 라이브러리 고지의 형식이 달라졌습니다. scripts/notices.mjs를 고치세요.");
  const inside = new Set(readdirSync(join(sysroot, "lib", "rustlib", "wasm32-unknown-unknown", "lib")).map((name) => /^lib(.+)-[\da-f]+\.rlib$/.exec(name)?.[1]));
  const kept = others.split("<h3>").slice(1).filter((part) => inside.has(/([\w-]+?)-\d+\.\d+\.\d+/.exec(part)?.[1].replaceAll("-", "_"))).map((part) => {
    // 고를 수 있으면 이 패키지와 같은 MIT를 고른다.
    const [head, ...texts] = part.split("<details>");
    const mit = texts.some((text) => /<summary>.*mit/i.test(text));
    return plain([`<h3>${head}`, ...(mit ? texts.filter((text) => !/<summary>.*(apache|unlicense)/i.test(text)) : texts)].join("\n"));
  });
  const licenses = ["MIT.txt", "Unicode-3.0.txt"].map((name) => readFileSync(join(docs, "licenses", name), "utf8").trim());
  return [plain(own), ...licenses, ...kept].join("\n\n");
}

/** 같은 고지는 한 번만 적고 그 앞에 라이브러리를 모두 적는다. */
export function notices(metadata, { roots, sysroot }) {
  const groups = new Map();
  for (const item of linked(metadata, roots)) {
    const text = filesOf(item).join("\n\n");
    const line = `${item.name} ${item.version} (${item.license ?? "고지 참고"})${item.repository ? ` ${item.repository}` : ""}`;
    groups.set(text, [...(groups.get(text) ?? []), line]);
  }
  return [
    "omgr의 WebAssembly 파일에는 아래의 라이브러리가 들어 있다. 라이브러리마다의 저작권 고지와 사용 조건이다.",
    ...[...groups].map(([text, lines]) => `${RULE}\n${lines.join("\n")}\n${RULE}\n\n${text}`),
    `${RULE}\nRust standard library (MIT OR Apache-2.0) https://github.com/rust-lang/rust\n${RULE}\n\n${standard(sysroot)}`,
  ].join("\n\n") + "\n";
}
