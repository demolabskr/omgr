// 표마다 켜고 끄는 플러그인. 시작하기 전에 관계를 검사하고, 더한 것을 표의 옵션으로 옮긴다.

import { codeOf, OmgrError } from "./core.js";
import { UNAVAILABLE } from "./edit-values.js";
import { registered } from "./registry.js";
import { registerTheme } from "./themes.js";
import { VERSION } from "./version.js";

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const PARTS = ["cells", "editors", "functions", "filters", "commands", "themes", "files"];
const EXTENSION = /^[a-z0-9]{1,16}$/;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isFunction = (value) => typeof value === "function";

function check(condition, path, code = "OPTION_INVALID") {
  if (!condition) throw new OmgrError(code, path);
}

// ── 버전 ─────────────────────────────────────────────────────

function numbersOf(text) {
  const found = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text);
  return found && { parts: found.slice(1, 4).filter((part) => part !== undefined).map(Number), pre: found[4] ?? null };
}

const full = ([major = 0, minor = 0, patch = 0]) => [major, minor, patch];

function compareVersions(one, other) {
  for (let at = 0; at < 3; at += 1) if (one[at] !== other[at]) return one[at] - other[at];
  return 0;
}

/** 범위 하나를 `[이상, 미만]`으로 바꾼다. 읽을 수 없으면 null이다. */
function boundsOf(text) {
  if (/^[*xX]$/.test(text)) return [[0, 0, 0], null];
  const [, sign, rest] = /^(\^|~|>=|<=|>|<|=)?\s*(.+)$/.exec(text) ?? [];
  const read = numbersOf((rest ?? "").replace(/(\.[*xX])+$/, ""));
  if (!read) return null;
  const { parts } = read;
  const from = full(parts);
  const after = (at) => from.map((part, index) => (index < at ? part : index === at ? part + 1 : 0));
  // 적은 자리까지만 같으면 되는 범위의 끝
  const loose = parts.length === 3 ? after(2) : after(parts.length - 1);
  switch (sign) {
    case ">=": return [from, null];
    case ">": return [parts.length === 3 ? after(2) : loose, null];
    case "<": return [[0, 0, 0], from];
    case "<=": return [[0, 0, 0], loose];
    case "~": return [from, parts.length === 1 ? after(0) : after(1)];
    case "^": {
      const first = from.findIndex((part) => part > 0);
      return [from, after(first < 0 ? parts.length - 1 : Math.min(first, 2))];
    }
    default: return [from, loose];
  }
}

/** `version`이 `range`에 드는지. 시험판은 뗀 번호로 견준다. */
export function satisfies(version, range) {
  const read = numbersOf(version);
  if (!read || typeof range !== "string") return false;
  const own = full(read.parts);
  return range.split("||").some((part) => {
    const bounds = part.trim().replace(/([<>=~^])\s+/g, "$1").split(/\s+/).filter(Boolean).map(boundsOf);
    return bounds.length > 0 && bounds.every((bound) => bound && compareVersions(own, bound[0]) >= 0 && (bound[1] === null || compareVersions(own, bound[1]) < 0));
  });
}

const isRange = (range) => typeof range === "string" && range.split("||").every((part) => {
  const list = part.trim().replace(/([<>=~^])\s+/g, "$1").split(/\s+/).filter(Boolean);
  return list.length > 0 && list.every((text) => boundsOf(text));
});

// ── 정의와 관계 ───────────────────────────────────────────────

export function definePlugin(plugin) {
  check(isObject(plugin), "plugin");
  const { id, version, omgr = "*", requires = {}, conflicts = [], setup } = plugin;
  check(typeof id === "string" && ID.test(id), "plugin.id");
  const at = `plugins.${id}`;
  check(typeof version === "string" && numbersOf(version)?.parts.length === 3, `${at}.version`);
  check(isRange(omgr), `${at}.omgr`);
  check(isObject(requires), `${at}.requires`);
  for (const [name, range] of Object.entries(requires)) check(isRange(range), `${at}.requires.${name}`);
  check(Array.isArray(conflicts) && conflicts.every((name) => typeof name === "string"), `${at}.conflicts`);
  check(isFunction(setup), `${at}.setup`);
  return Object.freeze({ id, version, omgr, requires: Object.freeze({ ...requires }), conflicts: Object.freeze([...conflicts]), setup });
}

/** `[plugin, settings]`, `{ plugin, settings, enabled }`나 플러그인 하나를 같은 모양으로 맞춘다. */
export function readPlugins(list) {
  check(Array.isArray(list), "plugins");
  return list.map((item, index) => {
    const given = Array.isArray(item) ? { plugin: item[0], settings: item[1] } : isFunction(item?.setup) ? { plugin: item } : item;
    check(isObject(given) && isObject(given.plugin), `plugins[${index}]`);
    check(given.enabled === undefined || typeof given.enabled === "boolean", `plugins[${index}].enabled`);
    return { plugin: definePlugin(given.plugin), settings: given.settings ?? {}, enabled: given.enabled ?? true };
  });
}

/** 함께 켤 수 있는지 보고 기대는 순서로 놓는다. */
export function arrange(plugins) {
  const known = new Map();
  for (const plugin of plugins) {
    check(!known.has(plugin.id), plugin.id, "PLUGIN_DUPLICATE");
    known.set(plugin.id, plugin);
  }
  for (const { id, omgr, requires, conflicts } of plugins) {
    check(satisfies(VERSION, omgr), `${id}: omgr ${omgr}`, "PLUGIN_VERSION");
    for (const [name, range] of Object.entries(requires)) {
      check(known.has(name), `${id}: ${name}`, "PLUGIN_MISSING");
      check(satisfies(known.get(name).version, range), `${id}: ${name} ${range}`, "PLUGIN_VERSION");
    }
    for (const name of conflicts) check(!known.has(name), `${id}: ${name}`, "PLUGIN_CONFLICT");
  }
  const order = [];
  const state = new Map();
  const visit = (id, path) => {
    if (state.get(id) === "done") return;
    check(!state.has(id), [...path.slice(path.indexOf(id)), id].join(" → "), "PLUGIN_CYCLE");
    state.set(id, "open");
    for (const name of Object.keys(known.get(id).requires)) visit(name, [...path, id]);
    state.set(id, "done");
    order.push(known.get(id));
  };
  for (const { id } of plugins) visit(id, []);
  return order;
}

// ── 더한 것 ───────────────────────────────────────────────────

function readMade(made, id) {
  if (made === undefined || made === null) return {};
  const at = `plugins.${id}`;
  check(isObject(made), at);
  for (const name of Object.keys(made)) check([...PARTS, "toolbar", "menu", "dispose"].includes(name), `${at}.${name}`);
  check(made.dispose === undefined || isFunction(made.dispose), `${at}.dispose`);
  for (const part of PARTS) {
    check(made[part] === undefined || isObject(made[part]), `${at}.${part}`);
    for (const [name, value] of Object.entries(made[part] ?? {})) {
      const path = `${at}.${part}.${name}`;
      check(NAME.test(name), path);
      if (part === "functions") check(isFunction(value), path);
      else check(isObject(value), path);
      if (part === "cells") check(isFunction(value.mount), `${path}.mount`);
      if (part === "editors") check(isFunction(value.open), `${path}.open`);
      if (part === "files") {
        check(typeof value.extension === "string" && EXTENSION.test(value.extension), `${path}.extension`);
        check(value.type === undefined || typeof value.type === "string", `${path}.type`);
        for (const name of ["write", "read"]) check(value[name] === undefined || isFunction(value[name]), `${path}.${name}`);
        check(value.write !== undefined || value.read !== undefined, path);
      }
    }
  }
  for (const part of ["toolbar", "menu"]) {
    check(made[part] === undefined || (Array.isArray(made[part]) && made[part].every((name) => name === "|" || Object.hasOwn(made.commands ?? {}, name))), `${at}.${part}`);
  }
  return made;
}

const idOf = (name) => name.slice(0, name.lastIndexOf("/"));
const isRef = (name) => typeof name === "string" && name.includes("/") && registered(name) === undefined;

/** 옵션에서 그 플러그인의 이름을 쓰는 자리. 자료는 보지 않는다. */
export function usesOf(options, id) {
  const found = [];
  const walk = (value, path, depth) => {
    if (typeof value === "string") {
      if (value.startsWith(`${id}/`)) found.push(path);
    } else if (depth < 12 && Array.isArray(value)) value.forEach((item, index) => walk(item, `${path}[${index}]`, depth + 1));
    else if (depth < 12 && isObject(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
      for (const [name, item] of Object.entries(value)) if (path !== "" || !["rows", "plugins"].includes(name)) walk(item, path === "" ? name : `${path}.${name}`, depth + 1);
    }
  };
  walk(options, "", 0);
  return found;
}

/**
 * 켠 플러그인이 더한 것으로 옵션의 이름을 바꾼다. `{ options, functions, added }`를 돌려준다.
 * `known`은 등록했지만 꺼진 것까지다. 꺼진 플러그인의 이름은 기본 동작으로 돌리고, 등록한 적이 없으면 오류다.
 */
export function compile(options, active, known) {
  const parts = Object.fromEntries(PARTS.map((part) => [part, new Map()]));
  const added = { commands: {}, toolbar: [], menu: [], filters: [], files: [] };
  for (const { plugin: { id }, made } of active) {
    const full = (name) => (name === "|" ? name : `${id}/${name}`);
    for (const part of PARTS) for (const [name, value] of Object.entries(made[part] ?? {})) parts[part].set(full(name), value);
    for (const [name, command] of Object.entries(made.commands ?? {})) added.commands[full(name)] = command;
    for (const [name, filter] of Object.entries(made.filters ?? {})) added.filters.push({ ...filter, key: full(name) });
    for (const [name, file] of Object.entries(made.files ?? {})) added.files.push({ label: name, type: "application/octet-stream", ...file, key: full(name) });
    if (made.toolbar) added.toolbar.push(...made.toolbar.map(full));
    if (made.menu?.length > 0) added.menu.push("|", ...made.menu.map(full));
  }
  const running = new Set(active.map(({ plugin }) => plugin.id));
  /** 꺼진 플러그인의 이름이면 true다. 잘못 적은 이름이면 던진다. */
  const isOff = (name, path) => {
    const id = idOf(name);
    check(!running.has(id), path);
    check(known.has(id), `${path}: ${id}`, "PLUGIN_MISSING");
    return true;
  };
  const pick = (part, name, path) => parts[part].get(name) ?? (isOff(name, path), null);
  const next = { ...options };

  if (Array.isArray(options.columns)) next.columns = options.columns.map((column, index) => {
    if (!isObject(column)) return column;
    const path = `columns[${index}]`;
    const result = { ...column };
    for (const [name, part, wrap] of [["cell", "cells", wrapCell], ["editor", "editors", wrapEditor]]) {
      const given = column[name];
      const kind = typeof given === "string" ? given : given?.kind;
      if (!isRef(kind)) continue;
      const found = pick(part, kind, `${path}.${name}`);
      const { kind: _, ...settings } = typeof given === "string" ? {} : given;
      if (found) result[name] = wrap(found, settings);
      else delete result[name];
    }
    for (const name of ["compare", "format"]) if (isRef(column[name]) && !pick("functions", column[name], `${path}.${name}`)) delete result[name];
    // 검증을 못 한 채 저장하지 않게 한다.
    if (isRef(column.rules?.validate) && !pick("functions", column.rules.validate, `${path}.rules.validate`)) result.rules = { ...column.rules, validate: UNAVAILABLE };
    return result;
  });
  if (Array.isArray(options.summaryRows)) next.summaryRows = options.summaryRows.filter((row, index) => !isRef(row?.cells) || pick("functions", row.cells, `summaryRows[${index}].cells`));
  if (Array.isArray(options.toolbar?.items)) next.toolbar = { ...options.toolbar, items: present(options.toolbar.items, "toolbar.items", pick) };
  for (const name of ["exporting", "importing"]) {
    const formats = options[name]?.formats;
    if (Array.isArray(formats) && formats.some(isRef)) {
      const left = formats.filter((format, index) => !isRef(format) || pick("files", format, `${name}.formats[${index}]`));
      // 앱이 허용한 형식이 모두 꺼졌으면 다른 형식을 대신 열지 않고 기능을 닫는다.
      next[name] = left.length > 0 ? { ...options[name], formats: left } : false;
    }
  }
  if (isObject(options.keys)) next.keys = Object.fromEntries(Object.entries(options.keys).filter(([key, name]) => !isRef(name) || pick("commands", name, `keys.${key}`)));
  if (isRef(options.theme) && !parts.themes.has(options.theme) && isOff(options.theme, "theme")) delete next.theme;
  // 자료를 공급하는 함수처럼 대신할 것이 없는 자리는 옵션 검사가 거절한다.
  return { options: next, functions: parts.functions, added };
}

const wrapCell = ({ mount, update, unmount }, options) => ({
  kind: "custom",
  mount: (element, info) => mount(element, { ...info, options }),
  ...(update ? { update: (instance, info) => update(instance, { ...info, options }) } : {}),
  ...(unmount ? { unmount } : {}),
});

const wrapEditor = ({ open, parse }, options) => ({ kind: "custom", open: (context) => open({ ...context, options }), ...(parse ? { parse } : {}) });

/** 꺼진 플러그인의 명령을 뺀 항목 */
function present(items, path, pick) {
  return items.map((item, index) => {
    const at = `${path}[${index}]`;
    const name = typeof item === "string" ? item : item?.command;
    if (isRef(name)) return pick("commands", name, at) ? item : null;
    return Array.isArray(item?.items) ? { ...item, items: present(item.items, `${at}.items`, pick) } : item;
  }).filter((item) => item !== null && !(Array.isArray(item?.items) && item.items.length === 0));
}

// ── 켜고 끄기 ─────────────────────────────────────────────────

/** 한 표의 플러그인. 표를 다시 세우는 일은 `host`가 한다. */
export class Plugins {
  /** `{ plugin, settings, status, made, controller, offs }`를 등록한 순서로 */
  #entries = new Map();
  #host;
  #queue = Promise.resolve();
  #closed = false;

  /** `host`는 `{ grid, on(name, handler), renew(), failed(error, id), uses() }`다. `uses()`는 앱이 준 옵션이다. */
  constructor(host) {
    this.#host = host;
  }

  get active() {
    return this.#order(this.#list("active"));
  }

  get known() {
    return this.#entries;
  }

  #list(status) {
    return [...this.#entries.values()].filter((entry) => entry.status === status);
  }

  #order(entries) {
    return arrange(entries.map(({ plugin }) => plugin)).map(({ id }) => this.#entries.get(id));
  }

  #needing(id) {
    return this.#list("active").filter(({ plugin }) => Object.hasOwn(plugin.requires, id)).map(({ plugin }) => plugin.id);
  }

  list() {
    return [...this.#entries.values()].map(({ plugin: { id, version }, status }) => ({ id, version, status, requiredBy: this.#needing(id), uses: usesOf(this.#host.uses(), id) }));
  }

  /** 차례로 실행한다. 켜는 도중에 끄면 다 켠 뒤에 끈다. */
  run(action) {
    const result = this.#queue.then(() => {
      check(!this.#closed, "plugins", "PLUGIN_CLOSED");
      return action();
    });
    this.#queue = result.catch(() => {});
    return result;
  }

  /** 표를 세우기 전에 켠다. 관계가 틀리면 하나도 시작하지 않고 던진다. */
  async start(given) {
    const list = readPlugins(given);
    const ids = new Set();
    for (const { plugin: { id } } of list) {
      check(!ids.has(id), id, "PLUGIN_DUPLICATE");
      ids.add(id);
    }
    const order = arrange(list.filter(({ enabled }) => enabled).map(({ plugin }) => plugin));
    for (const { plugin, settings } of list) this.#entries.set(plugin.id, { plugin, settings, status: "disabled" });
    for (const { id } of order) await this.#open(this.#entries.get(id));
  }

  /** 하나를 켠다. 실패하면 거두고 false다. */
  async #open(entry) {
    const { plugin, settings } = entry;
    // 기대는 것이 실패했으면 시작하지 않는다.
    if (Object.keys(plugin.requires).some((id) => this.#entries.get(id)?.status !== "active")) {
      Object.assign(entry, { status: "failed", failure: { code: "PLUGIN_MISSING", path: null } });
      return false;
    }
    const controller = new AbortController();
    const offs = [];
    Object.assign(entry, { controller, offs, made: {}, failure: null });
    const on = (name, handler) => {
      const off = this.#host.on(name, handler);
      if (controller.signal.aborted) off();
      else offs.push(off);
      return off;
    };
    try {
      const given = await plugin.setup({ grid: this.#host.grid, settings, signal: controller.signal, on });
      entry.made = isObject(given) ? given : {};
      const made = readMade(given, plugin.id);
      for (const [name, theme] of Object.entries(made.themes ?? {})) registerTheme(`${plugin.id}/${name}`, theme);
      if (this.#closed) {
        this.#close(entry, "disabled");
        return false;
      }
      entry.status = "active";
      return true;
    } catch (error) {
      this.#close(entry, "failed");
      // 개발 도구가 까닭을 보인다. 던진 오류의 원문은 남기지 않는다.
      entry.failure = { code: codeOf(error, "PLUGIN_FAILED"), path: error instanceof OmgrError ? error.path : null };
      if (!this.#closed) this.#host.failed(error, plugin.id);
      return false;
    }
  }

  /** 구독, 신호와 만든 것을 거둔다. */
  #close(entry, status) {
    const { controller, offs = [], made, plugin } = entry;
    Object.assign(entry, { status, controller: null, offs: [], made: null });
    controller?.abort();
    for (const off of offs) off();
    try {
      made?.dispose?.();
    } catch (error) {
      this.#host.failed(error, plugin.id);
    }
  }

  use(plugin, settings = {}) {
    return this.run(async () => {
      const given = definePlugin(plugin);
      check(!this.#entries.has(given.id), given.id, "PLUGIN_DUPLICATE");
      arrange([...this.#list("active").map((entry) => entry.plugin), given]);
      this.#entries.set(given.id, { plugin: given, settings, status: "disabled" });
      try {
        return await this.#turnOn(given.id);
      } catch (error) {
        this.#entries.delete(given.id);
        throw error;
      }
    });
  }

  #known(id) {
    const entry = this.#entries.get(id);
    check(entry, String(id), "PLUGIN_MISSING");
    return entry;
  }

  /** 켜고 표를 다시 세운다. 더한 것이 옵션에 맞지 않으면 되돌리고 던진다. */
  async #turnOn(id) {
    const entry = this.#known(id);
    if (!(await this.#open(entry))) return false;
    try {
      await this.#host.renew();
    } catch (error) {
      this.#close(entry, "disabled");
      throw error;
    }
    return true;
  }

  enable(id) {
    return this.run(async () => {
      const entry = this.#known(id);
      if (entry.status === "active") return true;
      arrange([...this.#list("active").map(({ plugin }) => plugin), entry.plugin]);
      return this.#turnOn(id);
    });
  }

  disable(id, { forget = false } = {}) {
    return this.run(async () => {
      const entry = this.#known(id);
      if (entry.status === "active") {
        const needing = this.#needing(id);
        check(needing.length === 0, `${id}: ${needing.join(", ")}`, "PLUGIN_IN_USE");
        entry.status = "disabled";
        try {
          await this.#host.renew();
        } catch (error) {
          entry.status = "active";
          // 기다리는 사이 표를 없앴으면 되돌리지 않고 거둔다.
          if (this.#closed) this.#close(entry, "disabled");
          // 자료를 공급하는 함수처럼 없으면 표를 열 수 없는 것이다.
          throw error instanceof OmgrError ? new OmgrError("PLUGIN_IN_USE", `${id}: ${error.path}`, { cause: error }) : error;
        }
        this.#close(entry, "disabled");
      }
      if (forget) {
        const uses = usesOf(this.#host.uses(), id);
        // 옵션에 이름이 남았으면 등록을 지우지 않는다. 지우면 다음에 옵션을 읽을 때 모르는 이름이 된다.
        if (uses.length > 0) return false;
        this.#entries.delete(id);
      }
      return true;
    });
  }

  /** 새 설정으로 다시 켠다. 새것이 실패하면 앞의 것을 그대로 쓴다. */
  configure(id, settings) {
    return this.run(async () => {
      const entry = this.#known(id);
      if (entry.status !== "active") {
        entry.settings = settings;
        return false;
      }
      const before = { ...entry };
      entry.settings = settings;
      const opened = await this.#open(entry);
      try {
        if (opened) await this.#host.renew();
      } catch (error) {
        this.#close(entry, "failed");
        Object.assign(entry, before);
        if (this.#closed) this.#close(entry, "disabled");
        throw error;
      }
      if (!opened) {
        Object.assign(entry, before);
        // 기다리는 사이 표를 없앴으면 앞의 것도 거둔다.
        if (this.#closed) this.#close(entry, "disabled");
        return false;
      }
      this.#close({ ...before }, "disabled");
      return true;
    });
  }

  /** 기대는 순서의 반대로 모두 끈다. */
  close() {
    if (this.#closed) return;
    this.#closed = true;
    for (const entry of this.active.reverse()) this.#close(entry, "disabled");
    // 아직 켜는 중인 것은 신호를 받고 멈춘다.
    for (const { controller } of this.#entries.values()) controller?.abort();
  }
}
