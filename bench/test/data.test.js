import assert from "node:assert/strict";
import { test } from "node:test";

import { fakeServer, makeColumns, makeConfig, makeRow, makeRows, parseArgs, sortPlan } from "../data.js";

test("같은 설정과 시드는 같은 자료를 만든다", () => {
  const config = makeConfig();
  assert.deepEqual(makeRows(config, 50), makeRows(config, 50));
  assert.deepEqual(makeRows(config, 50)[42], makeRow(config, 42));
  assert.notDeepEqual(makeRow(config, 0), makeRow(makeConfig({ seed: 2 }), 0));
});

test("자료형, 글 길이와 빈 값 비율을 지킨다", () => {
  const rows = makeRows(makeConfig({ types: ["text", "number", "date", "select"], textLength: 7, blankRatio: 0 }), 200);
  for (const { c0, c1, c2, c3 } of rows) {
    assert.equal(c0.length, 7);
    assert.ok(Number.isInteger(c1));
    assert.match(c2, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(c3, /^s[0-7]$/);
  }
  assert.equal(new Set(rows.map((row) => row.key)).size, 200);
  assert.equal(makeRow(makeConfig({ blankRatio: 1 }), 0).c0, null);
  const blank = makeRows(makeConfig({ blankRatio: 0.2 }), 2000).filter((row) => row.c0 === null).length;
  assert.ok(blank > 320 && blank < 480, String(blank));
});

test("명령줄 인자를 읽고 잘못된 값은 거절한다", () => {
  const config = parseArgs(["--rows", "10,20", "--columns", "3", "--types", "number,text", "--viewport", "800x600", "--timeout", "5"]);
  assert.deepEqual(config.rows, [10, 20]);
  assert.deepEqual(config.types, ["number", "text", "number"]);
  assert.deepEqual(config.viewport, { width: 800, height: 600 });
  assert.equal(config.timeoutMs, 5000);
  assert.deepEqual(parseArgs(["--mode", "server"]).rows, [10_000_000]);
  assert.equal(parseArgs(["--paging", "pages"]).pageSize, 30);
  for (const args of [["--rows", "0"], ["--mode", "x"], ["--unknown", "1"], ["--repeat"], ["--types", "org"]]) {
    assert.throws(() => parseArgs(args), /설정이 잘못/);
  }
});

test("고정 열과 정렬 조건을 만든다", () => {
  const config = makeConfig({ pinned: 2 });
  assert.deepEqual(makeColumns(config).map((column) => column.pin ?? null).slice(0, 3), ["left", "left", null]);
  assert.deepEqual(sortPlan(config), [{ key: "c3", direction: "asc" }, { key: "c1", direction: "desc" }]);
  assert.equal(sortPlan(makeConfig({ types: ["text"] })).length, 1);
});

test("가짜 서버는 요청한 구간만 만들고 수를 센다", async () => {
  const { loadPage, stats } = fakeServer(makeConfig(), 10_000_000);
  const last = await loadPage({ page: 100_000, pageSize: 100, search: "", sort: [] });
  assert.equal(last.rows.at(-1).key, "R10000000");
  assert.equal(last.total, 10_000_000);
  await loadPage({ page: 1, pageSize: 30, search: "가", sort: [] });
  assert.deepEqual(stats, { serverRows: 10_000_000, receivedRows: 130, requests: 2 });
});
