// 반출과 인쇄의 승인. 바로 답하지 못하는 승인은 앱이 `pending`으로 알리고, 여기서 간격을 두고 다시 묻는다.

import { pauseFor } from "./retry.js";

/** 다시 묻는 간격(초) */
const USUAL = 5;
const RANGE = [1, 600];

/**
 * 승인을 받으면 그 글자를, 받지 못했으면 빈 글자를 돌려준다. 거절은 앱이 `APPROVAL_REFUSED`를 던져 알린다.
 * 기다리는 동안 `waiting({ by, check })`를 부른다. `check()`는 바로 다시 묻는다.
 */
export async function askApproval(approve, request, { signal, waiting }) {
  let ticket;
  for (;;) {
    const answer = await approve({ ...request, ...(ticket === undefined ? {} : { ticket }) }, { signal });
    if (signal.aborted) return "";
    if (typeof answer?.approval === "string" && answer.approval !== "") return answer.approval;
    if (answer?.pending !== true) return "";
    ({ ticket = ticket } = answer);
    const seconds = Number.isFinite(answer.wait) ? Math.min(Math.max(answer.wait, RANGE[0]), RANGE[1]) : USUAL;
    const { done, skip } = pauseFor(seconds * 1000, signal);
    waiting({ by: typeof answer.by === "string" && answer.by !== "" ? answer.by : null, check: skip });
    try {
      await done;
    } catch {
      return "";
    }
  }
}

export const approvalText = ({ by }, t) => (by === null ? t("approvalWaitingAny") : t("approvalWaiting", { by }));
