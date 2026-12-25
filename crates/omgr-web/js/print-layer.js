// 인쇄. 대상을 확인하고 행을 모아 인쇄할 문서를 만든다. 화면의 권한은 미리 거르는 것이고 서버가 다시 확인해야 한다.

import { askApproval } from "./approval.js";
import { codeOf, isAccessCode, OmgrError, randomKey } from "./core.js";
import { isHeadingKey } from "./group-text.js";
import { CHART, VIEW } from "./link.js";
import { readSetup } from "./options-print.js";
import { outline } from "./outline.js";
import { PrintDialog } from "./print-dialog.js";
import { PrintPage } from "./print-page.js";
import { PrintPart } from "./print-part.js";
import { REASON_LIMIT } from "./reveal.js";
import { factsOf } from "./watermark.js";

/** 예상 쪽수를 셈할 때 재는 행의 수 */
const SAMPLE = 100;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const stopped = () => new DOMException("cancelled", "AbortError");

/**
 * 모은 표로 문서를 만든다. `finish(info)`는 다시 확인하고 인쇄 창을 열거나 앱의 함수에 넘긴 뒤 쪽의 수로 이행한다. 그만뒀으면 null이다.
 * `signal()`은 지금 실행의 신호다. `hold`와 `release`는 만든 문서를 맡기고 치운다.
 */
async function layOut(view, parts, { setup, facts = parts[0].texts.facts, mark = parts[0].texts.mark, title = parts[0].texts.title, newPages = [], titles = [], place = null, signal, hold, release }) {
  const { print: output } = view.options.printing;
  const made = await Promise.all(parts.map((part, at) => part.make(setup, { alone: parts.length === 1, newPage: newPages[at], title: titles[at] })));
  if (signal().aborted) throw stopped();
  const owns = parts.length > 1 ? parts.map(({ texts }) => texts.mark && { mark: texts.mark, facts: texts.facts }) : [];
  const page = new PrintPage(view, { parts: made, setup, name: title || view.options.label, facts, mark, owns, place });
  hold(page);
  try {
    await page.settle();
    if (signal().aborted) throw stopped();
    // 글꼴과 그림을 기다리는 사이에 볼 수 없게 된 것을 미리보기에 띄우지 않는다.
    if (parts.some((part) => part.stale())) throw new OmgrError("PRINT_SCOPE_CHANGED");
    if (setup.scale === "page" && page.result.pages > 1) throw new OmgrError("PRINT_TOO_SMALL");
  } catch (error) {
    release(page);
    throw error;
  }
  let gone;
  const closed = new Promise((resolve) => { gone = resolve; });
  const drop = () => {
    release(page);
    gone();
  };
  const finish = async (info) => {
    const { pages } = page.result;
    try {
      for (const part of parts) await part.verify();
      // 앞의 표를 확인하는 사이에 뒤의 표가 바뀌었을 수 있다.
      if (parts.some((part) => part.stale())) throw new OmgrError("PRINT_SCOPE_CHANGED");
      if (!output) page.print(drop);
    } catch (error) {
      drop();
      throw error;
    }
    if (output) {
      const { html } = page;
      drop();
      const now = signal();
      await output({ html, ...info, pages, setup: structuredClone(setup) }, { signal: now });
      if (now.aborted) return null;
    }
    for (const part of parts) part.done(pages);
    return pages;
  };
  return { page, closed, finish };
}

/**
 * 여러 표를 한 문서로 인쇄한다. `list`는 표이거나 `{ grid, newPage, title, scope, columns, reason }`이다.
 * 용지, 머리글과 바닥글은 첫 표의 설정을 따르고 `options`로 바꾼다. `{ count, pages, excluded }`로 이행한다.
 */
export async function printGrids(list, options = {}) {
  const bad = (path) => new OmgrError("OPTION_INVALID", path);
  if (!Array.isArray(list) || list.length === 0) throw bad("grids");
  if (!isObject(options)) throw bad("options");
  const { title = null, signal: given = null, ...setting } = options;
  const items = list.map((item, at) => {
    const { grid, ...rest } = typeof item?.[VIEW] === "function" ? { grid: item } : item ?? {};
    const view = grid?.[VIEW]?.();
    if (!view) throw bad(`grids[${at}]`);
    return { view, ...rest };
  });
  if (new Set(items.map(({ view }) => view)).size !== items.length) throw bad("grids");
  const [{ view }] = items;
  if (!view.options.printing) throw new OmgrError("FEATURE_NOT_CONNECTED");
  const setup = readSetup(setting, view.options.printing.setup, "");
  const signal = given ?? new AbortController().signal;
  const parts = [];
  for (const { view: { printer }, scope, columns, reason } of items) {
    const part = await printer.gather({ scope, columns, reason, setup }, signal);
    if (part === null) return null;
    parts.push(part);
  }
  const { locale } = view.options;
  const count = parts.reduce((sum, part) => sum + part.count, 0);
  const marks = parts.map(({ texts }) => texts.mark).filter(Boolean);
  const name = title ?? parts[0].texts.title;
  let made = null;
  const release = (page) => {
    page.dispose();
    made = null;
  };
  made = await layOut(view, parts, {
    setup, title: name, signal: () => signal, hold: () => {}, release, newPages: items.map(({ newPage = false }) => newPage === true), titles: items.map((item) => item.title ?? null),
    // 쪽의 조건과 건수는 문서에 든 표 모두의 것이다. 꼭 넣을 워터마크는 그 표가 놓인 쪽마다 따로 넣는다.
    facts: { ...parts[0].texts.facts, title: name, filters: [...new Set(parts.map(({ texts }) => texts.facts.filters).filter(Boolean))].join(" / "), count: count.toLocaleString(locale) },
    mark: marks.find(({ required }) => required) ?? marks[0] ?? null,
  });
  const pages = await made.finish({ title: name, count, columns: parts.map((part) => part.columns).flat() });
  return pages === null ? null : { count, pages, excluded: parts.reduce((sum, part) => sum + part.excluded, 0) };
}

export class PrintLayer {
  #view;
  #dialog;
  #work = null;
  /** 인쇄 창에 넘긴 문서. 창을 닫으면 치운다. */
  #page = null;
  /** 미리보기로 준비한 것 */
  #ready = null;

  constructor(view) {
    this.#view = view;
    this.#dialog = new PrintDialog(view, this);
  }

  get #options() {
    return this.#view.options.printing;
  }

  get rule() {
    return this.#view.egress("print");
  }

  /** 브라우저에서 한 번에 인쇄할 수 있는 행의 수 */
  get max() {
    return Math.min(this.#options.maxRows, this.rule.max);
  }

  /** 고를 수 있는 열. 앱이 정한 인쇄용 열이 앞에 오고, 화면에 놓인 나머지 열이 뒤를 잇는다. */
  get columns() {
    const { columns, columnsByKey, snapshot } = this.#view;
    return [...new Set([...this.#options.order ?? [], ...columns.visible])].map((key) => columnsByKey.get(key)).filter((column) => column.printable && snapshot.columns.includes(column.key));
  }

  /** 고르지 않았을 때 인쇄하는 열 */
  get usual() {
    const { order } = this.#options;
    return order ? this.columns.filter(({ key }) => order.includes(key)) : this.columns;
  }

  /** 함께 인쇄할 수 있는 차트들. 열려 있고 그린 것만이고, 하나도 없으면 null이다. */
  get chart() {
    const { host } = this.#view;
    const list = (host[CHART] ?? host.closest("omgr-pivot")?.[CHART])?.printed ?? [];
    return list.length > 0 ? list : null;
  }

  /** 표의 내용을 인쇄할지. 차트만 고르면 열과 행이 없어도 된다. */
  #parted({ content }) {
    const { chart } = this;
    return { table: content !== "chart" || !chart, chart: content === "table" ? null : chart };
  }

  /** 그 범위의 요청. 인쇄할 수 없으면 까닭을 던진다. */
  request(scope, cells = null) {
    const { core } = this.#view;
    if (!this.#options) throw new OmgrError("FEATURE_NOT_CONNECTED");
    if (!this.rule.allowed || this.#view.access.blocks("print")) throw new OmgrError("PRINT_DENIED");
    if (cells?.keys === null) throw new OmgrError("PRINT_UNLOADED");
    const request = core.json("printRequest", JSON.stringify({ scope, keys: cells?.keys ?? [] }));
    // 가진 자료에서 바로 셀 수 있다.
    if (request.count === null && this.#view.options.local) request.count = this.#view.source.exportRows(request).length;
    return request;
  }

  /** 예상 쪽수. 받은 행의 높이로 가늠하고, 가진 행이 없으면 null이다. */
  estimate({ request, columns, setup }) {
    const { options, rows: layer, source } = this.#view;
    if (request.count === null || columns.length === 0) return null;
    let rows;
    if (options.local && (request.count <= SAMPLE || this.#options.breakBefore) && request.count <= this.max) rows = source.exportRows(request);
    else rows = layer.received().filter((row) => !isHeadingKey(row[options.rowKey])).slice(0, SAMPLE);
    if (rows.length === 0) return null;
    // 인쇄하지 않을 행과 셀은 견본에도 넣지 않는다. 가진 자료가 전부면 남은 행이 곧 대상이다.
    const whole = options.local && rows.length === request.count;
    const { allows, blank } = this.#limits();
    rows = rows.slice(0, request.count).filter(allows);
    if (rows.length === 0) return null;
    const count = whole ? rows.length : request.count;
    if (this.#parted(setup).table === false) return { pages: 1, factor: 1, across: 1 };
    const { title, note, facts } = this.#texts(count);
    const part = new PrintPart(this.#view, { columns, lines: rows.map((row) => ({ kind: "row", row })), count, setup, title, note, blank });
    const page = new PrintPage(this.#view, { parts: [part], setup, name: title, facts });
    const { result } = page;
    page.dispose();
    return result;
  }

  open(source = "user") {
    this.#allowed(source);
    this.#dialog.open();
  }

  /** 권한이나 자료가 바뀌었다. 더 인쇄할 수 없으면 하던 일을 멈춘다. */
  refresh() {
    const { snapshot, permitted } = this.#view;
    if (!this.#options || (permitted.print && snapshot.status !== "denied" && this.rule.allowed)) {
      // 보고 있던 쪽이 지금 볼 수 있는 자료와 다르면 치운다.
      if (this.#ready?.stale()) this.#dialog.outdated();
      return;
    }
    this.stop();
    this.#dialog.close();
    this.#drop();
  }

  stop() {
    this.#work?.abort();
    this.#work = null;
  }

  dispose() {
    this.stop();
    this.#dialog.close();
    this.#drop();
  }

  /** 미리보기를 치운다. */
  leave() {
    if (!this.#ready) return;
    this.#ready = null;
    this.#drop();
  }

  #drop() {
    this.#ready = null;
    this.#page?.dispose();
    this.#page = null;
  }

  #release(page) {
    if (this.#page === page) {
      this.#page = null;
      this.#ready = null;
    }
    page.dispose();
  }

  #allowed(source) {
    try {
      const { snapshot, permitted } = this.#view;
      if (!this.#options) throw new OmgrError("FEATURE_NOT_CONNECTED");
      if (snapshot.status === "denied") throw new OmgrError("ACCESS_DENIED");
      if (!permitted.print || !this.rule.allowed || this.#view.access.blocks("print")) throw new OmgrError("PRINT_DENIED");
    } catch (error) {
      this.#refused(error, { source });
      throw error;
    }
  }

  #refused(error, detail) {
    const code = codeOf(error);
    if (code === "FEATURE_NOT_CONNECTED") return;
    this.#view.audit.record("print", isAccessCode(code) || ["PRINT_DENIED", "PRINT_LIMIT", "PRINT_APPROVAL_REQUIRED"].includes(code) ? "denied" : "failed", { ...detail, code });
  }

  /** 앱이 화면 없이 부른다. */
  async print(given = {}) {
    return this.run(this.#choice(given), { source: "api" });
  }

  /** 여러 표를 묶은 문서에 넣을 것을 모은다. */
  async gather({ setup, ...given }, signal) {
    const choice = { ...this.#choice(Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined))), setup };
    const detail = { source: "api", scope: choice.scope, ...(choice.reason && this.rule.reason !== "none" ? { reason: choice.reason } : {}) };
    try {
      return await this.collect(choice, { signal: () => signal, source: "api", detail, progress: () => {} });
    } catch (error) {
      if (!signal.aborted) this.#refused(error, detail);
      throw error;
    }
  }

  #choice(given) {
    if (!isObject(given)) throw new OmgrError("OPTION_INVALID", "options");
    this.#allowed("api");
    const { scope = "all", columns: names = null, reason = "", server = false } = given;
    const known = this.columns;
    if (!this.#options.scopes.includes(scope)) throw new OmgrError("OPTION_INVALID", "scope");
    if (names !== null && !(Array.isArray(names) && names.every((name) => known.some(({ key }) => key === name)))) throw new OmgrError("OPTION_INVALID", "columns");
    if (server && !this.#options.send) throw new OmgrError("FEATURE_NOT_CONNECTED");
    if (typeof reason !== "string" || reason.length > REASON_LIMIT) throw new OmgrError("OPTION_INVALID", "reason");
    const cells = scope === "cells" ? this.#view.cells.spread() : null;
    const chosen = names ?? cells?.columns ?? this.usual.map(({ key }) => key);
    return {
      scope, cells, server, reason: reason.trim(), setup: readSetup(given, this.#options.setup, ""),
      columns: names ? names.map((name) => known.find(({ key }) => key === name)) : known.filter(({ key }) => chosen.includes(key)),
    };
  }

  /**
   * 고른 것을 인쇄한다. 인쇄 창을 열었으면 `{ count, pages, excluded }`, 서버에 맡겼으면 `{ count, jobId }`,
   * 앱이 막았거나 그만뒀으면 null로 이행한다. `progress({ done, total })`는 행을 받는 동안 부른다.
   */
  run(choice, options) {
    return this.#carry(choice, options, (made) => made.finish());
  }

  /** 인쇄할 쪽을 `place`에 만들어 보인다. `{ page, count, excluded, finish }`로 이행한다. 앱이 막았거나 그만뒀으면 null이다. */
  preview(choice, place, options) {
    return this.#carry({ ...choice, place }, options, (made) => {
      this.#ready = made;
      return made;
    });
  }

  /** 미리 본 쪽을 그대로 인쇄한다. */
  finish(choice, options) {
    const ready = this.#ready;
    return this.#carry(choice, options, (_, signal) => ready.finish(signal), true);
  }

  async #carry(choice, { source = "user", progress = () => {}, work = new AbortController() } = {}, then, kept = false) {
    this.stop();
    this.#work = work;
    const { signal } = work;
    const detail = { source, scope: choice.scope, ...(choice.reason && this.rule.reason !== "none" ? { reason: choice.reason } : {}) };
    try {
      // 준비한 문서는 뒤의 실행이 마저 인쇄하거나 다시 나눈다. 그때 신호를 넘겨받는다.
      const turn = { signal };
      const made = kept ? true : await this.#print(choice, { signal: () => turn.signal, turn, source, detail, progress });
      if (signal.aborted || made === null) return null;
      const result = await then(made, signal);
      return signal.aborted ? null : result;
    } catch (error) {
      if (signal.aborted) return null;
      this.#refused(error, detail);
      throw error instanceof OmgrError ? error : new OmgrError(codeOf(error), null, { cause: error });
    } finally {
      if (this.#work === work) this.#work = null;
    }
  }

  /**
   * 대상과 권한을 확인하고 인쇄할 행을 모은다. 앱이 막았으면 null, 서버에 맡겼으면 `{ jobId, count }`다.
   * 아니면 `{ count, excluded, make(setup, options), verify(), stale(), done(pages) }`로 이행한다.
   */
  async collect(choice, { signal: current, source, detail, progress }) {
    // 미리보기는 준비한 뒤 다른 실행에서 마저 인쇄한다.
    let signal = current();
    const { scope, cells, server, reason } = choice;
    const { options } = this.#view;
    let { columns } = choice;
    const { table: tabled, chart } = this.#parted(choice.setup);
    if (tabled && columns.length === 0) throw new OmgrError("PRINT_NO_COLUMNS");
    if (this.rule.reason === "required" && reason === "") throw new OmgrError("PRINT_REASON_REQUIRED");
    if (!server) this.#view.settleFormulas(source);
    const request = this.request(scope, cells);
    const sign = this.#sign(columns);
    let approval = {};
    const { count: known, ...where } = request;
    /** 서버에 보낼 내용. 서버가 줄인 열과 받은 승인을 따른다. */
    const asked = () => ({ ...where, columns: columns.map(({ key }) => key), ...(detail.reason ? { reason: detail.reason } : {}), ...approval });
    const limit = server ? this.rule.max : this.max;
    const within = (count) => {
      if (count !== null && count > limit) throw new OmgrError("PRINT_LIMIT");
    };
    if (tabled) within(known);
    let count = known;
    /** 서버가 뺀 행의 수 */
    let removed = 0;
    /** 서버의 판정. 열과 건수가 줄었을 수 있다. 돌려준 글자가 같으면 판정이 그대로다. */
    const confirm = async () => {
      if (!this.#options.check) return "";
      const answer = await this.#options.check(asked(), { signal });
      if (signal.aborted) throw stopped();
      if (!isObject(answer) || !isCount(answer.count) || !(answer.columns === undefined || Array.isArray(answer.columns))) throw new OmgrError("RESPONSE_INVALID");
      if (answer.columns) columns = columns.filter(({ key }) => answer.columns.includes(key));
      count = answer.count;
      removed = isCount(answer.excluded) ? answer.excluded : 0;
      if (columns.length === 0) throw new OmgrError("PRINT_NO_COLUMNS");
      if (count === 0) throw new OmgrError("PRINT_NO_ROWS");
      within(count);
      return JSON.stringify([count, removed, columns.map(({ key }) => key), answer.resultId ?? null]);
    };
    const sealed = await confirm();
    if (!(await this.#agreed({ source, scope, count, columns: columns.map(({ key }) => key) }, signal)) || signal.aborted) return null;
    approval = await this.#approve(detail.reason, signal, progress);
    if (signal.aborted) return null;
    this.#same(sign, choice.columns);
    if (server) {
      const { watermark } = options;
      // 서버가 넣는다고 앱이 밝히지 않은 필수 워터마크는 빠질 수 있으므로 맡기지 않는다.
      if (watermark?.print?.required && !watermark.print.server) throw new OmgrError("PRINT_WATERMARK");
      const job = await this.#options.send({ ...asked(), setup: choice.setup, title: this.#texts(count).title }, { signal });
      if (signal.aborted) return null;
      if (typeof job?.jobId !== "string") throw new OmgrError("RESPONSE_INVALID");
      this.#view.jobs.follow({ ...job, title: job.title ?? this.#view.t("printJob", { title: options.label }), kind: "export" });
      this.#done({ source, count, detail });
      return { count, jobId: job.jobId };
    }
    const { rows, excluded, limits } = tabled ? await this.#gather(asked(), { signal, progress, within }) : { rows: [], excluded: 0, limits: () => this.#limits() };
    if (signal.aborted) return null;
    if (tabled && rows.length === 0) throw new OmgrError("PRINT_NO_ROWS");
    // 서버가 확인한 건수와 받은 행이 어긋나면 그사이에 자료가 바뀐 것이다.
    if (tabled && sealed !== "" && rows.length !== count && rows.length + excluded !== count) throw new OmgrError("PRINT_SCOPE_CHANGED");
    const stamp = () => this.#stamp(limits(), rows, columns);
    const stamped = stamp();
    /** 차트는 준비한 뒤에 바뀌었는지 그린 차례로 안다. */
    const editions = (list) => list?.map((item) => item.edition).join() ?? null;
    const drawn = editions(chart);
    const altered = () => this.#view.disposed || this.#sign(choice.columns) !== sign || stamp() !== stamped || (chart !== null && editions(this.chart) !== drawn);
    return {
      view: this.#view, count: rows.length, excluded: excluded + removed, columns: columns.map(({ key }) => key), texts: this.#texts(rows.length, tabled), stale: altered,
      make: async (setup, { alone = true, newPage = false, title = null } = {}) => {
        const { blank } = limits();
        const texts = this.#texts(rows.length, tabled);
        const lines = await outline(this.#view, rows, { signal: current(), blank, folded: setup.folded });
        const figures = chart?.map((item) => item.figure()) ?? [];
        return new PrintPart(this.#view, { columns: tabled ? columns : [], lines, setup, title: title ?? (alone ? texts.title : texts.title || this.#view.options.label), note: texts.note, blank, figures, newPage });
      },
      // 준비하는 동안 권한이나 자료가 바뀌었을 수 있다. 내보내기 직전에 모두 다시 확인한다.
      verify: async () => {
        signal = current();
        if ((await confirm()) !== sealed) throw new OmgrError("PRINT_SCOPE_CHANGED");
        this.#same(sign, choice.columns);
        if (altered()) throw new OmgrError("PRINT_SCOPE_CHANGED");
        if (signal.aborted) throw stopped();
      },
      done: (pages) => this.#done({ source, count: rows.length, pages, detail }),
    };
  }

  async #print(choice, context) {
    const part = await this.collect(choice, context);
    if (part === null) return null;
    if (part.jobId) return { finish: () => part };
    const { source, signal: current, turn } = context;
    const { count, excluded } = part;
    /** 용지나 모양만 바뀌면 받은 행으로 쪽만 다시 나눈다. */
    const lay = async (setup) => {
      this.#drop();
      const made = await layOut(this.#view, [part], { setup, place: choice.place, signal: current, hold: (page) => { this.#page = page; }, release: (page) => this.#release(page) });
      return {
        ...made, count, excluded,
        finish: async (signal = turn.signal) => {
          turn.signal = signal;
          const pages = await made.finish({ title: part.texts.title || this.#view.options.label, count, columns: part.columns });
          return pages === null ? null : { count, pages, excluded };
        },
        stale: part.stale,
        relay: (next) => this.#carry(choice, { source }, (_, signal) => {
          turn.signal = signal;
          return lay(next).then((again) => {
            this.#ready = again;
            return again;
          });
        }, true),
      };
    };
    return lay(choice.setup);
  }

  /** 인쇄 창을 연 것까지만 안다. 실제로 찍었는지는 알 수 없어 «시작»으로 남긴다. */
  #done({ source, count, pages = null, detail }) {
    this.#view.audit.record("print", "started", { ...detail, count: count ?? undefined });
    this.#view.events.emit("print", { source, scope: detail.scope, count, pages });
  }

  /** 처음 확인한 뒤에 권한이나 조회가 바뀌었는지 */
  #sign(columns) {
    const { access, options, permitted, snapshot, source } = this.#view;
    const { page, ...query } = this.#view.asked;
    return JSON.stringify([permitted.print, this.rule, columns.map(({ key }) => key).filter((key) => snapshot.columns.includes(key)), access.capture([]).all, query, options.local ? source.resultId : null]);
  }

  #same(sign, columns) {
    if (this.#view.disposed || this.#sign(columns) !== sign) throw new OmgrError("PRINT_SCOPE_CHANGED");
  }

  #agreed(detail, signal) {
    return new Promise((resolve, reject) => {
      const run = () => resolve(true);
      const drop = () => resolve(false);
      // 앱이 답하지 않아도 그만둘 수 있다.
      signal.addEventListener("abort", drop, { once: true });
      try {
        this.#view.events.guard("beforePrint", detail, run, { stop: drop, dropped: drop });
      } catch (error) {
        reject(error);
      }
    });
  }

  async #approve(reason, signal, progress) {
    if (!this.rule.approval) return {};
    const { approveExport } = this.#view.options;
    const request = { confirmationId: randomKey(), requires: ["approval"], kind: "print", ...(reason ? { reason } : {}) };
    const approval = approveExport ? await askApproval(approveExport, request, { signal, waiting: (state) => progress?.({ approval: state }) }) : "";
    if (approval === "" && !signal.aborted) throw new OmgrError("PRINT_APPROVAL_REQUIRED");
    progress?.(null);
    return { approval };
  }

  #texts(count, tabled = true) {
    const { label, layout, printing, watermark } = this.#view.options;
    const title = printing.title === false ? "" : printing.title ?? (typeof layout.title === "string" && layout.title !== "" ? layout.title : label);
    return {
      title, note: printing.title === false ? "" : [printing.subtitle, tabled ? this.#view.t("printCount", { count }) : ""].filter(Boolean).join(" · "),
      facts: { ...factsOf(this.#view), title: title || label, subtitle: printing.subtitle, filters: this.#view.chips?.text ?? "", count: count.toLocaleString(this.#view.options.locale) },
      mark: watermark?.print ?? null,
    };
  }

  /** 행과 셀마다의 인쇄 권한 */
  #limits(denied = new Map()) {
    const { access, options: { rowKey } } = this.#view;
    const varies = access.varies("print");
    const place = (row) => ({ key: row[rowKey] ?? null, row });
    return {
      allows: (row) => denied.get(String(row[rowKey])) !== true && (!varies || access.allows("print", place(row))),
      blank: (row, column) => (denied.get(String(row[rowKey]))?.has?.(column) ?? false) || (varies && !access.allows("print", { ...place(row), column })),
    };
  }

  /** 행과 셀의 판정을 견줄 글자 */
  #stamp({ allows, blank }, rows, columns) {
    return rows.map((row) => (allows(row) ? columns.map(({ key }) => (blank(row, key) ? "1" : "0")).join("") : "-")).join();
  }

  /** 인쇄할 행을 표의 차례대로 모은다. 가리는 열은 가린 채로 온다. */
  async #gather(request, { signal, progress, within }) {
    const { options, source } = this.#view;
    let rows;
    /** 행을 준 답에 든 판정: 키 → `true`(행 전체)나 막은 열 */
    const denied = new Map();
    if (options.local) rows = source.exportRows(request);
    else if (this.#options.loadRows) rows = await this.#ask(request, denied, signal);
    else rows = this.#held(request) ?? await this.#collect(request, denied, { signal, progress, within });
    within(rows.length);
    const limits = () => this.#limits(denied);
    const kept = rows.filter(limits().allows);
    return { rows: kept, excluded: rows.length - kept.length, limits };
  }

  #read(answer, denied) {
    const given = Array.isArray(answer) ? { rows: answer } : answer;
    if (!isObject(given) || !Array.isArray(given.rows) || !given.rows.every(isObject)) throw new OmgrError("RESPONSE_INVALID");
    if (given.permissions?.print === false) throw new OmgrError("PRINT_DENIED");
    for (const [key, rule] of Object.entries(given.access ?? {})) {
      const cells = Object.entries(rule?.cells ?? {}).filter(([, actions]) => !Array.isArray(actions) || actions.includes("print"));
      // 읽을 수 없는 판정은 막은 것으로 본다.
      if (!isObject(rule) || (rule.deny !== undefined && (!Array.isArray(rule.deny) || rule.deny.includes("print")))) denied.set(String(key), true);
      else if (cells.length > 0) denied.set(String(key), new Set(cells.map(([column]) => column)));
    }
    return this.#view.maskedRows(given);
  }

  async #ask(request, denied, signal) {
    const answer = await this.#options.loadRows(request, { signal });
    if (signal.aborted) throw stopped();
    const rows = this.#read(answer, denied);
    this.#fits(rows, request);
    // 고른 행이 빠진 채로 인쇄하지 않는다. 서버가 확인한 건수가 있으면 그것과 견준다.
    if (request.keys && !this.#options.check && rows.length !== new Set(request.keys).size) throw new OmgrError("PRINT_SCOPE_CHANGED");
    return rows;
  }

  /** 같은 행이 두 번 있거나 청하지 않은 행이 섞이면 받지 않는다. */
  #fits(rows, { keys, excludedKeys }) {
    const given = new Set(rows.map((row) => row[this.#view.options.rowKey]));
    const wanted = keys && new Set(keys);
    const apart = new Set(excludedKeys);
    if (given.size !== rows.length || [...given].some((key) => apart.has(key) || (wanted && !wanted.has(key)))) throw new OmgrError("RESPONSE_INVALID");
  }

  /** 대상을 모두 받아 두었으면 서버에 묻지 않는다. */
  #held({ keys }) {
    if (keys === null) return null;
    const { options: { rowKey }, rows } = this.#view;
    const wanted = new Set(keys);
    const found = rows.received().filter((row) => wanted.has(row[rowKey]));
    return found.length === wanted.size ? found : null;
  }

  /** 커서를 따라 끝까지 받는다. 받는 사이에 더해진 행은 넣지 않는다. */
  async #follow({ query, keys, excludedKeys }, denied, { signal, progress, within }) {
    const { options } = this.#view;
    const { pageSize, rowKey } = options;
    const wanted = keys && new Set(keys);
    const apart = new Set(excludedKeys);
    const rows = [];
    let seen = 0;
    let cursor = null;
    for (let page = 1; ; page += 1) {
      const answer = await options.loadPage({ requestId: this.#view.sideRequest(), ...query, page, pageSize, cursor }, { signal });
      if (signal.aborted) throw stopped();
      const part = this.#read(answer, denied);
      const { next } = answer;
      if (next !== null && (typeof next !== "string" || next === "" || next === cursor || part.length !== pageSize)) throw new OmgrError("RESPONSE_INVALID", "loadPage.next");
      seen += part.length;
      rows.push(...part.filter((row) => (wanted ? wanted.has(row[rowKey]) : !apart.has(row[rowKey]))));
      if (wanted && seen > options.printing.maxRows && rows.length < wanted.size) throw new OmgrError("PRINT_UNLOADED");
      within(rows.length);
      progress({ done: seen, total: isCount(answer.total) ? answer.total : null });
      if (next !== null && !(wanted && rows.length === wanted.size)) {
        cursor = next;
        continue;
      }
      this.#fits(rows, { keys, excludedKeys });
      if (wanted && rows.length !== wanted.size) throw new OmgrError("PRINT_SCOPE_CHANGED");
      return rows;
    }
  }

  /** 앱이 준 조회 함수로 쪽마다 받는다. 받는 사이에 자료가 바뀌면 섞지 않고 그만둔다. */
  async #collect({ query, keys, excludedKeys }, denied, { signal, progress, within }) {
    const { options, snapshot } = this.#view;
    // 묶거나 펼친 줄은 서버만 만들 수 있다.
    if (options.tree || this.#view.group?.active) throw new OmgrError("PRINT_UNLOADED");
    if (options.paging === "cursor") return this.#follow({ query, keys, excludedKeys }, denied, { signal, progress, within });
    const pageSize = options.paging === "pages" ? Math.max(...options.pageSizes) : options.pageSize;
    const wanted = keys && new Set(keys);
    const apart = new Set(excludedKeys);
    const { rowKey } = options;
    const rows = [];
    let seen = 0;
    let resultId = null;
    for (let page = 1; ; page += 1) {
      const answer = await options.loadPage({ requestId: this.#view.sideRequest(), ...query, page, pageSize }, { signal });
      if (signal.aborted) throw stopped();
      if (!isCount(answer?.total) || typeof answer.resultId !== "string") throw new OmgrError("RESPONSE_INVALID");
      if (page === 1) {
        resultId = answer.resultId;
        if (wanted ? answer.total > Math.max(options.printing.maxRows, snapshot.pageKeys.length) : answer.total - apart.size > this.max) {
          if (wanted) throw new OmgrError("PRINT_UNLOADED");
          within(answer.total - apart.size);
        }
      } else if (answer.resultId !== resultId) throw new OmgrError("PRINT_SCOPE_CHANGED");
      const part = this.#read(answer, denied);
      seen += part.length;
      rows.push(...part.filter((row) => (wanted ? wanted.has(row[rowKey]) : !apart.has(row[rowKey]))));
      progress({ done: Math.min(page * pageSize, answer.total), total: answer.total });
      const last = page * pageSize >= answer.total;
      if (!last && part.length > 0 && !(wanted && rows.length === wanted.size)) continue;
      this.#fits(rows, { keys, excludedKeys });
      // 빠진 행이 있는 채로 인쇄하지 않는다.
      if (wanted ? rows.length !== wanted.size : seen !== answer.total) throw new OmgrError("PRINT_SCOPE_CHANGED");
      return rows;
    }
  }
}
