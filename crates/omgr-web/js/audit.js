// 감사 기록을 앱에 넘긴다. 값, 검색어와 파일의 내용은 담지 않는다. 기준이 되는 기록은 서버가 남긴다.

import { randomKey } from "./core.js";

/** 한 기록에 담는 대상의 수 */
export const TARGET_LIMIT = 100;

export class Audit {
  #options;

  /** `options()`는 지금 옵션이다. */
  constructor(options) {
    this.#options = options;
  }

  get active() {
    return this.#options().audit !== null;
  }

  /** 앱이 던지거나 늦어도 사용자의 동작은 멈추지 않는다. */
  record(action, result, { source = "user", count, code, scope, targets, reason, changes } = {}) {
    const { audit, auditTargets, storage, label } = this.#options();
    if (!audit) return;
    const entry = { id: randomKey(), at: new Date().toISOString(), grid: storage?.menu ?? label, action, result, source };
    if (Number.isFinite(count)) entry.count = count;
    for (const [name, value] of Object.entries({ code, scope, reason })) if (typeof value === "string" && value !== "") entry[name] = value;
    if (auditTargets && targets?.length > 0) {
      entry.targets = targets.slice(0, TARGET_LIMIT).map(({ key, column }) => (typeof column === "string" ? { key, column } : { key }));
    }
    if (changes) entry.changes = changes;
    // 앱의 함수가 오래 걸려도 지금 그리는 화면을 막지 않는다.
    queueMicrotask(() => {
      try {
        Promise.resolve(audit(Object.freeze(entry))).catch(() => {});
      } catch {
        // 기록하지 못한 것은 앱이 알아서 다룬다.
      }
    });
  }
}
