// 테마, 크기와 상태를 조합해 찍는다. 자료와 시각은 고정한 가상 값이다.
import { expect, test } from "../e2e/fixtures.mjs";

const THEMES = ["omgr-light", "omgr-dark", "minimal", "enterprise", "spreadsheet", "modern-dark"];
const WIDTHS = [1280, 820];

const rows = Array.from({ length: 24 }, (_, at) => ({
  key: `k${at + 1}`, code: String(at + 1).padStart(4, "0"), item: ["가상 시집", "가상 여행기", "Sample Atlas"][at % 3], status: ["접수", "준비", "배송", "완료"][at % 4],
  amount: (at * 3700) % 41000, day: `2026-0${(at % 9) + 1}-15`, memo: at % 6 === 5 ? "첫 줄 메모\n둘째 줄 메모" : `가상 메모 ${at + 1}`,
}));

/** 상태마다 더할 옵션과 표를 만든 뒤에 할 일 */
const STATES = {
  basic: {},
  pinned: { options: { pin: true, pinnedRows: { top: ["k3"], bottom: ["k5"] } } },
  long: { options: { long: true } },
  selected: { after: async (page) => {
    for (const key of ["k2", "k4"]) await page.locator(`tbody tr[data-key="${key}"] .omgr-check input`).click();
    await page.evaluate(() => window.grid.focusCell(1, 1));
    await page.locator('tbody tr[data-key="k6"] td').nth(4).click({ modifiers: ["Shift"] });
  } },
  empty: { options: { rows: [] }, status: "empty" },
  loading: { options: { pending: true }, status: "loading" },
  editing: {
    options: { editing: { when: "manual", rows: { add: true, remove: true } }, edit: true, aggregates: { columns: { amount: ["sum", "avg"] } }, statusItems: ["changes"] },
    after: async (page) => {
      await page.evaluate(() => {
        const { grid } = window;
        grid.setCells([{ key: "k1", column: "item", value: "고친 품목" }, { key: "k2", column: "amount", value: 9_999_999 }]);
        grid.deleteRows(["k4"]);
        grid.addRow({ code: "0100" });
        grid.editCell("k3", "status");
      });
      await expect(page.locator(".omgr-choice")).not.toHaveCount(0);
    },
  },
  // 채우기 손잡이, 찾은 셀, 찾기 줄과 바꾼 뒤의 알림
  range: {
    options: { editing: { when: "manual" }, edit: true, find: true },
    after: async (page) => {
      const cells = page.locator('tbody tr[data-key="k2"] td');
      await cells.nth(4).click();
      await page.keyboard.press("Shift+ArrowDown");
      await page.keyboard.press("Control+d");
      await expect(page.locator(".omgr-batch-note")).toBeVisible();
      await page.evaluate(() => window.grid.openFind({ text: "시집", replace: true }));
      // 표의 높이는 찾기 줄이 생긴 다음 프레임에 맞춰진다. 그 전에 찾으면 스크롤할 거리가 달라진다.
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
      await page.locator(".omgr-find").getByRole("combobox").selectOption("all");
      await expect(page.locator(".omgr-found-now")).toHaveCount(1);
    },
  },
  batch: {
    options: { editing: { when: "manual" }, edit: true },
    after: async (page) => {
      await page.evaluate(() => { window.grid.focusCell(1, 1); window.grid.paste("새 품목\t없는 상태\t1000\n둘째\t접수\t많음"); });
      await expect(page.getByRole("dialog")).toBeVisible();
    },
  },
  jobs: {
    options: { jobs: true },
    after: async (page) => {
      await page.evaluate(() => window.grid.openJobs());
      await expect(page.locator(".omgr-jobs-item")).toHaveCount(4);
    },
  },
  tree: {
    options: { treed: true, tree: { parent: "up", expanded: true, select: "all" } },
    after: async (page) => {
      await page.locator('tbody tr[data-key="k4"] .omgr-check input').click();
      await page.locator('tbody tr[data-key="k1"] .omgr-twisty').hover();
    },
  },
  // 두 단계의 묶음, 소계와 기준 영역
  group: {
    options: { grouped: true, group: { by: ["status", { key: "day", unit: "quarter" }], expanded: 1 } },
    after: async (page) => {
      await page.locator("tr.omgr-heading").nth(1).click();
      await expect(page.locator("tbody tr[data-key]:not(.omgr-heading)")).not.toHaveCount(0);
    },
  },
  // 구성 패널을 편 피벗. 행과 열의 합계가 있다.
  pivot: {
    after: async (page, theme) => {
      await page.evaluate(async ({ theme, rows }) => {
        const { createPivot } = await import("omgr");
        window.grid.destroy();
        window.pivot = await createPivot(document.querySelector("#box"), {
          theme, rows, rowKey: "key", label: "주문", height: 430, panel: "open",
          fields: [{ key: "item", title: "품목" }, { key: "status", title: "상태" }, { key: "amount", title: "금액", type: "number" }, { key: "day", title: "주문일", type: "date" }],
          pivot: { rows: ["item"], columns: [{ key: "day", unit: "quarter" }], values: [{ key: "amount", kind: "sum" }, { key: null }] },
        });
      }, { theme, rows });
      await expect(page.locator("omgr-pivot omgr-grid")).toHaveAttribute("data-status", "ready");
    },
  },
  // 인쇄 창. 한도를 넘은 결과에서 지금 쪽을 권하고 나눌 쪽을 알린다.
  print: {
    options: { printing: { maxRows: 20, scale: 100, paper: "A5" }, egress: { print: { reason: "required" } } },
    after: async (page) => {
      await page.evaluate(() => window.grid.openPrint());
      await expect(page.locator(".omgr-print-plan")).toContainText("쪽");
    },
  },
  // 수식 입력줄, 열 글자와 행 번호, 참조 색과 추천 창
  formulas: {
    options: { calc: true, editing: { when: "manual" } },
    after: async (page) => {
      await page.locator('tbody tr[data-key="k2"] td').nth(5).click();
      await page.keyboard.type("=SUM(D1:D3");
      await expect(page.locator(".omgr-formula-help")).toBeVisible();
      await expect(page.locator("td[data-ref]")).toHaveCount(3);
    },
  },
  // 다른 표에 내역을 보이고 있는 행
  linked: {
    after: async (page) => {
      await page.evaluate(async () => {
        const { createGrid, linkGrids } = await import("omgr");
        const at = document.createElement("div");
        const child = await createGrid(at, { rows: [], columns: [{ key: "of", title: "주문" }], parent: { column: "of" } });
        document.body.append(at);
        linkGrids(window.grid, child, { detail: true });
        window.grid.focusCell(2, 1);
      });
      await expect(page.locator('#box tbody tr[aria-current="true"]')).toHaveCount(1);
    },
  },
  // 계열을 나눈 차트. 하나를 골라 표를 좁히고 표에서 고른 행의 막대를 강조한다.
  chart: {
    after: async (page) => {
      await page.evaluate(async () => {
        const [{ createChart }, engine] = await Promise.all([import("/dist/charts.js"), import("/frameworks/echarts.js")]);
        window.chart = createChart(window.grid, { engine, place: document.querySelector("#box").clientWidth > 1000 ? "right" : "top", x: "item", series: "status", values: ["amount"] });
      });
      await expect(page.locator(".omgr-chart-legend li")).toHaveCount(4);
      await page.locator('tbody tr[data-key="k2"] .omgr-check input').click();
      await page.evaluate(() => window.chart.select([{ x: "가상 여행기", series: "준비" }, { x: "가상 시집", series: "배송" }]));
      await expect(page.locator(".omgr-chart-picks")).toContainText("2");
    },
  },
  // 줄이 오른쪽에서 시작하는 표. 고정 열, 정렬 표시와 메뉴가 거울처럼 놓인다.
  rtl: {
    options: { pin: true, direction: "rtl", editing: { when: "manual" }, edit: true },
    after: async (page) => {
      await page.locator('tbody tr[data-key="k2"] td').nth(2).click();
      await page.keyboard.press("Shift+ArrowLeft");
      await page.locator('tbody tr[data-key="k5"] td').nth(2).click({ button: "right" });
    },
  },
  cards: { options: { cards: { mode: "card", badge: "status" } }, after: (page) => page.locator('tbody tr[data-key="k1"] .omgr-check input').click() },
  waiting: { status: "needsInput", options: { parent: { column: "memo", empty: "고객을 고르면 주문이 보입니다." } } },
  menu: { after: (page) => page.locator('tbody tr[data-key="k3"] td').nth(2).click({ button: "right" }) },
};

// 휴대폰에서 고치는 창은 화면을 채운다.
for (const theme of ["omgr-light", "omgr-dark"]) {
  test(`${theme} 390px 편집 창`, async ({ page, server }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto(`${server}/two.html`);
    await page.evaluate(async ({ theme, rows }) => {
      const { createGrid } = await import("omgr");
      document.body.innerHTML = '<div id="box"></div>';
      window.grid = await createGrid(document.querySelector("#box"), {
        theme, rows, rowKey: "key", label: "주문", editing: { when: "manual", sheet: true },
        columns: [{ key: "code", title: "주문 코드" }, { key: "status", title: "상태", editable: true, options: ["접수", "준비", "배송", "완료"].map((value) => ({ value, label: value })) }, { key: "amount", title: "금액", type: "number", editable: true }],
      });
    }, { theme, rows });
    await expect(page.locator("omgr-grid")).toHaveAttribute("data-status", "ready");
    await page.evaluate(() => { window.grid.focusCell(1, 1); window.grid.runCommand("editCell"); });
    await expect(page.locator(".omgr-edit-sheet").getByRole("option")).not.toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    await expect(page).toHaveScreenshot(`${theme}-390-sheet.png`);
  });
}

// 좁은 화면에서 달라지는 것은 배치라 한 테마로만 찍는다.
for (const theme of THEMES) for (const width of theme === "omgr-light" ? WIDTHS : WIDTHS.slice(0, 1)) for (const [name, state] of Object.entries(STATES)) {
  test(`${theme} ${width}px ${name}`, async ({ page, server }) => {
    await page.setViewportSize({ width, height: 560 });
    await page.clock.setFixedTime(new Date("2026-02-02T09:00:00+09:00"));
    await page.goto(`${server}/two.html`);
    await page.evaluate(async ({ theme, rows, options }) => {
      const { pin, long, pending, edit, jobs, treed, grouped, calc, ...rest } = options;
      const { createGrid } = await import("omgr");
      document.body.innerHTML = '<div id="box"></div>';
      document.body.style.background = theme.includes("dark") ? "#171b1f" : "#ffffff";
      document.querySelector("#box").style.padding = "16px";
      window.grid = await createGrid(document.querySelector("#box"), {
        theme, height: 520, pageSize: 10, label: "주문", rowKey: "key",
        layout: { preset: "management", title: "주문" },
        toolbar: { show: "both", items: ["copy", { align: "end", command: "settings" }, "maximize"] },
        filters: [{ key: "status", label: "상태", options: ["접수", "준비"].map((value) => ({ value, label: value })) }],
        columns: [
          { key: "code", title: long ? "아주 길어서 머리글에 다 들어가지 않는 주문 코드의 이름" : "주문 코드", width: 110, ...(pin ? { pin: "left" } : {}) },
          { key: "item", title: "품목", editable: edit, ...(treed ? { searchable: true, width: 200 } : {}) },
          { key: "status", title: "상태", ...(edit ? { editable: true, options: ["접수", "준비", "배송", "완료"].map((value) => ({ value, label: value })) } : {}), cell: { kind: "badge", tones: { 접수: "neutral", 준비: "warning", 배송: "info", 완료: "success" } } },
          { key: "amount", title: "금액", type: "number", ...(treed || grouped ? { rollup: "sum" } : {}), ...(edit ? { editable: true, rules: { max: 100_000 } } : {}), ...(pin ? { pin: "right" } : {}) },
          ...(calc ? [{ key: "extra", title: "계산", type: "number", width: 220, editable: true, formulas: true }] : []),
          { key: "day", title: "주문일", type: "date" },
          { key: "memo", title: "메모", width: long ? 90 : 420 },
        ],
        ...(jobs ? { jobs: {
          list: async () => ({ jobs: [
            { jobId: "a", title: "월말 주문", status: "running", createdAt: "2026-02-02T08:59:00+09:00", done: 4100, total: 12_000, progress: 0.34, remaining: 180 },
            { jobId: "b", title: "분기 대장", status: "done", createdAt: "2026-02-02T08:40:00+09:00", total: 12_000, expiresAt: "2026-02-02T10:00:00+09:00", downloads: { used: 1, max: 10 } },
            { jobId: "c", kind: "import", title: "거래처 묶음", status: "partial", createdAt: "2026-02-02T08:30:00+09:00", applied: 997, excluded: 3 },
            { jobId: "d", title: "지난달 주문", status: "failed", code: "EXPORT_GENERATION_FAILED", createdAt: "2026-02-02T08:20:00+09:00" },
          ] }),
          ...Object.fromEntries(["cancel", "retry", "regenerate", "download", "errors"].map((name) => [name, async () => ({})])),
        } } : {}),
        ...(pending ? { loadRows: () => new Promise(() => {}) } : { rows: treed ? rows.map((row, at) => ({ ...row, up: at % 6 === 0 ? null : at % 3 === 0 ? `k${at - 2}` : `k${at - (at % 3) + 1}` })) : rows }),
        ...rest,
      });
    }, { theme, rows, options: state.options ?? {} });
    await expect(page.locator("omgr-grid")).toHaveAttribute("data-status", state.status ?? "ready");
    await page.evaluate(() => document.fonts.ready);
    await state.after?.(page, theme);
    await expect(page).toHaveScreenshot(`${theme}-${width}-${name}.png`);
  });
}

// 바탕색으로 그린 정렬 표시는 강제 색에서 사라지기 쉽다.
test("강제 색의 정렬 머리글", async ({ page, server }) => {
  await page.emulateMedia({ forcedColors: "active", colorScheme: "light" });
  await page.setViewportSize({ width: 820, height: 200 });
  await page.goto(`${server}/two.html`);
  await page.evaluate(async (given) => {
    const { createGrid } = await import("omgr");
    document.body.innerHTML = '<div id="box" style="padding:16px"></div>';
    window.grid = await createGrid(document.querySelector("#box"), {
      rowKey: "key", rows: given.slice(0, 3), columns: [{ key: "code", title: "주문 코드" }, { key: "item", title: "품목" }, { key: "amount", title: "금액", type: "number" }],
      defaultSort: [{ key: "item", direction: "asc" }, { key: "amount", direction: "desc" }],
    });
  }, rows);
  await expect(page.locator("tr[data-key]")).toHaveCount(3);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator(".omgr-table thead")).toHaveScreenshot("forced-colors-sort.png");
});
