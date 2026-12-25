// 파일 엔진과의 경계. 처음 쓸 때만 내려받고 Worker에 맡긴다. 오래 걸리거나 취소하면 Worker를 끊는다.

import { OmgrError } from "./core.js";
import { FileDesk } from "./file-desk.js";

/** 한 가지 일에 쓰는 시간(ms) */
const PATIENCE = 30_000;

/** 엔진의 오류 글자는 `코드`나 `코드:{"limit": …}`다. */
function errorOf(text) {
  if (typeof text !== "string") return new OmgrError("FILE_DAMAGED");
  const colon = text.indexOf(":");
  if (colon < 0) return new OmgrError(text);
  const error = new OmgrError(text.slice(0, colon));
  try {
    error.detail = JSON.parse(text.slice(colon + 1));
  } catch {
    error.detail = {};
  }
  return error;
}

const cancelled = () => new DOMException("cancelled", "AbortError");

export class FileEngine {
  #worker = null;
  #desk = null;
  #waiting = new Map();
  #next = 1;
  #patience;

  constructor({ patience = PATIENCE } = {}) {
    this.#patience = patience;
  }

  /** Worker를 만들 수 없는 환경(보안 정책, 오래된 브라우저)이면 null이다. */
  #open() {
    if (this.#worker) return this.#worker;
    try {
      this.#worker = new Worker(new URL("./file-worker.js", import.meta.url), { type: "module", name: "omgr-file" });
    } catch {
      return null;
    }
    this.#worker.addEventListener("message", ({ data: { id, result, error } }) => {
      const waiting = this.#waiting.get(id);
      this.#waiting.delete(id);
      if (error === undefined) waiting?.resolve(result);
      else waiting?.reject(errorOf(error));
    });
    // 모듈을 내려받지 못했거나 메모리가 모자라 멈췄다.
    this.#worker.addEventListener("error", (event) => {
      event.preventDefault();
      this.stop(new OmgrError("FILE_ENGINE_FAILED"));
    });
    return this.#worker;
  }

  /** 하던 일과 읽은 파일을 모두 버린다. */
  stop(error = cancelled()) {
    this.#worker?.terminate();
    this.#worker = null;
    this.#desk = null;
    const waiting = [...this.#waiting.values()];
    this.#waiting.clear();
    for (const { reject } of waiting) reject(error);
  }

  /** `here`면 Worker를 쓰지 않는다. 작은 파일은 화면에서 바로 만드는 편이 빠르다. */
  async run(name, args = {}, { signal = null, transfer = [], here = false } = {}) {
    if (signal?.aborted) throw cancelled();
    const worker = here ? null : this.#open();
    if (!worker) return this.#here(name, args);
    const id = this.#next;
    this.#next += 1;
    let timer;
    const stop = () => this.stop();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      return await new Promise((resolve, reject) => {
        this.#waiting.set(id, { resolve, reject });
        timer = setTimeout(() => this.stop(new OmgrError("FILE_TIMEOUT")), this.#patience);
        worker.postMessage({ id, name, args }, transfer);
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }
  }

  /** Worker 없이 화면에서 바로 한다. 큰 파일이면 잠시 멈출 수 있다. */
  async #here(name, args) {
    this.#desk ??= (async () => {
      const api = await import("./wasm/omgr_file_web.js");
      await api.default();
      return new FileDesk(api);
    })();
    const desk = await this.#desk;
    try {
      return desk.run(name, args);
    } catch (error) {
      throw errorOf(error);
    }
  }
}
