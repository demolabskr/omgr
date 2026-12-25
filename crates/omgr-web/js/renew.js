// 옵션을 바꿔 표를 다시 세울 때 이어받을 것을 고른다.

const SOURCES = ["rows", "loadRows", "loadPage"];
/** 바꾼 옵션이 이기는 상태. 적지 않았으면 사용자가 바꾼 것을 남긴다. */
const LOOKS = ["density", "theme", "formats"];
const DECLARED = ["width", "flex", "hidden", "pin"];

/** 자료의 출처는 하나다. 새 출처를 주면 앞의 것을 뺀다. */
export function mergeOptions(given, patch) {
  const next = { ...given, ...patch };
  if (SOURCES.some((name) => patch[name] !== undefined && patch[name] !== null)) {
    for (const name of SOURCES) if (!Object.hasOwn(patch, name)) delete next[name];
  }
  return next;
}

const same = (one, other) => JSON.stringify(one ?? null) === JSON.stringify(other ?? null);

function without(nodes, gone) {
  return nodes.filter((node) => !gone.has(node)).map((node) => (typeof node === "string" ? node : { ...node, children: without(node.children, gone) }));
}

/** 사용자가 바꾼 배치에 앱이 새로 정한 열의 순서, 너비, 숨김과 고정을 얹는다. */
export function carryColumns(state, before, next) {
  const old = new Map(before.columns.map((column) => [column.key, column]));
  const changed = new Set(next.columns.filter((column) => old.has(column.key) && DECLARED.some((name) => !same(old.get(column.key)[name], column[name]))).map(({ key }) => key));
  const now = new Set(next.columns.map(({ key }) => key));
  const kept = before.columns.map(({ key }) => key).filter((key) => now.has(key));
  const moved = !same(kept, next.columns.map(({ key }) => key).filter((key) => old.has(key))) || !same(before.columnGroups, next.columnGroups);
  return {
    ...state,
    order: moved ? [] : without(state.order, changed),
    hidden: state.hidden.filter((key) => !changed.has(key)),
    widths: Object.fromEntries(Object.entries(state.widths).filter(([key]) => !changed.has(key))),
    ...(state.pins ? { pins: state.pins.filter(({ key }) => !changed.has(key)) } : {}),
  };
}

/** `readState()`의 상태를 새 옵션의 처음 상태로 바꾼다. */
export function carryState(state, before, next, patch) {
  const { layout, scroll, tree, group, ...query } = state;
  const has = (name) => Object.hasOwn(patch, name);
  const filters = new Set(next.filters.map(({ key }) => key));
  query.filters = Object.fromEntries(Object.entries(query.filters).filter(([key]) => filters.has(key)));
  if (has("pageSize") || !next.pageSizes.includes(query.pageSize)) Object.assign(query, { pageSize: next.pageSize, page: 1, cursors: [] });
  const place = { ...layout };
  for (const name of LOOKS) if (has(name)) delete place[name];
  if (has("theme") && !has("density")) delete place.density;
  if (has("pinnedRows")) delete place.pins;
  if (place.columns) place.columns = carryColumns(place.columns, before, next);
  return { initialState: query, initialLayout: place, initialRow: scroll?.row ?? 0, initialTree: next.tree || next.group ? tree ?? null : null, initialGroup: next.group && !has("group") ? group ?? null : null };
}

/** 새 옵션에서 쓸 수 없는 조건을 하나씩 뺀다. `works(state)`는 핵심 로직이 받는지 본다. */
export function settleState(state, works) {
  if (works(state)) return state;
  for (const part of [{ focus: null }, { condition: null, focus: null }, { sort: [] }, { condition: null, focus: null, sort: [] }]) {
    const next = { ...state, ...part, page: 1 };
    if (works(next)) return next;
  }
  return null;
}
