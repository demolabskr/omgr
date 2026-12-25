// 찾을 글자를 셀의 글자와 견준다. DOM을 쓰지 않는다.

import { OmgrError } from "./core.js";

const SPECIAL = /[\\^$.*+?()[\]{}|/]/g;

/** 바꿀 글자의 `$1`, `$<이름>`, `$&`와 `$$`를 푼다. `found`는 `replace`의 함수가 받은 값이다. */
function expand(next, found) {
  const names = typeof found.at(-1) === "object" ? found.at(-1) : {};
  const groups = found.slice(1, found.findIndex((part, at) => at > 0 && typeof part === "number"));
  return next.replace(/\$(?:(\$)|(&)|<([^>]+)>|(\d{1,2}))/g, (mark, dollar, all, name, digits) => {
    if (dollar) return "$";
    if (all) return found[0];
    if (name) return Object.hasOwn(names, name) ? names[name] ?? "" : mark;
    const at = Number(digits);
    return at >= 1 && at <= groups.length ? groups[at - 1] ?? "" : mark;
  });
}

/** 흔한 실수의 자리. 브라우저마다 다른 오류 문장에는 자리가 없다. 찾지 못하면 null이다. */
export function patternFault(source) {
  const open = [];
  let bracket = -1;
  let quantified = true;
  for (let at = 0; at < source.length; at += 1) {
    const mark = source[at];
    if (mark === "\\") {
      if (at === source.length - 1) return at;
      at += 1;
      quantified = false;
    } else if (bracket >= 0) {
      if (mark === "]") {
        bracket = -1;
        quantified = false;
      } else if (mark === "-" && at > bracket + 1 && !["]", "\\", undefined].includes(source[at + 1]) && source[at - 2] !== "\\" && source[at - 1] > source[at + 1]) return at - 1; // `[z-a]`처럼 거꾸로 적은 범위
    } else if (mark === "[") bracket = at;
    else if (mark === "(") {
      open.push(at);
      quantified = true;
      if (source[at + 1] === "?") at += 1;
    } else if (mark === ")") {
      if (open.length === 0) return at;
      open.pop();
      quantified = false;
    } else if ("*+?".includes(mark)) {
      if (quantified && !(mark === "?" && at > 0 && "*+?}".includes(source[at - 1]))) return at;
      quantified = true;
    } else quantified = mark === "|" || mark === "^";
  }
  if (bracket >= 0) return bracket;
  return open.length > 0 ? open.at(-1) : null;
}

/** 찾을 글자가 비었으면 null이다. 정규식이 틀렸으면 `FIND_INVALID`를 던지고 `at`에 자리를 담는다. */
export function createFinder({ text, caseSensitive = false, whole = false, regex = false }) {
  if (text === "") return null;
  const given = text.normalize("NFC");
  const body = regex ? given : given.replace(SPECIAL, "\\$&");
  let pattern;
  try {
    pattern = new RegExp(whole ? `^(?:${body})$` : body, `g${caseSensitive ? "" : "i"}u`);
  } catch {
    const error = new OmgrError("FIND_INVALID");
    error.at = patternFault(text);
    throw error;
  }
  return {
    test(cell) {
      pattern.lastIndex = 0;
      // 글자를 하나도 잡지 않는 정규식(`a*` 등)으로 모든 셀이 걸리지 않게 한다.
      for (const [found] of cell.normalize("NFC").matchAll(pattern)) if (found !== "") return true;
      return false;
    },
    /** 일치한 부분을 모두 바꾼 글자. 정규식일 때만 `$1`을 묶음으로 읽는다. */
    replace(cell, next) {
      return cell.normalize("NFC").replace(pattern, (...found) => (found[0] === "" ? "" : regex ? expand(next, found) : next));
    },
  };
}
