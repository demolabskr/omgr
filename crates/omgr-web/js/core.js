// WebAssembly 핵심 로직과의 경계. 오류 코드 변환과 JSON 해석을 여기서만 한다.

const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

export class OmgrError extends Error {
  /**
   * @param {string} code 표시 문구와 무관한 오류 코드
   * @param {string | null} [path] 옵션 오류의 위치
   */
  constructor(code, path = null, options = undefined) {
    super(path ? `${code}: ${path}` : code, options);
    this.name = "OmgrError";
    this.code = code;
    this.path = path;
  }
}

/** 열의 권한이 바꾸지 못하게 한 간편 필터인지 */
export const isLocked = (options, key) => options.columns.some((column) => column.key === key && column.permissions.filter === false);

/** 연결 함수가 던진 값에서 코드만 꺼낸다. 원본 문구는 쓰지 않는다. */
export function codeOf(error, fallback = unnamed(error)) {
  const code = error?.code;
  return typeof code === "string" && CODE.test(code) ? code : fallback;
}

/** 엔진을 읽다가 난 오류. 받지 못한 것과, 받았는데 보안 정책 등으로 실행하지 못한 것을 가른다. */
export function engineCode(error) {
  const { CompileError, LinkError, RuntimeError } = globalThis.WebAssembly ?? {};
  const broken = [EvalError, CompileError, LinkError, RuntimeError].some((Kind) => Kind && error instanceof Kind);
  return broken ? "ENGINE_FAILED" : codeOf(error, "NETWORK_ERROR");
}

/** 코드 없이 실패한 요청. fetch는 연결하지 못하면 TypeError를 던진다. */
function unnamed(error) {
  const offline = globalThis.navigator?.onLine === false;
  return offline || error instanceof TypeError || error?.name === "TimeoutError" ? "NETWORK_ERROR" : "SERVER_ERROR";
}

export function isAccessCode(code) {
  return code === "ACCESS_DENIED" || code === "SESSION_EXPIRED";
}

export function guard(run) {
  try {
    return run();
  } catch (error) {
    if (typeof error !== "string") throw error;
    // OPTION_INVALID만 `코드:경로` 형식이다.
    const colon = error.indexOf(":");
    if (colon < 0) throw new OmgrError(error);
    throw new OmgrError(error.slice(0, colon), error.slice(colon + 1));
  }
}

export class Core {
  #inner;
  /** 복귀 상태의 정렬이나 표시 개수를 쓸 수 없어 처음 값으로 바꿨는지 */
  adjusted = false;

  constructor(GridCore, options) {
    this.#inner = guard(() => new GridCore(JSON.stringify(coreConfig(options))));
    if (options.initialState) {
      try {
        this.adjusted = this.call("restore", JSON.stringify(options.initialState));
      } catch (error) {
        this.free();
        throw error;
      }
    }
  }

  /** 문자열, 숫자, 참거짓은 그대로 넘긴다. 객체와 배열은 부르는 쪽에서 JSON으로 바꾼다. */
  call(name, ...args) {
    return guard(() => this.#inner[name](...args));
  }

  /** JSON을 돌려주는 메서드에 쓴다. */
  json(name, ...args) {
    const text = this.call(name, ...args);
    return text == null ? null : JSON.parse(text);
  }

  free() {
    this.#inner.free();
  }
}

function coreConfig(options) {
  return {
    columns: options.columns.map(({ key, type, sortable, filterable, exportable, locked }) =>
      ({ key, type, sortable: sortable || locked.sort, filterable: filterable || locked.filter, exportable, sortLocked: locked.sort, filterLocked: locked.filter })),
    filters: options.filters.map(({ key, required, outer = false }) => ({ key, required, outer, locked: !outer && isLocked(options, key) })),
    pageSize: options.pageSize,
    pageSizes: options.pageSizes,
    defaultSort: options.defaultSort,
    defaultFilters: options.defaultFilters,
    defaultCondition: options.defaultCondition,
    maxSorts: options.maxSortKeys,
    blocks: options.paging !== "pages",
    cursor: options.paging === "cursor",
    permissions: options.permissions,
    exportConnected: options.exportConnected,
    detailConnected: Boolean(options.openDetail || options.detailHref || options.renderDetail),
    approvalConnected: Boolean(options.approveExport),
  };
}

/** 요청 키. 난수 함수가 없으면 추측할 수 있는 키를 만들지 않고 오류로 끝낸다. */
export function randomKey(source = globalThis.crypto) {
  if (typeof source?.randomUUID === "function") return source.randomUUID();
  const bytes = source.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
