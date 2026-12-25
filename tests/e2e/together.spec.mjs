// 잠금, 접속자, 다시 잇기와 부하. 두 창에서 다른 사용자로 같은 주문을 연다.
import { expect, Grid, test as base } from "./fixtures.mjs";

/** 창 하나를 한 사람으로 연다. 시험이 끝나면 모두 닫아 다음 시험의 접속자로 남지 않는다. */
const test = base.extend({
  join: async ({ browser, server, demo }, use) => {
    const contexts = [];
    await demo({ reset: true });
    await use(async (user, options, prepare) => {
      const context = await browser.newContext();
      contexts.push(context);
      return joinIn(context, server, user, options, prepare);
    });
    await Promise.all(contexts.map((context) => context.close()));
  },
});

async function joinIn(context, server, user, options = {}, prepare = async () => {}) {
  const page = await context.newPage();
  const told = { frames: [], sockets: 0, queries: 0, saves: [], errors: [] };
  page.on("pageerror", (error) => told.errors.push(String(error)));
  page.on("websocket", (socket) => {
    told.sockets += 1;
    socket.on("framereceived", ({ payload }) => told.frames.push(String(payload)));
  });
  page.on("request", (request) => {
    if (request.url().endsWith("/api/orders/query")) told.queries += 1;
    if (request.url().endsWith("/api/orders/save")) told.saves.push(request.postDataJSON());
  });
  await prepare(page);
  await page.goto(`${server}/together.html?${new URLSearchParams({ only: user, retry: "200", ...options })}`);
  await expect(page.locator("html")).toHaveAttribute("data-ready", "");
  await expect.poll(() => page.evaluate((name) => omgrExample.sides[name].link.state, user)).toBe("online");
  const grid = new Grid(page);
  const cell = (row, column) => page.locator(`.omgr-rows tr[data-key="${row}"] td[data-focus="cell:${row}:${column}"]`);
  return {
    page, told, grid, cell, context,
    run: (code, given) => page.evaluate(([name, body, value]) => new Function("side", "grid", "given", `return (${body})(side, grid, given)`)(omgrExample.sides[name], omgrExample.sides[name].grid, value), [user, String(code), given]),
    edit: async (row, column) => {
      await cell(row, column).click();
      await page.keyboard.press("F2");
    },
    editor: page.locator(".omgr-editor"),
    notice: page.locator(".omgr-notice"),
  };
}

const typed = async ({ page }, text) => {
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(text);
};
const change = (server, key, values) => fetch(`${server}/api/demo/edit`, { method: "POST", headers: { "content-type": "application/json", "x-demo-user": "lee" }, body: JSON.stringify({ by: "가상 사용자", key, values }) }).then((answer) => answer.json());
/** 서버의 지금 값 */
const stored = (server, key) => fetch(`${server}/api/orders/${key}`, { headers: { "x-demo-user": "kim" } }).then((answer) => answer.json());

test.describe("잠금", () => {
  for (const [lock, closed, free] of [
    ["cell", [["ord-0001", "quantity"]], [["ord-0001", "memo"], ["ord-0002", "quantity"]]],
    ["row", [["ord-0001", "quantity"], ["ord-0001", "memo"]], [["ord-0002", "quantity"]]],
    // 0001과 0005는 «준비», 0002는 «배송»이다.
    ["status", [["ord-0001", "memo"], ["ord-0005", "memo"]], [["ord-0002", "quantity"]]],
    ["grid", [["ord-0001", "quantity"], ["ord-0009", "memo"]], []],
    ["none", [], [["ord-0001", "quantity"]]],
  ]) {
    test(`${lock} 범위에서 서버가 허용한 셀만 고친다`, async ({ join, server, demo }) => {
      await demo({ reset: true });
      const [kim, lee] = await Promise.all([join("kim", { lock }), join("lee", { lock })]);
      await kim.edit("ord-0001", "quantity");
      await expect(kim.editor).toBeVisible();
      for (const [row, column] of closed) {
        await expect(lee.cell(row, column)).toHaveAttribute("aria-readonly", "true");
        await lee.edit(row, column);
        await expect(lee.notice).toContainText("김하늘 님이 고치고 있습니다.");
        await expect(lee.editor).toHaveCount(0);
      }
      if (closed.length > 0) await expect(lee.page.locator(".omgr-lock").first()).toHaveAttribute("aria-label", "김하늘 님이 고치고 있습니다.");
      else await expect(lee.page.locator(".omgr-lock")).toHaveCount(0);
      for (const [row, column] of free) {
        await lee.edit(row, column);
        await expect(lee.editor).toBeVisible();
        await lee.page.keyboard.press("Escape");
      }
      // 확정하면 저장하고 놓는다.
      await typed(kim, "77");
      await kim.page.keyboard.press("Enter");
      await expect(lee.cell("ord-0001", "quantity")).toHaveText("77");
      await expect(lee.page.locator(".omgr-lock")).toHaveCount(0);
      await lee.edit("ord-0001", "quantity");
      await expect(lee.editor).toBeVisible();
      expect([...kim.told.errors, ...lee.told.errors]).toEqual([]);
    });
  }

  test("고치는 동안에는 이어 가고, 저장하지 않은 변경이 있어도 놓지 않는다", async ({ join, server, demo }) => {
    await demo({ reset: true, lockSeconds: 1 });
    const [kim, lee] = await Promise.all([join("kim", { when: "manual" }), join("lee")]);
    await kim.edit("ord-0001", "quantity");
    await typed(kim, "70");
    await kim.page.keyboard.press("Enter");
    await kim.cell("ord-0006", "memo").click();
    await lee.page.waitForTimeout(2_500);
    await lee.edit("ord-0001", "quantity");
    await expect(lee.editor).toHaveCount(0);
    await kim.page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(lee.cell("ord-0001", "quantity")).toHaveText("70");
    expect(kim.told.saves[0].locks).toHaveLength(1);
    await expect(lee.page.locator(".omgr-lock")).toHaveCount(0);
  });

  test("만료된 사람의 저장은 새 변경을 덮지 않는다", async ({ join, server, demo }) => {
    await demo({ reset: true, lockSeconds: 1 });
    // 잠금을 이어 가지 못하는 사람
    const kim = await join("kim", { when: "manual" }, (page) => page.route("**/api/locks/renew", (route) => route.abort()));
    const lee = await join("lee");
    await kim.edit("ord-0001", "quantity");
    await typed(kim, "70");
    await kim.page.keyboard.press("Enter");
    await expect(lee.page.locator(".omgr-lock")).toHaveCount(1);
    await expect(lee.page.locator(".omgr-lock")).toHaveCount(0);
    // 새 변경의 소식까지 받지 못해 서버만 막을 수 있는 때를 본다.
    await kim.run((side) => { side.link(); });
    await lee.edit("ord-0001", "quantity");
    await typed(lee, "80");
    // 저장한 사람은 잠금을 조금 뒤에 놓는다. 놓기 전에 저장하면 충돌이 아니라 잠금으로 막힌다.
    const released = lee.page.waitForResponse((response) => response.url().endsWith("/api/locks/release"));
    await lee.page.keyboard.press("Enter");
    await expect.poll(async () => (await stored(server, "ord-0001")).quantity).toBe(80);
    await released;
    await kim.page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(kim.page.locator(".omgr-edit-text")).toContainText("충돌");
    expect((await stored(server, "ord-0001")).quantity).toBe(80);
    expect(await kim.run((side, grid) => grid.getChanges()[0].values)).toEqual({ quantity: 70 });
  });

  test("소식보다 먼저 연 편집기는 거절당하면 닫고, 친 글자는 변경으로 남긴다", async ({ join, server, demo }) => {
    await demo({ reset: true });
    const [kim, lee] = await Promise.all([join("kim"), join("lee")]);
    // 잠금의 소식을 받지 못하게 한다.
    await lee.run((side, grid) => { grid.setLocks = () => {}; });
    let hold;
    await lee.page.route("**/api/locks/acquire", async (route) => {
      await new Promise((done) => { hold = done; });
      await route.continue();
    });
    await kim.edit("ord-0001", "quantity");
    await expect(kim.editor).toBeVisible();
    await lee.edit("ord-0001", "memo");
    await expect(lee.editor).toBeVisible();
    await expect.poll(() => typeof hold).toBe("function");
    hold();
    await expect(lee.editor).toHaveCount(0);
    await expect(lee.notice).toContainText("김하늘 님이 고치고 있습니다.");
    expect(await lee.run((side, grid) => grid.getChanges())).toEqual([]);

    hold = null;
    await lee.edit("ord-0001", "memo");
    await typed(lee, "남길 글자");
    await expect.poll(() => typeof hold).toBe("function");
    hold();
    await expect(lee.editor).toHaveCount(0);
    await expect.poll(() => lee.run((side, grid) => grid.getChanges()[0]?.values)).toEqual({ memo: "남길 글자" });
    await expect.poll(async () => {
      hold?.();
      return lee.run((side, grid) => grid.getChanges()[0].state);
    }).toBe("failed");
    expect(lee.told.saves).toEqual([]);
    // 놓은 뒤에 다시 시도하면 저장한다.
    await kim.page.keyboard.press("Escape");
    await lee.page.unroute("**/api/locks/acquire");
    await kim.page.waitForTimeout(700);
    await lee.page.getByRole("button", { name: "다시 시도" }).click();
    await expect.poll(async () => (await stored(server, "ord-0001")).memo).toBe("남길 글자");
  });

  test("한 행의 권한을 잃어도 다른 행의 입력은 남는다", async ({ join, server, demo }) => {
    await demo({ reset: true });
    const kim = await join("kim", { when: "manual" });
    await kim.run((side) => { side.link(); });
    // 0001은 «준비», 0002는 «배송»이다. 잠금을 미리 받지 않게 함수로 고친다.
    await kim.run((side, grid) => grid.setCells([{ key: "ord-0001", column: "memo", value: "남을 입력" }, { key: "ord-0002", column: "memo", value: "잃을 입력" }]));
    await demo({ rowAccess: { user: "kim", rules: [{ status: "배송", deny: ["edit", "delete"] }] } });
    await kim.page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => kim.run((side, grid) => grid.getChanges().map(({ values }) => values.memo))).toEqual(["남을 입력"]);
    await kim.page.getByRole("button", { name: "다시 시도" }).click();
    await expect.poll(async () => (await stored(server, "ord-0001")).memo).toBe("남을 입력");
    expect((await stored(server, "ord-0002")).memo).not.toBe("잃을 입력");
  });

  test("자리를 비우면 놓고 변경은 남긴다", async ({ join, server, demo }) => {
    await demo({ reset: true });
    const [kim, lee] = await Promise.all([join("kim", { when: "manual", idle: "900" }), join("lee")]);
    await kim.edit("ord-0001", "quantity");
    await typed(kim, "70");
    await kim.page.keyboard.press("Enter");
    await expect(lee.page.locator(".omgr-lock")).toHaveCount(1);
    await expect(kim.notice).toContainText("다른 사람도 고칠 수 있게 했습니다");
    await expect(lee.page.locator(".omgr-lock")).toHaveCount(0);
    expect(await kim.run((side, grid) => grid.getChanges().length)).toBe(1);
    await kim.page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(lee.cell("ord-0001", "quantity")).toHaveText("70");
  });

  test("끊긴 동안 만료되고 남이 고쳤으면 입력을 남긴 채 충돌로 알린다", async ({ join, server, demo }) => {
    await demo({ reset: true, lockSeconds: 1 });
    const [kim, lee] = await Promise.all([join("kim"), join("lee")]);
    await kim.page.getByRole("button", { name: "연결 끊기" }).click();
    await kim.edit("ord-0001", "quantity");
    await typed(kim, "70");
    await kim.page.keyboard.press("Enter");
    await expect(kim.page.locator(".omgr-edit-text")).toContainText("보관");
    await lee.edit("ord-0001", "quantity");
    await typed(lee, "80");
    await lee.page.keyboard.press("Enter");
    await expect.poll(async () => (await stored(server, "ord-0001")).quantity).toBe(80);
    await kim.page.getByRole("button", { name: "연결 끊기" }).click();
    await expect(kim.page.locator(".omgr-edit-text")).toContainText("충돌");
    expect(await kim.run((side, grid) => grid.getChanges()[0].values)).toEqual({ quantity: 70 });
    expect((await stored(server, "ord-0001")).quantity).toBe(80);
  });

  test("끊긴 동안 볼 권한까지 잃었으면 입력을 지우고 보내지 않는다", async ({ join, server, demo }) => {
    await demo({ reset: true });
    const kim = await join("kim");
    await kim.page.getByRole("button", { name: "연결 끊기" }).click();
    await kim.edit("ord-0001", "quantity");
    await typed(kim, "70");
    await kim.page.keyboard.press("Enter");
    await expect(kim.page.locator(".omgr-edit-text")).toContainText("보관");
    await demo({ permissions: { user: "kim", read: false } });
    await kim.page.getByRole("button", { name: "연결 끊기" }).click();
    await kim.grid.settle("denied");
    expect(await kim.run((side, grid) => grid.getChanges())).toEqual([]);
    await kim.page.waitForTimeout(500);
    expect(kim.told.saves).toEqual([]);
    await expect(kim.page.locator(".omgr-table td")).toHaveCount(0);
  });
});

test("허용한 사람에게만 이름과 자리를 보낸다", async ({ join, server, demo }) => {
  await demo({ reset: true });
  const [kim, lee, park] = await Promise.all(["kim", "lee", "park"].map((user) => join(user)));
  await kim.cell("ord-0002", "item").click();
  const peer = lee.cell("ord-0002", "item").locator(".omgr-peer");
  await expect(peer).toHaveAttribute("data-name", "김하늘");
  await expect(peer).toHaveAttribute("data-kind", "cell");
  await expect(lee.page.locator(".omgr-crowd")).toContainText("3명이 보는 중");
  await lee.page.getByRole("button", { name: "3명이 보는 중" }).click();
  const items = lee.page.locator(".omgr-crowd-menu [role=menuitem]");
  await expect(items).toHaveCount(2);
  await expect(items.filter({ hasText: "김하늘" })).toContainText("품목 보는 중");
  await items.filter({ hasText: "김하늘" }).click();
  await expect(lee.cell("ord-0002", "item")).toBeFocused();

  await kim.page.keyboard.press("F2");
  await expect(peer).toHaveAttribute("data-kind", "editing");
  await kim.page.keyboard.press("Escape");
  await kim.page.keyboard.press("Shift+ArrowDown");
  await kim.page.keyboard.press("Shift+ArrowRight");
  await expect(lee.page.locator('.omgr-peer[data-kind="range"]')).toHaveCount(3);
  // 표시는 셀의 글자에 섞이지 않는다.
  await expect(lee.cell("ord-0002", "item")).toHaveText("가상 여행기");

  await expect(park.page.locator(".omgr-crowd")).toContainText("3명이 보는 중");
  await expect(park.page.locator(".omgr-peer, .omgr-crowd-list:visible")).toHaveCount(0);
  const seen = park.told.frames.join("\n");
  expect(seen).toContain('"count":3');
  // 고칠 수 없는 행은 알려야 하므로 잠금의 행은 보낸다. 누구인지는 빼고 보낸다.
  for (const secret of ["김하늘", "이바다", "people", '"cell"', '"range"', '"by"']) expect(seen).not.toContain(secret);

  // 범위를 푼 다음에 여러 행의 표시가 남지 않는다.
  await kim.cell("ord-0009", "item").click();
  await expect(lee.page.locator(".omgr-peer")).toHaveCount(1);
  await kim.context.close();
  await expect(lee.page.locator(".omgr-peer")).toHaveCount(0);
  await expect(lee.page.locator(".omgr-crowd")).toContainText("2명이 보는 중");
  expect([...lee.told.errors, ...park.told.errors]).toEqual([]);
});

test.describe("다시 잇기", () => {
  test("간격을 늘려 잇고, 직접 이어도 구독이 겹치지 않으며 끊긴 동안의 변경만 받는다", async ({ join, server, demo }) => {
    await demo({ reset: true });
    const kim = await join("kim", { retry: "300" });
    await kim.page.evaluate(() => {
      const make = window.WebSocket;
      window.tries = [];
      window.WebSocket = class extends make { constructor(...given) { super(...given); window.tries.push(performance.now()); } };
    });
    const asked = kim.told.queries;
    await demo({ liveDown: true, dropLive: true });
    await expect.poll(() => kim.page.evaluate(() => tries.length), { timeout: 10_000 }).toBeGreaterThanOrEqual(4);
    const gaps = await kim.page.evaluate(() => tries.slice(1, 4).map((at, index) => at - tries[index]));
    expect(gaps[1]).toBeGreaterThan(gaps[0]);
    expect(gaps[2]).toBeGreaterThan(gaps[1]);
    await expect(kim.page.locator(".omgr-live-cut p")).toHaveText("연결이 끊겨 새 변경을 받지 못합니다.");
    await expect(kim.page.locator(".omgr-crowd")).not.toContainText("명이");
    await change(server, "ord-0003", { quantity: 61 });
    await change(server, "ord-0004", { quantity: 62 });
    await demo({ liveDown: false });
    const before = await kim.page.evaluate(() => tries.length);
    await kim.page.getByRole("button", { name: "지금 연결" }).click();
    await expect(kim.cell("ord-0003", "quantity")).toHaveText("61");
    await expect(kim.cell("ord-0004", "quantity")).toHaveText("62");
    await expect(kim.page.locator(".omgr-live-cut")).toBeHidden();
    // 이어 받았으므로 표를 다시 조회하지 않고, 예약한 시도도 남지 않는다. 다음 시도가 남았다면 왔을 때까지 기다린다.
    await kim.page.waitForTimeout(gaps[2] * 3);
    expect(await kim.page.evaluate(() => tries.length)).toBe(before + 1);
    expect(kim.told.queries).toBe(asked);
    await expect(kim.page.locator(".omgr-crowd")).toContainText("혼자 보는 중");
  });

  test("이어 줄 수 없으면 다시 조회한다", async ({ join, server, demo }) => {
    await demo({ reset: true });
    const kim = await join("kim");
    const asked = kim.told.queries;
    await demo({ liveDown: true, dropLive: true });
    await change(server, "ord-0003", { quantity: 61 });
    await demo({ forgetLive: true, liveDown: false });
    await expect(kim.cell("ord-0003", "quantity")).toHaveText("61");
    expect(kim.told.queries).toBeGreaterThan(asked);
    expect(await kim.run((side, grid) => grid.getLive().resyncs)).toBe(1);
  });

  test("표를 조회한 뒤 처음 이을 때까지의 변경도 보인다", async ({ join, server, demo }) => {
    await demo({ reset: true, liveDown: true });
    const early = join("kim", { retry: "400" });
    await new Promise((done) => { setTimeout(done, 1_000); });
    await change(server, "ord-0003", { quantity: 61 });
    await demo({ liveDown: false });
    const kim = await early;
    await expect(kim.cell("ord-0003", "quantity")).toHaveText("61");
  });

  test("표를 떼었다 다시 붙이면 그 사이의 변경과 접속자를 받는다", async ({ join, server, demo }) => {
    await demo({ reset: true });
    const kim = await join("kim");
    await kim.run((side, grid) => {
      side.home = grid.parentElement;
      grid.remove();
    });
    await change(server, "ord-0003", { quantity: 61 });
    await kim.run((side, grid) => { side.home.append(grid); });
    await expect(kim.cell("ord-0003", "quantity")).toHaveText("61");
    await expect(kim.page.locator(".omgr-crowd")).toContainText("혼자 보는 중");
    await change(server, "ord-0004", { quantity: 62 });
    await expect(kim.cell("ord-0004", "quantity")).toHaveText("62");
  });

  test("답만 잃은 저장은 두 번 반영하지 않는다", async ({ join, server, demo }) => {
    await demo({ reset: true });
    const kim = await join("kim");
    const { version } = await stored(server, "ord-0001");
    await demo({ failNext: { route: "save", afterWork: true } });
    await kim.edit("ord-0001", "quantity");
    await typed(kim, "70");
    await kim.page.keyboard.press("Enter");
    await expect.poll(() => kim.told.saves.length).toBe(1);
    await demo({ dropLive: true });
    await expect.poll(() => kim.told.saves.length).toBe(2);
    await expect.poll(() => kim.run((side, grid) => grid.getChanges().length)).toBe(0);
    expect(kim.told.saves[1].requestId).toBe(kim.told.saves[0].requestId);
    expect((await stored(server, "ord-0001")).version).toBe(version + 1);
    await expect(kim.cell("ord-0001", "quantity")).toHaveText("70");
  });
});

test("WebSocket, SSE와 앱이 만든 스트림의 결과가 같고, 그만두어도 조회는 된다", async ({ join, server, demo }) => {
  await demo({ reset: true });
  const [socket, events, own] = await Promise.all([join("kim"), join("kim", { wire: "events" }), join("kim")]);
  // 앱이 만든 스트림: 같은 서버의 SSE를 fetch로 직접 읽는다.
  await own.page.evaluate(async () => {
    const { followStream } = await import("omgr");
    const side = omgrExample.sides.kim;
    side.link = followStream(side.grid, ({ position, ready, message, lost }) => {
      const stop = new AbortController();
      (async () => {
        const answer = await fetch(`/api/live/events?user=kim&session=own${position === null ? "" : `&from=${position}`}`, { signal: stop.signal });
        ready();
        let rest = "";
        for await (const part of answer.body.pipeThrough(new TextDecoderStream())) {
          const lines = (rest + part).split("\n");
          rest = lines.pop();
          for (const line of lines) if (line.startsWith("data:")) message(line.slice(5));
        }
        lost();
      })().catch(() => {});
      return () => stop.abort();
    });
  });
  await expect.poll(() => own.run((side) => side.link.position !== null)).toBe(true);
  for (let at = 0; at < 20; at += 1) await change(server, `ord-000${1 + (at % 9)}`, { quantity: 100 + at, memo: `메모 ${at}` });
  const texts = (one) => one.page.locator(".omgr-rows").innerText();
  await expect(socket.cell("ord-0002", "quantity")).toHaveText("119");
  const want = await texts(socket);
  await expect.poll(() => texts(events)).toBe(want);
  await expect.poll(() => texts(own)).toBe(want);
  for (const one of [socket, events, own]) {
    expect((await one.run((side, grid) => grid.getLive())).applied).toBe(20);
    await one.run((side) => { side.link(); });
  }
  await change(server, "ord-0001", { quantity: 500 });
  await socket.page.waitForTimeout(400);
  await expect(socket.cell("ord-0001", "quantity")).not.toHaveText("500");
  await socket.run((side, grid) => grid.refresh());
  await expect(socket.cell("ord-0001", "quantity")).toHaveText("500");
});

test("SSE로 이어도 잠금과 접속자가 오간다", async ({ join, server, demo }) => {
  await demo({ reset: true });
  const [kim, lee] = await Promise.all([join("kim", { wire: "events" }), join("lee", { wire: "events" })]);
  await kim.edit("ord-0001", "quantity");
  await expect(lee.page.locator(".omgr-lock")).toHaveCount(1);
  await expect(lee.cell("ord-0001", "quantity").locator(".omgr-peer")).toHaveAttribute("data-kind", "editing");
});

test.describe("부하", () => {
  /** 브라우저가 처리하는 표에 변경을 쏟는다. */
  const ready = async (page, server, live) => {
    await page.goto(`${server}/two.html`);
    await page.evaluate(async (options) => {
      const { createGrid } = await import("omgr");
      document.body.innerHTML = '<main id="own"></main>';
      window.grid = await createGrid(document.querySelector("#own"), {
        label: "시세", rowKey: "id", height: 400, paging: "all", columns: [{ key: "name", title: "이름" }, { key: "price", title: "값", type: "number" }],
        rows: Array.from({ length: 2_000 }, (_, at) => ({ id: `r${at}`, name: `항목 ${at}`, price: 0 })), live: options,
      });
      window.hide = (hidden) => {
        Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
        document.dispatchEvent(new Event("visibilitychange"));
      };
    }, live);
  };
  const price = (page, key) => page.locator(`.omgr-rows tr[data-key="${key}"] td`).last();

  test("잦은 변경은 그리는 횟수만 줄이고 값은 하나도 빠뜨리지 않는다", async ({ page, server }) => {
    await ready(page, server, {});
    const stats = await page.evaluate(async () => {
      // 200ms 동안 화면 안팎의 행에 10,000건을 보낸다.
      let sent = 0;
      for (let turn = 0; turn < 20; turn += 1) {
        for (let at = 0; at < 500; at += 1, sent += 1) grid.applyChanges([{ type: "update", key: `r${sent % 2_000}`, values: { price: sent } }]);
        await new Promise((done) => { setTimeout(done, 10); });
      }
      await new Promise((done) => { setTimeout(done, 300); });
      return grid.getLive();
    });
    expect([stats.received, stats.applied, stats.skipped, stats.waiting]).toEqual([10_000, 10_000, 0, 0]);
    expect(stats.draws).toBeLessThan(30);
    await expect(price(page, "r0")).toHaveText("8000");
    await page.evaluate(() => grid.scrollToRow(2_000));
    await expect(price(page, "r1999")).toHaveText("9999");
  });

  test("뒤에 있는 탭은 돌아올 때 한 번에 그린다", async ({ page, server }) => {
    await ready(page, server, { background: 0 });
    await page.evaluate(async () => {
      hide(true);
      for (let at = 1; at <= 300; at += 1) grid.applyChanges([{ type: "update", key: "r0", values: { price: at } }]);
      await new Promise((done) => { setTimeout(done, 400); });
    });
    expect(await page.evaluate(() => grid.getLive())).toMatchObject({ waiting: 300, draws: 0 });
    await page.evaluate(() => hide(false));
    await expect(price(page, "r0")).toHaveText("300");
    expect(await page.evaluate(() => grid.getLive())).toMatchObject({ waiting: 0, draws: 1, applied: 300 });
  });

  test("한도를 넘으면 버리고 서버에서 다시 받는다", async ({ join, server, demo }) => {
    await demo({ reset: true });
    const kim = await join("kim");
    await kim.run((side, grid) => grid.setOptions({ live: { limit: 5, background: 0 } }));
    await kim.page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(() => kim.run((side) => side.link.state)).toBe("online");
    for (let at = 1; at <= 8; at += 1) await change(server, "ord-0001", { quantity: 200 + at });
    await expect.poll(() => kim.run((side, grid) => grid.getLive().skipped)).toBe(8);
    await kim.page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(kim.cell("ord-0001", "quantity")).toHaveText("208");
    expect(await kim.run((side, grid) => grid.getLive())).toMatchObject({ resyncs: 1, waiting: 0 });
  });
});
