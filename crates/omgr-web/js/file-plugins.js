// 플러그인이 더한 파일 형식. 화면에서 쓰고 읽으며, 읽은 표는 기본 형식과 같은 확인과 검증을 거친다.

import { cellText } from "./cell-kinds.js";
import { OmgrError } from "./core.js";

/** 이름이 `플러그인/형식`이면 플러그인이 더한 형식이다. */
export const isAdded = (format) => typeof format === "string" && format.includes("/");

/** 플러그인의 함수가 실패하면 까닭 대신 정한 코드로 알린다. 오류의 글에 셀 값이 있을 수 있다. */
async function guarded(run, code) {
  try {
    return await run();
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new OmgrError(code);
  }
}

/** 표를 파일로 만든다. `write`는 `{ title, columns, rows, header, signal }`을 받아 글자나 바이트를 돌려준다. */
export async function writeAdded(view, format, { rows, keys, values, header, signal }) {
  const { cellContext, options } = view;
  const added = options.addedFiles.find(({ key }) => key === format);
  if (!added?.write) throw new OmgrError("EXPORT_DENIED");
  const table = rows.map((row) => keys.map((key) => {
    const column = view.columnOf(row[options.rowKey], key, row);
    if (values === "display") return cellText(column, row[key], row, cellContext);
    return column.blank ? null : row[key] ?? null;
  }));
  const columns = keys.map((key) => view.columnsByKey.get(key)).map(({ key, title, type }) => ({ key, title, type }));
  const made = await guarded(() => added.write({ title: options.label, columns, rows: table, header, signal }), "EXPORT_GENERATION_FAILED");
  if (signal.aborted) throw new DOMException("cancelled", "AbortError");
  if (![typeof made === "string", made instanceof Uint8Array, made instanceof ArrayBuffer, made instanceof Blob].includes(true)) throw new OmgrError("EXPORT_GENERATION_FAILED");
  return { bytes: made, extension: added.extension, type: added.type };
}

/** 파일의 확장자를 읽는 플러그인. 없으면 undefined다. */
export function readerOf(options, formats, name) {
  const extension = /\.([^.]+)$/.exec(name ?? "")?.[1].toLowerCase();
  return options.addedFiles.find((added) => added.read && added.extension === extension && formats.includes(added.key));
}

/** 플러그인이 읽은 `{ headers, rows }`를 엔진이 읽을 JSON으로 바꾼다. */
export async function readAdded(added, file, signal) {
  const table = await guarded(() => added.read(file, { signal }), "FILE_DAMAGED");
  if (signal.aborted) throw new DOMException("cancelled", "AbortError");
  const { headers, rows } = table ?? {};
  // 제목보다 긴 줄은 어느 열의 값인지 알 수 없다. 버리지 않고 알린다.
  const good = Array.isArray(headers) && headers.length > 0 && headers.every((title) => typeof title === "string") && new Set(headers).size === headers.length && Array.isArray(rows) && rows.every((row) => Array.isArray(row) && row.length <= headers.length);
  if (!good) throw new OmgrError("FILE_DAMAGED");
  return guarded(() => new TextEncoder().encode(JSON.stringify(rows.map((row) => Object.fromEntries(headers.map((title, at) => [title, row[at] ?? null]))))).buffer, "FILE_DAMAGED");
}
