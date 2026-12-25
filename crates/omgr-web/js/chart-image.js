// 차트의 제목, 범례와 그림을 SVG 하나로 합치고 PNG로 바꾼다. 화면의 HTML은 쓰지 않아 어디서 열어도 같다.

import { OmgrError } from "./core.js";

const PAD = 16;
const SWATCH = 10;
/** 그림에서 차트의 양옆에 두는 여백의 합 */
export const COMPOSED = PAD * 2;

const escape = (text) => String(text).replace(/[&<>"']/g, (letter) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[letter])
  // XML에 쓸 수 없는 글자가 하나라도 있으면 파일이 열리지 않는다.
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");

/** 글자의 폭을 재서 줄을 나눈다. */
function measurer(look) {
  const canvas = document.createElement("canvas").getContext("2d");
  return (text, size, weight = 400) => {
    canvas.font = `${weight} ${size}px ${look.font}`;
    return canvas.measureText(text).width;
  };
}

function wrap(text, most, wide) {
  const lines = [""];
  for (const part of text.split(/(?<=\s)/)) {
    const next = lines.at(-1) + part;
    if (wide(next.trimEnd()) <= most) lines[lines.length - 1] = next;
    else if (wide(part.trimEnd()) <= most) lines.push(part);
    else for (const letter of part) {
      if (wide(lines.at(-1) + letter) <= most) lines[lines.length - 1] += letter;
      else lines.push(letter);
    }
  }
  return lines.map((line) => line.trimEnd()).filter((line) => line !== "");
}

/** `draw(width, height)`는 차트만 그린 SVG 글자를 돌려준다. */
export function composeSvg({ title, subtitle, legend, note, look, width, height, draw }) {
  const wide = measurer(look);
  const inner = width - PAD * 2;
  const parts = [];
  let top = PAD;
  const write = (text, size, color, weight = 400) => {
    for (const line of wrap(text, inner, (value) => wide(value, size, weight))) {
      top += size * 1.4;
      parts.push(`<text x="${PAD}" y="${(top - size * 0.3).toFixed(1)}" font-size="${size}" font-weight="${weight}" fill="${color}">${escape(line)}</text>`);
    }
  };
  if (title) write(title, Math.round(look.size * 1.25), look.text, 600);
  if (subtitle) write(subtitle, look.size, look.muted);
  if (legend.length > 0) {
    top += 8;
    let x = PAD;
    let line = top;
    for (const { text, color, line: thin = false, dashed = false } of legend) {
      const [shown = ""] = wrap(text, inner - SWATCH - 6, (value) => wide(value, look.size));
      const span = SWATCH + 6 + wide(shown, look.size) + 16;
      if (x > PAD && x + span > width - PAD) {
        x = PAD;
        line += look.size * 1.6;
      }
      const mark = thin ? `<path d="M${x.toFixed(1)} ${(line + look.size * 0.65).toFixed(1)}h${SWATCH}" stroke="${color}" stroke-width="2"${dashed ? ' stroke-dasharray="3 3"' : ""}/>` : `<rect x="${x.toFixed(1)}" y="${(line + look.size * 0.25).toFixed(1)}" width="${SWATCH}" height="${SWATCH}" rx="2" fill="${color}"/>`;
      parts.push(`${mark}<text x="${(x + SWATCH + 6).toFixed(1)}" y="${(line + look.size).toFixed(1)}" font-size="${look.size}" fill="${look.text}">${escape(shown)}</text>`);
      x += span;
    }
    top = line + look.size * 1.6;
  }
  top += 8;
  const plot = draw(inner, height).replace(/^[\s\S]*?<svg /, `<svg x="${PAD}" y="${top.toFixed(1)}" `);
  parts.push(plot);
  top += height;
  if (note) write(note, Math.round(look.size * 0.9), look.muted);
  const tall = Math.ceil(top + PAD);
  return { width, height: tall, text: `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${tall}" viewBox="0 0 ${width} ${tall}" font-family="${escape(look.font)}"><title>${escape(title ?? "")}</title><rect width="100%" height="100%" fill="${look.background}"/>${parts.join("")}</svg>` };
}

/** PNG나 JPEG로 바꾼다. 앱의 보안 정책이 `blob:` 그림을 막으면 만들 수 없다. */
export async function toBitmap({ text, width, height }, type, scale = 2) {
  const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width * scale;
    canvas.height = height * scale;
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((done) => canvas.toBlob(done, type, 0.92));
    if (!blob) throw new Error(type);
    return blob;
  } catch (error) {
    throw new OmgrError("CHART_IMAGE_FAILED", null, { cause: error });
  } finally {
    URL.revokeObjectURL(url);
  }
}
