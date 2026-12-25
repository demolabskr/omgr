// 파일을 읽고 쓰는 Worker. 큰 파일을 다루는 동안에도 화면이 멈추지 않는다.

import init, * as api from "./wasm/omgr_file_web.js";
import { FileDesk } from "./file-desk.js";

/** 옮겨서 넘길 내용. 큰 파일을 베끼지 않는다. */
const bytesOf = (result) => [result, result?.bytes].filter((bytes) => bytes instanceof Uint8Array).map(({ buffer }) => buffer);

const ready = init().then(() => new FileDesk(api));

addEventListener("message", async ({ data: { id, name, args } }) => {
  try {
    const result = (await ready).run(name, args);
    postMessage({ id, result }, bytesOf(result));
  } catch (error) {
    // 엔진의 오류는 글자다. 셀 값은 들어 있지 않다.
    postMessage({ id, error: typeof error === "string" ? error : null });
  }
});
