// 서버 연결은 이 파일에만 있다. 다른 시스템에 붙일 때는 여기의 주소와 인증을 바꾼다.

/** 서버의 오류 응답에서 코드와 요청 번호만 전달한다. */
class ApiError extends Error {
  constructor(code, requestId = null) {
    super(code);
    this.code = code;
    this.requestId = requestId;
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
    throw new ApiError(problem?.code ?? "NETWORK_ERROR", problem?.requestId);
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

  const job = ({ jobId }) => `/exports/${encodeURIComponent(jobId)}`;

  return {
    loadSession: ({ signal }) => json("/session", { signal }),
    loadOrder: (key, { signal }) => json(`/orders/${encodeURIComponent(key)}`, { signal }),

    // 아래 함수는 createGrid 옵션에 그대로 넣는다.
    grid: {
      loadPage: (request, { signal }) => json("/orders/query", { body: request, signal }),
      verifySelection: async (request, { signal }) => (await json("/orders/verify", { body: request, signal })).keys,
      prepareExport: (request, { signal }) => json("/exports/prepare", { body: request, signal }),
      startExport: (request, { signal }) => json("/exports", { body: request, signal }),
      getExportStatus: (request, { signal }) => json(job(request), { signal }),
      downloadExport: async (request, { signal }) => {
        const response = await send(`${job(request)}/file`, { signal });
        const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1];
        return { blob: await response.blob(), fileName: name ?? "orders.xlsx" };
      },
    },
  };
}
