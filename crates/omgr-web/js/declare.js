// HTML 속성과 JSON 설정을 createGrid 옵션으로 바꾼다. 검사는 options.js가 한다.

import { OmgrError } from "./core.js";
import { fromJson } from "./sources.js";

const text = (value) => value;
const flag = (value) => value !== "false";
/** 숫자가 아니면 옵션 검사에서 위치와 함께 거절되도록 그대로 넘긴다. */
const number = (value) => (value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : value);
const numbers = (value) => value.split(",").map(number);
/** `{`로 시작하면 JSON 설정이다. 읽을 수 없으면 옵션 검사에서 거절되도록 그대로 넘긴다. */
const json = (value) => {
  if (!value.trim().startsWith("{")) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

/** 값 없이 적으면 기본 설정으로 켠다. */
const feature = (value) => (value === "" || value === "true" ? true : value === "false" ? false : json(value));

const ATTRIBUTES = {
  label: text, region: json, "row-key": text, "page-size": number, "page-sizes": numbers, locale: text,
  "load-page": text, "load-rows": text, "open-detail": text, "detail-href": text, "render-expanded": text,
  "verify-selection": text, "prepare-export": text, "start-export": text, "get-export-status": text,
  "download-export": text, "approve-export": text, "row-click": text, "poll-interval": number,
  theme: text, density: number, "row-sizing": text, height: number,
  permissions: json, can: text, reveal: json, audit: text, "audit-targets": flag, cache: json, importing: feature, exporting: feature, egress: json,
  tree: json, layout: json, toolbar: json, panel: json, views: json, storage: json, interaction: text, "context-menu": flag, "render-detail": text,
  "bottom-gap": number, "min-height": number, "max-height": number, "resizable-height": flag, motion: text,
  paging: text, "virtual-scroll": flag, "search-mode": text, "search-delay": number, "advanced-search": flag, "multi-sort": flag, "recent-searches": flag,
};
const COLUMN_ATTRIBUTES = {
  key: text, title: text, type: text, cell: text, width: number, flex: number, "min-width": number, "max-width": number,
  resizable: flag, movable: flag, hideable: flag, hidden: flag, wrap: flag, pin: text, align: text, format: json, "search-options": text,
  mask: json, permissions: json, import: feature, rollup: json,
  sortable: flag, searchable: flag, filterable: flag, exportable: flag,
};

const camel = (name) => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());

function readAttributes(element, readers) {
  return Object.fromEntries(Object.entries(readers)
    .filter(([name]) => element.hasAttribute(name))
    .map(([name, read]) => [camel(name), read(element.getAttribute(name))]));
}

const choices = (element) =>
  [...element.querySelectorAll(":scope > option")].map((option) => {
    const parent = option.dataset.parent;
    return { value: option.value, label: option.textContent, ...(parent === undefined ? {} : { parent }) };
  });

/** JSON 설정 파일. 형식 버전이 다르면 이전 방법을 알 수 없으므로 거절한다. */
export async function readConfig(url) {
  let config;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error();
    config = await response.json();
  } catch (error) {
    throw new OmgrError("OPTION_INVALID", "config", { cause: error });
  }
  if (typeof config !== "object" || config === null || Array.isArray(config)) throw new OmgrError("OPTION_INVALID", "config");
  const { version, src, ...options } = config;
  if (version !== 1) throw new OmgrError("OPTION_INVALID", "config.version");
  // 자료의 주소는 설정 파일을 기준으로 읽는다.
  return src === undefined ? options : { ...options, loadRows: fromJson(new URL(src, new URL(url, document.baseURI)).href) };
}

/** `<omgr-grid>`의 속성과 `<omgr-column>`을 읽는다. 표로 만들 내용이 없으면 null이다. */
export async function readMarkup(element) {
  const columns = [...element.querySelectorAll(":scope > omgr-column")].map((column) => {
    const options = choices(column);
    return { ...readAttributes(column, COLUMN_ATTRIBUTES), ...(options.length > 0 ? { options } : {}) };
  });
  const config = element.getAttribute("config");
  if (columns.length === 0 && config === null) return null;
  const options = { ...(config === null ? {} : await readConfig(config)), ...readAttributes(element, ATTRIBUTES) };
  if (columns.length > 0) options.columns = columns;
  if (element.hasAttribute("src")) options.loadRows = fromJson(element.getAttribute("src"));
  return options;
}
