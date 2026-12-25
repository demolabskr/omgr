import assert from "node:assert/strict";
import { test } from "node:test";
import { readPrinting, readSetup } from "../options-print.js";
import { areaOf, bandsOf, headOf, pageRule, paginate, paperSize, sheetsOf, stretch } from "../print-model.js";

const margins = (size) => ({ top: size, right: size, bottom: size, left: size });
const bad = (path) => ({ code: "OPTION_INVALID", path });

test("용지와 방향으로 인쇄할 자리를 정한다", () => {
  assert.deepEqual(paperSize({ paper: "A4", orientation: "portrait" }), [210, 297]);
  assert.deepEqual(paperSize({ paper: "A4", orientation: "landscape" }), [297, 210]);
  // 직접 정한 크기는 준 대로가 세로다.
  assert.deepEqual(paperSize({ paper: { width: 200, height: 100 }, orientation: "portrait" }), [200, 100]);
  const area = areaOf({ paper: "A4", orientation: "portrait", margins: margins(12) });
  assert.equal(Math.round(area.width), 703);
  assert.equal(Math.round(area.height), 1032);
  assert.equal(pageRule({ paper: "B5", orientation: "landscape", margins: margins(6) }), "@page { size: 257mm 182mm; margin: 6mm 6mm 6mm 6mm; }");
});

test("옆으로 나눌 때 고정한 열을 되풀이하고 열을 자르지 않는다", () => {
  assert.deepEqual(bandsOf([100, 100, 100], 1, 300), [[0, 1, 2]]);
  assert.deepEqual(bandsOf([100, 200, 200, 100], 1, 400), [[0, 1], [0, 2, 3]]);
  // 고정한 열이 절반을 넘으면 되풀이하지 않는다. 자리가 거의 남지 않는다.
  assert.deepEqual(bandsOf([250, 200, 200], 1, 400), [[0], [1, 2]]);
  // 용지보다 넓은 열도 한 묶음에 온전히 둔다.
  assert.deepEqual(bandsOf([100, 900, 100], 0, 400), [[0], [1], [2]]);
});

test("행을 자르지 않고 쪽을 나누고 한 쪽보다 긴 행만 이어서 놓는다", () => {
  const plan = { head: 20, space: 120 };
  assert.deepEqual(paginate({ ...plan, rows: [50, 50, 50] }), [0, 2]);
  assert.deepEqual(paginate({ ...plan, lead: 30, rows: [50, 50, 50] }), [0, 1]);
  assert.deepEqual(paginate({ ...plan, rows: [60, 60, 10] }), [0, 1]);
  assert.deepEqual(paginate({ ...plan, rows: [10, 10, 10], breaks: new Set([0, 2]) }), [0, 2]);
  assert.deepEqual(paginate({ ...plan, rows: [10, 250, 10] }), [0, 1, 1, 1]);
  assert.deepEqual(paginate({ ...plan, rows: [] }), [0]);
  // 묶음의 제목은 다음 행과 떨어지지 않고, 합계만 있는 쪽을 만들지 않는다.
  assert.deepEqual(paginate({ ...plan, rows: [60, 20, 30], keep: new Set([1]) }), [0, 1]);
  assert.deepEqual(paginate({ ...plan, rows: [40, 40, 10], end: 20 }), [0, 2]);
  assert.deepEqual(paginate({ ...plan, rows: [40, 40], tail: 30 }), [0, 1]);
  // 앞의 표가 쓰고 남은 자리에 첫 행이 들어가지 않으면 새 쪽에서 시작한다.
  assert.deepEqual([60, 40].map((used) => sheetsOf({ ...plan, rows: [50], used }).fresh), [true, false]);
  assert.deepEqual(stretch([10, 30], 4), [10, 30, 20, 20]);
  assert.deepEqual(stretch([10, 30], 2), [10, 30]);
});

test("묶은 제목은 인쇄할 열의 수에 맞춘다", () => {
  const header = [[{ title: "묶음", start: 1, colspan: 2, rowspan: 1 }], [{ title: "a", start: 0, colspan: 1 }, { title: "b", start: 1, colspan: 1 }, { title: "c", start: 2, colspan: 1 }]];
  const visible = ["a", "b", "c"];
  assert.deepEqual(headOf(header, visible, ["a", "c"]).map((cells) => cells.map(({ title, colspan }) => [title, colspan])), [[["묶음", 1]], [["a", 1], ["c", 1]]]);
  assert.deepEqual(headOf(header, visible, ["a"])[0], []);
});

test("인쇄 옵션은 만들 때 거절한다", () => {
  const where = { list: false, jobs: false };
  assert.equal(readPrinting(undefined, where), null);
  assert.equal(readPrinting(false, where), null);
  const plain = readPrinting(true, where);
  assert.deepEqual([plain.maxRows, plain.scopes.length, plain.setup.paper, plain.setup.scale], [2000, 5, "A4", "width"]);
  // 이어서 보는 목록에는 지금 쪽이 없다.
  assert.ok(!readPrinting(true, { ...where, list: true }).scopes.includes("page"));
  for (const [given, path] of [
    [{ scopes: [] }, "printing.scopes"], [{ scopes: ["all", "none"] }, "printing.scopes[1]"], [{ maxRows: 0 }, "printing.maxRows"], [{ title: 3 }, "printing.title"],
    [{ paper: "A9" }, "printing.paper"], [{ paper: { width: 0, height: 10 } }, "printing.paper"], [{ orientation: "up" }, "printing.orientation"],
    [{ scale: 5 }, "printing.scale"], [{ margins: 100 }, "printing.margins"], [{ margins: { top: -1 } }, "printing.margins.top"],
    [{ loadRows: 1 }, "printing.loadRows"], [{ send: () => {} }, "printing.send"], [{ footer: 3 }, "printing.footer"], [{ header: { middle: "a" } }, "printing.header.middle"],
    [{ theme: { color: 1 } }, "printing.theme.color"], [{ theme: { font: "a; }" } }, "printing.theme.font"], [{ totals: { some: true } }, "printing.totals.some"], [{ content: "all" }, "printing.content"],
    [{ columns: ["none"] }, "printing.columns[0]"], [{ logo: "" }, "printing.logo"],
  ]) assert.throws(() => readPrinting(given, where), bad(path), path);
  assert.equal(readSetup({ scale: 80 }, plain.setup, "").paper, "A4");
});
