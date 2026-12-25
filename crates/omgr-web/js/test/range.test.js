import assert from "node:assert/strict";
import { test } from "node:test";
import { aimClip, areasOf, cellsOf, countOf, parseClip, widthOf } from "../clip.js";
import { copyMark, toHtml, toTsv } from "../copy.js";
import { createFinder, patternFault } from "../find-text.js";
import { readClip, sameShape } from "../paste-values.js";

const column = (kind, more = {}) => ({ key: "a", type: "text", editor: { kind, stored: "ratio", ...more.editor }, ...more, ...(more.editor ? { editor: { kind, stored: "ratio", ...more.editor } } : {}) });
const read = (kind, text, more, context) => {
  const { value, error } = readClip(column(kind, more), text, context);
  return error ? `!${error}` : value;
};

test("따옴표로 감싼 줄바꿈과 빈 셀의 자리를 지킨다", () => {
  assert.deepEqual(parseClip('가\t\t"둘\n줄"\r\n\t5\t"a""b"\r\n'), [["가", "", "둘\n줄"], ["", "5", 'a"b']]);
  assert.deepEqual(parseClip("1\t2\n3"), [["1", "2"], ["3"]]);
  assert.equal(widthOf(parseClip("1\n2\t\t3")), 3);
  assert.deepEqual(parseClip(""), [[""]]);
  assert.deepEqual(parseClip("가\n\n나\n"), [["가"], [""], ["나"]]);
});

test("닫히지 않은 따옴표는 글자로 본다", () => {
  assert.deepEqual(parseClip('5" 관\t"가" 나'), [['5" 관', '"가" 나']]);
  assert.deepEqual(parseClip('"가\t나'), [['"가', "나"]]);
});

test("표가 복사한 글자를 되붙이면 처음과 같다", () => {
  const cells = [["=1+1", "-3"], ['탭\t과 "따옴표"', "'그대로"], ["", "끝"]];
  const rows = cells.map((row) => row.map((text) => ({ text, numeric: text === "-3" })));
  assert.deepEqual(parseClip(toTsv(rows)), cells);
});

test("고른 범위가 복사한 크기의 배수면 되풀이해 채운다", () => {
  const area = (top, left, bottom, right) => ({ top, left, bottom, right });
  assert.deepEqual(aimClip({ rows: 2, columns: 2 }, [area(1, 1, 1, 1)]), [area(1, 1, 2, 2)]);
  assert.deepEqual(aimClip({ rows: 1, columns: 2 }, [area(0, 0, 3, 3)]), [area(0, 0, 3, 3)]);
  assert.deepEqual(aimClip({ rows: 2, columns: 1 }, [area(0, 0, 2, 0)]), [area(0, 0, 1, 0)]);
  const two = [area(0, 0, 1, 1), area(1, 1, 2, 2)];
  assert.equal(aimClip({ rows: 1, columns: 1 }, two), two);
  assert.equal(aimClip({ rows: 1, columns: 2 }, two), null);
  // 겹친 셀은 한 번만 다룬다.
  assert.equal([...cellsOf(two)].length, 7);
  assert.equal(countOf(two), 8);
});

test("엑셀이 보여 주는 숫자와 날짜의 모양을 읽는다", () => {
  assert.deepEqual(["₩1,200", "(3)", "1,2", ""].map((text) => read("number", text)), [1200, -3, "!number", null]);
  assert.deepEqual(["12.5%", "12.5"].map((text) => read("percent", text)), [0.125, 0.125]);
  assert.deepEqual(
    ["2027-01-05", "2027. 1. 5.", "2027/1/5", "2027년 1월 5일", "2027-01-05 00:00:00", "1/5/2027", "2027-02-30", "내일"].map((text) => read("date", text, {}, { locale: "ko" })),
    [...Array(5).fill("2027-01-05"), "2027-01-05", "!date", "!date"],
  );
  assert.equal(read("date", "5/1/2027", {}, { locale: "en-GB" }), "2027-01-05");
  assert.equal(read("date", "1/5/2027", {}, { locale: "en" }), "2027-01-05");
  assert.deepEqual(
    ["2027-1-5 오후 3:07", "2027-01-05T09:30", "2027-01-05", "2027-01-05 25:00"].map((text) => read("datetime", text)),
    ["2027-01-05T15:07", "2027-01-05T09:30", "2027-01-05T00:00", "!date"],
  );
  assert.deepEqual(["9:05", "12:00 AM", "오후 12:30", "13:00 PM"].map((text) => read("time", text)), ["09:05", "00:00", "12:30", "!time"]);
});

test("고르는 열은 이름과 값을 받고 같은 이름이 여럿이면 받지 않는다", () => {
  const options = [{ value: "w", label: "대기" }, { value: "d", label: "완료" }, { value: "d2", label: "중복" }, { value: "d3", label: "중복" }];
  assert.deepEqual(["완료", "w", " 대기 ", "없음", "중복", ""].map((text) => read("select", text, { options })), ["d", "w", "w", "!choice", "!choice", null]);
  assert.deepEqual(read("multiselect", "대기, 완료", { options }), ["w", "d"]);
  assert.equal(read("multiselect", "대기, 없음", { options }), "!choice");
  assert.equal(read("autocomplete", "가나", {}, { found: [{ value: "7", label: "가나" }] }), "7");
  assert.equal(read("autocomplete", "가나"), "!choice");
  assert.equal(read("autocomplete", "가나", { editor: { free: true } }), "가나");
  assert.deepEqual(["TRUE", "예", "아니요", "0", "글쎄"].map((text) => read("checkbox", text)), [true, true, false, false, "!choice"]);
  assert.equal(read("custom", "가"), "!choice");
  assert.equal(read("custom", "가", { editor: { parse: (text) => `${text}!` } }), "가!");
});

test("모양이 같은 열끼리만 원래 값을 그대로 옮긴다", () => {
  const make = (key, type, kind, stored) => ({ key, type, editor: { kind, stored } });
  assert.ok(sameShape(make("a", "number", "number"), make("b", "number", "number")));
  assert.ok(!sameShape(make("a", "number", "percent", "ratio"), make("b", "number", "percent", "number")));
  assert.ok(!sameShape(make("a", "text", "select"), make("b", "text", "select")));
  assert.ok(sameShape({ key: "a", editor: null }, { key: "a", editor: null }));
});

test("대소문자, 완전 일치와 정규식으로 찾는다", () => {
  const test = (find, cell) => createFinder(find).test(cell);
  assert.ok(test({ text: "ab" }, "xABx"));
  assert.ok(!test({ text: "ab", caseSensitive: true }, "xABx"));
  assert.ok(!test({ text: "ab", whole: true }, "xab"));
  assert.ok(test({ text: "a.c", whole: true }, "A.C") && !test({ text: "a.c" }, "abc"));
  assert.ok(test({ text: "^주문-\\d+$", regex: true }, "주문-12"));
  assert.ok(!test({ text: "z*", regex: true }, "abc"));
  // 자모로 나뉜 글자도 같은 글자다.
  assert.ok(test({ text: "각" }, "각".normalize("NFD")));
  assert.equal(createFinder({ text: "" }), null);
});

test("일치한 부분만 바꾸고 정규식이 아니면 $를 글자로 둔다", () => {
  assert.equal(createFinder({ text: "1" }).replace("1-1", "$1"), "$1-$1");
  const regex = (text, cell, next) => createFinder({ text, regex: true }).replace(cell, next);
  assert.equal(regex("(\\d+)-(\\d+)", "주문 1-22", "$2/$1 $$ $3"), "주문 22/1 $ $3");
  assert.equal(regex("(?<=₩)\\d", "₩1 1", "9"), "₩9 1");
  assert.equal(regex("(?<y>\\d{4})", "2027년", "[$<y>]"), "[2027]년");
  assert.equal(regex("a*", "baab", "x"), "bxb");
});

test("틀린 정규식은 자리를 알린다", () => {
  assert.deepEqual(["(a", "a)", "[a", "a\\", "*a", "a|*", "a(b(c)", "b[a-cz-x]"].map(patternFault), [0, 1, 0, 1, 0, 2, 1, 5]);
  assert.equal(patternFault("a+?(b|c)*[)*]"), null);
  assert.equal(patternFault("[a-z][-a][a-][\\w-a]"), null);
  assert.throws(() => createFinder({ text: "(a", regex: true }), (error) => error.code === "FIND_INVALID" && error.at === 0);
});

test("바뀐 셀만 덮는 범위로 묶는다", () => {
  const cells = [[0, 1], [0, 2], [1, 1], [1, 2], [2, 2], [4, 2]].map(([row, column]) => ({ row, column }));
  assert.deepEqual(areasOf(cells), [{ top: 0, left: 1, bottom: 1, right: 2 }, { top: 2, left: 2, bottom: 2, right: 2 }, { top: 4, left: 2, bottom: 4, right: 2 }]);
  assert.deepEqual(areasOf([]), []);
});

test("이 표에서 복사한 표시만 알아본다", () => {
  const rows = [[{ text: "1.2", numeric: true }]];
  assert.equal(copyMark(toHtml(rows, "ab-1")), "ab-1");
  assert.equal(copyMark(toHtml(rows)), null);
  assert.equal(copyMark('<p>data-omgr-copy="x"</p>'), null);
});

test("한 열의 마지막 빈칸도 한 행으로 복사한다", () => {
  const round = (...texts) => parseClip(toTsv(texts.map((text) => [{ text }])));
  for (const texts of [["가", ""], ["가", "", ""], ["", "가"], ["", ""], [""]]) assert.deepEqual(round(...texts), texts.map((text) => [text]));
  // 엑셀도 같은 범위를 줄바꿈 둘로 끝낸다.
  assert.equal(toTsv([[{ text: "가" }], [{ text: "" }]]), "가\n\n");
  assert.equal(toTsv([[{ text: "가" }, { text: "" }], [{ text: "나" }, { text: "" }]]), "가\t\n나\t");
});

test("붙여 넣는 날짜의 월과 일은 숫자 지역이 아니라 표의 언어를 따른다", () => {
  assert.equal(read("date", "03/04/2027", {}, { locale: "de-DE", dateLocale: "en" }), "2027-03-04");
  assert.equal(read("date", "03/04/2027", {}, { locale: "de-DE", dateLocale: "de-DE" }), "2027-04-03");
  assert.equal(read("date", "03/04/2027", {}, { locale: "de-DE" }), "2027-04-03");
});
