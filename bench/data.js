// 측정 설정과 가상 자료. 같은 설정과 시드면 같은 자료가 나온다. DOM과 Node에 기대지 않는다.

export const TYPES = ["text", "number", "date", "select"];
const PATTERN = ["text", "number", "date", "select", "text", "number"];
export const LOCAL_ROWS = [100_000, 1_000_000, 10_000_000];
export const SERVER_ROWS = [10_000_000];

export const DEFAULTS = Object.freeze({
  mode: "local",
  paging: "all",
  rows: null,
  types: PATTERN,
  textLength: 12,
  blankRatio: 0.05,
  seed: 1,
  viewport: Object.freeze({ width: 1280, height: 900 }),
  height: 600,
  rowSizing: "auto",
  pinned: 1,
  pageSize: null,
  repeat: 5,
  timeoutMs: 120_000,
});

function fail(name) {
  throw new Error(`설정이 잘못됐습니다: ${name}`);
}

const whole = (value, name, min = 1) => (Number.isSafeInteger(value) && value >= min ? value : fail(name));

/** 일부만 준 설정을 채우고 검사한다. */
export function makeConfig(given = {}) {
  const config = { ...DEFAULTS, ...given };
  if (!["local", "server"].includes(config.mode)) fail("mode");
  if (!["pages", "all"].includes(config.paging)) fail("paging");
  if (!["auto", "fixed"].includes(config.rowSizing)) fail("rowSizing");
  const columns = whole(given.columns ?? config.types.length, "columns");
  if (!config.types.length || !config.types.every((type) => TYPES.includes(type))) fail("types");
  config.types = Array.from({ length: columns }, (_, index) => config.types[index % config.types.length]);
  config.columns = columns;
  config.rows = [...(config.rows ?? (config.mode === "server" ? SERVER_ROWS : LOCAL_ROWS))];
  if (!config.rows.length) fail("rows");
  config.rows.forEach((rows) => whole(rows, "rows"));
  whole(config.textLength, "textLength");
  if (!(config.blankRatio >= 0 && config.blankRatio <= 1)) fail("blankRatio");
  whole(config.seed, "seed", 0);
  whole(config.pinned, "pinned", 0);
  whole(config.height, "height", 100);
  whole(config.repeat, "repeat");
  whole(config.timeoutMs, "timeout");
  whole(config.viewport?.width, "viewport");
  whole(config.viewport?.height, "viewport");
  config.pageSize = whole(config.pageSize ?? (config.paging === "all" ? 100 : 30), "pageSize");
  return config;
}

const FLAGS = {
  "--mode": ["mode", String],
  "--paging": ["paging", String],
  "--rows": ["rows", (text) => text.split(",").map(Number)],
  "--columns": ["columns", Number],
  "--types": ["types", (text) => text.split(",")],
  "--text-length": ["textLength", Number],
  "--blank-ratio": ["blankRatio", Number],
  "--seed": ["seed", Number],
  "--viewport": ["viewport", (text) => {
    const [width, height] = text.split("x").map(Number);
    return { width, height };
  }],
  "--height": ["height", Number],
  "--row-sizing": ["rowSizing", String],
  "--pinned": ["pinned", Number],
  "--page-size": ["pageSize", Number],
  "--repeat": ["repeat", Number],
  "--timeout": ["timeoutMs", (text) => Number(text) * 1000],
};

/** 명령줄의 `--이름 값`을 설정으로 바꾼다. 모르는 인자는 오류다. */
export function parseArgs(args) {
  const given = {};
  for (let index = 0; index < args.length; index += 2) {
    const flag = FLAGS[args[index]];
    if (!flag || args[index + 1] === undefined) fail(args[index]);
    given[flag[0]] = flag[1](args[index + 1]);
  }
  return makeConfig(given);
}

/** 0 이상 1 미만의 값. 순번으로 바로 구해 어느 행이든 따로 만들 수 있다. */
export function random(seed, row, column, salt = 0) {
  let hash = Math.imul(seed + 0x9e3779b9, 0x85ebca6b) ^ Math.imul(row + 1, 0xc2b2ae35);
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d) ^ Math.imul(column * 31 + salt + 1, 0x297a2d39);
  hash = Math.imul(hash ^ (hash >>> 13), 0x3c6ef35f);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
}

const HEADS = [..."가나다라마바사아자차카타파하고노"];
const TAILS = [..."람솔별산강들빛숲길원담율온결새봄"];
const WORDS = HEADS.flatMap((head) => TAILS.map((tail) => head + tail));
/** 검색에 쓰는 낱말. 글 열 두 개, 길이 12면 행의 5% 안팎에 있다. */
export const SEARCH_TERM = WORDS[37];
const CHOICES = Array.from({ length: 8 }, (_, index) => ({ value: `s${index}`, label: `구분 ${index + 1}` }));
const DAY = 86_400_000;
const START = Date.UTC(2020, 0, 1);

function text(config, row, column) {
  const words = [];
  for (let length = 0; length < config.textLength; length += 2) {
    words.push(WORDS[Math.floor(random(config.seed, row, column, length + 1) * WORDS.length)]);
  }
  return words.join("").slice(0, config.textLength);
}

function cell(config, type, row, column) {
  if (random(config.seed, row, column) < config.blankRatio) return null;
  if (type === "text") return text(config, row, column);
  const value = random(config.seed, row, column, 1);
  if (type === "number") return Math.floor(value * 1_000_000);
  if (type === "date") return new Date(START + Math.floor(value * 2000) * DAY).toISOString().slice(0, 10);
  return CHOICES[Math.floor(value * CHOICES.length)].value;
}

export const rowKey = (index) => `R${String(index + 1).padStart(8, "0")}`;

export function makeRow(config, index) {
  const row = { key: rowKey(index) };
  config.types.forEach((type, column) => {
    row[`c${column}`] = cell(config, type, index, column);
  });
  return row;
}

export const makeRows = (config, count) => Array.from({ length: count }, (_, index) => makeRow(config, index));

export function makeColumns(config) {
  return config.types.map((type, index) => ({
    key: `c${index}`,
    title: `${{ text: "글", number: "숫자", date: "날짜", select: "선택" }[type]} ${index + 1}`,
    type,
    width: type === "text" ? 200 : 130,
    ...(type === "select" ? { options: CHOICES } : {}),
    ...(index < config.pinned ? { pin: "left" } : {}),
  }));
}

/** 다중 정렬의 조건. 선택 열, 숫자 열 순서이고 없으면 앞의 두 열이다. */
export function sortPlan(config) {
  const first = (type) => config.types.indexOf(type);
  const picked = [...new Set([first("select"), first("number"), 0, 1])].filter((index) => index >= 0 && index < config.types.length);
  return picked.slice(0, 2).map((index, order) => ({ key: `c${index}`, direction: order === 0 ? "asc" : "desc" }));
}

/**
 * 전체 `total`건을 가진 척하는 `loadPage`. 요청한 구간의 행만 순번으로 만든다.
 * 검색은 5%만 남은 것처럼 건수를 줄이고 정렬은 순서를 뒤집는다. 서버의 계산 시간은 재지 않는다.
 */
export function fakeServer(config, total) {
  const stats = { serverRows: total, receivedRows: 0, requests: 0 };
  const loadPage = async ({ page, pageSize, search, sort }) => {
    const found = search ? Math.ceil(total / 20) : total;
    const from = (page - 1) * pageSize;
    const count = Math.max(0, Math.min(pageSize, found - from));
    const rows = Array.from({ length: count }, (_, at) => makeRow(config, sort.length ? found - 1 - from - at : from + at));
    stats.requests += 1;
    stats.receivedRows += count;
    return { rows, total: found, page, pageSize, resultId: `${search}|${JSON.stringify(sort)}` };
  };
  return { loadPage, stats };
}
