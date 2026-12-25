import assert from "node:assert/strict";
import { test } from "node:test";

import { CHUNK_ROWS, LocalSource } from "../sources.js";

const columns = [{ key: "name", type: "text" }, { key: "count", type: "number" }];

function fakeTable(log, { fail = false } = {}) {
  return class {
    constructor(_, rows) {
      log.push(["new", rows]);
    }
    append(keys) {
      // eslint-disable-next-line no-throw-literal
      if (fail) throw "OPTION_INVALID:rows";
      const list = JSON.parse(keys);
      log.push(["append", list.length, list[0]]);
    }
    finish() {
      log.push(["finish"]);
    }
    free() {
      log.push(["free"]);
    }
    page() {
      return JSON.stringify({ rows: [], total: 0 });
    }
  };
}

const load = (rows, LocalTable) => new LocalSource({ columns, rowKey: "key", rows }, LocalTable)
  .loadPage({ page: 1, pageSize: 30, search: "", filters: {}, sort: [] }, { signal: new AbortController().signal });

test("행을 묶음으로 나눠 넘긴다", async () => {
  const log = [];
  const rows = Array.from({ length: CHUNK_ROWS + 1 }, (_, index) => ({ key: `k${index}` }));
  assert.equal((await load(rows, fakeTable(log))).keysValid, true);
  assert.deepEqual(log, [["new", CHUNK_ROWS + 1], ["append", CHUNK_ROWS, "k0"], ["append", 1, `k${CHUNK_ROWS}`], ["finish"]]);
});

test("키가 겹치면 순번으로 넘기고, 넣다가 실패하면 표를 버린다", async () => {
  const log = [];
  const rows = [{ key: "a" }, { key: "a" }];
  assert.equal((await load(rows, fakeTable(log))).keysValid, false);
  assert.deepEqual(log[1], ["append", 2, "0000000000"]);
  log.length = 0;
  await assert.rejects(load(rows, fakeTable(log, { fail: true })), { code: "OPTION_INVALID" });
  assert.deepEqual(log.at(-1), ["free"]);
});
