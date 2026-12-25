// omgr 공개 진입점.

import init, * as wasm from "./wasm/omgr_web.js";
import { codeOf, engineCode, OmgrError } from "./core.js";
import { readConfig, readMarkup } from "./declare.js";
import { configure, OmgrGridElement } from "./element.js";
import { JobCenter } from "./job-center.js";
import { hasLocale, messagesOf, registerLocale } from "./messages.js";
import { ruleText } from "./mask.js";
import { linkGrids, transferRows } from "./link.js";
import { readMask } from "./options-access.js";
import { openPivot, openPivotDetail } from "./pivot.js";
import { definePlugin } from "./plugins.js";
import { printGrids } from "./print-layer.js";
import { register } from "./registry.js";
import { renderWith } from "./render-with.js";
import { fromJson, fromRest } from "./sources.js";
import { followEvents, followSocket, followStream } from "./stream.js";
import { fromGraphql, fromIndexedDb, fromMemory } from "./suppliers.js";
import { createSplit } from "./split.js";
import { loadTheme, registerTheme } from "./themes.js";
import { hold, setLoadingStyle, showLoading } from "./veil.js";

let loading = null;

/** 한 번만 읽는다. 실패하면 다음 호출에서 다시 시도한다. */
function loadCore() {
  loading ??= init().then(() => wasm).catch((error) => {
    loading = null;
    throw new OmgrError(engineCode(error), null, { cause: error });
  });
  return loading;
}

const waitText = (locale) => messagesOf(hasLocale(locale) ? locale : "ko")["status.loading"];

/** 엔진을 내려받는 동안 표가 놓일 자리를 비워 보이지 않는다. */
async function during(container, options, run) {
  const release = hold(container, waitText(options?.locale), options?.loading);
  try {
    return await run();
  } finally {
    release();
  }
}

/** 다 만들기 전에 신호가 끊기면 기다리지 않고 끝낸다. 나중에 만들어진 표는 붙이지 않고 치운다. */
async function unlessAborted(signal, ready, drop) {
  if (!signal) return ready;
  let stop;
  const aborted = new Promise((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    await Promise.race([ready, aborted]);
    signal.throwIfAborted();
  } catch (error) {
    if (signal.aborted) ready.then(drop, () => {});
    throw error;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** `signal`은 표를 붙이기 전까지만 본다. 붙인 뒤에는 `destroy()`로 없앤다. */
export async function createGrid(container, options, { signal = null } = {}) {
  if (!(container instanceof Element)) throw new OmgrError("OPTION_INVALID", "container");
  if (signal !== null && typeof signal?.throwIfAborted !== "function") throw new OmgrError("OPTION_INVALID", "signal");
  signal?.throwIfAborted();
  const element = new OmgrGridElement();
  await during(container, options, () => unlessAborted(signal, configure(element, options, loadCore), () => element.destroy()));
  container.append(element);
  return element;
}

const kit = { load: loadCore, createGrid: (container, options) => createGrid(container, options) };

/** 전체 작업 내역. 표가 없는 화면에도 놓을 수 있다. */
export async function createJobCenter(container, options) {
  if (!(container instanceof Element)) throw new OmgrError("OPTION_INVALID", "container");
  const center = await during(container, options, async () => new JobCenter(container, options, await loadCore()));
  // 처음 받는 동안 비어 보이지 않게 화면을 먼저 놓고 받는다.
  center.refresh();
  return { element: center.element, refresh: () => center.refresh(), destroy: () => center.destroy() };
}

/** 피벗 테이블. 결과는 안쪽의 표로 보인다. */
export async function createPivot(container, options) {
  if (!(container instanceof Element)) throw new OmgrError("OPTION_INVALID", "container");
  return openPivot(container, options, kit);
}

/** 피벗의 한 자리에 든 원본. 상세를 별도 화면으로 열 때 그 화면에서 부른다. `asked`는 `{ state, spot }`이다. */
export async function createPivotDetail(container, options, asked) {
  if (!(container instanceof Element)) throw new OmgrError("OPTION_INVALID", "container");
  if (typeof asked?.state !== "object" || typeof asked?.spot !== "object") throw new OmgrError("OPTION_INVALID", "spot");
  return openPivotDetail(container, options, asked, kit);
}

function findContainer(container) {
  return typeof container === "string" ? document.querySelector(container) : container;
}

/** `createGrid`를 생성자로 쓴다. 만든 표는 `ready`로 받는다. */
export class OmgrGrid {
  constructor({ container, ...options } = {}) {
    this.ready = createGrid(findContainer(container), options);
  }

  static async fromConfig(url, { container, ...overrides } = {}) {
    return createGrid(findContainer(container), { ...(await readConfig(url)), ...overrides });
  }
}

/** 마크업으로 쓴 표를 만든다. 잘못된 설정은 요소 안에 알리고 이벤트로도 보낸다. */
async function declareGrid(element) {
  // 문서를 읽는 중이면 자식 요소가 아직 없을 수 있다.
  if (document.readyState === "loading") {
    await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
  }
  try {
    const options = await readMarkup(element);
    if (!options) return;
    await during(element, options, () => configure(element, options, loadCore));
  } catch (error) {
    const code = codeOf(error, "OPTION_INVALID");
    const locale = element.getAttribute("locale");
    const messages = messagesOf(hasLocale(locale) ? locale : "ko");
    element.textContent = messages[`error.${code}`] ?? messages["error.UNKNOWN"];
    element.dispatchEvent(new CustomEvent("omgr-error", { bubbles: true, detail: { code, requestId: null, path: error?.path ?? null } }));
  }
}

OmgrGridElement.useDeclaration(declareGrid);
if (globalThis.customElements && !customElements.get("omgr-grid")) customElements.define("omgr-grid", OmgrGridElement);

/** 서버와 같은 규칙으로 값을 가린다. */
export async function mask(rule, value) {
  if (value === null || value === undefined) return value;
  const checked = readMask(rule, "text", "mask");
  if (typeof checked === "function" || checked === null) throw new OmgrError("OPTION_INVALID", "mask");
  await loadCore();
  return JSON.parse(wasm.maskValues(ruleText(checked), JSON.stringify([String(value)])))[0];
}

export { definePlugin, followEvents, followSocket, followStream, fromGraphql, fromIndexedDb, fromJson, fromMemory, fromRest, linkGrids, loadTheme, OmgrError, OmgrGridElement, printGrids, register, registerLocale, registerTheme, createSplit, renderWith, setLoadingStyle, showLoading, transferRows };
