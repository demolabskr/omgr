import assert from "node:assert/strict";
import { test } from "node:test";
import { inputText, isOlder, readInput, readNumber, ruleProblem } from "../edit-values.js";

const number = (text, locale = "ko", options) => {
  const { value, error } = readNumber(text, locale, options);
  return error ?? value;
};

test("숫자는 지역의 구분 기호로 읽고 자리가 틀린 구분은 거절한다", () => {
  assert.deepEqual(["1,234.5", "-3", "+7", ".5", "１２", "−4"].map((text) => number(text)), [1234.5, -3, 7, 0.5, 12, -4]);
  assert.deepEqual(["1,23", "12a", "1.2.3", "--1", "", "1,2345"].map((text) => number(text)), Array(6).fill("number"));
  assert.equal(number("1.234,5", "de"), 1234.5);
  assert.equal(number("1 234,5", "fr"), 1234.5);
  assert.equal(number("12,34,567", "hi"), 1234567);
});

test("정확히 담을 수 없는 긴 숫자는 받지 않는다", () => {
  assert.equal(number("123456789012345"), 123456789012345);
  assert.equal(number("1234567890123456"), "digits");
  assert.equal(number("1000000000000000000"), 1e18);
  assert.equal(number("0.1234567890123456"), "digits");
});

test("금액은 통화 기호와 괄호 음수를 읽는다", () => {
  assert.deepEqual(["₩1,200", "1,200원", "(₩500)", "USD 30", "-$4"].map((text) => number(text, "ko", { loose: true })), [1200, 1200, -500, 30, -4]);
  assert.equal(number("(-5)", "ko", { loose: true }), "number");
  assert.equal(number("₩5"), "number");
  assert.deepEqual(["US$1,500", "-₩ 1,500", "₩-3", "1 500,5 €"].map((text, index) => number(text, index === 3 ? "fr" : "ko", { loose: true })), [1500, -1500, -3, 1500.5]);
});

test("숫자 사이에 낀 빈칸과 기호를 지워 다른 수로 읽지 않는다", () => {
  assert.equal(number("1 2"), "number");
  assert.deepEqual(["1$2", "1 2", "1원2", "₩1 000"].map((text) => number(text, "ko", { loose: true })), Array(4).fill("number"));
  assert.equal(number(`1${"0".repeat(309)}`), "digits");
  assert.equal(number(`0.${"0".repeat(330)}1`), "digits");
  assert.equal(number("0.000"), 0);
});

test("백분율은 끝자리를 틀지 않고 비율로 저장한다", () => {
  const ratio = { kind: "percent", stored: "ratio" };
  assert.equal(inputText(ratio, 0.07), "7");
  assert.equal(inputText(ratio, 0.125), "12.5");
  assert.deepEqual(readInput(ratio, "12.5%", 0.1), { value: 0.125 });
  assert.deepEqual(readInput(ratio, "0.07", null), { value: 0.0007 });
  assert.deepEqual(readInput({ kind: "percent", stored: "number" }, "12.5", null), { value: 12.5 });
});

test("일시는 원래 표기와 시간대를 지킨다", () => {
  const editor = { kind: "datetime" };
  const seoul = { timeZone: "Asia/Seoul" };
  assert.equal(inputText(editor, "2027-01-01T00:30:00Z", seoul), "2027-01-01T09:30");
  assert.deepEqual(readInput(editor, "2027-01-01T10:00", "2027-01-01T00:30:00Z", seoul), { value: "2027-01-01T01:00:00Z" });
  assert.deepEqual(readInput(editor, "2027-01-01T10:00", "2027-01-01T09:30:00+09:00", seoul), { value: "2027-01-01T10:00:00+09:00" });
  assert.deepEqual(readInput(editor, "2027-01-01T10:00", "2027-01-01 09:30", seoul), { value: "2027-01-01 10:00" });
  assert.deepEqual(readInput(editor, "2027-01-01T10:00", null, seoul), { value: "2027-01-01T10:00" });
  // 서머타임이 시작될 때 건너뛰는 시각이다.
  assert.deepEqual(readInput(editor, "2027-03-14T02:30", "2027-01-01T00:00Z", { timeZone: "America/New_York" }), { error: "gap" });
  const rules = { min: "2027-01-01T01:00Z" };
  const problem = (value) => ruleProblem({ rules }, value, {}, { t: (key) => key });
  assert.deepEqual([problem("2027-01-01T09:30+09:00"), problem("2027-01-01T10:00+09:00")], ["rule.min", null]);
  // 여름 시간이 시작한 뒤의 시각이다.
  assert.deepEqual(readInput(editor, "2027-07-01T12:00", "2027-01-01T00:00Z", { timeZone: "America/New_York" }), { value: "2027-07-01T16:00Z" });
});

test("날짜, 시각과 색은 정해진 모양만 받고 빈칸은 값을 지운다", () => {
  assert.deepEqual(readInput({ kind: "date" }, "2027-02-28", null), { value: "2027-02-28" });
  assert.deepEqual(readInput({ kind: "date" }, "2027-02-30", null), { error: "date" });
  assert.deepEqual(readInput({ kind: "time" }, "24:00", null), { error: "time" });
  assert.deepEqual(readInput({ kind: "color" }, "#1F5FA8", null), { value: "#1f5fa8" });
  for (const kind of ["number", "currency", "percent", "date", "datetime", "time", "color"]) assert.deepEqual(readInput({ kind }, " ", 1), { value: null });
  assert.deepEqual([readInput({ kind: "text" }, "", null), readInput({ kind: "text" }, "", "가")], [{ value: null }, { value: "" }]);
});

test("규칙을 차례로 보고 처음 어긋난 까닭만 알린다", () => {
  const t = (name, values) => [name, ...Object.values(values ?? {})].join(" ");
  const problem = (rules, value, extra) => ruleProblem({ rules }, value, {}, { t, ...extra });
  assert.equal(problem({ required: true }, ""), "rule.required");
  assert.equal(problem({ required: true, messages: { required: "품목을 적어 주세요." } }, null), "품목을 적어 주세요.");
  assert.equal(problem({ min: 3, minLength: 2 }, null), null);
  assert.equal(problem({ maxLength: 2 }, "가나다"), "rule.maxLength 2");
  assert.equal(problem({ min: 1, max: 9 }, 10), "rule.max 9");
  assert.equal(problem({ min: "2027-01-02" }, "2027-01-01T23:00"), "rule.min 2027-01-02");
  assert.equal(problem({ max: "2027-01-02" }, "2027-01-02T23:00"), null);
  assert.equal(problem({ pattern: /^[A-Z]+$/u }, "a"), "rule.pattern");
  assert.equal(problem({ unique: true }, "a", { taken: (value) => value === "a" }), "rule.unique");
  assert.equal(problem({ validate: () => "안 됩니다." }, "a"), "안 됩니다.");
});

test("규칙 함수가 던지면 통과시키지 않고 알린다", () => {
  const errors = [];
  const rules = { validate: () => { throw new Error("고장"); } };
  assert.equal(ruleProblem({ rules }, "a", {}, { t: (name) => name, failed: (error) => errors.push(error.message) }), "rule.validate");
  assert.deepEqual(errors, ["고장"]);
});

test("견줄 수 있는 판만 앞뒤를 가린다", () => {
  assert.deepEqual([isOlder(1, 2), isOlder(2, 2), isOlder("a1", "a2"), isOlder("a10", "a9"), isOlder("1", 2)], [true, false, true, false, false]);
});

test("통화 이름이 아닌 세 글자는 숫자에서 떼지 않는다", () => {
  const loose = (text) => number(text, "ko", { loose: true });
  // 파일을 읽는 `values.rs`의 `codes_are_not_amounts`와 같은 입력이다.
  assert.deepEqual(["SKU007", "ABC123", "123BOX", "1200 BOX"].map(loose), Array(4).fill("number"));
  assert.deepEqual(["₩1,200", "1,200원", "KRW 1200", "1200 krw", "USD1,200", "US$1,200", "-USD 1,200", "(1,200 EUR)"].map(loose), [1200, 1200, 1200, 1200, 1200, 1200, -1200, -1200]);
});
