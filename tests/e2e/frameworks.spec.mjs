import { existsSync } from "node:fs";
import { expect, Grid, test } from "./fixtures.mjs";

// examples/frameworks를 묶은 결과를 연다. npm run check가 먼저 묶는다.
test.skip(!existsSync(new URL("../../examples/frameworks/dist/react.html", import.meta.url)), "examples/frameworks를 먼저 묶어야 합니다.");

async function open(page, server, name) {
  await page.goto(`${server}/frameworks/${name}.html`);
  const grid = new Grid(page);
  await grid.settle();
  return grid;
}

for (const name of ["plain", "react", "vue", "svelte", "angular"]) {
  test(`${name}: 같은 예제의 정렬, 선택과 이벤트 결과가 같다`, async ({ page, server, traffic }) => {
    const grid = await open(page, server, name);
    await expect(grid.rows).toHaveCount(10);
    await expect(page.locator("omgr-grid")).toHaveCount(1);
    await expect(grid.row("job-1")).toContainText("@가온");
    await grid.element.getByRole("columnheader", { name: "시간" }).getByRole("button").first().click();
    await grid.settle();
    expect(await grid.keys()).toEqual(["job-1", "job-25", "job-32", "job-8", "job-15", "job-39", "job-22", "job-29", "job-5", "job-12"]);
    await grid.check("job-8");
    await grid.check("job-5");
    await expect(page.locator("#picked")).toHaveText("2개 선택");
  });
}

for (const name of ["react", "vue", "svelte", "angular"]) {
  const press = (page, text) => page.locator("#app").getByRole("button", { name: text, exact: true }).click();

  test(`${name}: 다시 그려도 표를 다시 세우지 않고 최신 함수를 한 번만 부른다`, async ({ page, server, traffic }) => {
    const grid = await open(page, server, name);
    const node = await grid.row("job-2").elementHandle();
    await grid.row("job-2").locator(".owner").click();
    await expect(grid.row("job-2")).toContainText("@나래 1");
    await expect(page.locator("#hello")).toHaveText("job-2/0");
    await page.locator("#app").getByRole("button", { name: "다시 그리기 0" }).click();
    await page.locator("#app").getByRole("button", { name: "다시 그리기 1" }).click();
    await grid.row("job-2").locator(".owner").click();
    await expect(page.locator("#hello")).toHaveText("job-2/0,job-2/2");
    // 셀 컴포넌트의 상태도 남는다.
    await expect(grid.row("job-2")).toContainText("@나래 2");
    expect(await node.evaluate((element) => element.isConnected)).toBe(true);
    await press(page, "인사 바꾸기");
    await expect(grid.row("job-2")).toContainText("안녕 나래 2");
    expect(await page.evaluate(() => window.made)).toBe(1);
  });

  test(`${name}: 자료와 옵션만 바꾸고, 없앴다가 다시 만들면 하나만 남는다`, async ({ page, server, traffic }) => {
    const grid = await open(page, server, name);
    await grid.check("job-2");
    await press(page, "좁게");
    await expect.poll(async () => (await grid.state()).layout.density).toBe("compact");
    await grid.settle();
    expect((await grid.state()).selection.keys).toEqual(["job-2"]);
    await expect(grid.row("job-2").locator(".owner")).toHaveText("@나래");
    await press(page, "시간 순서");
    await expect.poll(async () => (await grid.keys())[0]).toBe("job-18");
    await press(page, "자료 바꾸기");
    await expect(grid.rows).toHaveCount(5);
    await expect(grid.row("job-101")).toContainText("@가온");
    for (let turn = 0; turn < 2; turn += 1) {
      await press(page, "표 없애기");
      await expect(page.locator("omgr-grid")).toHaveCount(0);
      // 만들기를 마치기 전에 없애도 남지 않는다.
      await press(page, "표 없애기");
      await press(page, "표 없애기");
      await press(page, "표 없애기");
      await grid.settle();
      await expect(page.locator("omgr-grid")).toHaveCount(1);
    }
    await grid.check("job-101");
    await expect(page.locator("#picked")).toHaveText("1개 선택");
  });

  test(`${name}: 쪽을 넘기고 스크롤하며 컴포넌트를 만들고 없애도 오류가 없다`, async ({ page, server, traffic }) => {
    const grid = await open(page, server, name);
    for (const at of [2, 3, 4, 1]) {
      await grid.goto(at);
      await grid.settle();
    }
    await expect(grid.row("job-1").locator(".owner")).toHaveText("@가온");
    await expect(page.locator(".owner")).toHaveCount(10);
  });
}

for (const name of ["vue", "svelte"]) test(`${name}: 자료를 제자리에서 고쳐도 표에 보인다`, async ({ page, server, traffic }) => {
  const grid = await open(page, server, name);
  await page.getByRole("button", { name: "제자리 고치기" }).click();
  await expect(grid.row("job-1")).toContainText("제자리에서 고침");
});

test("JavaScript, TypeScript와 Rust로 만든 같은 필터가 같은 행을 고르고, 빼면 기본 필터만 남는다", async ({ page, server }) => {
  await page.goto(`${server}/frameworks/filter.html`);
  await page.locator("html[data-ready]").waitFor();
  const grid = new Grid(page);
  await page.evaluate(() => window.grid.setPageSize(500));
  const answer = async (plugin, value) => {
    await page.evaluate(([name, value]) => window.grid.setFilter(name, value), [`${plugin}/digit`, value]);
    await grid.settle();
    const pages = Math.ceil((await page.evaluate(() => Number(/총 ([\d,]+)건/.exec(window.grid.textContent)[1].replaceAll(",", "")))) / 500);
    const keys = [];
    for (let at = 1; at <= pages; at += 1) {
      await page.evaluate((page) => window.grid.setPage(page), at);
      await grid.settle();
      keys.push(...await grid.keys());
    }
    await page.evaluate((name) => window.grid.setFilter(name, null), `${plugin}/digit`);
    await grid.settle();
    return keys;
  };
  const [js, ts, rust] = [await answer("check.js", "right"), await answer("check.ts", "right"), await answer("check.rust", "right")];
  expect(js.length).toBeGreaterThan(100);
  expect(ts).toEqual(js);
  expect(rust).toEqual(js);
  const wrong = await answer("check.rust", "wrong");
  expect(wrong).toEqual(await answer("check.js", "wrong"));
  expect(wrong.length + rust.length).toBe(5000);
  // 모두 꺼도 기본 필터는 그대로다.
  await page.evaluate(async () => { for (const id of ["check.js", "check.ts", "check.rust"]) await grid.disablePlugin(id); });
  await expect(page.getByLabel("품번(Rust)")).toHaveCount(0);
  await page.evaluate(() => grid.setFilter("name", "가상 상자 1"));
  await expect(page.locator("omgr-grid")).toContainText("총 1건");
});
