// 지역 설정과 객체 `format`의 표시. 화면에 의존하지 않는 함수만 둔다. 원래 값은 바꾸지 않는다.

import { OmgrError } from "./core.js";

const STYLES = ["full", "long", "medium", "short"];
const NUMBER_STYLES = ["decimal", "currency", "percent", "unit"];
const DATE_KEYS = ["date", "time", "timeZone"];
const NUMBER_KEYS = [
  "style", "currency", "currencyDisplay", "currencySign", "unit", "unitDisplay", "notation", "compactDisplay", "signDisplay",
  "useGrouping", "minimumIntegerDigits", "minimumFractionDigits", "maximumFractionDigits",
];
const CURRENCY = /^[A-Z]{3}$/i;
const NUMERIC = /^[+-]?\d+(\.\d+)?$/;
const ISO = /^(\d{4})-(\d{2})-(\d{2})([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/i;

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

const formatters = new Map();

/** Intl 객체는 만드는 비용이 커서 언어와 설정별로 한 번만 만든다. */
export function intl(Type, locale, options) {
  const key = `${Type.name}|${locale}|${JSON.stringify(options)}`;
  let found = formatters.get(key);
  if (!found) formatters.set(key, found = new Type(locale, options));
  return found;
}

function accepts(run) {
  try {
    run();
    return true;
  } catch {
    return false;
  }
}

const isTimeZone = (value) => typeof value === "string" && accepts(() => intl(Intl.DateTimeFormat, "en", { timeZone: value }));

/** `{ timeZone, number, currency }`. 모두 생략할 수 있고 `null`은 빈 설정이다. */
export function readRegion(region) {
  if (region === null) return {};
  check(isObject(region), "region");
  for (const key of Object.keys(region)) check(["timeZone", "number", "currency"].includes(key), `region.${key}`);
  const { timeZone, number, currency } = region;
  check(timeZone === undefined || isTimeZone(timeZone), "region.timeZone");
  check(number === undefined || (typeof number === "string" && accepts(() => Intl.getCanonicalLocales(number))), "region.number");
  check(currency === undefined || (typeof currency === "string" && CURRENCY.test(currency)), "region.currency");
  return {
    ...(timeZone !== undefined && { timeZone }),
    ...(number !== undefined && { number }),
    ...(currency !== undefined && { currency: currency.toUpperCase() }),
  };
}

/** 열의 객체 `format`. `date`, `time`, `timeZone`이 있으면 날짜이고 그 밖은 숫자다. 빈 객체는 열의 종류를 따른다. */
export function readValueFormat(format, type, path) {
  check(isObject(format), path);
  const keys = Object.keys(format);
  const date = keys.length === 0 ? type === "date" : keys.some((key) => DATE_KEYS.includes(key));
  for (const key of keys) check((date ? DATE_KEYS : NUMBER_KEYS).includes(key), `${path}.${key}`);
  if (date) {
    for (const name of ["date", "time"]) check(format[name] === undefined || STYLES.includes(format[name]), `${path}.${name}`);
    check(format.timeZone === undefined || isTimeZone(format.timeZone), `${path}.timeZone`);
    return { ...format, kind: "date" };
  }
  const { style = "decimal", currency, unit } = format;
  check(NUMBER_STYLES.includes(style), `${path}.style`);
  check(currency === undefined || (typeof currency === "string" && CURRENCY.test(currency)), `${path}.currency`);
  check(style !== "unit" || typeof unit === "string", `${path}.unit`);
  // 통화는 지역 설정에서 올 수 있으므로 형식 검사에는 아무 통화나 넣는다.
  check(accepts(() => new Intl.NumberFormat("en", { ...format, style, currency: currency ?? "USD" })), path);
  return { ...format, style, kind: "number" };
}

function formatNumber({ kind, ...options }, value, locale, region) {
  const numeric = Number.isFinite(value) || typeof value === "bigint" || (typeof value === "string" && NUMERIC.test(value));
  if (!numeric) return null;
  if (options.style === "currency") {
    options.currency ??= region.currency;
    if (!options.currency) return null;
  }
  return intl(Intl.NumberFormat, region.number ?? locale, options).format(value);
}

/** 그 날짜가 달력에 있는지 확인해 UTC 자정으로 돌려준다. */
function civilDay(year, month, day) {
  const civil = new Date(0);
  civil.setUTCFullYear(year, month - 1, day);
  return civil.getUTCMonth() === month - 1 && civil.getUTCDate() === day ? civil : null;
}

function formatDate({ date, time, timeZone }, value, locale, region) {
  let moment = value;
  if (typeof value === "string") {
    const parts = ISO.exec(value);
    if (!parts) return null;
    const day = civilDay(Number(parts[1]), Number(parts[2]), Number(parts[3]));
    if (!day) return null;
    // 날짜만 있는 값은 시간대와 상관없는 그 날이다. 시각만 보이라고 하면 보일 것이 없다.
    if (!parts[4]) {
      if (time && !date) return null;
      return intl(Intl.DateTimeFormat, locale, { dateStyle: date ?? "medium", timeZone: "UTC" }).format(day);
    }
    moment = new Date(value);
  } else if (typeof value !== "number" && !(value instanceof Date)) return null;
  const at = new Date(moment);
  if (Number.isNaN(at.getTime())) return null;
  const zone = timeZone ?? region.timeZone;
  return intl(Intl.DateTimeFormat, locale, {
    ...((date || !time) && { dateStyle: date ?? "medium" }),
    ...(time && { timeStyle: time }),
    ...(zone && { timeZone: zone }),
  }).format(at);
}

/** 빈 값은 빈 글자다. 그 형식으로 읽을 수 없는 값은 `null`이며 부르는 쪽이 원래 글자를 보인다. */
export function formatValue(format, value, { locale, region = {} }) {
  if (value === null || value === undefined || value === "") return "";
  return (format.kind === "date" ? formatDate : formatNumber)(format, value, locale, region);
}

const zones = new Map();

/** 그 시간대(없으면 브라우저의 시간대)가 협정 세계시보다 앞선 분. 바뀌는 때마다 `[1970년부터 센 분, 차이]`를 적는다. */
export function offsetsOf(timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const kept = zones.get(timeZone);
  if (kept) return kept;
  const clock = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  const at = (minutes) => {
    const part = Object.fromEntries(clock.formatToParts(minutes * 60_000).map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute) / 60_000 - minutes;
  };
  const step = 30 * 24 * 60;
  const last = Date.UTC(2050, 0, 1) / 60_000;
  const list = [[0, at(0)]];
  for (let from = 0; from < last; from += step) {
    if (at(from + step) === list.at(-1)[1]) continue;
    let [low, high] = [from, from + step];
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (at(middle) === list.at(-1)[1]) low = middle;
      else high = middle;
    }
    list.push([high, at(high)]);
  }
  zones.set(timeZone, list);
  return list;
}
