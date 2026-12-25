// 테마 편집 도구의 화면. 편집 중인 자료 하나(doc)를 바꾸면 입력, 명암비와 미리보기를 모두 다시 맞춘다.
import { h, setText } from "/dist/dom.js";
import { DENSITIES, themeDensity, THEMES } from "/dist/themes.js";
import { registerTheme } from "omgr";
import { CATALOG, FAMILIES, LABELS, SIDE_NAMES } from "./catalog.js";
import { ExportDialog } from "./export.js";
import { Field, readColor } from "./fields.js";
import { blank, change, changedKeys, colorOf, expand, families, measure, nameValid, openConfigs, parseThemes, ratioText, rename, SIDES, signature, stem, toConfig } from "./model.js";
import { Preview } from "./preview.js";

const DENSITY_NAMES = { extraCompact: "아주 좁게", compact: "좁게", standard: "보통", comfortable: "넓게", large: "아주 넓게" };
/** 같은 변수를 이 시간(ms) 안에 이어서 바꾸면 한 번에 되돌린다. */
const MERGE = 1000;
const element = (id) => document.getElementById(id);
const list = families([...THEMES]);
const themes = parseThemes(await (await fetch("/dist/omgr.css")).text());
const preview = new Preview();
const probe = document.body.appendChild(h("div", { className: "probe" }));

let doc = blank();
let values = null;
let density = themeDensity(doc.family);
const past = [];
const future = [];
let last = { token: null, at: 0 };
const saved = { light: signature(doc, "light"), dark: signature(doc, "dark") };

function say(text, bad = false) {
  setText(element("message"), text);
  element("message").classList.toggle("bad", bad);
}

/** 계산식이나 다른 변수를 따르는 길이를 화면에서 잰다. */
function toPixels(text) {
  probe.style.width = "";
  probe.style.width = text;
  return Math.round(probe.getBoundingClientRect().width * 100) / 100;
}

const unsaved = () => SIDES.filter((side) => signature(doc, side) !== saved[side]);

// ── 자료 바꾸기 ───────────────────────────────────────────────

function update(next, { token = null, renew = true } = {}) {
  if (JSON.stringify(next) === JSON.stringify(doc)) return;
  const now = Date.now();
  if (!token || token !== last.token || now - last.at > MERGE) past.push(doc);
  last = { token, at: now };
  future.length = 0;
  show(next, renew);
}

function step(from, to) {
  if (from.length === 0) return;
  to.push(doc);
  last = { token: null, at: 0 };
  show(from.pop(), true);
}

const actions = {
  toPixels,
  commit: (sides, key, value, renew) => update(change(doc, sides, key, value), { token: renew ? null : `${sides}${key}`, renew }),
};

// ── 변수 목록 ─────────────────────────────────────────────────

const groups = CATALOG.map(({ title, fields }, index) => group(title, fields.map((spec) => new Field(spec, actions)), index < 2));
const others = group("그 밖의 변수", [], false);
groups.push(others);
element("groups").append(...groups.map((item) => item.element));

function group(title, fields, open) {
  const count = h("span", { className: "count" });
  const body = h("div", { className: "fields" }, ...fields.map((field) => field.element));
  const box = h("details", { ...(open && { open: "" }) }, h("summary", {}, h("span", { text: title }), count), body);
  return { element: box, body, count, fields, open };
}

/** 목록에 이름이 없는 변수도 잃지 않고 고칠 수 있게 한다. */
function addOthers() {
  const known = new Set([...groups.flatMap(({ fields }) => fields.map(({ spec }) => spec.key)), "--omgr-surface", "--omgr-row-height"]);
  for (const key of [...new Set([...Object.keys(values.light), ...Object.keys(values.dark)])].filter((name) => !known.has(name) || (name === "--omgr-row-height" && changedKeys(doc).includes(name) && !others.fields.some(({ spec }) => spec.key === name)))) {
    const text = values.light[key] ?? values.dark[key];
    const field = new Field({ key, label: key.replace("--omgr-", ""), kind: readColor(text) ? "color" : "shadow", free: true }, actions);
    others.fields.push(field);
    others.body.append(field.element);
  }
}

const allFields = () => groups.flatMap(({ fields }) => fields);

function filter() {
  const text = element("find").value.trim().toLowerCase();
  const only = element("only").checked;
  const active = text !== "" || only;
  let shown = 0;
  for (const item of groups) {
    let count = 0;
    for (const field of item.fields) {
      // 되돌린 줄이 손에서 바로 사라지지 않게, 고치고 있는 줄은 남긴다.
      const visible = field.matches(text) && (!only || field.changed || field.element.contains(document.activeElement));
      field.element.hidden = !visible;
      if (visible) count += 1;
    }
    item.element.hidden = count === 0;
    if (active && !item.filtered) item.open = item.element.open;
    if (active) item.element.open = true;
    else if (item.filtered) item.element.open = item.open;
    item.filtered = active;
    shown += count;
  }
  element("none").hidden = shown > 0;
}

function reveal(key, side) {
  element("find").value = "";
  element("only").checked = false;
  filter();
  const item = groups.find(({ fields }) => fields.some(({ spec }) => spec.key === key));
  item.element.open = true;
  item.fields.find(({ spec }) => spec.key === key).focus(side);
}

// ── 화면 맞추기 ───────────────────────────────────────────────

function showContrast(low, measured) {
  const box = element("contrast");
  const focused = document.activeElement?.closest?.("#contrast button")?.dataset.pair;
  const text = !measured ? "바탕이나 글자가 상위 화면을 따르므로 명암비를 재지 않습니다." : low.length === 0 ? "명암비가 모두 기준 이상입니다." : `명암비가 낮은 곳 ${low.length}개`;
  box.classList.toggle("bad", low.length > 0);
  setText(box.querySelector("p"), text);
  box.querySelector("ul").replaceChildren(...low.map(({ side, ink, back, ratio, least }) =>
    h("li", {}, h("button", { type: "button", "data-pair": `${side}${ink}${back}`, on: { click: () => reveal(ink, side) } },
      h("span", { text: `${SIDE_NAMES[side]}: ‘${LABELS[back]}’ 위의 ‘${LABELS[ink]}’` }), h("span", { text: `${ratioText(ratio)}, 기준 ${least}:1` })))));
  if (focused) box.querySelector(`[data-pair="${focused}"]`)?.focus();
}

function show(next, renew) {
  const moved = values === null || next.family !== doc.family;
  doc = next;
  const family = list.find(({ id }) => id === doc.family);
  values = Object.fromEntries(SIDES.map((side) => [side, { ...themes.read(family[side]), ...doc.edits[side] }]));
  preview.paint(Object.fromEntries(SIDES.map((side) => [side, toConfig(doc, side, list)])));
  for (const side of SIDES) {
    const [ground, ink] = ["--omgr-background", "--omgr-text"].map((key) => (colorOf(values[side], key, readColor)?.[3] ? expand(values[side][key], values[side]) : null));
    preview.setGround(side, ground, ground && ink);
  }
  if (moved) setDensity(themeDensity(doc.family));
  addOthers();

  const pairs = SIDES.flatMap((side) => measure(values[side], undefined, readColor).map((pair) => ({ ...pair, side })));
  const low = pairs.filter(({ ratio, least }) => ratio < least);
  showContrast(low, pairs.length > 0);
  const measuredValues = Object.fromEntries(SIDES.map((side) => [side, { ...values[side], "--omgr-row-height": `${DENSITIES[density]}px` }]));
  for (const field of allFields()) {
    const mine = low.filter(({ ink }) => ink === field.spec.key);
    field.sync(measuredValues, doc.edits, mine.map(({ side, back, ratio }) => `${SIDE_NAMES[side]}: ‘${LABELS[back]}’ 위에서 ${ratioText(ratio)}`).join(", "), renew);
  }
  for (const { count, fields } of groups) {
    const changed = fields.filter((field) => field.changed).length;
    count.textContent = changed > 0 ? `${changed}개 바꿈` : "";
  }
  filter();

  const total = changedKeys(doc).length;
  element("only-text").textContent = `바꾼 것만 (${total})`;
  element("reset").disabled = total === 0;
  element("undo").disabled = past.length === 0;
  element("redo").disabled = future.length === 0;
  if (document.activeElement !== element("name") || renew) element("name").value = stem(doc);
  element("name").removeAttribute("aria-invalid");
  element("family").value = doc.family;
  showUnsaved();
}

function showUnsaved() {
  const sides = unsaved();
  document.title = `${sides.length > 0 ? "● " : ""}${stem(doc)} - omgr 테마 편집`;
  say(sides.length > 0 ? `저장하지 않은 변경: ${sides.map((side) => SIDE_NAMES[side]).join(", ")}` : "");
}

function setDensity(name) {
  density = name;
  element("density").value = name;
  preview.setDensity(name);
}

// ── 열기와 내보내기 ───────────────────────────────────────────

async function openFiles(files) {
  try {
    const configs = await Promise.all([...files].map(async (file) => {
      let config;
      try {
        config = JSON.parse(await file.text());
      } catch {
        throw new Error(`‘${file.name}’은 JSON 파일이 아닙니다.`);
      }
      try {
        const { name, ...definition } = config;
        // 다른 테마를 잇는 파일의 까닭은 openConfigs가 알린다.
        registerTheme(name, list.some(({ light, dark }) => [light, dark].includes(definition.extends)) ? definition : { ...definition, extends: undefined });
      } catch (error) {
        throw new Error(`‘${file.name}’은 테마로 읽을 수 없습니다.${error.path ? ` 잘못된 곳: ${error.path}` : ""}`);
      }
      return config;
    }));
    if (configs.length === 0) return;
    const { doc: next, sides, joins } = openConfigs(doc, configs, list);
    const lost = unsaved().filter((side) => !joins || sides.includes(side));
    if (lost.length > 0 && !confirm(`저장하지 않은 ${lost.map((side) => SIDE_NAMES[side]).join(", ")}의 변경이 있습니다. 그대로 열까요?`)) return;
    update(next);
    for (const side of SIDES) if (!joins || sides.includes(side)) saved[side] = signature(doc, side);
    showUnsaved();
    const rest = SIDES.filter((side) => !sides.includes(side));
    say(`${sides.map((side) => `${doc.names[side]}(${SIDE_NAMES[side]})`).join(", ")}을 열었습니다.${rest.length > 0 && !joins ? ` ${SIDE_NAMES[rest[0]]}는 바탕 테마 그대로입니다.` : ""}`);
  } catch (error) {
    say(error.message, true);
  }
}

const exporter = new ExportDialog(element("files-dialog"), {
  read: () => ({ doc, themes, list, density }),
  saved: (side) => {
    saved[side] = signature(doc, side);
    showUnsaved();
  },
});

// ── 처음 ──────────────────────────────────────────────────────

element("family").append(...list.map(({ id }) => h("option", { value: id, text: FAMILIES[id] ? `${FAMILIES[id]} (${id})` : id })));
element("density").append(...Object.entries(DENSITIES).map(([name, height]) => h("option", { value: name, text: `${DENSITY_NAMES[name]} ${height}px` })));
show(doc, true);
// 미리보기의 표에는 보이려고 고쳐 둔 셀이 있다. 표보다 먼저 받아 표가 그것 때문에 닫기를 막지 않게 한다.
addEventListener("beforeunload", (event) => {
  event.stopImmediatePropagation();
  if (unsaved().length > 0) event.preventDefault();
});
await preview.open(element("panes"), density);

element("name").addEventListener("input", ({ target }) => {
  const name = target.value.trim();
  if (nameValid(name) && !THEMES.slice(0, THEMES.indexOf("system")).some((theme) => [name, `${name}-dark`].includes(theme))) return update(rename(doc, name), { token: "name", renew: false });
  target.setAttribute("aria-invalid", "true");
  return say("이름은 글자로 시작하고 글자, 숫자, -와 _만 씁니다. 기본 테마의 이름은 쓸 수 없습니다.", true);
});
element("name").addEventListener("change", ({ target }) => {
  target.value = stem(doc);
  target.removeAttribute("aria-invalid");
});
element("family").addEventListener("change", ({ target }) => update({ ...doc, family: target.value }));
element("density").addEventListener("change", ({ target }) => {
  setDensity(target.value);
  show(doc, false);
});
element("undo").addEventListener("click", () => step(past, future));
element("redo").addEventListener("click", () => step(future, past));
element("reset").addEventListener("click", () => {
  update({ ...doc, edits: { light: {}, dark: {} } });
  say("모두 되돌렸습니다. 실행 취소로 다시 살릴 수 있습니다.");
});
element("open").addEventListener("click", () => element("files").click());
element("files").addEventListener("change", async ({ target }) => {
  await openFiles(target.files);
  // 같은 파일을 다시 골라도 열리게 한다.
  target.value = "";
});
element("export").addEventListener("click", () => exporter.open());
for (const id of ["find", "only"]) element(id).addEventListener("input", filter);

document.addEventListener("keydown", (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || element("files-dialog").open) return;
  const key = event.key.toLowerCase();
  if (key === "s") {
    event.preventDefault();
    exporter.open();
  }
  // 미리보기의 표와 찾기 칸은 저마다의 실행 취소를 쓴다.
  if (key !== "z" && key !== "y") return;
  if (event.target.closest?.("#panes, #find")) return;
  event.preventDefault();
  if (key === "y" || event.shiftKey) step(future, past);
  else step(past, future);
});

const hasFiles = (event) => event.dataTransfer?.types.includes("Files");
document.addEventListener("dragover", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  document.body.classList.add("dropping");
});
document.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) document.body.classList.remove("dropping");
});
document.addEventListener("drop", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  document.body.classList.remove("dropping");
  openFiles(event.dataTransfer.files);
});
document.body.dataset.ready = "";
