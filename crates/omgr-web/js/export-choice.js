// 내보내기 창에서 고르는 파일의 형식과 옵션. 창을 닫아도 남고, 프리셋에는 여기 것만 담는다.

import { OmgrError, randomKey } from "./core.js";
import { h } from "./dom.js";
import { isAdded } from "./file-plugins.js";
import { hasTotals, sectionTitle } from "./sheet-maker.js";

const ENCODINGS = ["utf-8-bom", "utf-8", "cp949", "utf-16le"];
const DELIMITERS = [",", "\t", ";", "|"];
const SHAPES = ["objects", "arrays", "nested", "lines", "columns"];
/** 계층형 표에서는 하위 행을 담는 구조를 먼저 권한다. */
const shapesOf = ({ tree }) => (tree ? ["tree", ...SHAPES] : SHAPES);
/** 엑셀의 시트 하나에 넣는 자료의 행. 엔진과 같다. */
const SHEET_ROWS = 1_048_574;
/** 나누는 기준을 프리셋에 적는 이름 */
const nameOf = ({ key, unit, label }) => (key ? [key, unit].filter(Boolean).join(":") : label);

export class ExportChoice {
  #view;
  #changed;
  #formats = new Map();
  #boxes = {};

  /** `changed()`는 사용자가 무엇이든 바꾼 뒤에 부른다. */
  constructor(view, changed) {
    this.#view = view;
    this.#changed = changed;
    this.reason = "";
    this.reset();
  }

  /** 옵션에 정한 처음 값. 형식은 `settle()`이 첫 것으로 채우고 이유는 그대로 둔다. */
  reset() {
    const { options } = this.#view;
    const { exporting } = options;
    Object.assign(this, {
      format: null,
      values: exporting?.values ?? "raw", header: true, totals: exporting?.totals === true, grouped: exporting?.grouped === true, filter: exporting?.keep.filter === true,
      by: exporting?.sections.by ? nameOf(exporting.sections.by) : "", into: exporting?.split?.into ?? "files",
      csv: { encoding: ENCODINGS[0], delimiter: DELIMITERS[0], ...exporting?.csv },
      json: { shape: shapesOf(options)[0], names: "key", ...exporting?.json },
    });
  }

  get #choices() {
    return this.#view.options.exporting.sections.choices;
  }

  /** 내보낼 수 없는 열로 나누면 구간의 이름에 그 값이 드러난다. */
  #able({ key }) {
    return !key || (this.#view.snapshot?.export.available ?? []).includes(key);
  }

  /** 고른 나누는 기준 */
  get section() {
    // 더한 형식은 한 파일에 자료만 담는다.
    if (isAdded(this.format)) return null;
    return this.#choices.find((item) => nameOf(item) === this.by && this.#able(item)) ?? null;
  }

  /** 화면이 만드는 파일에만 묶은 모습을 담을 수 있다. */
  get #folds() {
    const { group, options } = this.#view;
    return options.exportLocal && Boolean(group?.active);
  }

  /** 다른 형식이 막혔으면 남은 첫 형식으로 바꾼다. */
  settle() {
    const { fileFormats: formats, options } = this.#view;
    if (options.exporting && !formats.includes(this.format)) this.format = formats[0] ?? null;
  }

  // ── 화면 ─────────────────────────────────────────────────────

  buildFormats() {
    const { options, t } = this.#view;
    const name = `omgr-format-${randomKey()}`;
    this.#formats = new Map();
    return h("fieldset", { className: "omgr-fieldset" }, h("legend", { text: t("exportFormat") }),
      h("div", { className: "omgr-choices" }, ...options.exporting.formats.map((format) => {
        const input = h("input", { type: "radio", name, value: format, "data-focus": `format:${format}`, on: { change: () => { this.format = format; this.#changed(); } } });
        const label = h("label", { className: "omgr-choice" }, input, h("span", { text: this.#view.formatLabel(format) }));
        this.#formats.set(format, { input, label });
        return label;
      })));
  }

  /** 대부분 기본값으로 충분하므로 접어 둔다. */
  buildOptions() {
    const { options, t } = this.#view;
    const field = (name, list, get, set) => {
      const control = h("select", { className: "omgr-input", "data-focus": `export-option:${name}`, on: { change: () => { set(control.value); this.#changed(); } } }, ...list.map(([value, text]) => h("option", { value, text })));
      // 앱이 정한 값이 목록에 없으면 그대로 보인다.
      if (!list.some(([value]) => value === get())) control.append(h("option", { value: get(), text: get() }));
      control.value = get();
      return h("label", { className: "omgr-field" }, h("span", { text: t(`option.${name}`) }), control);
    };
    const select = (name, values, get, set) => field(name, values.map((value) => [value, t(`${name}.${value === "\t" ? "tab" : value}`)]), get, set);
    const box = (name) => {
      const input = h("input", { type: "checkbox", "data-focus": `export-option:${name}`, on: { change: () => { this[name] = input.checked; this.#changed(); } } });
      input.checked = this[name];
      return h("label", { className: "omgr-choice" }, input, h("span", { text: t(`option.${name}`) }));
    };
    const group = (...items) => h("div", { className: "omgr-export-options" }, ...items);
    const choices = this.#choices;
    this.#boxes = {
      csv: group(
        select("encoding", ENCODINGS, () => this.csv.encoding, (value) => { this.csv.encoding = value; }),
        select("delimiter", DELIMITERS, () => this.csv.delimiter, (value) => { this.csv.delimiter = value; })),
      json: group(
        select("shape", shapesOf(options), () => this.json.shape, (value) => { this.json.shape = value; }),
        select("names", ["key", "title"], () => this.json.names, (value) => { this.json.names = value; })),
      header: box("header"), totals: box("totals"), grouped: box("grouped"), filter: box("filter"),
      by: choices.length === 0 ? null : field("by", [["", t("by.none")], ...choices.map((item) => [nameOf(item), t("by.each", { name: sectionTitle(item, this.#view) })])], () => this.by, (value) => { this.by = value; }),
      into: select("into", ["files", "sheets"], () => this.into, (value) => { this.into = value; }),
    };
    const { by, csv, filter, grouped, header, into, json, totals } = this.#boxes;
    return h("details", { className: "omgr-export-more" }, h("summary", { text: t("exportOptions") }),
      group(select("values", ["raw", "display"], () => this.values, (value) => { this.values = value; }), header, filter, totals, grouped),
      by && group(by, into),
      csv, json);
  }

  render() {
    const { fileFormats: formats } = this.#view;
    // 고르던 형식을 쓸 수 없게 됐으면 바꾼다.
    this.settle();
    const { format } = this;
    for (const [name, { input, label }] of this.#formats) {
      label.hidden = !formats.includes(name);
      input.checked = name === format;
    }
    const { by, csv, filter, grouped, header, into, json, totals } = this.#boxes;
    for (const option of by?.querySelectorAll("option") ?? []) {
      const item = this.#choices.find((choice) => nameOf(choice) === option.value);
      option.hidden = option.disabled = item !== undefined && !this.#able(item);
    }
    if (by && this.section === null) by.querySelector("select").value = "";
    csv.hidden = format !== "csv";
    json.hidden = format !== "json";
    const shape = json.querySelector("select");
    for (const option of shape.options) option.hidden = option.disabled = option.value === "tree" && this.section !== null;
    shape.value = this.#flat ? SHAPES[0] : this.json.shape;
    const plain = format === "json" || isAdded(format);
    header.hidden = format === "json";
    filter.hidden = format !== "xlsx";
    if (by) by.hidden = isAdded(format);
    // 화면의 글자는 더할 수 없고 JSON에는 자료만 담는다.
    totals.hidden = plain || this.values === "display" || !hasTotals(this.#view);
    grouped.hidden = plain || !this.#folds;
    into.hidden = format !== "xlsx" || this.section === null;
  }

  /** 값으로 나눈 파일에는 상위 행과 떨어진 하위 행이 생기므로 계층을 담지 않는다. 고른 구조는 기억해 둔다. */
  get #flat() {
    return this.json.shape === "tree" && this.section !== null;
  }

  /** 고르는 동안 함께 보일 안내 */
  notes(columns, count) {
    const { columnsByKey, options: { watermark }, t } = this.#view;
    const notes = [];
    if (this.format !== "xlsx" && watermark?.xlsx?.required) notes.push(t.error("EXPORT_WATERMARK"));
    const parts = this.partsText(count);
    if (parts) notes.push(parts);
    if (this.values === "raw" && !isAdded(this.format) && this.#view.tree?.hasRollup(columns)) notes.push(t("exportRollupBlank"));
    if (this.format === "json" && this.#flat) notes.push(t("exportTreeFlat"));
    if (this.format === "csv" && columns.some((key) => columnsByKey.get(key)?.import?.rule.identifier)) notes.push(t("exportIdentifiers"));
    return notes;
  }

  /** «100,000행씩 파일 12개로 나눠 ZIP 하나로 받습니다.» 나누지 않으면 빈 글자다. */
  partsText(count) {
    const { options, t } = this.#view;
    const { section, format } = this;
    if (section) return t(this.#into === "sheets" ? "exportSheetsBy" : "exportFilesBy", { name: sectionTitle(section, this.#view) });
    const split = isAdded(format) ? null : options.exporting?.split;
    if (!split || count === null) return "";
    const rows = format === "xlsx" ? Math.min(split.rows, SHEET_ROWS) : split.rows;
    const parts = Math.ceil(count / rows);
    return parts < 2 ? "" : t(this.#into === "sheets" ? "exportSheetsSplit" : "exportFilesSplit", { rows, count: parts });
  }

  /** 시트로 나누는 것은 엑셀에서만 된다. */
  get #into() {
    if (this.format !== "xlsx") return "files";
    return this.section ? this.into : this.#view.options.exporting.split?.into ?? "files";
  }

  /** 서버나 파일 엔진에 함께 넘길 것. 켜지 않은 것은 넣지 않는다. */
  request(reason) {
    const { csv, format, header, json, section, values } = this;
    const { exporting, group } = { exporting: this.#view.options.exporting, group: this.#view.group };
    const { basis, keep } = exporting;
    const added = isAdded(format);
    const split = added ? null : exporting.split;
    const options = { header, ...(added ? {} : format === "csv" ? { csv } : format === "json" ? { json: this.#flat ? { ...json, shape: SHAPES[0] } : json } : { xlsx: { keep: { ...keep, ...(this.filter || keep.filter !== undefined ? { filter: this.filter } : {}) } } }) };
    const plan = split || section ? { ...(split ?? { rows: SHEET_ROWS }), into: this.#into, ...(section ? { by: section } : {}) } : null;
    return {
      format, values, options, basis, ...(plan ? { split: plan } : {}),
      ...(this.totals && !added && format !== "json" && values === "raw" && hasTotals(this.#view) ? { totals: true } : {}),
      ...(this.grouped && !added && format !== "json" && this.#folds ? { grouped: group.by.map(({ key, unit }) => ({ key, unit })) } : {}),
      ...(reason ? { reason } : {}),
    };
  }

  // ── 프리셋 ───────────────────────────────────────────────────

  /** 프리셋에 담을 설정. 행의 값과 내보내는 이유는 담지 않는다. */
  get settings() {
    const { by, csv, filter, format, grouped, header, into, json, totals, values } = this;
    return structuredClone({ format, values, header, totals, grouped, filter, by, into, csv, json });
  }

  /** 프리셋을 쓴다. 알 수 없는 것은 지금 값으로 두고 쓰지 못한 것의 수를 돌려준다. */
  adopt(settings) {
    this.reset();
    let lost = 0;
    const take = (name, good) => {
      if (settings[name] === undefined) return;
      if (good(settings[name])) this[name] = structuredClone(settings[name]);
      else lost += 1;
    };
    const flag = (value) => typeof value === "boolean";
    const texts = (value) => typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((item) => ["string", "number", "boolean"].includes(typeof item));
    take("format", (value) => this.#view.fileFormats.includes(value));
    take("values", (value) => ["raw", "display"].includes(value));
    for (const name of ["header", "totals", "grouped", "filter"]) take(name, flag);
    take("by", (value) => value === "" || this.#choices.some((item) => nameOf(item) === value));
    take("into", (value) => ["files", "sheets"].includes(value));
    take("csv", texts);
    take("json", (value) => texts(value) && shapesOf(this.#view.options).includes(value.shape));
    this.settle();
    return lost;
  }

  /** 고른 형식으로 만들 수 있는지. 만들기 전에 막는 것만 본다. */
  check() {
    if (this.#view.options.exporting && !this.format) throw new OmgrError("EXPORT_DENIED");
  }
}
