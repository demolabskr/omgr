// 빠른 검색 입력. 한글 조합, 즉시 검색과 최근 검색어를 다룬다.

import { button, focusPressed, h } from "./dom.js";

/** 조합 중에 이만큼 멈추면 마지막 글자까지 다 쓴 것으로 본다(ms). */
const COMPOSING_PAUSE = 500;

export class SearchBox {
  #options;
  #run;
  #memory;
  #composing = false;
  #held = null;
  #timer = null;
  #applied = "";
  /** 이 입력란에서 마지막으로 보낸 검색어 */
  #sent = null;
  #made;

  /** `run(text, force)`의 `force`는 같은 검색어여도 다시 조회하라는 뜻이다. */
  constructor({ t, options, components, memory, run }) {
    this.#options = options;
    this.#run = run;
    this.#memory = options.recentSearches ? memory : null;
    const made = components.input({ label: t("searchLabel"), placeholder: t("searchPlaceholder"), className: "omgr-search-input", attributes: { autocomplete: "off" } });
    this.#made = made;
    this.input = made.input ?? made.element.querySelector("input") ?? made.element;
    const on = {
        keydown: (event) => this.#onKey(event),
        input: () => this.#schedule(),
        compositionstart: () => { this.#composing = true; },
        compositionend: () => {
          this.#composing = false;
          // 조합하는 사이 앱이 바꾼 검색어를 이제 반영한다.
          if (this.#held !== null) this.input.value = this.#held;
          this.#held = null;
          this.#schedule();
        },
        focus: () => this.#showRecent(),
    };
    for (const [name, handler] of Object.entries(on)) this.input.addEventListener(name, handler);
    this.recent = h("div", { className: "omgr-recent", hidden: "" });
    this.element = h("div", {
      className: "omgr-search",
      on: { focusout: (event) => { if (!this.element.contains(event.relatedTarget)) this.recent.hidden = true; } },
    }, made.element, button(t("search"), () => this.#submit(), "omgr-button omgr-primary"), this.recent);
    focusPressed(this.element);
    this.t = t;
  }

  dispose() {
    this.#made.dispose?.();
    clearTimeout(this.#timer);
  }

  #onKey(event) {
    if (event.key === "Escape" && !this.recent.hidden) {
      this.recent.hidden = true;
      event.preventDefault();
      return;
    }
    if (event.key === "ArrowDown" && !this.recent.hidden) {
      event.preventDefault();
      this.recent.querySelector("button")?.focus();
      return;
    }
    if (event.key !== "Enter") return;
    // 조합을 확정하는 Enter는 검색하지 않는다. 바깥 form의 제출도 막는다.
    const composing = event.isComposing || event.keyCode === 229;
    event.preventDefault();
    if (!composing && !event.repeat) this.#submit();
  }

  #submit() {
    clearTimeout(this.#timer);
    this.recent.hidden = true;
    this.#memory?.remember(this.input.value);
    this.#sent = this.input.value;
    this.#run(this.input.value, true);
  }

  #schedule() {
    this.recent.hidden = this.input.value !== "" || this.recent.hidden;
    if (this.#options.searchMode !== "instant") return;
    clearTimeout(this.#timer);
    const delay = this.#composing ? Math.max(this.#options.searchDelay, COMPOSING_PAUSE) : this.#options.searchDelay;
    this.#timer = setTimeout(() => {
      if (this.input.value === (this.#sent ?? this.#applied)) return;
      this.#sent = this.input.value;
      this.#run(this.input.value, false);
    }, delay);
  }

  #showRecent() {
    const words = this.input.value === "" ? this.#memory?.recent ?? [] : [];
    if (words.length === 0) return;
    const pick = (word) => button(word, () => {
      this.input.value = word;
      this.input.focus();
      this.#submit();
    }, "omgr-recent-item");
    this.recent.replaceChildren(
      h("p", { className: "omgr-recent-title", text: this.t("recentTitle") }),
      ...words.map(pick),
      button(this.t("recentClear"), () => {
        this.#memory.forgetRecent();
        this.recent.hidden = true;
        this.input.focus();
      }, "omgr-button omgr-link"),
    );
    this.recent.hidden = false;
  }

  /** 핵심 로직의 검색어를 입력란에 맞춘다. 사용자가 고치는 중인 글자는 덮어쓰지 않는다. */
  render(search, forbidden) {
    // 이 입력란에서 보낸 검색어가 늦게 적용됐으면 그 뒤에 이어 쓴 글자를 되돌리지 않는다.
    if (search !== this.#applied && this.input.value !== search && search !== this.#sent) {
      if (this.#composing) this.#held = search;
      else this.input.value = search;
    }
    if (search !== this.#applied) this.#sent = null;
    this.#applied = search;
    if (!forbidden) return;
    // 실행하지 않은 입력도 권한을 잃으면 남기지 않는다.
    clearTimeout(this.#timer);
    this.input.value = "";
    this.#composing = false;
    this.#held = null;
    this.recent.hidden = true;
    this.recent.replaceChildren();
  }

  /** 보낸 검색이 거절되거나 다른 동작에 밀려났다. */
  dropped() {
    this.#sent = null;
  }

  clear() {
    clearTimeout(this.#timer);
    this.#held = null;
    this.input.value = "";
  }
}
