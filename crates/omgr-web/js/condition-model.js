// 조건과 편집 줄 사이의 변환. DOM을 모른다.
// 줄은 { key, op, value, to, values, includeChildren, path }, 묶음은 { join: "all" | "any", items }이다.
// 줄의 value와 to는 입력란의 글자 그대로 두고, 적용할 때 열의 자료형으로 바꾼다.

export const MAX_RULES = 50;
export const MAX_DEPTH = 5;

const COMMON = ["empty", "notEmpty"];
const OPS = {
  text: ["contains", "equals", "startsWith", "endsWith", "notContains"],
  number: ["gte", "lte", "gt", "lt", "between", "equals"],
  date: ["between", "onOrBefore", "onOrAfter", "equals"],
  select: ["in"],
  user: ["in"],
  org: ["in"],
};

export const typeOf = (column) => (Object.hasOwn(OPS, column.type ?? "") ? column.type : "text");
/** 열에서 쓸 수 있는 방식. 첫 번째가 기본값이다. */
export const opsOf = (column) => [...OPS[typeOf(column)], ...COMMON];
export const needsValue = (op) => !COMMON.includes(op);

export const blankRule = () => ({ key: "", op: "", value: "", to: "", values: [], includeChildren: false, path: null });
export const isBlank = (rule) => rule.key === "";

/* 이름 */

/** 검색 함수가 알려 준 이름. 편집기와 조건 표시줄이 같은 함수로 이어지므로 함께 쓴다. */
const found = new WeakMap();

export function rememberLabels(column, options) {
  if (!found.has(column.searchOptions)) found.set(column.searchOptions, new Map());
  const labels = found.get(column.searchOptions);
  for (const { value, label } of options) labels.set(value, label);
}

export function forgetLabels(searchOptions) {
  found.delete(searchOptions);
}

/** 이름을 모르는 값은 숨기지 않고 값 그대로 보여 준다. */
export function labelOf(column, value) {
  const option = column.options?.find((item) => item.value === value);
  return option?.label || (column.searchOptions && found.get(column.searchOptions)?.get(value)) || value;
}

/* 나무 */

/** 조건을 묶음과 잎으로 펼친다. leaf는 조건과 위치를 받는다. */
function parse(condition, leaf, path = []) {
  const join = ["all", "any"].find((name) => Array.isArray(condition[name]));
  if (!join) return leaf(condition, path);
  return { join, items: condition[join].map((item, index) => parse(item, leaf, [...path, index])) };
}

function mapLeaves(node, leaf) {
  return node.items ? { join: node.join, items: node.items.map((item) => mapLeaves(item, leaf)) } : leaf(node);
}

/** 빈 묶음을 지우고 하나뿐인 묶음을 풀고 같은 종류의 중첩을 합친다. null인 잎은 없는 것으로 본다. */
function tidy(node) {
  if (!node?.items) return node;
  const items = node.items.flatMap((item) => {
    const child = tidy(item);
    if (!child) return [];
    return child.items && child.join === node.join ? child.items : [child];
  });
  if (items.length === 0) return null;
  return items.length === 1 ? items[0] : { join: node.join, items };
}

const compose = (node) => (node?.items ? { [node.join]: node.items.map(compose) } : node);

/** 규약의 정리. 위치 배열은 이 결과를 기준으로 한다. */
export function normalize(condition) {
  return condition ? compose(tidy(parse(condition, (rule) => rule))) : null;
}

/** 묶음 안의 줄을 화면 순서대로 모은다. */
export function rulesOf(node) {
  return node.items ? node.items.flatMap(rulesOf) : [node];
}

/** 줄이나 묶음을 지운다. 비게 된 바깥 묶음도 지우고, 모두 비면 빈 줄을 하나 남긴다. */
export function removeNode(root, target) {
  const remove = (group) => {
    group.items = group.items.filter((item) => item !== target && !(item.items && remove(item)));
    return group.items.length === 0;
  };
  if (remove(root)) root.items = [blankRule()];
}

/* 조건 → 줄 */

function toRule(source, column, path) {
  const ops = opsOf(column);
  const text = (value) => (value === undefined || value === null ? "" : String(value));
  return {
    key: source.key,
    op: ops.includes(source.op) ? source.op : ops[0],
    value: text(source.value),
    to: text(source.to),
    values: [...(source.values ?? [])],
    includeChildren: source.includeChildren === true,
    path,
  };
}

/**
 * 열의 권한이 막아 바꿀 수 없는 처음 조건을 떼어 낸다. 핵심 로직이 맨 앞에 두고 언제나 다시 붙인다.
 * `count`는 뗀 항목의 수, `rest`는 사용자가 고치는 나머지다.
 */
export function splitFixed(condition, columns) {
  if (!condition) return { count: 0, rest: null };
  const locked = new Set(columns.filter((column) => column.locked?.filter).map(({ key }) => key));
  const fixed = (node) => (node.all ?? node.any)?.some(fixed) ?? locked.has(node.key);
  const items = condition.all ?? [condition];
  const rest = items.filter((item) => !fixed(item));
  if (rest.length === items.length) return { count: 0, rest: condition };
  return { count: items.length - rest.length, rest: rest.length > 1 ? { all: rest } : rest[0] ?? null };
}

/** 편집할 나무를 만든다. columns에 없는 열의 조건은 버리고 그 수를 알린다. 맨 위는 언제나 묶음이다. */
export function toTree(condition, columns) {
  let dropped = 0;
  const source = normalize(condition);
  const tree = source && tidy(parse(source, (rule, path) => {
    const column = columns.get(rule.key);
    if (column) return toRule(rule, column, path);
    dropped += 1;
    return null;
  }));
  const root = tree?.items ? tree : { join: "all", items: [tree ?? blankRule()] };
  return { root, dropped };
}

/** 위치에 있던 줄. 묶음의 위치이면 그 안의 첫 줄이다. */
export function ruleAt(root, path) {
  return rulesOf(root).find((rule) => rule.path && path.every((index, depth) => rule.path[depth] === index)) ?? null;
}

/* 줄 → 조건 */

/** 전각 숫자와 자릿수 쉼표를 받는다. 숫자가 아니면 null이다. */
export function parseNumber(text) {
  const plain = text.normalize("NFKC").trim();
  if (!/^[+-]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?(e[+-]?\d+)?$/i.test(plain) || !/^[^e]*\d/i.test(plain)) return null;
  const value = Number(plain.replaceAll(",", ""));
  return Number.isFinite(value) ? value : null;
}

function parseDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text) ? text : null;
}

function read(type, text) {
  if (type === "number") return parseNumber(text);
  if (type === "date") return parseDate(text);
  return text.trim() || null;
}

/** { rule } 또는 { error: { field, code } }. code는 문구 키 conditionError.* 의 뒷부분이다. */
export function readRule(rule, column) {
  const type = typeOf(column);
  const { key, op } = rule;
  if (!needsValue(op)) return { rule: { key, op } };
  if (op === "in") {
    if (rule.values.length === 0) return { error: { field: "values", code: "values" } };
    const values = [...rule.values];
    return { rule: { key, op, values, ...(type === "org" && rule.includeChildren && { includeChildren: true }) } };
  }
  const range = op === "between";
  const result = { key, op };
  for (const field of range ? ["value", "to"] : ["value"]) {
    const value = read(type, rule[field]);
    if (value === null) {
      if (type === "number" && rule[field].trim()) return { error: { field, code: "number" } };
      const missing = field === "to" ? "to" : range ? "from" : type === "date" ? "date" : "value";
      return { error: { field, code: missing } };
    }
    result[field] = value;
  }
  if (range && result.value > result.to) return { error: { field: "to", code: "order" } };
  return { rule: result };
}

/** 빈 줄은 건너뛴다. errors가 있으면 condition을 쓰지 않는다. */
export function toCondition(root, columns) {
  const errors = [];
  const tree = mapLeaves(root, (rule) => {
    if (isBlank(rule)) return null;
    const { rule: result = null, error } = readRule(rule, columns.get(rule.key));
    if (error) errors.push({ rule, ...error });
    return result;
  });
  return { condition: errors.length ? null : compose(tidy(tree)), errors };
}

/** 열을 바꾼다. 새 열에서도 쓸 수 있는 방식과 값은 남긴다. */
export function changeColumn(rule, column, previous) {
  const type = typeOf(column);
  const ops = opsOf(column);
  rule.key = column.key;
  if (!ops.includes(rule.op)) rule.op = ops[0];
  if (type === "number" || type === "date") {
    for (const field of ["value", "to"]) if (read(type, rule[field]) === null) rule[field] = "";
  }
  const sameSearch = previous && column.searchOptions && previous.searchOptions && typeOf(previous) === type;
  if (!sameSearch) {
    rule.values = rule.values.filter((value) => column.options?.some((option) => option.value === value));
  }
}
