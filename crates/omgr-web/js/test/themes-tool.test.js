import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CATALOG, LABELS } from "../../../../tools/theme-editor/catalog.js";
import {
  blank, change, colorOf, contrast, expand, families, measure, nameValid, openConfigs, over, parseColor, parseThemes, ratioText, rename, safeName, signature, stem, toConfig, toCss,
} from "../../../../tools/theme-editor/model.js";
import { registerTheme, THEMES } from "../themes.js";

const css = readFileSync(new URL("../omgr.css", import.meta.url), "utf8");
const themes = parseThemes(css);
// 다른 시험이 등록한 이름이 섞이지 않게 기본 테마만 쓴다.
const names = THEMES.slice(0, THEMES.indexOf("system"));
const list = families(names);

test("omgr.css의 테마를 바탕과 합쳐 읽는다", () => {
  const [light, sheet, dark] = ["omgr-light", "spreadsheet", "spreadsheet-dark"].map(themes.read);
  assert.equal(light["--omgr-font-size"], "14px");
  assert.equal(sheet["--omgr-column-border"], "var(--omgr-border)");
  assert.equal(sheet["--omgr-text"], light["--omgr-text"]);
  assert.equal(dark["--omgr-text"], themes.read("omgr-dark")["--omgr-text"]);
  assert.equal(dark["--omgr-cell-x"], sheet["--omgr-cell-x"]);
  assert.equal(themes.rules("minimal").length, 1);
  assert.equal(themes.rules("modern").length, 0);
  assert.deepEqual(list.find(({ id }) => id === "unstyled"), { id: "unstyled", light: "unstyled", dark: "unstyled" });
  assert.deepEqual(list.find(({ id }) => id === "omgr-light"), { id: "omgr-light", light: "omgr-light", dark: "omgr-dark" });
});

test("이름을 붙인 변수는 모두 omgr.css가 쓰는 변수다", () => {
  for (const key of Object.keys(LABELS)) assert.match(css, new RegExp(`${key}(?![\\w-])`), key);
  const keys = CATALOG.flatMap(({ fields }) => fields.map(({ key }) => key));
  assert.equal(new Set(keys).size, keys.length);
});

test("변수를 따라가 풀고 돌고 도는 참조는 null이다", () => {
  assert.equal(expand("calc(var(--a) / 2)", { "--a": "var(--b)", "--b": "8px" }), "calc(8px / 2)");
  assert.equal(expand("var(--none, rgb(1, 2, 3))", {}), "rgb(1, 2, 3)");
  assert.equal(expand("var(--a)", { "--a": "var(--b)", "--b": "var(--a)" }), null);
  assert.equal(expand("var(--none)", {}), null);
});

test("색을 읽고 비치는 색은 뒤와 섞어 명암비를 잰다", () => {
  assert.deepEqual(parseColor("#abc"), [170, 187, 204, 1]);
  assert.deepEqual(parseColor("rgb(15 30 45 / 0.28)"), [15, 30, 45, 0.28]);
  assert.deepEqual(parseColor("rgba(1, 2, 3, 50%)"), [1, 2, 3, 0.5]);
  assert.equal(parseColor("tomato"), null);
  assert.equal(contrast(parseColor("#000"), parseColor("#fff")), 21);
  assert.equal(contrast(parseColor("#777"), parseColor("#fff")).toFixed(2), "4.48");
  assert.deepEqual(over([0, 0, 0, 0.5], [255, 255, 255, 1]), [127.5, 127.5, 127.5, 1]);
  assert.equal(ratioText(4.499), "4.49:1");
  assert.deepEqual(colorOf({ "--omgr-text": "#fff", "--omgr-head-text": "inherit", "--omgr-sort-icon": "currentColor" }, "--omgr-sort-icon"), [255, 255, 255, 1]);
  assert.deepEqual(measure(themes.read("unstyled")), []);
});

test("기본 테마의 글자와 모양은 기준을 지키고 새 테마는 경계도 3:1을 넘는다", () => {
  for (const name of names.filter((item) => item !== "unstyled")) {
    const pairs = measure(themes.read(name));
    assert.ok(pairs.length >= 24, name);
    for (const { ink, back, ratio, least } of pairs) assert.ok(ratio >= least, `${name} ${ink} ${back} ${ratio}`);
  }
  const extra = [
    ...["background", "head", "hover", "selected"].map((back) => ({ ink: "--omgr-border", back: `--omgr-${back}`, least: 3 })),
    ...["head", "hover", "selected", "cell-selected"].map((back) => ({ ink: "--omgr-muted", back: `--omgr-${back}`, least: 4.5 })),
  ];
  for (const name of ["spreadsheet", "spreadsheet-dark", "modern", "modern-dark"]) {
    const pairs = measure(themes.read(name), extra);
    assert.equal(pairs.length, extra.length);
    for (const { ink, back, ratio, least } of pairs) assert.ok(ratio >= least, `${name} ${ink} ${back} ${ratio}`);
  }
});

test("JSON으로 내보내고 다시 열면 편집값이 같고 registerTheme이 받는다", () => {
  let doc = rename(blank("spreadsheet"), "t-tool");
  doc = change(doc, ["light"], "--omgr-accent", "#8a2be2");
  doc = change(doc, ["light", "dark"], "--omgr-font-size", "15px");
  const configs = ["dark", "light"].map((side) => toConfig(doc, side, list));
  assert.deepEqual(configs[0], { name: "t-tool-dark", extends: "spreadsheet-dark", mode: "dark", variables: { "--omgr-font-size": "15px" } });
  for (const { name, ...definition } of configs) registerTheme(name, definition);
  assert.deepEqual(openConfigs(blank(), JSON.parse(JSON.stringify(configs)), list).doc, doc);

  // 한 쪽씩 열어도 같은 테마의 짝이면 합친다.
  const half = openConfigs(blank(), [configs[0]], list).doc;
  assert.deepEqual([half.names, half.edits.light], [{ light: "t-tool", dark: "t-tool-dark" }, {}]);
  const both = openConfigs(half, [configs[1]], list);
  assert.equal(both.joins, true);
  assert.deepEqual(both.doc, doc);
});

test("이름이 짝을 이루지 않는 JSON은 이름을 지키고, 합칠 수 없으면 까닭을 알린다", () => {
  const night = openConfigs(blank(), [{ name: "night", mode: "dark" }], list).doc;
  assert.deepEqual([night.family, night.names, stem(night)], ["omgr-light", { light: "night-light", dark: "night" }, "night"]);
  assert.throws(() => openConfigs(blank(), [{ name: "a", extends: "other" }], list), /기본 테마가 아니어서/);
  assert.throws(() => openConfigs(blank(), [{ name: "a" }, { name: "b" }], list), /하나씩만/);
  assert.throws(() => openConfigs(blank(), [{ name: "a" }, { name: "b", extends: "modern-dark" }], list), /바탕 테마가 달라/);
});

test("되돌리면 처음과 같고 바꾼 변수가 없으면 저장할 것도 없다", () => {
  const doc = blank();
  const edited = change(change(doc, ["light"], "--omgr-text", "#111111"), ["light"], "--omgr-text", "#222222");
  assert.notEqual(signature(edited, "light"), signature(doc, "light"));
  assert.equal(signature(edited, "dark"), "");
  assert.deepEqual(change(edited, ["light", "dark"], "--omgr-text", null), doc);
  assert.equal(signature(rename(doc, "other"), "light"), "");
});

test("CSS에는 표의 기본값과 다른 변수만 담고 라이트 값이 다크로 새지 않게 한다", () => {
  let doc = change(blank("omgr-light", "회사-테마"), ["light"], "--omgr-accent", "#8a2be2");
  doc = change(doc, ["light"], "--omgr-extra", "1px");
  doc = change(doc, ["light", "dark"], "--omgr-row-height", "99px");
  const text = toCss(doc, themes, list, "standard");
  assert.match(text, /\.omgr-root\.회사-테마 \{\n {2}--omgr-accent: #8a2be2;\n {2}--omgr-extra: 1px;\n\}/);
  assert.ok(text.includes(`[data-omgr-theme$="-dark"] {\n  --omgr-accent: ${themes.read("omgr-dark")["--omgr-accent"]};\n  --omgr-extra: initial;\n}`));
  assert.ok(!text.includes("row-height"));
  assert.match(toCss(blank("minimal"), themes, list, "compact"), /density="compact"[\s\S]*:where\(\.omgr-root\.my-theme\) \.omgr-table tbody td \{/);
});

test("이름은 클래스와 파일 이름으로 쓸 수 있게 한다", () => {
  for (const name of ["acme", "회사_1", "_x"]) assert.equal(nameValid(name), true);
  for (const name of ["", "1a", "a b", "a/b", "-a", "a*/"]) assert.equal(nameValid(name), false);
  assert.equal(safeName("우리 회사/1"), "우리-회사-1");
  assert.equal(safeName("1a"), "_1a");
});
