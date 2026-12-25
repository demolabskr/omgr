// HTML과 JSON 설정에서 이름으로 부를 함수. 설정의 글자를 코드로 실행하지 않는다.

import { OmgrError } from "./core.js";

const functions = new Map();

export function register(name, run) {
  if (typeof name !== "string" || name.trim() === "" || typeof run !== "function") {
    throw new OmgrError("OPTION_INVALID", "register");
  }
  functions.set(name, run);
}

/** 옵션을 읽는 동안에만 통하는 이름. 표마다 켠 플러그인이 다르므로 전역에 두지 않는다. */
let scope = null;

/** `names`의 함수를 이름으로 쓸 수 있게 한 채 `run`을 부른다. */
export function withFunctions(names, run) {
  const before = scope;
  scope = names;
  try {
    return run();
  } finally {
    scope = before;
  }
}

export function registered(name) {
  return functions.get(name) ?? scope?.get(name);
}

/** 함수 자리에는 함수나 `register`로 등록한 이름을 받는다. 없으면 null이다. */
export function readFunction(value, path) {
  if (value === undefined || value === null) return null;
  const found = typeof value === "string" ? registered(value) : value;
  if (typeof found !== "function") throw new OmgrError("OPTION_INVALID", path);
  return found;
}
