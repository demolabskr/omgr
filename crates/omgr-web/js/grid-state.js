// 표의 상태를 쓰는 곳에 맞게 옮긴다. 값만 다루고 표와 DOM을 모른다.
// 앱에 내주는 상태, 기기에 남기는 배치, 보기에 저장하는 상태는 담는 것이 서로 다르다. 그 차이를 여기에만 적는다.

import { restoreFormats, saveFormats } from "./format-rules.js";
import { densityAllowed, densityValid, THEMES } from "./themes.js";

const isObject = (value) => typeof value === "object" && value !== null;

/** 받은 쪽이 고쳐도 원래 것은 그대로인 사본. 함수는 그대로 옮긴다. */
export function copyOf(value) {
  if (Array.isArray(value)) return value.map(copyOf);
  if (!isObject(value) || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, copyOf(item)]));
}

/**
 * 앱에 내주는 배치. `viewable`은 볼 수 있는 열이고, 아직 모르거나 권한을 잃었으면 null이다. 그때는 열과 서식을 담지 않는다.
 * `columns`는 언제나 첫 영역의 것이다. 되돌릴 때도 첫 영역에 넣는다. 나머지 영역의 열은 `split`에 있다.
 */
export function layoutOf({ density, theme, viewable, columns, pins, formats, ownFormats, split = null, compare = null }) {
  const look = { density, theme };
  if (viewable === null) return look;
  return {
    ...look, columns, pins,
    // 고치지 않은 서식은 담지 않아 개발자가 나중에 더한 규칙이 나타나게 한다.
    ...(formats === ownFormats ? {} : { formats: saveFormats(formats, viewable, ownFormats) }),
    ...(split ? { split } : {}), ...(compare ? { compare } : {}),
  };
}

/** 기기에 남길 배치. 어떤 행을 보았는지는 남기지 않는다. */
export function forDevice({ pins, compare, ...layout }) {
  const { keys: _keys, base: _base, open: _open, ...look } = compare ?? {};
  return { ...layout, ...(pins ? { pins: { collapsed: pins.collapsed } } : {}), ...(compare ? { compare: look } : {}) };
}

/** 보기에 저장하고 견줄 상태. 상위 표가 정한 조건은 사용자의 것이 아니므로 뺀다. */
export function forView({ cursors: _, ...state }, { parent = null, chart = null } = {}) {
  const more = chart ? { chart } : {};
  if (!parent) return { ...state, ...more };
  const { [parent.column]: __, ...filters } = state.filters;
  return { ...state, filters, ...more };
}

/** 옵션의 처음 값. 앱에 내주는 상태와 모양이 같다. 쓰지 않는 기능의 값은 주지 않는다. */
export function initialOf(options, { columns, split = null, compare = null, ...features }) {
  const { defaultFilters, defaultCondition, defaultSort, pageSize, pageSizes, density, pinnedRows } = options;
  return {
    ...features,
    search: "", filters: defaultFilters, condition: defaultCondition, sort: defaultSort, pageSize, pageSizes,
    layout: { density, columns, pins: { ...pinnedRows, collapsed: false }, ...(split ? { split } : {}), ...(compare ? { compare } : {}) },
  };
}

/** 볼 수 있는 열의 서식. 받은 쪽이 고쳐도 표의 서식은 그대로다. */
export const formatsFor = (formats, viewable) => copyOf(viewable ? formats.filter(({ column }) => viewable.includes(column)) : formats);

const keysOf = (list) => (Array.isArray(list) ? [...new Set(list)].filter((key) => typeof key === "string" && key !== "") : []);

/**
 * 남긴 배치에서 지금 쓸 값을 고른다. 낡았거나 깨진 항목만 옵션의 값으로 둔다.
 * `given`은 앱이 준 상태다. 기기에 남긴 것은 사용자에게 연 선택지만 되살린다. `columns`와 `split`은 되살릴 것이 없으면 null이다.
 */
export function chooseLayout({ columns, density, theme, formats, pins, split, compare }, options, { given = false } = {}) {
  const { settings, pinnedRows } = options;
  const { top = pinnedRows.top, bottom = pinnedRows.bottom, collapsed = false } = pins ?? {};
  const above = keysOf(top);
  const dense = given ? densityValid(density) : densityAllowed(density, settings, options.density);
  return {
    pins: { top: above, bottom: keysOf(bottom).filter((key) => !above.includes(key)), collapsed: collapsed === true },
    columns: columns && (given || settings?.columns) ? columns : null,
    split: (options.split && (given || options.split.user) ? split : null) ?? null,
    compare,
    density: dense ? density : options.density,
    theme: (given ? THEMES : settings?.theme ?? []).includes(theme) ? theme : options.theme,
    formats: Array.isArray(formats) && (given || settings?.formats) ? restoreFormats(formats, options.formats, options.columns) : options.formats,
  };
}
