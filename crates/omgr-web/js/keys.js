// 키 입력을 명령 이름으로 바꾼다. DOM 이벤트 객체의 값만 읽는다.

import { OmgrError } from "./core.js";

const MOVES = [
  "Up", "Down", "Left", "Right", "Next", "Previous", "RowStart", "RowEnd",
  "First", "Last", "PageUp", "PageDown", "EdgeUp", "EdgeDown", "EdgeLeft", "EdgeRight",
];

export const COMMANDS = Object.freeze([
  ...MOVES.map((name) => `move${name}`),
  ...MOVES.map((name) => `extend${name}`),
  "selectAll", "selectColumn", "selectRow", "copy", "clear", "toggleRow", "openDetail",
]);

export const INTERACTIONS = Object.freeze(["standard", "spreadsheet", "readonly", "data-entry", "custom"]);

/** 브라우저나 운영체제가 먼저 쓰는 키 */
const TAKEN = [
  "Mod+T", "Mod+N", "Mod+W", "Mod+Shift+T", "Mod+Shift+N", "Mod+L", "Mod+R", "Mod+P", "Mod+F", "Mod+S", "Mod+D", "Mod+Q", "Mod+H", "Mod+M",
  "F1", "F3", "F5", "F6", "F11", "F12", "Alt+ArrowLeft", "Alt+ArrowRight", "Meta+Space", "Ctrl+Tab",
];

const NAMED_KEYS = new Map(
  [
    "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", "Tab", "Home", "End",
    "PageUp", "PageDown", "Escape", "Space", "Delete", "Backspace", "Insert",
    ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`),
  ].map((name) => [name.toLowerCase(), name]),
);
NAMED_KEYS.set("esc", "Escape");

// 표기의 순서는 이 배열을 따른다.
const MODIFIERS = ["Ctrl", "Alt", "Shift", "Meta"];
const MODIFIER_NAMES = {
  ctrl: "Ctrl", control: "Ctrl", alt: "Alt", option: "Alt",
  shift: "Shift", meta: "Meta", cmd: "Meta", command: "Meta",
};

function combine(modifiers, key) {
  return [...MODIFIERS.filter((name) => modifiers.has(name)), key].join("+");
}

/** 표기를 조합 키와 마지막 키로 나눈다. 끝의 +는 구분자가 아니라 + 키다. */
function split(notation) {
  if (notation === "+") return [[], "+"];
  if (notation.endsWith("++")) return [notation.slice(0, -2).split("+"), "+"];
  const parts = notation.split("+");
  const last = parts.pop();
  return [parts, last];
}

/** "Mod+Shift+A" 같은 표기를 비교용 문자열로 바꾼다. 잘못된 표기면 null. */
function normalize(notation, mac) {
  const [parts, last] = split(notation);
  const key = [...last].length === 1 && last !== " " ? last.toLowerCase() : NAMED_KEYS.get(last.toLowerCase());
  if (!key) return null;
  const modifiers = new Set();
  for (const part of parts) {
    const lower = part.toLowerCase();
    const name = lower === "mod" ? (mac ? "Meta" : "Ctrl") : Object.hasOwn(MODIFIER_NAMES, lower) && MODIFIER_NAMES[lower];
    if (!name || modifiers.has(name)) return null;
    modifiers.add(name);
  }
  return combine(modifiers, key);
}

function defaults({ mac, picks, enterOpensDetail, interaction, reveal, editing, find, tree, move, formulas, split }) {
  if (interaction === "custom") return [];
  const bindings = [["Mod+/", "help"]];
  const entry = interaction === "data-entry";
  const movable = [
    ["ArrowUp", "Up"], ["ArrowDown", "Down"], ["ArrowLeft", "Left"], ["ArrowRight", "Right"],
    ["Home", "RowStart"], ["End", "RowEnd"], ["PageUp", "PageUp"], ["PageDown", "PageDown"],
    ["Mod+Home", "First"], ["Mod+End", "Last"],
    ["Mod+ArrowUp", "EdgeUp"], ["Mod+ArrowDown", "EdgeDown"],
    ["Mod+ArrowLeft", "EdgeLeft"], ["Mod+ArrowRight", "EdgeRight"],
  ];
  for (const [keys, move] of movable) {
    bindings.push([keys, `move${move}`], [`Shift+${keys}`, `extend${move}`]);
  }
  bindings.push(
    ["Tab", "moveNext"],
    ...(picks ? [["Space", "toggleRow"]] : []),
    ["Shift+Tab", "movePrevious"],
    ["Enter", entry ? "moveNext" : enterOpensDetail && interaction !== "spreadsheet" ? "openDetail" : "moveDown"],
    ["Shift+Enter", entry ? "movePrevious" : "moveUp"],
    ["Mod+A", "selectAll"],
    ["Ctrl+Space", "selectColumn"],
    ["Shift+Space", "selectRow"],
    ["Mod+C", "copy"],
    ["Escape", "clear"],
  );
  if (reveal) bindings.push(["Alt+Shift+V", "revealCell"]);
  if (tree) bindings.push(["Alt+Shift+ArrowRight", "expandRow"], ["Alt+Shift+ArrowLeft", "collapseRow"]);
  if (move) bindings.push(["Alt+ArrowUp", "moveRowsUp"], ["Alt+ArrowDown", "moveRowsDown"]);
  if (editing.includes("edit")) bindings.push(["F2", "editCell"]);
  if (editing.includes("range")) bindings.push(["Mod+X", "cut"], ["Delete", "clearCells"], ["Backspace", "clearCells"]);
  if (editing.includes("paste")) bindings.push(["Mod+V", "paste"]);
  if (editing.includes("fill")) bindings.push(["Ctrl+D", "fillDown"], ["Ctrl+R", "fillRight"]);
  // macOS의 Command+Y는 브라우저의 방문 기록이다.
  if (editing.includes("undo")) bindings.push(["Mod+Z", "undo"], ...(mac ? [] : [["Ctrl+Y", "redo"]]), ["Mod+Shift+Z", "redo"]);
  // macOS의 Command+H는 창을 숨긴다.
  if (find) bindings.push(["Mod+F", "find"], [mac ? "Mod+Shift+H" : "Ctrl+H", "replace"]);
  if (formulas) bindings.push(["F9", "recalculate"]);
  if (split) bindings.push(["F6", "nextPane"], ["Shift+F6", "previousPane"]);
  if (editing.includes("save")) bindings.push(["Mod+S", "saveChanges"]);
  // macOS는 Ctrl+Space를 입력 소스 전환에 쓴다.
  if (mac) bindings.push(["Alt+Shift+Space", "selectColumn"]);
  return bindings;
}

export function display(combined, mac) {
  const [parts, key] = split(combined);
  const names = parts.map((name) => (name === "Meta" && mac ? "Cmd" : name));
  return [...names, key.length === 1 ? key.toUpperCase() : key].join("+");
}

/** 이벤트가 가리킬 수 있는 키 이름. 앞의 것을 먼저 찾는다. */
function keyNames(event, mac) {
  const { key = "", code = "" } = event;
  if (code === "Space" || key === " ") return ["Space"];
  if ([...key].length !== 1) {
    const named = NAMED_KEYS.get(key.toLowerCase());
    return named ? [named] : [];
  }
  const names = [key.toLowerCase()];
  // Windows의 AltGr은 Ctrl+Alt로 들어오므로 그때는 자판 위치로 바꾸지 않는다.
  if (!mac && event.ctrlKey && event.altKey) return names;
  const physical = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(code);
  // 영문이 아닌 자판(한글 등)과 macOS의 Option 조합은 자판 위치로 찾는다.
  const replaced = !/^[\x21-\x7e]$/.test(key) || (event.shiftKey && physical?.[2] !== undefined);
  if (physical && replaced) names.push((physical[1] ?? physical[2]).toLowerCase());
  return names;
}

/** 누른 키를 표기로 바꾼다. 조합 키만 눌렀으면 null이다. */
export function readKey(event, { mac = false } = {}) {
  if (event.isComposing || ["Control", "Alt", "Shift", "Meta", "Dead", "Process"].includes(event.key)) return null;
  const name = keyNames(event, mac).at(-1);
  if (!name) return null;
  return combine(pressed(event), name);
}

/** 브라우저가 먼저 쓰는 키인지 */
export function isTaken(combined, { mac = false } = {}) {
  return TAKEN.some((keys) => normalize(keys, mac) === combined);
}

function pressed(event) {
  const modifiers = new Set();
  if (event.ctrlKey) modifiers.add("Ctrl");
  if (event.altKey) modifiers.add("Alt");
  if (event.shiftKey) modifiers.add("Shift");
  if (event.metaKey) modifiers.add("Meta");
  return modifiers;
}

/**
 * 기본 키 위에 앱의 `overrides`(키 → 명령)를, 그 위에 사용자의 `personal`(명령 → 키나 null)을 적용한다.
 * `editing`에 "edit"와 "save", "range", "paste", "fill", "undo"가 있으면 그 키를 더한다. `find`면 찾기의 키를 더한다.
 * `picks`가 아니면 행을 고르는 Space를 뺀다.
 * `rtl`이면 좌우 화살표의 뜻을 바꾼다. 앱과 사용자가 정한 키는 적은 그대로다.
 * `extra`는 셀 이동 밖의 명령과 앱이 더한 명령의 이름이다.
 */
export function createKeymap(overrides = {}, { mac = false, picks = true, enterOpensDetail = false, interaction = "standard", reveal = false, editing = [], find = false, tree = false, move = false, formulas = false, split = false, rtl = false, extra = [], personal = {} } = {}) {
  const table = new Map();
  // 왼쪽 화살표는 언제나 화면의 왼쪽이다. RTL에서는 그쪽이 다음 열이다.
  const mirrored = (keys) => (rtl ? keys.replace(/ArrowLeft|ArrowRight/, (key) => (key === "ArrowLeft" ? "ArrowRight" : "ArrowLeft")) : keys);
  for (const [keys, command] of defaults({ mac, picks, enterOpensDetail, interaction, reveal, editing, find, tree, move, formulas, split })) table.set(normalize(mirrored(keys), mac), command);
  if (overrides === null || typeof overrides !== "object" || Array.isArray(overrides)) {
    throw new OmgrError("OPTION_INVALID", "keys");
  }
  for (const [keys, command] of Object.entries(overrides)) {
    const combined = normalize(keys, mac);
    if (!combined || (command !== null && !COMMANDS.includes(command) && !extra.includes(command))) {
      throw new OmgrError("OPTION_INVALID", `keys.${keys}`);
    }
    if (command === null) table.delete(combined);
    else table.set(combined, command);
  }
  for (const [command, keys] of Object.entries(personal)) {
    const combined = typeof keys === "string" ? normalize(keys, mac) : null;
    // 기억한 값이 깨졌거나 그사이 다른 명령이 쓰게 된 키면 원래 키를 둔다.
    const other = combined && table.get(combined);
    if ((keys !== null && !combined) || (other && other !== command)) continue;
    for (const [name, bound] of [...table]) if (bound === command) table.delete(name);
    if (combined) table.set(combined, command);
  }

  return {
    find(event) {
      if (event.isComposing || event.keyCode === 229) return null;
      // AltGr로 글자를 넣는 중이다.
      if (event.key?.length === 1 && event.getModifierState?.("AltGraph")) return null;
      const modifiers = pressed(event);
      const names = keyNames(event, mac);
      for (const name of names) {
        const command = table.get(combine(modifiers, name));
        if (command) return command;
      }
      // "?"처럼 Shift로 입력하는 기호는 Shift를 적지 않은 표기로도 찾는다.
      const [first] = names;
      if (modifiers.delete("Shift") && first?.length === 1 && first.toLowerCase() === first.toUpperCase() && !/[0-9]/.test(first)) {
        return table.get(combine(modifiers, first)) ?? null;
      }
      return null;
    },
    list() {
      return [...table].map(([keys, command]) => ({ keys: display(keys, mac), command }));
    },
    /** 그 키를 쓰는 명령 */
    commandOf: (combined) => table.get(combined) ?? null,
  };
}
