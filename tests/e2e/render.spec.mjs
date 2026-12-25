// 사용자 정의 셀, 움직임과 두 표의 분할선
import { fileURLToPath } from "node:url";
import { expect, Grid, test } from "./fixtures.mjs";

// 기본 설정은 움직임을 줄이므로 여기서는 켠다.
test.use({ contextOptions: { reducedMotion: "no-preference" } });

async function blank(page, server) {
  await page.goto(`${server}/two.html`);
  await page.evaluate(async () => {
    const { createGrid, createSplit, renderWith } = await import("omgr");
    Object.assign(window, { createGrid, createSplit, renderWith });
    document.body.replaceChildren();
    window.sleep = (time) => new Promise((resolve) => setTimeout(resolve, time));
    window.errors = [];
    document.addEventListener("omgr-error", (event) => window.errors.push(event.detail.code));
    // 모든 움직임을 기록한다.
    window.animated = [];
    const { animate } = Element.prototype;
    Element.prototype.animate = function record(frames, options) {
      window.animated.push({ tag: this.tagName, className: this.className, key: this.closest("tr")?.dataset.key, frames: JSON.stringify(frames), duration: options.duration });
      return animate.call(this, frames, options);
    };
    window.stats = { mount: 0, update: 0, unmount: 0, live: 0 };
    window.probe = (more = {}) => ({
      kind: "custom",
      mount(element, { value, key, column, signal }) {
        window.stats.mount += 1;
        window.stats.live += 1;
        signal.addEventListener("abort", () => { window.stats.live -= 1; });
        const button = Object.assign(document.createElement("button"), { type: "button", textContent: `실행 ${value}` });
        button.addEventListener("click", () => window.clicks.push(`${key}/${column}`), { signal });
        element.dataset.owner = `${key}/${column}`;
        element.append(button);
        // 늦게 도착하는 이미지. 해제 여부를 보지 않고 넣어 다른 행에 섞이는지 본다.
        setTimeout(() => {
          const image = Object.assign(new Image(), { alt: `${key}/${column}`, width: 8, height: 8 });
          image.src = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
          element.append(image);
        }, 30);
        return { element, button };
      },
      update({ button }, { value }) {
        window.stats.update += 1;
        button.textContent = `실행 ${value}`;
      },
      unmount() { window.stats.unmount += 1; },
      ...more,
    });
    window.clicks = [];
    window.make = async (options) => {
      const container = document.body.appendChild(document.createElement("div"));
      container.style.width = "900px";
      return createGrid(container, options);
    };
  });
}

const stats = (page) => page.evaluate(() => window.stats);
const drawn = (page) => page.evaluate(() => document.querySelectorAll(".omgr-cell-custom").length);
/** mount에서 unmount를 뺀 수가 그려진 셀 수와 같고 구독도 그만큼만 남는다. */
async function balanced(page) {
  await expect(async () => {
    const [{ mount, unmount, live }, cells] = [await stats(page), await drawn(page)];
    expect(mount - unmount).toBe(cells);
    expect(live).toBe(cells);
  }).toPass();
}

test("가로와 세로 스크롤을 되풀이해도 사용자 정의 셀이 남지 않는다", async ({ page, server, demo }) => {
  await blank(page, server);
  await page.evaluate(async () => {
    const columns = Array.from({ length: 40 }, (_, at) => ({ key: `c${at}`, title: `열 ${at}`, width: 110, ...(at % 4 === 1 && { cell: window.probe() }) }));
    const rows = Array.from({ length: 1000 }, (_, index) => ({ key: `k${index}`, ...Object.fromEntries(columns.map(({ key }) => [key, `${index}`])) }));
    window.opened = [];
    window.grid = await window.make({ columns, rows, paging: "all", height: 360, rowClick: "detail", openDetail: ({ key }) => window.opened.push(key) });
  });
  const grid = new Grid(page);
  await grid.settle();
  await balanced(page);
  const scroll = grid.element.locator(".omgr-scroll");
  const memory = () => page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0);
  const before = await memory();
  const frames = await scroll.evaluate(async (element) => {
    const gaps = [];
    let last = performance.now();
    for (let pass = 0; pass < 4; pass += 1) {
      for (const [top, left] of [[4000, 0], [4000, 2500], [20000, 4400], [0, 1200], [0, 0]]) {
        element.scrollTo(left, top);
        await new Promise((resolve) => requestAnimationFrame(resolve));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        gaps.push(performance.now() - last);
        last = performance.now();
      }
    }
    return Math.round(Math.max(...gaps));
  });
  await page.waitForTimeout(100);
  await balanced(page);
  const counted = await stats(page);
  test.info().annotations.push({ type: "측정", description: `mount ${counted.mount}, unmount ${counted.unmount}, 구독 ${counted.live}, 두 프레임 최대 ${frames}ms, 힙 ${before} → ${await memory()}` });
  // 늦게 온 이미지는 만든 셀에만 있다.
  const wrong = await page.evaluate(() => [...document.querySelectorAll(".omgr-cell-custom")].filter((holder) => {
    const owner = `${holder.closest("tr").dataset.key}/${holder.closest("td").dataset.focus.split(":")[2]}`;
    return holder.dataset.owner !== owner || holder.querySelectorAll("img").length > 1 || [...holder.querySelectorAll("img")].some((image) => image.alt !== owner);
  }).length);
  expect(wrong).toBe(0);

  await grid.row("k0").getByRole("button", { name: "실행 0" }).first().click();
  expect(await page.evaluate(() => [window.clicks, window.opened])).toEqual([["k0/c1"], []]);
  // 단추에서 끌기 시작하면 셀 범위를 고르지 않는다.
  const from = await grid.row("k0").getByRole("button").first().boundingBox();
  await page.mouse.move(from.x + 5, from.y + 5);
  await page.mouse.down();
  await page.mouse.move(from.x + 250, from.y + 90, { steps: 5 });
  await page.mouse.up();
  expect(await grid.element.evaluate((element) => element.getCells().count)).toBeLessThanOrEqual(1);

  await grid.element.evaluate((element) => element.remove());
  const last = await stats(page);
  expect(last).toMatchObject({ unmount: last.mount, live: 0 });
});

test("다시 받은 행은 갱신하고 열 숨김, 언어 변경, 해제에서 한 번씩 뗀다", async ({ page, server, demo, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server });
  await blank(page, server);
  await page.evaluate(async () => {
    window.turn = 0;
    window.grid = await window.make({
      columns: [
        { key: "name", title: "이름" },
        { key: "size", title: "크기", type: "number", cell: window.probe(), format: (value) => `${value}개` },
        { key: "memo", title: "메모", cell: window.probe(), searchable: true },
      ],
      loadPage: async ({ page: number, pageSize }) => {
        window.turn += 1;
        const keys = window.turn < 3 ? ["a", "b", "c"] : ["a", "b", "d"];
        return { rows: keys.map((key, index) => ({ key, name: `이름 ${key}`, size: index + window.turn, memo: `메모 ${key}` })), total: 3, page: number, pageSize, resultId: String(window.turn) };
      },
    });
  });
  const grid = new Grid(page);
  await grid.settle();
  await balanced(page);
  expect(await stats(page)).toMatchObject({ mount: 6, update: 0, unmount: 0 });
  await grid.element.evaluate((element) => { window.kept = element.querySelector("tr[data-key=a] .omgr-cell-custom"); });
  await grid.row("a").getByRole("button").first().focus();

  await grid.element.evaluate((element) => element.refresh());
  await expect(grid.row("a").getByRole("button").first()).toHaveText("실행 2");
  expect(await stats(page)).toMatchObject({ mount: 6, update: 6, unmount: 0 });
  expect(await page.evaluate(() => window.kept === document.querySelector("tr[data-key=a] .omgr-cell-custom"))).toBe(true);
  await expect(grid.row("a").getByRole("button").first()).toBeFocused();

  await grid.element.evaluate((element) => element.refresh());
  await expect(grid.row("d")).toBeVisible();
  await balanced(page);
  expect(await stats(page)).toMatchObject({ mount: 8, update: 10, unmount: 2 });

  await grid.element.evaluate((element) => element.setColumnHidden("memo", true));
  await balanced(page);
  expect(await stats(page)).toMatchObject({ mount: 8, unmount: 5 });

  // 복사는 화면의 글자가 아니라 열의 값과 format을 쓴다.
  await grid.element.evaluate((element) => element.focusCell(0, 1));
  await page.keyboard.press("ControlOrMeta+c");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("3개");

  await grid.element.evaluate((element) => element.setLocale("en"));
  await balanced(page);
  expect(await stats(page)).toMatchObject({ mount: 11, unmount: 8 });

  await grid.element.evaluate((element) => element.setColumnHidden("memo", false));
  await grid.find("메모 b");
  await expect(grid.element.locator("td.omgr-cell-match")).toHaveCount(3);
  await expect(grid.element.locator(".omgr-cell-custom mark")).toHaveCount(0);

  await grid.element.evaluate((element) => element.revokeAccess());
  await expect(async () => {
    const { mount, unmount, live } = await stats(page);
    expect([mount - unmount, live]).toEqual([0, 0]);
  }).toPass();
});

test("사용자 정의 셀이 던지면 값을 보이고 나머지는 계속 정리한다", async ({ page, server, demo }) => {
  await blank(page, server);
  await page.evaluate(async () => {
    window.log = [];
    window.grid = await window.make({
      columns: [
        { key: "name", title: "이름" },
        { key: "bad", title: "실패", cell: { kind: "custom", mount(element) { element.append("반쯤"); throw new Error("mount"); } } },
        { key: "size", title: "크기", cell: window.probe({ unmount() { window.stats.unmount += 1; throw new Error("unmount"); } }) },
        {
          key: "react", title: "함수", cell: window.renderWith((element, { value }) => {
            element.textContent = `그림 ${value}`;
            window.log.push(`render ${value}`);
            return () => window.log.push(`cleanup ${value}`);
          }),
        },
      ],
      rows: [{ key: "a", name: "가", bad: "원래 값", size: 1, react: 1 }, { key: "b", name: "나", bad: "둘", size: 2, react: 2 }],
    });
  });
  const grid = new Grid(page);
  await grid.settle();
  await expect(grid.row("a").locator("td").nth(2)).toHaveText("원래 값");
  await expect.poll(() => page.evaluate(() => window.errors)).toContain("HANDLER_FAILED");

  await page.evaluate(() => window.grid.setRows([{ key: "a", name: "가", bad: "바뀜", size: 1, react: 9 }]));
  await expect(grid.row("a")).toContainText("그림 9");
  await expect(grid.row("b")).toHaveCount(0);
  await throwing();
  expect(await page.evaluate(() => window.log)).toEqual(["render 1", "render 2", "render 9", "cleanup 2"]);

  await page.evaluate(() => window.grid.remove());
  expect(await stats(page)).toMatchObject({ mount: 2, unmount: 2, live: 0 });
  expect(await page.evaluate(() => window.log.at(-1))).toBe("cleanup 9");

  async function throwing() {
    await expect.poll(() => stats(page)).toMatchObject({ mount: 2, update: 1, unmount: 1, live: 1 });
  }
});

const people = () => Array.from({ length: 12 }, (_, index) => ({ key: `k${index}`, name: `이름 ${(index * 7) % 12}`, size: index }));

async function twins(page) {
  await page.evaluate(async (rows) => {
    const columns = [{ key: "name", title: "이름" }, { key: "size", title: "크기", type: "number" }];
    window.tables = [];
    for (const motion of ["auto", "none"]) window.tables.push(await window.make({ columns, rows: rows.map((row) => ({ ...row })), motion, pageSize: 10, pageSizes: [10, 100] }));
  }, people());
}

const look = (page, index) => page.evaluate((at) => {
  const table = window.tables[at];
  return {
    keys: [...table.querySelectorAll("tbody tr[data-key]")].map((row) => row.dataset.key),
    selected: [...table.querySelectorAll('tr[aria-selected="true"]')].map((row) => row.dataset.key),
    current: table.getCells().current,
    focused: table.contains(document.activeElement) ? document.activeElement.dataset.focus ?? document.activeElement.className : null,
    left: table.querySelectorAll(".omgr-ghosts, .omgr-flip").length,
  };
}, index);
const moves = (page) => page.evaluate(() => window.animated.splice(0));

test("움직임을 켠 표와 끈 표의 행 순서, 초점과 선택이 같다", async ({ page, server, demo }) => {
  await blank(page, server);
  await twins(page);
  await expect(page.locator('omgr-grid[data-status="ready"]')).toHaveCount(2);
  expect(await moves(page)).toEqual([]);

  // 초점은 한 곳에만 있으므로 표마다 같은 초점에서 시작해 차례로 견준다. 끈 표를 먼저 해서 기록에는 켠 표만 남는다.
  const act = async (run) => {
    const seen = [];
    for (const index of [1, 0]) {
      await page.evaluate(`(async (table) => { table.focusCell(1, 0); window.animated.length = 0; await (${run})(table); })(window.tables[${index}])`);
      await page.waitForTimeout(300);
      seen.push(await look(page, index));
    }
    const [none, auto] = seen;
    expect(auto).toEqual(none);
    expect(auto.left).toBe(0);
  };

  await act((table) => table.toggleRow("k3"));
  await act((table) => table.setSort("name", "asc"));
  const sorted = await moves(page);
  expect(sorted.some(({ frames }) => frames.includes("translateY"))).toBe(true);
  expect(sorted.every(({ duration }) => duration <= 200)).toBe(true);
  expect(sorted.length).toBeLessThanOrEqual(20);

  // 열을 옮기면 머리글과 셀이 가로로 움직인다.
  await act((table) => table.moveColumn("size", { before: "name" }));
  expect((await moves(page)).filter(({ frames }) => frames.includes("translateX")).map(({ tag }) => tag)).toContain("TH");

  // 쪽 넘기기와 언어 변경에는 쓰지 않는다.
  for (const run of [(table) => table.setPage(2), (table) => table.setPage(1), (table) => table.setLocale("en")]) {
    await act(run);
    expect(await moves(page)).toEqual([]);
  }

  // 같은 키를 다시 받으면 달라진 셀만 강조하고 사라지는 행은 흐려진다.
  await act((table) => {
    table.setRows(Array.from({ length: 12 }, (_, index) => ({ key: `k${index}`, name: `이름 ${(index * 7) % 12}`, size: index === 0 ? 100 : index })).filter(({ key }) => key !== "k7"));
  });
  const changed = await moves(page);
  expect(changed.filter(({ frames }) => frames.includes("backgroundColor")).map(({ key }) => key)).toEqual(["k0"]);
  expect(changed.some(({ className }) => className === "omgr-ghosts")).toBe(true);

  // 움직이는 중에 다시 그리면 앞선 움직임을 바로 끝낸다.
  await act(async (table) => {
    table.setSort("size", "asc");
    await window.sleep(30);
    table.setSort("size", "desc");
  });

  await page.emulateMedia({ reducedMotion: "reduce" });
  await act((table) => table.setSort("name", "desc"));
  expect(await moves(page)).toEqual([]);
});

test("60행 넘게 바뀌면 바로 바꾸고 메뉴용 함수는 끝난 뒤 남지 않는다", async ({ page, server, demo }) => {
  await blank(page, server);
  await page.evaluate(async () => {
    const rows = Array.from({ length: 100 }, (_, index) => ({ key: `k${index}`, size: index }));
    window.grid = await window.make({ columns: [{ key: "size", title: "크기", type: "number" }], rows, pageSize: 100, pageSizes: [100] });
  });
  await new Grid(page).settle();
  await page.evaluate(() => window.grid.setSort("size", "desc"));
  await expect(page.locator("tbody tr[data-key]").first()).toHaveAttribute("data-key", "k99");
  expect(await moves(page)).toEqual([]);

  // 배포 파일에는 묶여 있으므로 원본을 내준다.
  await page.route("**/motion.js", (route) => route.fulfill({ path: fileURLToPath(new URL("../../crates/omgr-web/js/motion.js", import.meta.url)) }));
  expect(await page.evaluate(async () => {
    const { appear, vanish } = await import("/motion.js");
    const menu = document.body.appendChild(document.createElement("div"));
    appear(menu);
    await vanish(menu);
    return [window.animated.length, menu.getAnimations().filter((item) => item.playState !== "finished").length, getComputedStyle(menu).opacity];
  })).toEqual([2, 0, "1"]);
});

test("두 표 사이의 분할선을 끌고 키로 옮기며 해제하면 되돌린다", async ({ page, server, demo }) => {
  await blank(page, server);
  await page.evaluate(async (rows) => {
    const box = document.body.appendChild(document.createElement("div"));
    box.id = "box";
    Object.assign(box.style, { width: "1008px", height: "500px" });
    const columns = [{ key: "name", title: "이름" }, { key: "size", title: "크기", type: "number" }];
    for (let index = 0; index < 2; index += 1) await window.createGrid(box.appendChild(document.createElement("div")), { columns, rows, height: "parent" });
    window.before = box.outerHTML.replace(/<omgr-grid.*?<\/omgr-grid>/gs, "");
    window.ratios = [];
    window.split = window.createSplit(box, { min: 200, on: (ratio) => window.ratios.push(Math.round(ratio * 1000) / 1000) });
  }, people());
  const handle = page.getByRole("separator");
  const widths = () => page.evaluate(() => [...document.querySelectorAll("#box > .omgr-split-pane")].map((pane) => Math.round(pane.getBoundingClientRect().width)));
  const aligned = () => page.evaluate(() => [...document.querySelectorAll("#box omgr-grid")].every((grid) => {
    const head = [...grid.querySelectorAll("thead th")];
    const body = [...grid.querySelector("tbody tr[data-key]").cells];
    return head.length === body.length && head.every((cell, at) => Math.abs(cell.getBoundingClientRect().left - body[at].getBoundingClientRect().left) < 1);
  }));
  expect(await widths()).toEqual([500, 500]);
  await expect(handle).toHaveAttribute("aria-valuenow", "50");
  await expect(handle).toHaveAttribute("tabindex", "0");

  const at = await handle.boundingBox();
  await page.mouse.move(at.x + 4, at.y + 50);
  await page.mouse.down();
  await page.mouse.move(at.x + 204, at.y + 80, { steps: 5 });
  expect(await page.evaluate(() => window.ratios)).toEqual([]);
  await page.mouse.up();
  expect(await widths()).toEqual([700, 300]);
  expect(await page.evaluate(() => window.ratios)).toEqual([0.7]);
  await expect.poll(aligned).toBe(true);

  await handle.press("ArrowLeft");
  expect(await widths()).toEqual([650, 350]);
  await handle.press("Home");
  expect(await widths()).toEqual([200, 800]);
  await handle.press("End");
  expect(await widths()).toEqual([800, 200]);
  await handle.dblclick();
  expect(await widths()).toEqual([500, 500]);

  // 좁아지면 비율은 남기고 보이는 크기만 줄인다.
  await page.evaluate(() => window.split.setRatio(0.75));
  await page.evaluate(() => { document.querySelector("#box").style.width = "308px"; });
  await expect.poll(widths).toEqual([225, 75]);
  await page.evaluate(() => { document.querySelector("#box").style.width = "608px"; });
  await expect.poll(widths).toEqual([400, 200]);
  expect(await page.evaluate(() => window.split.ratio)).toBe(0.75);
  await page.evaluate(() => { document.querySelector("#box").style.width = "1008px"; });
  await expect.poll(widths).toEqual([750, 250]);
  await expect.poll(aligned).toBe(true);

  const restored = await page.evaluate(() => {
    window.split.destroy();
    window.split.destroy();
    const box = document.querySelector("#box");
    return [box.outerHTML.replace(/<omgr-grid.*?<\/omgr-grid>/gs, ""), window.before, box.querySelectorAll(".omgr-split-pane, .omgr-split-handle").length];
  });
  expect(restored[0]).toBe(restored[1]);
  expect(restored[2]).toBe(0);
  expect(await page.evaluate(() => {
    try {
      window.createSplit(document.body.appendChild(document.createElement("div")));
    } catch (error) {
      return error.path;
    }
    return null;
  })).toBe("container.children");
});

test("볼 수 없게 된 열의 값은 사라지는 행에도 남지 않는다", async ({ page, server }) => {
  await blank(page, server);
  const seen = await page.evaluate(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    let columns = ["name", "secret"];
    const rows = Array.from({ length: 6 }, (_, at) => ({ key: `k${at}`, name: `이름 ${at}`, secret: `비밀 ${at}` }));
    const grid = await window.createGrid(host, {
      columns: [{ key: "name", title: "이름" }, { key: "secret", title: "비밀" }],
      loadPage: async ({ page, pageSize }) => {
        const list = columns.length === 2 ? rows : rows.slice(2).map(({ key, name }) => ({ key, name }));
        return { rows: list, total: list.length, page, pageSize, resultId: String(list.length), columns };
      },
    });
    await window.sleep(100);
    columns = ["name"];
    const found = [];
    const watch = new MutationObserver(() => { if (host.querySelector(".omgr-ghosts")?.textContent.includes("비밀")) found.push("비밀"); });
    watch.observe(host, { childList: true, subtree: true });
    grid.refresh();
    await window.sleep(300);
    return { found, text: host.textContent.includes("비밀 ") };
  });
  expect(seen).toEqual({ found: [], text: false });
});
