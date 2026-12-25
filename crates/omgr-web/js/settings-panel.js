// 표 설정 창. 끌기로 하는 일을 단추와 입력으로도 할 수 있게 한다.

import { button, h } from "./dom.js";
import { FormatPanel } from "./format-panel.js";
import { DENSITIES } from "./themes.js";

export class SettingsPanel {
  #view;
  #list = "";
  #formats = null;

  /** `actions`는 화면이 주는 { density, theme, formats, reset, close } */
  constructor(view, actions) {
    const { t, options } = view;
    const { settings } = options;
    this.#view = view;
    this.close = actions.close;
    const parts = [];
    const section = (title, ...children) => {
      const label = h("h3", { className: "omgr-settings-title", text: title });
      parts.push(h("section", { className: "omgr-settings-section", "aria-label": title }, label, ...children));
    };
    if (settings.columns) {
      this.items = h("ul", { className: "omgr-settings-columns" });
      section(t("settingsColumns"), this.items,
        (settings.columns.width || settings.columns.visibility) && h("div", { className: "omgr-settings-actions" },
          settings.columns.width && button(t("columnsFit"), () => view.arrangeColumns("width", null, "fit")),
          settings.columns.visibility && button(t("columnsShowAll"), () => view.showAllColumns())));
    }
    if (settings.pins) {
      this.collapse = h("input", { type: "checkbox", "data-focus": "pinsCollapsed", on: { change: () => view.setPinsCollapsed(this.collapse.checked) } });
      section(t("settingsPins"), h("div", { className: "omgr-settings-actions" },
        button(t("pinFreeze"), () => view.freezeAtCell()),
        button(t("pinNone"), () => view.unpinAll()),
        h("label", { className: "omgr-choice" }, this.collapse, h("span", { text: t("pinCollapse") }))));
    }
    this.densities = new Map();
    if (settings.density.length > 0 || settings.rowHeight) {
      const names = [...settings.density];
      if (!names.includes(options.density) && Object.hasOwn(DENSITIES, options.density)) names.push(options.density);
      names.sort((a, b) => DENSITIES[a] - DENSITIES[b]);
      const choices = names.map((name) => {
        const input = h("input", { type: "radio", name: `${view.events.gridId}-density`, "data-focus": `density:${name}`, on: { change: () => actions.density(name) } });
        this.densities.set(name, input);
        return h("label", { className: "omgr-choice" }, input, h("span", { text: t(`density.${name}`) }));
      });
      if (settings.rowHeight) {
        const { min, max } = settings.rowHeight;
        this.rowHeight = h("input", {
          type: "number", className: "omgr-input omgr-settings-number", min, max, step: "1", "data-focus": "rowHeight",
          on: { change: () => { if (this.rowHeight.value !== "" && this.rowHeight.checkValidity()) actions.density(Number(this.rowHeight.value)); else this.rowHeight.reportValidity(); } },
        });
        choices.push(h("label", { className: "omgr-field" }, h("span", { text: t("rowHeight", { min, max }) }), this.rowHeight));
      }
      section(t("settingsDensity"), h("div", { className: "omgr-choices", role: "radiogroup", "aria-label": t("settingsDensity") }, ...choices));
    }
    if (settings.theme.length > 0) {
      this.theme = h("select", { className: "omgr-input", "aria-label": t("settingsTheme"), "data-focus": "theme", on: { change: () => actions.theme(this.theme.value) } },
        ...settings.theme.map((name) => h("option", { value: name, text: t(`theme.${name}`) })));
      section(t("settingsTheme"), this.theme);
    }
    if (settings.formats) {
      this.#formats = new FormatPanel({
        t, columns: options.columns, locale: options.locale,
        scopeLabel: t(options.local ? "settingsScopeAll" : "settingsScopePage"), change: actions.formats,
      });
      section(t("settingsFormats"), this.#formats.element);
    }
    this.closeButton = button("×", actions.close, "omgr-settings-close");
    this.closeButton.setAttribute("aria-label", t("settingsClose"));
    this.foot = h("div", { className: "omgr-settings-foot" }, button(t("settingsReset"), actions.reset));
    this.element = h("div", {
      className: "omgr-settings", role: "dialog", "aria-label": t("settings"), hidden: "", tabindex: "-1",
      on: {
        keydown: (event) => this.#onKey(event),
        focusin: (event) => this.#uncover(event.target),
      },
    },
    h("div", { className: "omgr-settings-head" }, h("h2", { className: "omgr-settings-name", text: t("settings") }), this.closeButton),
    ...parts,
    this.foot);
  }

  dispose() {
    this.#formats?.dispose();
  }

  /** Chromium이 아니면 Tab으로 옮긴 항목이 아래의 단추 줄에 가려도 스크롤하지 않거나 모자라게 한다. */
  #uncover(target) {
    if (target === this.element || this.foot.contains(target)) return;
    target.scrollIntoView({ block: "nearest" });
    const hidden = target.getBoundingClientRect().bottom - this.foot.getBoundingClientRect().top;
    // 옆 패널에 들어 있으면 패널이 스크롤한다.
    if (hidden > 0) (this.element.closest(".omgr-panel-body") ?? this.element).scrollTop += Math.ceil(hidden);
  }

  #onKey(event) {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    this.close();
  }

  get isOpen() {
    return !this.element.hidden;
  }

  show() {
    this.element.hidden = false;
  }

  focus() {
    this.closeButton.focus();
  }

  hide() {
    this.element.hidden = true;
  }

  render({ items, density, theme, formats, allowed, collapsed }) {
    if (!this.isOpen) {
      // 권한을 잃은 열의 제목과 조건이 닫힌 창에 남지 않게 한다.
      this.items?.replaceChildren();
      this.#list = "";
      this.#formats?.render([], []);
      return;
    }
    if (this.items) this.#renderColumns(items);
    if (this.collapse) this.collapse.checked = collapsed;
    for (const [name, input] of this.densities) input.checked = name === density;
    if (this.rowHeight && this.rowHeight !== this.element.getRootNode().activeElement) {
      this.rowHeight.value = String(DENSITIES[density] ?? density);
    }
    if (this.theme) this.theme.value = theme;
    this.#formats?.render(formats, allowed);
  }

  #renderColumns(items) {
    const drawn = JSON.stringify(items);
    if (drawn === this.#list) return;
    this.#list = drawn;
    // 옮길 수 있는 열이 하나라도 있으면 없는 열에도 자리를 비워 줄을 맞춘다.
    const steps = this.#view.options.settings.columns.order && items.some(({ movable }) => movable);
    this.items.replaceChildren(...items.map((item) => this.#row(item, steps)));
  }

  #row(item, steps) {
    const view = this.#view;
    const { t } = view;
    const shown = view.options.settings.columns;
    const { kind, key, depth, hidden, hideable, movable, resizable, canUp, canDown, width, pin, pinRequired } = item;
    const { title } = (kind === "group" ? view.groupsByKey : view.columnsByKey).get(key);
    const target = { [kind]: key };
    const name = h("span", { className: "omgr-settings-label", text: title, title });
    const row = h("li", { className: `omgr-settings-row omgr-settings-${kind}` });
    row.style.setProperty("--omgr-depth", depth);
    if (kind === "column" && shown.visibility) {
      const input = h("input", {
        type: "checkbox", "data-focus": `show:${key}`,
        on: { change: () => { this.#list = ""; view.arrangeColumns("hide", key, "setHidden", key, !input.checked); } },
      });
      input.checked = !hidden;
      input.disabled = !hideable;
      row.append(h("label", { className: "omgr-choice" }, input, name));
    } else {
      row.append(name);
    }
    if (kind === "column" && shown.width && resizable && !hidden && width !== null && width !== undefined) {
      const input = h("input", {
        type: "number", className: "omgr-input omgr-settings-number", min: "1", step: "10", "data-focus": `width:${key}`, "aria-label": t("columnWidth", { title }),
        on: { change: () => { this.#list = ""; if (Number(input.value) > 0) view.arrangeColumns("width", key, "resize", key, Number(input.value)); } },
      });
      input.value = String(Math.round(width));
      row.append(input);
    }
    if (kind === "column" && !hidden && view.options.settings.pins) {
      const side = h("select", {
        className: "omgr-input omgr-settings-pin", "data-focus": `pin:${key}`, "aria-label": t("pinSide", { title }),
        on: { change: () => { this.#list = ""; view.pinColumns([key], side.value || null); } },
      }, ...["", "left", "right"].map((value) => h("option", { value, text: t(`pin.${value || "none"}`) })));
      side.value = pin ?? "";
      side.disabled = pinRequired;
      row.append(side);
    }
    const step = (forward, usable) => {
      const element = button("", () => view.arrangeColumns("move", key, "step", target, forward), `omgr-step ${forward ? "omgr-step-down" : "omgr-step-up"}`);
      element.dataset.focus = `${forward ? "down" : "up"}:${kind}:${key}`;
      element.setAttribute("aria-label", t(forward ? "columnDown" : "columnUp", { title }));
      element.disabled = !usable;
      return element;
    };
    if (steps) row.append(h("span", { className: "omgr-steps" }, movable && step(false, canUp), movable && step(true, canDown)));
    return row;
  }

  /** 초점이 있던 단추가 꺼졌으면 같은 행의 반대쪽 단추로 옮긴다. */
  fallback(name) {
    const [place, ...rest] = (name ?? "").split(":");
    const other = { up: "down", down: "up" }[place];
    const found = other && [...this.element.querySelectorAll("[data-focus]")].find((element) => element.dataset.focus === [other, ...rest].join(":"));
    return found && !found.disabled ? found : this.element;
  }
}
