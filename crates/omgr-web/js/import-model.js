// 가져오기의 순수 규칙. 열 연결, 변환 계획과 단추에 적을 결과를 정한다.

const CERTAIN = ["exact", "alias"];

/** 고를 값의 목록을 한 줄로 편다. 묶음이면 안쪽의 값만 쓴다. */
const choices = (options) => (options ?? []).map(({ value, label }) => ({ value: String(value), label }));

/** 연결할 수 있는 열. `allowed(column)`은 지금 권한과 가림으로 정한다. */
export const targetsOf = (columns, allowed) => columns.filter((column) => column.import !== null && column.cell?.kind !== "actions" && allowed(column));

export const toTarget = ({ key, title, import: { aliases, rule } }) =>
  ({ key, title, aliases, required: rule.required === true, type: rule.type });

/** 엔진에 넘길 열의 규칙. `answers`는 화면에서 고른 날짜의 순서와 숫자의 정확도다. */
export function ruleOf(column, { zone = null, answers = {} } = {}) {
  const { key, options, import: { rule } } = column;
  const { order, exact } = answers[key] ?? {};
  const date = { ...(zone === null ? {} : { to: zone }), ...rule.date, ...(order ? { order } : {}) };
  const number = { ...rule.number, ...(exact ? { exact } : {}) };
  return {
    ...rule, key,
    ...(options?.length > 0 && rule.type === "text" ? { options: choices(options) } : {}),
    ...(Object.keys(date).length > 0 ? { date } : {}),
    ...(Object.keys(number).length > 0 ? { number } : {}),
  };
}

/** 머리글의 이름. 앞뒤 공백과 대소문자의 차이는 같은 것으로 본다. */
export const nameOf = (header) => header.normalize("NFKC").trim().toLowerCase();

/**
 * 머리글마다 연결할 열과 추천을 정한다. 이름이 비슷하기만 한 열은 추천만 한다.
 * `known`은 기억한 연결(이름 → 키, 가져오지 않기로 했으면 null)이고 지금 쓸 수 있는 열만 따른다.
 */
export function connectHeaders(headers, suggestions, targets, known = {}) {
  const keys = new Set(targets.map(({ key }) => key));
  const used = new Set();
  const take = (key) => {
    if (!keys.has(key) || used.has(key)) return null;
    used.add(key);
    return key;
  };
  const remembered = headers.map((header) => (Object.hasOwn(known, nameOf(header)) ? known[nameOf(header)] : undefined));
  const links = remembered.map((key) => (key ? take(key) : null));
  return headers.map((header, index) => {
    const found = suggestions.filter((item) => item.index === index);
    const certain = found.find(({ match }) => CERTAIN.includes(match));
    if (links[index] === null && remembered[index] !== null && certain) links[index] = take(certain.target);
    const similar = [...new Set(found.map(({ target }) => target))].filter((key) => keys.has(key));
    return {
      header, index, key: links[index],
      similar: links[index] === null ? similar : [],
      // 연결했거나 전에 가져오지 않기로 한 머리글이면 다시 묻지 않는다.
      settled: links[index] !== null || remembered[index] === null,
    };
  });
}

/** 한 열은 한 머리글에만 연결한다. 이미 쓰던 자리는 비운다. */
export const relink = (links, index, key) => links.map((link) => {
  if (link.index === index) return { ...link, key, settled: true };
  return key !== null && link.key === key ? { ...link, key: null, settled: false } : link;
});

export const missingOf = (links, targets) => {
  const linked = new Set(links.map(({ key }) => key));
  return targets.filter(({ key, required }) => required && !linked.has(key));
};

/** 묻지 않고 확인 화면으로 가도 되는지 */
export const isSettled = ({ links, headerSure, encoding, sheets, format }, targets, skip) => {
  const sheet = skip.includes("sheet") || (headerSure !== false && encoding?.sure !== false && (format !== "xlsx" || sheets.filter(({ hidden }) => !hidden).length <= 1));
  const linked = links.some(({ key }) => key !== null) && missingOf(links, targets).length === 0;
  return sheet && linked && (skip.includes("columns") || links.every(({ settled }) => settled));
};

/** 기억할 연결. 파일의 값은 담지 않는다. */
export const toMemory = (files, before = {}) =>
  Object.fromEntries([...Object.entries(before), ...files.flatMap(({ links }) => links.map(({ header, key }) => [nameOf(header), key]))].slice(-500));

/** 반영하면 일어날 일. 화면의 단추와 확인 문구가 함께 쓴다. */
export function outcomeOf({ new: added = 0, changed = 0, error = 0, missing = 0, excluded = 0, clean } = {}, mode, unit = "rows") {
  // 오류가 있는 파일을 통째로 빼면 그 파일의 맞는 행도 반영하지 않는다.
  const kept = unit === "files" && clean ? { added: clean.new, changed: clean.changed } : { added, changed };
  return {
    ...kept, removed: mode === "replace" ? missing : 0,
    // 오류가 있는 행도 반영하지 않으므로 뺀 행과 함께 센다.
    skipped: error + excluded + (added - kept.added) + (changed - kept.changed),
  };
}

/** 지금 반영할 수 있는지. 못 하면 까닭의 이름을 돌려준다. `unit`이 `all`이면 모두 맞아야 한다. */
export function blockOf(counts, { mode, unit, stale }) {
  const { added, changed, removed } = outcomeOf(counts, mode, unit);
  if (mode === "compare") return "compare";
  if (counts.error > 0 && (mode === "replace" || unit === "all")) return "errors";
  if (stale) return "stale";
  return added + changed + removed === 0 ? "nothing" : null;
}

const isMissing = (value) => typeof value === "object" && value !== null;

/** 확인 화면의 행에서 값만 모은다. 파일에 없는 값은 넣지 않는다. */
export const valuesOf = (cells) =>
  Object.fromEntries(Object.entries(cells).filter(([, { value }]) => !isMissing(value)).map(([key, { value }]) => [key, value]));

/** 브라우저 처리 표의 자료에 반영한다. `key`는 견주는 데 쓴 열이고 `removed`는 그 열의 값이다. 돌려주는 `removed`는 행의 키다. 연결하지 않은 열의 값은 그대로 둔다. */
export function mergeRows(rows, output, { rowKey, key: name = rowKey, mode, removed = [], newKey }) {
  const given = new Map(output.filter(({ key, state }) => key !== null && state !== "new").map(({ key, row }) => [key, row]));
  const gone = new Set(mode === "replace" ? removed : []);
  const kept = rows.filter((row) => !gone.has(row[name]));
  const used = new Set(kept.map((row) => row[rowKey]));
  // 업무 키로 견줬으면 파일의 내부 키는 겹칠 수 있다. 겹치거나 빈 키는 새로 만든다.
  const keyFor = (key) => {
    const own = typeof key === "string" && key !== "" && !used.has(key) ? key : newKey();
    used.add(own);
    return own;
  };
  const added = output.filter(({ state }) => state === "new").map(({ row }) => ({ ...row, [rowKey]: keyFor(row[rowKey]) }));
  const changed = [];
  const next = kept.map((row) => {
    const change = given.get(row[name]);
    if (!change) return row;
    const merged = { ...row, ...change, [rowKey]: row[rowKey] };
    if (Object.keys(change).some((key) => merged[key] !== row[key])) changed.push(merged);
    return merged;
  });
  return { rows: [...next, ...added], added, changed, removed: rows.filter((row) => gone.has(row[name])).map((row) => row[rowKey]) };
}
