// 선택한 셀을 클립보드 형식으로 바꾼다. 셀은 { text, numeric }이고 text는 화면에 보인 값이다.

/** 한 번에 복사하는 셀 수. 더 많으면 파일로 받는 편이 낫다. */
export const COPY_LIMIT = 100_000;

// 표 계산 프로그램은 앞 공백과 전각 기호도 수식의 시작으로 읽는다.
const FORMULA_START = /^\s*[=+\-@＝＋－＠]/;
const SIGNED_NUMBER = /^\s*[+-]/;

/** 수식으로 실행될 수 있는 문자열 앞에 작은따옴표를 붙인다. 부호가 붙은 숫자 값은 그대로 둔다. */
export function neutralize({ text, numeric }) {
  if (!FORMULA_START.test(text)) return text;
  if (numeric && SIGNED_NUMBER.test(text)) return text;
  return `'${text}`;
}

function quote(text) {
  return /[\t\r\n"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toTsv(rows) {
  const text = rows.map((row) => row.map((cell) => quote(neutralize(cell))).join("\t")).join("\n");
  // 붙여 넣는 쪽은 끝의 줄바꿈 하나를 버린다. 마지막 줄이 비었으면 하나를 더 적어 빈칸도 한 행으로 남긴다.
  return rows.length > 1 && text.endsWith("\n") ? `${text}\n` : text;
}

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

function escapeHtml(text) {
  return text.replace(/[&<>"]/g, (character) => ENTITIES[character]).replace(/\r\n|\r|\n/g, "<br>");
}

/** `mark`는 이 표에서 복사했음을 알아보는 표시다. 자료는 담지 않는다. */
export function toHtml(rows, mark = null) {
  const body = rows.map((row) => {
    const cells = row.map((cell) => {
      // 엑셀이 0002를 2로 바꾸지 않도록 문자열 셀을 텍스트 서식으로 표시한다.
      const style = cell.numeric ? "" : ` style="mso-number-format:'\\@'"`;
      return `<td${style}>${escapeHtml(neutralize(cell))}</td>`;
    });
    return `<tr>${cells.join("")}</tr>`;
  });
  return `<table${mark === null ? "" : ` data-omgr-copy="${escapeHtml(mark)}"`}><tbody>${body.join("")}</tbody></table>`;
}

/** 붙여 넣는 HTML에 있는 표시. 없으면 null이다. */
export const copyMark = (html) => /<table[^>]*\sdata-omgr-copy="([\w-]+)"/.exec(html)?.[1] ?? null;

/** 노드 안에서 실제로 선택된 부분만 남긴 범위 */
function clip(range, node) {
  const inner = node.ownerDocument.createRange();
  inner.selectNodeContents(node);
  if (range.compareBoundaryPoints(Range.START_TO_START, inner) > 0) {
    inner.setStart(range.startContainer, range.startOffset);
  }
  if (range.compareBoundaryPoints(Range.END_TO_END, inner) < 0) {
    inner.setEnd(range.endContainer, range.endOffset);
  }
  return inner;
}

function cellSelected(range, cell) {
  if (!range.intersectsNode(cell)) return false;
  // 세 번 눌러 고르면 범위의 끝이 다음 셀 맨 앞에 놓인다. 글자가 없으면 고른 셀로 세지 않는다.
  if (cell.textContent !== "") return clip(range, cell).toString() !== "";
  return !cell.contains(range.startContainer) && !cell.contains(range.endContainer);
}

/**
 * 표와 겹치는 선택을 읽는다. 겹치지 않으면 null.
 * `outside`는 표 바깥 글자까지 함께 골랐는지, `rows`는 열 위치를 맞춘 셀 요소다.
 * 앞쪽 열을 고르지 않은 행은 그 자리를 null로 채운다.
 */
export function readSelection(selection, table) {
  if (!selection || selection.isCollapsed) return null;
  const ranges = [];
  for (let index = 0; index < selection.rangeCount; index += 1) {
    const range = selection.getRangeAt(index);
    if (range.intersectsNode(table)) ranges.push(range);
  }
  const lines = [];
  for (const row of table.rows) {
    if (row.matches(".omgr-placeholder, .omgr-space tr") || !ranges.some((range) => range.intersectsNode(row))) continue;
    // 그리지 않은 열의 빈 칸도 자리를 맞춘다.
    const cells = [...row.cells].filter((cell) => !cell.classList.contains("omgr-check"))
      .flatMap((cell) => (cell.classList.contains("omgr-gap") ? Array(cell.colSpan).fill(null) : [cell]));
    const picked = cells.map((cell) => (cell && ranges.some((range) => cellSelected(range, cell)) ? cell : null));
    const last = picked.findLastIndex(Boolean);
    if (last >= 0) lines.push(picked.slice(0, last + 1));
  }
  if (lines.length === 0) return null;
  const left = Math.min(...lines.map((line) => line.findIndex(Boolean)));
  const rows = lines.map((line) => line.slice(left));
  const outside = ranges.some(
    (range) => range.toString().trim().length > clip(range, table).toString().trim().length,
  );
  return { rows, outside, count: rows.flat().filter(Boolean).length };
}
