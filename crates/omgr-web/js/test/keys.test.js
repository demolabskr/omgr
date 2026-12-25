import assert from "node:assert/strict";
import { test } from "node:test";
import { OmgrError } from "../core.js";
import { COMMANDS, createKeymap } from "../keys.js";

const event = (key, more = {}) => ({ key, code: "", ...more });
const ctrl = { ctrlKey: true };
const meta = { metaKey: true };
const shift = { shiftKey: true };

test("명령 이름 전체를 알린다", () => {
  assert.equal(COMMANDS.length, 39);
  assert.equal(new Set(COMMANDS).size, 39);
  for (const name of ["moveEdgeUp", "extendPrevious", "selectColumn", "copy", "clear", "openDetail"]) {
    assert.ok(COMMANDS.includes(name), name);
  }
});

test("Windows와 Linux의 기본 키", () => {
  const map = createKeymap({}, { mac: false });
  const cases = [
    [event("ArrowUp"), "moveUp"],
    [event("ArrowLeft", shift), "extendLeft"],
    [event("ArrowDown", ctrl), "moveEdgeDown"],
    [event("ArrowRight", { ...ctrl, ...shift }), "extendEdgeRight"],
    [event("Tab"), "moveNext"],
    [event("Tab", shift), "movePrevious"],
    [event("Enter"), "moveDown"],
    [event("Enter", shift), "moveUp"],
    [event("Home"), "moveRowStart"],
    [event("End", ctrl), "moveLast"],
    [event("Home", { ...ctrl, ...shift }), "extendFirst"],
    [event("PageDown"), "movePageDown"],
    [event("PageUp", shift), "extendPageUp"],
    [event("a", ctrl), "selectAll"],
    [event("C", ctrl), "copy"],
    [event(" ", { ...ctrl, code: "Space" }), "selectColumn"],
    [event(" ", { ...shift, code: "Space" }), "selectRow"],
    [event("Escape"), "clear"],
    [event("c", meta), null],
    [event("x", ctrl), null],
    [event("v", ctrl), null],
    [event("s", ctrl), null],
    [event("f", ctrl), null],
    [event("F2"), null],
    [event("Delete"), null],
    [event("a"), null],
  ];
  for (const [input, command] of cases) assert.equal(map.find(input), command, JSON.stringify(input));
});

test("macOS는 Command를 쓰고 열 선택의 대체 키가 있다", () => {
  const map = createKeymap({}, { mac: true });
  assert.equal(map.find(event("c", meta)), "copy");
  assert.equal(map.find(event("a", meta)), "selectAll");
  assert.equal(map.find(event("ArrowUp", meta)), "moveEdgeUp");
  assert.equal(map.find(event("c", ctrl)), null);
  assert.equal(map.find(event("\u00a0", { altKey: true, shiftKey: true, code: "Space" })), "selectColumn");
  assert.equal(map.find(event(" ", { ...ctrl, code: "Space" })), "selectColumn");
});

test("상세를 여는 표에서 Enter는 상세를 연다", () => {
  const map = createKeymap({}, { enterOpensDetail: true });
  assert.equal(map.find(event("Enter")), "openDetail");
  assert.equal(map.find(event("Enter", shift)), "moveUp");
});

test("RTL에서는 좌우 화살표가 화면에 보이는 쪽을 따른다", () => {
  const map = createKeymap({}, { rtl: true, tree: true });
  assert.equal(map.find(event("ArrowLeft")), "moveRight");
  assert.equal(map.find(event("ArrowRight", shift)), "extendLeft");
  assert.equal(map.find(event("ArrowLeft", { altKey: true, ...shift })), "expandRow");
  assert.equal(map.find(event("Home")), "moveRowStart");
  // 앱이 정한 키는 적은 그대로다.
  assert.equal(createKeymap({ ArrowLeft: "moveLeft" }, { rtl: true }).find(event("ArrowLeft")), "moveLeft");
});

test("조합 중에는 아무 명령도 없다", () => {
  const map = createKeymap();
  assert.equal(map.find(event("Enter", { isComposing: true })), null);
  assert.equal(map.find(event("Enter", { keyCode: 229 })), null);
  assert.equal(map.find(event("a", { ...ctrl, isComposing: true })), null);
});

test("대소문자와 한글 자판에 관계없이 단축키를 찾는다", () => {
  const map = createKeymap();
  assert.equal(map.find(event("A", ctrl)), "selectAll");
  assert.equal(map.find(event("ㅁ", { ...ctrl, code: "KeyA" })), "selectAll");
  assert.equal(map.find(event("ㅊ", { ...ctrl, code: "KeyC" })), "copy");
  // 영문 자판 배열은 자판 위치가 아니라 입력한 글자를 따른다.
  assert.equal(map.find(event("q", { ...ctrl, code: "KeyA" })), null);
});

test("AltGr 입력은 Ctrl+Alt 단축키가 아니다", () => {
  const map = createKeymap({ "Ctrl+Alt+V": "copy" });
  const altGr = { ctrlKey: true, altKey: true, code: "KeyV" };
  assert.equal(map.find(event("v", altGr)), "copy");
  assert.equal(map.find(event("@", altGr)), null);
  assert.equal(map.find(event("v", { ...altGr, getModifierState: (name) => name === "AltGraph" })), null);
});

test("바꾼 키는 그 표에만 적용되고 null은 끈다", () => {
  const changed = createKeymap({ "Mod+Enter": "openDetail", Enter: null, "shift+esc": "selectAll" });
  const other = createKeymap();
  assert.equal(changed.find(event("Enter", ctrl)), "openDetail");
  assert.equal(changed.find(event("Enter")), null);
  assert.equal(changed.find(event("Escape", shift)), "selectAll");
  assert.equal(other.find(event("Enter")), "moveDown");
  assert.equal(other.find(event("Enter", ctrl)), null);
});

test("기호와 숫자 키", () => {
  const map = createKeymap({ "?": "selectAll", "Mod++": "selectRow", "Shift+1": "copy" });
  assert.equal(map.find(event("?", shift)), "selectAll");
  assert.equal(map.find(event("+", { ...ctrl, ...shift })), "selectRow");
  assert.equal(map.find(event("!", { ...shift, code: "Digit1" })), "copy");
});

test("행을 고르지 않는 표에서는 Space를 비우고 앱이 정한 키는 따른다", () => {
  const space = event(" ", { code: "Space" });
  assert.equal(createKeymap({}).find(space), "toggleRow");
  assert.notEqual(createKeymap({}, { picks: false }).find(space), "toggleRow");
  assert.equal(createKeymap({}, { picks: false }).find(event(" ", { ...shift, code: "Space" })), "selectRow");
  assert.equal(createKeymap({ Space: "toggleRow" }, { picks: false }).find(space), "toggleRow");
});

test("도움말 목록은 바꾼 결과를 반영한다", () => {
  const list = createKeymap({ "Mod+C": null, "Mod+Enter": "openDetail" }, { mac: true }).list();
  assert.ok(list.some(({ keys, command }) => keys === "Cmd+Enter" && command === "openDetail"));
  assert.ok(list.some(({ keys, command }) => keys === "Cmd+A" && command === "selectAll"));
  assert.ok(!list.some(({ command }) => command === "copy"));
  // 목록의 표기는 옵션에 그대로 다시 쓸 수 있다.
  for (const mac of [true, false]) {
    const map = createKeymap({ "Mod++": "copy" }, { mac });
    const again = createKeymap(Object.fromEntries(map.list().map(({ keys, command }) => [keys, command])), { mac, extra: ["help"] });
    assert.deepEqual(again.list(), map.list());
  }
});

test("잘못된 표기와 모르는 명령을 알린다", () => {
  const rejects = (overrides, path) =>
    assert.throws(() => createKeymap(overrides), (error) =>
      error instanceof OmgrError && error.code === "OPTION_INVALID" && error.path === path);
  for (const keys of ["", "Mod", "Mod+", "Hyper+A", "Ctrl+Ctrl+A", "Mod+Ctrl+A", "Ctrl+Abc", "Ctrl + A", "toString+A"]) {
    rejects({ [keys]: "copy" }, `keys.${keys}`);
  }
  rejects({ Enter: "save" }, "keys.Enter");
  rejects({ Enter: undefined }, "keys.Enter");
  rejects("Enter", "keys");
});
