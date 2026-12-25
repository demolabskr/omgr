// 셀 표현. 옵션 검사, 셀의 글자, 셀 그리기를 맡는다.
// td.textContent는 cellText와 같다. 글자는 .omgr-cell-text에만 두고 장식에는 글자를 넣지 않는다.

import { actionButton } from "./action-menu.js";
import { button, h } from "./dom.js";
import { intl } from "./region.js";
import { SPARK_KINDS, sparkSvg, sparkValues } from "./spark.js";

export const CELL_KINDS = [
  "badge", "person", "date", "datetime", "number", "money", "progress", "check", "file", "link", "actions",
  ...SPARK_KINDS, "delta",
];
const TONES = ["neutral", "info", "success", "warning", "danger"];
const DATE_STYLES = ["full", "long", "medium", "short"];
const CURRENCY_CODE = /^[A-Z]{3}$/i;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})($|[T ])/;
const FILE_GROUPS = {
  image: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "heic"],
  sheet: ["xls", "xlsx", "csv", "ods", "tsv"],
  doc: ["doc", "docx", "hwp", "hwpx", "txt", "md", "odt", "ppt", "pptx"],
  pdf: ["pdf"],
  archive: ["zip", "7z", "rar", "tar", "gz"],
};

// ── 옵션 ─────────────────────────────────────────────────────

/** `check`와 `readFunction`은 options.js의 것이다. cell이 없으면 null이다. */
export function readCell(cell, path, { check, readFunction }) {
  if (cell === undefined || cell === null) return null;
  const given = typeof cell === "string" ? { kind: cell } : cell;
  check(typeof given === "object" && !Array.isArray(given), path);
  const { kind } = given;
  // custom은 글자를 만들지 않고 앱이 그리므로 내장 표현의 목록에 넣지 않는다.
  check(kind === "custom" || CELL_KINDS.includes(kind), `${path}.kind`);
  const required = (name) => {
    const found = readFunction(given[name], `${path}.${name}`);
    check(found !== null, `${path}.${name}`);
    return found;
  };
  /** 함수, 등록한 이름이나 주소가 든 행의 필드. 함수 없이 자료만으로 열을 적을 수 있다. */
  const address = (name) => {
    const source = given[name];
    if (typeof source !== "object" || source === null) return readFunction(source, `${path}.${name}`);
    const { field, ...rest } = source;
    check(typeof field === "string" && field !== "" && Object.keys(rest).length === 0, `${path}.${name}.field`);
    return ({ row }) => row?.[field];
  };
  const finite = (name, fallback) => {
    const value = given[name] ?? fallback;
    check(value === null || Number.isFinite(value), `${path}.${name}`);
    return value;
  };

  switch (kind) {
    case "custom":
      return { kind, mount: required("mount"), update: readFunction(given.update, `${path}.update`), unmount: readFunction(given.unmount, `${path}.unmount`) };
    case "badge": {
      const tones = given.tones ?? {};
      check(typeof tones === "object" && !Array.isArray(tones), `${path}.tones`);
      for (const [value, tone] of Object.entries(tones)) check(TONES.includes(tone), `${path}.tones.${value}`);
      return { kind, tones: { ...tones } };
    }
    case "person":
      return { kind, photo: address("photo") };
    case "date":
    case "datetime": {
      const { dateStyle = "medium", timeZone = null } = given;
      check(DATE_STYLES.includes(dateStyle), `${path}.dateStyle`);
      check(timeZone === null || isTimeZone(timeZone), `${path}.timeZone`);
      return { kind, dateStyle, timeZone };
    }
    case "number":
    case "delta": {
      const digits = given.digits ?? null;
      check(digits === null || (Number.isInteger(digits) && digits >= 0 && digits <= 20), `${path}.digits`);
      return { kind, digits };
    }
    case "money": {
      const { display = "symbol" } = given;
      check(display === "symbol" || display === "code", `${path}.display`);
      // 세 글자는 통화 코드, 그 밖의 문자열은 register로 등록한 함수 이름이다.
      const code = typeof given.currency === "string" && CURRENCY_CODE.test(given.currency);
      return { kind, currency: code ? given.currency.toUpperCase() : required("currency"), display };
    }
    case "progress": {
      const max = given.max ?? 100;
      check(Number.isFinite(max) && max > 0, `${path}.max`);
      return { kind, max };
    }
    case "check":
      return { kind };
    case "file":
      return { kind, open: readFunction(given.open, `${path}.open`) };
    case "link": {
      const { newTab = false } = given;
      check(typeof newTab === "boolean", `${path}.newTab`);
      const href = address("href");
      check(href !== null, `${path}.href`);
      return { kind, href, newTab };
    }
    case "actions":
      return { kind, items: required("items") };
    default: {
      const min = finite("min", null);
      const max = finite("max", null);
      check(min === null || max === null || min < max, `${path}.max`);
      return { kind, min, max };
    }
  }
}

/** 그 표현의 기본 열 설정. 개발자가 열에 직접 쓴 값이 우선한다. */
export function kindDefaults(cell, type = "text") {
  const kind = cell?.kind;
  // 값이 없거나 배열인 열은 정렬, 조건, 검색, 내보내기를 처음에 끈다.
  if (kind === "actions" || SPARK_KINDS.includes(kind)) {
    return { align: kind === "actions" ? "center" : "start", sortable: false, filterable: false, searchable: false, exportable: false };
  }
  if (kind === "check") return { align: "center" };
  if (kind === "progress") return { align: "start" };
  if (["number", "money", "delta"].includes(kind)) return { align: "end" };
  return { align: type === "number" ? "end" : "start" };
}

/** 스크립트를 실행하는 주소는 쓰지 않는다. */
export function safeHref(href) {
  if (typeof href !== "string" || href === "") return null;
  try {
    return ["http:", "https:"].includes(new URL(href, globalThis.document?.baseURI ?? "http://localhost/").protocol) ? href : null;
  } catch {
    return null;
  }
}

// ── 글자 ─────────────────────────────────────────────────────

const number = (locale, value, options = {}) => intl(Intl.NumberFormat, locale, options).format(value);
/** 숫자 구분자는 지역 설정이 있으면 따른다. */
const digitsOf = (ctx) => ctx.region?.number ?? ctx.locale;
const fraction = (digits) => (digits === null ? {} : { minimumFractionDigits: digits, maximumFractionDigits: digits });
const isEmpty = (value) => value === null || value === undefined || value === "";
const isNumber = (value) => Number.isFinite(value) || typeof value === "bigint";

function isTimeZone(timeZone) {
  try {
    intl(Intl.DateTimeFormat, "en", { timeZone });
    return typeof timeZone === "string";
  } catch {
    return false;
  }
}

function formatDate({ kind, dateStyle, timeZone: own }, value, { locale, region }) {
  const timeZone = own ?? region?.timeZone;
  const raw = String(value);
  const parts = typeof value === "string" ? ISO_DATE.exec(value) : null;
  if (typeof value === "string" && !parts) return raw;
  if (parts) {
    const [, year, month, day] = parts.map(Number);
    const civil = new Date(0);
    civil.setUTCFullYear(year, month - 1, day);
    // 2월 30일처럼 없는 날짜를 다른 날로 바꾸지 않는다.
    if (civil.getUTCMonth() !== month - 1 || civil.getUTCDate() !== day) return raw;
    // 날짜만 있는 값은 시간대와 상관없는 그 날이다.
    if (parts[4] === "") return intl(Intl.DateTimeFormat, locale, { dateStyle, timeZone: "UTC" }).format(civil);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return raw;
  const options = { dateStyle, ...(kind === "datetime" && { timeStyle: "short" }), ...(timeZone && { timeZone }) };
  return intl(Intl.DateTimeFormat, locale, options).format(date);
}

function formatMoney({ cell: { currency, display }, key }, value, row, ctx) {
  let code = currency;
  if (typeof currency === "function") {
    try {
      code = currency({ row });
    } catch (error) {
      ctx.failed(error, `columns.${key}.cell.currency`);
      return "";
    }
  }
  if (typeof code === "string" && CURRENCY_CODE.test(code)) {
    return number(digitsOf(ctx), value, { style: "currency", currency: code.toUpperCase(), currencyDisplay: display });
  }
  // 코드가 잘못되면 금액과 받은 글자를 그대로 보인다.
  return typeof code === "string" && code !== "" ? `${number(digitsOf(ctx), value)} ${code}` : number(digitsOf(ctx), value);
}

function optionLabel(column, value) {
  return column.options?.find((option) => option.value === String(value))?.label ?? String(value);
}

/** 그 셀의 글자. 복사와 화면 낭독기가 이 값을 쓴다. */
export function cellText(column, value, row, ctx) {
  const { cell } = column;
  if (cell?.kind === "actions" || column.blank) return "";
  if (column.format) return ctx.format(column, value, row);
  if (SPARK_KINDS.includes(cell?.kind)) {
    const values = sparkValues(value);
    if (values.every((item) => item === null)) return "";
    // 빈 자리의 표시는 복사할 때 수식으로 보지 않는 줄표를 쓴다.
    return values.map((item) => (item === null ? "–" : number(digitsOf(ctx), item))).join(", ");
  }
  if (isEmpty(value)) return "";
  if (Array.isArray(value) && !cell) return value.map((item) => optionLabel(column, item)).join(", ");
  switch (cell?.kind) {
    case "date":
    case "datetime":
      return formatDate(cell, value, ctx);
    case "number":
      return isNumber(value) ? number(digitsOf(ctx), value, fraction(cell.digits)) : String(value);
    case "delta":
      return isNumber(value) ? number(digitsOf(ctx), value, { ...fraction(cell.digits), signDisplay: "exceptZero" }) : String(value);
    case "money":
      return isNumber(value) ? formatMoney(column, value, row, ctx) : String(value);
    case "progress":
      return Number.isFinite(value) ? number(digitsOf(ctx), value / cell.max, { style: "percent", maximumFractionDigits: 1 }) : String(value);
    case "check":
      return typeof value === "boolean" ? ctx.t(value ? "cellYes" : "cellNo") : String(value);
    default:
      return optionLabel(column, value);
  }
}

// ── 그리기 ───────────────────────────────────────────────────

const textNode = (text, className = "") => h("span", { className: `omgr-cell-text${className}`, text });
const decoration = (className, attributes) => h("span", { className, "aria-hidden": "true", ...attributes });
const hidden = (text) => textNode(text, " omgr-cell-hidden");
const box = (className, ...children) => h("span", { className }, ...children);

/** 함수가 던지면 `failed`를 돌려준다. 원래 값을 대신 보여 주지 않는다. */
const FAILED = Symbol("failed");

function call(run, argument, ctx, path) {
  try {
    return run(argument);
  } catch (error) {
    ctx.failed(error, path);
    return FAILED;
  }
}

function initials(text) {
  return decoration("omgr-cell-avatar", { "data-initial": (Array.from(text.trim())[0] ?? "").toUpperCase() });
}

function person({ photo }, text, at, ctx) {
  const found = photo ? call(photo, { key: at.key, row: at.row }, ctx, `columns.${at.column}.cell.photo`) : null;
  if (found === FAILED) return null;
  const src = safeHref(found);
  let picture = initials(text);
  if (src) {
    // src보다 먼저 정해야 첫 요청부터 적용된다.
    picture = h("img", { className: "omgr-cell-avatar", alt: "", width: "24", height: "24", loading: "lazy", referrerpolicy: "no-referrer", draggable: "false" });
    picture.addEventListener("error", (event) => {
      const image = event.currentTarget;
      if (image.isConnected) image.replaceWith(initials(text));
    });
    picture.src = src;
  }
  return box("omgr-cell-person", picture, textNode(text));
}

function file({ open }, text, { key, row, value, column }, ctx) {
  const extension = /\.([a-z0-9]{1,5})$/i.exec(text)?.[1].toLowerCase() ?? "";
  const group = Object.keys(FILE_GROUPS).find((name) => FILE_GROUPS[name].includes(extension)) ?? "other";
  const parts = [decoration("omgr-cell-file-icon", { "data-group": group, "data-label": extension.slice(0, 4).toUpperCase() }), textNode(text)];
  if (!open || ctx.canOpen === false) return box("omgr-cell-file", ...parts);
  const element = button("", async (event) => {
    if (event.detail > 1) return;
    try {
      await open({ key, row, value });
    } catch (error) {
      ctx.failed(error, `columns.${column}.cell.open`);
    }
  }, "omgr-cell-file omgr-cell-action");
  element.tabIndex = -1;
  element.append(...parts);
  return element;
}

/** 링크 셀의 온전한 주소. 열 수 없거나 웹 주소가 아니면 null이다. */
export function linkOf({ cell, key }, at, ctx) {
  if (ctx.canOpen === false) return null;
  const found = call(cell.href, at, ctx, `columns.${key}.cell.href`);
  const address = found === FAILED ? null : safeHref(found);
  return address === null ? null : new URL(address, globalThis.document?.baseURI ?? "http://localhost/").href;
}

function link({ href, newTab }, text, { key, row, value, column }, ctx) {
  if (ctx.canOpen === false) return textNode(text);
  const found = call(href, { key, row, value }, ctx, `columns.${column}.cell.href`);
  if (found === FAILED) return null;
  const address = safeHref(found);
  if (!address) return textNode(text);
  const element = h("a", { className: "omgr-cell-text omgr-cell-link omgr-cell-action", href: address, tabindex: "-1", draggable: "false", text });
  if (newTab) {
    element.target = "_blank";
    element.rel = "noopener";
  }
  return element;
}

function content({ column, value, row, key }, text, ctx) {
  const { cell } = column;
  const at = { key, row, value, column: column.key };
  switch (cell?.kind) {
    case "badge": {
      const tone = Object.hasOwn(cell.tones, String(value)) ? cell.tones[value] : "neutral";
      return h("span", { className: "omgr-cell-text omgr-cell-badge", "data-tone": tone, text });
    }
    case "person":
      return person(cell, text, at, ctx);
    case "file":
      return file(cell, text, at, ctx);
    case "link":
      return link(cell, text, at, ctx);
    case "progress": {
      if (!Number.isFinite(value)) return textNode(text);
      const bar = decoration("omgr-cell-bar");
      bar.style.setProperty("--omgr-ratio", `${Math.min(Math.max(value / cell.max, 0), 1) * 100}%`);
      return box("omgr-cell-progress", bar, textNode(text));
    }
    case "check":
      if (typeof value !== "boolean") return textNode(text);
      return box("omgr-cell-truth", decoration("omgr-cell-mark", { "data-on": String(value) }), hidden(text));
    case "delta": {
      if (!isNumber(value)) return textNode(text);
      const direction = value > 0 ? "up" : value < 0 ? "down" : "flat";
      return h("span", { className: "omgr-cell-delta", "data-direction": direction }, textNode(text));
    }
    default: {
      if (!SPARK_KINDS.includes(cell?.kind)) return textNode(text);
      const chart = sparkSvg(cell.kind, value, cell);
      return chart ? h("span", { className: "omgr-cell-chart" }, chart, hidden(text)) : textNode(text);
    }
  }
}

/** td 안을 새로 채운다. `column.cell`은 readCell의 결과다. */
export function renderCell(td, at, ctx) {
  const { column, value, row, key } = at;
  if (column.cell?.kind === "actions") {
    const trigger = actionButton(column.cell.items, { key, row }, ctx);
    td.replaceChildren(...(trigger ? [trigger] : []));
    return;
  }
  const text = cellText(column, value, row, ctx);
  const element = text === "" ? null : content(at, text, ctx);
  td.replaceChildren(...(element ? [element] : []));
}

// ── 앱이 그리는 셀 ───────────────────────────────────────────

/**
 * `cell.kind`가 "custom"인 셀의 생명주기. 행의 키와 열의 키로 기억해 같은 행을 다시 그릴 때는 요소를 옮겨 쓴다.
 * 행을 없앨 때는 `release`만 하고, 한 번의 그리기가 끝난 뒤에도 다시 쓰지 않은 것을 뗀다.
 */
export class CustomCells {
  #ctx;
  #records = new Map();
  #owned = new WeakMap();
  #parked = new Set();
  #queued = false;

  /** `ctx`는 `() => cellContext`다. 언어를 바꾸면 새 값을 준다. */
  constructor(ctx) {
    this.#ctx = ctx;
  }

  /** 셀에 자리를 만든다. 만들고 갱신하는 일은 행을 화면에 넣은 뒤 `sync`가 한다. */
  place(td, { column, value, row, key, result }, owner) {
    // 키가 없는 행은 같은 행인지 알 수 없으므로 다시 쓰지 않는다.
    const id = key === undefined ? Symbol() : `${key}\u0000${column.key}`;
    let record = this.#records.get(id);
    // 열의 정의가 바뀌었으면 앞서 만든 것을 쓰지 않는다.
    if (record && record.column !== column) {
      this.#close(record);
      record = null;
    }
    if (!record) {
      record = { id, column, holder: h("div", { className: "omgr-cell-custom" }), state: "new" };
      this.#records.set(id, record);
    }
    this.#parked.delete(record);
    Object.assign(record, { owner, next: { value, row, key, result } });
    let owned = this.#owned.get(owner);
    if (!owned) this.#owned.set(owner, owned = new Set());
    owned.add(record);
    // 이미 든 요소를 다시 넣으면 그 안의 초점을 잃는다. 뒤에는 접속자의 표시가 있을 수 있다.
    if (td.firstChild !== record.holder) td.replaceChildren(record.holder);
  }

  /** 그 행의 셀을 만들거나, 같은 행을 다시 받았으면 갱신한다. */
  sync(owner) {
    for (const record of this.#owned.get(owner) ?? []) {
      if (record.owner !== owner || record.state === "closed") continue;
      const { given, next } = record;
      if (given && given.row === next.row && given.result === next.result) continue;
      record.given = next;
      if (record.state === "mounted" && record.column.cell.update) this.#update(record);
      else {
        this.#unmount(record);
        this.#mount(record);
      }
    }
  }

  release(owner) {
    for (const record of this.#owned.get(owner) ?? []) {
      if (record.owner === owner && record.state !== "closed") this.#parked.add(record);
    }
    if (this.#queued || this.#parked.size === 0) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      const parked = [...this.#parked];
      this.#parked.clear();
      for (const record of parked) this.#close(record);
    });
  }

  /** 표를 떼거나 화면을 새로 만든다. 곧바로 모두 뗀다. */
  releaseAll() {
    this.#parked.clear();
    for (const record of [...this.#records.values()]) this.#close(record);
  }

  #info({ column, controller, given: { value, row, key } }) {
    return { value, row, key, column: column.key, signal: controller.signal };
  }

  #mount(record) {
    const { holder, column } = record;
    holder.replaceChildren();
    record.controller = new AbortController();
    record.state = "mounting";
    try {
      record.instance = column.cell.mount(holder, this.#info(record));
    } catch (error) {
      record.controller.abort();
      this.#fail(record, error);
      return;
    }
    // 만드는 도중에 표를 떼었으면 바로 정리한다.
    const closed = record.state === "closed";
    record.state = "mounted";
    if (closed) {
      this.#unmount(record);
      record.state = "closed";
    }
  }

  #update(record) {
    try {
      record.column.cell.update(record.instance, this.#info(record));
    } catch (error) {
      this.#unmount(record);
      this.#fail(record, error);
    }
  }

  /** 던진 셀은 값의 글자만 보인다. */
  #fail(record, error) {
    const ctx = this.#ctx();
    const { value, row } = record.given;
    if (record.state !== "closed") record.state = "failed";
    record.holder.replaceChildren(cellText(record.column, value, row, ctx));
    ctx.failed(error);
  }

  /** 만든 것 하나를 한 번만 뗀다. */
  #unmount(record) {
    if (record.state !== "mounted") return;
    record.state = "new";
    const { instance, controller } = record;
    record.instance = undefined;
    controller.abort();
    try {
      record.column.cell.unmount?.(instance);
    } catch (error) {
      this.#ctx().failed(error);
    }
  }

  #close(record) {
    if (record.state === "closed") return;
    if (this.#records.get(record.id) === record) this.#records.delete(record.id);
    this.#parked.delete(record);
    this.#unmount(record);
    record.state = "closed";
  }
}
