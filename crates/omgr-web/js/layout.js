// 화면 구성. 영역의 표시와 자리만 정하고 조작 방식, 테마와 밀도는 바꾸지 않는다.

export const AREA_NAMES = Object.freeze(["title", "search", "toolbar", "chips", "count", "pager", "status"]);
/** 위와 아래를 고를 수 있는 영역 */
export const PLACED = Object.freeze(["toolbar", "count", "pager"]);

const LIST = { title: true, search: true, toolbar: "top", chips: true, count: "top", pager: true, status: false };
const NONE = { title: false, search: false, toolbar: false, chips: false, count: false, pager: false, status: false };

/** `pager: "auto"`는 쪽이 둘 이상일 때만 보인다. `toolbar: "more"`는 더보기 하나에 담는다. */
export const LAYOUTS = Object.freeze({
  simple: { ...NONE, pager: "auto" },
  list: LIST,
  management: { ...LIST, count: "bottom", status: true },
  spreadsheet: { ...NONE, toolbar: "top", count: "bottom", pager: true, status: true },
  analytics: LIST,
  dashboard: { ...NONE, title: true, chips: true, count: "top", pager: "auto" },
  compact: { ...NONE, search: true, toolbar: "more", count: "bottom", pager: true, status: true },
  custom: NONE,
});

/** 구성이 정한 패널. `panel`을 적지 않았을 때 쓴다. */
export const LAYOUT_PANELS = Object.freeze({ management: ["detail", "columns"], analytics: ["columns"] });

/** 구성에 적은 영역을 덧씌운다. 구성에서 숨긴 영역을 `true`로 켜면 위에 둔다. */
export function resolveAreas({ preset, areas }) {
  const result = { ...LAYOUTS[preset] };
  for (const [name, value] of Object.entries(areas)) {
    result[name] = value === true && PLACED.includes(name) && name !== "pager" ? result[name] || "top" : value;
  }
  return result;
}
