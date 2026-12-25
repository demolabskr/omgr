import assert from "node:assert/strict";
import { test } from "node:test";
import { actionsOf, JOB_STATES, readJob } from "../jobs.js";
import { outcomeOf, blockOf } from "../import-model.js";
import { readOptions } from "../options.js";
import { pauseFor, retryAfterOf, secondsLeft } from "../retry.js";

const base = { columns: [{ key: "code", title: "번호" }] };
const refused = (options, path) => assert.throws(() => readOptions({ ...base, rows: [], ...options }), (error) => error.code === "OPTION_INVALID" && error.path === path, path);
const all = () => true;

test("작업의 모양이 틀리면 버리고 모르는 값은 비운다", () => {
  assert.equal(readJob(null), null);
  assert.equal(readJob({ jobId: "", status: "done" }), null);
  const job = readJob({ jobId: "a", status: "done", progress: 2, done: -1, createdAt: "어제", downloads: { max: 3 } });
  assert.deepEqual([job.progress, job.done, job.createdAt, job.downloads], [null, null, null, { used: 0, max: 3 }]);
});

test("앱의 상태는 공통 상태로 읽고 모르는 상태는 처리 중으로 본다", () => {
  const statuses = { review: { title: "검토하는 중", as: "preparing" } };
  const pick = ({ state, statusTitle }) => [state, statusTitle];
  assert.deepEqual(pick(readJob({ jobId: "a", status: "review" }, statuses)), ["preparing", "검토하는 중"]);
  assert.deepEqual(pick(readJob({ jobId: "a", status: "moving" }, statuses)), ["running", "moving"]);
  assert.deepEqual(pick(readJob({ jobId: "a", status: "toString" }, statuses)), ["running", "toString"]);
});

test("상태마다 할 수 있는 일이 정해지고 서버는 줄일 수 있다", () => {
  const able = (change, has = all) => actionsOf(readJob({ jobId: "a", kind: "export", ...change }), has);
  assert.deepEqual(able({ status: "running" }), ["cancel"]);
  assert.deepEqual(able({ status: "cancelling" }), []);
  assert.deepEqual(able({ status: "done" }), ["download"]);
  assert.deepEqual(able({ status: "done", downloads: { used: 3, max: 3 } }), []);
  assert.deepEqual(able({ status: "failed" }), ["retry"]);
  assert.deepEqual(able({ status: "expired" }), ["regenerate"]);
  assert.deepEqual(able({ status: "partial", kind: "import", excluded: 3 }), ["retry", "errors"]);
  assert.deepEqual(able({ status: "running", can: { cancel: false } }), []);
  // 만료한 파일은 서버가 된다고 해도 받지 못한다.
  assert.deepEqual(able({ status: "expired", can: { download: true, regenerate: false } }), []);
  assert.deepEqual(able({ status: "failed" }, (name) => name !== "retry"), []);
  assert.equal(JOB_STATES.length, 11);
});

test("반영 단위마다 들어갈 행을 센다", () => {
  const counts = { total: 50, new: 40, changed: 7, error: 3, clean: { total: 35, new: 30, changed: 5, error: 0 } };
  assert.deepEqual([outcomeOf(counts, "upsert", "rows"), outcomeOf(counts, "upsert", "files")].map(({ added, changed }) => added + changed), [47, 35]);
  assert.equal(blockOf(counts, { mode: "upsert", unit: "all", stale: false }), "errors");
  assert.equal(blockOf(counts, { mode: "upsert", unit: "files", stale: false }), null);
});

test("작업과 나누기 옵션의 잘못을 알린다", () => {
  const list = async () => ({ jobs: [] });
  refused({ jobs: {} }, "jobs.list");
  refused({ jobs: { list, retries: 11 } }, "jobs.retries");
  refused({ jobs: { list, statuses: { done: { title: "끝", as: "done" } } } }, "jobs.statuses.done");
  refused({ jobs: { list, statuses: { review: { title: "검토", as: "없음" } } } }, "jobs.statuses.review.as");
  refused({ rows: [], importing: { chunk: 0 } }, "importing.chunk");
  refused({ rows: [], importing: { across: ["none"] } }, "importing.across[0]");
  refused({ rows: [], exporting: { split: { rows: 0 } } }, "exporting.split.rows");
  refused({ rows: [], exporting: { run: { direct: 5, worker: 1 } } }, "exporting.run.worker");
  refused({ rows: [], exporting: { basis: "later" } }, "exporting.basis");
  const { importing, exporting } = readOptions({ ...base, rows: [], importing: { errors: ["fix"] }, exporting: true });
  assert.deepEqual([importing.across, importing.chunk], [["all"], 5000]);
  assert.deepEqual([exporting.split, exporting.basis], [{ rows: 100_000, into: "files" }, "request"]);
});

test("기다리기는 건너뛸 수 있고 취소하면 던진다", async () => {
  const quick = pauseFor(60_000);
  quick.skip();
  await quick.done;
  const controller = new AbortController();
  const { done } = pauseFor(60_000, controller.signal);
  controller.abort();
  await assert.rejects(done, { name: "AbortError" });
  assert.deepEqual([retryAfterOf({ retryAfter: 3 }), retryAfterOf({ retryAfter: "3" }), secondsLeft(0, 5000)], [3, undefined, 1]);
});
