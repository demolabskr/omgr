import { defineConfig } from "@playwright/test";

// 작업자마다 예제 서버를 따로 띄우므로 시험끼리 자료나 권한을 공유하지 않는다.
// 기본은 Chromium이다. `OMGR_BROWSER=firefox`나 `webkit`이면 그 엔진에서 돌린다.
const browserName = process.env.OMGR_BROWSER ?? "chromium";

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.mjs",
  outputDir: browserName === "chromium" ? "../../test-results" : `../../test-results/${browserName}`,
  fullyParallel: true,
  workers: 4,
  // 자동 검사 기기는 느리다. 실패하면 까닭을 볼 수 있게 과정을 남긴다.
  timeout: process.env.CI ? 60_000 : 20_000,
  expect: { timeout: 5_000 },
  reporter: [["list"]],
  // 위치와 순서를 읽는 시험이 움직이는 도중의 값을 보지 않게 한다. 움직임은 render.spec.mjs에서만 켠다.
  use: { trace: process.env.CI ? "retain-on-failure" : "off", contextOptions: { reducedMotion: "reduce" }, browserName, viewport: { width: 1280, height: 900 }, locale: "ko-KR", acceptDownloads: true, launchOptions: { firefoxUserPrefs: { "dom.events.testing.asyncClipboard": true } } },
});
