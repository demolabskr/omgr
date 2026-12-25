// 움직임. 위치와 투명도만 바꾸고 배치는 다시 계산하지 않는다. 마지막 모습은 움직임이 없을 때와 같다.
// 끝낼 때 animation.cancel()만 하면 되도록 `fill`에 기대지 않는다.

/** 200ms를 넘지 않는다. */
export const DURATION = 160;
/** 한 번에 이보다 많은 행이 바뀌면 바로 바꾼다. */
export const CHANGE_LIMIT = 60;

/** 운영체제에서 움직임을 줄였거나 `motion: "none"`인 표 안이면 false다. */
export function motionAllowed(element) {
  if (typeof element?.animate !== "function" || element.closest('[data-motion="none"]')) return false;
  return !globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** 열린 메뉴나 패널을 나타나게 한다. 화면에 넣은 뒤에 부른다. */
export function appear(element) {
  if (motionAllowed(element)) element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DURATION, easing: "ease-out" });
}

/** 사라지게 한다. 끝나면 이행하므로 그때 요소를 없애거나 숨긴다. */
export function vanish(element) {
  if (!motionAllowed(element)) return Promise.resolve();
  const animation = element.animate([{ opacity: 1 }, { opacity: 0 }], { duration: DURATION, easing: "ease-in", fill: "forwards" });
  // 요소를 다시 쓸 수 있도록 끝난 뒤에는 남기지 않는다.
  const done = () => animation.cancel();
  return animation.finished.then(done, done);
}

/** 한 표에서 진행 중인 움직임. 다시 그리기 전에 `finish`로 바로 끝낸다. */
export class Motion {
  #running = new Map();

  get active() {
    return this.#running.size > 0;
  }

  /** `cleanup`은 끝나거나 그만둘 때 한 번 부른다. */
  run(element, keyframes, { cleanup, ...options } = {}) {
    const animation = element.animate(keyframes, { duration: DURATION, easing: "ease-out", ...options });
    this.#running.set(animation, cleanup);
    const done = () => this.#end(animation);
    animation.finished.then(done, done);
    return animation;
  }

  #end(animation) {
    if (!this.#running.has(animation)) return;
    const cleanup = this.#running.get(animation);
    this.#running.delete(animation);
    animation.cancel();
    cleanup?.();
  }

  finish() {
    for (const animation of [...this.#running.keys()]) this.#end(animation);
  }
}

/** 값이 달라졌는지 견줄 글자. 배열이나 객체를 그 자리에서 고쳐 다시 줘도 알 수 있다. */
export function signature(value) {
  if (value === null || typeof value !== "object") return `${typeof value}:${String(value)}`;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

/**
 * 앞뒤의 행을 견줘 움직일 것을 정한다. 두 Map은 키마다 `{ top, values }`다. `top`이 null인 행은 옮기지 않는다.
 * `exists(key)`가 참이면 그려 두지 않았을 뿐 사라진 행이 아니다.
 * 앞선 행이 없거나 바뀌는 행이 `limit`를 넘으면 null이다.
 */
export function planRows(before, after, exists, limit = CHANGE_LIMIT) {
  if (before.size === 0) return null;
  const plan = { moved: [], appeared: [], vanished: [], changed: [] };
  const touched = new Set();
  for (const [key, now] of after) {
    const old = before.get(key);
    if (!old) {
      plan.appeared.push(key);
      touched.add(key);
      continue;
    }
    if (old.top !== null && now.top !== null && Math.abs(old.top - now.top) >= 1) {
      plan.moved.push(key);
      touched.add(key);
    }
    const columns = [...now.values].filter(([column, value]) => old.values.has(column) && old.values.get(column) !== value);
    if (columns.length > 0) {
      plan.changed.push([key, columns.map(([column]) => column)]);
      touched.add(key);
    }
  }
  for (const key of before.keys()) {
    if (after.has(key) || exists(key)) continue;
    plan.vanished.push(key);
    touched.add(key);
  }
  return touched.size > limit ? null : plan;
}
