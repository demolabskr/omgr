import assert from "node:assert/strict";
import { test } from "node:test";
import { OmgrError } from "../core.js";
import { readOptions } from "../options.js";
import { formatValue, intl, readRegion, readValueFormat } from "../region.js";

const rejects = (run, path) => assert.throws(run, (error) => error instanceof OmgrError && error.code === "OPTION_INVALID" && error.path === path);
const format = (given, value, region = {}, type = "number", locale = "en") =>
  formatValue(readValueFormat(given, type, "format"), value, { locale, region });

test("숫자, 통화, 백분율, 단위를 지역에 맞게 표시한다", () => {
  assert.equal(format({ style: "decimal" }, 1234567.5), "1,234,567.5");
  assert.equal(format({}, 1234567.5, { number: "de-DE" }), "1.234.567,5");
  assert.equal(format({ style: "currency", currency: "KRW" }, 1200), "₩1,200");
  assert.equal(format({ style: "currency" }, 3, { currency: "USD" }), "$3.00");
  assert.equal(format({ style: "currency", currency: "USD" }, 3, { currency: "KRW" }), "$3.00");
  assert.equal(format({ style: "percent" }, 0.25), "25%");
  assert.equal(format({ style: "unit", unit: "kilogram" }, "12"), "12 kg");
});

test("시각이 없는 날짜는 시간대를 바꿔도 같은 날이다", () => {
  for (const timeZone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC"]) {
    assert.equal(format({ date: "medium", time: "short", timeZone }, "2026-02-02", {}, "date"), "Feb 2, 2026");
    assert.equal(format({ date: "medium" }, "2026-02-02", { timeZone }, "date"), "Feb 2, 2026");
  }
});

test("시각은 열의 시간대, 지역의 시간대 순으로 표시한다", () => {
  const value = "2026-02-02T23:30:00Z";
  const given = { date: "short", time: "short" };
  assert.match(format(given, value, { timeZone: "Asia/Seoul" }), /^2\/3\/26, 8:30/);
  assert.match(format({ ...given, timeZone: "UTC" }, value, { timeZone: "Asia/Seoul" }), /^2\/2\/26, 11:30/);
  assert.match(format({ time: "short" }, value, { timeZone: "UTC" }), /^11:30/);
  assert.equal(format({}, value, { timeZone: "Asia/Seoul" }, "date"), "Feb 3, 2026");
});

test("빈 값은 빈 칸이고 읽을 수 없는 값은 null이라 원래 글자를 보인다", () => {
  for (const value of [null, undefined, ""]) assert.equal(format({}, value), "");
  for (const value of ["1,000", "약 3", true, NaN, {}]) assert.equal(format({}, value), null);
  for (const value of ["2026-02-30", "2026-02-30T10:00:00Z", "어제", "02/02/2026", true]) assert.equal(format({ date: "medium" }, value), null);
  assert.equal(format({ time: "short" }, "2026-02-02"), null);
  assert.equal(format({ style: "currency" }, 3), null);
});

test("형식과 지역 설정의 잘못된 위치를 알린다", () => {
  rejects(() => readValueFormat({ style: "money" }, "number", "f"), "f.style");
  rejects(() => readValueFormat({ date: "tiny" }, "date", "f"), "f.date");
  rejects(() => readValueFormat({ timeZone: "Mars/Base" }, "date", "f"), "f.timeZone");
  rejects(() => readValueFormat({ date: "short", currency: "KRW" }, "date", "f"), "f.currency");
  rejects(() => readValueFormat({ style: "unit" }, "number", "f"), "f.unit");
  rejects(() => readValueFormat({ maximumFractionDigits: 200 }, "number", "f"), "f");
  rejects(() => readRegion({ timeZone: "Mars/Base" }), "region.timeZone");
  rejects(() => readRegion({ number: "??" }), "region.number");
  rejects(() => readRegion({ currency: "원" }), "region.currency");
  rejects(() => readRegion({ zone: "UTC" }), "region.zone");
  rejects(() => readRegion("ko-KR"), "region");
  assert.deepEqual(readRegion(null), {});
  assert.deepEqual(readRegion({ currency: "krw" }), { currency: "KRW" });
});

test("열의 객체 format과 region을 옵션에서 읽고 Intl 객체는 한 번만 만든다", () => {
  const options = readOptions({ columns: [{ key: "a", title: "가", type: "number", format: { style: "currency", currency: "KRW" } }], rows: [], region: { number: "ko-KR" } });
  assert.equal(options.columns[0].format.kind, "number");
  assert.deepEqual(options.region, { number: "ko-KR" });
  rejects(() => readOptions({ columns: [{ key: "a", title: "가", format: { style: "x" } }], rows: [] }), "columns[0].format.style");
  assert.equal(intl(Intl.NumberFormat, "ko", { style: "percent" }), intl(Intl.NumberFormat, "ko", { style: "percent" }));
});
