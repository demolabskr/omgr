// 받은 행의 값을 가린다. 규칙은 서버와 같은 Rust 함수 하나다.

import { plain } from "./sources.js";

/** 가리지 못한 값도 원문을 보이지 않는다. */
const ALL = "******";

/** 가린 사본 → 가린 열. 표를 떼었다 붙여도 같은 값을 두 번 가리지 않는다. */
const COVERED = new WeakMap();

/** `{ kind, keep }`이나 `"phone"`을 핵심 로직이 읽는 글자로 바꾼다. */
export const ruleText = (rule) => JSON.stringify(typeof rule === "string" ? rule : { kind: rule.kind, ...(rule.keep ? { keep: rule.keep } : {}) });

/** 가리는 규칙을 견줄 글자. 규칙이 바뀌면 앞서 가려 보관한 행을 쓰지 않는다. */
export const maskSign = (columns) => columns.filter(({ mask }) => mask !== null).map(({ key, mask }) => [key, typeof mask === "function" ? String(mask) : ruleText(mask)]);

/** 열 하나의 값들을 가린다. 빈 값은 그대로 둔다. */
function maskColumn(rule, values, maskValues, failed) {
  if (typeof rule === "function") {
    return values.map((value) => {
      if (value === null || value === undefined || value === "") return value;
      try {
        const result = rule(value);
        return typeof result === "string" ? result : ALL;
      } catch (error) {
        failed(error);
        return ALL;
      }
    });
  }
  const texts = values.map((value) => {
    const given = plain(value);
    return given === null ? (value === null || value === undefined ? null : ALL) : String(given);
  });
  return JSON.parse(maskValues(ruleText(rule), JSON.stringify(texts)));
}

/**
 * 규칙이 있는 열을 가린 새 행을 돌려준다. 받은 행은 고치지 않는다.
 * `covers(row, column)`이 거짓이면 서버가 원문을 보여도 된다고 알린 셀이다.
 */
export function maskRows(rows, columns, { maskValues, failed, covers = () => true }) {
  const ruled = columns.filter(({ mask }) => mask !== null);
  if (ruled.length === 0 || rows.length === 0) return rows;
  const copies = rows.map((row) => {
    if (typeof row !== "object" || row === null) return row;
    const copy = { ...row };
    COVERED.set(copy, new Set(COVERED.get(row)));
    return copy;
  });
  for (const { key, mask } of ruled) {
    const targets = copies.filter((row) => typeof row === "object" && row !== null && row[key] !== undefined && !COVERED.get(row).has(key) && covers(row, key));
    maskColumn(mask, targets.map((row) => row[key]), maskValues, failed).forEach((value, at) => {
      targets[at][key] = value;
      COVERED.get(targets[at]).add(key);
    });
  }
  return copies;
}
