// 가져오기의 흐름. 파일 고르기 → 열 연결 → 확인 → 반영. 화면은 import-panel.js가 그린다.
// 읽은 내용은 파일 엔진과 여기에만 있고 창을 닫으면 버린다.

import { readAdded, readerOf } from "./file-plugins.js";
import { codeOf, isAccessCode, OmgrError, randomKey } from "./core.js";
import { FileEngine } from "./file-engine.js";
import { blockOf, connectHeaders, isSettled, mergeRows, missingOf, outcomeOf, relink, ruleOf, targetsOf, toMemory, toTarget, valuesOf } from "./import-model.js";
import { pauseFor, retryAfterOf } from "./retry.js";
import { plain } from "./sources.js";

/** 확인 화면에 한 번에 보이는 행 */
export const REVIEW_ROWS = 50;
/** 엔진의 한도와 같은 기본값. 큰 파일을 메모리에 올리기 전에 거른다. */
const MAX_BYTES = 50 * 1024 * 1024;
/** 여기까지 오면 읽은 파일도 사라진다. */
const LOST = ["FILE_TIMEOUT", "FILE_ENGINE_FAILED"];
const RETRIES = 3;

/** 내보낸 파일에서 계산한 행을 알아볼 문구. 다른 언어의 화면에서 내보낸 파일도 읽는다. */
function derivedMarks(t) {
  const both = (now, ...known) => [...new Map([now, ...known].map((mark) => [JSON.stringify(mark), mark])).values()];
  // 앞뒤 글자를 갈라 내려고 값의 자리에 문구에 나올 수 없는 글자를 넣는다.
  const around = (key, name) => t(key, { [name]: "\0" }).split("\0");
  const [before, after] = around("groupCount", "count");
  return {
    totalLabels: both(t("exportTotalRow"), "합계", "Total"),
    headingMarks: both([`(${before}`, `${after})`], ["(", "건)"], ["(", " rows)"]),
    subtotalMarks: both(around("groupTotalOf", "name"), ["", " 소계"], ["", " subtotal"]),
  };
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);

export class ImportFlow {
  #view;
  #changed;
  #engine = new FileEngine();
  #controller = new AbortController();
  /** 같은 내용을 다시 보내면 같은 키를 쓴다. 고치면 새로 만든다. */
  #requestKey = null;
  #token;
  /** 하고 있는 일의 끝 */
  #current = Promise.resolve();
  #next = 1;

  /** 여러 파일의 반영 단위: `all`, `files`나 `rows` */
  across;
  /** 보내고 있거나 중간에 멈춘 반영: `{ output, remove, keep, atomic, segments, many, total, rows, sent, applied, failed, wait }` */
  sending = null;
  #stop = false;

  /** `pick`, `setup`, `review`, `confirm`, `halted`나 `done` */
  stage = "pick";
  /** 하는 일: `reading`, `checking`, `editing`이나 `applying`. 없으면 null이다. */
  busy = null;
  error = null;
  /** 오류는 아니지만 알릴 것. 문구의 이름이다. */
  notice = null;
  files = [];
  mode;
  /** 확인할 때 고른 날짜의 순서와 숫자의 정확도: 열 → { order, exact } */
  answers = {};
  summary = null;
  /** 서버가 모르는 고친 값이 있다. */
  stale = false;
  filter = "all";
  from = 0;
  rows = [];
  /** 서버와 앱의 함수가 검사한 행. 그때 뺀 행은 되돌리면 다시 물어야 한다. */
  #checked = new Set();
  result = null;

  /** `changed()`는 화면을 다시 그린다. */
  constructor(view, changed) {
    this.#view = view;
    this.#changed = changed;
    [this.mode] = this.options.modes;
    [this.across] = this.options.across;
  }

  get options() {
    return this.#view.options.importing;
  }

  get #local() {
    return this.#view.options.local;
  }

  /** 볼 수 있고 가리지 않았으며 가져와도 되는 열. 권한이 바뀔 수 있어 쓸 때마다 다시 구한다. */
  get targets() {
    const { access, snapshot } = this.#view;
    return targetsOf(this.#view.options.columns, ({ key, permissions, mask }) =>
      snapshot.columns.includes(key) && permissions.import !== false && mask === null && !access.masked(null, key));
  }

  /** 연결한 열. 열의 순서를 따른다. */
  get columns() {
    const linked = new Set(this.files.flatMap(({ links }) => links.map(({ key }) => key)));
    return this.targets.filter(({ key }) => linked.has(key));
  }

  get missing() {
    const targets = this.targets.map(toTarget);
    // 기존 행을 찾는 방식에서는 키도 있어야 한다.
    for (const target of targets) if (target.key === this.options.key && this.mode !== "append") target.required = true;
    return [...new Set(this.files.flatMap(({ links }) => missingOf(links, targets).map(({ title }) => title)))];
  }

  get linked() {
    return this.files.length > 0 && this.files.every(({ links }) => links.some(({ key }) => key !== null));
  }

  get counts() {
    return this.summary ?? {};
  }

  /** 지금 쓰는 반영 단위. 전체 교체는 언제나 모두 맞아야 한다. */
  get unit() {
    if (this.mode === "replace") return "all";
    if (this.files.length < 2) return this.options.errors.includes("skip") ? "rows" : "all";
    return this.across;
  }

  /** 고를 수 있는 단위와 그때 반영할 행 수. 파일이 하나거나 오류가 없으면 고를 것이 없다. */
  get units() {
    if (this.mode === "replace" || this.mode === "compare" || this.files.length < 2 || !(this.counts.error > 0)) return [];
    return this.options.across.map((name) => {
      const { added, changed } = outcomeOf(this.counts, this.mode, name);
      return { name, count: name === "all" ? 0 : added + changed };
    });
  }

  setUnit(name) {
    if (this.busy) return;
    this.across = name;
    this.#requestKey = null;
    this.#changed();
  }

  /** 나눠 보내는 중인지 */
  get many() {
    if (this.sending) return this.sending.many;
    // 보낼 행을 모으는 동안에는 아직 몇 행인지 모른다. 나눌 수 있는 만큼이면 나누는 것으로 본다.
    return this.busy === "applying" && !this.#local && this.counts.total > this.options.chunk;
  }

  /** 하고 있는 일이 끝날 때까지 기다린다. */
  get settled() {
    return this.#current;
  }

  get outcome() {
    return outcomeOf(this.counts, this.mode, this.unit);
  }

  get block() {
    return blockOf(this.counts, { mode: this.mode, unit: this.unit, stale: this.stale });
  }

  get editable() {
    return this.options.errors.includes("fix");
  }

  /** 일부를 이미 반영했다. */
  partial = false;
  #appliedKeys = [];
  /** 지금 방식과 연결로 견줬는지 */
  #compared = false;
  /** 견줄 때의 기존 행 */
  #basis = null;

  dispose() {
    this.#controller.abort();
    this.#engine.stop();
  }

  /** 반영하는 중에 창을 닫았다. 끝나면 `finished()`를 부르고 정리한다. */
  detach(finished) {
    this.#changed = () => {
      if (this.busy) return;
      finished();
      this.dispose();
    };
  }

  /** 다른 화면이 이어서 본다. */
  listen(changed) {
    this.#changed = changed;
  }

  /** 한 번에 한 가지 일만 한다. 창을 닫았으면 결과를 버린다. */
  #work(name, run) {
    if (!this.busy) this.#current = this.#start(name, run);
    return this.#current;
  }

  /** 셀을 고치자마자 다른 것을 눌러도 잃지 않도록 앞의 일을 기다린다. */
  async #then(name, run) {
    while (this.busy && !this.#controller.signal.aborted) await this.#current;
    if (!this.#controller.signal.aborted) await this.#work(name, run);
  }

  async #start(name, run) {
    const { signal } = this.#controller;
    this.busy = name;
    this.error = null;
    this.notice = null;
    this.#changed();
    try {
      await run(signal);
    } catch (error) {
      if (!signal.aborted) this.#failed(error);
    }
    this.busy = null;
    if (!signal.aborted) this.#changed();
  }

  #failed(error) {
    const code = codeOf(error);
    this.error = { code, requestId: error?.requestId, detail: error?.detail };
    if (!(error instanceof OmgrError) && !error?.code) this.#view.handlerFailed(error);
    if (LOST.includes(code)) {
      this.files = [];
      this.summary = null;
      this.stage = "pick";
    }
  }

  #run(name, args, transfer) {
    return this.#engine.run(name, args, { transfer });
  }

  // ── 파일 ─────────────────────────────────────────────────────

  /** `File`, `Blob`이나 행 배열을 읽는다. 읽지 못한 파일은 까닭을 적어 남긴다. */
  add(given) {
    // 일부를 반영한 뒤 파일을 다시 읽으면 반영한 행까지 되살아난다.
    if (this.partial || this.stage === "halted") return this.#current;
    return this.#work("reading", async (signal) => {
      const room = this.options.maxFiles - this.files.length;
      if (given.length > room) throw Object.assign(new OmgrError("FILE_TOO_MANY"), { detail: { count: this.options.maxFiles } });
      for (const item of given) {
        const file = { place: this.#next, name: item.name ?? this.#view.t("importUnnamed"), links: [], error: null };
        this.#next += 1;
        try {
          await this.#open(file, item, signal);
        } catch (error) {
          if (signal.aborted) return;
          const code = codeOf(error);
          if (LOST.includes(code)) throw error;
          file.error = { code, detail: error?.detail };
        }
        if (signal.aborted) return;
        this.files = [...this.files, file];
      }
      await this.#advance();
    });
  }

  async #open(file, item, signal) {
    const { limits, formats, read } = this.options;
    const rows = Array.isArray(item);
    if (!rows && item.size > (limits.bytes ?? MAX_BYTES)) throw Object.assign(new OmgrError("FILE_TOO_LARGE"), { detail: { limit: "bytes" } });
    const added = rows ? undefined : readerOf(this.#view.options, formats, file.name);
    const bytes = rows ? new TextEncoder().encode(JSON.stringify(item)).buffer : added ? await readAdded(added, item, signal) : await item.arrayBuffer();
    if (signal.aborted) return;
    const name = rows || added ? "data.json" : file.name;
    const opened = await this.#run("open", { name, bytes, limits }, [bytes]);
    if (!added && !formats.includes(opened.format)) {
      await this.#run("close", { id: opened.id });
      throw Object.assign(new OmgrError("FILE_TYPE_UNSUPPORTED"), { detail: { detail: opened.format } });
    }
    const paths = opened.paths ?? [];
    Object.assign(file, { id: opened.id, encodings: opened.encodings, paths, read: { ...read, ...item.read } });
    // 배열이 객체 안에 있으면 처음 찾은 자리를 읽는다. 여럿이면 열 연결에서 바꿀 수 있다.
    if (paths[0] && file.read.json?.path === undefined) file.read.json = { ...file.read.json, path: paths[0] };
    // 하위 행을 담은 JSON도 행마다 하나씩 읽는다.
    if (this.#view.options.tree && file.read.json?.children === undefined) file.read.json = { ...file.read.json, children: "children" };
    await this.#read(file);
  }

  async #read(file) {
    const book = await this.#run("read", { id: file.id, options: file.read });
    const targets = this.targets.map(toTarget);
    const suggestions = await this.#run("suggest", { id: file.id, targets });
    const { format, sheets, sheet, headers, rowCount, notes, preview, header, headerSure, encoding, delimiter } = book;
    file.pictures ??= format === "xlsx" ? await this.#run("pictures", { id: file.id, options: file.read.xlsx }) : [];
    const known = this.options.remember ? this.#view.memory.mapping : {};
    Object.assign(file, {
      format, sheets, sheet, rowCount, notes, preview, header, headerSure, encoding, delimiter, error: null,
      links: connectHeaders(headers, suggestions, targets, known),
    });
  }

  /** 모두 분명하면 확인으로, 아니면 열 연결로 간다. 못 읽은 파일이 있으면 그대로 두고 알린다. */
  async #advance() {
    this.stage = "pick";
    if (this.files.length === 0 || this.files.some(({ error }) => error)) return;
    const targets = this.targets.map(toTarget);
    this.stage = "setup";
    if (this.files.every((file) => isSettled(file, targets, this.options.skip))) await this.#review({ fresh: true });
  }

  remove(place) {
    return this.#work("reading", async () => {
      const file = this.files.find((item) => item.place === place);
      this.files = this.files.filter((item) => item !== file);
      if (file?.id) await this.#run("close", { id: file.id });
      if (this.files.length === 0) this.stage = "pick";
    });
  }

  /** 시트, 머리글 행, 인코딩 같은 읽기 옵션을 바꿔 다시 읽는다. */
  configure(place, change) {
    return this.#work("reading", async () => {
      const file = this.files.find((item) => item.place === place);
      const before = file.read;
      file.read = { ...before, ...change, csv: { ...before.csv, ...change.csv }, json: { ...before.json, ...change.json }, xlsx: { ...before.xlsx, ...change.xlsx } };
      // 시트가 바뀌면 머리글의 자리도 다시 찾는다.
      if (change.sheet !== undefined) delete file.read.header;
      try {
        await this.#read(file);
      } catch (error) {
        if (!LOST.includes(codeOf(error))) file.read = before;
        throw error;
      }
    });
  }

  /** 그림의 내용. 화면에 작게 보이거나 앱에 넘길 때만 읽는다. */
  async picture(file, { id, type }) {
    return new Blob([await this.#run("picture", { id: file.id, picture: id })], { type });
  }

  /** 읽은 시트의 그림과 그 자리의 행과 열. 행이 이번에 반영할 것이 아니면 `index`가 null이다. */
  async #pictures(output) {
    if (!this.options.images || this.files.every(({ pictures }) => pictures.length === 0)) return [];
    const rows = new Map((await this.#run("rows", { from: 0, count: this.counts.total, filter: "all" })).map((row) => [`${row.source}:${row.number}`, row]));
    const sent = new Set(output.map(({ index }) => index));
    const images = [];
    /** 같은 그림을 여러 셀에 붙인 파일이 많다. 내용은 한 번만 읽는다. */
    const read = new Map();
    for (const [source, file] of this.files.entries()) {
      for (const picture of file.pictures.filter(({ sheet }) => sheet === file.sheet)) {
        const { sheet, row, column, name, type } = picture;
        const place = `${source}:${picture.id}`;
        if (!read.has(place)) read.set(place, await this.picture(file, picture));
        const { index = null, key = null } = rows.get(`${source}:${row}`) ?? {};
        images.push({
          file: file.name, sheet, row, column, name, type, rowKey: key, index: sent.has(index) ? index : null,
          key: file.links.find((link) => link.index === column - 1)?.key ?? null, blob: read.get(place),
        });
      }
    }
    return images;
  }

  /** 같은 이름의 머리글은 다른 파일에서도 함께 바꾼다. */
  link(place, index, key) {
    const { header } = this.files.find((item) => item.place === place).links[index];
    this.files = this.files.map((file) => {
      const at = file.place === place ? index : file.links.findIndex((link) => link.header === header);
      return at < 0 ? file : { ...file, links: relink(file.links, at, key) };
    });
    this.#changed();
  }

  async source() {
    let given = null;
    await this.#work("reading", async (signal) => {
      given = await this.options.source({ signal });
      if (!Array.isArray(given) && !(given instanceof Blob)) throw new OmgrError("RESPONSE_INVALID");
    });
    if (given && !this.#controller.signal.aborted) await this.add([given]);
  }

  back(stage) {
    if (this.busy || this.stage === "halted" || (this.partial && ["pick", "setup"].includes(stage))) return;
    this.stage = stage;
    this.error = null;
    this.notice = null;
    this.#changed();
  }

  // ── 확인 ─────────────────────────────────────────────────────

  review() {
    return this.#work("checking", () => this.#review({ fresh: true }));
  }

  setMode(mode) {
    return this.#then("checking", () => {
      this.mode = mode;
      return this.#review();
    });
  }

  /** 날짜의 순서처럼 열 전체에 답할 것을 정하고 다시 바꾼다. 고친 셀은 남는다. */
  answer(key, answer) {
    return this.#then("checking", () => {
      this.answers = { ...this.answers, [key]: { ...this.answers[key], ...answer } };
      return this.#review();
    });
  }

  recheck() {
    return this.#work("checking", () => (this.#compared ? this.#check() : this.#review()));
  }

  async #review({ fresh = false } = {}) {
    const { columns, mode } = this;
    // 끝까지 견주기 전에는 앞의 결과로 반영하지 못한다.
    this.stale = true;
    this.#compared = false;
    const { detect, zone, key: rowKey } = this.options;
    // 키를 받지 않고 더하기만 하면 키는 표나 서버가 정한다.
    const keyed = mode !== "append" || columns.some(({ key }) => key === rowKey);
    // 연결하지 않았어도 필수이거나 기본값이 있으면 새 행에서 확인하고 채운다.
    const plan = { detect, mode, ...derivedMarks(this.#view.t), rowKey: keyed ? rowKey : null, rules: this.targets.map((column) => ruleOf(column, { zone, answers: this.answers })) };
    const keys = [...new Set([rowKey, ...columns.map(({ key }) => key)])];
    this.#basis = await this.#rowsNow();
    const existing = this.#basis?.map((row) => Object.fromEntries(keys.map((key) => [key, plain(row[key])]))) ?? null;
    const files = fresh ? this.files.map(({ id, links }) => ({ id, mapping: links.filter(({ key }) => key !== null).map(({ index, key }) => ({ header: index, key })) })) : null;
    this.summary = await this.#run("review", { files, plan, existing });
    if (this.options.remember) this.#view.memory.mapping = toMemory(this.files, this.#view.memory.mapping);
    this.stage = "review";
    this.#compared = true;
    await this.#check();
    this.filter = this.counts.error > 0 ? "error" : "all";
    await this.#page(0);
  }

  /** 브라우저 처리 표가 지금 가진 모든 행. 서버 처리 표에서는 null이다. */
  async #rowsNow() {
    return this.#local ? this.#view.source.everyRow({ signal: this.#controller.signal }) : null;
  }

  /** 앱의 검사 함수와 서버의 판정을 받는다. */
  async #check() {
    const { signal } = this.#controller;
    const { columns, mode } = this;
    const validators = columns.filter((column) => column.import.validate);
    this.#requestKey = null;
    this.#token = undefined;
    if (validators.length > 0 || !this.#local) {
      const rows = await this.#run("output", { only: "all" });
      this.#checked = new Set(rows.map(({ index }) => index));
      const errors = rows.flatMap(({ index, row }) => this.#validate(validators, index, row));
      if (!this.#local) {
        const answer = await this.options.check({ mode, rows, columns: columns.map(({ key }) => key), keep: await this.#kept(), scope: this.#view.asked }, { signal });
        if (signal.aborted) return;
        if (!isObject(answer) || !Array.isArray(answer.rows)) throw new OmgrError("RESPONSE_INVALID");
        this.#token = answer.token;
        this.summary = await this.#run("mark", { marks: { rows: answer.rows, missing: answer.missing ?? [], ...(answer.missingCount === undefined ? {} : { missingCount: answer.missingCount }) } });
      }
      if (errors.length > 0) this.summary = await this.#run("fail", { errors });
    }
    this.stale = false;
    if (this.stage === "review" && this.rows.length > 0) await this.#page(this.from);
  }

  /** 검사하지 못한 값은 잘못된 값과 같이 막는다. */
  #validate(columns, index, row) {
    return columns.flatMap(({ key, import: { validate } }) => {
      if (row[key] === undefined) return [];
      try {
        const reason = validate(row[key], { ...row });
        if (reason === null || reason === undefined || reason === true || reason === "") return [];
        return [{ index, key, code: "INVALID", message: typeof reason === "string" ? reason : "" }];
      } catch (error) {
        this.#view.handlerFailed(error);
        return [{ index, key, code: "CHECK_FAILED" }];
      }
    });
  }

  /** 사용자가 뺀 행과 이미 반영한 행의 키. 전체 교체에서도 지우지 않는다. */
  async #kept() {
    if (!(this.counts.excluded > 0)) return this.#appliedKeys;
    const rows = await this.#run("rows", { from: 0, count: this.counts.excluded, filter: "excluded" });
    return [...this.#appliedKeys, ...rows.map(({ key }) => key).filter((key) => key !== null)];
  }

  async #page(from) {
    this.from = from;
    this.rows = await this.#run("rows", { from, count: REVIEW_ROWS, filter: this.filter });
  }

  show(filter, from = 0) {
    return this.#work("checking", () => {
      this.filter = filter;
      return this.#page(from);
    });
  }

  /** 고친 행은 거르는 조건에 맞지 않게 됐어도 그 자리에 둔다. 사라지면 잘 고쳤는지 알 수 없다. */
  async #apply(affected) {
    let { rows, counts } = affected;
    const validators = this.columns.filter((column) => column.import.validate);
    const errors = rows.flatMap(({ index, excluded, cells }) => (excluded ? [] : this.#validate(validators, index, valuesOf(cells))));
    if (errors.length > 0) {
      counts = await this.#run("fail", { errors });
      rows = await this.#run("some", { indexes: rows.map(({ index }) => index) });
    }
    const changed = new Map(rows.map((row) => [row.index, row]));
    this.rows = this.rows.map((row) => changed.get(row.index) ?? row);
    this.summary = { ...this.summary, ...counts };
    this.#requestKey = null;
  }

  edit(index, key, text) {
    return this.#then("editing", async () => {
      await this.#apply(await this.#run("edit", { index, key, text }));
      this.stale = !this.#local;
    });
  }

  exclude(index, on) {
    return this.#then("editing", async () => {
      const twice = this.rows.some((row) => row.index === index && row.errors.some(({ code }) => code === "KEY_DUPLICATE"));
      await this.#apply(await this.#run("exclude", { index, on }));
      // 서버는 뺀 행을 모르므로 지울 행과 겹친 키를 다시 물어야 한다.
      if (!this.#local && (this.mode === "replace" || twice || !(on || this.#checked.has(index)))) this.stale = true;
    });
  }

  async errors(titles) {
    let bytes = null;
    await this.#work("checking", async () => { bytes = await this.#run("errors", { titles }); });
    return bytes;
  }

  // ── 반영 ─────────────────────────────────────────────────────

  /** 지울 행이 있으면 먼저 보여 주고 다시 묻는다. */
  async submit({ confirmed = false } = {}) {
    while (this.busy === "editing" && !this.#controller.signal.aborted) await this.#current;
    if (this.busy || this.block !== null) return;
    if (this.outcome.removed > 0 && !confirmed) {
      await this.show("missing");
      if (this.error) return;
      this.stage = "confirm";
      this.#changed();
      return;
    }
    const { mode, outcome } = this;
    await this.#view.events.guard("beforeImport", { mode, added: outcome.added, changed: outcome.changed, removed: outcome.removed }, () => this.#work("applying", (signal) => this.#submit(signal)));
  }

  #record(result, extra) {
    this.#view.audit.record("import", result, { count: this.sending.total, scope: this.mode, ...extra });
  }

  async #submit(signal) {
    const { mode, outcome, unit } = this;
    this.#stop = false;
    this.#checkAccess();
    const output = await this.#run("output", { only: unit === "files" ? "clean" : "valid" });
    const remove = mode === "replace" ? (await this.#run("rows", { from: 0, count: this.counts.missing, filter: "missing" })).map(({ key }) => key) : [];
    const keep = mode === "replace" ? await this.#kept() : [];
    const images = await this.#pictures(output);
    // 확인한 뒤에 앱이 자료를 바꿨으면 그 자료와 다시 견준다.
    if (await this.#rowsNow() !== this.#basis) {
      await this.#review();
      this.notice = "importChanged";
      return;
    }
    // 반영할 값을 모으는 사이에 권한이 바뀌었을 수 있다.
    this.#checkAccess();
    const many = !this.#local && output.length > this.options.chunk;
    this.sending = {
      output, remove, keep, images, many, atomic: mode === "replace" || unit === "all",
      segments: new this.#view.wasm.SegmentCore(output.length, many ? this.options.chunk : 0),
      total: outcome.added + outcome.changed + outcome.removed, rows: output.length, sent: 0, applied: 0, failed: [], wait: null,
    };
    this.#record("started");
    this.#changed();
    await this.#send(signal);
  }

  /** 답을 받지 못한 구간부터 보낸다. */
  async #send(signal) {
    const work = this.sending;
    const next = () => JSON.parse(work.segments.current());
    for (let part = this.options.apply ? next() : null; part; part = next()) {
      if (this.#stop) {
        this.#halt(null);
        return;
      }
      let answer;
      try {
        this.#checkAccess();
        answer = await this.options.apply(this.#request(work, part), { signal });
        if (signal.aborted) return;
        if (!isObject(answer) || !Number.isSafeInteger(answer.applied) || !(answer.failed === undefined || Array.isArray(answer.failed))) throw new OmgrError("RESPONSE_INVALID");
      } catch (error) {
        if (signal.aborted) return;
        const code = codeOf(error);
        const limit = this.#view.options.jobs?.retries ?? RETRIES;
        // 답을 잃었으면 서버가 반영했는지 알 수 없다.
        work.unsure = (!work.atomic || part.index === part.count - 1) && code === "NETWORK_ERROR";
        const wait = work.many ? work.segments.failed(code, limit, retryAfterOf(error), Math.random()) : undefined;
        if (wait !== undefined) {
          await this.#pause(work, wait, limit, signal);
          continue;
        }
        if (work.many && code !== "IMPORT_CHANGED") {
          this.#halt(code, error);
          return;
        }
        this.#record(isAccessCode(code) ? "denied" : "failed", { code, ...(work.many ? { count: work.applied } : {}) });
        this.sending = null;
        if (code !== "IMPORT_CHANGED") throw error;
        await this.#again(work);
        return;
      }
      work.segments.answered(part.index);
      work.unsure = false;
      work.sent = part.to;
      work.applied += count(answer.applied);
      work.failed.push(...answer.failed ?? []);
      work.tries = 0;
      this.#changed();
    }
    if (!this.options.apply) work.applied = work.total;
    await this.#finish(work);
  }

  /** 지울 행과 남길 행은 많을 수 있어 마지막 구간에만 담는다. */
  #request({ output, remove, keep, images, atomic, many }, { index, count: parts, from, to }) {
    this.#requestKey ??= randomKey();
    const last = index === parts - 1;
    const marked = many || (atomic && this.mode !== "replace" && this.files.length > 1);
    const rows = many ? output.slice(from, to) : output;
    const inside = new Set(rows.map((row) => row.index));
    return {
      requestKey: this.#requestKey, mode: this.mode, rows, remove: last ? remove : [], keep: last ? keep : [],
      columns: this.columns.map(({ key }) => key), ...(this.#token === undefined ? {} : { token: this.#token }),
      // 그림은 그 행과 함께 보내고, 행이 없는 그림은 마지막에 보낸다.
      ...(this.options.images ? { images: images.filter((image) => (image.index === null ? last : inside.has(image.index))) } : {}),
      ...(marked ? { part: { index, count: parts, total: output.length, atomic } } : {}),
    };
  }

  async #pause(work, wait, limit, signal) {
    const { done, skip } = pauseFor(wait, signal);
    work.tries = (work.tries ?? 0) + 1;
    work.wait = { until: Date.now() + wait, next: work.tries, limit, skip };
    this.#changed();
    await done;
    work.wait = null;
    this.#changed();
  }

  /** 보내던 구간까지 마치고 멈춘다. */
  stop() {
    if (!this.many || this.busy !== "applying") return;
    this.#stop = true;
    this.sending?.wait?.skip();
    this.#changed();
  }

  get stopping() {
    return this.#stop && this.busy === "applying";
  }

  #halt(code, error) {
    const { atomic, applied, unsure } = this.sending;
    this.stage = "halted";
    this.error = code ? { code, requestId: error?.requestId, detail: error?.detail } : null;
    if (error && !(error instanceof OmgrError) && !error.code) this.#view.handlerFailed(error);
    this.#record(isAccessCode(code) ? "denied" : applied > 0 && !atomic ? "partial" : "failed", { count: applied, ...(code ? { code } : {}) });
    // 이미 반영한 행은 표에 보여야 한다.
    if (applied > 0 || unsure) this.#view.refresh("api");
  }

  /** 멈춘 구간부터 같은 요청 키로 이어서 보낸다. */
  resume() {
    if (this.stage !== "halted") return this.#current;
    return this.#work("applying", (signal) => {
      this.#stop = false;
      this.sending.segments.resume();
      this.sending.tries = 0;
      this.#record("started", { count: this.sending.rows - this.sending.sent });
      return this.#send(signal);
    });
  }

  /** 보내는 사이에 원본이 바뀌었다. 반영한 행은 빼고 남은 행을 다시 견준다. */
  async #again({ atomic, output, sent, failed }) {
    if (!atomic && sent > 0) {
      const refused = new Set(failed.map(({ index }) => index));
      await this.#leave(output.slice(0, sent).filter(({ index }) => !refused.has(index)), failed);
      this.#view.refresh("api");
    }
    await this.#review();
    this.notice = "importChanged";
  }

  async #finish(work) {
    const view = this.#view;
    const { mode } = this;
    const { atomic, failed, output, remove } = work;
    // 하나로 묶은 반영은 모두 반영하거나 하나도 반영하지 않는다.
    const undone = failed.length > 0 && atomic && (mode === "replace" || this.files.length > 1 || work.many);
    const applied = undone ? 0 : work.applied;
    const refused = new Set(failed.map(({ index }) => index));
    const done = undone ? [] : output.filter(({ index }) => !refused.has(index));
    const tally = (state) => done.filter((row) => row.state === state).length;
    const event = { mode, added: tally("new"), changed: tally("changed"), removed: undone ? 0 : remove.length, failed: failed.length };
    if (this.#local && !undone) {
      const { rows, ...changes } = mergeRows(await this.#rowsNow(), done, { rowKey: view.options.rowKey, key: this.options.key, mode, removed: remove, newKey: randomKey });
      view.setRows(rows, { merged: true });
      this.#basis = await this.#rowsNow();
      event.rows = changes;
    } else if (!this.#local) view.refresh("api");
    this.#record(undone ? "failed" : failed.length > 0 ? "partial" : "done", { count: applied });
    this.sending = null;
    // 오류가 있어 뺀 행. 뺀 것을 고쳐 마저 반영할 수 있다.
    const { skipped } = this.outcome;
    const left = this.editable && !undone ? skipped - (this.counts.excluded ?? 0) : 0;
    this.result = { ...event, applied, left, skipped };
    if (failed.length > 0 || left > 0) await this.#leave(done, failed);
    this.stage = "done";
    view.events.emit("import", event);
  }

  /** 창을 연 뒤에 권한이 바뀌었으면 반영하지 않는다. */
  #checkAccess() {
    const allowed = new Set(this.targets.map(({ key }) => key));
    if (!this.#view.permitted.import || !this.files.every(({ links }) => links.every(({ key }) => key === null || allowed.has(key)))) throw new OmgrError("ACCESS_DENIED");
  }

  /** 반영한 행은 빼고 실패한 행만 남긴다. 다시 보낼 때 두 번 반영하지 않는다. */
  async #leave(done, failed) {
    this.#requestKey = null;
    if (done.length > 0) this.partial = true;
    this.#appliedKeys = [...this.#appliedKeys, ...done.map(({ key }) => key).filter((key) => key !== null)];
    await this.#run("drop", { indexes: done.map(({ index }) => index) });
    this.summary = await this.#run("fail", { errors: failed.map(({ index, key, code, message }) => ({ index, key, code: String(code ?? "INVALID"), message })) });
  }

  /** 실패한 행을 고치러 돌아간다. */
  async fixFailed() {
    await this.show("error");
    this.back("review");
  }
}
