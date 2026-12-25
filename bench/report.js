// 측정값의 요약, 단계의 상태와 두 결과의 비교. DOM과 Node에 기대지 않는다.

const finite = (values) => values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);

export function median(values) {
  const sorted = finite(values);
  if (!sorted.length) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** 느린 구간. 가장 가까운 순위 방식이라 잰 값 가운데 하나다. */
export function p95(values) {
  const sorted = finite(values);
  return sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null;
}

export const round = (value) => (Number.isFinite(value) ? Math.round(value * 10) / 10 : null);

export function summary(values) {
  const count = finite(values).length;
  return count ? { median: round(median(values)), p95: round(p95(values)), count } : null;
}

export function scrollSummary(intervals) {
  const total = finite(intervals).reduce((sum, value) => sum + value, 0);
  if (!total) return null;
  return {
    frameMedianMs: round(median(intervals)),
    frameP95Ms: round(p95(intervals)),
    fps: round((finite(intervals).length * 1000) / total),
    frames: finite(intervals).length,
  };
}

/** 모든 단계를 미실행으로 둔다. */
export function createSteps(rows) {
  return rows.map((count) => ({ rows: count, status: "notRun", reason: null, phase: null, metrics: null }));
}

function move(steps, index, from, change) {
  const step = steps[index];
  if (step?.status !== from) throw new Error(`단계 상태를 바꿀 수 없습니다: ${step?.status ?? "없는 단계"}`);
  return steps.map((item, at) => (at === index ? { ...item, ...change } : item));
}

export const startStep = (steps, index) => move(steps, index, "notRun", { status: "running" });

/** 실행 중에 남긴 중간 값. 끝난 단계는 바꾸지 않는다. */
export function noteStep(steps, index, { phase, metrics }) {
  return steps[index]?.status === "running" ? move(steps, index, "running", { phase, metrics }) : steps;
}

/** `status`는 `done`, `failed`, `aborted`다. 실행 중인 단계만 끝낼 수 있다. */
export function finishStep(steps, index, status, { reason = null, metrics } = {}) {
  if (!["done", "failed", "aborted"].includes(status)) throw new Error("끝낼 수 없는 상태입니다.");
  return move(steps, index, "running", { status, reason, ...(metrics ? { metrics } : {}) });
}

/** 기록을 다시 열었을 때 실행 중으로 남은 단계는 화면이 꺼진 것이다. */
export function recoverSteps(steps) {
  return steps.map((step) => (step.status === "running" ? { ...step, status: "failed", reason: "원인 미상" } : step));
}

export const METRICS = [
  ["transferBytes", "전송 크기(B)"],
  ["initMs", "모듈 초기화(ms)"],
  ["generateMs", "자료 생성(ms)"],
  ["loadMs", "적재와 첫 조회(ms)"],
  ["firstPaintMs", "최초 표시(ms)"],
  ["search.median", "검색 중앙값(ms)"],
  ["search.p95", "검색 p95(ms)"],
  ["sort.median", "다중 정렬 중앙값(ms)"],
  ["sort.p95", "다중 정렬 p95(ms)"],
  ["scroll.frameMedianMs", "프레임 간격 중앙값(ms)"],
  ["scroll.frameP95Ms", "프레임 간격 p95(ms)"],
  ["scroll.fps", "초당 프레임"],
  ["memory.jsHeapBytes", "JS 힙(B)"],
  ["memory.uaBytes", "전체 메모리(B)"],
  ["memory.wasmBytes", "WASM 메모리(B)"],
  ["domCells", "DOM 셀 수"],
  ["editMs", "편집 반응(ms)"],
  ["counts.serverRows", "서버 전체 건수"],
  ["counts.receivedRows", "받은 행 수"],
  ["counts.renderedRows", "그린 행 수"],
  ["counts.requests", "조회 요청 수"],
];

export function pick(metrics, path) {
  const value = path.split(".").reduce((found, key) => found?.[key], metrics);
  return Number.isFinite(value) ? value : null;
}

function flatten(value, path = "", into = new Map()) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) flatten(child, path ? `${path}.${key}` : key, into);
  } else into.set(path, JSON.stringify(value) ?? "없음");
  return into;
}

/** 두 결과에서 다른 조건. 실행 시각과 결과 값은 조건이 아니다. */
export function conditionDiffs(a, b) {
  const conditions = ({ version, git, browser, os, cpu, screen, config }) => flatten({ version, git, browser, os, cpu, screen, config });
  const [left, right] = [conditions(a), conditions(b)];
  return [...new Set([...left.keys(), ...right.keys()])]
    .filter((key) => left.get(key) !== right.get(key))
    .map((key) => ({ key, a: left.get(key) ?? "없음", b: right.get(key) ?? "없음" }));
}

/** 행 수가 같은 단계끼리 맞춘다. 완료하지 않은 단계의 값은 비교하지 않는다. */
export function compare(a, b) {
  const sizes = [...new Set([...a.steps, ...b.steps].map((step) => step.rows))].sort((x, y) => x - y);
  const steps = sizes.map((rows) => {
    const left = a.steps.find((step) => step.rows === rows);
    const right = b.steps.find((step) => step.rows === rows);
    const metrics = METRICS.map(([path, label]) => {
      const x = left?.status === "done" ? pick(left.metrics, path) : null;
      const y = right?.status === "done" ? pick(right.metrics, path) : null;
      const diff = x === null || y === null ? null : round(y - x);
      return { path, label, a: x, b: y, diff, percent: diff === null || x === 0 ? null : round((diff / x) * 100) };
    });
    const paging = [left?.metrics?.pagingApplied ?? null, right?.metrics?.pagingApplied ?? null];
    return { rows, a: left?.status ?? "없음", b: right?.status ?? "없음", paging, metrics };
  });
  return { conditions: conditionDiffs(a, b), steps };
}

const show = (value) => (value === null ? "–" : String(value));

function table(rows) {
  // 한글은 고정폭 화면에서 두 칸을 차지한다.
  const width = (text) => [...text].reduce((sum, letter) => sum + (letter.charCodeAt(0) > 0x2e7f ? 2 : 1), 0);
  const sizes = rows[0].map((_, at) => Math.max(...rows.map((row) => width(row[at]))));
  return rows.map((row) => row.map((text, at) => text + " ".repeat(sizes[at] - width(text))).join("  ").trimEnd()).join("\n");
}

export function formatSteps(result) {
  const head = ["지표", ...result.steps.map((step) => `${step.rows.toLocaleString("en-US")}행`)];
  const rows = [
    head,
    ["상태", ...result.steps.map((step) => step.status)],
    ["적용된 이동 방식", ...result.steps.map((step) => step.metrics?.pagingApplied ?? "–")],
  ];
  for (const [path, label] of METRICS) rows.push([label, ...result.steps.map((step) => show(pick(step.metrics, path)))]);
  const reasons = result.steps.filter((step) => step.reason)
    .map((step) => `${step.rows.toLocaleString("en-US")}행: ${step.reason}${step.phase ? ` (${step.phase} 단계)` : ""}`);
  return [table(rows), ...reasons].join("\n");
}

export function formatCompare({ conditions, steps }) {
  const changed = conditions.length
    ? `달라진 조건\n${table([["항목", "A", "B"], ...conditions.map(({ key, a, b }) => [key, a, b])])}`
    : "조건이 같습니다.";
  const parts = steps.map(({ rows, a, b, paging, metrics }) => `${rows.toLocaleString("en-US")}행 (A ${a}, B ${b})${
    paging[0] && paging[1] && paging[0] !== paging[1] ? `\n적용된 이동 방식이 다릅니다: A ${paging[0] ?? "–"}, B ${paging[1] ?? "–"}` : ""
  }\n${table([
    ["지표", "A", "B", "차이", "%"],
    ...metrics.map((item) => [item.label, show(item.a), show(item.b), show(item.diff), show(item.percent)]),
  ])}`);
  return [changed, ...parts].join("\n\n");
}
