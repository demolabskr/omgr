// 다시 하기까지 기다리기. 간격과 횟수는 핵심 로직이 정하고 여기서는 기다리기만 한다.

/** 기다리는 동안 `skip()`을 부르면 바로 끝난다. 취소하면 던진다. */
export function pauseFor(ms, signal) {
  let skip;
  const done = new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new DOMException("cancelled", "AbortError"));
    };
    const end = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      resolve();
    };
    const timer = setTimeout(end, ms);
    skip = end;
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
  return { done, skip };
}

/** 서버가 청한 시간(초). 없거나 숫자가 아니면 undefined다. */
export const retryAfterOf = (error) => (Number.isFinite(error?.retryAfter) ? error.retryAfter : undefined);

/** 기다리는 시간의 남은 초. 0으로 보이는 채로 멈춘 것 같지 않게 1부터 센다. */
export const secondsLeft = (until, now = Date.now()) => Math.max(Math.ceil((until - now) / 1000), 1);
