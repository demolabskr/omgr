import assert from "node:assert/strict";
import { test } from "node:test";
import { OmgrError } from "../core.js";
import { localize, readOptions } from "../options.js";
import { loadTheme, registerTheme, themeDensity, ThemeLayer, THEMES } from "../themes.js";

const rejects = (run, path) => assert.throws(run, (error) => error instanceof OmgrError && error.code === "OPTION_INVALID" && error.path === path);

function fakeHost(initial = {}) {
  const values = new Map(Object.entries(initial));
  const style = {
    getPropertyValue: (name) => values.get(name) ?? "",
    setProperty: (name, value) => values.set(name, value),
    removeProperty: (name) => values.delete(name),
  };
  return { dataset: {}, style, values: () => Object.fromEntries(values) };
}

test("상속한 테마는 바탕 테마와 합친 변수를 요소에 넣는다", () => {
  registerTheme("t-parent", { extends: "omgr-dark", variables: { "--omgr-accent": "red", "--omgr-text": "white" } });
  registerTheme("t-child", { extends: "t-parent", variables: { "--omgr-accent": "blue" } });
  const host = fakeHost();
  const layer = new ThemeLayer(host);
  layer.set("t-child");
  assert.deepEqual(host.dataset, { omgrTheme: "omgr-dark", omgrThemeName: "t-child" });
  assert.deepEqual(host.values(), { "--omgr-accent": "blue", "--omgr-text": "white" });
  layer.dispose();
});

test("테마를 바꾸면 앞선 변수를 지우고 원래 있던 값을 되돌린다", () => {
  registerTheme("t-one", { variables: { "--omgr-accent": "red", "--omgr-mark": "pink" } });
  registerTheme("t-two", { variables: { "--omgr-text": "navy" } });
  const host = fakeHost({ "--omgr-mark": "gold" });
  const layer = new ThemeLayer(host);
  layer.set("t-one");
  layer.set("t-two");
  assert.deepEqual(host.values(), { "--omgr-mark": "gold", "--omgr-text": "navy" });
  layer.set("minimal");
  assert.deepEqual(host.values(), { "--omgr-mark": "gold" });
  assert.deepEqual(host.dataset, { omgrTheme: "minimal" });
  layer.dispose();
  assert.deepEqual(host.dataset, {});
});

test("다시 등록하면 쓰고 있는 표와 이어받은 표에 바로 반영하고 다른 표는 그대로다", () => {
  registerTheme("t-live", { variables: { "--omgr-accent": "red" } });
  registerTheme("t-live-child", { extends: "t-live" });
  const [first, second, other] = [fakeHost(), fakeHost(), fakeHost()];
  const layers = [first, second, other].map((host) => new ThemeLayer(host));
  layers[0].set("t-live");
  layers[1].set("t-live-child");
  layers[2].set("omgr-light");
  registerTheme("t-live", { mode: "dark", variables: { "--omgr-accent": "green" } });
  assert.equal(first.values()["--omgr-accent"], "green");
  assert.equal(second.values()["--omgr-accent"], "green");
  assert.equal(second.dataset.omgrTheme, "omgr-dark");
  assert.deepEqual(other.values(), {});
  for (const layer of layers) layer.dispose();
  assert.equal(THEMES.filter((name) => name === "t-live").length, 1);
});

test("mode는 짝이 있는 기본 테마를 바꾸고 행 높이 변수는 넣지 않는다", () => {
  registerTheme("t-mode", { extends: "minimal", mode: "dark", variables: { "--omgr-row-height": "99px" } });
  registerTheme("t-bare", { extends: "unstyled", mode: "dark" });
  const host = fakeHost();
  const layer = new ThemeLayer(host);
  layer.set("t-mode");
  assert.equal(host.dataset.omgrTheme, "minimal-dark");
  assert.deepEqual(host.values(), {});
  layer.set("t-bare");
  assert.deepEqual(host.values(), { "color-scheme": "dark" });
  layer.dispose();
});

test("잘못된 등록은 거절하고 앞선 테마를 유지한다", () => {
  for (const name of ["system", "inherit", "omgr-light", "enterprise-dark", "unstyled", ""]) rejects(() => registerTheme(name, {}), "theme.name");
  registerTheme("t-a", { variables: { "--omgr-accent": "red" } });
  registerTheme("t-b", { extends: "t-a" });
  rejects(() => registerTheme("t-a", { extends: "t-b" }), "theme.extends");
  rejects(() => registerTheme("t-a", { extends: "t-a" }), "theme.extends");
  rejects(() => registerTheme("t-a", { extends: "없음" }), "theme.extends");
  rejects(() => registerTheme("t-a", { extends: "system" }), "theme.extends");
  rejects(() => registerTheme("t-a", { mode: "dim" }), "theme.mode");
  rejects(() => registerTheme("t-a", { color: "red" }), "theme.color");
  rejects(() => registerTheme("t-a", { variables: { color: "red" } }), "theme.variables.color");
  for (const value of ["url(x.png)", "URL (x)".replace(" ", ""), "red; top: 0", "a}b", "u\\72l(x)", "image-set('x' 1x)", "", 3]) {
    rejects(() => registerTheme("t-a", { variables: { "--omgr-accent": value } }), "theme.variables.--omgr-accent");
  }
  const host = fakeHost();
  const layer = new ThemeLayer(host);
  layer.set("t-b");
  assert.equal(host.values()["--omgr-accent"], "red");
  layer.dispose();
});

test("밀도를 정하지 않은 enterprise 계열은 compact다", () => {
  registerTheme("t-office", { extends: "enterprise-dark" });
  const options = (theme, more) => readOptions({ columns: [{ key: "a", title: "가" }], rows: [], theme, ...more });
  assert.equal(options("enterprise").density, "compact");
  assert.equal(options("t-office").density, "compact");
  assert.equal(options("minimal").density, "standard");
  assert.equal(options("enterprise", { density: "large" }).density, "large");
  assert.equal(themeDensity("없음"), "standard");
});

test("spreadsheet는 좁게, modern은 넓게 시작하고 mode로 짝을 바꾼다", () => {
  registerTheme("t-sheet", { extends: "spreadsheet", mode: "dark" });
  registerTheme("t-wide", { extends: "modern-dark", mode: "light" });
  registerTheme("modern-look", {});
  const densities = ["spreadsheet", "spreadsheet-dark", "t-sheet", "modern", "modern-dark", "t-wide", "modern-look", "constructor"].map(themeDensity);
  assert.deepEqual(densities, ["compact", "compact", "compact", "comfortable", "comfortable", "comfortable", "standard", "standard"]);
  const host = fakeHost();
  const layer = new ThemeLayer(host);
  layer.set("t-sheet");
  assert.equal(host.dataset.omgrTheme, "spreadsheet-dark");
  layer.set("t-wide");
  assert.equal(host.dataset.omgrTheme, "modern");
  layer.dispose();
  for (const locale of ["ko", "en"]) {
    const { messages } = localize(readOptions({ columns: [{ key: "a", title: "가" }], rows: [], theme: "modern", locale }));
    for (const name of ["spreadsheet", "spreadsheet-dark", "modern", "modern-dark"]) assert.notEqual(messages[`theme.${name}`], name);
  }
});

test("등록한 테마는 설정에서 고를 수 있고 이름이 그대로 보인다", () => {
  registerTheme("t-pick", {});
  const options = readOptions({ columns: [{ key: "a", title: "가" }], rows: [], theme: "t-pick", settings: { theme: ["t-pick", "minimal"] } });
  const { messages } = localize(options);
  assert.equal(messages["theme.t-pick"], "t-pick");
  assert.equal(messages["theme.minimal"], "간결하게");
});

test("loadTheme은 JSON을 등록하고 읽지 못하면 거절한다", async (context) => {
  context.mock.method(globalThis, "fetch", async (url) => (url === "ok.json"
    ? { ok: true, json: async () => ({ name: "t-json", extends: "omgr-dark", variables: { "--omgr-accent": "red" } }) }
    : { ok: false, status: 404 }));
  assert.equal(await loadTheme("ok.json"), "t-json");
  assert.ok(THEMES.includes("t-json"));
  await assert.rejects(loadTheme("no.json"), (error) => error.code === "OPTION_INVALID" && error.path === "theme");
});
