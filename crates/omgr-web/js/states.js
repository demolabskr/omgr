// 빈 화면, 오류와 로딩 표시

import { button, h, setText } from "./dom.js";
import { veil } from "./veil.js";

/** 안내를 바꿀 수 있는 상황. 나머지 상태는 기본 안내를 쓴다. */
export const STATE_NAMES = ["empty", "noMatch", "denied", "serverError", "offline", "needsInput"];
export const LOADING_NAMES = ["skeleton", "spinner", "progress", "bar", "keep"];

const ICONS = { empty: "○", noMatch: "⌕", denied: "⊘", serverError: "!", offline: "⚡", needsInput: "⌄", needsParent: "○" };
const SKELETON_ROWS = 8;
const SKELETON_COLUMNS = 6;

export function situationOf({ status, error }) {
  if (status === "failed") {
    if (error === "NETWORK_ERROR") return "offline";
    return error === "RESPONSE_INVALID" ? "responseInvalid" : "serverError";
  }
  if (status === "denied" && error === "SESSION_EXPIRED") return "sessionExpired";
  return status === "ready" || status === "idle" || status === "loading" ? null : status;
}

export class StateArea {
  #t;
  #states;
  #actions;
  #drawn = null;

  /** `actions`는 `{ retry, reset, fill, failed }` */
  constructor({ t, states, actions }) {
    this.#t = t;
    this.#states = states;
    this.#actions = actions;
    this.status = h("p", { className: "omgr-status", role: "status" });
    this.content = h("div", { className: "omgr-state-content" });
    this.element = h("div", { className: "omgr-state", tabindex: "-1" }, this.content, this.status);
  }

  /** `parent`는 상위 표에서 고르기를 기다릴 때의 안내다. 기다리지 않으면 null이다. */
  render(snapshot, { canReset, parent = null }) {
    const waiting = snapshot.status === "needsInput" && parent !== null;
    const name = waiting ? "needsParent" : situationOf(snapshot);
    const drawn = `${name}/${canReset}/${snapshot.status === "loading"}`;
    if (drawn === this.#drawn) return;
    this.#drawn = drawn;
    this.element.dataset.situation = name ?? "";
    if (!name) {
      this.content.replaceChildren();
      this.element.replaceChildren(this.content, this.status);
      setText(this.status, snapshot.status === "loading" ? this.#t("status.loading") : "");
      return;
    }
    const custom = this.#states[name] ?? {};
    const title = custom.title ?? (waiting && parent !== "" ? parent : this.#t(`status.${name}`));
    const parts = [];
    const icon = custom.icon ?? ICONS[name];
    if (icon) parts.push(h("span", { className: "omgr-state-icon", "aria-hidden": "true" }, icon));
    if (custom.render) {
      try {
        parts.splice(0, parts.length, custom.render({ situation: name }));
      } catch (error) {
        this.#actions.failed(error);
      }
    }
    // 안내 문구는 한 곳에서만 읽히도록 status에 둔다.
    setText(this.status, title);
    const extra = [];
    const description = custom.description ?? (custom.title === undefined ? this.#description(name) : "");
    if (description) extra.push(h("p", { className: "omgr-state-text", text: description }));
    const buttons = [];
    if (["serverError", "offline", "responseInvalid"].includes(name)) {
      buttons.push(button(this.#t("retry"), this.#actions.retry, "omgr-button omgr-retry"));
    }
    if ((name === "noMatch" || name === "invalidQuery") && canReset) buttons.push(button(this.#t("resetConditions"), this.#actions.reset));
    if (name === "needsInput") buttons.push(button(this.#t("fillRequired"), this.#actions.fill, "omgr-button omgr-primary"));
    if (custom.action) buttons.push(button(custom.action.label, () => custom.action.run(), "omgr-button omgr-primary"));
    if (buttons.length > 0) extra.push(h("div", { className: "omgr-state-actions" }, ...buttons));
    this.content.replaceChildren(...parts);
    this.element.replaceChildren(this.content, this.status, ...extra);
  }

  #description(name) {
    return this.#t.optional(`status.${name}.text`);
  }
}

export class LoadingArea {
  #t;
  #modes;
  #failed;
  #shown = null;
  #spinner;

  constructor({ t, loading, columns, failed }) {
    this.#t = t;
    this.#modes = loading;
    this.#spinner = loading.spinner;
    this.#failed = failed;
    this.columns = Math.min(columns, SKELETON_COLUMNS);
    this.element = h("div", { className: "omgr-loading", hidden: "" });
  }

  /** 멀리 옮겨 간 자리의 행을 아직 하나도 받지 않았는지 */
  #far = false;
  #busy = [false, false];

  far(on) {
    if (on === this.#far) return;
    this.#far = on;
    this.render(...this.#busy);
  }

  /** `first`면 보여 줄 이전 행이 없다. */
  render(busy, first) {
    this.#busy = [busy, first];
    const mode = busy ? this.#modes[first ? "initial" : "refresh"] : this.#far ? "far" : null;
    this.element.toggleAttribute("data-first", busy && first);
    if (mode === this.#shown) return;
    this.#shown = mode;
    this.element.hidden = mode === null || mode === "keep";
    this.element.dataset.mode = typeof mode === "function" ? "custom" : mode ?? "";
    this.element.replaceChildren(...(mode === null ? [] : this.#content(mode)));
  }

  #content(mode) {
    if (typeof mode === "function") {
      try {
        return [mode()];
      } catch (error) {
        this.#failed(error);
        return [];
      }
    }
    if (mode === "skeleton") {
      const line = () => h("div", { className: "omgr-skeleton-row" },
        ...Array.from({ length: this.columns }, () => h("span", { className: "omgr-skeleton-cell" })));
      return Array.from({ length: SKELETON_ROWS }, line);
    }
    if (mode === "spinner" || mode === "far") return [veil({ quiet: true, spinner: this.#spinner })];
    if (mode === "progress") {
      this.bar = h("progress", { className: "omgr-progress", max: "1", "aria-label": this.#t("status.loading") });
      return [this.bar];
    }
    return mode === "bar" ? [h("span", { className: "omgr-loading-bar" })] : [];
  }

  /** 모르는 진행량을 임의의 백분율로 보이지 않도록 받은 값만 쓴다. */
  progress(value) {
    if (this.#shown === "progress" && Number.isFinite(value) && value >= 0 && value <= 1) this.bar.value = value;
  }
}
