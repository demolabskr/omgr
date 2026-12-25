// 인쇄하거나 파일에 담을 행을 화면처럼 묶는다. 담을 행만으로 다시 묶어 소계가 담은 행과 늘 맞는다.

import { groupText, measureText } from "./group-text.js";
import { LocalSource } from "./sources.js";

/**
 * 줄의 목록을 돌려준다. 묶지 않은 표면 행마다 `{ kind: "row", row }`다.
 * 묶음의 제목과 소계는 `{ kind, level, name, title, count, values, texts }`이고 뒤의 둘은 열마다의 값과 글자다.
 * `blank(row, column)`이 참인 셀이 하나라도 있는 열은 소계를 비운다. `folded`면 화면에서 접은 묶음은 접힌 채로 둔다.
 */
export async function outline(view, rows, { signal, blank = () => false, folded = false }) {
  const { access, group, options, t } = view;
  if (!group?.active) return rows.map((row) => ({ kind: "row", row }));
  const query = { search: "", filters: {}, condition: null, sort: view.snapshot.query.sort };
  const { match, sort } = group.tree;
  // 비울 셀의 값으로 묶으면 제목에 그 값이 드러난다.
  const hidden = (row) => group.by.filter(({ key }) => blank(row, key) && row[key] !== null).map(({ key }) => [key, null]);
  const shown = rows.map((row) => {
    const cells = hidden(row);
    return cells.length > 0 ? { ...row, ...Object.fromEntries(cells) } : row;
  });
  const source = new LocalSource({ columns: options.columns, filters: [], rows: shown, rowKey: options.rowKey, tree: null }, view.wasm.LocalTable, undefined, (error) => view.handlerFailed(error));
  const open = folded ? view.tree.state : { depth: null, except: [] };
  let answer;
  try {
    answer = await source.loadPage({ ...query, page: 1, pageSize: rows.length * (group.by.length + 1) + 1, tree: { match, sort, page: "rows", open, ...group.request(query) } }, { signal });
  } finally {
    source.dispose?.();
  }
  if (!answer) return [];
  const { rowKey } = options;
  const measured = options.columns.filter(({ key, rollup }) => rollup && !access.masked(null, key) && !rows.some((row) => blank(row, key) || access.masked(row[rowKey], key)));
  const lines = [];
  /** 아직 끝나지 않은 묶음 */
  const opened = [];
  const close = (depth) => {
    while (opened.length > depth) {
      const heading = opened.pop();
      if (group.below && heading.open && Object.keys(heading.texts).length > 0) lines.push({ ...heading, kind: "subtotal", name: t("groupTotalOf", { name: heading.name }) });
    }
  };
  answer.rows.forEach((row, at) => {
    const node = answer.nodes[at];
    close(node.depth);
    if (!node.group) {
      lines.push({ kind: "row", row, level: node.depth });
      return;
    }
    const by = group.by[node.group.level];
    const values = {};
    const texts = {};
    for (const column of measured) {
      if (!Object.hasOwn(node.rollup ?? {}, column.key)) continue;
      const { kind } = column.rollup;
      const value = group.valueOf(column, node);
      const text = measureText(column, kind, value, view);
      if (text === null) continue;
      values[column.key] = value;
      // 합계가 아닌 값을 합계로 읽지 않게 이름을 붙인다.
      texts[column.key] = kind === "sum" ? text : `${t(`groupKind.${typeof kind === "function" ? "custom" : kind}`)} ${text}`;
    }
    const heading = {
      kind: "heading", key: node.group.key, level: node.group.level, title: view.columnsByKey.get(by.key)?.title ?? "", name: groupText(by, node.group.token, view),
      count: node.leaves ?? node.children, open: node.open === true, values, texts,
    };
    const top = group.subtotal === "top" || group.subtotal === "both" || (group.subtotal !== "none" && !heading.open);
    lines.push(top ? heading : { ...heading, values: {}, texts: {} });
    opened.push(heading);
  });
  close(0);
  return lines;
}

/** 묶음 제목 줄의 글자 */
export const headingText = ({ title, name, count }, t) => `${title} ${name} (${t("groupCount", { count })})`;
