// 집계 행과 고른 셀의 통계. 더하는 일은 서버와 같은 Rust 코드가 맡는다.

import { cellText } from "./cell-kinds.js";
import { LINK } from "./formula-links.js";
import { plain } from "./sources.js";

/** 고른 행이 잇달아 바뀔 때 서버에 묻기 전에 기다리는 시간(ms) */
const PAUSE = 150;
/** 통계를 내는 셀의 수. 끌 때마다 다시 세므로 한도를 둔다. */
const CELL_LIMIT = 100_000;

/** 통화나 단위를 알 수 없는 숫자의 표시 형식 */
const PLAIN = { key: "", type: "number", format: { kind: "number", maximumFractionDigits: 10 } };

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** 숫자로 셀 값. 숫자처럼 생긴 글자는 세지 않는다. */
function numeric(value) {
  if (typeof value !== "number" && typeof value !== "bigint") return null;
  return plain(value);
}

/** 그 값의 통화. 통화가 아니면 빈 글자다. */
export function unitOf({ cell, format }, row, { currencyKey }, region) {
  if (currencyKey) return String(row?.[currencyKey] ?? "");
  if (cell?.kind === "money") {
    if (typeof cell.currency === "string") return cell.currency;
    try {
      return String(cell.currency({ row }) ?? "");
    } catch {
      return "?";
    }
  }
  return format?.style === "currency" ? format.currency ?? region?.currency ?? "" : "";
}

/** 표본에서 정한 표시 형식. 평균은 소수 둘째 자리까지 보인다. */
export function totalText(column, name, value, row, view) {
  if (name === "count") return new Intl.NumberFormat(view.options.region?.number ?? view.options.locale).format(value);
  if (name !== "avg") return cellText(column, value, row, view.cellContext);
  const { format, cell } = column;
  const rounded = Number(value.toFixed(format?.style === "percent" ? 4 : 2));
  const digits = (given = 0) => Math.max(given, 2);
  if (isObject(format) && format.kind === "number") {
    return cellText({ ...column, format: { ...format, maximumFractionDigits: digits(format.maximumFractionDigits) } }, rounded, row, view.cellContext);
  }
  if (cell?.kind === "number") return cellText({ ...column, cell: { ...cell, digits: null } }, rounded, row, view.cellContext);
  return cellText(column, rounded, row, view.cellContext);
}

export class Totals {
  #view;
  #sum;
  /** 서버가 응답에 실은 검색 결과의 집계 */
  #served = null;
  /** 브라우저 처리 표에서 계산해 둔 검색 결과의 집계 */
  #result = { sign: null, values: null };
  #picked = { sign: null, values: null, note: null };
  /** 원본 전체의 집계 */
  #all = { sign: null, values: null };
  #asking = null;
  #timer = null;
  #controller = null;
  /** 저장한 뒤 검색 결과의 집계를 다시 받는 요청 */
  #renewing = null;
  /** 자료가 바뀔 때마다 는다. */
  #version = 0;
  /** 조회 조건과 관계없이 원본이 바뀌었을 수 있을 때마다 는다. */
  #data = 0;
  #asked = null;

  /** `totalsOf(Float64Array)`는 Rust의 함수다. */
  constructor(view, totalsOf) {
    this.#view = view;
    this.#sum = (numbers) => JSON.parse(totalsOf(Float64Array.from(numbers)));
  }

  get #option() {
    return this.#view.options.aggregates;
  }

  /** 볼 수 있고 가리지 않은 열만 센다. */
  get #columns() {
    const { access, snapshot } = this.#view;
    return Object.keys(this.#option.columns).filter((key) => snapshot.columns.includes(key) && !access.masked(null, key));
  }

  dispose() {
    clearTimeout(this.#timer);
    this.#controller?.abort();
    this.#renewing?.abort();
    this.#asking?.abort();
  }

  /** 새 결과를 받았다. 조건이나 쪽만 바꾼 조회라면 원본 전체의 집계는 그대로다. */
  adopt(aggregates) {
    this.#renewing?.abort();
    this.#served = isObject(aggregates) ? aggregates : null;
    const asked = JSON.stringify(this.#view.asked);
    this.touch({ whole: this.#asked === asked });
    this.#asked = asked;
  }

  /** 자료가 바뀌어 앞서 계산한 것을 쓸 수 없다. */
  touch({ whole = true } = {}) {
    this.#version += 1;
    if (whole) this.#data += 1;
    this.#view.host[LINK]?.changed();
  }

  forget() {
    this.dispose();
    this.#served = null;
    this.#all = { sign: null, values: null };
    this.#result = { sign: null, values: null };
    this.#picked = { sign: null, values: null, note: null };
    this.touch();
  }

  /** 값을 저장했다. 서버가 계산하는 집계는 다시 받아야 한다. */
  stored() {
    this.touch();
    const { options } = this.#view;
    // 집계하지 않는 열을 고쳐도 조건에서 벗어난 행이 있을 수 있다.
    if (options.local || !this.#option) return;
    // 저장한 행이 보던 자리에서 옮겨 가지 않도록 집계만 다시 받는다.
    if (options.aggregate) this.#renew();
    else this.#view.refreshQuietly();
  }

  async #renew() {
    this.#renewing?.abort();
    const controller = new AbortController();
    this.#renewing = controller;
    const { page, pageSize, ...query } = this.#view.asked;
    try {
      const answer = await this.#view.options.aggregate({ query, excludedKeys: [], columns: this.#columns }, { signal: controller.signal });
      if (controller.signal.aborted) return;
      this.adopt(answer);
    } catch {
      if (controller.signal.aborted) return;
      // 낡은 합계를 맞는 값처럼 두지 않는다.
      this.adopt(null);
    }
    this.#view.commit();
  }

  /** 받은 행으로 계산한다. 통화가 섞인 열은 이름만 남기고, `samples`에는 열마다 값을 낸 첫 행을 담는다. */
  #compute(rows, keyOf = () => null) {
    const { access, columnsByKey, options } = this.#view;
    const values = {};
    const samples = {};
    const mixed = [];
    for (const key of this.#columns) {
      const column = columnsByKey.get(key);
      const units = new Set();
      const numbers = [];
      let hidden = false;
      let sample = null;
      for (const row of rows) {
        hidden ||= access.masked(keyOf(row), key);
        const value = numeric(row[key]);
        if (value === null) continue;
        numbers.push(value);
        sample ??= row;
        units.add(unitOf(column, row, this.#option, options.region));
      }
      if (hidden) continue;
      if (units.size > 1) mixed.push(key);
      else {
        values[key] = this.#sum(numbers);
        samples[key] = sample;
      }
    }
    return { values, mixed, samples };
  }

  /** 서버가 센 열의 표시 형식을 정할 행. 받은 행의 통화가 갈리면 무엇의 합계인지 모르므로 `null`이다. */
  #sampleOf(column) {
    const { options, rows } = this.#view;
    let [first, unit] = [null, null];
    for (const row of rows.received()) {
      if (!row || numeric(row[column.key]) === null) continue;
      const own = unitOf(column, row, this.#option, options.region);
      first ??= row;
      unit ??= own;
      if (unit !== own) return null;
    }
    return first ?? {};
  }

  /** 통화가 갈릴 수 있으면 행을 모두 보고, 아니면 Rust 표가 바로 센다. */
  #local(request, pick) {
    const { source, options, columnsByKey } = this.#view;
    const varies = this.#option.currencyKey || this.#columns.some((key) => typeof columnsByKey.get(key).cell?.currency === "function");
    const added = source.pending;
    if (!varies && added.length === 0) return { values: source.totals({ columns: this.#columns, ...request }) ?? {}, mixed: [] };
    return this.#compute([...added, ...source.resultRows(this.#view.snapshot.total ?? 0)].filter(pick), (row) => row[options.rowKey]);
  }

  #whole() {
    const { options, snapshot } = this.#view;
    if (!options.local) return this.#served ? { values: this.#served, mixed: [] } : { note: "totalsMissing" };
    if (!["ready", "empty", "noMatch"].includes(snapshot.status)) return this.#result.values ?? { values: {}, mixed: [] };
    const sign = JSON.stringify([this.#version, this.#columns, snapshot.asked ?? snapshot.query]);
    if (this.#result.sign !== sign) this.#result = { sign, values: this.#local({}, () => true) };
    return this.#result.values;
  }

  /** 조건과 관계없이 볼 수 있는 원본 전체. 서버 처리 표는 `aggregate`에 묻는다. */
  #every() {
    const { options, snapshot, source } = this.#view;
    const sign = JSON.stringify([options.local ? this.#version : this.#data, this.#columns]);
    if (this.#all.sign === sign) return this.#all.values;
    const set = (values) => {
      this.#all = { sign, values };
      return values;
    };
    if (options.local) return ["ready", "empty", "noMatch"].includes(snapshot.status) ? set(this.#compute(source.known, (row) => row[options.rowKey])) : this.#all.values ?? {};
    if (!options.aggregate) return set({ note: "totalsUnloaded" });
    this.#asking?.abort();
    this.#asking = new AbortController();
    const { signal } = this.#asking;
    const query = { search: "", filters: {}, condition: null, sort: [] };
    options.aggregate({ query, excludedKeys: [], columns: this.#columns, scope: "all" }, { signal }).then((answer) => (isObject(answer) ? { values: answer, mixed: [] } : { note: "totalsFailed" }), () => ({ note: "totalsFailed" })).then((values) => {
      if (signal.aborted || this.#all.sign !== sign) return;
      this.#all = { sign, values };
      this.#view.commit();
    });
    return set({ note: "totalsLoading" });
  }

  /** 지금까지 불러와 화면이 가진 행 */
  #loaded() {
    const { rows, options, source, snapshot } = this.#view;
    // 브라우저 처리 표는 화면에 그린 곳까지를 불러온 것으로 본다.
    return this.#compute(options.local && options.paging !== "pages" ? source.resultRows(snapshot.total ?? 0).slice(0, rows.store.reached) : rows.received(), (row) => row[options.rowKey]);
  }

  #page() {
    const { rows, options } = this.#view;
    return this.#compute(rows.received(), (row) => row[options.rowKey]);
  }

  /** 고른 행의 집계. 다 받지 않았으면 서버에 묻고 그동안 `loading`이다. */
  #selected() {
    const { core, rows, options, snapshot } = this.#view;
    const { all, keys } = core.json("state").selection;
    if (snapshot.status === "loading") return this.#picked.values ?? {};
    if (snapshot.selectedCount === 0) return { empty: true };
    const { page, pageSize, ...query } = snapshot.asked ?? snapshot.query;
    const sign = JSON.stringify([this.#version, all, keys, this.#columns, query]);
    if (this.#picked.sign === sign) return this.#picked.values;
    clearTimeout(this.#timer);
    this.#controller?.abort();
    const set = (values) => {
      this.#picked = { sign, values };
      return values;
    };
    const chosen = new Set(keys);
    if (options.local) {
      const pick = (row) => chosen.has(row[options.rowKey]) !== all;
      return set(this.#local(all ? { excludedKeys: keys } : { keys }, pick));
    }
    if (!all && keys.every((key) => rows.has(key))) return set(this.#compute(keys.map((key) => rows.rowOf(key)), (row) => row[options.rowKey]));
    if (all && keys.length === 0 && this.#served) return set({ values: this.#served, mixed: [] });
    if (!options.aggregate) return set({ note: "totalsUnloaded" });
    this.#ask(sign, { query, ...(all ? { excludedKeys: keys } : { keys }), columns: this.#columns });
    return set({ note: "totalsLoading" });
  }

  #ask(sign, request) {
    const controller = new AbortController();
    this.#controller = controller;
    const { signal } = controller;
    this.#timer = setTimeout(async () => {
      let values;
      try {
        const answer = await this.#view.options.aggregate(request, { signal });
        values = isObject(answer) ? { values: answer, mixed: [] } : { note: "totalsFailed" };
      } catch {
        values = { note: "totalsFailed" };
      }
      if (signal.aborted || this.#picked.sign !== sign) return;
      this.#picked = { sign, values };
      this.#view.commit();
    }, PAUSE);
  }

  #textOf(column, name, value, counted) {
    const sample = counted ?? this.#sampleOf(column);
    return sample ? totalText(column, name, value, sample, this.#view) : totalText(PLAIN, name, value, {}, this.#view);
  }

  /** 그릴 집계 행. 범위의 이름을 함께 적어 무엇의 합계인지 알게 한다. */
  rows() {
    const { edits, snapshot, columnsByKey, t } = this.#view;
    if (!this.#option || !snapshot || snapshot.status === "denied" || snapshot.columns.length === 0) return [];
    const { scopes, position, columns } = this.#option;
    const unsaved = (edits?.counts.rows ?? 0) > 0;
    const names = ["sum", "avg", "min", "max", "count"].filter((name) => Object.values(columns).some((list) => list.includes(name)));
    return scopes.flatMap((scope) => {
      const found = { all: () => this.#every(), result: () => this.#whole(), loaded: () => this.#loaded(), page: () => this.#page(), selected: () => this.#selected() }[scope]();
      return names.map((name, at) => {
        const cells = {};
        for (const key of this.#columns) {
          if (!columns[key].includes(name)) continue;
          const column = columnsByKey.get(key);
          const value = found.values?.[key]?.[name];
          cells[key] = found.mixed?.includes(key) ? t("totalsMixed") : typeof value === "number" ? this.#textOf(column, name, value, found.samples?.[key]) : "—";
        }
        return { id: `omgr:${scope}:${name}`, position, label: `${t(`totals.${scope}`)} ${t(`totals.${name}`)}`, note: at > 0 ? "" : found.note ? t(found.note) : unsaved ? t("totalsSaved") : "", missing: Boolean(found.note), cells };
      });
    });
  }

  /**
   * 그 행들의 집계를 이름마다 `{ name, cells, values }`로 돌려준다. 인쇄와 파일에 쓴다.
   * `blank(row, column)`이 참인 셀이 하나라도 있는 열은 뺀다. 남은 합으로 막은 값을 짐작할 수 있다.
   */
  summary(rows, blank = () => false) {
    if (!this.#option || rows.length === 0) return [];
    const { columnsByKey, options: { rowKey }, t } = this.#view;
    const { columns } = this.#option;
    const { values, mixed, samples } = this.#compute(rows, (row) => row[rowKey]);
    const keys = this.#columns.filter((key) => (values[key] || mixed.includes(key)) && !rows.some((row) => blank(row, key)));
    return ["sum", "avg", "min", "max", "count"].filter((name) => keys.some((key) => columns[key].includes(name))).map((name) => {
      const found = keys.filter((key) => columns[key].includes(name));
      return {
        name,
        cells: Object.fromEntries(found.map((key) => [key, mixed.includes(key) ? t("totalsMixed") : values[key][name] === null ? "—" : totalText(columnsByKey.get(key), name, values[key][name], samples[key] ?? rows[0], this.#view)])),
        values: Object.fromEntries(found.filter((key) => !mixed.includes(key)).map((key) => [key, values[key][name]])),
      };
    });
  }

  /** 고른 셀의 합계, 평균, 최댓값과 최솟값. 낼 수 없으면 까닭이나 빈 글자다. */
  cellText() {
    const { cells, rows, columns, columnsByKey, access, edits, options, t } = this.#view;
    const { areas, count } = cells.snapshot;
    if (count < 2 || count > CELL_LIMIT) return "";
    const numbers = [];
    const units = new Set();
    const seen = areas.length > 1 ? new Set() : null;
    let first = null;
    let same = true;
    for (const { top, left, bottom, right } of areas) {
      const names = columns.visible.slice(left, right + 1).map((key) => columnsByKey.get(key)).filter((column) => column.type === "number" && !column.import?.rule.identifier);
      if (names.length === 0) continue;
      for (let number = top; number <= bottom; number += 1) {
        const { key, row: stored } = rows.entry(number) ?? {};
        if (!stored) return t("totalsUnloaded");
        // 화면에 보이는 값, 곧 복사하면 나갈 값으로 센다.
        const row = edits?.shown(key, stored) ?? stored;
        for (const column of names) {
          const id = seen && `${number}:${column.key}`;
          if (seen?.has(id) || access.masked(key, column.key)) continue;
          seen?.add(id);
          const value = numeric(row[column.key]);
          if (value === null) continue;
          numbers.push(value);
          units.add(unitOf(column, row, options.aggregates ?? {}, options.region));
          first ??= { column, row };
          same &&= first.column === column;
        }
      }
    }
    if (numbers.length < 2 || units.size > 1) return "";
    const totals = this.#sum(numbers);
    return ["sum", "avg", "max", "min"].map((name) => `${t(`totals.${name}`)} ${totalText(same ? first.column : PLAIN, name, totals[name], first.row, this.#view)}`).join(" · ");
  }
}
