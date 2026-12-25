// 서버 연결은 이 파일에만 있다. 다른 시스템에 붙일 때는 여기의 주소와 인증을 바꾼다.

/** `crypto.randomUUID`는 https나 localhost에서만 있다. 사내 주소를 http로 열어도 되게 한다. */
export const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** 서버의 오류 응답에서 코드와 요청 번호만 전달한다. */
class ApiError extends Error {
  constructor(code, requestId = null, columns = undefined, permissions = undefined, retryAfter = undefined) {
    super(code);
    this.code = code;
    this.requestId = requestId;
    // 권한을 잃은 열로 조회했을 때 표가 그 조건을 빼고 다시 조회하는 데 쓴다.
    this.columns = columns;
    // 검색이나 조건을 쓸 권한을 잃었을 때 표가 넣은 값을 지우고 멈추는 데 쓴다.
    this.permissions = permissions;
    // 서버가 바쁠 때 몇 초 뒤에 다시 하면 되는지 알린 값.
    this.retryAfter = retryAfter;
  }
}

export function createApi(user) {
  async function send(path, { body, signal } = {}) {
    const headers = { "x-demo-user": user };
    if (body) headers["content-type"] = "application/json";
    const response = await fetch(`/api${path}`, {
      method: body ? "POST" : "GET",
      headers,
      body: body && JSON.stringify(body),
      cache: "no-store",
      signal,
    });
    if (response.ok) return response;
    const problem = await response.json().catch(() => null);
    throw new ApiError(problem?.code ?? "SERVER_ERROR", problem?.requestId, problem?.columns, problem?.permissions, problem?.retryAfter);
  }

  async function json(path, options) {
    const response = await send(path, options);
    try {
      return await response.json();
    } catch (error) {
      if (options?.signal?.aborted) throw error;
      throw new ApiError("RESPONSE_INVALID");
    }
  }

  const file = async (path, signal) => {
    const response = await send(path, { signal });
    const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1];
    return { blob: await response.blob(), fileName: name ?? "orders" };
  };
  const act = (name) => ({ jobId, requestKey }, { signal }) => json(`/jobs/${encodeURIComponent(jobId)}/${name}`, { body: { requestKey }, signal });

  const job = ({ jobId }) => `/exports/${encodeURIComponent(jobId)}`;

  return {
    loadSession: ({ signal }) => json("/session", { signal }),
    loadOrder: (key, { signal }) => json(`/orders/${encodeURIComponent(key)}`, { signal }),

    /** 지금 조건에 맞는 모든 주문에서 찾는다. `findCells` 옵션에 넣는다. */
    findCells: (request, { signal }) => json("/orders/find", { body: request, signal }),

    // `editing` 옵션의 `save`와 `check`, `aggregate` 옵션에 넣는다.
    save: (request, { signal }) => json("/orders/save", { body: request, signal }),
    /** 실시간 연결, 잠금과 접속자. `session`은 화면마다 다른 이름이다. 서버는 이것으로 같은 사람의 두 탭을 구별한다. */
    live: (session) => ({
      // 브라우저의 WebSocket과 EventSource에는 머리글을 붙일 수 없다. 실제 시스템은 로그인한 쿠키로 사용자를 안다.
      url: (wire) => `/api/live/${wire}?${new URLSearchParams({ user, session })}`,
      save: (request, { signal }) => json("/orders/save", { body: { ...request, session }, signal }),
      acquire: (request, { signal }) => json("/locks/acquire", { body: { ...request, session }, signal }),
      renew: (request, { signal }) => json("/locks/renew", { body: { ...request, requestId: randomId(), session }, signal }),
      release: (request) => json("/locks/release", { body: { ...request, requestId: randomId(), session } }),
      /** SSE는 받기만 하므로 내 자리는 따로 보낸다. */
      share: (presence) => json("/live/presence", { body: { requestId: randomId(), session, presence } }),
    }),
    /** 이미 쓰는 주문 코드인지 서버에 묻는다. */
    checkCode: async ({ key, value }, { signal }) => (await json("/orders/check-code", { body: { code: value, key }, signal })).message,
    aggregate: (request, { signal }) => json("/orders/aggregate", { body: request, signal }),
    /** 다른 사용자의 수정을 흉내 내고 그 변경을 받는다. */
    pretend: (request) => json("/demo/edit", { body: request }),

    // 아래 두 함수는 `reveal` 옵션의 `load`와 `verify`에 넣는다.
    reveal: (request, { signal } = {}) => json("/orders/reveal", { body: request, signal }),
    // 실제 시스템에서는 여기서 인증 창을 띄우고 그 결과를 보낸다. 예제는 정해 둔 가상의 값을 보낸다.
    verifyIdentity: (request, { signal } = {}) => json("/orders/verify-identity", { body: { code: "demo-identity" }, signal }),
    // 감사 기록 하나나 배열을 보낸다.
    audit: (entries) => json("/audit", { body: entries }),
    /** 최근 감사 기록. 관리자(kim)만 볼 수 있다. */
    loadAudit: ({ signal } = {}) => json("/audit", { signal }),

    // 아래 함수는 createGrid 옵션에 그대로 넣는다.
    grid: {
      loadPage: (request, { signal }) => json("/orders/query", { body: request, signal }),
      verifySelection: async (request, { signal }) => (await json("/orders/verify", { body: request, signal })).keys,
      prepareExport: (request, { signal }) => json("/exports/prepare", { body: request, signal }),
      startExport: (request, { signal }) => json("/exports", { body: request, signal }),
      getExportStatus: (request, { signal }) => json(job(request), { signal }),
      downloadExport: (request, { signal }) => file(`${job(request)}/file`, signal),
    },

    // 창고 위치. `grid`는 createGrid 옵션에, `tree`는 그 `tree` 옵션에 넣는다.
    places: {
      grid: { loadPage: (request, { signal }) => json("/places/query", { body: request, signal }) },
      tree: {
        loadChildren: (request, { signal }) => json("/places/children", { body: request, signal }),
        loadLeaves: (request, { signal }) => json("/places/leaves", { body: request, signal }),
        move: { save: ({ moves }, { signal }) => json("/places/move", { body: { moves }, signal }) },
      },
    },

    // 판매 자료. `grid`는 createGrid 옵션에, `pivot`은 createPivot 옵션에 넣는다.
    sales: (rows = 1200) => ({
      grid: { loadPage: (request, { signal }) => json(`/sales/query?rows=${rows}`, { body: request, signal }) },
      pivot: {
        loadPivot: (request, { signal }) => json(`/sales/pivot?rows=${rows}`, { body: request, signal }),
        loadDetail: (request, { signal }) => json(`/sales/detail?rows=${rows}`, { body: request, signal }),
      },
    }),

    // `printing` 옵션에 넣는다. 서버가 대상과 권한을 다시 확인한다.
    printing: {
      check: (request, { signal }) => json("/orders/print/check", { body: request, signal }),
      loadRows: (request, { signal }) => json("/orders/print/rows", { body: request, signal }),
    },
    /** 서버에서 인쇄물을 만드는 작업을 흉내 낸다. 예제 서버는 인쇄물 대신 같은 범위의 엑셀 파일을 만든다. */
    sendPrint: async ({ scope, query, keys, excludedKeys, resultId, columns, reason }, { signal }) => {
      const { confirmationId } = await json("/exports/prepare", {
        body: { scope, query, resultId, columns, ...(keys ? { keys } : {}), ...(excludedKeys ? { excludedKeys } : {}), ...(reason ? { reason } : {}) }, signal,
      });
      return json("/exports", { body: { requestKey: randomId(), confirmationId }, signal });
    },

    // `jobs` 옵션에 넣는다.
    jobs: {
      // 고르지 않은 조건은 없다. 배열은 쉼표로 이어 보낸다.
      list: (request, { signal }) => json(`/jobs?${new URLSearchParams(Object.entries(request).filter(([, value]) => value !== undefined && value !== null))}`, { signal }),
      get: (request, { signal }) => json("/jobs/status", { body: request, signal }),
      prioritize: act("prioritize"),
      cancel: act("cancel"),
      retry: act("retry"),
      regenerate: act("regenerate"),
      download: ({ jobId }, { signal }) => file(`/jobs/${encodeURIComponent(jobId)}/file`, signal),
      errors: ({ jobId }, { signal }) => file(`/jobs/${encodeURIComponent(jobId)}/errors`, signal),
    },
    /** 오래 걸리는 작업을 흉내 낸다. */
    pretendJobs: (scripts, durationMs) => json("/demo/jobs", { body: { scripts, durationMs } }),
    /** 내보내기를 대기열에 넣고 작업의 한도를 정한다. 적지 않은 한도는 푼다. */
    limitJobs: (limits, exportDelayMs = 4000) => json("/demo", { body: { exportMode: "queued", exportDelayMs, limits } }),
    /** 다음 내보내기부터 승인을 받게 한다. */
    requireApproval: () => json("/demo", { body: { requires: ["approval"] } }),
    /** 다음 요청을 실패하게 한다. */
    failNext: (failNext) => json("/demo", { body: { failNext } }),

    // `importing` 옵션에 넣는다.
    importing: {
      check: (request, { signal }) => json("/imports/check", { body: request, signal }),
      apply: (request, { signal }) => json("/imports", { body: request, signal }),
    },
  };
}
