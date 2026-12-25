// 전체 작업 내역. 표가 없는 화면에서도 여러 표의 작업을 모아 찾고, 멈추고, 다시 하고, 받는다.
// 목록과 상태 확인은 JobLayer를, 항목은 JobPanel을 그대로 쓴다.

import { Audit } from "./audit.js";
import { codeOf, OmgrError } from "./core.js";
import { button, h, mark, setText } from "./dom.js";
import { JobPanel, jobTexts } from "./job-panel.js";
import { JobLayer } from "./jobs.js";
import { createTranslator } from "./messages.js";
import { localize, readOptions } from "./options.js";
import { ThemeLayer } from "./themes.js";
import { dressLoading } from "./veil.js";

/** 표가 자기 작업을 내주는 이름. 앱의 메서드와 섞이지 않게 한다. */
export const JOBS = Symbol("omgr jobs");

/** 입력을 마치기를 기다리는 시간(ms) */
const SETTLE = 300;
/** 고르는 상태와 그것이 뜻하는 공통 상태 */
const GROUPS = Object.freeze({
  active: ["queued", "preparing", "running", "writing", "zipping", "cancelling"],
  done: ["done", "partial"],
  failed: ["failed", "cancelled", "expired"],
});
const KINDS = ["export", "import"];
const SCOPES = ["mine", "all"];
/** 표의 옵션 가운데 이 화면도 쓰는 것 */
const SHARED = ["locale", "region", "messages", "theme", "density", "motion", "loading", "label", "audit", "jobs"];

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

export class JobCenter {
  #grids;
  #scopes;
  #layer;
  #panel;
  #themes;
  #later = null;
  #watching = new Map();
  #query = { search: "", state: "", kind: "", scope: "mine" };
  disposed = false;
  paused = false;
  /** JobLayer가 표에서 찾는 것 */
  snapshot = { status: "ready" };
  servedExports = null;
  permitted = { export: true };
  /** 창이 가려져 있으면 보고 있는 것이 아니다. */
  panel = { shows: () => !document.hidden };
  bar = null;
  /** 목록이 늘 보이므로 따로 알리지 않는다. 가려져 있을 때는 같은 목록을 쓰는 표가 알린다. */
  jobNotices = null;
  events = { emit: () => {} };

  constructor(container, given, wasm) {
    check(container instanceof Element, "container");
    check(typeof given === "object" && given !== null, "options");
    const { grids = [], scopes = ["mine"], ...rest } = given;
    for (const name of Object.keys(rest)) check(SHARED.includes(name), name);
    check(Array.isArray(grids) && grids.every((grid) => typeof grid?.[JOBS] === "function"), "grids");
    check(Array.isArray(scopes) && scopes.length > 0 && scopes.every((scope) => SCOPES.includes(scope)), "scopes");
    check(rest.jobs || grids.length > 0, "jobs");
    this.wasm = wasm;
    this.#grids = [...grids];
    this.#scopes = [...scopes];
    [this.#query.scope] = scopes;
    this.options = localize(readOptions({ rows: [], rowKey: "id", columns: [{ key: "id", title: "id" }], ...rest }));
    this.t = createTranslator(this.options.messages, this.options.locale);
    this.audit = new Audit(() => this.options);
    this.element = h("section", { className: "omgr-root omgr-job-center", role: "region" });
    this.host = this.element;
    this.#themes = new ThemeLayer(this.element);
    this.#build(rest.label);
    container.append(this.element);
    this.#layer = new JobLayer(this);
    this.#panel = new JobPanel(this);
    this.jobPanel = this.#panel;
    this.element.append(this.#panel.body);
    this.#panel.show();
  }

  handlerFailed(error) {
    this.element.dispatchEvent(new CustomEvent("omgr-error", { bubbles: true, detail: { code: codeOf(error, "HANDLER_FAILED"), requestId: null, path: null } }));
  }

  get jobTexts() {
    return jobTexts(this);
  }

  /** 항목을 그리는 쪽에서 보는 작업. 표가 화면에서 만드는 것까지 모은다. */
  get jobs() {
    return this;
  }

  /** `list` 요청에 함께 넘길 조건. 고르지 않은 것은 넣지 않는다. */
  get jobQuery() {
    const { kind, scope, search, state } = this.#query;
    return { ...(search ? { search } : {}), ...(state ? { states: [...GROUPS[state]] } : {}), ...(kind ? { kinds: [kind] } : {}), scope };
  }

  #build(label) {
    const { options, t } = this;
    this.element.lang = options.locale;
    this.element.dataset.motion = options.motion;
    this.element.setAttribute("aria-label", label === undefined ? t("jobsAll") : options.label);
    dressLoading(this.element, options.loading);
    this.#themes.set(options.theme);
    const pick = (name, text, choices) => {
      const control = h("select", { className: "omgr-input", on: { change: () => this.#ask({ [name]: control.value }) } }, ...choices.map(([value, title]) => h("option", { value, text: title })));
      return h("label", { className: "omgr-field" }, h("span", { text }), control);
    };
    this.search = h("input", {
      className: "omgr-input", type: "search", autocomplete: "off",
      on: { input: () => {
        clearTimeout(this.#later);
        this.#later = setTimeout(() => this.#ask({ search: this.search.value.trim() }), SETTLE);
      } },
    });
    this.limits = h("p", { className: "omgr-jobs-meta", role: "status", hidden: "" });
    this.element.append(
      h("div", { className: "omgr-job-filters" },
        h("label", { className: "omgr-field" }, h("span", { text: t("jobsSearch") }), this.search),
        pick("state", t("jobsState"), [["", t("jobsEvery")], ...Object.keys(GROUPS).map((name) => [name, t(`jobsGroup.${name}`)])]),
        pick("kind", t("jobsKind"), [["", t("jobsEvery")], ...KINDS.map((name) => [name, t(`jobKind.${name}`)])]),
        this.#scopes.length > 1 && pick("scope", t("jobsScope"), this.#scopes.map((name) => [name, t(`jobsScope.${name}`)])),
        button(t("jobsRefresh"), () => this.refresh())),
      this.limits);
  }

  /** 조건을 바꾸면 앞의 조건으로 받던 답을 버리고 처음부터 받는다. */
  #ask(change) {
    this.#query = { ...this.#query, ...change };
    this.#layer.forget();
    this.refresh();
  }

  // ── JobPanel이 부르는 것 ───────────────────────────────────────

  get #others() {
    return this.#grids.map((grid) => ({ grid, layer: grid[JOBS]() })).filter(({ layer }) => layer);
  }

  #ownerOf(jobId) {
    return this.#layer.find(jobId) ? this.#layer : this.#others.find(({ layer }) => layer.find(jobId))?.layer ?? this.#layer;
  }

  /** 서버의 작업과, 표가 이 화면에서 만드는 작업. 서버에서 받은 것은 이미 걸러져 있다. */
  get list() {
    const { kind, search, state } = this.#query;
    const own = this.#layer?.list ?? [];
    const known = new Set(own.map(({ job }) => job.jobId));
    // 받은 뒤에 상태가 바뀌어 조건에 맞지 않게 된 것은 뺀다.
    const still = own.filter(({ job }) => !state || GROUPS[state].includes(job.state));
    const local = this.#others.flatMap(({ grid, layer }) => layer.list.filter(({ job, via }) => (via.local || !this.options.jobs) && !known.has(job.jobId))
      .map((entry) => ({ ...entry, from: grid.getAttribute("aria-label") ?? "" })))
      .filter(({ job, from }) => (!kind || job.kind === kind) && (!state || GROUPS[state].includes(job.state)) && (!search || `${job.title} ${from}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())));
    return [...still, ...local].sort((left, right) => (right.job.createdAt ?? 0) - (left.job.createdAt ?? 0));
  }

  get counts() {
    return this.#layer.counts;
  }

  get hasMore() {
    return this.#layer.hasMore;
  }

  get checking() {
    return this.#layer.checking;
  }

  get error() {
    return this.#layer.error;
  }

  get filtered() {
    const { kind, search, state } = this.#query;
    return Boolean(kind || search || state);
  }

  actions(entry) {
    return this.#ownerOf(entry.job.jobId).actions(entry);
  }

  act(name, jobId) {
    return this.#ownerOf(jobId).act(name, jobId);
  }

  hurry(jobId) {
    this.#ownerOf(jobId).hurry(jobId);
  }

  drop(jobId) {
    this.#ownerOf(jobId).drop(jobId);
  }

  more() {
    return this.#layer.more();
  }

  see() {}

  refresh() {
    this.#follow();
    return this.#layer.refresh();
  }

  /** 표가 아니라 페이지에 놓인 목록이라 닫지 않는다. */
  windows = { close() {} };

  /** 표가 다시 만들어지면 작업을 갖는 것도 바뀐다. */
  #follow() {
    for (const { grid, layer } of this.#others) {
      const now = this.#watching.get(grid);
      if (now?.layer === layer) continue;
      now?.stop();
      this.#watching.set(grid, { layer, stop: layer.watch(() => this.#panel.render()) });
    }
  }

  /** 항목을 다시 그릴 때마다 한도도 적는다. */
  drawn() {
    const { t } = this;
    const { limits } = this.#layer ?? {};
    const parts = Object.entries(limits ?? {}).map(([name, { used, max }]) => t(`jobsLimit.${name}`, { used, max }));
    setText(this.limits, parts.join(" · "));
    this.limits.hidden = parts.length === 0;
    mark(this.element, "aria-busy", this.checking && this.list.length === 0);
  }

  // ── 앱이 부르는 것 ─────────────────────────────────────────────

  destroy() {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.#later);
    for (const { stop } of this.#watching.values()) stop();
    this.#layer.dispose();
    this.#panel.dispose();
    this.#themes.dispose?.();
    this.element.remove();
  }
}
