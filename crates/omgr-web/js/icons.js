// 단추와 메뉴의 기본 아이콘. 색은 글자색을 따르고 이름은 언제나 단추가 갖는다.

const SVG = "http://www.w3.org/2000/svg";

/** 16×16 칸에 1.5px 선으로 그린 모양 */
const SHAPES = {
  refresh: "M13 8a5 5 0 1 1-1.5-3.6M13 2v3h-3",
  search: "M7 2.5a4.5 4.5 0 1 1 0 9a4.5 4.5 0 0 1 0-9M10.3 10.3L14 14",
  filter: "M2 3h12L9.5 8.5V13L6.5 11.5V8.5z",
  reset: "M4 4l8 8M12 4l-8 8",
  settings: "M2 4h6M11 4h3M2 8h2M7 8h7M2 12h7M12 12h2M9.5 2.5v3M5.5 6.5v3M10.5 10.5v3",
  bookmark: "M4 2.5h8v11L8 10.5L4 13.5z",
  download: "M8 2v8M4.5 7L8 10.5L11.5 7M2.5 13.5h11",
  upload: "M8 10.5v-8M4.5 5.5L8 2l3.5 3.5M2.5 13.5h11",
  print: "M4.5 6V2.5h7V6M4.5 11.5h-2V6h11v5.5h-2M4.5 9.5h7v4h-7z",
  copy: "M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3",
  split: "M2.5 2.5h11v11h-11zM8 2.5v11M2.5 8h11",
  compare: "M2.5 3h4v10h-4zM9.5 3h4v10h-4M4.5 6h.01M4.5 9h.01M11.5 6h.01M11.5 9h.01",
  maximize: "M6 2.5H2.5V6M10 2.5h3.5V6M6 13.5H2.5V10M10 13.5h3.5V10",
  restore: "M2.5 6H6V2.5M13.5 6H10V2.5M2.5 10H6v3.5M13.5 10H10v3.5",
  expandAll: "M4 3l4 3.5L12 3M4 8l4 3.5L12 8",
  collapseAll: "M4 6.5L8 3l4 3.5M4 11.5L8 8l4 3.5",
  folder: "M2.5 4v9h11V5.5H8L6.5 4z",
  folderOpen: "M2.5 12.5V4h4L8 5.5h4.5v2M2.5 12.5l2-5h10l-2 5z",
  file: "M4 2.5h5L12 5.5v8H4zM9 2.5v3h3",
  group: "M2.5 3h11M5 8h8.5M5 13h8.5M2.5 5.5v7.5",
  jobs: "M8 2.5a5.5 5.5 0 1 1 0 11a5.5 5.5 0 0 1 0-11M8 5v3.5l2.5 1.5",
  help: "M6 6a2 2 0 1 1 2.8 1.8C8.2 8.1 8 8.5 8 9.5M8 12v.5",
  more: "M3 8h.6M7.7 8h.6M12.4 8h.6",
  up: "M8 13V3M4 7l4-4l4 4",
  down: "M8 3v10M4 9l4 4l4-4",
  pin: "M5.5 2.5h5M6.5 2.5v4L4.5 9h7L9.5 6.5v-4M8 9v5",
  lock: "M4 7.5h8v6H4zM5.5 7.5V5a2.5 2.5 0 0 1 5 0v2.5",
  hide: "M2 8c2-3 4-4 6-4s4 1 6 4c-2 3-4 4-6 4s-4-1-6-4M3 13L13 3",
  show: "M2 8c2-3 4-4 6-4s4 1 6 4c-2 3-4 4-6 4s-4-1-6-4M8 6.5a1.5 1.5 0 1 1 0 3a1.5 1.5 0 0 1 0-3",
  width: "M2 3v10M14 3v10M4.5 8h7M6.5 6l-2 2l2 2M9.5 6l2 2l-2 2",
  open: "M7 3H3v10h10V9M9.5 2.5h4v4M13.5 2.5L8 8",
  link: "M6.5 9.5l3-3M7 5l2-2a2.5 2.5 0 0 1 4 4l-2 2M9 11l-2 2a2.5 2.5 0 0 1-4-4l2-2",
  check: "M3 8.5l3.5 3.5L13 4.5",
  next: "M6 3l5 5l-5 5",
  cards: "M2.5 2.5h11v4.5h-11zM2.5 9h11v4.5h-11zM5 4.75h3M5 11.25h3",
  back: "M10 3L5 8l5 5",
  panel: "M2.5 3h11v10h-11zM10 3v10",
  edit: "M3 13l.7-3L11 2.7l2.3 2.3L6 12.3zM9.5 4.2l2.3 2.3",
  save: "M2.5 2.5h8.5l2.5 2.5v8.5h-11zM5 2.5v3.5h5v-3.5M5 13.5v-4h6v4",
  add: "M8 3v10M3 8h10",
  trash: "M3 4.5h10M6 4.5v-2h4v2M4.5 4.5l.5 9h6l.5-9M7 7v4M9 7v4",
  undo: "M5.5 3L2.5 6l3 3M2.5 6h7a4 4 0 0 1 0 8h-3",
  redo: "M10.5 3l3 3l-3 3M13.5 6h-7a4 4 0 0 0 0 8h3",
  cut: "M4.5 9.5a2 2 0 1 1 0 4a2 2 0 0 1 0-4M11.5 9.5a2 2 0 1 1 0 4a2 2 0 0 1 0-4M5.5 9.8L11.5 2.5M10.5 9.8L4.5 2.5",
  paste: "M5.5 3.5h-2v10h9v-10h-2M5.5 2.5h5v2.5h-5z",
  clear: "M6 13L2.5 9.5L9 3l4.5 4.5L8 13zM5.5 6.5L10 11M8 13h5.5",
  duplicate: "M2.5 2.5h11v4h-11zM2.5 9.5h11v4h-11zM8 10v3M6.5 11.5h3",
  fill: "M3 2.5h10M8 5v8M5 10l3 3l3-3",
  table: "M2.5 3h11v10h-11zM2.5 6.5h11M2.5 9.8h11M6.5 3v10",
  close: "M4 4l8 8M12 4l-8 8",
  chart: "M2.5 2.5v11h11M5.5 11V7.5M8.5 11V4.5M11.5 11V8.5",
  chartColumn: "M2.5 13.5h11M4.5 13.5V8M8 13.5V3M11.5 13.5V6",
  chartBar: "M2.5 2.5v11M2.5 4.5H8M2.5 8H13M2.5 11.5h7",
  chartLine: "M2 11l4-5l3 3l5-6",
  chartArea: "M2 11l4-5l3 3l5-6v10.5H2z",
  chartCombo: "M2.5 13.5h11M4.5 13.5V10M8 13.5V8M11.5 13.5V9.5M2.5 7l4-3l3 1.5l4-3",
  chartScatter: "M2.5 2.5v11h11M6 10h.01M8 6.5h.01M10.5 8.5h.01M12 4.5h.01",
  chartHeatmap: "M2.5 2.5h11v11h-11zM2.5 6.2h11M2.5 9.8h11M6.2 2.5v11M9.8 2.5v11",
  chartPie: "M8 2.5a5.5 5.5 0 1 1 0 11a5.5 5.5 0 0 1 0-11M8 2.5V8l4 4",
  chartDonut: "M8 2.5a5.5 5.5 0 1 1 0 11a5.5 5.5 0 0 1 0-11M8 6a2 2 0 1 1 0 4a2 2 0 0 1 0-4M8 2.5V6",
  swap: "M2.5 6h10M10 3.5L12.5 6L10 8.5M13.5 11h-10M6 8.5L3.5 11L6 13.5",
};

export const ICONS = Object.freeze(Object.keys(SHAPES));

function draw(name) {
  const svg = document.createElementNS(SVG, "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 16 16", width: "16", height: "16", "aria-hidden": "true", focusable: "false" })) svg.setAttribute(key, value);
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", SHAPES[name]);
  svg.append(path);
  return svg;
}

/**
 * 아이콘 요소. 바꾼 아이콘(`custom`)을 먼저 찾고, 기본 이름이 아니면 그 글자를 그대로 보인다.
 * 글자는 텍스트로만 넣으므로 태그가 실행되지 않는다.
 */
const TURNING = new Set(["next", "back", "undo", "redo"]);

export function icon(name, custom = {}, failed = () => {}) {
  const place = document.createElement("span");
  place.className = "omgr-icon";
  place.setAttribute("aria-hidden", "true");
  // 앞뒤를 가리키는 그림은 RTL에서 뒤집는다.
  if (TURNING.has(name)) place.dataset.turn = "";
  let given = Object.hasOwn(custom, name) ? custom[name] : null;
  if (typeof given === "function") {
    try {
      given = given();
    } catch (error) {
      failed(error);
      given = null;
    }
  }
  if (given instanceof Node) place.append(given);
  else if (typeof given === "string") place.textContent = given;
  else if (Object.hasOwn(SHAPES, name)) place.append(draw(name));
  else place.textContent = name;
  return place;
}
