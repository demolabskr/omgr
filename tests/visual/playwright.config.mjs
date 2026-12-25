// 화면을 기준 이미지와 비교한다. 글꼴이 환경마다 달라 기준은 운영체제와 브라우저별로 둔다.
export default {
  testDir: ".",
  testMatch: "*.spec.mjs",
  outputDir: "output",
  snapshotPathTemplate: "{testDir}/baseline/{platform}-chromium/{arg}{ext}",
  fullyParallel: true,
  workers: 4,
  timeout: 20_000,
  // 글자 가장자리의 미세한 차이는 넘기고 색, 위치와 크기가 바뀐 것은 잡는다.
  expect: { toHaveScreenshot: { threshold: 0.1, maxDiffPixels: 20, animations: "disabled", caret: "hide" } },
  reporter: [["list"]],
  use: { browserName: "chromium", deviceScaleFactor: 1, locale: "ko-KR", timezoneId: "Asia/Seoul", colorScheme: "light", contextOptions: { reducedMotion: "reduce" } },
};
