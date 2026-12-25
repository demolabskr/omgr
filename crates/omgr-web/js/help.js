// 단축키 도움말. 지금 쓰는 키를 묶음별로 보이고, 허용하면 그 자리에서 바꾼다.

import { openDialog } from "./dialog.js";
import { button, h } from "./dom.js";
import { mac } from "./cell-layer.js";
import { COMMANDS, display, isTaken, readKey } from "./keys.js";

const groupOf = (command) => {
  if (command.startsWith("move")) return "move";
  if (command.startsWith("extend") || ["selectAll", "selectColumn", "selectRow", "clear"].includes(command)) return "extend";
  return "work";
};

export class HelpDialog {
  #view;
  #close = null;
  #body = null;
  /** 키를 기다리는 명령 */
  #waiting = null;
  #message = "";

  constructor(view) {
    this.#view = view;
  }

  get isOpen() {
    return this.#close !== null;
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  open() {
    const view = this.#view;
    const { t } = view;
    this.#body = h("div", { className: "omgr-help" });
    this.#draw();
    const { element, close } = openDialog(view, { label: t("command.help"), content: this.#body, closed: () => {
      this.#close = null;
      this.#waiting = null;
      this.#message = "";
    } });
    this.#close = close;
    element.addEventListener("keydown", (event) => this.#onKey(event), true);
  }

  close() {
    this.#close?.();
  }

  #changeable(command) {
    const allowed = this.#view.options.settings?.keys;
    return allowed === true || (Array.isArray(allowed) && allowed.includes(command));
  }

  #label(command) {
    return COMMANDS.includes(command) ? this.#view.t(`key.${command}`) : this.#view.commands.label(command);
  }

  #commands() {
    const { options, commands, cells } = this.#view;
    const list = new Map();
    for (const { keys, command } of cells.keys) list.set(command, [...(list.get(command) ?? []), keys]);
    // 키가 없는 명령도 바꿀 수 있으면 보인다.
    const others = [...commands.names, ...Object.keys(options.commands)];
    for (const name of [...COMMANDS, ...others]) if (!list.has(name) && this.#changeable(name)) list.set(name, []);
    return [...list].filter(([name]) => COMMANDS.includes(name) || commands.connected(name));
  }

  #draw(focus = null) {
    const { t, memory, cells } = this.#view;
    const own = memory.keys;
    const list = this.#commands();
    const sections = ["work", "move", "extend"].map((group) => {
      const rows = list.filter(([name]) => groupOf(name) === group);
      if (rows.length === 0) return null;
      return h("section", {}, h("h3", { className: "omgr-settings-title", text: t(`keyGroup.${group}`) }),
        h("dl", { className: "omgr-help-list" }, ...rows.flatMap(([name, keys]) => [
          h("dt", { text: this.#label(name) }),
          h("dd", {}, ...this.#keys(name, keys), ...(this.#changeable(name) ? this.#controls(name, Object.hasOwn(own, name)) : [])),
        ]), ...(group === "move" && cells.leavable ? [h("dt", { text: t("keyLeave") }), h("dd", {}, h("kbd", { text: "Escape" }), h("kbd", { text: "Tab" }))] : [])));
    }).filter(Boolean);
    const changed = Object.keys(own).length > 0;
    this.#body.replaceChildren(
      h("p", { className: "omgr-help-message", role: "status", text: this.#message }), ...sections,
      ...(changed ? [button(t("keysResetAll"), () => { memory.keys = {}; this.#apply(""); }, "omgr-button")] : []));
    if (focus) [...this.#body.querySelectorAll("[data-focus]")].find((element) => element.dataset.focus === focus)?.focus();
  }

  #keys(name, keys) {
    if (this.#waiting === name) return [h("span", { className: "omgr-help-waiting", text: this.#view.t("keyWaiting") })];
    if (keys.length === 0) return [h("span", { className: "omgr-help-none", text: this.#view.t("keyNone") })];
    return keys.map((text) => h("kbd", { text }));
  }

  #controls(name, changed) {
    const { t } = this.#view;
    const act = (kind, run) => {
      const element = button(t(kind), run, "omgr-button omgr-link");
      element.dataset.focus = `${kind}:${name}`;
      element.setAttribute("aria-label", `${this.#label(name)} ${t(kind)}`);
      return element;
    };
    if (this.#waiting === name) return [act("keyCancel", () => this.#wait(null, name))];
    return [
      act("keyChange", () => this.#wait(name, name)),
      ...(changed ? [act("keyReset", () => {
        const { [name]: _, ...rest } = this.#view.memory.keys;
        this.#view.memory.keys = rest;
        this.#apply("", `keyChange:${name}`);
      })] : []),
    ];
  }

  #wait(name, focus) {
    this.#waiting = name;
    this.#message = "";
    this.#draw(name ? `keyCancel:${focus}` : `keyChange:${focus}`);
  }

  #apply(message, focus = null) {
    this.#message = message;
    this.#waiting = null;
    this.#view.cells.readKeys();
    this.#draw(focus);
  }

  /** 키를 기다리는 동안 누른 키를 받는다. Esc는 그만둔다. */
  #onKey(event) {
    const name = this.#waiting;
    if (!name) return;
    if (event.key === "Tab" && !event.ctrlKey && !event.altKey && !event.metaKey) return;
    event.stopPropagation();
    event.preventDefault();
    const { t, cells, memory } = this.#view;
    if (event.key === "Escape") {
      this.#wait(null, name);
      return;
    }
    const combined = readKey(event, { mac });
    if (!combined) return;
    const keys = display(combined, mac);
    const other = cells.keymap.commandOf(combined);
    if (other && other !== name) {
      this.#message = t("keyConflict", { keys, first: this.#label(name), second: this.#label(other) });
      this.#draw(`keyCancel:${name}`);
      return;
    }
    memory.keys = { ...memory.keys, [name]: combined };
    this.#apply(t(isTaken(combined, { mac }) ? "keyTaken" : "keySaved", { keys, name: this.#label(name) }), `keyChange:${name}`);
  }
}
