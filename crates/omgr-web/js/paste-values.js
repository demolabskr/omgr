// 다른 곳에서 온 글자를 열의 편집기에 맞는 값으로 읽는다. 엑셀이 보여 주는 여러 모양을 받는다. DOM을 쓰지 않는다.

import { readInput, readNumber } from "./edit-values.js";
import { intl } from "./region.js";

const YES = ["true", "1", "y", "yes", "o", "예", "참", "✓", "✔", "☑"];
const NO = ["false", "0", "n", "no", "x", "아니요", "아니오", "거짓", "☐", ""];
const YMD = /^(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*[.일]?(?=$|[\sT])/;
const SHORT = /^(\d{1,2})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{4})\.?(?=$|\s)/;
const CLOCK = /^(?:(오전|오후|am|pm)\s*)?(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s*(am|pm))?$/i;

const wrong = (error) => ({ error });
const two = (number) => String(number).padStart(2, "0");

/** 일과 월만으로는 순서를 알 수 없는 날짜를 표의 언어에서 쓰는 순서로 읽는다. */
function dayFirst(locale) {
  const parts = intl(Intl.DateTimeFormat, locale, { year: "numeric", month: "numeric", day: "numeric" }).formatToParts(new Date(2027, 0, 2)).map(({ type }) => type);
  return parts.indexOf("day") < parts.indexOf("month");
}

/** `{ day, rest }`. 날짜로 시작하지 않으면 null이다. */
function splitDay(text, locale) {
  const long = YMD.exec(text);
  const short = long ? null : SHORT.exec(text);
  const found = long ?? short;
  if (!found) return null;
  const [year, month, day] = long ? found.slice(1) : dayFirst(locale) ? [found[3], found[2], found[1]] : [found[3], found[1], found[2]];
  return { day: `${year}-${two(month)}-${two(day)}`, rest: text.slice(found[0].length).replace(/^\s*T?/, "").trim() };
}

/** `HH:MM`이나 `HH:MM:SS`. 읽을 수 없으면 null이다. */
function clockOf(text) {
  const found = CLOCK.exec(text);
  if (!found) return null;
  const [, before, hour, minute, second, after] = found;
  const half = (before ?? after)?.toLowerCase();
  let hours = Number(hour);
  if (half) {
    if ((before && after) || hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (half === "오후" || half === "pm" ? 12 : 0);
  }
  return hours < 24 ? `${two(hours)}:${minute}${second && second !== "00" ? `:${second}` : ""}` : null;
}

function choiceOf(column, text, found) {
  const options = [...(column.options ?? []), ...(found ?? [])];
  const word = text.trim();
  const exact = options.filter(({ label }) => label === word);
  const names = new Set((exact.length > 0 ? exact : options.filter(({ value, label }) => String(value) === word || label.toLowerCase() === word.toLowerCase())).map(({ value }) => value));
  // 같은 이름이 여럿이면 어느 것인지 알 수 없다.
  return names.size === 1 ? { value: [...names][0] } : wrong("choice");
}

/**
 * `{ value }`나 `{ error }`를 돌려준다. `found`는 `searchOptions`로 찾아 둔 후보다.
 * `before`는 그 셀의 지금 값이고 일시의 표기를 지키는 데 쓴다.
 */
export function readClip(column, text, { before = null, locale = "ko", dateLocale = locale, timeZone = null, words = {}, found = null } = {}) {
  const { editor } = column;
  const { kind } = editor;
  const trimmed = text.trim();
  if (kind === "text" || kind === "textarea") return { value: text === "" ? null : text };
  if (kind === "checkbox") {
    const word = trimmed.toLowerCase();
    if (word === words.yes?.toLowerCase() || YES.includes(word)) return { value: true };
    return word === words.no?.toLowerCase() || NO.includes(word) ? { value: false } : wrong("choice");
  }
  if (kind === "custom") {
    if (!editor.parse) return wrong("choice");
    const value = editor.parse(text);
    return value === undefined ? wrong("choice") : { value };
  }
  if (trimmed === "") return { value: kind === "multiselect" ? [] : null };
  switch (kind) {
    case "number":
      return readNumber(trimmed, locale, { loose: true });
    case "date": {
      const parts = splitDay(trimmed, dateLocale);
      if (!parts || (parts.rest !== "" && clockOf(parts.rest) === null)) return wrong("date");
      return readInput(editor, parts.day, before);
    }
    case "datetime": {
      const parts = splitDay(trimmed, dateLocale);
      const clock = parts && (parts.rest === "" ? "00:00" : clockOf(parts.rest));
      return clock ? readInput(editor, `${parts.day}T${clock.slice(0, 5)}`, before, { locale, timeZone }) : wrong("date");
    }
    case "time": {
      const clock = clockOf(trimmed);
      return clock ? readInput(editor, clock, before) : wrong("time");
    }
    case "select":
      return choiceOf(column, text, found);
    case "multiselect": {
      const read = trimmed.split(/\s*[,\n]\s*/).filter((word) => word !== "").map((word) => choiceOf(column, word, found));
      return read.some(({ error }) => error) ? wrong("choice") : { value: [...new Set(read.map(({ value }) => value))] };
    }
    case "autocomplete": {
      const read = choiceOf(column, text, found);
      return read.error && editor.free ? { value: trimmed } : read;
    }
    default:
      return readInput(editor, text, before, { locale, timeZone });
  }
}

/** 화면의 글자를 거치지 않고 원래 값을 그대로 옮겨도 되는 열인지 */
export function sameShape(one, other) {
  if (one.key === other.key) return true;
  if (!one.editor || !other.editor || one.type !== other.type || one.editor.kind !== other.editor.kind) return false;
  return ["text", "textarea", "number", "currency", "date", "datetime", "time", "checkbox", "color"].includes(one.editor.kind)
    || (one.editor.kind === "percent" && one.editor.stored === other.editor.stored);
}
