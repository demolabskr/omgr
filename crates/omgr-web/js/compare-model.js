// 고른 행의 비교. 같은 항목인지와 기준과의 차이만 계산하고 화면은 모른다.

const isEmpty = (value) => value === null || value === undefined || value === "";
const sign = (value) => JSON.stringify(isEmpty(value) ? null : value, (_, item) => (typeof item === "bigint" ? `${item}n` : item));
const isNumber = (value) => typeof value === "bigint" || Number.isFinite(value);

/** 이진 소수의 끝자리 오차를 지운다. 0.3 - 0.1은 0.2다. */
const trimmed = (value) => Number(value.toPrecision(15));

const SCALE = 10n ** 15n;

/** 비교값에서 기준값을 뺀다. 숫자가 아니면 null이다. */
export function difference(value, base) {
  if (!isNumber(value) || !isNumber(base)) return null;
  if ([value, base].every((one) => typeof one === "bigint" || Number.isSafeInteger(one))) {
    const exact = BigInt(value) - BigInt(base);
    return typeof value === "bigint" || typeof base === "bigint" || !Number.isSafeInteger(Number(exact)) ? exact : Number(exact);
  }
  return trimmed(Number(value) - Number(base));
}

/** 기준값에 대한 비율. 기준이 0이면 정할 수 없어 `"none"`이다. 음수인 기준에서도 늘면 양수다. */
export function growth(delta, base) {
  if (delta === null) return null;
  if (Number(base) === 0) return "none";
  if (typeof delta !== "bigint" || Number.isFinite(Number(delta)) && Number.isFinite(Number(base))) return Number(delta) / Math.abs(Number(base));
  // 수로 바꾸면 무한이 되는 정수는 먼저 나눈다.
  const size = BigInt(base);
  return Number(delta * SCALE / (size < 0n ? -size : size)) / Number(SCALE);
}

/**
 * 항목마다의 비교 결과. `targets`는 `{ key, row }`이고 볼 수 없는 행은 `row`가 null이다.
 * `blocked(key, column)`인 값은 견주지 않는다. 같은지 다른지로도 값을 짐작할 수 없어야 하므로 그 항목은 숨기지도 않는다.
 * `numeric(column)`인 열만 빼고, `unit(column, row)`가 다르면 빼지 않는다.
 */
export function compareRows({ columns, targets, base, blocked = () => false, numeric = () => false, unit = () => null }) {
  const basis = targets.find(({ key, row }) => key === base && row) ?? null;
  return columns.map((column) => {
    const open = (target) => target?.row && !blocked(target.key, column.key);
    const values = targets.map((target) => (open(target) ? sign(target.row[column.key]) : null));
    const known = targets.every(open);
    const start = open(basis) ? basis.row[column.key] : undefined;
    const cells = targets.map((target, at) => {
      const seen = Boolean(open(target));
      const own = target === basis;
      const against = seen && open(basis) && !own;
      const like = against && numeric(column) && unit(column, target.row) === unit(column, basis.row);
      const delta = like ? difference(target.row[column.key], start) : null;
      return { key: target.key, seen, differs: Boolean(against) && values[at] !== sign(start), delta, rate: growth(delta, start) };
    });
    return { column, cells, same: known && targets.length > 1 && new Set(values).size === 1, counted: cells.some(({ delta }) => delta !== null) };
  });
}
