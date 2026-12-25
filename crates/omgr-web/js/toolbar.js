// 명령 단추의 줄. 폭이 모자라면 뒤의 항목부터 «더보기»로 옮긴다.

import { button, h } from "./dom.js";
import { icon } from "./icons.js";
import { openMenu, tidy } from "./menu.js";

/** 앞 단계부터 쓰던 클래스. 앱의 스타일이 끊기지 않게 남긴다. */
const CLASSES = { settings: "omgr-settings-open", export: "omgr-export-open", conditions: "omgr-condition-open" };

/** 구성 항목을 메뉴 항목으로 바꾼다. 연결하지 않은 명령은 빠진다. `only`면 지금 쓸 수 있는 것만 담는다. */
export function menuItems(view, items, at = null, { only = false, source = "user", keys = new Map() } = {}) {
  const { commands } = view;
  const convert = (item) => {
    if (item === "|") return item;
    if (item.items) {
      const inner = item.items.map(convert).filter(Boolean);
      return tidy(inner).length > 0 ? { label: item.menu ?? item.label, icon: item.icon, items: inner } : null;
    }
    // 무엇을 하는지 모르는 함수이므로 읽기 전용에서는 `readonly`라고 적은 것만 쓴다.
    if (item.run && view.options.interaction === "readonly" && !item.readonly) return null;
    if (item.run) return { ...item, run: () => view.runItem(item) };
    const name = typeof item === "string" ? item : item.command;
    if (!commands.connected(name) || commands.idle(name)) return null;
    const disabled = !commands.enabled(name, at, source);
    if (disabled && only) return null;
    const pressed = commands.pressed(name, at);
    return {
      label: commands.label(name), icon: commands.icon(name), keys: keys.get(name), disabled, checked: pressed === undefined ? undefined : Boolean(pressed),
      run: () => view.act(() => commands.run(name, at, source)),
    };
  };
  return items.map(convert).filter(Boolean);
}

export class CommandBar {
  #view;
  #parts = [];
  #more;
  #observer;
  #width = -1;
  #controller = new AbortController();
  #close = null;

  constructor(view) {
    const { toolbar, icons } = view.options;
    this.#view = view;
    this.#more = button("", () => this.#openMore(), "omgr-button omgr-more");
    this.#more.setAttribute("aria-label", view.t("more"));
    this.#more.setAttribute("aria-haspopup", "menu");
    this.#more.setAttribute("aria-expanded", "false");
    this.#more.title = view.t("more");
    this.#more.append(icon("more", icons, (error) => view.handlerFailed(error)));
    const groups = { start: [], center: [], end: [] };
    let align = toolbar.items.find((item) => item.align)?.align ?? "end";
    if (!toolbar.items[0]?.align) align = "end";
    for (const item of toolbar.items) {
      align = item.align ?? align;
      const part = this.#make(item);
      if (!part) continue;
      this.#parts.push(part);
      groups[align].push(part.element);
    }
    const wide = groups.start.length + groups.center.length > 0;
    this.element = h("div", { className: "omgr-bar", ...(wide ? { "data-wide": "" } : {}) },
      ...(wide ? [h("div", { className: "omgr-bar-group" }, ...groups.start), h("div", { className: "omgr-bar-group" }, ...groups.center)] : []),
      h("div", { className: "omgr-bar-group" }, ...groups.end, this.#more));
    this.#observer = new ResizeObserver(() => {
      const width = view.host.clientWidth;
      if (width !== this.#width) this.fit();
    });
    this.#observer.observe(view.host);
  }

  dispose() {
    this.#observer.disconnect();
    this.#controller.abort();
    for (const { control } of this.#parts) control?.dispose?.();
  }

  #make(item) {
    const view = this.#view;
    const failed = (error) => view.handlerFailed(error);
    if (item === "|") return { item, line: true, element: h("span", { className: "omgr-bar-line", role: "separator", "aria-orientation": "vertical" }) };
    if (item.render) {
      const element = h("span", { className: "omgr-bar-own" });
      try {
        const given = item.render({ signal: this.#controller.signal, locale: view.options.locale });
        element.append(given instanceof Node ? given : String(given ?? ""));
      } catch (error) {
        failed(error);
      }
      return { item, own: true, element };
    }
    const show = item.show ?? view.options.toolbar.show;
    if (item.items) {
      const control = view.components.button({
        label: item.menu, icon: item.icon, show, className: "omgr-bar-menu",
        run: () => this.#openMenu(control.element, item.items, item.menu),
      });
      control.element.setAttribute("aria-haspopup", "menu");
      control.element.setAttribute("aria-expanded", "false");
      return { item, element: control.element, control };
    }
    const name = typeof item === "string" ? item : item.command;
    // 권한은 응답마다 바뀌므로 단추는 만들어 두고 그릴 때 숨긴다.
    if (!view.commands.available(name)) return null;
    const control = view.components.button({
      label: this.#title(name), icon: view.commands.icon(name), show, className: `omgr-command ${CLASSES[name] ?? ""}`.trim(),
      run: () => view.act(() => view.commands.run(name)),
    });
    control.element.dataset.command = name;
    control.element.dataset.focus = `command:${name}`;
    return { item, name, element: control.element, control, gone: view.commands.idle(name) };
  }

  /** 하위 메뉴에 쓸 수 있는 항목이 하나라도 있는지 */
  #reaches(items) {
    return items.some((item) => {
      if (item === "|") return false;
      if (item.items) return this.#reaches(item.items);
      const name = typeof item === "string" ? item : item.command;
      return Boolean(item.run) || (this.#view.commands.connected(name) && !this.#view.commands.idle(name));
    });
  }

  /** 앞 단계의 단추 이름을 그대로 쓴다. */
  #title(name) {
    return { settings: this.#view.t("settings"), export: this.#view.t(this.#view.options.exporting ? "exportFiles" : "exportOpen"), conditions: this.#view.t("conditionOpen") }[name] ?? this.#view.commands.label(name);
  }

  render() {
    if (!this.#view.snapshot) return;
    const { commands } = this.#view;
    let changed = false;
    for (const part of this.#parts) {
      const { name, item, control, element } = part;
      if (!name && !item.items) continue;
      const gone = name ? !commands.connected(name) || commands.idle(name) : !this.#reaches(item.items);
      if (Boolean(part.gone) !== gone) {
        part.gone = gone;
        changed = true;
      }
      if (!name) continue;
      // 조회하는 동안에는 권한을 알 수 없으므로 앞선 모습을 둔다.
      if (this.#view.snapshot.status !== "loading" || name !== "export") control.set({ disabled: !commands.enabled(name), busy: commands.isRunning(name), icon: commands.icon(name), ...(name === "maximize" || name === "cards" ? { label: commands.label(name) } : {}) });
      const pressed = commands.pressed(name);
      if (pressed !== undefined && name !== "maximize" && name !== "fullscreen") element.setAttribute("aria-expanded", String(Boolean(pressed)));
    }
    if (changed) this.fit();
  }

  /** 모두 놓아 보고 넘치면 뒤에서부터 더보기로 옮긴다. */
  fit() {
    const { host, options } = this.#view;
    this.#width = host.clientWidth;
    const movable = this.#parts.filter(({ own, gone }) => !own && !gone);
    const all = options.areas.toolbar === "more";
    const active = host.getRootNode().activeElement;
    const inside = this.element.contains(active);
    for (const { element, gone } of this.#parts) element.hidden = Boolean(gone);
    this.#more.hidden = !all || movable.length === 0;
    if (all) for (const { element } of movable) element.hidden = true;
    else {
      const over = () => this.element.scrollWidth > this.element.clientWidth + 1;
      for (let at = movable.length - 1; at >= 0 && over(); at -= 1) {
        this.#more.hidden = false;
        movable[at].element.hidden = true;
      }
    }
    this.#hideLines();
    // 초점이 있던 단추가 더보기로 들어갔다.
    if (inside && active.hidden && !this.#more.hidden) this.#more.focus({ preventScroll: true });
  }

  /** 양 끝과 잇따른 구분선은 그리지 않는다. */
  #hideLines() {
    const shown = this.#parts.filter(({ element, line }) => line || !element.hidden);
    const kept = new Set(tidy(shown.map((part) => (part.line ? "|" : part))).filter((part) => part !== "|"));
    let last = null;
    for (const part of shown) {
      if (!part.line) {
        if (kept.has(part)) last = part;
        continue;
      }
      const next = shown.slice(shown.indexOf(part) + 1).find((other) => !other.line);
      part.element.hidden = last === null || last.line || !next;
      if (!part.element.hidden) last = part;
    }
  }

  #openMore() {
    // 직접 만든 요소는 언제나 줄에 남는다.
    this.#openMenu(this.#more, this.#parts.filter(({ element, line, gone }) => !gone && (element.hidden || line)).map(({ item }) => item), this.#view.t("more"));
  }

  #openMenu(anchor, items, label) {
    if (this.#close) {
      this.#close();
      return;
    }
    const list = menuItems(this.#view, items);
    if (tidy(list).length === 0) return;
    this.#close = openMenu({
      anchor, items: list, label, icons: this.#view.options.icons, motion: this.#view.appear, closed: () => { this.#close = null; },
    });
  }

  /** 그 명령의 단추. 더보기에 있으면 더보기 단추다. */
  button(name) {
    const part = this.#parts.find((other) => other.name === name);
    return part && !part.gone ? (part.element.hidden ? this.#more : part.element) : undefined;
  }

  /** 단추의 이름 옆에 지금 상태를 붙인다. null이면 이름만 보인다. */
  mark(name, text) {
    const part = this.#parts.find((other) => other.name === name);
    if (!part || part.text === text) return;
    part.text = text;
    part.control.set({ label: text ?? this.#title(name) });
    this.fit();
  }

  /** 단추에 숫자와 점을 붙인다. 화면 낭독기는 `label`을 읽는다. */
  badge(name, { count, dot, label }) {
    const part = this.#parts.find((other) => other.name === name);
    if (!part) return;
    part.badge ??= part.element.appendChild(h("span", { className: "omgr-badge", "aria-hidden": "true" }));
    const drawn = JSON.stringify([count, dot, label]);
    if (part.badged === drawn) return;
    part.badged = drawn;
    part.badge.textContent = count > 0 ? String(count) : "";
    part.badge.toggleAttribute("data-dot", dot);
    part.badge.hidden = count === 0 && !dot;
    part.element.setAttribute("aria-label", label);
    if (part.element.title) part.element.title = label;
    this.fit();
  }

  /** 명령의 단추에 초점을 둔다. 더보기에 있으면 그 단추다. */
  focus(name) {
    const part = this.#parts.find((other) => other.name === name);
    const target = part && !part.element.hidden ? part.element : this.#more.hidden ? null : this.#more;
    target?.focus();
    return target !== null;
  }
}
