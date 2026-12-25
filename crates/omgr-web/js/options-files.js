// 가져오기와 내보내기의 옵션 검사

import { OmgrError } from "./core.js";
import { FORMATS } from "./egress.js";
import { JOB_ACTIONS, JOB_STATES } from "./jobs.js";
import { readBy } from "./options-group.js";
import { LocalPresetStore } from "./presets.js";
import { isLabel } from "./options-screen.js";
import { readFunction } from "./registry.js";

export const MODES = ["append", "upsert", "update", "replace", "compare"];
export const FIXES = ["stop", "skip", "fix"];
export const EXPORT_SCOPES = ["all", "page", "selected", "cells", "everything"];
const RULES = ["identifier", "required", "nullable", "empty", "default", "nullText", "number", "date", "aliases", "validate", "type"];
const TYPES = ["text", "number", "boolean", "date", "datetime", "time"];
const EMPTY = ["keep", "null", "blank", "default", "error"];

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isName = (value) => typeof value === "string" && value !== "";
const flags = (value, names, path) => {
  for (const name of names) check(value[name] === undefined || typeof value[name] === "boolean", `${path}.${name}`);
};

function choose(given, known, path) {
  if (given === undefined) return [...known];
  check(Array.isArray(given) && given.length > 0 && new Set(given).size === given.length, path);
  given.forEach((name, index) => check(known.includes(name), `${path}[${index}]`));
  return [...given];
}

const plainObject = (value, path) => {
  check(value === undefined || isObject(value), path);
  return value === undefined ? {} : structuredClone(value);
};

const isCount = (value) => Number.isSafeInteger(value) && value > 0;
export const ACROSS = ["all", "files", "rows"];

/** 실행 위치를 가르는 행 수 */
function readRun(run = {}) {
  check(isObject(run), "exporting.run");
  const { direct = 1000, worker = 10_000, server = 100_000 } = run;
  for (const [name, value] of Object.entries({ direct, worker, server })) check(Number.isSafeInteger(value) && value >= 0, `exporting.run.${name}`);
  check(direct <= worker, "exporting.run.worker");
  check(worker <= server, "exporting.run.server");
  return { direct, worker, server };
}

function readSplit(split = {}) {
  if (split === false) return null;
  check(isObject(split), "exporting.split");
  const { rows = 100_000, into = "files", maxBytes } = split;
  check(isCount(rows), "exporting.split.rows");
  check(["files", "sheets"].includes(into), "exporting.split.into");
  check(maxBytes === undefined || isCount(maxBytes), "exporting.split.maxBytes");
  return { rows, into, ...(maxBytes === undefined ? {} : { maxBytes }) };
}

/** 인쇄와 파일의 설정을 저장하는 곳. `true`면 이 기기에 저장한다. */
export function readPresets(presets, storage) {
  if (presets === undefined || presets === null || presets === false) return null;
  const given = presets === true ? {} : presets;
  check(isObject(given), "presets");
  const { store = "local", scopes = ["private"] } = given;
  const local = store === "local";
  if (local) check(storage !== null, "storage");
  else for (const name of ["list", "save", "remove"]) check(typeof store?.[name] === "function", `presets.store.${name}`);
  check(Array.isArray(scopes) && scopes.length > 0 && scopes.every((scope) => scope === "private" || (!local && scope === "shared")), "presets.scopes");
  return { store: local ? new LocalPresetStore(storage) : store, scopes: [...scopes] };
}

/** 값, 날짜 단위나 함수로 나누는 기준. 함수는 화면이 만드는 파일에만 쓴다. */
function readSections(split, { columns, local }) {
  if (!isObject(split)) return { by: null, choices: [] };
  const { by = null, choices = [] } = split;
  const read = (item, path) => {
    if (!isObject(item) || item.of === undefined) {
      const { key, unit, steps } = readBy(item, columns, path);
      return { key, unit, steps, direction: "asc", order: columns.find((column) => column.key === key).grouping?.order?.map(String) ?? [] };
    }
    check(local, path);
    check(isLabel(item.label), `${path}.label`);
    return { label: item.label, of: readFunction(item.of, `${path}.of`) };
  };
  check(Array.isArray(choices), "exporting.split.choices");
  const list = choices.map((item, at) => read(item, `exporting.split.choices[${at}]`));
  const first = by === null ? null : read(by, "exporting.split.by");
  const same = (item) => JSON.stringify([item.key, item.unit, item.label]);
  // 정한 기준도 창에서 끄거나 다른 것으로 바꿀 수 있다.
  if (first && !list.some((item) => same(item) === same(first))) list.unshift(first);
  return { by: first, choices: list };
}

const KEEP = ["widths", "fonts", "colors", "borders", "formats", "headers", "freeze", "filter", "links", "images", "protect"];

function readImages(images, { columns, local }) {
  if (images === undefined || images === null) return null;
  check(isObject(images) && local, "exporting.images");
  return Object.fromEntries(Object.entries(images).map(([key, run]) => {
    check(columns.some((column) => column.key === key), `exporting.images.${key}`);
    return [key, readFunction(run, `exporting.images.${key}`)];
  }));
}

/** 앱의 작업 연결. 목록을 줄 수 있어야 켜진다. */
export function readJobs(jobs) {
  if (jobs === undefined || jobs === null || jobs === false) return null;
  check(isObject(jobs), "jobs");
  const { statuses = {}, retries = 3, interval = 1500 } = jobs;
  check(isObject(statuses), "jobs.statuses");
  for (const [name, status] of Object.entries(statuses)) {
    check(!JOB_STATES.includes(name) && isObject(status), `jobs.statuses.${name}`);
    check(isLabel(status.title), `jobs.statuses.${name}.title`);
    check(JOB_STATES.includes(status.as), `jobs.statuses.${name}.as`);
  }
  check(Number.isSafeInteger(retries) && retries >= 0 && retries <= 10, "jobs.retries");
  check(isCount(interval) && interval >= 200, "jobs.interval");
  const calls = Object.fromEntries(["list", "get", ...JOB_ACTIONS].map((name) => [name, readFunction(jobs[name], `jobs.${name}`)]));
  check(calls.list !== null, "jobs.list");
  const { notify = {} } = jobs;
  check(isObject(notify), "jobs.notify");
  for (const name of Object.keys(notify)) check(["toast", "badge", "browser", "send"].includes(name), `jobs.notify.${name}`);
  const { toast = true, badge = true, browser = false } = notify;
  check([true, false, "top", "bottom"].includes(toast), "jobs.notify.toast");
  check(typeof badge === "boolean", "jobs.notify.badge");
  check(typeof browser === "boolean", "jobs.notify.browser");
  return { ...calls, statuses: structuredClone(statuses), retries, interval, notify: { toast, badge, browser, send: readFunction(notify.send, "jobs.notify.send") } };
}

/** 열의 `import`. `false`면 가져오지 않으므로 null이다. */
export function readColumnImport(rule, type, kind, path) {
  const natural = kind === "check" ? "boolean" : kind === "datetime" ? "datetime" : ["number", "date"].includes(type) ? type : "text";
  if (rule === false) return null;
  if (rule === undefined || rule === true) return { aliases: [], validate: null, rule: { type: natural } };
  check(isObject(rule), path);
  for (const name of Object.keys(rule)) check(RULES.includes(name), `${path}.${name}`);
  const { aliases = [], validate, ...rest } = rule;
  check(Array.isArray(aliases) && aliases.every(isName), `${path}.aliases`);
  flags(rest, ["identifier", "required", "nullable"], path);
  check(rest.type === undefined || TYPES.includes(rest.type), `${path}.type`);
  check(rest.empty === undefined || EMPTY.includes(rest.empty), `${path}.empty`);
  check(rest.nullText === undefined || (Array.isArray(rest.nullText) && rest.nullText.every((text) => typeof text === "string")), `${path}.nullText`);
  for (const name of ["number", "date"]) check(rest[name] === undefined || isObject(rest[name]), `${path}.${name}`);
  return { aliases: [...aliases], validate: readFunction(validate, `${path}.validate`), rule: { type: natural, ...structuredClone(rest) } };
}

export function readImporting(importing, { local, storage, rowKey, columns, files = [] }) {
  if (importing === undefined || importing === null || importing === false) return null;
  const given = importing === true ? {} : importing;
  check(isObject(given), "importing");
  const { maxFiles = 10, detect = "column", mapping = "remember", skip = [], zone = null, key = rowKey, chunk = 5000, images = false } = given;
  check(Number.isSafeInteger(maxFiles) && maxFiles > 0, "importing.maxFiles");
  check(["column", "auto", "text"].includes(detect), "importing.detect");
  check(mapping === "remember" || mapping === "ask", "importing.mapping");
  check(Array.isArray(skip) && skip.every((name) => ["sheet", "columns"].includes(name)), "importing.skip");
  // 파일에서 키를 받을 열이 없으면 기존 행을 찾을 수 없어 더하기만 할 수 있다.
  const keyed = columns.some((column) => column.key === key && column.import);
  check(keyed || (key === rowKey && (given.modes === undefined || given.modes.every((mode) => mode === "append"))), "importing.key");
  check(zone === null || (Number.isInteger(zone) && Math.abs(zone) <= 14 * 60), "importing.zone");
  check(isCount(chunk), "importing.chunk");
  // 그림을 표에 넣는 일은 앱이 한다. 받을 곳이 없으면 켤 수 없다.
  check(typeof images === "boolean" && (!images || typeof given.apply === "function"), "importing.images");
  // 오류가 있는 행을 빼지 못하게 했으면 모두 맞아야 한다.
  const lenient = given.errors === undefined || (Array.isArray(given.errors) && given.errors.includes("skip"));
  const across = typeof given.across === "string" ? [given.across] : given.across ?? (lenient ? undefined : ["all"]);
  const result = {
    chunk, across: choose(across, ACROSS, "importing.across"),
    modes: choose(given.modes, keyed ? MODES : ["append"], "importing.modes"),
    errors: choose(given.errors, FIXES, "importing.errors"),
    formats: choose(given.formats, [...FORMATS, ...files.filter(({ read }) => read).map(({ key: name }) => name)], "importing.formats"),
    limits: plainObject(given.limits, "importing.limits"),
    read: plainObject(given.read, "importing.read"),
    check: readFunction(given.check, "importing.check"),
    apply: readFunction(given.apply, "importing.apply"),
    source: readFunction(given.source, "importing.source"),
    maxFiles, detect, zone, key, images, skip: [...skip], remember: mapping === "remember" && storage !== null,
  };
  // 서버에만 있는 행은 화면이 견주거나 고칠 수 없다.
  if (!local) {
    check(result.check !== null, "importing.check");
    check(result.apply !== null || result.modes.every((mode) => mode === "compare"), "importing.apply");
  }
  return result;
}

export function readExporting(exporting, { local, list, columns = [], files = [] }) {
  if (exporting === undefined || exporting === null || exporting === false) return null;
  const given = exporting === true ? {} : exporting;
  check(isObject(given), "exporting");
  const { fileName = "{title}_{date}", values = "raw", basis = "request", totals = false, grouped = false, keep = {} } = given;
  check(isName(fileName), "exporting.fileName");
  check(values === "raw" || values === "display", "exporting.values");
  check(["request", "run"].includes(basis), "exporting.basis");
  check(typeof totals === "boolean", "exporting.totals");
  check(typeof grouped === "boolean", "exporting.grouped");
  check(isObject(keep), "exporting.keep");
  for (const name of Object.keys(keep)) check(KEEP.includes(name), `exporting.keep.${name}`);
  flags(keep, KEEP, "exporting.keep");
  const sheets = readFunction(given.sheets, "exporting.sheets");
  // 서버가 만드는 파일의 시트는 서버가 정한다.
  check(sheets === null || local, "exporting.sheets");
  return {
    // 플러그인의 형식은 화면이 만들므로 자료를 모두 가진 표에서만 쓴다.
    formats: choose(given.formats, [...FORMATS, ...(local ? files.filter(({ write }) => write).map(({ key }) => key) : [])], "exporting.formats"),
    // 한 목록에는 지금 쪽이 없다.
    scopes: choose(given.scopes, EXPORT_SCOPES, "exporting.scopes").filter((scope) => !(list && scope === "page")),
    // 그림을 정했으면 넣겠다는 뜻이다.
    keep: { ...(given.images ? { images: true } : {}), ...keep }, totals, grouped, sections: readSections(given.split, { columns, local }), images: readImages(given.images, { columns, local }),
    csv: plainObject(given.csv, "exporting.csv"),
    json: plainObject(given.json, "exporting.json"),
    nameValues: readFunction(given.nameValues, "exporting.nameValues"),
    run: readRun(given.run), split: readSplit(given.split), basis, fileName, values, sheets,
  };
}
