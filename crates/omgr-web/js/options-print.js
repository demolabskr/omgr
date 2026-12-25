// 인쇄의 옵션 검사

import { OmgrError } from "./core.js";
import { EXPORT_SCOPES } from "./options-files.js";
import { areaOf, MARGINS, PAPERS, SCALES } from "./print-model.js";
import { readFunction, registered } from "./registry.js";

const SIDES = ["top", "right", "bottom", "left"];
/** 여백을 뺀 자리의 가장 짧은 변(px). 이보다 좁으면 한 열도 놓기 어렵다. */
const LEAST = 100;
const NAMES = ["scopes", "maxRows", "title", "breakBefore", "check", "loadRows", "send", "print", "paper", "orientation", "margins", "scale", "header", "footer", "subtitle", "preview", "logo", "columns", "theme", "totals", "groupPages", "folded", "content"];

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function readMargins(margins, path) {
  if (typeof margins === "string") {
    check(Object.hasOwn(MARGINS, margins), path);
    return readMargins(MARGINS[margins], path);
  }
  if (typeof margins === "number") return readMargins(Object.fromEntries(SIDES.map((side) => [side, margins])), path);
  check(isObject(margins) && Object.keys(margins).every((side) => SIDES.includes(side)), path);
  return Object.fromEntries(SIDES.map((side) => {
    const size = margins[side] ?? MARGINS.normal;
    check(Number.isFinite(size) && size >= 0, `${path}.${side}`);
    return [side, size];
  }));
}

const SPOTS = ["left", "center", "right"];
const BORDERS = ["all", "rows", "none"];
export const CONTENTS = ["both", "table", "chart"];

/** 쪽마다 되풀이하는 머리글이나 바닥글. 글자만 주면 가운데에 놓는다. `texts`면 함수를 받지 않는다. */
function readBand(band, path, texts = false) {
  if (band === null || band === false) return texts ? { left: "", center: "", right: "" } : null;
  // 사용자가 고른 것은 빈 자리도 뜻이 있다. 적지 않은 자리만 앱이 정한 것을 따른다.
  const spot = (value) => (typeof value === "string" ? (texts ? value : registered(value) ?? value) : typeof value === "function" && !texts ? value : null);
  const given = isObject(band) ? band : { center: band };
  for (const [name, value] of Object.entries(given)) check(SPOTS.includes(name) && (value === null || spot(value) !== null), isObject(band) ? `${path}.${name}` : path);
  if (texts) return Object.fromEntries(Object.entries(given).map(([name, value]) => [name, value ?? ""]));
  const made = Object.fromEntries(SPOTS.filter((name) => given[name]).map((name) => [name, spot(given[name])]));
  return Object.keys(made).length === 0 ? null : made;
}

function readFlags(given, base, path) {
  check(isObject(given), path);
  for (const [name, value] of Object.entries(given)) check(Object.hasOwn(base, name) && typeof value === "boolean", `${path}.${name}`);
  return { ...base, ...given };
}

function readTheme(given, base, path) {
  check(isObject(given), path);
  const { font = base.font, size = base.size, borders = base.borders, ...flags } = given;
  check(font === null || (typeof font === "string" && /^[^{};<]+$/.test(font)), `${path}.font`);
  check(size === null || (Number.isFinite(size) && size >= 6 && size <= 40), `${path}.size`);
  check(BORDERS.includes(borders), `${path}.borders`);
  const { color, background, formats } = base;
  return { ...readFlags(flags, { color, background, formats }, path), borders, font, size };
}

/** 인쇄 설정에 넣는 이름. 프리셋에는 이것만 담는다. */
export const SETUP = ["paper", "orientation", "margins", "scale", "theme", "totals", "groupPages", "folded", "content", "header", "footer"];

/** 용지, 배율과 모양. 빠진 것은 `base`에서 채운다. */
export function readSetup(given, base, path) {
  const { paper = base.paper, orientation = base.orientation, margins = base.margins, scale = base.scale, theme = {}, totals = {}, groupPages = base.groupPages, folded = base.folded, content = base.content } = given;
  check(typeof paper === "string" ? Object.hasOwn(PAPERS, paper) : isObject(paper) && [paper.width, paper.height].every((size) => Number.isFinite(size) && size > 0), `${path}paper`);
  check(["portrait", "landscape"].includes(orientation), `${path}orientation`);
  check(["width", "page"].includes(scale) || (Number.isFinite(scale) && scale >= SCALES[0] && scale <= SCALES[1]), `${path}scale`);
  check(typeof groupPages === "boolean", `${path}groupPages`);
  check(typeof folded === "boolean", `${path}folded`);
  check(CONTENTS.includes(content), `${path}content`);
  const setup = {
    paper: typeof paper === "string" ? paper : { width: paper.width, height: paper.height }, orientation, margins: readMargins(margins, `${path}margins`), scale,
    theme: readTheme(theme, base.theme, `${path}theme`), totals: readFlags(totals, base.totals, `${path}totals`), groupPages, folded, content,
  };
  // 사용자가 고른 머리글과 바닥글. 없으면 앱이 정한 것을 쓴다.
  for (const name of ["header", "footer"]) {
    const band = given[name] === undefined ? base[name] : given[name];
    if (band !== undefined) setup[name] = readBand(band, `${path}${name}`, true);
  }
  const { width, height } = areaOf(setup);
  check(width >= LEAST && height >= LEAST, `${path}margins`);
  return setup;
}

export const PAGE_NUMBER = "{page} / {pages}";

export const BASE = { paper: "A4", orientation: "portrait", margins: "normal", scale: "width",
  theme: { color: false, background: true, formats: false, borders: "all", font: null, size: null }, totals: { page: false, all: true }, groupPages: false, folded: false, content: "both",
};

function readLogo(logo) {
  if (logo === null) return null;
  const { image, height = 8 } = isObject(logo) ? logo : { image: logo };
  check(typeof image === "string" && image !== "", "printing.logo");
  check(Number.isFinite(height) && height > 0 && height <= 60, "printing.logo.height");
  return { image, height };
}

/** 인쇄할 열의 순서와 너비. 화면에서 숨긴 열도 넣을 수 있다. */
function readColumns(columns, known) {
  if (columns === null) return { order: null, widths: {} };
  check(Array.isArray(columns) && columns.length > 0, "printing.columns");
  const list = columns.map((column, at) => {
    const { key, width = null } = isObject(column) ? column : { key: column };
    check(known.some((item) => item.key === key), `printing.columns[${at}]`);
    check(width === null || (Number.isFinite(width) && width >= 20 && width <= 2000), `printing.columns[${at}].width`);
    return { key, width };
  });
  check(new Set(list.map(({ key }) => key)).size === list.length, "printing.columns");
  return { order: list.map(({ key }) => key), widths: Object.fromEntries(list.filter(({ width }) => width !== null).map(({ key, width }) => [key, width])) };
}

/** `jobs`는 서버에 맡긴 작업을 보일 목록이 있는지다. */
export function readPrinting(printing, { list, jobs, columns: known = [] }) {
  if (printing === undefined || printing === null || printing === false) return null;
  const given = printing === true ? {} : printing;
  check(isObject(given), "printing");
  for (const name of Object.keys(given)) check(NAMES.includes(name), `printing.${name}`);
  const { scopes = EXPORT_SCOPES, maxRows = 2000, title = null, header = null, footer = PAGE_NUMBER, subtitle = "", preview = true, logo = null, columns = null } = given;
  const { header: _, footer: __, ...rest } = given;
  check(Array.isArray(scopes) && scopes.length > 0 && new Set(scopes).size === scopes.length, "printing.scopes");
  scopes.forEach((name, at) => check(EXPORT_SCOPES.includes(name), `printing.scopes[${at}]`));
  check(Number.isSafeInteger(maxRows) && maxRows > 0, "printing.maxRows");
  check(title === null || title === false || typeof title === "string", "printing.title");
  check(typeof subtitle === "string", "printing.subtitle");
  check(typeof preview === "boolean", "printing.preview");
  const calls = Object.fromEntries(["breakBefore", "check", "loadRows", "send", "print"].map((name) => [name, readFunction(given[name], `printing.${name}`)]));
  // 맡긴 작업의 진행과 결과를 보일 곳이 있어야 한다.
  check(calls.send === null || jobs, "printing.send");
  return {
    ...calls, maxRows, title, subtitle, preview, header: readBand(header, "printing.header"), footer: readBand(footer, "printing.footer"),
    // 정하지 않은 쪽 번호는 한 쪽뿐이면 적지 않는다.
    plain: given.footer === undefined,
    setup: readSetup(rest, BASE, "printing."),
    logo: readLogo(logo), ...readColumns(columns, known),
    // 이어서 보는 목록에는 지금 쪽이 없다.
    scopes: scopes.filter((scope) => !(list && scope === "page")),
  };
}
