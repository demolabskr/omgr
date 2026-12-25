// 테마와 밀도. 색은 omgr.css의 변수가 정하고 여기서는 어떤 묶음을 쓸지와 등록한 테마의 변수를 다룬다.

import { OmgrError } from "./core.js";

/** 밝고 어두움이 짝인 기본 테마 */
const PAIRS = [["omgr-light", "omgr-dark"], ["minimal", "minimal-dark"], ["enterprise", "enterprise-dark"], ["spreadsheet", "spreadsheet-dark"], ["modern", "modern-dark"]];
const CONCRETE = [...PAIRS.flat(), "unstyled"];
/** 이름의 앞부분과 처음 밀도. 여기에 없으면 `standard`다. */
const STARTS = { enterprise: "compact", spreadsheet: "compact", modern: "comfortable" };
/** 쓸 수 있는 이름. 테마를 등록하면 뒤에 더한다. */
export const THEMES = [...CONCRETE, "system", "inherit"];
export const DENSITIES = { extraCompact: 24, compact: 30, standard: 38, comfortable: 46, large: 54 };
const MARKS = ["class", "style", "data-theme", "data-omgr-theme"];
const KEYS = ["extends", "mode", "variables"];
/** 다른 자료를 불러오거나 선언을 벗어날 수 있는 글자. `\`는 이름을 감춰 쓰는 데 쓰인다. */
const UNSAFE = /url\(|image-set\(|[;{}\\]/i;
/** 행 높이와 표 높이는 밀도와 `height` 옵션이 정한다. */
const RESERVED = ["--omgr-row-height", "--omgr-height"];

const registry = new Map();
/** 등록한 테마를 쓰고 있는 표. 다시 등록하면 바로 반영한다. */
const layers = new Set();

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** `extends`를 생략하면 `mode`에 맞는 기본 테마를 잇는다. 거절하면 앞선 등록이 남는다. */
export function registerTheme(name, definition) {
  check(typeof name === "string" && name.trim() !== "" && !CONCRETE.includes(name) && name !== "system" && name !== "inherit", "theme.name");
  check(isObject(definition), "theme");
  for (const key of Object.keys(definition)) check(KEYS.includes(key), `theme.${key}`);
  const { mode = null, variables = {} } = definition;
  check(mode === null || mode === "light" || mode === "dark", "theme.mode");
  const parent = definition.extends ?? (mode === "dark" ? "omgr-dark" : "omgr-light");
  check(CONCRETE.includes(parent) || registry.has(parent), "theme.extends");
  for (let at = parent; registry.has(at) || at === name; at = registry.get(at).extends) check(at !== name, "theme.extends");
  check(isObject(variables), "theme.variables");
  for (const [key, value] of Object.entries(variables)) {
    check(/^--omgr-[\w-]+$/.test(key) && typeof value === "string" && value.trim() !== "" && !UNSAFE.test(value), `theme.variables.${key}`);
  }
  if (!registry.has(name)) THEMES.push(name);
  registry.set(name, { extends: parent, mode, variables: { ...variables } });
  for (const layer of layers) layer.refresh();
}

/** `{ name, extends, mode, variables }` 형식의 JSON을 읽어 등록하고 이름을 돌려준다. */
export async function loadTheme(url) {
  let config;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    config = await response.json();
  } catch (error) {
    throw new OmgrError("OPTION_INVALID", "theme", { cause: error });
  }
  check(isObject(config), "theme");
  const { name, ...definition } = config;
  registerTheme(name, definition);
  return name;
}

/** 등록한 테마를 바탕이 되는 기본 테마와 넣을 변수로 푼다. */
function resolve(name) {
  const chain = [];
  let base = name;
  for (; registry.has(base); base = registry.get(base).extends) chain.unshift(registry.get(base));
  const variables = Object.assign({}, ...chain.map((item) => item.variables));
  for (const key of RESERVED) delete variables[key];
  const mode = chain.findLast((item) => item.mode)?.mode;
  if (mode) {
    const pair = PAIRS.find((items) => items.includes(base));
    if (pair) base = pair[mode === "dark" ? 1 : 0];
    else if (chain.length > 0) variables["color-scheme"] = mode;
  }
  return { base, variables };
}

/** 밀도를 정하지 않은 표의 밀도. 이어받은 테마는 바탕이 되는 기본 테마를 따른다. */
export function themeDensity(theme) {
  let base = theme;
  while (registry.has(base)) base = registry.get(base).extends;
  return (CONCRETE.includes(base) && STARTS[base.replace(/-dark$/, "")]) || "standard";
}

const systemDark = () => globalThis.matchMedia?.("(prefers-color-scheme: dark)");

/** 가까운 상위 요소가 밝은지 어두운지 읽는다. 알 수 없으면 null이다. */
function hostMode(element) {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { theme, omgrTheme } = node.dataset;
    for (const name of [omgrTheme, theme]) {
      if (name === "dark" || name === "omgr-dark") return "dark";
      if (name === "light" || name === "omgr-light") return "light";
    }
    if (node.classList.contains("dark")) return "dark";
    if (node.classList.contains("light")) return "light";
  }
  const scheme = element.parentElement ? getComputedStyle(element.parentElement).colorScheme : "normal";
  const [light, dark] = ["light", "dark"].map((name) => scheme.split(" ").includes(name));
  if (light && dark) return systemDark()?.matches ? "dark" : "light";
  if (dark) return "dark";
  return light ? "light" : null;
}

export class ThemeLayer {
  #host;
  #stop = null;
  #theme = null;
  /** 테마가 덮은 요소 스타일의 앞선 값 */
  #saved = new Map();

  constructor(host) {
    this.#host = host;
  }

  set(theme) {
    this.#theme = theme;
    if (registry.has(theme)) layers.add(this);
    else layers.delete(this);
    this.#stop?.();
    this.#stop = null;
    if (theme === "system" || theme === "inherit") this.#follow(theme);
    else this.#apply(theme);
  }

  /** 등록한 테마를 다시 등록했을 때 */
  refresh() {
    this.#apply(this.#theme);
  }

  /** `data-omgr-theme`은 바탕이 되는 기본 테마, `data-omgr-theme-name`은 등록한 이름이다. */
  #apply(theme) {
    const custom = registry.has(theme);
    const { base, variables } = custom ? resolve(theme) : { base: theme, variables: {} };
    const { dataset } = this.#host;
    if (dataset.omgrTheme !== base) dataset.omgrTheme = base;
    if (!custom) delete dataset.omgrThemeName;
    else if (dataset.omgrThemeName !== theme) dataset.omgrThemeName = theme;
    this.#paint(variables);
  }

  /** 앞선 테마가 넣은 것은 지우고 그 자리에 있던 값을 되돌린다. */
  #paint(variables) {
    const { style } = this.#host;
    for (const [name, before] of this.#saved) {
      if (Object.hasOwn(variables, name)) continue;
      if (before) style.setProperty(name, before);
      else style.removeProperty(name);
      this.#saved.delete(name);
    }
    for (const [name, value] of Object.entries(variables)) {
      if (!this.#saved.has(name)) this.#saved.set(name, style.getPropertyValue(name));
      style.setProperty(name, value);
    }
  }

  #follow(theme) {
    const media = systemDark();
    const update = () => {
      const mode = theme === "system" ? (media?.matches ? "dark" : "light") : hostMode(this.#host);
      this.#apply(mode === "dark" ? "omgr-dark" : "omgr-light");
    };
    media?.addEventListener("change", update);
    let watcher = null;
    if (theme === "inherit") {
      watcher = new MutationObserver(update);
      for (let node = this.#host.parentElement; node; node = node.parentElement) {
        watcher.observe(node, { attributes: true, attributeFilter: MARKS });
      }
    }
    this.#stop = () => {
      media?.removeEventListener("change", update);
      watcher?.disconnect();
    };
    update();
  }

  dispose() {
    this.#stop?.();
    this.#stop = null;
    layers.delete(this);
    this.#paint({});
    delete this.#host.dataset.omgrTheme;
    delete this.#host.dataset.omgrThemeName;
  }
}

/** 밀도 이름이나 px를 행 높이로 바꾼다. */
export const rowHeight = (density) => DENSITIES[density] ?? density;

/** 이름이거나 쓸 수 있는 높이인지 */
export const densityValid = (density) => Object.hasOwn(DENSITIES, density) || (Number.isFinite(density) && density > 0);

/** 저장된 값이 지금 허용한 범위에 있는지 */
export function densityAllowed(density, settings, initial) {
  if (density === initial) return true;
  if (!settings) return false;
  if (typeof density === "number") {
    const { rowHeight: range } = settings;
    return Boolean(range) && density >= range.min && density <= range.max;
  }
  return settings.density.includes(density);
}
