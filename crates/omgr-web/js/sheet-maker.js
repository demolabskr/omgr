// 표의 행을 파일의 시트로 바꾼다. 가린 값은 이미 가려져 있고 여기서 다시 풀지 않는다.

import { cellText, linkOf } from "./cell-kinds.js";
import { OmgrError } from "./core.js";
import { groupText, wireBy, wireCalendar } from "./group-text.js";
import { readCalendar } from "./options-group.js";
import { headingText, outline } from "./outline.js";
import { headOf } from "./print-model.js";
import { LocalSource, plain } from "./sources.js";
import { unitOf } from "./totals.js";
import { levelsFor } from "./tree-layer.js";
import { factsOf, textOf, whole } from "./watermark.js";

/** 파일에 쓸 값. 배정밀도로 담을 수 없는 정수는 글자로, 없는 값은 엔진이 정한 빈 객체로 적는다. */
export const exact = (value) => {
  if (value === undefined) return {};
  if (Array.isArray(value)) return value.map(exact);
  return typeof value === "bigint" && !Number.isSafeInteger(Number(value)) ? String(value) : plain(value);
};

/** 다른 표에서 시트를 가져올 때 쓰는 이름. 앱의 메서드와 섞이지 않게 한다. */
export const SHEET = Symbol("omgr sheet");

/** 열 너비를 정하지 않았을 때 넓이를 가늠할 행의 수 */
const SAMPLE = 200;
/** 글자 수로 센 가장 좁은 너비와 가장 넓은 너비 */
const WIDTHS = [8, 60];
/** 엑셀 기본 글꼴에서 한 글자의 너비(px) */
const LETTER = 7;
/** 셀에 넣는 그림의 높이(px)와 행의 높이(pt) */
const IMAGE = 192;
const IMAGE_ROW = 48;
/** 함께 받는 그림의 수와 파일 하나에 넣는 수 */
const TOGETHER = 6;
const IMAGES = 1000;
/** 파일에 까는 워터마크의 크기(px). A4 한 쪽을 덮는다. */
const MARK = [760, 1040];
const TOTALS = ["sum", "avg", "min", "max", "count"];
const HEADER = { bold: true, background: "#eef1f5", border: "thin #ccd2da" };
const BODY = { border: "thin #ccd2da" };

/** 화면의 표시 형식을 엑셀의 형식으로 옮긴다. 옮길 수 없으면 null이고 일반 형식을 쓴다. */
function excelFormat({ format }, { region, locale }) {
  if (!format || typeof format !== "object" || format.kind !== "number") return null;
  const { style = "decimal", currency = region.currency, maximumFractionDigits: most, minimumFractionDigits: least = 0, useGrouping = true } = format;
  if (style === "unit" || (style === "currency" && !/^[A-Z]{3}$/.test(currency ?? ""))) return null;
  const usual = style === "currency" && !["KRW", "JPY"].includes(currency) ? 2 : 0;
  const digits = most ?? Math.max(least, usual);
  const decimals = digits > 0 ? `.${"0".repeat(least)}${"#".repeat(Math.max(digits - least, 0))}` : "";
  const whole = useGrouping === false ? "0" : "#,##0";
  if (style === "percent") return `0${decimals}%`;
  return style === "currency" ? `"${symbolOf(currency, locale)}"${whole}${decimals}` : `${whole}${decimals}`;
}

const symbolOf = (currency, locale) =>
  new Intl.NumberFormat(locale, { style: "currency", currency }).formatToParts(0).find(({ type }) => type === "currency").value.replaceAll('"', "");

/** 한글은 두 칸을 차지한다. */
const cells = (text) => [...text].reduce((sum, letter) => sum + (letter.codePointAt(0) > 0x2e7f ? 2 : 1), 0);

/** 열의 합계 행에 넣을 것. 집계나 소계를 정한 숫자 열만 있고 없으면 null이다. */
function kindOf({ key, type, rollup, import: rule }, { options }) {
  if (type !== "number" || rule?.rule.identifier) return null;
  const kind = options.aggregates?.columns[key]?.[0] ?? rollup?.kind;
  return TOTALS.includes(kind) ? kind : null;
}

/** 합계 행을 넣을 수 있는 열이 있는지 */
export const hasTotals = (view) => view.options.columns.some((column) => kindOf(column, view));

/** 가린 값이 있거나 통화가 섞인 열은 더하지 않는다. 남은 합으로 가린 값을 짐작하거나 뜻 없는 수가 된다. */
function totalOf(column, rows, view) {
  const kind = kindOf(column, view);
  if (!kind) return null;
  const { access, options } = view;
  const { currencyKey = null } = options.aggregates ?? {};
  const units = new Set();
  for (const row of rows) {
    if (access.masked(row[options.rowKey], column.key)) return null;
    if (row[column.key] !== null && row[column.key] !== undefined) units.add(unitOf(column, row, { currencyKey }, options.region));
  }
  return units.size > 1 ? null : kind;
}

/** 여러 단의 제목. 화면과 같은 순서로 담았을 때만 있다. */
function headsOf(view, keys) {
  const { columns: { snapshot: { header }, visible }, columnsByKey, groupsByKey } = view;
  const places = keys.map((key) => visible.indexOf(key));
  if (header.length < 2 || !places.every((place, at) => place >= 0 && (at === 0 || place > places[at - 1]))) return [];
  return headOf(header, visible, keys).flatMap((row, at) => row.map(({ colspan, key, kind, rowspan, start }) => ({
    title: kind === "group" ? groupsByKey.get(key).title : columnsByKey.get(key).title,
    row: at, rows: rowspan, column: visible.slice(0, start).filter((name) => keys.includes(name)).length, columns: colspan,
  })));
}

/** 나누는 기준의 이름 */
export function sectionTitle({ key, unit, label }, { columnsByKey, t }) {
  const title = key ? columnsByKey.get(key)?.title ?? key : label;
  return unit ? `${title} (${t(`groupUnit.${unit}`)})` : title;
}

/** 값, 날짜 단위나 함수로 행을 나눈다. 묶은 표와 같은 규칙을 써서 이름과 순서가 화면의 묶음과 같다. */
async function partition(view, rows, by, signal) {
  const { options, t } = view;
  if (by.of) {
    const parts = new Map();
    for (const row of rows) {
      const name = String(by.of({ key: row[options.rowKey], row }) ?? "") || t("groupEmpty");
      if (!parts.has(name)) parts.set(name, []);
      parts.get(name).push(row);
    }
    return [...parts].map(([name, list]) => ({ name, rows: list }));
  }
  const calendar = wireCalendar(options.group?.calendar ?? readCalendar({}, "exporting"), options.region);
  const source = new LocalSource({ columns: options.columns, filters: [], rows, rowKey: options.rowKey, tree: null }, view.wasm.LocalTable, undefined, (error) => view.handlerFailed(error));
  try {
    const answer = await source.loadPage({
      search: "", filters: {}, condition: null, sort: [], page: 1, pageSize: rows.length * 2 + 1,
      tree: { match: "path", sort: "siblings", page: "rows", open: { depth: null, except: [] }, group: { by: [wireBy(by)], calendar }, measures: [] },
    }, { signal });
    const parts = [];
    answer.rows.forEach((row, at) => {
      const { group } = answer.nodes[at];
      if (group) parts.push({ name: groupText(by, group.token, view), rows: [] });
      else parts.at(-1).rows.push(row);
    });
    return parts;
  } finally {
    source.dispose?.();
  }
}

/** 주소의 그림을 작은 PNG로 바꾼다. 받지 못했거나 다른 곳의 그림이라 읽을 수 없으면 null이다. */
async function pngOf(address, height) {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = whole(address);
  try {
    await image.decode();
    const scale = height && image.naturalHeight > height ? height / image.naturalHeight : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(Math.round((image.naturalWidth || height) * scale), 1);
    canvas.height = Math.max(Math.round((image.naturalHeight || height) * scale), 1);
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

/** 셀마다의 그림. 같은 주소는 한 번만 받는다. */
async function picturesOf(view, rows, chosen) {
  const { exporting: { images }, rowKey } = view.options;
  const wanted = new Map();
  for (const { key } of chosen.filter(({ key }) => images[key])) {
    for (const row of rows) {
      // 가린 셀의 그림은 부르지도 않는다.
      if (view.access.masked(row[rowKey], key) || wanted.size >= IMAGES) continue;
      let address = null;
      try {
        address = images[key]({ key: row[rowKey], row, value: row[key] });
      } catch (error) {
        view.handlerFailed(error);
      }
      if (typeof address === "string" && address !== "") wanted.set(`${key}\n${row[rowKey]}`, address);
    }
  }
  const found = new Map();
  const left = [...new Set(wanted.values())];
  await Promise.all(Array.from({ length: TOGETHER }, async () => {
    for (let address = left.pop(); address !== undefined; address = left.pop()) found.set(address, await pngOf(address, IMAGE));
  }));
  return (key, row) => found.get(wanted.get(`${key}\n${row[rowKey]}`)) ?? null;
}

/**
 * 행 배열을 시트 하나로 바꾼다. `grouped`면 화면처럼 묶어 제목과 소계를 넣고 `by`면 그 기준으로 나눈 구간을 함께 준다.
 * `{ sheet, sections, rowHeight }`를 돌려준다.
 */
export async function sheetOf(view, { name, rows, keys, values, format = "xlsx", keep = {}, totals = false, grouped = false, by = null, signal }) {
  const { access, columnsByKey, cellContext, group, options, t } = view;
  const { rowKey } = options;
  const chosen = keys.map((key) => columnsByKey.get(key));
  const shown = values === "display";
  const wide = format === "xlsx";
  // JSON에는 계산한 행을 섞지 않으므로 묶지 않는다.
  const folding = grouped && Boolean(group?.active) && format !== "json";
  const parts = by ? await partition(view, rows, by, signal) : [{ name: "", rows }];
  const lines = [];
  const sections = [];
  for (const part of parts) {
    const made = folding ? await outline(view, part.rows, { signal }) : part.rows.map((row) => ({ kind: "row", row }));
    sections.push({ name: part.name, rows: made.length });
    // 행이 아주 많으면 펼쳐 넘길 수 없다.
    for (const line of made) lines.push(line);
  }
  const levels = folding ? lines.map(({ kind, level = 0 }) => (kind === "subtotal" ? level + 1 : level)) : by ? null : levelsFor(view, rows);

  const linked = wide && keep.links === true ? chosen.filter(({ cell }) => cell?.kind === "link") : [];
  const pictured = wide && options.exporting?.images && keep.images !== false ? chosen.filter(({ key }) => options.exporting.images[key]) : [];
  const picture = pictured.length > 0 ? await picturesOf(view, rows, chosen) : null;
  const blankOf = (row, column) => column.blank || access.masked(row[rowKey], column.key);
  const dressed = shown && view.tree ? view.tree.dressed(rows) : (row) => row;
  const pick = (base, row, seen) => {
    const column = view.columnOf(row[rowKey], base.key, row);
    return shown ? cellText(column, seen[column.key], seen, cellContext) : exact(column.blank ? null : row[column.key]);
  };
  /** 열 뒤에 붙이는 링크의 주소와 그림. 엔진이 이 자리를 셀의 값으로 쓰지 않는다. */
  const extra = (row) => [
    ...linked.map(({ key }) => {
      const column = view.columnOf(row[rowKey], key, row);
      return blankOf(row, column) ? null : linkOf(column, { key: row[rowKey], row, value: row[key] }, cellContext);
    }),
    ...pictured.map(({ key }) => picture(key, row)),
  ];
  // 묶음의 이름은 소계가 없는 첫 열에 적는다.
  const titled = folding ? Math.max(chosen.findIndex(({ rollup }) => !rollup), 0) : -1;
  const table = lines.map(({ kind, row, ...heading }) => {
    if (kind === "row") {
      const seen = dressed(row);
      return [...chosen.map((column) => pick(column, row, seen)), ...extra(row)];
    }
    const title = kind === "heading" ? headingText(heading, t) : heading.name;
    return chosen.map(({ key }, at) => {
      const value = shown ? heading.texts[key] : exact(heading.values[key]);
      if (at !== titled) return value ?? {};
      return heading.texts[key] === undefined ? title : `${title} ${heading.texts[key]}`;
    });
  });
  const columns = chosen.map((column, at) => {
    const { key, title, type, align } = column;
    const sample = table.slice(0, SAMPLE).map((row) => (typeof row[at] === "object" ? "" : String(row[at])));
    const timed = type === "date" && sample.some((text) => text.includes("T"));
    const look = shown ? null : excelFormat(column, cellContext);
    const link = linked.indexOf(column);
    const image = pictured.indexOf(column);
    // 글자로 바꾼 값은 더할 수 없다.
    const total = totals && !shown ? totalOf(column, rows, view) : null;
    return {
      key, title, align,
      type: shown || !["number", "date"].includes(type) ? "text" : timed ? "datetime" : type,
      ...(column.import?.rule.identifier === true ? { identifier: true } : {}),
      width: Math.min(Math.max(cells(title), WIDTHS[0], ...sample.map(cells)) + 2, WIDTHS[1]) * LETTER,
      ...(look ? { format: look } : {}),
      ...(total ? { total } : {}),
      ...(link >= 0 ? { link: chosen.length + link } : {}),
      ...(image >= 0 ? { image: chosen.length + linked.length + image } : {}),
      ...((levels && !folding && key === view.tree.column) || at === titled ? { indent: true } : {}),
      headerStyle: HEADER, ...(keep.borders === true ? { style: BODY } : {}),
    };
  });
  const sheet = {
    name, columns, rows: table, ...(levels ? { levels } : {}),
    ...(wide ? { heads: headsOf(view, keys) } : {}),
    ...(folding ? { marks: lines.map(({ kind }) => (({ row: 0, subtotal: 3 })[kind] ?? 1)) } : {}),
    ...(columns.some(({ total }) => total) ? { totalLabel: t("exportTotalRow") } : {}),
  };
  return { sheet, sections: by ? sections : null, ...(pictured.length > 0 ? { rowHeight: IMAGE_ROW } : {}) };
}

/** 다른 표나 `{ name, columns, rows }`를 시트로 바꾼다. */
export async function extraSheet(item, values) {
  if (typeof item?.[SHEET] === "function") return item[SHEET]({ values });
  const { name, columns, rows } = item ?? {};
  const good = typeof name === "string" && Array.isArray(columns) && Array.isArray(rows)
    && columns.every((column) => typeof column?.key === "string" && typeof column.title === "string");
  if (!good) throw new OmgrError("RESPONSE_INVALID");
  return {
    name, columns: columns.map(({ headerStyle = { bold: true }, ...column }) => ({ ...column, headerStyle })),
    rows: rows.map((row) => (Array.isArray(row) ? row.map(exact) : columns.map(({ key }) => exact(row?.[key])))),
  };
}

// ── 워터마크 ───────────────────────────────────────────────────

/** 꼭 넣어야 하는 워터마크를 이 형식이나 서버의 파일에 넣을 수 없으면 만들기 전에 막는다. */
export function checkMark(view, format, { server = false } = {}) {
  const mark = view.options.watermark?.xlsx;
  if (mark?.required && (format !== "xlsx" || (server && !mark.server))) throw new OmgrError("EXPORT_WATERMARK");
}

/** 엑셀 파일에 깔 그림. 없으면 null이다. 꼭 넣어야 하는데 그리지 못하면 거절한다. */
export async function drawnMark(view, format) {
  checkMark(view, format);
  const mark = view.options.watermark?.xlsx;
  if (!mark || format !== "xlsx") return null;
  try {
    const text = textOf(mark.text, factsOf(view));
    if (!mark.image && text.trim() === "") {
      if (mark.required) throw new OmgrError("EXPORT_WATERMARK");
      return null;
    }
    const [width, height] = MARK;
    const canvas = document.createElement("canvas");
    Object.assign(canvas, { width, height });
    const paper = canvas.getContext("2d");
    let logo = null;
    if (mark.image) {
      logo = new Image();
      logo.src = await pngOf(mark.image, mark.size * 8);
      await logo.decode();
    }
    paper.globalAlpha = mark.opacity;
    paper.fillStyle = "#000";
    paper.font = `600 ${mark.size}px sans-serif`;
    paper.textBaseline = "middle";
    const tall = mark.size * 2;
    const long = logo ? (logo.naturalWidth / logo.naturalHeight) * tall : 0;
    const step = Math.max(long + (text ? paper.measureText(text).width + mark.size / 2 : 0) + 80, 160);
    paper.translate(width / 2, height / 2);
    paper.rotate(-Math.PI / 6);
    const reach = Math.hypot(width, height) / 2;
    for (let top = -reach, line = 0; top < reach; top += tall + 90, line += 1) {
      for (let left = -reach - (line % 2) * (step / 2); left < reach; left += step) {
        if (logo) paper.drawImage(logo, left, top - tall / 2, long, tall);
        if (text) paper.fillText(text, left + (logo ? long + mark.size / 2 : 0), top);
      }
    }
    return canvas.toDataURL("image/png");
  } catch (error) {
    if (mark.required) throw new OmgrError("EXPORT_WATERMARK", null, { cause: error });
    view.handlerFailed(error);
    return null;
  }
}
