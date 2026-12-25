// 권한, 마스킹, 원문 열람, 감사와 보관의 옵션 검사

import { OmgrError } from "./core.js";
import { readFunction } from "./registry.js";

/** 핵심 로직이 다루는 권한 */
const NAMES = ["read", "detail", "copy", "export", "search", "sort", "filter", "share", "reveal", "import", "create", "edit", "delete", "print"];
/** 기능을 여는 단계까지 이름만 받는 권한 */
const LATER = ["paste"];
const COLUMN_NAMES = ["copy", "export", "import", "search", "sort", "filter", "reveal", "edit", "print"];
const MASKS = ["name", "phone", "email", "address", "account", "text"];
const REASONS = ["none", "optional", "required"];
const STORE = ["read", "write", "remove"];

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

function readFlags(value, names, path) {
  check(isObject(value), path);
  const given = names.filter((name) => value[name] !== undefined);
  for (const name of given) check(typeof value[name] === "boolean", `${path}.${name}`);
  return Object.fromEntries(given.map((name) => [name, value[name]]));
}

/** 받은 항목만 돌려준다. 빠진 항목을 어떻게 볼지는 핵심 로직이 정한다. */
export function readPermissions(permissions) {
  const result = readFlags(permissions, [...NAMES, ...LATER], "permissions");
  if (permissions.commands !== undefined) result.commands = readFlags(permissions.commands, Object.keys(Object(permissions.commands)), "permissions.commands");
  return result;
}

export const readColumnPermissions = (permissions = {}, path) => readFlags(permissions, COLUMN_NAMES, path);

/** 규칙의 이름, `{ kind: "custom", keep }`이나 함수. 없으면 null이다. */
export function readMask(mask, type, path) {
  if (mask === undefined || mask === null || mask === false) return null;
  // 숫자나 날짜를 가리면 정렬과 표시 형식이 깨진다.
  check(type === "text", path);
  if (typeof mask === "function") return mask;
  if (typeof mask === "string") {
    if (MASKS.includes(mask)) return { kind: mask };
    return readFunction(mask, path);
  }
  check(isObject(mask), path);
  const { kind, keep } = mask;
  if (MASKS.includes(kind)) {
    check(keep === undefined, `${path}.keep`);
    return { kind };
  }
  check(kind === "custom", `${path}.kind`);
  check(isObject(keep), `${path}.keep`);
  const { start = 0, end = 0 } = keep;
  check(isCount(start) && isCount(end), `${path}.keep`);
  return { kind, keep: { start, end } };
}

export function readReveal(reveal) {
  if (reveal === undefined || reveal === null) return null;
  check(isObject(reveal), "reveal");
  const { verify = null, reason = "none", scope = "cell", seconds = 30 } = reveal;
  check(REASONS.includes(reason), "reveal.reason");
  check(scope === "cell" || scope === "row", "reveal.scope");
  check(Number.isFinite(seconds) && seconds >= 5 && seconds <= 600, "reveal.seconds");
  const load = readFunction(reveal.load, "reveal.load");
  check(load !== null, "reveal.load");
  return { load, verify: readFunction(verify, "reveal.verify"), reason, scope, seconds };
}

export function readCache(cache, { storage, local }) {
  if (cache === undefined || cache === null || cache === "memory") return null;
  check(isObject(cache), "cache");
  const { store = "memory", seconds = 600 } = cache;
  if (store === "memory") return null;
  if (typeof store === "string") check(["session", "local", "indexed"].includes(store), "cache.store");
  else for (const name of STORE) check(typeof store?.[name] === "function", `cache.store.${name}`);
  check(Number.isFinite(seconds) && seconds > 0, "cache.seconds");
  check(storage !== null, "storage");
  check(!local, "cache");
  return { store, seconds };
}
