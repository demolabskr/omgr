import assert from "node:assert/strict";
import { test } from "node:test";
import { CELL_KINDS, cellText, kindDefaults, readCell, safeHref } from "../cell-kinds.js";
import { CELL_MESSAGES } from "../messages-cells.js";
import { sparkGeometry, sparkValues } from "../spark.js";

const tools = {
  check(condition, path) {
    if (!condition) throw new Error(path);
  },
  readFunction(value, path) {
    if (value === undefined || value === null) return null;
    const found = value === "registered" ? () => "USD" : value;
    if (typeof found !== "function") throw new Error(path);
    return found;
  },
};
const read = (cell) => readCell(cell, "columns[0].cell", tools);
const fails = (cell, path) => assert.throws(() => read(cell), { message: `columns[0].cell${path}` });

function context(locale = "ko") {
  const errors = [];
  return {
    locale,
    errors,
    t: (key) => CELL_MESSAGES[locale][key],
    format: (column, value, row) => column.format(value, row),
    failed: (error) => errors.push(error),
  };
}

const text = (cell, value, { locale, row = {}, ...column } = {}) =>
  cellText({ cell: cell && read(cell), options: null, format: null, ...column }, value, row, context(locale));

test("문구의 키는 두 언어가 같고 cell로 시작한다", () => {
  assert.deepEqual(Object.keys(CELL_MESSAGES.ko), Object.keys(CELL_MESSAGES.en));
  for (const key of Object.keys(CELL_MESSAGES.ko)) assert.ok(key.startsWith("cell"), key);
});

test("옵션의 기본값을 채우고 받은 객체는 바꾸지 않는다", () => {
  assert.equal(read(undefined), null);
  const given = { kind: "badge", tones: { done: "success" } };
  const result = read(given);
  assert.notEqual(result.tones, given.tones);
  assert.deepEqual(read("date"), { kind: "date", dateStyle: "medium", timeZone: null });
  assert.deepEqual(read("progress"), { kind: "progress", max: 100 });
  assert.equal(read({ kind: "money", currency: "krw" }).currency, "KRW");
  assert.equal(typeof read({ kind: "money", currency: "registered" }).currency, "function");
  assert.equal(read({ kind: "link", href: () => "/a" }).newTab, false);
  assert.equal(read({ kind: "link", href: { field: "url" } }).href({ row: { url: "/a" } }), "/a");
  assert.equal(read({ kind: "person", photo: { field: "face" } }).photo({ row: {} }), undefined);
  assert.equal(CELL_KINDS.length, 16);
});

test("잘못된 옵션은 위치를 알린다", () => {
  fails("chart", ".kind");
  fails(3, "");
  fails({ kind: "badge", tones: { a: "red" } }, ".tones.a");
  fails({ kind: "date", timeZone: "Nowhere/City" }, ".timeZone");
  fails({ kind: "date", dateStyle: "tiny" }, ".dateStyle");
  fails("money", ".currency");
  fails({ kind: "money", currency: "원" }, ".currency");
  fails({ kind: "money", currency: "KRW", display: "name" }, ".display");
  fails({ kind: "number", digits: -1 }, ".digits");
  fails({ kind: "progress", max: 0 }, ".max");
  fails({ kind: "line", min: 5, max: 5 }, ".max");
  fails("link", ".href");
  fails({ kind: "link", href: { field: "" } }, ".href.field");
  fails({ kind: "person", photo: { field: "a", size: 3 } }, ".photo.field");
  fails("actions", ".items");
});

test("표현의 기본 열 설정", () => {
  const off = { sortable: false, filterable: false, searchable: false, exportable: false };
  assert.deepEqual(kindDefaults({ kind: "actions" }), { align: "center", ...off });
  assert.deepEqual(kindDefaults({ kind: "line" }), { align: "start", ...off });
  assert.deepEqual(kindDefaults({ kind: "money" }, "text"), { align: "end" });
  assert.deepEqual(kindDefaults({ kind: "progress" }, "number"), { align: "start" });
  assert.deepEqual(kindDefaults(null, "number"), { align: "end" });
});

test("빈 값은 비우고 0과 구분한다", () => {
  for (const kind of ["number", "delta", "progress", "date", "check", "badge"]) {
    for (const value of [null, undefined, ""]) assert.equal(text(kind, value), "", kind);
  }
  assert.equal(text("number", 0), "0");
  assert.equal(text("delta", 0), "0");
  assert.equal(text("progress", 0), "0%");
});

test("날짜만 있는 값은 시간대를 바꾸지 않는다", () => {
  for (const timeZone of ["Pacific/Honolulu", "Pacific/Kiritimati"]) {
    assert.equal(text({ kind: "date", timeZone }, "2026-03-01", { locale: "en" }), "Mar 1, 2026");
    assert.equal(text({ kind: "datetime", timeZone }, "2026-03-01", { locale: "en" }), "Mar 1, 2026");
  }
  assert.match(text({ kind: "datetime", timeZone: "Asia/Seoul" }, "2026-03-01T20:00:00Z"), /2026\. 3\. 2\./);
});

test("읽을 수 없는 날짜와 숫자가 아닌 값은 원문이다", () => {
  for (const value of ["내일", "2026-02-30", "2026-13-01T00:00:00Z", "1"]) assert.equal(text("date", value), value);
  for (const kind of ["number", "progress", "delta"]) assert.equal(text(kind, "1000"), "1000");
  assert.equal(text({ kind: "money", currency: "KRW" }, "미정"), "미정");
});

test("금액은 통화의 소수 자릿수를 따르고 잘못된 코드에 던지지 않는다", () => {
  assert.equal(text({ kind: "money", currency: "KRW" }, 1234.5), "₩1,235");
  assert.equal(text({ kind: "money", currency: "USD" }, 3, { locale: "en" }), "$3.00");
  assert.match(text({ kind: "money", currency: "USD", display: "code" }, 3, { locale: "en" }), /^USD\s3\.00$/);
  assert.equal(text({ kind: "money", currency: ({ row }) => row.code }, 5, { row: { code: "??" } }), "5 ??");
  assert.equal(text({ kind: "money", currency: () => undefined }, 5), "5");
});

test("함수가 던지면 비우고 알린다", () => {
  const ctx = context();
  const cell = read({ kind: "money", currency: () => { throw new Error("권한"); } });
  assert.equal(cellText({ cell, format: null }, 1, {}, ctx), "");
  assert.equal(ctx.errors.length, 1);
});

test("진행률의 숫자는 자르지 않는다", () => {
  assert.equal(text("progress", 135), "135%");
  assert.equal(text("progress", -20), "-20%");
  assert.equal(text({ kind: "progress", max: 8 }, 1), "12.5%");
});

test("증감, 참과 거짓, 선택 이름, format, 작업 열", () => {
  assert.equal(text("delta", 1200), "+1,200");
  assert.equal(text({ kind: "delta", digits: 1 }, -3), "-3.0");
  assert.equal(text("check", false), "아니요");
  assert.equal(text("check", true, { locale: "en" }), "Yes");
  assert.equal(text("badge", "done", { options: [{ value: "done", label: "완료" }] }), "완료");
  assert.equal(text("number", 5, { format: (value) => `${value}건` }), "5건");
  assert.equal(text({ kind: "actions", items: () => [] }, "무시"), "");
});

test("미니 차트의 글자", () => {
  assert.equal(text("line", [1, null, -2000]), "1, –, -2,000");
  for (const value of [[], [null, null], "1,2", 3, null]) assert.equal(text("bars", value), "");
});

test("주소는 http, https와 상대 주소만 받는다", () => {
  for (const href of ["/a", "b?c=1", "https://example.com/x"]) assert.equal(safeHref(href), href);
  for (const href of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x", "", null, 3]) assert.equal(safeHref(href), null);
});

test("빈 자리는 선을 끊고 외딴 값은 점이다", () => {
  assert.deepEqual(sparkValues([1, null, "2", NaN, undefined]), [1, null, null, null, null]);
  const { lines, dots } = sparkGeometry("line", [1, 2, null, 3, null, 4, 5]);
  assert.equal(lines.length, 2);
  assert.equal(dots.length, 1);
  assert.equal(sparkGeometry("line", []), null);
  assert.equal(sparkGeometry("line", [null]), null);
});

test("값 하나와 모두 같은 값은 가운데에 놓는다", () => {
  assert.deepEqual(sparkGeometry("line", [7]).dots, [[40, 12]]);
  assert.deepEqual(sparkGeometry("line", [3, 3]).lines, [[[2, 12], [78, 12]]]);
});

test("막대는 0에서 시작하고 음수는 아래로 간다", () => {
  const [up, zero, down] = sparkGeometry("bars", [10, 0, -10]).bars;
  assert.deepEqual([up.y, up.height, up.sign], [2, 10, 1]);
  assert.deepEqual([down.y, down.height, down.sign], [12, 10, -1]);
  assert.equal(zero.height, 1);
  for (const bar of sparkGeometry("bars", [0, 0]).bars) assert.ok(bar.y + bar.height <= 24);
});

test("min과 max를 벗어난 값은 자른다", () => {
  const { lines: [points] } = sparkGeometry("line", [-100, 500], { min: 0, max: 100 });
  assert.deepEqual(points.map(([, y]) => y), [22, 2]);
  assert.ok(sparkGeometry("line", [1, 2], { min: 10 }));
});

test("winloss는 위치와 부호로 구분한다", () => {
  const [win, draw, loss] = sparkGeometry("winloss", [5, 0, -1]).bars;
  assert.deepEqual([win.sign, draw.sign, loss.sign], [1, 0, -1]);
  assert.ok(win.y + win.height <= 12 && loss.y >= 12 && draw.height < win.height);
});
