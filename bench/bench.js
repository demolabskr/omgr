// 측정 화면과 단계 하나를 실행하는 코드. `?worker`로 연 문서는 `window.bench.runStep`만 내놓는다.
// run.mjs는 단계마다 새 브라우저에서, 화면은 단계마다 새 iframe에서 부른다.

import { fakeServer, makeColumns, makeConfig, makeRows, SEARCH_TERM, sortPlan } from "./data.js";
import { createSteps, finishStep, formatSteps, noteStep, recoverSteps, scrollSummary, startStep, summary, round } from "./report.js";

const SCROLL_FRAMES = 120;
const SCROLL_STEP = 120;

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
/** 다음 화면이 그려진 직후 */
const painted = async () => {
  await frame();
  await new Promise((resolve) => setTimeout(resolve, 0));
};
const dataRows = (grid) => grid.querySelectorAll("tbody tr[data-key]").length;

/** `trigger`가 일으킨 조회가 그려질 때까지의 시간 */
async function timedQuery(grid, trigger) {
  const off = [];
  const done = new Promise((resolve, reject) => {
    off.push(grid.once("query", resolve), grid.once("error", ({ code }) => reject(new Error(`omgr 오류 ${code}`))));
  });
  try {
    const started = performance.now();
    trigger();
    await done;
    await painted();
    return performance.now() - started;
  } finally {
    off.forEach((stop) => stop());
  }
}

async function measureMemory(wasm, metrics) {
  metrics.memory = {
    jsHeapBytes: performance.memory?.usedJSHeapSize ?? null,
    uaBytes: null,
    wasmBytes: wasm.memory?.buffer.byteLength ?? null,
  };
  if (!crossOriginIsolated || !performance.measureUserAgentSpecificMemory) {
    metrics.reasons["memory.uaBytes"] = "브라우저가 이 측정을 허용하지 않습니다.";
    return;
  }
  try {
    const measured = await Promise.race([
      performance.measureUserAgentSpecificMemory(),
      new Promise((resolve) => setTimeout(resolve, 20_000, null)),
    ]);
    metrics.memory.uaBytes = measured?.bytes ?? null;
    if (!measured) metrics.reasons["memory.uaBytes"] = "20초 안에 끝나지 않았습니다.";
  } catch (error) {
    metrics.reasons["memory.uaBytes"] = `이 브라우저에서 제공하지 않습니다(${error.name}).`;
  }
}

async function measureScroll(grid, metrics) {
  const area = [...grid.querySelectorAll("*")].find((element) =>
    element.scrollHeight > element.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(element).overflowY));
  if (!area) {
    metrics.scroll = null;
    metrics.reasons.scroll = "세로로 스크롤할 영역이 없습니다.";
    return;
  }
  const intervals = [];
  let direction = 1;
  let last = await frame();
  for (let count = 0; count < SCROLL_FRAMES; count += 1) {
    if (area.scrollTop + area.clientHeight >= area.scrollHeight - 1) direction = -1;
    else if (area.scrollTop <= 0) direction = 1;
    area.scrollTop += direction * SCROLL_STEP;
    const now = await frame();
    intervals.push(now - last);
    last = now;
  }
  metrics.scroll = scrollSummary(intervals);
}

/** 단계 하나. 잰 만큼은 `progress`로 바로 알려 도중에 꺼져도 남게 한다. */
export async function runStep(given, rows, progress = () => {}) {
  const config = makeConfig(given);
  const server = config.mode === "server";
  const metrics = {
    transferBytes: null, initMs: null, generateMs: null, loadMs: null, firstPaintMs: null, search: null, sort: null,
    scroll: null, memory: null, domCells: null, editMs: null, pagingApplied: null,
    counts: { serverRows: server ? rows : null, receivedRows: null, renderedRows: null, requests: null },
    reasons: { editMs: "이 도구에서는 재지 않습니다." },
  };
  let phase;
  const enter = async (name) => {
    phase = name;
    await progress({ phase, metrics });
    // 오래 도는 작업 전에 알림을 내보낸다.
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  await enter("모듈 초기화");
  const initStarted = performance.now();
  const { createGrid } = await import("/dist/index.js");
  const wasm = await (await import("/dist/wasm/omgr_web.js")).default();
  metrics.initMs = round(performance.now() - initStarted);

  await enter("자료 생성");
  let data = null;
  let source = null;
  if (server) {
    source = fakeServer(config, rows);
    metrics.reasons.generateMs = metrics.reasons.loadMs = "서버 구간 조회는 전체 자료를 만들지 않습니다.";
  } else {
    const started = performance.now();
    data = makeRows(config, rows);
    metrics.generateMs = round(performance.now() - started);
  }

  await enter("적재");
  // 배포 파일은 묶여 있으므로 빈 표에서 브라우저 처리의 자료원을 찾는다.
  const probe = await createGrid(document.body.appendChild(document.createElement("div")), { columns: makeColumns(config), rows: [] });
  const LocalSource = probe[Symbol.for("omgr.probe")]().view.source.constructor;
  probe.parentElement.remove();
  const loadPage = LocalSource.prototype.loadPage;
  let loadError = null;
  LocalSource.prototype.loadPage = async function timed(...args) {
    const started = performance.now();
    try {
      const response = await loadPage.apply(this, args);
      metrics.loadMs ??= round(performance.now() - started);
      return response;
    } catch (error) {
      // 가상 자료만 있으므로 원래 오류를 남겨도 된다.
      loadError ??= `${error.name}: ${error.message}`;
      throw error;
    }
  };
  const container = document.getElementById("stage");
  let onFirst;
  const first = new Promise((resolve, reject) => {
    onFirst = ({ detail }) => {
      if (detail.status === "ready") resolve();
      else if (!["idle", "loading"].includes(detail.status)) reject(new Error(loadError ?? `표 상태 ${detail.status}`));
    };
    container.addEventListener("omgr-statechange", onFirst);
  });
  // 표를 만들다 실패하면 기다릴 곳이 없으므로 미리 받아 둔다.
  first.catch(() => {});
  const started = performance.now();
  const grid = await createGrid(container, {
    columns: makeColumns(config),
    ...(server ? { loadPage: source.loadPage } : { loadRows: async () => data }),
    paging: config.paging,
    height: config.height,
    rowSizing: config.rowSizing,
    pageSize: config.pageSize,
    pageSizes: [...new Set([10, 30, 100, config.pageSize])],
  });
  await first;
  await painted();
  metrics.firstPaintMs = round(performance.now() - started);
  container.removeEventListener("omgr-statechange", onFirst);
  if (!dataRows(grid)) throw new Error("그린 행이 없습니다.");
  // 이동 방식을 모르는 버전은 옵션을 무시하고 페이지로 보인다.
  metrics.pagingApplied = config.paging === "pages" || grid.getState().scroll ? config.paging : "pages";
  metrics.transferBytes = performance.getEntriesByType("resource")
    .filter((entry) => new URL(entry.name).pathname.startsWith("/dist/"))
    .reduce((sum, entry) => sum + entry.encodedBodySize, 0);

  await enter("검색");
  const searches = [];
  for (let count = 0; count < config.repeat; count += 1) {
    searches.push(await timedQuery(grid, () => grid.setSearch(SEARCH_TERM)));
    await timedQuery(grid, () => grid.setSearch(""));
  }
  metrics.search = summary(searches);

  await enter("다중 정렬");
  const sorts = [];
  for (let count = 0; count < config.repeat; count += 1) {
    sorts.push(await timedQuery(grid, () => grid.setSorts(sortPlan(config))));
    await timedQuery(grid, () => grid.setSorts([]));
  }
  metrics.sort = summary(sorts);

  await enter("스크롤");
  await measureScroll(grid, metrics);
  await painted();

  await enter("메모리");
  metrics.domCells = grid.querySelectorAll("tbody td").length;
  metrics.counts.renderedRows = dataRows(grid);
  metrics.counts.receivedRows = server ? source.stats.receivedRows : rows;
  metrics.counts.requests = server ? source.stats.requests : null;
  await measureMemory(wasm, metrics);
  await enter("마침");
  return metrics;
}

// ── 화면 ────────────────────────────────────────────────────────

const STORE = "omgr-bench";

function ui() {
  const form = document.getElementById("form");
  const output = document.getElementById("output");
  let saved = JSON.parse(localStorage.getItem(STORE) ?? "null");
  let stop = null;

  const save = () => {
    localStorage.setItem(STORE, JSON.stringify(saved));
    show();
  };
  const show = () => {
    output.textContent = saved ? `${formatSteps(saved)}\n\n${JSON.stringify(saved, null, 2)}` : "아직 실행하지 않았습니다.";
  };
  if (saved) {
    saved.steps = recoverSteps(saved.steps);
    save();
  } else show();

  async function run(config) {
    saved = { startedAt: new Date().toISOString(), browser: navigator.userAgent, config, steps: createSteps(config.rows) };
    save();
    for (let index = 0; index < config.rows.length; index += 1) {
      const view = document.createElement("iframe");
      view.width = config.viewport.width;
      view.height = config.viewport.height;
      saved.steps = startStep(saved.steps, index);
      save();
      let timer;
      try {
        const loaded = new Promise((resolve) => view.addEventListener("load", resolve, { once: true }));
        view.src = "./index.html?worker";
        document.getElementById("views").replaceChildren(view);
        await loaded;
        const metrics = await Promise.race([
          view.contentWindow.bench.runStep(config, config.rows[index], (note) => {
            saved.steps = noteStep(saved.steps, index, structuredClone(note));
            save();
          }),
          new Promise((_, reject) => {
            timer = setTimeout(reject, config.timeoutMs, new Error(`시간 한도 ${config.timeoutMs / 1000}초를 넘겼습니다.`));
            stop = () => reject(Object.assign(new Error("사용자가 중단했습니다."), { aborted: true }));
          }),
        ]);
        saved.steps = finishStep(saved.steps, index, "done", { metrics: structuredClone(metrics) });
      } catch (error) {
        saved.steps = finishStep(saved.steps, index, error.aborted ? "aborted" : "failed", { reason: error.message || "원인 미상" });
        if (error.aborted) break;
      } finally {
        clearTimeout(timer);
        view.remove();
        save();
      }
    }
    save();
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const number = (name) => Number(data.get(name));
    let config;
    try {
      config = makeConfig({
        mode: data.get("mode"), paging: data.get("paging"), rowSizing: data.get("rowSizing"),
        rows: data.get("rows") ? data.get("rows").split(",").map(Number) : null,
        types: data.get("types").split(","),
        textLength: number("textLength"), blankRatio: number("blankRatio"), seed: number("seed"),
        viewport: { width: number("width"), height: number("viewportHeight") },
        pinned: number("pinned"), repeat: number("repeat"), timeoutMs: number("timeout") * 1000,
      });
    } catch (error) {
      output.textContent = error.message;
      return;
    }
    form.elements.start.disabled = true;
    try {
      await run(config);
    } finally {
      form.elements.start.disabled = false;
      stop = null;
    }
  });
  document.getElementById("stop").addEventListener("click", () => stop?.());
}

if (new URLSearchParams(location.search).has("worker")) {
  document.body.replaceChildren(Object.assign(document.createElement("div"), { id: "stage" }));
  window.bench = { runStep };
} else ui();
