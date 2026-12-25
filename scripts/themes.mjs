// 테마 편집 도구를 이 컴퓨터에서만 연다. 먼저 npm run build로 dist를 만든다.
//   npm run themes                  http://127.0.0.1:4190/
//   npm run themes -- --port 5000   다른 포트. 0이면 빈 포트를 고른다.
import { createReadStream, existsSync, realpathSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm", ".json": "application/json; charset=utf-8",
};

/** 주소의 첫 부분마다 내보내는 폴더. 배포 파일은 묶여 있어 색을 다루는 부분만 원본에서 읽는다. */
const PLACES = { "/dist/": ["dist"], "/js/": ["crates", "omgr-web", "js"], "/": ["tools", "theme-editor"] };

/** 내보내는 폴더 밖을 가리키면 null이다. 심볼릭 링크를 따라간 자리도 본다. */
function locate(url) {
  let path;
  try {
    path = decodeURIComponent(url.split(/[?#]/)[0]);
  } catch {
    return null;
  }
  if (path.includes("\0") || path.includes("\\")) return null;
  const place = Object.keys(PLACES).find((start) => path.startsWith(start));
  if (!place) return null;
  const base = join(root, ...PLACES[place]);
  const rest = path === "/" ? "index.html" : path.slice(place.length);
  try {
    const file = realpathSync(join(base, rest));
    return file.startsWith(realpathSync(base) + sep) && statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

const server = createServer((request, response) => {
  const plain = (status, text) => response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(text);
  if (request.method !== "GET" && request.method !== "HEAD") return plain(405, "읽기만 할 수 있습니다.");
  const file = locate(request.url);
  if (!file) return plain(404, "없는 파일입니다.");
  response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  if (request.method === "HEAD") return response.end();
  return createReadStream(file).on("error", () => response.destroy()).pipe(response);
});

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

const at = process.argv.indexOf("--port");
const port = at < 0 ? 4190 : Number(process.argv[at + 1]);
if (!Number.isInteger(port) || port < 0 || port > 65535) fail("--port에는 0부터 65535까지의 수를 넣으세요.");
else if (!existsSync(join(root, "dist", "index.js"))) fail("먼저 npm run build를 실행하세요.");
else {
  server.on("error", (error) => fail(error.code === "EADDRINUSE" ? `${port} 포트를 다른 프로그램이 쓰고 있습니다. npm run themes -- --port 0으로 빈 포트를 쓰세요.` : error.message));
  server.listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${server.address().port}/`));
}
