import assert from "node:assert/strict";
import { test } from "node:test";

import {
  compare, createSteps, finishStep, formatCompare, median, noteStep, p95, recoverSteps, scrollSummary, startStep, summary,
} from "../report.js";

test("중앙값과 p95는 잴 수 없는 값을 0으로 보지 않는다", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(p95(Array.from({ length: 100 }, (_, index) => index + 1)), 95);
  assert.equal(median([null, undefined]), null);
  assert.equal(summary([]), null);
  assert.equal(scrollSummary([]), null);
  assert.equal(scrollSummary([20, 20]).fps, 50);
});

test("단계는 미실행에서 실행 중을 거쳐야 끝난다", () => {
  let steps = createSteps([10, 20, 30]);
  assert.throws(() => finishStep(steps, 0, "done"));
  steps = startStep(steps, 0);
  assert.throws(() => startStep(steps, 0));
  steps = noteStep(steps, 0, { phase: "적재", metrics: { initMs: 1 } });
  steps = finishStep(steps, 0, "failed", { reason: "원인 미상" });
  assert.deepEqual(noteStep(steps, 0, { phase: "늦은 알림", metrics: null }), steps);
  assert.throws(() => finishStep(steps, 0, "done"));
  assert.deepEqual([steps[0].status, steps[0].phase, steps[0].metrics.initMs], ["failed", "적재", 1]);
  steps = startStep(steps, 1);
  assert.deepEqual(recoverSteps(steps).map((step) => [step.status, step.reason]),
    [["failed", "원인 미상"], ["failed", "원인 미상"], ["notRun", null]]);
});

test("완료한 단계끼리만 비교하고 달라진 조건을 알린다", () => {
  const result = (version, status, initMs) => ({
    version, config: { seed: 1 }, startedAt: version,
    steps: [{ rows: 10, status, metrics: { initMs } }],
  });
  const same = compare(result("1", "done", 10), result("2", "done", 15));
  assert.deepEqual(same.conditions, [{ key: "version", a: '"1"', b: '"2"' }]);
  const item = same.steps[0].metrics.find((metric) => metric.path === "initMs");
  assert.deepEqual([item.a, item.b, item.diff, item.percent], [10, 15, 5, 50]);
  const failed = compare(result("1", "done", 10), result("1", "failed", 15));
  assert.equal(failed.steps[0].metrics[1].b, null);
  assert.match(formatCompare(failed), /조건이 같습니다/);
});
