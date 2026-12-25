// 미니 차트. 좌표 계산(sparkGeometry)은 DOM을 쓰지 않고 sparkSvg가 SVG로 옮긴다.

export const SPARK_KINDS = ["line", "bars", "area", "winloss"];

const WIDTH = 80;
const HEIGHT = 24;
/** 선과 점이 가장자리에서 잘리지 않게 두는 여백 */
const PAD = 2;

/** 배열이 아니면 빈 배열, 유한한 수가 아닌 자리는 null이다. */
export function sparkValues(value) {
  if (!Array.isArray(value)) return [];
  return Array.from(value, (item) => (Number.isFinite(item) ? item : null));
}

const round = (number) => Math.round(number * 100) / 100;

/** 그릴 값이 없으면 null이다. 막대와 영역은 0을 기준으로 삼고 선은 자료의 범위를 쓴다. */
export function sparkGeometry(kind, value, { min = null, max = null } = {}) {
  const values = sparkValues(value);
  const known = values.filter((item) => item !== null);
  if (known.length === 0) return null;
  const size = { width: WIDTH, height: HEIGHT };
  const slot = WIDTH / values.length;
  const barWidth = round(Math.max(slot - (slot > 3 ? 1 : 0), 0.5));
  const barX = (index) => round(index * slot);

  if (kind === "winloss") {
    const middle = HEIGHT / 2;
    const bars = values.flatMap((item, index) => {
      if (item === null) return [];
      const sign = Math.sign(item);
      const y = sign > 0 ? PAD : sign < 0 ? middle : middle - 1;
      return [{ x: barX(index), y, width: barWidth, height: sign === 0 ? 2 : middle - PAD, sign }];
    });
    return { ...size, bars };
  }

  const zero = kind === "line" ? [] : [0];
  const low = min ?? [...known, ...zero].reduce((a, b) => Math.min(a, b));
  const high = Math.max(max ?? [...known, ...zero].reduce((a, b) => Math.max(a, b)), low);
  const clamp = (item) => Math.min(Math.max(item, low), high);
  // 범위가 없으면(모두 같은 값) 가운데에 놓는다.
  const yOf = (item) => round(high === low ? HEIGHT / 2 : PAD + ((high - clamp(item)) / (high - low)) * (HEIGHT - PAD * 2));
  const base = yOf(0);

  if (kind === "bars") {
    const bars = values.flatMap((item, index) => {
      if (item === null) return [];
      const y = yOf(item);
      // 0도 빈 자리와 구분되도록 1px은 그린다.
      const height = Math.max(round(Math.abs(y - base)), 1);
      const top = Math.min(y, base, HEIGHT - height);
      return [{ x: barX(index), y: round(top), width: barWidth, height, sign: Math.sign(item) }];
    });
    return { ...size, bars };
  }

  const xOf = (index) => round(values.length === 1 ? WIDTH / 2 : PAD + (index * (WIDTH - PAD * 2)) / (values.length - 1));
  const segments = [];
  let open = null;
  values.forEach((item, index) => {
    if (item === null) {
      open = null;
      return;
    }
    if (!open) segments.push(open = []);
    open.push([xOf(index), yOf(item)]);
  });
  return {
    ...size,
    base,
    lines: segments.filter((points) => points.length > 1),
    dots: segments.filter((points) => points.length === 1).map(([point]) => point),
  };
}

function shape(tag, attributes) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

const SIGNS = { "1": "positive", "0": "zero", "-1": "negative" };

export function sparkSvg(kind, value, range) {
  const geometry = sparkGeometry(kind, value, range);
  if (!geometry) return null;
  const { width, height, bars = [], lines = [], dots = [], base } = geometry;
  const svg = shape("svg", {
    class: "omgr-spark", "data-kind": kind, width, height, viewBox: `0 0 ${width} ${height}`,
    "aria-hidden": "true", focusable: "false",
  });
  for (const { sign, ...box } of bars) svg.append(shape("rect", { ...box, class: `omgr-spark-bar omgr-spark-${SIGNS[sign]}` }));
  for (const points of lines) {
    if (kind === "area") {
      const closed = [[points[0][0], base], ...points, [points.at(-1)[0], base]];
      svg.append(shape("polygon", { points: closed.join(" "), class: "omgr-spark-area" }));
    }
    svg.append(shape("polyline", { points: points.join(" "), class: "omgr-spark-line" }));
  }
  for (const [cx, cy] of dots) svg.append(shape("circle", { cx, cy, r: 1.5, class: "omgr-spark-dot" }));
  return svg;
}
