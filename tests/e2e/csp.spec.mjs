// 안내에 적은 보안 정책(CSP)에서 예제 화면이 모두 뜨는지 본다. 정책은 인라인 스크립트와 스타일, eval과 다른 출처를 막는다.
import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "./fixtures.mjs";

const web = new URL("../../examples/orders/web/", import.meta.url);
const guide = readFileSync(new URL("../../docs/getting-started.md", import.meta.url), "utf8");
const POLICY = /^Content-Security-Policy: (.+)$/m.exec(guide)[1];
const pages = readdirSync(web).filter((name) => name.endsWith(".html"));

/** 피벗에서 자리를 골라야 열리는 화면은 그 주소를 피벗에서 얻는다. */
async function addressOf(page, server, name) {
  if (name !== "pivot-detail.html") return `${server}/${name}`;
  await page.goto(`${server}/pivot.html?small&open=page`);
  await page.locator(`#own .omgr-pivot-place tr[data-key='r:["서울"]'] td[data-focus$='v:["도서"]:0']`).click();
  await page.waitForURL(/pivot-detail/);
  return page.url();
}

/** 예제의 HTML에 든 인라인 요소를 파일로 옮긴다. 앱이 묶어서 배포했을 때와 같은 모습이다. */
function split(html) {
  const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(([, text]) => text).join("\n");
  const { imports } = JSON.parse(/<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1]);
  const outside = html
    .replace(/<style>[\s\S]*?<\/style>/g, "")
    .replace(/<script type="importmap">[\s\S]*?<\/script>/, '<link rel="stylesheet" href="./inline.css">')
    .replace(/<link rel="icon"[^>]*>/, "");
  return { html: outside, styles, imports };
}

for (const name of pages) {
  test(`보안 정책 아래에서 ${name}이 뜬다`, async ({ page, server, demo }) => {
    await demo({});
    const { html, styles, imports } = split(readFileSync(new URL(name, web), "utf8"));
    const headers = { "content-security-policy": POLICY };
    const address = await addressOf(page, server, name);
    const refused = [];
    const failed = [];
    page.on("pageerror", (error) => failed.push(error.message));
    await page.exposeFunction("tellRefused", (what) => { refused.push(what); });
    await page.addInitScript(() => document.addEventListener("securitypolicyviolation", (event) => window.tellRefused(`${event.violatedDirective} ${event.blockedURI} ${event.sourceFile}:${event.lineNumber}`)));
    await page.route((url) => url.origin === server && /\/[\w-]+\.js$/.test(url.pathname) && !url.pathname.startsWith("/dist/"), async (route) => {
      const response = await route.fetch();
      const text = (await response.text()).replace(/(from\s*|import\(\s*)"(omgr[\w/]*)"/g, (whole, before, path) => (imports[path] ? `${before}"${imports[path]}"` : whole));
      await route.fulfill({ response, headers: { ...response.headers(), ...headers }, body: text });
    });
    await page.route((url) => url.origin === server && url.pathname === `/${name}`, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", headers, body: html }));
    await page.route(`${server}/inline.css`, (route) => route.fulfill({ contentType: "text/css", body: styles }));
    await page.goto(address);
    await page.waitForFunction(() => {
      const grids = [...document.querySelectorAll("omgr-grid")];
      return grids.length > 0 && grids.every((grid) => ["ready", "empty", "needsInput", "noMatch"].includes(grid.dataset.status));
    });
    expect({ refused, failed }).toEqual({ refused: [], failed: [] });
    // 정책이 실제로 걸렸는지 본다. 시험 도구가 바로 부르는 eval은 정책을 거치지 않으므로 화면이 실행하게 한다.
    await page.evaluate(() => { setTimeout("window.leaked = true"); });
    await expect.poll(() => refused.map((text) => text.split(" ")[1])).toEqual(["eval"]);
    expect(await page.evaluate(() => window.leaked)).toBe(undefined);
  });
}
