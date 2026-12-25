// 내보내기 패널. 단계와 재시도 판단은 핵심 로직에 맡기고, 연결 함수를 부른 결과만 전달한다.

import { isAdded } from "./file-plugins.js";
import { approvalText, askApproval } from "./approval.js";
import { codeOf, isAccessCode, OmgrError, randomKey } from "./core.js";
import { button, h, saveBlob, setText, stepButton } from "./dom.js";
import { ExportChoice } from "./export-choice.js";
import { isActive } from "./jobs.js";
import { retryAfterOf } from "./retry.js";
import { matchColumns, PresetBar } from "./presets.js";
import { REASON_LIMIT } from "./reveal.js";
import { checkMark } from "./sheet-maker.js";

const STAGE_OF = {
  prepareExport: "checking",
  startExport: "starting",
  getExportStatus: "waiting",
  downloadExport: "downloading",
};
/** 화면에서 만드는 파일의 진행 상황을 다시 보는 간격(ms) */
const LOCAL_POLL = 100;
/** 파일로 넣지 못해 옵션을 고쳐야 하는 오류 */
const OPTION_ERRORS = ["FILE_QUOTE_NEEDED", "FILE_ENCODING_INVALID", "FILE_TOO_LARGE", "FILE_TIMEOUT", "EXPORT_WATERMARK"];

export class ExportPanel {
  #view;
  /** 진행 중인 연결 함수 하나와 그 요청이 유효한 단계 */
  #active = null;
  #timer = null;
  #confirmationId = null;
  /** 단계를 바꾸지 않고 거절된 이유 */
  #hint = null;
  /** 승인을 기다리는 동안 `{ by, check }` */
  #awaiting = null;
  /** 멈추라고 했고 아직 답을 받지 못했다. */
  #stopping = false;
  /** 멈추지 못한 까닭 */
  #stopError = null;
  /** 창을 닫으며 작업을 넘기는 중 */
  #leaving = false;
  /** 상태를 잇달아 묻지 못한 횟수 */
  #lost = 0;
  /** 파일을 받을 수 있는 마지막 시각 */
  #expiresAt = null;
  #expiry = null;
  /** 고르는 동안 함께 보일 안내 */
  #notes = [];
  #scopes = {};
  #presets = null;
  /** 파일의 세부 옵션을 담은 칸 */
  #options = null;
  /** 창을 열었을 때 고른 열 */
  #usual = null;
  #scopeTexts = {};
  #columns = new Map();
  /** 고른 형식과 파일의 옵션. 창을 닫아도 남는다. */
  #file;
  /** 고른 셀의 범위. 확인하기 직전에 다시 읽는다. */
  #spread = { rows: 0, keys: [], columns: [] };

  constructor(view) {
    this.#view = view;
    this.#file = new ExportChoice(view, () => this.#choose());
    this.build();
  }

  /** 화면만 만든다. 언어를 바꿔도 진행 중인 작업은 이어진다. */
  build() {
    const { t, options } = this.#view;
    const { exporting } = options;
    const scopes = exporting?.scopes ?? ["all", "selected"];
    this.#columns = new Map();
    this.#scopes = {};
    const group = `omgr-scope-${randomKey()}`;
    const scope = (name) => {
      const input = h("input", { type: "radio", name: group, value: name, on: { change: () => this.#choose() } });
      this.#scopes[name] = input;
      this.#scopeTexts[name] = h("span");
      return h("label", { className: "omgr-choice" }, input, this.#scopeTexts[name]);
    };
    this.columnList = h("div", { className: "omgr-choices" });
    this.#options = exporting ? this.#file.buildOptions() : null;
    this.#presets?.dispose();
    this.#presets = exporting && options.presets ? new PresetBar(this.#view, "export", {
      take: () => ({ settings: this.#file.settings, columns: { known: [...this.#columns.keys()], chosen: this.#picked } }),
      give: (preset) => this.#adopt(preset),
    }) : null;
    this.form = h(
      "div",
      { className: "omgr-export-form" },
      h("fieldset", { className: "omgr-fieldset" },
        h("legend", { text: t("exportScope") }),
        h("div", { className: "omgr-choices" }, ...scopes.map(scope))),
      h("fieldset", { className: "omgr-fieldset" }, h("legend", { text: t("exportColumns") }), this.columnList),
      this.#options,
      this.#buildReason(),
    );
    if (exporting) this.form.prepend(this.#file.buildFormats());
    if (this.#presets) this.form.prepend(this.#presets.element);
    // 언어를 바꿔 창을 다시 만들었다.
    if (this.#view.snapshot && this.#view.snapshot.export.stage !== "closed") this.#presets?.load();
    this.message = h("p", { className: "omgr-export-message" });
    this.warning = h("p", { className: "omgr-export-warning" });
    this.progress = h("progress", { className: "omgr-progress", max: "1", "aria-label": t("exportProgress") });
    this.primary = stepButton(() => this.#act(() => this.#next()), "omgr-button omgr-primary");
    this.stopButton = button(t("exportStop"), () => this.#stop());
    this.checkButton = button(t("approvalCheck"), () => this.#awaiting?.check());
    this.checkButton.hidden = true;
    this.element = h(
      "section",
      { className: "omgr-export", "aria-label": t(exporting ? "exportFiles" : "exportTitle"), "data-stage": "closed", tabindex: "-1", hidden: "", on: { keydown: (event) => this.#onKey(event) } },
      h("p", { className: "omgr-export-title", text: t(exporting ? "exportFiles" : "exportTitle") }),
      this.form,
      h("div", { role: "status" }, this.message, this.warning),
      this.progress,
      h("div", { className: "omgr-export-actions" }, this.primary, this.checkButton, this.stopButton, button(t("exportClose"), () => this.close())),
    );
  }

  #buildReason() {
    this.reason = h("input", {
      className: "omgr-input", type: "text", maxlength: String(REASON_LIMIT), autocomplete: "off", "data-focus": "export-reason",
      on: {
        input: () => {
          this.#file.reason = this.reason.value.trim();
          // 확인할 때 보낸 이유와 달라졌으므로 다시 확인한다.
          if (this.#view.snapshot.export.stage !== "choosing") this.#choose();
        },
        keydown: (event) => {
          if (event.key !== "Enter" || event.repeat || event.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          if (!this.primary.disabled) this.#act(() => this.#next());
        },
      },
    });
    this.reason.value = this.#file.reason;
    this.reasonField = h("label", { className: "omgr-field omgr-export-reason", hidden: "" }, h("span"), this.reason);
    return this.reasonField;
  }

  get #rule() {
    return this.#view.egress(this.#file.format ?? "xlsx");
  }

  open(source = "user") {
    try {
      this.#view.core.call("exportOpen");
    } catch (error) {
      if (isAccessCode(error?.code)) this.#view.audit.record("export", "denied", { source, code: error.code });
      throw error;
    }
    this.#file.settle();
    this.#hint = null;
    this.#usual = null;
    this.#view.commit();
    this.#usual = this.#view.snapshot.export.columns;
    this.#presets?.load();
    // 키보드로 열면 이어서 고르고 Esc로 닫을 수 있게 안으로 들어간다.
    if (source === "user") this.form.querySelector("input:checked:enabled, input:enabled, select:enabled")?.focus({ preventScroll: true });
  }

  /** 이 작업을 보이고 있는지. 보고 있으면 따로 알리지 않는다. */
  shows(jobId) {
    const { stage, jobId: own } = this.#view.snapshot?.export ?? {};
    return own === jobId && stage !== "closed" && !this.#leaving;
  }

  /** 화면이 파일을 만드는지. 많은 행을 서버에 맡겼으면 아니다. */
  get #local() {
    const { maker } = this.#view;
    return Boolean(maker) && !maker.atServer;
  }

  /** 만들기를 멈춘다. 멈췄다는 답은 상태 확인으로 받는다. */
  async #stop() {
    const { jobs, maker, snapshot } = this.#view;
    const { jobId } = snapshot.export;
    this.#stopping = true;
    this.#stopError = null;
    this.#view.commit();
    if (this.#local) {
      maker.cancel();
      return;
    }
    if (await jobs.act("cancel", jobId) || !this.shows(jobId)) return;
    // 멈추지 못했으면 계속 만들고 있는 것이다.
    this.#stopping = false;
    this.#stopError = jobs.find(jobId)?.error ?? null;
    this.#view.commit();
  }

  /** 다 만들지 않은 파일은 작업 목록에서 이어서 본다. */
  #handOver() {
    const { jobs, maker, options, snapshot, t } = this.#view;
    const { stage, jobId, state, progress } = snapshot.export;
    if (!jobs || !["starting", "waiting", "ready"].includes(stage)) return;
    if (stage === "starting" && !this.#local && this.#active) {
      // 아직 작업의 식별자를 모른다. 답이 오면 이어서 본다.
      this.#active.left = true;
      this.#active = null;
      this.#view.later(t("exportContinues"));
      return;
    }
    const now = this.#local ? maker.release() : state;
    if (this.#local ? now === null : !jobId) return;
    if (!this.#local) jobs.follow({ jobId, status: stage === "ready" ? "done" : state, progress, ...(this.#expiresAt === null ? {} : { expiresAt: new Date(this.#expiresAt).toISOString() }), title: options.label, kind: "export" });
    if (stage !== "ready" && (now === null || isActive(now))) this.#view.later(t(this.#local ? "exportContinuesHere" : "exportContinues"));
  }

  /** 안쪽의 메뉴나 입력이 쓴 Esc와 한글 조합을 끝내는 Esc로는 닫지 않는다. */
  #onKey(event) {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    this.close();
  }

  close() {
    this.#hint = null;
    this.#leaving = true;
    this.#handOver();
    this.#leaving = false;
    this.#view.maker?.forget();
    this.#view.core.call("exportClose");
    this.#view.commit();
  }

  /** 요청과 타이머를 멈춘다. 서버에서 이미 시작한 파일 생성은 취소되지 않는다. */
  dispose() {
    this.#active?.controller.abort();
    this.#active = null;
    clearTimeout(this.#timer);
    clearTimeout(this.#expiry);
    this.#timer = null;
    this.#confirmationId = null;
    this.#hint = null;
    this.#view.maker?.forget();
  }

  /** 거절된 조작은 이유를 패널에 보여 준다. */
  async #act(run) {
    this.#hint = null;
    try {
      await run();
    } catch (error) {
      if (!(error instanceof OmgrError)) throw error;
      this.#hint = error.code;
      if (["EXPORT_LIMIT", "EXPORT_DENIED", "EXPORT_WATERMARK"].includes(error.code)) this.#failed(error.code);
      this.#view.commit();
      this.#view.report(error.code);
    }
  }

  #next() {
    const { core, snapshot } = this.#view;
    switch (snapshot.export.stage) {
      case "choosing":
        this.#checkRule();
        if (snapshot.export.scope === "cells") this.#chooseCells();
        return this.#run("prepareExport", core.json("exportPrepare"));
      case "confirming":
        return this.#view.events.guard("beforeExport", {}, () => {
          // 확인을 기다리는 사이 다른 대상을 확인했으면 이 허용은 쓰지 않는다.
          const { stage, token } = this.#view.snapshot.export;
          return stage === "confirming" && token === snapshot.export.token ? this.#start() : undefined;
        });
      case "ready":
        return this.#run("downloadExport", core.json("exportDownload"));
      case "done": {
        // 끝난 뒤에는 고르는 칸이 없으므로 앞서 고른 것을 그대로 쓴다.
        const { scope, columns } = snapshot.export;
        return this.#apply({ scope, columns, keys: this.#spread.keys ?? [] });
      }
      case "failed": {
        if (!this.#view.options.exporting || snapshot.export.retry !== "prepare") return this.#retry();
        // 옵션이나 셀을 고친 뒤일 수 있으므로 처음부터 다시 확인한다.
        const { scope, columns } = snapshot.export;
        this.#apply({ scope, columns, keys: this.#spread.keys ?? [] });
        return this.#next();
      }
      default:
        return undefined;
    }
  }

  /** 요청하기 전에 알 수 있는 반출의 제한 */
  #checkRule(count = this.#view.snapshot.export.expectedCount) {
    const rule = this.#rule;
    if (!rule.allowed) throw new OmgrError("EXPORT_DENIED");
    this.#file.check();
    // 만드는 곳이 정해지기 전이다. 서버에 맡기는 것은 정해진 뒤에 다시 본다.
    checkMark(this.#view, this.#file.format ?? "xlsx", { server: !this.#view.options.exportLocal });
    if (count !== null && count > rule.max) throw new OmgrError("EXPORT_LIMIT");
    if (rule.reason === "required" && this.#file.reason === "") {
      this.reason.focus();
      throw new OmgrError("EXPORT_REASON_REQUIRED");
    }
  }

  /** 창을 연 뒤에 셀을 다시 골랐으면 지금 고른 것을 쓴다. */
  #chooseCells() {
    this.#spread = this.#view.cells.spread();
    if (this.#spread.keys === null) throw new OmgrError("EXPORT_UNLOADED");
    const { columns } = this.#view.snapshot.export;
    this.#view.core.call("exportChoose", JSON.stringify({ scope: "cells", columns, keys: this.#spread.keys }));
  }

  /** 체크한 열 */
  get #picked() {
    return [...this.#columns].filter(([, { input }]) => input.checked).map(([key]) => key);
  }

  /** 프리셋이나, null이면 옵션의 처음 값을 쓴다. 화면의 열은 그대로다. */
  #adopt(preset) {
    const keys = [...this.#columns.keys()];
    let lost = 0;
    let added = 0;
    if (preset) lost = this.#file.adopt(preset.settings);
    else {
      this.#file.reset();
      this.#file.settle();
    }
    const usual = this.#usual ?? keys;
    const match = preset ? matchColumns(preset.columns, keys, usual) : { columns: keys.filter((key) => usual.includes(key)), lost: 0, added: 0 };
    ({ added } = match);
    lost += match.lost;
    for (const [key, { input }] of this.#columns) input.checked = match.columns.includes(key);
    const next = this.#file.buildOptions();
    next.open = this.#options.open;
    this.#options.replaceWith(next);
    this.#options = next;
    this.#choose();
    return { lost, added };
  }

  #choose() {
    const scope = Object.keys(this.#scopes).find((name) => this.#scopes[name].checked) ?? "all";
    if (scope === "cells" && this.#view.snapshot.export.scope !== "cells") {
      // 고른 범위에 든 열만 내보낸다. 그 뒤에 더하거나 뺄 수 있다.
      this.#spread = this.#view.cells.spread();
      return this.#act(() => this.#apply({ scope, columns: this.#spread.columns, keys: this.#spread.keys ?? [] }));
    }
    return this.#act(() => this.#apply({ scope, columns: this.#picked, keys: scope === "cells" ? this.#spread.keys ?? [] : [] }));
  }

  #apply(choice) {
    this.#view.core.call("exportChoose", JSON.stringify(choice));
    this.#view.commit();
  }

  async #start() {
    const { core, options, snapshot } = this.#view;
    const { token } = snapshot.export;
    let { requires } = snapshot.export;
    if (requires.length === 0 && this.#rule.approval) requires = ["approval"];
    if (requires.length === 0) return this.#run("startExport", core.json("exportConfirm", randomKey()));

    // 승인하는 동안 대상이 바뀌면 토큰이 달라져 이 승인은 쓰지 않는다.
    const { controller: { signal } } = this.#activate("confirming");
    this.#view.commit();
    let approval = "";
    let failure = null;
    if (options.approveExport && !signal.aborted) {
      try {
        const request = { confirmationId: this.#confirmationId, requires, ...(this.#file.reason ? { reason: this.#file.reason } : {}) };
        approval = await askApproval(options.approveExport, request, { signal, waiting: (state) => {
          this.#awaiting = state;
          this.#view.commit();
        } });
      } catch (error) {
        failure = error;
      }
      this.#awaiting = null;
    }
    if (signal.aborted || this.#view.snapshot.export.token !== token) return undefined;
    this.#active = null;
    if (approval) return this.#run("startExport", core.json("exportConfirm", randomKey(), approval));
    const code = codeOf(failure, "EXPORT_APPROVAL_REQUIRED");
    core.call("exportFail", token, isAccessCode(code) ? code : "EXPORT_APPROVAL_REQUIRED");
    if (code === "APPROVAL_REFUSED") this.#hint = code;
    this.#view.commit({ requestId: failure?.requestId, code });
    return undefined;
  }

  #retry() {
    const { core, snapshot } = this.#view;
    const requestKey = snapshot.export.retry === "regenerate" ? randomKey() : undefined;
    const step = core.json("exportRetry", requestKey);
    const names = {
      prepare: "prepareExport",
      start: "startExport",
      status: "getExportStatus",
      download: "downloadExport",
    };
    return this.#run(names[step.action], step);
  }

  #activate(stage) {
    this.#active?.controller.abort();
    const controller = new AbortController();
    this.#active = { controller, stage };
    return this.#active;
  }

  async #run(name, { token, request: given }) {
    let request = given;
    const { core, options, snapshot } = this.#view;
    const work = this.#activate(STAGE_OF[name]);
    const { signal } = work.controller;
    const attemptOf = () => this.#view.jobs?.find(snapshot.export.jobId)?.job.attempt ?? null;
    const attempt = attemptOf();
    let failure = {};
    this.#view.commit();
    if (signal.aborted) return;
    if (name === "prepareExport") request = { ...request, ...(options.exporting ? this.#file.request(this.#given.reason) : this.#given) };
    try {
      const response = await options[name](request, { signal });
      if (name === "downloadExport" && options.exporting) await this.#checkFile(response?.blob);
      if (signal.aborted) return;
      if (work.left) {
        this.#followLate(response, snapshot.export.count);
        return;
      }
      // 받는 사이에 다시 만들었으면 앞선 파일이다.
      if (name === "downloadExport" && attemptOf() !== attempt) throw new OmgrError("EXPORT_FILE_EXPIRED");
      this.#accept(name, token, response);
      if (response?.status === "failed") {
        failure = { code: codeOf(response, null) };
        this.#failed(failure.code);
      }
      this.#lost = 0;
    } catch (error) {
      if (signal.aborted) return;
      if (work.left) {
        if (!this.#view.disposed) this.#view.later(this.#view.t.error(codeOf(error)));
        return;
      }
      // 상태를 한 번 묻지 못했다고 만들던 파일이 실패한 것은 아니다.
      if (name === "getExportStatus" && !this.#local && this.#askLater(error)) return;
      failure = { requestId: error?.requestId, code: codeOf(error) };
      // 파일의 옵션을 고쳐야 하는 실패는 고르는 화면으로 돌려보내고 까닭을 그대로 알린다.
      const fixable = OPTION_ERRORS.includes(failure.code);
      if (fixable) this.#hint = failure.code;
      core.call("exportFail", token, fixable ? "EXPORT_FILE_INVALID" : failure.code.startsWith("FILE_") ? "EXPORT_GENERATION_FAILED" : failure.code);
      this.#failed(failure.code);
    }
    this.#active = null;
    this.#view.commit(failure);
    // 화면에서 바로 만드는 파일은 더 물을 것이 없으면 한 번에 끝까지 간다.
    if (this.#local && ["confirming", "ready"].includes(this.#view.snapshot.export.stage)) await this.#next();
  }

  /** 창을 닫은 뒤에 시작됐다는 답이 왔다. */
  #followLate(response, count) {
    const { audit, disposed, events, jobs, options } = this.#view;
    if (disposed || typeof response?.jobId !== "string") return;
    events.emit("export", { count });
    audit.record("export", "started", { count });
    jobs.follow({ ...response, title: options.label, kind: "export" });
  }

  /** 잠깐의 오류면 간격을 두고 상태를 다시 묻는다. */
  #askLater(error) {
    this.#lost += 1;
    const wait = this.#view.wasm.retryWait(codeOf(error), this.#lost, this.#view.options.jobs?.retries ?? 3, retryAfterOf(error), Math.random());
    if (wait === undefined) {
      this.#lost = 0;
      return false;
    }
    this.#active = null;
    this.#ask(wait);
    return true;
  }

  #ask(wait) {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#act(() => this.#run("getExportStatus", this.#view.core.json("exportPoll")));
    }, wait);
  }

  /** 보관 기간이 끝나면 받기를 막고 다시 확인하게 한다. */
  #expire() {
    clearTimeout(this.#expiry);
    this.#expiry = null;
    if (this.#expiresAt === null || this.#view.snapshot.export.stage !== "ready") return;
    const left = this.#expiresAt - Date.now();
    this.#expiry = setTimeout(() => {
      if (left > 2 ** 31 - 1) {
        this.#expire();
        return;
      }
      this.#expiresAt = null;
      this.#view.core.call("exportFail", this.#view.snapshot.export.token, "EXPORT_FILE_EXPIRED");
      this.#view.commit();
    }, Math.max(Math.min(left, 2 ** 31 - 1), 0));
  }

  /** XLSX는 ZIP이다. 서버가 오류 화면이나 다른 형식을 돌려줬으면 저장하지 않는다. */
  async #checkFile(blob) {
    if (!(blob instanceof Blob) || blob.size === 0 || isAdded(this.#file.format)) return;
    const [first, second] = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
    const zip = first === 0x50 && second === 0x4b;
    // 나눈 CSV와 JSON은 ZIP으로 온다.
    if (zip && this.#file.format !== "xlsx" && /zip/.test(blob.type)) return;
    if (zip !== (this.#file.format === "xlsx")) throw new OmgrError("RESPONSE_INVALID");
  }

  /** 감사 기록에 남길 범위 */
  get #scope() {
    const { scope } = this.#view.snapshot.export;
    return this.#file.format ? `${this.#file.format}:${scope}` : scope;
  }

  get #given() {
    return this.#file.reason && this.#rule.reason !== "none" ? { reason: this.#file.reason } : {};
  }

  /** 확인, 생성과 다운로드의 실패를 남긴다. */
  #failed(code) {
    const { count } = this.#view.snapshot.export;
    const denied = isAccessCode(code) || ["EXPORT_DENIED", "EXPORT_LIMIT", "EXPORT_WATERMARK"].includes(code);
    this.#view.audit.record("export", denied ? "denied" : "failed", { code: code ?? undefined, count: count ?? undefined, scope: this.#scope, ...this.#given });
  }

  #accept(name, token, response) {
    const { core } = this.#view;
    if (name === "prepareExport") {
      this.#confirmationId = response?.confirmationId ?? null;
      const { max } = this.#rule;
      if (response?.count > max) throw new OmgrError("EXPORT_LIMIT");
      core.call("exportPrepared", token, JSON.stringify(response ?? null));
    } else if (name === "downloadExport") {
      const { blob, fileName } = response ?? {};
      if (!(blob instanceof Blob) || blob.size === 0) throw new OmgrError("RESPONSE_INVALID");
      if (core.call("exportDownloaded", token) !== "applied") return;
      this.#view.audit.record("export", "done", { count: this.#view.snapshot.export.count, scope: this.#scope, ...this.#given });
      saveBlob(blob, typeof fileName === "string" && fileName.trim() ? fileName : `export.${this.#file.format ?? "xlsx"}`);
    } else {
      const outcome = core.call("exportJob", token, JSON.stringify(response ?? null));
      const expiresAt = Date.parse(response?.expiresAt);
      this.#expiresAt = Number.isNaN(expiresAt) ? null : expiresAt;
      if (name === "startExport" && outcome === "applied") {
        // 앱의 목록에도 이 작업이 있다. 받은 결과를 두 번 알리지 않게 적어 둔다.
        if (!this.#local && this.#view.options.jobs && ["waiting", "ready"].includes(this.#view.core.json("snapshot").export.stage)) this.#view.jobs.follow({ jobId: response.jobId });
        const { count } = this.#view.snapshot.export;
        this.#view.events.emit("export", { count });
        this.#view.audit.record("export", "started", { count, scope: this.#scope, ...this.#given });
      }
    }
  }

  /** 단계가 바뀌면 이전 단계의 요청을 끊고, 대기 중이면 다음 상태 확인을 예약한다. */
  #follow(stage) {
    if (this.#active && this.#active.stage !== stage) {
      this.#active.controller.abort();
      this.#active = null;
    }
    if (stage !== "waiting") {
      clearTimeout(this.#timer);
      this.#timer = null;
    } else if (!this.#active && this.#timer === null) {
      this.#ask(this.#local ? LOCAL_POLL : this.#view.options.pollInterval);
    }
  }

  render() {
    const { snapshot } = this.#view;
    const { stage, retry } = snapshot.export;
    this.#follow(stage);
    this.#expire();
    if (stage !== "waiting") {
      this.#stopping = false;
      this.#stopError = null;
    }
    this.element.dataset.stage = stage;
    this.element.hidden = stage === "closed";
    const choosing = ["choosing", "checking", "confirming"].includes(stage) || retry === "prepare";
    if (!choosing) {
      // 권한을 잃은 열의 제목이 숨긴 칸에 남지 않게 한다.
      this.#columns = new Map();
      this.columnList.replaceChildren();
    }
    if (stage === "closed") {
      setText(this.message, "");
      setText(this.warning, "");
      return;
    }
    this.form.hidden = !choosing;
    if (choosing) this.#renderForm(snapshot);
    this.#renderMessage(snapshot.export);
    this.#renderPrimary(snapshot, choosing);
  }

  #renderForm({ total, matched, selectedCount, pageKeys, export: current }) {
    const { t, columnsByKey, cells, options } = this.#view;
    const { count } = cells.snapshot;
    const counts = { all: matched ?? total ?? (this.#view.uncounted ? null : 0), page: pageKeys.length, selected: selectedCount, cells: count };
    const names = { all: "exportAll", page: "exportPage", selected: "exportSelected", cells: "exportCells", everything: "exportEverything" };
    for (const [name, input] of Object.entries(this.#scopes)) {
      const parents = name === "page" ? this.#view.tree?.pathCount(pageKeys) ?? 0 : 0;
      setText(this.#scopeTexts[name], parents > 0 ? t("exportPageTree", { count: counts.page, matched: counts.page - parents, parents }) : counts[name] === null ? t("exportAllOpen") : t(names[name], { count: counts[name] }));
      input.checked = current.scope === name;
      input.disabled = counts[name] === 0 && current.scope !== name;
    }
    if (options.exporting) this.#renderFile(current);
    const { reason } = this.#rule;
    this.reasonField.hidden = reason === "none";
    setText(this.reasonField.firstChild, t(reason === "required" ? "exportReason" : "exportReasonOptional"));
    this.reason.toggleAttribute("required", reason === "required");

    // 화면에 놓은 열의 순서를 따른다.
    const keys = current.available;
    if (keys.join("\n") !== [...this.#columns.keys()].join("\n")) {
      this.#columns = new Map(keys.map((key) => {
        const input = h("input", { type: "checkbox", "data-focus": `export:${key}`, on: { change: () => this.#choose() } });
        const label = h("label", { className: "omgr-choice" }, input, h("span", { text: columnsByKey.get(key).title }));
        return [key, { input, label }];
      }));
      this.columnList.replaceChildren(...[...this.#columns.values()].map(({ label }) => label));
    }
    for (const [key, { input }] of this.#columns) input.checked = current.columns.includes(key);
    this.#presets?.refresh();
  }

  #renderFile(current) {
    this.#file.render();
    const { max } = this.#rule;
    this.#notes = [...(max === Infinity ? [] : [this.#view.t("exportLimit", { count: max })]), ...this.#file.notes(current.columns, this.#countOf(current))];
  }

  #countOf({ scope }) {
    const { total, matched, selectedCount, pageKeys } = this.#view.snapshot;
    return { all: matched ?? total, page: pageKeys.length, selected: selectedCount, cells: this.#spread.rows }[scope] ?? null;
  }

  #renderMessage(current) {
    const { options, t } = this.#view;
    const { stage, count, expectedCount } = current;
    const code = this.#hint ?? current.error;
    const warnings = [];
    let message = "";
    if (code === "EXPORT_LIMIT") message = t("error.EXPORT_LIMIT", { count: this.#rule.max });
    else if (code) message = t.error(code);
    else if (stage === "confirming" && this.#active) message = this.#awaiting ? approvalText(this.#awaiting, t) : t("export.approving");
    else if (stage === "confirming") message = t("export.confirming", { count });
    else if (stage === "waiting") message = this.#waitingText(current);
    else if (stage !== "choosing") message = t(`export.${stage}`);
    if (stage === "confirming") {
      if (current.countDiffers) warnings.push(t("export.countDiffers", { count, expected: expectedCount ?? 0 }));
      if (current.requires.length > 0) warnings.push(t("export.requires"));
      const parts = options.exporting ? this.#file.partsText(count) : "";
      if (parts) warnings.push(parts);
    }
    if (stage === "choosing") warnings.push(...this.#notes);
    if (stage === "waiting" && this.#stopError) warnings.push(t.error(this.#stopError));
    if (current.outdated) warnings.push(t("exportOutdated"));
    setText(this.message, message);
    // 스스로 멈춘 것은 잘못된 일이 아니다.
    this.message.classList.toggle("omgr-error", Boolean(code) && code !== "EXPORT_CANCELLED");
    setText(this.warning, warnings.join(" "));
    const known = stage === "waiting" && current.progress !== null;
    this.progress.hidden = !known;
    if (known) this.progress.value = current.progress;
  }

  #waitingText({ state }) {
    const { jobs, t } = this.#view;
    const now = this.#stopping || state === "cancelling" ? "cancelling" : state;
    const text = now && now !== "running" ? t(`export.state.${now}`) : t("export.waiting");
    return jobs && now !== "cancelling" ? `${text} ${t(this.#local ? "exportCloseHere" : "exportCloseSafe")}` : text;
  }

  #renderPrimary({ can, export: { stage, retry, state, jobId } }, choosing) {
    const { t, jobs } = this.#view;
    const entry = this.#local ? null : jobs?.find(jobId);
    this.checkButton.hidden = this.#awaiting === null;
    this.stopButton.hidden = stage !== "waiting" || !(this.#local || (entry && jobs.actions(entry).includes("cancel")));
    this.stopButton.disabled = this.#stopping || state === "cancelling";
    const labels = {
      choosing: this.#local && !this.#view.servedExports ? "exportStart" : "exportCheck",
      confirming: "exportStart",
      ready: "exportDownload",
      done: "exportAgain",
      failed: retry && `retry.${retry}`,
    };
    const label = labels[stage];
    this.primary.hidden = !label;
    if (label) setText(this.primary, t(label));
    // 목록을 다시 조회하는 동안에는 새 대상을 확인하거나 시작할 수 없다.
    this.primary.disabled = (choosing && !can.export) || (stage === "confirming" && this.#active !== null);
  }
}
