// 작업 목록과 완료 알림. 상태는 JobLayer가 갖고 여기서는 그리기와 입력만 맡는다.

import { button, h, isUsable, mark, setText } from "./dom.js";
import { askBrowserNotice, browserNotice, showBrowserNotice } from "./job-notify.js";
import { isActive } from "./jobs.js";
import { secondsLeft } from "./retry.js";

/** 완료 알림이 머무는 시간(ms). 실패는 닫을 때까지 남는다. */
const STAY = 12_000;
/** 한 번에 보이는 알림 */
const MOST = 3;

/** 작업의 수와 시각을 적는 함수 */
export function jobTexts({ t, options: { locale, region } }) {
  const number = new Intl.NumberFormat(locale);
  const zone = { timeZone: region?.timeZone ?? undefined };
  const day = new Intl.DateTimeFormat(locale, { dateStyle: "short", ...zone });
  const clock = new Intl.DateTimeFormat(locale, { timeStyle: "short", ...zone });
  const full = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short", ...zone });
  // 오늘이면 시각만 적는다.
  return { t, number: (value) => number.format(value), time: (at) => (day.format(at) === day.format(Date.now()) ? clock : full).format(at) };
}

/** 건수, 남은 시간과 순서를 붙인 상태 한 줄 */
export function statusText(entry, { t, number }) {
  const { job, busy, wait } = entry;
  if (wait) return t("jobWait", { seconds: secondsLeft(wait.until), next: wait.next, limit: wait.limit });
  // 취소됐다는 답을 받기 전에는 취소됐다고 하지 않는다.
  const state = busy === "cancel" ? "cancelling" : job.state;
  const parts = [state === job.state && job.statusTitle ? job.statusTitle : t(`job.${state}`)];
  if (isActive(state)) {
    if (state === "queued" && job.position > 0) parts.push(t("jobPosition", { count: number(job.position) }));
    if (job.done !== null && job.total !== null) parts.push(t("jobCount", { done: number(job.done), total: number(job.total) }));
    else if (job.done !== null) parts.push(t("jobDone", { done: number(job.done) }));
    if (job.remaining !== null && state !== "cancelling") parts.push(job.remaining < 60 ? t("jobSoon") : t("jobRemaining", { minutes: number(Math.round(job.remaining / 60)) }));
  } else if (job.applied !== null) {
    parts.push(t("jobApplied", { count: number(job.applied) }));
    if (job.excluded > 0) parts.push(t("jobExcluded", { count: number(job.excluded) }));
  } else if (["done", "partial"].includes(state) && job.total !== null) parts.push(t("jobRows", { count: number(job.total) }));
  return parts.join(" · ");
}

export class JobPanel {
  #view;
  #items = new Map();
  #tick = null;
  #open = false;
  /** 한 번 더 누르면 멈출 남의 작업 */
  #sure = null;

  constructor(view) {
    this.#view = view;
    this.build();
  }

  /** 언어를 바꾸면 화면만 다시 만든다. */
  build() {
    const { t } = this.#view;
    this.#items.clear();
    this.list = h("ul", { className: "omgr-jobs-list" });
    this.empty = h("p", { className: "omgr-panel-empty", text: t("jobsEmpty") });
    this.problem = h("p", { className: "omgr-error", role: "status" });
    this.again = button(t("jobsCheckAgain"), () => this.#view.jobs.refresh());
    this.moreButton = button(t("jobsMore"), () => this.#view.jobs.more());
    // 물어볼 수 있을 때만 보인다. 누르기 전에는 묻지 않는다.
    this.allow = button(t("jobsAllowNotice"), () => askBrowserNotice().then(() => {
      if (!this.#open) return;
      this.render();
      // 숨은 단추에 초점을 두면 키보드로 닫을 수 없다.
      if (this.allow.hidden) this.focus();
    }));
    this.body = h("div", { className: "omgr-jobs omgr-wait", tabindex: "-1" }, this.allow, this.problem, this.again, this.empty, this.list, this.moreButton);
    const close = button("×", () => this.#view.windows.close("jobs"), "omgr-settings-close");
    close.setAttribute("aria-label", t("panelClose"));
    this.element = h("div", {
      className: "omgr-settings omgr-jobs-box", role: "dialog", "aria-label": t("jobs"), hidden: "", tabindex: "-1",
      on: { keydown: (event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        this.#view.windows.close("jobs");
      } },
    }, h("div", { className: "omgr-settings-head" }, h("h2", { className: "omgr-settings-name", text: t("jobs") }), close), this.body);
  }

  get isOpen() {
    return this.#open;
  }

  show() {
    this.#open = true;
    this.element.hidden = false;
    this.#view.jobNotices?.clear();
    this.#view.jobs.see();
    this.#view.jobs.refresh();
    this.render();
  }

  hide() {
    this.#open = false;
    this.element.hidden = true;
    clearInterval(this.#tick);
    this.#tick = null;
    // 숨긴 목록에 작업 이름을 남기지 않는다.
    this.#items.clear();
    this.list.replaceChildren();
  }

  focus() {
    ([...this.body.querySelectorAll("button")].find(isUsable) ?? this.body).focus({ preventScroll: true });
  }

  dispose() {
    this.hide();
  }

  render() {
    this.#badge();
    if (!this.#open) return;
    const { jobs } = this.#view;
    const { t } = this.#view;
    const { list } = jobs;
    const active = this.element.getRootNode().activeElement;
    const held = this.body.contains(active) ? active.dataset.focus : null;
    setText(this.problem, jobs.error ? `${t("jobsFailed")} ${t.error(jobs.error)}` : "");
    this.problem.hidden = !jobs.error;
    this.again.hidden = !jobs.error;
    this.allow.hidden = !(this.#view.jobNotices && this.#view.options.jobs?.notify.browser && browserNotice() === "default");
    setText(this.empty, t(jobs.filtered ? "jobsNoMatch" : "jobsEmpty"));
    this.empty.hidden = list.length > 0 || Boolean(jobs.error) || jobs.checking;
    mark(this.body, "aria-busy", jobs.checking && list.length === 0);
    this.#view.drawn?.();
    this.moreButton.hidden = !jobs.hasMore;
    const kept = new Set(list.map(({ job }) => job.jobId));
    for (const jobId of this.#items.keys()) if (!kept.has(jobId)) this.#items.delete(jobId);
    const elements = list.map((entry) => this.#item(entry));
    // 그대로인 항목을 옮기면 초점을 잃는다.
    if (elements.length !== this.list.children.length || elements.some((element, index) => this.list.children[index] !== element)) this.list.replaceChildren(...elements);
    if (held && this.element.getRootNode().activeElement !== active) {
      const next = [...this.body.querySelectorAll("[data-focus]")].find((element) => element.dataset.focus === held);
      (next && isUsable(next) ? next : this.body).focus({ preventScroll: true });
    }
    const waiting = list.some(({ wait }) => wait);
    if (waiting && this.#tick === null) this.#tick = setInterval(() => this.render(), 1000);
    else if (!waiting && this.#tick !== null) {
      clearInterval(this.#tick);
      this.#tick = null;
    }
  }

  /** 숫자는 진행 중인 수이고 점은 아직 보지 않은 결과다. */
  #badge() {
    const { bar, jobs, t } = this.#view;
    const { active, unseen } = jobs.counts;
    const label = [t("jobs"), active > 0 && t("jobsActive", { count: active }), unseen > 0 && t("jobsUnseen", { count: unseen })].filter(Boolean).join(", ");
    const shown = this.#view.options.jobs?.notify.badge !== false;
    bar?.badge("jobs", { count: shown ? active : 0, dot: shown && unseen > 0, label });
  }

  #item(entry) {
    const { jobs, t } = this.#view;
    const { job, busy, wait, error, via } = entry;
    let item = this.#items.get(job.jobId);
    if (!item) {
      item = {
        drawn: "", title: h("strong", { className: "omgr-jobs-title" }), status: h("p", { className: "omgr-jobs-status" }), meta: h("p", { className: "omgr-jobs-meta" }),
        progress: h("progress", { className: "omgr-progress", max: "1" }), problem: h("p", { className: "omgr-error" }), actions: h("div", { className: "omgr-export-actions" }),
      };
      item.element = h("li", { className: "omgr-jobs-item", "data-job": job.jobId }, item.title, item.status, item.progress, item.problem, item.meta, item.actions);
      this.#items.set(job.jobId, item);
    }
    const title = job.title || t(`jobKind.${job.kind === "import" ? "import" : "export"}`);
    setText(item.title, title);
    item.element.dataset.state = busy === "cancel" ? "cancelling" : job.state;
    setText(item.status, statusText(entry, this.#view.jobTexts));
    const known = isActive(job.state) && job.progress !== null && !wait;
    item.progress.hidden = !known;
    if (known) item.progress.value = job.progress;
    item.progress.setAttribute("aria-label", t("jobProgress", { title }));
    // 관리자가 멈췄거나 한도를 넘은 까닭도 적는다.
    const code = error ?? (job.state === "failed" ? job.code ?? "SERVER_ERROR" : job.state === "cancelled" ? job.code : null);
    setText(item.problem, code ? t.error(code) : "");
    item.problem.hidden = !code;
    setText(item.meta, this.#meta(entry));
    item.meta.hidden = item.meta.textContent === "";
    const actions = jobs.actions(entry);
    const sure = this.#sure === job.jobId;
    const drawn = JSON.stringify([actions, busy, Boolean(wait), title, sure]);
    if (drawn !== item.drawn) {
      item.drawn = drawn;
      const make = (name, run) => {
        const control = button(t(`jobAction.${name}`), run, name === "download" ? "omgr-button omgr-primary" : undefined);
        control.dataset.focus = `${name}:${job.jobId}`;
        control.setAttribute("aria-label", `${title} ${t(`jobAction.${name}`)}`);
        control.disabled = busy !== null && name !== "now";
        return control;
      };
      item.actions.replaceChildren(...[
        ...(wait ? [make("now", () => jobs.hurry(job.jobId))] : []),
        ...(via.open ? [make("open", () => via.open())] : []),
        ...actions.map((name) => {
          if (name !== "cancel" || job.owner === null) return make(name, () => jobs.act(name, job.jobId));
          // 남의 작업은 한 번 더 눌러야 멈춘다.
          const control = make(name, () => {
            this.#sure = sure ? null : job.jobId;
            if (sure) jobs.act(name, job.jobId);
            else this.render();
          });
          if (sure) {
            // 이름이 바뀌지 않으면 화면 낭독기는 한 번 더 누르라는 것을 모른다.
            control.removeAttribute("aria-label");
            setText(control, t("jobsCancelSure", { owner: job.owner }));
          }
          control.classList.toggle("omgr-danger-button", sure);
          return control;
        }),
        ...(via.local && !isActive(job.state) ? [make("drop", () => jobs.drop(job.jobId))] : []),
      ]);
    }
    item.actions.hidden = item.actions.children.length === 0;
    return item.element;
  }

  #meta({ job, via, from }) {
    const { t, jobTexts: { time } } = this.#view;
    return [
      job.owner !== null && t("jobOwner", { owner: job.owner }),
      from,
      job.createdAt !== null && t("jobStarted", { time: time(job.createdAt) }),
      job.asOf !== null && t(job.basisMissed ? "jobAsOfMissed" : "jobAsOf", { time: time(job.asOf) }),
      job.expiresAt !== null && ["done", "partial"].includes(job.state) && t("jobExpires", { time: time(job.expiresAt) }),
      job.downloads && ["done", "partial"].includes(job.state) && t("jobDownloads", job.downloads),
      via.local && t("jobLocal"),
    ].filter(Boolean).join(" · ");
  }
}

/** 표 위에 뜨는 완료와 실패의 알림 */
export class JobNotices {
  #view;
  #shown = new Map();

  constructor(view) {
    this.#view = view;
    const place = view.options.jobs?.notify.toast;
    this.element = h("div", { className: "omgr-job-notices", role: "status", ...(typeof place === "string" ? { "data-place": place } : {}) });
  }

  clear() {
    for (const { timer } of this.#shown.values()) clearTimeout(timer);
    this.#shown.clear();
    this.element.replaceChildren();
  }

  /** 볼 수 없게 됐거나 지운 작업의 알림을 거둔다. */
  keep(has) {
    for (const jobId of [...this.#shown.keys()]) if (!has(jobId)) this.#close(jobId);
  }

  #close(jobId) {
    const shown = this.#shown.get(jobId);
    if (!shown) return;
    clearTimeout(shown.timer);
    const inside = shown.element.contains(this.element.getRootNode().activeElement);
    shown.element.remove();
    this.#shown.delete(jobId);
    if (inside) this.#view.scroll.focus({ preventScroll: true });
  }

  show(job) {
    const view = this.#view;
    if (view.jobPanel.isOpen) return;
    const { t, jobs, jobTexts: { time, number } } = view;
    const { jobId, state, kind } = job;
    const title = job.title || t(`jobKind.${kind === "import" ? "import" : "export"}`);
    const text = [
      t(`jobNotice.${kind === "import" ? "import" : "export"}.${state}`, { title, applied: number(job.applied ?? 0), excluded: number(job.excluded ?? 0) }),
      state === "failed" && t.error(job.code ?? "SERVER_ERROR"),
      job.basisMissed && job.asOf !== null && t("jobAsOfMissed", { time: time(job.asOf) }),
    ].filter(Boolean).join(" ");
    const entry = jobs.find(jobId);
    const able = jobs.actions(entry);
    const go = (name) => {
      this.#close(jobId);
      jobs.see();
      jobs.act(name, jobId).then((done) => { if (!done && !view.disposed) view.windows.open("jobs"); });
    };
    const actions = [
      ...["download", "retry", "regenerate"].filter((name) => able.includes(name) && (name !== "retry" || state === "failed")).map((name) => ({ label: t(`jobAction.${name}`), run: () => go(name) })),
      entry.via.open && { label: t("jobAction.open"), run: () => { this.#close(jobId); entry.via.open(); } },
      { label: t("jobsOpen"), run: () => { this.#close(jobId); view.windows.open("jobs"); } },
    ].filter(Boolean);
    const { browser, send, toast: wanted } = view.options.jobs?.notify ?? { browser: false, send: null, toast: true };
    if (send) {
      try {
        send({ jobId, kind, state, title, text });
      } catch (error) {
        view.handlerFailed(error);
      }
    }
    if (browser) showBrowserNotice({ jobId, title: view.options.label ?? t("jobs"), text, toast: wanted !== false, open: () => { if (!view.disposed) view.windows.open("jobs"); } });
    if (wanted === false) return;
    const { toast } = view.components;
    if (toast) {
      toast({ text, kind: "job", actions });
      setText(view.notice, text);
      return;
    }
    this.#close(jobId);
    const close = button("×", () => this.#close(jobId), "omgr-settings-close");
    close.setAttribute("aria-label", t("jobNoticeClose"));
    const element = h("div", { className: "omgr-job-notice", "data-state": state }, h("span", { className: "omgr-job-notice-text", text }),
      ...actions.map(({ label, run }) => button(label, run)), close);
    const shown = { element, timer: null };
    if (state === "done") {
      // 읽거나 누르려는 사이에 사라지지 않게 한다.
      const leave = () => {
        clearTimeout(shown.timer);
        shown.timer = setTimeout(() => this.#close(jobId), STAY);
      };
      const stay = () => clearTimeout(shown.timer);
      for (const [name, run] of [["pointerenter", stay], ["focusin", stay], ["pointerleave", leave], ["focusout", leave]]) element.addEventListener(name, run);
      leave();
    }
    this.#shown.set(jobId, shown);
    this.element.append(element);
    for (const old of [...this.#shown.keys()].slice(0, -MOST)) this.#close(old);
  }
}
