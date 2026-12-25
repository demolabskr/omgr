import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { test as base, expect } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** 엔진마다 다른 시험 도구의 한계를 맞춘다. 표의 동작이 다른 것은 여기서 가리지 않는다. */
async function level(context, browserName) {
  if (browserName === "chromium") return;
  const skip = () => base.skip(true, "Chromium에만 있는 시험 도구를 쓴다.");
  const grant = context.grantPermissions.bind(context);
  const known = browserName === "webkit" ? ["clipboard-read"] : [];
  context.grantPermissions = (names, options) => grant(names.filter((name) => known.includes(name) || !name.startsWith("clipboard-")), options);
  context.newCDPSession = skip;
  context.on("page", (page) => {
    page.pdf = skip;
    // macOS의 WebKit은 받은 파일의 한글 이름을 자모로 풀어 알린다.
    page.on("download", (download) => {
      const name = download.suggestedFilename.bind(download);
      download.suggestedFilename = () => name().normalize("NFC");
    });
  });
  if (browserName !== "firefox") return;
  // Firefox는 스크립트로 만든 클립보드 이벤트에 자료를 넣어 주지 않는다.
  await context.addInitScript(() => {
    window.ClipboardEvent = class extends window.ClipboardEvent {
      constructor(type, init = {}) {
        super(type, init);
        if (init.clipboardData) Object.defineProperty(this, "clipboardData", { value: init.clipboardData });
      }
    };
  });
}

export const test = base.extend({
  context: async ({ context, browserName }, use) => {
    await level(context, browserName);
    await use(context);
  },
  server: [
    async ({}, use) => {
      const binary = process.env.OMGR_SERVER;
      if (!binary) throw new Error("OMGR_SERVER에 예제 서버 실행 파일 경로를 지정하세요. scripts/check.mjs가 자동으로 지정합니다.");
      const child = spawn(binary, ["--port", "0", "--root", root], { stdio: ["ignore", "pipe", "inherit"] });
      const lines = createInterface({ input: child.stdout });
      const url = await new Promise((resolve, reject) => {
        lines.once("line", (line) => resolve(line.trim()));
        child.once("exit", (code) => reject(new Error(`예제 서버가 종료됐습니다: ${code}`)));
      });
      await use(url);
      child.kill();
    },
    { scope: "worker" },
  ],
  demo: async ({ server }, use) => {
    const demo = async (body) => {
      const response = await fetch(`${server}/api/demo`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.ok).toBe(true);
    };
    await demo({ reset: true });
    await use(demo);
  },
  // 조회 요청을 세고 응답 본문을 모은다.
  traffic: async ({ page }, use) => {
    const traffic = { queries: [], starts: [], bodies: [], errors: [] };
    page.on("request", (request) => {
      if (request.url().endsWith("/api/orders/query")) traffic.queries.push(request.postDataJSON());
      if (request.url().endsWith("/api/exports") && request.method() === "POST") traffic.starts.push(request.postDataJSON());
    });
    page.on("response", async (response) => {
      if (response.url().includes("/api/orders")) traffic.bodies.push(await response.text().catch(() => ""));
    });
    page.on("pageerror", (error) => traffic.errors.push(String(error)));
    await use(traffic);
    expect(traffic.errors).toEqual([]);
  },
});

export { expect };

export class Grid {
  constructor(page, element = page.locator("omgr-grid")) {
    this.page = page;
    this.element = element;
    this.search = element.locator(".omgr-search-input");
    this.rows = element.locator("tbody tr[data-key]");
    this.pager = element.locator(".omgr-pager");
    this.panel = element.locator(".omgr-export");
  }
  async settle(status = "ready") {
    await expect(this.element).toHaveAttribute("data-status", status);
  }
  async find(text) {
    await this.search.fill(text);
    await this.search.press("Enter");
  }
  row(key) {
    return this.element.locator(`tbody tr[data-key="${key.replaceAll('"', '\\"')}"]`);
  }
  check(key) {
    return this.row(key).getByRole("checkbox").click();
  }
  keys() {
    return this.rows.evaluateAll((rows) => rows.map((row) => row.dataset.key));
  }
  state() {
    return this.element.evaluate((grid) => grid.getState());
  }
  goto(number) {
    return this.element.evaluate((grid, value) => grid.setPage(value), number);
  }
  // 분류를 '도서'로 좁힌다.
  async books() {
    await this.element.evaluate((grid) => grid.setFilter("category", "도서"));
    await expect(this.element).toContainText("135");
    await this.settle();
  }
  async stage(name) {
    await expect(this.panel).toHaveAttribute("data-stage", name);
  }
}

export async function open(page, server, user = "kim", path = "/") {
  await page.goto(`${server}${path}`);
  if (user !== "kim") await page.getByRole("combobox", { name: "사용자" }).selectOption(user);
  return new Grid(page);
}

const text = (xml) =>
  xml.replace(/<[^>]+>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&");

// XLSX를 셀 자료형까지 읽는다. { value, type, formula }의 2차원 배열을 돌려준다.
export async function readSheet(download) {
  const files = unzipSync(readFileSync(await download.path()));
  const shared = files["xl/sharedStrings.xml"]
    ? [...strFromU8(files["xl/sharedStrings.xml"]).matchAll(/<si>(.*?)<\/si>/gs)].map((match) => text(match[1]))
    : [];
  const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]);
  return [...sheet.matchAll(/<row [^>]*>(.*?)<\/row>/gs)].map((row) =>
    [...row[1].matchAll(/<c ([^>]*?)(?:\/>|>(.*?)<\/c>)/gs)].map(([, attributes, body = ""]) => {
      const raw = text(body.match(/<v>(.*?)<\/v>/s)?.[1] ?? "");
      const string = /t="s"/.test(attributes);
      return { value: string ? shared[Number(raw)] : Number(raw), type: string ? "string" : "number", formula: body.includes("<f") };
    }),
  );
}
