// 보기 저장의 서버 연결. `views.store`에 넣는 ViewStore 모양이다. 저장에 실패해도 이 기기에 대신 저장하지 않는다.

/** 서버의 오류 응답에서 코드만 전달한다. */
class ViewStoreError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function createViewStore(user, menu = "orders") {
  /** 사용자가 읽거나 저장한 때의 판. 그 뒤에 원본이 바뀌었으면 서버가 CONFLICT로 답한다. */
  const revisions = new Map();

  async function send(method, { id, body, signal } = {}) {
    const query = new URLSearchParams({ menu, ...(id === undefined ? {} : { id }) });
    const headers = { "x-demo-user": user };
    if (body) headers["content-type"] = "application/json";
    const response = await fetch(body ? "/api/views" : `/api/views?${query}`, {
      method,
      headers,
      body: body && JSON.stringify({ menu, ...body }),
      cache: "no-store",
      signal,
    });
    const answer = await response.json().catch(() => null);
    signal?.throwIfAborted();
    if (!response.ok) throw new ViewStoreError(answer?.code ?? "SERVER_ERROR");
    if (answer === null) throw new ViewStoreError("RESPONSE_INVALID");
    return answer;
  }

  return {
    async list({ signal } = {}) {
      const answer = await send("GET", { signal });
      // 목록을 다시 받았다고 읽어 둔 판을 올리지 않는다.
      for (const view of answer.views ?? []) if (!revisions.has(view.id)) revisions.set(view.id, view.revision);
      return answer;
    },
    async read({ id }, { signal } = {}) {
      const answer = await send("GET", { id, signal });
      revisions.set(id, answer.view?.revision);
      return answer;
    },
    async save({ id, name, scope, groups, settings }, { signal } = {}) {
      const body = { id, name, scope, settings, ...(groups ? { groups } : {}), ...(id === null ? {} : { revision: revisions.get(id) }) };
      const saved = await send("POST", { body, signal });
      revisions.set(saved.id, saved.revision);
      return saved;
    },
    async remove({ id }, { signal } = {}) {
      await send("DELETE", { id, signal });
      revisions.delete(id);
    },
    async setDefault({ id }, { signal } = {}) {
      await send("POST", { body: { action: "default", id }, signal });
    },
  };
}
