// 처음 공개한 버전으로 연동한 화면을 지금 버전에서 그대로 쓴다.
import { readFile } from "node:fs/promises";
import { expect, Grid, test } from "./fixtures.mjs";

const TYPES = { html: "text/html", js: "text/javascript", css: "text/css" };

/** 0.1.0을 연동한 예제. 패키지와 서버만 지금 것이다. `compat/0.1.0`의 파일은 고치지 않는다. */
async function open(page, server) {
  for (const name of ["index.html", "app.js", "api.js", "orders.js", "app.css"]) {
    const body = await readFile(new URL(`compat/0.1.0/${name}`, import.meta.url), "utf8");
    const reply = (route) => route.fulfill({ body, contentType: `${TYPES[name.split(".").at(-1)]}; charset=utf-8` });
    await page.route(`${server}/${name === "index.html" ? "" : name}`, reply);
  }
  await page.goto(`${server}/`);
  const grid = new Grid(page);
  await grid.settle();
  return grid;
}

test("0.1.0의 목록 예제를 고치지 않고 검색, 정렬, 선택과 상세 복귀를 쓴다", async ({ page, server }) => {
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  const grid = await open(page, server);
  await expect(grid.rows).toHaveCount(30);
  await grid.find("가상");
  await grid.settle();
  await grid.element.getByRole("columnheader", { name: "금액" }).getByRole("button").first().click();
  await grid.settle();
  await grid.goto(2);
  await grid.settle();
  const keys = await grid.keys();
  await grid.check(keys[3]);
  await grid.row(keys[5]).locator("td").nth(3).click();
  await expect(page.getByRole("heading", { name: "주문 상세" })).toBeVisible();
  await expect(page.locator("#detail-fields dt").first()).toHaveText("주문 코드");
  await page.getByRole("button", { name: "목록으로" }).click();
  await grid.settle();
  // 처음 버전의 앱이 메모리에 둔 상태로 돌아온다.
  expect(await grid.keys()).toEqual(keys);
  await expect(grid.row(keys[3]).getByRole("checkbox")).toBeChecked();
  expect(problems).toEqual([]);
});

test("0.1.0의 예제에서 내보내기와 사용자 바꾸기가 그대로 된다", async ({ page, server }) => {
  const grid = await open(page, server);
  await grid.element.getByRole("button", { name: /내보내기/ }).first().click();
  await grid.panel.getByRole("button", { name: "대상 확인" }).click();
  await grid.panel.getByRole("button", { name: "파일 만들기" }).click();
  const [file] = await Promise.all([page.waitForEvent("download"), grid.panel.getByRole("button", { name: "받기" }).click()]);
  expect((await readFile(await file.path())).subarray(0, 2).toString()).toBe("PK");
  await page.locator("#user").selectOption("park");
  await grid.settle();
  await expect(grid.element.getByRole("columnheader", { name: "연락처" })).toHaveCount(0);
  await page.locator("#user").selectOption("none");
  await expect(grid.element).toHaveAttribute("data-status", "denied");
});

test("이전 판의 상태는 사본을 옮겨 쓰고, 모르는 판은 원본을 두고 거절한다", async ({ page, server }) => {
  await open(page, server);
  const answer = await page.evaluate(async () => {
    const { createGrid } = await import("omgr");
    const make = async (initialState) => {
      const given = JSON.stringify(initialState);
      const box = document.body.appendChild(document.createElement("div"));
      const rows = Array.from({ length: 40 }, (_, at) => ({ id: `k${at + 1}`, name: `이름 ${at + 1}` }));
      try {
        const grid = await createGrid(box, { rowKey: "id", rows, columns: [{ key: "name", title: "이름", sortable: true }], pageSize: 10, pageSizes: [10, 30], initialState });
        const state = grid.getState();
        grid.destroy();
        return { state, same: JSON.stringify(initialState) === given };
      } catch ({ code, path }) {
        return { code, path, same: JSON.stringify(initialState) === given };
      } finally {
        box.remove();
      }
    };
    const old = { version: 1, search: "이름", filters: {}, sort: { key: "name", direction: "desc" }, page: 2, pageSize: 10, selectedKeys: ["k3"] };
    const first = await make(old);
    return { first, again: await make(first.state), newer: await make({ ...first.state, version: 99 }) };
  });
  expect(answer.first).toMatchObject({ same: true, state: { version: 2, search: "이름", sort: [{ key: "name", direction: "desc" }], page: 2, pageSize: 10 } });
  // 옮긴 상태를 다시 열어도 달라지지 않는다.
  expect(answer.again).toEqual(answer.first);
  expect(answer.newer).toEqual({ code: "OPTION_INVALID", path: "initialState.version", same: true });
});
