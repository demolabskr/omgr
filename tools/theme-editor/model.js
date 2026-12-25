// 테마 편집의 자료. 화면이 없어도 시험할 수 있게 DOM을 쓰지 않는다.

export const SIDES = ["light", "dark"];
/** 밀도와 `height` 옵션이 정하는 값이라 테마에 넣어도 표가 쓰지 않는다. */
const RESERVED = ["--omgr-row-height", "--omgr-height"];

/** 테마 이름을 밝고 어두운 짝으로 묶는다. 짝이 없는 테마는 양쪽이 같다. */
export function families(themes) {
  return themes.filter((name) => !name.endsWith("-dark") && !["system", "inherit"].includes(name)).map((name) => {
    const dark = name === "omgr-light" ? "omgr-dark" : `${name}-dark`;
    return { id: name, light: name, dark: themes.includes(dark) ? dark : name };
  });
}

const declarations = (body) => body.split(";").map((line) => line.trim()).filter((line) => line.startsWith("--")).map((line) => {
  const at = line.indexOf(":");
  return [line.slice(0, at).trim(), line.slice(at + 1).trim().replace(/\s+/g, " ")];
});

/** omgr.css에서 테마마다의 변수와, 변수로 나타낼 수 없는 규칙을 읽는다. 값을 여기에 따로 적어 두면 어긋난다. */
export function parseThemes(css) {
  const blocks = [];
  const rules = [];
  for (const [, head, rest, body] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/:where\(((?:[^()]|\([^()]*\))*)\)([^{}]*)\{([^{}]*)\}/g)) {
    const matches = head.split(",").map((part) => part.trim().match(/^\.omgr-root(?:\[data-omgr-theme(\$?)="([\w-]+)"\])?$/));
    if (matches.some((match) => !match)) continue;
    const named = matches.every(([, , name]) => name);
    const fits = (theme) => matches.some(([, ends, name]) => !name || (ends ? theme.endsWith(name) : theme === name));
    if (rest.trim() === "") blocks.push({ fits, values: declarations(body) });
    else if (named) rules.push({ fits, rest: rest.trim(), body: body.trim().replace(/\s+/g, " ") });
  }
  const read = (name) => ({
    ...Object.fromEntries(blocks.filter(({ fits }) => fits(name)).flatMap(({ values }) => values)),
    "--omgr-surface": name === "unstyled" ? "Canvas" : "var(--omgr-background)",
  });
  return { read, rules: (name) => rules.filter(({ fits }) => fits(name)) };
}

/** `var()`를 모두 풀어 쓴다. 돌고 돌거나 없는 변수면 null이다. */
export function expand(text, values, seen = []) {
  const at = text?.indexOf("var(") ?? -1;
  if (at < 0) return text ?? null;
  let depth = 0;
  let end = at + 3;
  do {
    if (text[end] === "(") depth += 1;
    if (text[end] === ")") depth -= 1;
    end += 1;
  } while (depth > 0 && end < text.length);
  const [name, ...rest] = text.slice(at + 4, end - 1).split(",");
  const key = name.trim();
  const inner = (seen.includes(key) ? null : expand(values[key], values, [...seen, key])) ?? (rest.length > 0 ? expand(rest.join(",").trim(), values, seen) : null);
  return inner === null ? null : expand(text.slice(0, at) + inner + text.slice(end), values, seen);
}

// ── 명암비 ────────────────────────────────────────────────────

/** `#rgb`와 `rgb()`를 [r, g, b, a]로 읽는다. 그 밖의 표기는 null이다. */
export function parseColor(text) {
  if (text === "transparent") return [0, 0, 0, 0];
  const hex = text.match(/^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i)?.[1];
  if (hex) {
    const full = hex.length < 6 ? [...hex].map((digit) => digit + digit).join("") : hex;
    const [r, g, b, a = 255] = full.match(/../g).map((part) => parseInt(part, 16));
    return [r, g, b, a / 255];
  }
  const parts = text.match(/^rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d*\.?\d+)(%?))?\s*\)$/i);
  if (!parts) return null;
  const alpha = parts[4] === undefined ? 1 : Number(parts[4]) / (parts[5] ? 100 : 1);
  return [...parts.slice(1, 4).map(Number), Math.min(1, alpha)];
}

/** 비치는 색을 아래 색 위에 얹는다. */
export const over = ([r, g, b, a], under) => [...[r, g, b].map((part, at) => part * a + under[at] * (1 - a)), 1];

function luminance(color) {
  const [r, g, b] = color.map((part) => part / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.2의 명암비 */
export function contrast(first, second) {
  const [dark, light] = [luminance(first), luminance(second)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

const TEXT = 4.5;
const SHAPE = 3;
const TONES = ["neutral", "info", "success", "warning", "danger"];
/** [글자나 모양, 그 뒤의 색, 기준]. 행 사이의 선은 없어도 읽을 수 있는 장식이라 보지 않는다. */
export const CHECKS = [
  ...["background", "head", "stripe", "hover", "selected", "cell-selected", "notice", "mark", "control"].map((back) => [back === "head" ? "head-text" : "text", back, TEXT]),
  ...["muted", "accent", "warning", "danger", "state-text"].map((ink) => [ink, "background", TEXT]),
  ["accent-text", "accent", TEXT],
  ...TONES.map((tone) => [`tone-${tone}-text`, `tone-${tone}-bg`, TEXT]),
  ["control-border", "background", SHAPE],
  ["sort-icon", "head", SHAPE],
  ...["icon", "pin-icon", "loading"].map((ink) => [ink, "background", SHAPE]),
].map(([ink, back, least]) => ({ ink: `--omgr-${ink}`, back: `--omgr-${back}`, least }));

/** 변수의 색을 [r, g, b, a]로 푼다. 상위 화면을 따르거나 색이 아니면 null이다. `read`는 색 글자를 바꾼다. */
export function colorOf(values, key, read = parseColor) {
  const text = expand(values[key], values);
  if (!text) return null;
  if (!/^(inherit|currentcolor)$/i.test(text)) return read(text);
  // 머리글의 정렬 표시는 머리글의 글자색을, 나머지는 표의 글자색을 물려받는다.
  return key === "--omgr-text" ? null : colorOf(values, key === "--omgr-sort-icon" ? "--omgr-head-text" : "--omgr-text", read);
}

/** 명암비를 잰다. 바탕이나 글자의 색을 알 수 없는 짝은 뺀다. */
export function measure(values, checks = CHECKS, read = parseColor) {
  const color = (key) => colorOf(values, key, read);
  const ground = color("--omgr-background");
  if (!ground || ground[3] === 0) return [];
  const solid = over(ground, [255, 255, 255]);
  return checks.flatMap((check) => {
    const [ink, back] = [color(check.ink), color(check.back)];
    if (!ink || !back) return [];
    const under = over(back, solid);
    return [{ ...check, ratio: contrast(over(ink, under), under) }];
  });
}

/** 4.496을 4.5로 올려 보이면 기준을 넘은 것처럼 읽힌다. */
export const ratioText = (ratio) => `${(Math.floor(ratio * 100) / 100).toFixed(2)}:1`;

// ── 편집 중인 테마 ────────────────────────────────────────────

export const blank = (family = "omgr-light", name = "my-theme") => ({ family, names: { light: name, dark: `${name}-dark` }, edits: { light: {}, dark: {} } });

/** 라이트와 다크가 함께 쓰는 이름. CSS 클래스와 파일의 이름이 된다. */
export const stem = ({ names }) => names.light.replace(/-light$/, "");
export const rename = (doc, name) => ({ ...doc, names: { light: name, dark: `${name}-dark` } });
export const nameValid = (name) => /^[\p{L}_][\p{L}\p{N}_-]*$/u.test(name);
/** 클래스와 파일 이름에 쓸 수 없는 글자를 바꾼다. */
export const safeName = (name) => name.replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^(?=[^\p{L}_])/u, "_");

/** `value`가 null이면 바탕 테마의 값으로 돌아간다. */
export function change(doc, sides, key, value) {
  const edits = { ...doc.edits };
  for (const side of sides) {
    const { [key]: _, ...rest } = edits[side];
    edits[side] = value === null ? rest : key in edits[side] ? { ...edits[side], [key]: value } : { ...rest, [key]: value };
  }
  return { ...doc, edits };
}

export const changedKeys = ({ edits }) => [...new Set(SIDES.flatMap((side) => Object.keys(edits[side])))];

/** `registerTheme`과 `loadTheme`이 받는 형식 */
export function toConfig(doc, side, list) {
  const family = list.find(({ id }) => id === doc.family);
  return { name: doc.names[side], extends: family[side], mode: side, variables: { ...doc.edits[side] } };
}

/** 저장할 것이 생겼는지 견줄 글자. 바꾼 변수가 없으면 이름이나 바탕만으로는 저장할 것이 없다고 본다. */
export function signature(doc, side) {
  const entries = Object.entries(doc.edits[side]);
  return entries.length === 0 ? "" : JSON.stringify([doc.names[side], doc.family, entries.sort(([a], [b]) => (a < b ? -1 : 1))]);
}

/** 여러 파일을 읽은 자료로 편집할 테마를 만든다. 지금 편집하는 테마의 짝이면 그쪽만 바꾼다. */
export function openConfigs(doc, configs, list) {
  const parts = configs.map((config) => {
    const { name, extends: parent = config.mode === "dark" ? "omgr-dark" : "omgr-light", mode, variables = {} } = config;
    const family = list.find(({ light, dark }) => light === parent || dark === parent);
    if (!family) throw new Error(`‘${name}’의 바탕 테마 ‘${parent}’는 기본 테마가 아니어서 열 수 없습니다.`);
    const side = mode ?? (family.dark === parent && family.light !== parent ? "dark" : "light");
    return { name, side, family: family.id, variables: { ...variables } };
  });
  if (new Set(parts.map(({ side }) => side)).size !== parts.length) throw new Error("라이트와 다크를 하나씩만 열 수 있습니다.");
  if (new Set(parts.map(({ family }) => family)).size > 1) throw new Error("두 파일의 바탕 테마가 달라 한 테마로 열 수 없습니다.");
  const [{ family, name, side }] = parts;
  const base = name.replace(new RegExp(`-${side}$`), "");
  const joins = parts.length === 1 && doc.family === family && stem(doc) === base;
  const next = joins ? { ...doc, names: { ...doc.names }, edits: { ...doc.edits } } : blank(family, base);
  if (!joins && side === "dark" && base === name) next.names.light = `${name}-light`;
  for (const part of parts) {
    next.names[part.side] = part.name;
    next.edits[part.side] = part.variables;
  }
  return { doc: next, sides: parts.map((part) => part.side), joins };
}

/** 표에 클래스 하나를 붙이면 되는 CSS. 표의 테마가 어두우면 다크 값을 쓴다. 기본 테마와 같은 값은 넣지 않는다. */
export function toCss(doc, themes, list, density) {
  const name = safeName(stem(doc));
  const family = list.find(({ id }) => id === doc.family);
  const [light, dark] = SIDES.map((side) => {
    const values = { ...themes.read(family[side]), ...doc.edits[side] };
    for (const key of RESERVED) delete values[key];
    return values;
  });
  const [plain, night] = ["omgr-light", "omgr-dark"].map(themes.read);
  const day = Object.entries(light).filter(([key, value]) => value !== plain[key]);
  const given = { ...night, ...Object.fromEntries(day) };
  const evening = [...new Set([...Object.keys(dark), ...day.map(([key]) => key)])]
    .map((key) => [key, dark[key] ?? "initial"])
    .filter(([key, value]) => value !== given[key]);
  const block = (selector, entries) => (entries.length === 0 ? [] : [`${selector} {\n${entries.map(([key, value]) => `  ${key}: ${value};\n`).join("")}}`]);
  return `${[
    `/* omgr.css 다음에 불러오고 표에 클래스를 붙인다.\n   <omgr-grid class="${name}" theme="system"${density === "standard" ? "" : ` density="${density}"`}>\n   theme이 omgr-light면 라이트, omgr-dark면 다크, system이면 기기 설정을 따른다. */`,
    ...block(`.omgr-root.${name}`, day),
    ...block(`.omgr-root.${name}[data-omgr-theme$="-dark"]`, evening),
    ...themes.rules(family.light).map(({ rest, body }) => `:where(.omgr-root.${name}) ${rest} {\n  ${body}\n}`),
  ].join("\n\n")}\n`;
}
