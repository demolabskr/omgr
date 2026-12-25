// 클립보드의 글자를 셀로 나누고 넣을 자리를 정한다. DOM을 쓰지 않는다.

/** 표가 복사하면서 수식으로 읽히지 않게 붙인 작은따옴표 */
const GUARDED = /^'(?=\s*[=+\-@＝＋－＠])/;

/**
 * 탭과 줄바꿈으로 나눈 글자를 행과 열로 읽는다. 줄마다 칸의 수가 다를 수 있다.
 * 닫는 따옴표 뒤에 탭이나 줄바꿈이 없으면 따옴표도 글자로 본다.
 */
export function parseClip(text) {
  const body = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\n$/, "");
  const rows = [[]];
  let at = 0;
  for (;;) {
    let cell = null;
    if (body[at] === '"') {
      const quoted = /"((?:[^"]|"")*)"(?=[\t\n]|$)/y;
      quoted.lastIndex = at;
      const found = quoted.exec(body);
      if (found) {
        cell = found[1].replaceAll('""', '"');
        at = quoted.lastIndex;
      }
    }
    if (cell === null) {
      const plain = /[^\t\n]*/y;
      plain.lastIndex = at;
      [cell] = plain.exec(body);
      at = plain.lastIndex;
    }
    rows.at(-1).push(cell.replace(GUARDED, ""));
    if (at >= body.length) break;
    if (body[at] === "\n") rows.push([]);
    at += 1;
  }
  return rows;
}

/** 가장 긴 줄의 칸 수 */
export const widthOf = (rows) => rows.reduce((most, row) => Math.max(most, row.length), 0);

const sizeOf = ({ top, left, bottom, right }) => ({ rows: bottom - top + 1, columns: right - left + 1 });

/**
 * 복사한 `rows`×`columns`를 넣을 범위. 고른 범위가 그 배수면 되풀이해 채운다.
 * 떨어진 범위에 셀 하나보다 큰 것을 넣으려 하면 null이다.
 */
export function aimClip({ rows, columns }, areas) {
  if (rows === 1 && columns === 1) return areas;
  if (areas.length !== 1) return null;
  const [area] = areas;
  const size = sizeOf(area);
  const fits = size.rows % rows === 0 && size.columns % columns === 0;
  return [fits ? area : { top: area.top, left: area.left, bottom: area.top + rows - 1, right: area.left + columns - 1 }];
}

export const countOf = (areas) => areas.reduce((sum, area) => sum + sizeOf(area).rows * sizeOf(area).columns, 0);

/** 범위의 셀을 겹치지 않게 차례로 준다. `down`과 `across`는 그 범위의 처음부터 센 자리다. */
export function* cellsOf(areas) {
  const seen = areas.length > 1 ? new Set() : null;
  for (const { top, left, bottom, right } of areas) {
    for (let row = top; row <= bottom; row += 1) {
      for (let column = left; column <= right; column += 1) {
        const id = `${row}:${column}`;
        if (seen?.has(id)) continue;
        seen?.add(id);
        yield { row, column, down: row - top, across: column - left };
      }
    }
  }
}

/** 셀 `{ row, column }`을 겹치지 않는 직사각형들로 묶는다. 위아래로 같은 열이 이어지면 한 범위다. */
export function areasOf(cells) {
  const rows = new Map();
  for (const { row, column } of cells) {
    if (!rows.has(row)) rows.set(row, new Set());
    rows.get(row).add(column);
  }
  const areas = [];
  let open = [];
  let last = null;
  for (const row of [...rows.keys()].sort((one, other) => one - other)) {
    const runs = [];
    for (const column of [...rows.get(row)].sort((one, other) => one - other)) {
      const run = runs.at(-1);
      if (run?.right === column - 1) run.right = column;
      else runs.push({ left: column, right: column });
    }
    open = runs.map(({ left, right }) => {
      const above = last === row - 1 ? open.find((area) => area.left === left && area.right === right) : undefined;
      if (above) {
        above.bottom = row;
        return above;
      }
      const area = { top: row, left, bottom: row, right };
      areas.push(area);
      return area;
    });
    last = row;
  }
  return areas;
}
