// 명령, 툴바, 화면 구성, 패널, 크기, 보기와 조작 방식의 옵션 검사.

import { CARD_MODES } from "./cards.js";
import { COMPONENT_NAMES } from "./components.js";
import { GRID_COMMANDS } from "./commands.js";
import { OmgrError } from "./core.js";
import { COMMANDS, INTERACTIONS } from "./keys.js";
import { AREA_NAMES, LAYOUT_PANELS, LAYOUTS, PLACED, resolveAreas } from "./layout.js";
import { hasLocale } from "./messages.js";
import { registered } from "./registry.js";
import { VIEW_SCOPES } from "./view-list.js";

const SHOWS = ["icon", "text", "both"];
const ALIGNS = ["start", "center", "end"];
const PANELS = ["detail", "columns", "conditions", "views", "jobs"];
const SAVED = ["widths", "visibility", "pins", "sort", "query", "pageSize", "density", "groups", "tree", "grouping", "chart", "split", "compare"];
const STORE = ["list", "read", "save", "remove", "setDefault"];

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isName = (value) => typeof value === "string" && value !== "";
export const isLabel = (value) => isName(value)
  || (isObject(value) && Object.keys(value).length > 0 && Object.entries(value).every(([name, text]) => hasLocale(name) && isName(text)));
const isSize = (value) => Number.isFinite(value) && value > 0;
const isIcon = (value) => value === undefined || value === null || isName(value);
const optional = (value, test) => value === undefined || test(value);
const isFunction = (value) => typeof value === "function";
const isFlag = (value) => typeof value === "boolean";

/** 한 표를 둘이나 넷으로 나누는 설정. 적지 않으면 쓰지 않는다. */
export function readSplit(split = null) {
  if (split === null || split === false) return null;
  check(split === true || isObject(split), "split");
  const { direction = "none", x = 0.5, y = 0.5, scroll = "each", columns = "shared", user = true } = split === true ? {} : split;
  check(["none", "rows", "columns", "both"].includes(direction), "split.direction");
  for (const [name, value] of Object.entries({ x, y })) check(Number.isFinite(value) && value > 0 && value < 1, `split.${name}`);
  check(["each", "linked"].includes(scroll), "split.scroll");
  check(["shared", "each"].includes(columns), "split.columns");
  check(isFlag(user), "split.user");
  return { direction, x, y, scroll, columns, user };
}

/** 좁은 화면에서 행을 카드로 보이는 설정. 적지 않으면 쓰지 않는다. */
export function readCards(cards = null, columns) {
  if (cards === null || cards === false) return null;
  check(cards === true || isObject(cards), "cards");
  const { mode = "auto", below = 600, title = null, badge = null, fields = 5 } = cards === true ? {} : cards;
  check(CARD_MODES.includes(mode), "cards.mode");
  check(isSize(below), "cards.below");
  for (const [name, key] of Object.entries({ title, badge })) check(key === null || columns.some((column) => column.key === key), `cards.${name}`);
  check(badge === null || badge !== title, "cards.badge");
  check(Number.isSafeInteger(fields) && fields >= 1, "cards.fields");
  return { mode, below, title, badge, fields };
}

/** 고른 행을 비교하는 설정. 적지 않으면 쓰지 않는다. */
export function readCompare(compare = null, columns, readFunction) {
  if (compare === null || compare === false) return null;
  check(compare === true || isObject(compare), "compare");
  const { max = 6, title = null, columns: names = null, orientation = "columns", highlight = true, hideSame = false, difference = true, loadRows = null } = compare === true ? {} : compare;
  const known = (name) => columns.some(({ key }) => key === name);
  check(Number.isSafeInteger(max) && max >= 2 && max <= 20, "compare.max");
  check(title === null || known(title), "compare.title");
  check(names === null || (Array.isArray(names) && names.length > 0 && names.every(known)), "compare.columns");
  check(["columns", "rows"].includes(orientation), "compare.orientation");
  check(isFlag(highlight), "compare.highlight");
  check(isFlag(hideSame), "compare.hideSame");
  check(isFlag(difference) || (Array.isArray(difference) && difference.every(known)), "compare.difference");
  return { max, title, columns: names, orientation, highlight, hideSame, difference, loadRows: loadRows === null ? null : readFunction(loadRows, "compare.loadRows") };
}

export function readCommands(commands = {}) {
  check(isObject(commands), "commands");
  return Object.fromEntries(Object.entries(commands).map(([name, command]) => {
    const path = `commands.${name}`;
    check(name !== "" && !GRID_COMMANDS.includes(name) && !COMMANDS.includes(name), path);
    check(isObject(command), path);
    const { label, icon = null, enabled = null, readonly = false } = command;
    // HTML과 JSON 설정에서는 등록한 함수의 이름을 쓴다.
    const run = typeof command.run === "string" ? registered(command.run) : command.run;
    check(isLabel(label), `${path}.label`);
    check(isIcon(icon), `${path}.icon`);
    check(isFunction(run), `${path}.run`);
    check(enabled === null || isFunction(enabled), `${path}.enabled`);
    check(isFlag(readonly), `${path}.readonly`);
    return [name, { label, icon, run, enabled, readonly }];
  }));
}

/** 툴바와 메뉴의 항목. `nested`는 하위 메뉴의 안쪽이다. */
export function readItems(items, commands, path, { nested = false, menu = false } = {}) {
  check(Array.isArray(items), path);
  return items.map((item, index) => {
    const at = `${path}[${index}]`;
    if (item === "|") return item;
    if (typeof item === "string") {
      check(GRID_COMMANDS.includes(item) || Object.hasOwn(commands, item), at);
      return menu ? item : { command: item };
    }
    check(isObject(item), at);
    const { command, items: inner, render, run, label, menu: title, icon = null, align, show, disabled = false, danger = false, readonly = false } = item;
    check(isIcon(icon), `${at}.icon`);
    check(optional(align, (value) => ALIGNS.includes(value)), `${at}.align`);
    check(optional(show, (value) => SHOWS.includes(value)), `${at}.show`);
    const place = { ...(align ? { align } : {}), ...(show ? { show } : {}) };
    if (inner !== undefined) {
      check(!nested, `${at}.items`);
      const name = title ?? label;
      check(isLabel(name), `${at}.${menu ? "label" : "menu"}`);
      return { ...place, menu: name, icon, items: readItems(inner, commands, `${at}.items`, { nested: true, menu }) };
    }
    if (render !== undefined) {
      check(!menu && !nested && isFunction(render), `${at}.render`);
      return { ...place, render };
    }
    if (run !== undefined) {
      check(isFunction(run), `${at}.run`);
      check(isLabel(label), `${at}.label`);
      check(isFlag(disabled) && isFlag(danger) && isFlag(readonly), at);
      return { label, icon, run, disabled, danger, readonly };
    }
    check(GRID_COMMANDS.includes(command) || Object.hasOwn(commands, command), `${at}.command`);
    return { ...place, command };
  });
}

export function readToolbar(toolbar = {}, commands, { views, add, tree = false }) {
  check(isObject(toolbar), "toolbar");
  const { items = [...(add ? ["addRow"] : []), ...(tree ? ["expandAll", "collapseAll"] : []), ...(views ? ["views"] : []), "chart", "cards", "split", "compare", "settings", "import", "export", "print", "jobs"], show = "text" } = toolbar;
  check(SHOWS.includes(show), "toolbar.show");
  return { items: readItems(items, commands, "toolbar.items"), show };
}

export function readIcons(icons = {}) {
  check(isObject(icons), "icons");
  for (const [name, value] of Object.entries(icons)) check(typeof value === "string" || isFunction(value), `icons.${name}`);
  return { ...icons };
}

export function readComponents(components = {}) {
  check(isObject(components), "components");
  for (const [name, value] of Object.entries(components)) check(COMPONENT_NAMES.includes(name) && isFunction(value), `components.${name}`);
  return { ...components };
}

export function readLayout(layout = "list") {
  const given = typeof layout === "string" ? { preset: layout } : layout;
  check(isObject(given), "layout");
  const { preset = "list", title = null, description = null, areas = {} } = given;
  check(Object.hasOwn(LAYOUTS, preset), typeof layout === "string" ? "layout" : "layout.preset");
  check(title === null || isLabel(title), "layout.title");
  check(description === null || isLabel(description), "layout.description");
  check(isObject(areas), "layout.areas");
  for (const [name, value] of Object.entries(areas)) {
    check(AREA_NAMES.includes(name) && (isFlag(value) || (PLACED.includes(name) && ["top", "bottom"].includes(value))), `layout.areas.${name}`);
  }
  return { preset, title, description, areas: { ...areas } };
}

export function readPanel(panel) {
  if (panel === undefined || panel === null || panel === false) return null;
  check(isObject(panel), "panel");
  const { items = ["detail", "columns"], side = "right", width = 320, open = null, mode = "push" } = panel;
  check(Array.isArray(items) && items.length > 0, "panel.items");
  const list = items.map((item, index) => {
    const at = `panel.items[${index}]`;
    if (typeof item === "string") {
      check(PANELS.includes(item), at);
      return { id: item };
    }
    check(isObject(item) && isName(item.id) && !PANELS.includes(item.id), `${at}.id`);
    check(isLabel(item.title), `${at}.title`);
    check(isIcon(item.icon), `${at}.icon`);
    check(isFunction(item.render), `${at}.render`);
    return { id: item.id, title: item.title, icon: item.icon ?? null, render: item.render };
  });
  check(new Set(list.map(({ id }) => id)).size === list.length, "panel.items");
  check(["left", "right"].includes(side), "panel.side");
  check(isSize(width), "panel.width");
  check(["push", "over"].includes(mode), "panel.mode");
  check(open === null || list.some(({ id }) => id === open), "panel.open");
  return { items: list, side, width: Math.max(width, 240), open, mode };
}

/** 구성이 정한 영역과 패널. `ownPanel`은 `panel` 옵션을 읽은 값이고 적지 않았으면 undefined다. */
export function arrangeScreen(layout, ownPanel) {
  const items = LAYOUT_PANELS[layout.preset];
  return { layout, areas: resolveAreas(layout), panel: ownPanel === undefined ? (items ? readPanel({ items }) : null) : ownPanel };
}

export function readSize({ bottomGap = 16, minHeight = null, maxHeight = null, resizableHeight = false }) {
  check(Number.isFinite(bottomGap) && bottomGap >= 0, "bottomGap");
  check(minHeight === null || isSize(minHeight), "minHeight");
  check(maxHeight === null || (isSize(maxHeight) && maxHeight >= (minHeight ?? 0)), "maxHeight");
  check(isFlag(resizableHeight), "resizableHeight");
  return { bottomGap, minHeight, maxHeight, resizableHeight };
}

export function readContextMenu(contextMenu) {
  check(contextMenu === undefined || contextMenu === true || contextMenu === false || isFunction(contextMenu), "contextMenu");
  return contextMenu === undefined || contextMenu === true ? null : contextMenu;
}

export function readInteraction(interaction = "standard") {
  check(INTERACTIONS.includes(interaction), "interaction");
  return interaction;
}

/** 사용자가 바꿀 수 있는 단축키. `true`면 모두다. */
export function readUserKeys(keys, commands) {
  if (keys === undefined || keys === false) return false;
  if (keys === true) return true;
  check(Array.isArray(keys), "settings.keys");
  keys.forEach((name, index) => check(COMMANDS.includes(name) || GRID_COMMANDS.includes(name) || Object.hasOwn(commands, name), `settings.keys[${index}]`));
  return [...keys];
}

export function readViews(views, storage) {
  if (views === undefined || views === null || views === false) return null;
  check(isObject(views), "views");
  const { store = "local", save = {}, groups = [] } = views;
  const local = store === "local";
  if (local) check(storage !== null, "storage");
  else for (const name of STORE) check(isFunction(store?.[name]), `views.store.${name}`);
  check(isObject(save), "views.save");
  for (const [name, value] of Object.entries(save)) check(SAVED.includes(name) && isFlag(value), `views.save.${name}`);
  const { scopes = ["private"] } = views;
  check(Array.isArray(scopes) && scopes.length > 0, "views.scopes");
  scopes.forEach((scope, index) => check(local ? scope === "private" : VIEW_SCOPES.includes(scope), `views.scopes[${index}]`));
  check(Array.isArray(groups), "views.groups");
  groups.forEach((group, index) => check(isObject(group) && isName(group.value) && isLabel(group.label), `views.groups[${index}]`));
  return {
    store, scopes: [...scopes], groups: groups.map(({ value, label }) => ({ value, label })),
    save: Object.fromEntries(SAVED.map((name) => [name, save[name] ?? true])),
  };
}
