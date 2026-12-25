// 백그라운드 작업의 목록과 상태 확인. 상태를 받아들일지, 알릴지와 다시 할 간격은 핵심 로직이 정한다.
// 작업을 실행하는 것은 앱의 서버나 local-export.js다.

import { codeOf, isAccessCode, OmgrError, randomKey } from "./core.js";
import { saveBlob } from "./dom.js";
import { firstToTell } from "./job-notify.js";
import { pauseFor, retryAfterOf } from "./retry.js";

export const JOB_STATES = Object.freeze(["queued", "preparing", "running", "writing", "zipping", "cancelling", "cancelled", "done", "partial", "failed", "expired"]);
export const JOB_ACTIONS = Object.freeze(["prioritize", "cancel", "retry", "regenerate", "download", "errors"]);
const ENDED = new Set(["cancelled", "done", "partial", "failed", "expired"]);
/** 목록을 한 번에 받는 수 */
const PAGE = 20;
const RETRIES = 3;
/** 진행 중인 작업을 찾으려고 한 번에 넘기는 쪽의 수 */
const PAGES = 20;
/** 시작한 작업이 앱의 목록에 나올 때까지 묻는 횟수 */
const PATIENCE = 10;
/** 상태를 한 번에 묻는 작업의 수 */
const ASK = 50;
/** 화면에 적는 한도 */
const LIMITS = ["active", "rows", "files"];

export const isActive = (state) => !ENDED.has(state);

const timeOf = (text) => {
  const time = typeof text === "string" ? Date.parse(text) : NaN;
  return Number.isNaN(time) ? null : time;
};
const countOf = (value) => (Number.isFinite(value) && value >= 0 ? value : null);

/** 서버가 준 작업을 화면이 쓰는 모양으로 바꾼다. 식별자가 없으면 null이다. */
export function readJob(given, statuses = {}) {
  const { jobId, status } = given ?? {};
  if (typeof jobId !== "string" || jobId === "" || typeof status !== "string") return null;
  const own = Object.hasOwn(statuses, status) ? statuses[status] : null;
  // 모르는 상태를 숨기면 멈춘 것처럼 보인다. 이름을 그대로 적는다.
  const state = own ? own.as : JOB_STATES.includes(status) ? status : "running";
  const progress = Number.isFinite(given.progress) && given.progress >= 0 && given.progress <= 1 ? given.progress : null;
  return {
    jobId, state, status, statusTitle: own ? own.title : JOB_STATES.includes(status) ? null : status,
    kind: typeof given.kind === "string" ? given.kind : "export",
    title: typeof given.title === "string" ? given.title : "",
    createdAt: timeOf(given.createdAt), finishedAt: timeOf(given.finishedAt), expiresAt: timeOf(given.expiresAt), asOf: timeOf(given.asOf),
    attempt: Number.isSafeInteger(given.attempt) && given.attempt >= 0 ? given.attempt : 0,
    progress, done: countOf(given.done), total: countOf(given.total), remaining: countOf(given.remaining),
    applied: countOf(given.applied), excluded: countOf(given.excluded), position: countOf(given.position),
    basisMissed: given.basisMissed === true,
    downloads: Number.isFinite(given.downloads?.max) ? { used: countOf(given.downloads.used) ?? 0, max: given.downloads.max } : null,
    can: typeof given.can === "object" && given.can !== null ? given.can : {},
    owner: typeof given.owner === "string" && given.owner !== "" ? given.owner : null,
    code: typeof given.code === "string" ? codeOf(given, null) : null,
  };
}

function readLimits(given) {
  const good = ({ used, max } = {}) => Number.isFinite(used) && Number.isFinite(max);
  const known = Object.entries(typeof given === "object" && given !== null ? given : {}).filter(([name, value]) => LIMITS.includes(name) && good(value ?? undefined));
  return known.length > 0 ? Object.fromEntries(known) : null;
}

/** 지금 할 수 있는 일. 서버가 `can`으로 알리지 않은 것은 상태로 정한다. */
export function actionsOf({ state, kind, can, downloads, excluded }, has) {
  const usual = {
    // 순서를 바꿔도 되는지는 서버만 안다.
    prioritize: false,
    cancel: isActive(state) && state !== "cancelling",
    retry: state === "failed" || (state === "partial" && kind === "import"),
    regenerate: kind === "export" && ["expired", "cancelled"].includes(state),
    download: kind === "export" && ["done", "partial"].includes(state) && !(downloads && downloads.used >= downloads.max),
    errors: kind === "import" && ["partial", "failed"].includes(state) && excluded > 0,
  };
  // 끝난 작업의 취소나 없는 파일의 받기는 서버가 된다고 해도 뜻이 없다.
  const possible = { prioritize: state === "queued", cancel: usual.cancel, download: ["done", "partial"].includes(state), errors: !isActive(state), retry: !isActive(state), regenerate: !isActive(state) };
  return JOB_ACTIONS.filter((name) => has(name) && possible[name] && (can[name] ?? usual[name]));
}

export class JobLayer {
  #view;
  #wasm;
  #board;
  /** 작업마다 `{ job, via, busy, wait, error, keys }`. 받은 순서를 지킨다. */
  #entries = new Map();
  #controller = new AbortController();
  #timer = null;
  #expiry = null;
  #reading = null;
  /** 이 화면이 시작했지만 앱의 목록에는 아직 나오지 않은 작업 */
  #expected = new Map();
  /** 상태 확인이 잇달아 실패한 횟수 */
  #failed = 0;
  #next = null;
  /** 서버가 알린 한도: 이름 → `{ used, max }` */
  limits = null;
  #watchers = new Set();
  #server;
  #exports;
  /** 상태 확인이 멈춘 까닭 */
  error = null;

  /** `kept`는 표를 옮겨 붙이기 전의 판과 작업이다. 이미 알린 작업을 다시 알리지 않는다. */
  constructor(view, kept = null) {
    const { options } = view;
    this.#view = view;
    this.#wasm = view.wasm;
    this.#board = kept?.board ?? new this.#wasm.JobCore();
    this.#server = options.jobs ? { name: "server", ...options.jobs } : null;
    // 작업 연결 없이도 내보내기 함수만으로 만들던 파일을 이어서 볼 수 있다.
    const served = view.servedExports;
    this.#exports = served && { name: "exports", each: (request, context) => served.getExportStatus(request, context), download: (request, context) => served.downloadExport(request, context) };
    for (const [jobId, { job, via }] of kept?.entries ?? []) {
      const same = { server: this.#server, exports: this.#exports }[via];
      if (same) this.#entries.set(jobId, { ...this.#blank(), job, via: same });
    }
  }

  #blank() {
    return { job: null, via: null, busy: null, wait: null, error: null, keys: {} };
  }

  get size() {
    return this.#entries.size;
  }

  /** 새로 만든 것이 위에 온다. */
  get list() {
    return [...this.#entries.values()].sort((left, right) => (right.job.createdAt ?? 0) - (left.job.createdAt ?? 0));
  }

  get counts() {
    return JSON.parse(this.#board.counts());
  }

  get hasMore() {
    return this.#next !== null;
  }

  get checking() {
    return this.#reading !== null;
  }

  get #idle() {
    return this.#view.disposed || this.#view.paused || this.#view.snapshot?.status === "denied";
  }

  /** 앱의 목록을 처음 받는다. */
  start() {
    if (this.#server) this.refresh();
    else this.#schedule();
  }

  /** 다시 붙일 때 쓸 것을 돌려준다. 화면에서 만들던 파일은 함께 사라진다. */
  dispose() {
    this.#controller.abort();
    clearTimeout(this.#timer);
    clearTimeout(this.#expiry);
    const entries = [...this.#entries].filter(([, { via }]) => !via.local).map(([jobId, { job, via }]) => [jobId, { job, via: via.name }]);
    this.#stopLocal();
    this.#entries.clear();
    return { board: this.#board, entries };
  }

  /** 권한이 바뀌었거나 사라졌다. 앞선 권한으로 받은 이름을 남기지 않는다. */
  forget() {
    this.#controller.abort();
    this.#controller = new AbortController();
    this.#reading = null;
    this.#next = null;
    this.error = null;
    this.limits = null;
    clearTimeout(this.#timer);
    clearTimeout(this.#expiry);
    this.#stopLocal();
    this.#entries.clear();
    this.#expected.clear();
    this.#board.keepOnly([]);
    this.#view.jobNotices?.clear();
    this.#changed();
  }

  #stopLocal() {
    for (const { via } of this.#entries.values()) via.stop?.();
  }

  /** 목록을 봤다. */
  see() {
    this.#board.see();
    this.#changed();
  }

  find(jobId) {
    return this.#entries.get(jobId);
  }

  // ── 더하기 ───────────────────────────────────────────────────

  /** 서버에서 시작한 작업을 이어서 본다. 앱의 작업 목록이 없으면 내보내기 함수로 묻는다. */
  follow(given) {
    this.#board.track(given.jobId);
    if (this.#server) {
      this.#expected.set(given.jobId, PATIENCE);
      this.refresh();
      return;
    }
    if (this.#exports) this.#receive([{ createdAt: new Date().toISOString(), ...given }], this.#exports);
    this.#schedule(0);
  }

  /** 이 화면이 하는 일. `via`는 `{ cancel, download, open, stop }`이고 필요 없어진 것은 지워도 된다. 돌려주는 함수로 상태를 알린다. */
  adopt(given, via) {
    const local = Object.assign(via, { name: "local", local: true });
    this.#board.track(given.jobId);
    this.#receive([given], local);
    return (job) => {
      if (this.#entries.get(given.jobId)?.via === local) this.#receive([job], local);
    };
  }

  /** 끝난 일을 목록에서 지운다. 서버의 이력은 서버가 정리한다. */
  drop(jobId, { stop = true } = {}) {
    if (stop) this.#entries.get(jobId)?.via.stop?.();
    this.#entries.delete(jobId);
    this.#prune();
  }

  /** 남은 작업의 상태만 기억한다. 시작한 작업은 목록에 나올 때까지 잊지 않는다. */
  #prune() {
    this.#board.keepOnly([...this.#entries.keys(), ...this.#expected.keys()]);
    this.#changed();
  }

  // ── 상태 확인 ─────────────────────────────────────────────────

  /** 목록을 처음부터 다시 받는다. */
  refresh() {
    this.#failed = 0;
    this.error = null;
    if (this.#idle) return Promise.resolve();
    return this.#read(() => this.#readAll());
  }

  more() {
    if (this.#next === null) return Promise.resolve();
    return this.#read(async (signal) => {
      const { jobs, next } = await this.#page({ cursor: this.#next, limit: PAGE }, signal);
      if (signal.aborted) return;
      this.#next = next;
      this.#receive(jobs, this.#server);
    });
  }

  async #page(request, signal) {
    const answer = await this.#server.list({ ...this.#view.jobQuery, ...request }, { signal });
    if (!Array.isArray(answer?.jobs)) throw new OmgrError("RESPONSE_INVALID");
    if (!signal.aborted) this.limits = readLimits(answer.limits);
    return { jobs: answer.jobs, next: typeof answer.next === "string" && answer.next !== "" ? answer.next : null };
  }

  async #readAll() {
    const { signal } = this.#controller;
    if (this.#server) {
      const asked = [...this.#expected.keys()];
      const { get } = this.#server;
      // 더 보기로 받은 작업까지 다시 받는다. 진행 중인 것은 `get`으로 묻거나 뒤의 쪽에서 찾는다.
      const own = [...this.#entries.values()].filter(({ via }) => via === this.#server).map(({ job }) => job);
      const known = own.map(({ jobId }) => jobId);
      const active = own.filter(({ state }) => isActive(state)).map(({ jobId }) => jobId);
      const usual = Math.ceil(known.length / PAGE) + 1;
      const jobs = [];
      let next = null;
      for (let count = 1; count <= PAGES; count += 1) {
        const page = await this.#page({ limit: PAGE, ...(next === null ? {} : { cursor: next }) }, signal);
        if (signal.aborted) return;
        jobs.push(...page.jobs);
        next = page.next;
        const seen = new Set(jobs.map((job) => job?.jobId));
        if (next === null || known.every((jobId) => seen.has(jobId))) break;
        if (count >= usual && (get || active.every((jobId) => seen.has(jobId)))) break;
      }
      this.#next = next;
      this.#receive(jobs, this.#server);
      const given = jobs.map((job) => job?.jobId);
      this.#wait(asked, new Set(given));
      this.#keep(this.#server, next === null ? given : [...given, ...active]);
    }
    await this.#readActive(this.#exports, signal);
  }

  /** 진행 중인 작업의 상태만 다시 묻는다. */
  async #readActive(via, signal) {
    const active = [...this.#entries.values()].filter((entry) => entry.via === via && isActive(entry.job.state)).map(({ job }) => job.jobId);
    const expected = via === this.#server ? [...this.#expected.keys()] : [];
    if (active.length + expected.length === 0) return;
    if (via === this.#server) {
      if (!via.get) {
        await this.#readAll();
        return;
      }
      const asked = [...new Set([...active, ...expected])];
      const given = new Set();
      // 서버가 한 번에 받는 수를 넘지 않게 나눠 묻는다.
      for (let from = 0; from < asked.length; from += ASK) {
        const answer = await via.get({ jobIds: asked.slice(from, from + ASK) }, { signal });
        if (signal.aborted) return;
        if (!Array.isArray(answer?.jobs)) throw new OmgrError("RESPONSE_INVALID");
        this.#receive(answer.jobs, via);
        for (const job of answer.jobs) given.add(job?.jobId);
      }
      this.#wait(expected, given);
      this.#keep(via, [...this.#entries.keys()].filter((jobId) => !active.includes(jobId) || given.has(jobId)));
      return;
    }
    for (const jobId of active) {
      try {
        const answer = await via.each({ jobId }, { signal });
        if (signal.aborted) return;
        const { job } = this.#entries.get(jobId) ?? {};
        if (job) this.#receive([{ ...answer, title: job.title, kind: job.kind, createdAt: job.createdAt === null ? undefined : new Date(job.createdAt).toISOString() }], via);
      } catch (error) {
        if (signal.aborted) return;
        if (codeOf(error) !== "EXPORT_JOB_NOT_FOUND") throw error;
        this.#entries.delete(jobId);
        this.#prune();
      }
    }
  }

  /** 시작한 작업은 앱의 목록에 늦게 나올 수 있어 몇 번 더 묻는다. */
  #wait(asked, given) {
    for (const jobId of asked) {
      const left = (this.#expected.get(jobId) ?? 0) - 1;
      if (given.has(jobId) || left <= 0) this.#expected.delete(jobId);
      else this.#expected.set(jobId, left);
    }
  }

  #keep(via, jobIds) {
    const kept = new Set(jobIds);
    for (const [jobId, entry] of this.#entries) if (entry.via === via && !kept.has(jobId)) this.#entries.delete(jobId);
    this.#prune();
  }

  /** 한 번에 하나만 묻는다. 먼저 물은 답이 나중 답을 덮지 않는다. */
  async #read(run) {
    const { signal } = this.#controller;
    while (this.#reading && !signal.aborted) await this.#reading;
    if (signal.aborted) return;
    clearTimeout(this.#timer);
    this.#timer = null;
    let wait;
    const reading = (async () => {
      try {
        await run(signal);
        if (signal.aborted) return;
        this.#failed = 0;
        this.error = null;
      } catch (error) {
        if (signal.aborted) return;
        const code = codeOf(error);
        this.#failed += 1;
        wait = this.#wasm.retryWait(code, this.#failed, this.#retries, retryAfterOf(error), Math.random());
        this.error = wait === undefined ? code : null;
        // 권한을 잃었으면 앞선 권한으로 받은 이름을 남기지 않는다.
        if (isAccessCode(code)) this.#keep(this.#server, []);
      }
    })();
    this.#reading = reading;
    await reading;
    if (this.#reading !== reading) return;
    this.#reading = null;
    this.#changed();
    if (this.error === null) this.#schedule(wait);
  }

  get #retries() {
    return this.#server?.retries ?? RETRIES;
  }

  /** 진행 중인 것이 있을 때만 다시 묻는다. */
  #schedule(wait = this.#server?.interval ?? this.#view.options.pollInterval) {
    clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#idle || (this.#failed === 0 && this.#expected.size === 0 && ![...this.#entries.values()].some(({ job, via }) => !via.local && isActive(job.state)))) return;
    this.#timer = setTimeout(() => this.#read(async (signal) => {
      if (this.#failed > 0) await this.#readAll();
      else for (const via of [this.#server, this.#exports]) if (via) await this.#readActive(via, signal);
    }), wait);
  }

  resume() {
    if (this.#server) this.refresh();
    else this.#schedule(0);
  }

  // ── 받아들이기 ─────────────────────────────────────────────────

  #receive(given, via) {
    const { statuses } = this.#view.options.jobs ?? {};
    const jobs = new Map(given.map((item) => readJob(item, statuses)).filter(Boolean).map((job) => [job.jobId, job]));
    const news = [...jobs.values()].map(({ jobId, state, attempt, expiresAt }) => ({ jobId, state, attempt, expiresAt }));
    const { accepted, moved } = JSON.parse(this.#board.receive(JSON.stringify(news)));
    const known = new Set(this.#entries.keys());
    for (const jobId of accepted) {
      const entry = this.#entries.get(jobId) ?? this.#blank();
      Object.assign(entry, { job: jobs.get(jobId), via });
      this.#entries.set(jobId, entry);
    }
    // 보관 기간이 지난 답을 완료로 알리지 않는다.
    this.#watchExpiry();
    this.#tell(moved, known);
    this.#changed();
  }

  #tell(moved, known) {
    for (const { jobId, notify } of moved) {
      const { job, via } = this.#entries.get(jobId) ?? {};
      if (!job) continue;
      // 목록을 처음 받아 안 작업은 바뀐 것이 아니다.
      if (notify || known.has(jobId)) this.#emit(job);
      if (!notify) continue;
      // «만들고 있습니다»가 끝난 뒤에도 남지 않게 한다.
      this.#view.unsay?.(`job:${jobId}`);
      const seen = this.#view.panel.shows(jobId);
      // 같은 목록을 쓰는 표가 여럿이면 한 표만 알린다. 보고 있는 작업은 알린 것으로 친다.
      // 알릴 수 없는 화면은 다른 표가 알리도록 차지하지 않는다.
      if ((seen || this.#view.jobNotices) && (via.local || firstToTell(this.#server?.list, job)) && !seen) this.#view.jobNotices.show(job);
    }
    // 목록이나 내보내기 창에서 보고 있는 작업은 본 것이다.
    if (moved.some(({ jobId, notify }) => notify && this.#view.panel.shows(jobId)) || this.#view.jobPanel?.isOpen) this.#board.see();
  }

  #emit({ jobId, kind, status, code }) {
    this.#view.events.emit("job", { source: "api", jobId, kind, status, ...(code ? { code } : {}) });
  }

  /** 보관 기간이 끝나는 때에 맞춰 받기를 막는다. `late`면 이미 알린 작업이 만료한 것이다. */
  #watchExpiry(late = false) {
    clearTimeout(this.#expiry);
    const now = Date.now();
    for (const { jobId, state } of JSON.parse(this.#board.expire(now))) {
      const entry = this.#entries.get(jobId);
      if (entry) entry.job = { ...entry.job, state, status: state, statusTitle: null };
      if (entry && late) this.#emit(entry.job);
    }
    const times = [...this.#entries.values()].filter(({ job }) => ["done", "partial"].includes(job.state)).map(({ job }) => job.expiresAt).filter((time) => time !== null && time > now);
    if (times.length === 0) return;
    this.#expiry = setTimeout(() => {
      this.#watchExpiry(true);
      this.#changed();
    }, Math.min(Math.min(...times) - now, 2 ** 31 - 1));
  }

  #changed() {
    if (this.#view.disposed || !this.#view.snapshot) return;
    this.#view.jobNotices?.keep((jobId) => this.#entries.has(jobId));
    this.#view.jobPanel?.render();
    this.#view.bar?.render();
    for (const watcher of this.#watchers) watcher();
  }

  /** 바뀔 때마다 부른다. 돌려주는 함수로 그만둔다. */
  watch(watcher) {
    this.#watchers.add(watcher);
    return () => this.#watchers.delete(watcher);
  }

  // ── 동작 ─────────────────────────────────────────────────────

  actions({ job, via }) {
    if (job.kind === "export" && !this.#view.permitted.export) return actionsOf(job, (name) => name === "cancel" && Boolean(via.cancel));
    return actionsOf(job, (name) => Boolean(via[name]));
  }

  /** 기다리던 재시도를 바로 한다. */
  hurry(jobId) {
    this.#entries.get(jobId)?.wait?.skip();
  }

  /** 같은 일을 다시 할 때는 같은 요청 키를 쓴다. 했으면 true다. */
  async act(name, jobId, source = "user") {
    const entry = this.#entries.get(jobId);
    if (!entry || entry.busy || !this.actions(entry).includes(name)) return false;
    const { signal } = this.#controller;
    const { attempt } = entry.job;
    const file = name === "download" || name === "errors";
    if (!file) entry.keys[name] ??= randomKey();
    const request = file ? { jobId } : { jobId, requestKey: entry.keys[name] };
    const audit = (result, extra) => {
      if (name !== "errors") this.#view.audit.record(name === "download" ? "export" : `job.${name}`, result, { source, scope: entry.job.kind, ...extra });
    };
    Object.assign(entry, { busy: name, error: null });
    this.#changed();
    try {
      for (let failed = 0; ;) {
        try {
          const answer = await entry.via[name](request, { signal });
          if (signal.aborted) return false;
          // 기다리는 사이에 볼 수 없게 됐거나 다시 만들었으면 앞선 파일을 저장하지 않는다.
          if (this.#entries.get(jobId) !== entry) throw new OmgrError("JOB_NOT_FOUND");
          if (file && (entry.job.attempt !== attempt || !this.actions(entry).includes(name))) throw new OmgrError("JOB_CONFLICT");
          if (file) this.#save(answer);
          else this.#accept(entry, name, answer);
          break;
        } catch (error) {
          if (signal.aborted) return false;
          failed += 1;
          const wait = this.#wasm.retryWait(codeOf(error), failed, this.#retries, retryAfterOf(error), Math.random());
          if (wait === undefined) throw error;
          const { done, skip } = pauseFor(wait, signal);
          entry.wait = { until: Date.now() + wait, next: failed, limit: this.#retries, skip };
          this.#changed();
          await done;
          entry.wait = null;
          this.#changed();
        }
      }
      delete entry.keys[name];
      audit("done", name === "download" && entry.job.total !== null ? { count: entry.job.total } : {});
      return true;
    } catch (error) {
      if (signal.aborted) return false;
      const code = codeOf(error);
      if (!(error instanceof OmgrError) && !error?.code) this.#view.handlerFailed(error);
      entry.error = code;
      audit(isAccessCode(code) || code === "EXPORT_DENIED" ? "denied" : "failed", { code });
      return false;
    } finally {
      Object.assign(entry, { busy: null, wait: null });
      if (!signal.aborted) {
        this.#changed();
        // 받은 횟수와 만료는 서버가 안다.
        if (entry.via === this.#server) this.refresh();
        else this.#schedule();
      }
    }
  }

  #accept(entry, name, answer) {
    const job = readJob(answer, this.#view.options.jobs?.statuses);
    if (!job) throw new OmgrError("RESPONSE_INVALID");
    if (name !== "cancel") this.#board.track(job.jobId);
    this.#receive([answer], entry.via);
  }

  #save({ blob, fileName } = {}) {
    if (!(blob instanceof Blob) || blob.size === 0) throw new OmgrError("RESPONSE_INVALID");
    saveBlob(blob, typeof fileName === "string" && fileName.trim() ? fileName : "export");
  }
}
