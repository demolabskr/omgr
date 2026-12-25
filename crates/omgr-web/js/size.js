// 표의 높이, 경계 끌기, 최대화와 전체 화면.

import { h } from "./dom.js";
import { SPLIT_HEIGHT } from "./panes.js";

const SMALLEST = 160;
const STEP = 24;
/** 남는 높이를 갖는 본문 */
const FLEXIBLE = ".omgr-stage, .omgr-main, .omgr-body";
const FOCUSABLE = "a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]";

/** 최대화한 표의 수. 여럿이면 마지막 표가 끝날 때 페이지의 스크롤을 푼다. */
let locks = 0;
let overflow = "";

function lockPage() {
  const { style } = document.documentElement;
  if (locks === 0) {
    overflow = style.overflow;
    style.overflow = "hidden";
  }
  locks += 1;
}

function unlockPage() {
  locks -= 1;
  if (locks === 0) document.documentElement.style.overflow = overflow;
}

export class SizeLayer {
  #view;
  #observer = null;
  /** 표의 너비와 본문 밖의 줄들을 본다. */
  #parts = null;
  #partsFrame = null;
  #sign = null;
  #frame = null;
  /** 최대화하기 전의 위치와 초점 */
  #before = null;
  #height = null;
  /** 최대화를 풀 때마다 는다. 그 전에 청한 전체 화면은 쓰지 않는다. */
  #turn = 0;
  maximized = false;
  full = false;

  constructor(view) {
    this.#view = view;
    const { resizableHeight } = view.options;
    const kept = view.memory.height;
    if (resizableHeight && Number.isFinite(kept) && kept >= SMALLEST) this.#height = kept;
    globalThis.addEventListener("resize", this.#follow);
    document.addEventListener("fullscreenchange", this.#onFullscreen);
    view.host.addEventListener("keydown", this.#onKey);
  }

  dispose() {
    this.#observer?.disconnect();
    this.#parts?.disconnect();
    cancelAnimationFrame(this.#frame);
    cancelAnimationFrame(this.#partsFrame);
    globalThis.removeEventListener("resize", this.#follow);
    document.removeEventListener("fullscreenchange", this.#onFullscreen);
    const { host } = this.#view;
    host.removeEventListener("keydown", this.#onKey);
    if (this.maximized) this.restore({ quiet: true });
    delete host.dataset.height;
    for (const name of ["--omgr-height", "--omgr-max-height", "--omgr-min-height"]) host.style.removeProperty(name);
  }

  /** 표 안에서 세로로 스크롤하는지. 아니면 페이지가 스크롤한다. */
  get inner() {
    return this.maximized || this.#given || Boolean(this.#view.panes?.on);
  }

  /** 앱이 높이를 정했는지 */
  get #given() {
    const { height, maxHeight, resizableHeight } = this.#view.options;
    return height !== "auto" || maxHeight !== null || resizableHeight;
  }

  /** 화면에 들어오는 만큼 채우는지. 높이를 정하지 않은 표도 나누면 표 안에서 스크롤해야 한다. */
  get #filling() {
    const { height } = this.#view.options;
    return height === "fill" || (!this.#given && Boolean(this.#view.panes?.on));
  }

  attach() {
    const { host, options } = this.#view;
    this.#observer?.disconnect();
    this.#observer = null;
    this.handle = null;
    if (options.resizableHeight) {
      this.handle = h("div", {
        className: "omgr-height-handle", role: "separator", tabindex: "0", "aria-orientation": "horizontal", "aria-label": this.#view.t("heightHandle"), title: this.#view.t("heightHandle"),
        "data-focus": "height", on: { pointerdown: (event) => this.#onPress(event), keydown: (event) => this.#onHandleKey(event), dblclick: () => this.#resize(null) },
      });
      host.append(this.handle);
    }
    if (this.#filling) {
      // 위의 내용이 늘거나 줄면 표의 시작 위치가 바뀐다.
      this.#observer = new ResizeObserver(this.#follow);
      this.#observer.observe(document.body);
    }
    this.#parts?.disconnect();
    this.#parts = new ResizeObserver(() => {
      cancelAnimationFrame(this.#partsFrame);
      this.#partsFrame = requestAnimationFrame(() => { if (this.#signNow() !== this.#sign) this.apply(); });
    });
    for (const element of [host, ...host.children]) this.#parts.observe(element);
    this.apply();
  }

  /** 끌어서 바꾼 높이를 잊는다. */
  reset() {
    this.#height = null;
    this.apply();
  }

  #follow = () => {
    if (!this.#filling || this.maximized) return;
    cancelAnimationFrame(this.#frame);
    this.#frame = requestAnimationFrame(() => this.apply());
  };

  #space() {
    const { host, options } = this.#view;
    const top = host.getBoundingClientRect().top + globalThis.scrollY;
    return Math.max(Math.floor(globalThis.innerHeight - top - options.bottomGap), options.minHeight ?? (options.height === "fill" ? SMALLEST : SPLIT_HEIGHT));
  }

  apply() {
    const { host, options } = this.#view;
    const { height, minHeight, maxHeight } = options;
    const px = (value) => (value === null ? null : `${value}px`);
    let value = null;
    if (this.maximized) value = "100%";
    else if (this.#height !== null) value = px(this.#height);
    else if (this.#filling) value = px(this.#space());
    else if (height === "parent") value = "100%";
    else if (height !== "auto") value = px(height);
    // 나눈 영역은 남은 높이를 비율로 나누므로 높이가 정해져 있어야 한다.
    if (value === null && this.#view.panes?.on) value = px(maxHeight ?? this.#space());
    if (value !== null) host.dataset.height = "fixed";
    else if (this.inner) host.dataset.height = "fit";
    else delete host.dataset.height;
    const set = (name, given) => {
      if (given === null) host.style.removeProperty(name);
      else host.style.setProperty(name, given);
    };
    set("--omgr-height", value);
    set("--omgr-max-height", this.maximized ? null : px(maxHeight));
    set("--omgr-min-height", this.maximized ? null : px(minHeight));
    if (value !== null && value !== "100%") this.#stretch();
    this.#sign = this.#signNow();
    if (this.handle) this.handle.hidden = this.maximized;
  }

  /** 본문을 뺀 줄들의 높이와 표의 너비. 이것이 달라질 때만 높이를 다시 맞춘다. */
  #signNow() {
    const { host } = this.#view;
    return [host.clientWidth, ...[...host.children].map((element) => (element.matches(FLEXIBLE) ? "" : element.offsetHeight))].join();
  }

  /** 좁아서 줄이 늘면 본문의 최소 높이가 정한 높이에 들어가지 않는다. 그만큼 표를 늘린다. */
  #stretch() {
    const { host } = this.#view;
    const gap = Number.parseFloat(getComputedStyle(host).rowGap) || 0;
    let needed = 0;
    let count = 0;
    for (const element of host.children) {
      const style = getComputedStyle(element);
      if (style.display === "none" || ["absolute", "fixed"].includes(style.position)) continue;
      // `auto` 여백은 남는 자리다.
      needed += element.getBoundingClientRect().height + Number.parseFloat(style.marginTop) + Number.parseFloat(style.marginBottom);
      count += 1;
    }
    const extra = Math.ceil(needed + gap * Math.max(count - 1, 0) - host.clientHeight - 0.5);
    if (extra <= 0) return;
    host.style.setProperty("--omgr-height", `${host.offsetHeight + extra}px`);
  }

  // ── 높이 끌기 ─────────────────────────────────────────────────

  #resize(height, { keep = true } = {}) {
    const { minHeight } = this.#view.options;
    this.#height = height === null ? null : Math.max(Math.round(height), minHeight ?? SMALLEST);
    this.apply();
    for (const layer of this.#view.rows.layers) layer.onScroll();
    if (keep) this.#view.memory.height = this.#height;
    this.handle?.setAttribute("aria-valuenow", String(this.#view.host.offsetHeight));
  }

  #onHandleKey(event) {
    const step = { ArrowUp: -STEP, ArrowDown: STEP }[event.key];
    if (step !== undefined) this.#resize(this.#view.host.offsetHeight + step);
    else if (event.key === "Home") this.#resize(null);
    else return;
    event.preventDefault();
  }

  #onPress(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    const { handle } = this;
    const [start, y] = [this.#view.host.offsetHeight, event.clientY];
    const before = this.#height;
    let moved = false;
    handle.setPointerCapture(event.pointerId);
    const move = ({ clientY }) => {
      moved ||= Math.abs(clientY - y) > 2;
      if (moved) this.#resize(start + clientY - y, { keep: false });
    };
    const end = (cancelled) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", cancel);
      if (moved) this.#resize(cancelled ? before : this.#height);
    };
    const up = () => end(false);
    const cancel = () => end(true);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", cancel);
  }

  // ── 최대화와 전체 화면 ────────────────────────────────────────

  toggleMaximized() {
    if (this.maximized) this.restore();
    else this.maximize();
  }

  maximize() {
    if (this.maximized) return;
    const { host, rows } = this.#view;
    const active = host.getRootNode().activeElement;
    this.#before = {
      active: host.contains(active) ? active : null, anchor: rows.anchor, x: globalThis.scrollX, y: globalThis.scrollY,
      attributes: ["popover", "role", "aria-modal", "aria-label"].map((name) => [name, host.getAttribute(name)]),
    };
    this.maximized = true;
    lockPage();
    // 맨 위 층에 올리면 부모의 transform이나 z-index에 가려지지 않는다.
    host.setAttribute("popover", "manual");
    host.setAttribute("role", "dialog");
    host.setAttribute("aria-modal", "true");
    host.setAttribute("aria-label", this.#view.options.label);
    host.classList.add("omgr-maximized");
    host.showPopover();
    this.#changed();
  }

  restore({ quiet = false } = {}) {
    if (!this.maximized) return;
    if (this.full && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    const { host } = this.#view;
    const { attributes, x, y } = this.#before;
    this.maximized = false;
    this.full = false;
    this.#turn += 1;
    if (host.matches(":popover-open")) host.hidePopover();
    for (const [name, value] of attributes) {
      if (value === null) host.removeAttribute(name);
      else host.setAttribute(name, value);
    }
    host.classList.remove("omgr-maximized");
    unlockPage();
    if (!quiet) this.#changed();
    globalThis.scrollTo(x, y);
    this.#before = null;
  }

  /** 스크롤하는 주체가 바뀌었다. 보던 행과 초점을 그대로 둔다. */
  #changed() {
    const { active, anchor } = this.#before;
    this.apply();
    this.#view.resized(anchor);
    if (active?.isConnected) active.focus({ preventScroll: true });
    else if (this.maximized) this.#view.scroll.focus({ preventScroll: true });
  }

  async toggleFullscreen() {
    if (this.full) {
      this.restore();
      return;
    }
    const { host } = this.#view;
    const already = this.maximized;
    if (!already) this.maximize();
    const turn = this.#turn;
    try {
      // 맨 위 층에 popover로 올라간 요소는 전체 화면으로 바꿀 수 없다.
      host.hidePopover();
      host.removeAttribute("popover");
      await host.requestFullscreen();
      if (turn !== this.#turn) {
        // 기다리는 사이 원래 크기로 돌렸거나 표를 뗐다.
        if (document.fullscreenElement === host) document.exitFullscreen().catch(() => {});
        return;
      }
      this.full = true;
      this.#view.commit();
    } catch {
      if (turn !== this.#turn) return;
      host.setAttribute("popover", "manual");
      host.showPopover();
      this.#view.say(this.#view.t("fullscreenRefused"));
    }
  }

  #onFullscreen = () => {
    // 브라우저의 Esc나 단추로 끝냈다.
    if (this.full && document.fullscreenElement !== this.#view.host) this.restore();
  };

  /** 최대화하면 Tab이 뒤의 페이지로 나가지 않는다. 안쪽이 쓰지 않은 Esc는 원래 크기로 돌린다. */
  #onKey = (event) => {
    if (!this.maximized || event.defaultPrevented) return;
    const { host } = this.#view;
    if (event.key === "Escape") {
      event.preventDefault();
      this.restore();
    } else if (event.key === "Tab") {
      const list = [...host.querySelectorAll(FOCUSABLE)].filter((element) => element.tabIndex >= 0 && element.checkVisibility());
      const active = host.getRootNode().activeElement;
      const [first, last] = [list[0], list.at(-1)];
      if (event.shiftKey ? active !== first : active !== last) {
        // Safari는 단추와 링크를 건너뛰므로 마지막 항목에 닿기 전에 나갈 수 있다.
        setTimeout(() => {
          if (this.maximized && document.hasFocus() && !host.contains(host.getRootNode().activeElement)) (event.shiftKey ? last : first)?.focus();
        });
        return;
      }
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  };
}
