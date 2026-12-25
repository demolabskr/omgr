// 인쇄의 치수 계산. DOM을 쓰지 않는다. 용지는 mm, 화면의 길이는 px(1인치 96px)다.

/** B4와 B5는 국내 프린터가 쓰는 JIS 크기다. */
export const PAPERS = {
  A3: [297, 420], A4: [210, 297], A5: [148, 210], B4: [257, 364], B5: [182, 257], Letter: [215.9, 279.4], Legal: [215.9, 355.6],
};
export const MARGINS = { normal: 12, narrow: 6, wide: 20 };
/** 배율의 한계(%). 이보다 작으면 읽을 수 없다. */
export const SCALES = [10, 400];
/** 이보다 줄면 글자가 작다고 알린다. */
export const SMALL = 0.6;
/** 고정한 열이 용지 너비의 이만큼을 넘으면 나눈 쪽마다 되풀이하지 않는다. */
const REPEAT_SHARE = 0.5;
const PX = 96 / 25.4;

/** 방향까지 적용한 용지의 크기(mm) */
export function paperSize({ paper, orientation }) {
  const [one, other] = typeof paper === "string" ? PAPERS[paper] : [paper.width, paper.height];
  const [short, long] = [Math.min(one, other), Math.max(one, other)];
  // 크기를 직접 정한 용지는 준 대로가 세로다.
  const upright = typeof paper === "string" ? [short, long] : [one, other];
  return orientation === "landscape" ? [upright[1], upright[0]] : upright;
}

/** 여백을 뺀 자리(px) */
export function areaOf(setup) {
  const [width, height] = paperSize(setup);
  const { top, right, bottom, left } = setup.margins;
  return { width: (width - left - right) * PX, height: (height - top - bottom) * PX };
}

/** `@page` 규칙. `own`이면 여백까지 직접 그린 쪽이므로 브라우저의 여백을 없앤다. */
export function pageRule(setup, own = false) {
  const [width, height] = paperSize(setup);
  if (own) return `@page { size: ${width}mm ${height}mm; margin: 0; }`;
  const { top, right, bottom, left } = setup.margins;
  return `@page { size: ${width}mm ${height}mm; margin: ${top}mm ${right}mm ${bottom}mm ${left}mm; }`;
}

/**
 * 한 쪽의 너비에 넣을 열끼리 묶는다. 앞의 `pinned`개는 묶음마다 되풀이한다.
 * 묶음은 열의 순번 목록이다. 열은 반으로 자르지 않는다.
 */
export function bandsOf(widths, pinned, space) {
  const all = widths.map((_, at) => at);
  const sum = (list) => list.reduce((total, at) => total + widths[at], 0);
  if (sum(all) <= space + 0.5) return [all];
  const head = sum(all.slice(0, pinned)) <= space * REPEAT_SHARE ? all.slice(0, pinned) : [];
  const bands = [];
  let band = [...head];
  for (const at of all.slice(head.length)) {
    if (band.length > head.length && sum(band) + widths[at] > space + 0.5) {
      bands.push(band);
      band = [...head];
    }
    band.push(at);
  }
  return [...bands, band];
}

/**
 * 행의 높이로 쪽을 나눈다. `pages`는 쪽마다 놓을 조각 `{ row, top, height, cut }`의 목록이고 `cut`은 이어지는 행의 조각이다.
 * `lead`는 첫 쪽에만 있는 제목, `head`는 쪽마다 되풀이하는 머리글의 높이다. `tail`은 쪽마다, `end`는 마지막 쪽에만 아래에 두는 줄의 높이다.
 * 한 쪽보다 긴 행만 이어서 놓는다. `line`(한 줄의 높이와 셀의 위아래 여백)을 주면 줄의 가운데를 자르지 않는다.
 * `keep`의 행은 다음 행과 떨어지지 않게 한다. `used`는 첫 쪽에서 앞의 표가 쓴 높이다. 첫 행이 들어가지 않으면 `fresh`가 참이고 새 쪽에서 시작한다.
 * `left`는 마지막 쪽에 남은 높이다.
 */
export function sheetsOf({ rows, head, lead = 0, tail = 0, end = 0, used = 0, space, breaks = null, keep = null, line = null }) {
  const body = Math.max(space - head - tail, 1);
  const { size = 0, pad = 0 } = line ?? {};
  // 묶음의 제목만 쪽 끝에 남지 않게 다음 행까지의 높이를 본다.
  const needs = [...rows];
  for (let row = rows.length - 2; row >= 0; row -= 1) {
    if (keep?.has(row) && rows[row] + needs[row + 1] <= body) needs[row] += needs[row + 1];
  }
  const fresh = used > 0 && body - lead - used < (needs[0] ?? 0) + (rows.length <= 1 ? end : 0);
  const pages = [[]];
  let room = Math.max(body - lead - (fresh ? 0 : used), 1);
  const turn = () => {
    pages.push([]);
    room = body;
  };
  rows.forEach((height, row) => {
    if (pages.at(-1).length > 0 && (breaks?.has(row) || needs[row] > room + 0.5)) turn();
    // 제목 아래에는 안 들어가도 새 쪽에는 온전히 들어가면 자르지 않는다.
    if (pages.length === 1 && pages[0].length === 0 && height > room + 0.5 && height <= body + 0.5) turn();
    let top = 0;
    let left = height - pad;
    while (left + pad > room + 0.5) {
      const whole = size > 0 ? Math.floor((room - pad) / size) * size : 0;
      const take = whole > 0 ? whole : Math.max(room - pad, 1);
      pages.at(-1).push({ row, top, height: take, cut: true });
      top += take;
      left -= take;
      turn();
    }
    pages.at(-1).push({ row, top, height: left, cut: top > 0 });
    room -= left + pad;
  });
  if (end > room + 0.5 && rows.length > 0) {
    const last = pages.at(-1);
    // 합계만 있는 쪽이 생기지 않게 마지막 행을 함께 넘긴다.
    const moved = last.length > 1 && !last.at(-1).cut && rows[last.at(-1).row] + end <= body ? last.pop() : null;
    turn();
    if (moved) {
      pages.at(-1).push(moved);
      room -= rows[moved.row];
    }
  }
  return { pages, fresh, left: Math.max(room - end, 0) };
}

/** 쪽마다의 첫 행 */
export function paginate(plan) {
  return sheetsOf(plan).pages.map(([first]) => first?.row ?? 0);
}

/** 용지 끝에서 띄울 거리와 본문과의 간격(px). 프린터는 용지의 끝까지 찍지 못한다. */
const EDGE = 5 * PX;
const GAP = 1.5 * PX;

/** 머리글이나 바닥글의 높이가 여백에 들어가지 않으면 본문에서 덜어 낼 높이 */
export function bandRoom(height, margin) {
  return height > 0 ? Math.max(EDGE + height + GAP - margin * PX, 0) : 0;
}

export const BAND_GAP = GAP;
export const toPx = (size) => size * PX;

/** 견본에서 잰 높이를 행의 수만큼 늘린다. 견본이 전부면 그대로다. */
export function stretch(heights, count) {
  if (heights.length >= count || heights.length === 0) return heights;
  const usual = heights.reduce((sum, height) => sum + height, 0) / heights.length;
  return [...heights, ...Array.from({ length: count - heights.length }, () => usual)];
}

/** 고른 열에 맞춘 머리글. 묶은 제목은 남은 열의 수만큼 넓이를 줄인다. */
export function headOf(header, visible, keys) {
  return header.map((cells) => cells.map((cell) => ({
    ...cell, colspan: visible.slice(cell.start, cell.start + cell.colspan).filter((key) => keys.includes(key)).length,
  })).filter(({ colspan }) => colspan > 0));
}
