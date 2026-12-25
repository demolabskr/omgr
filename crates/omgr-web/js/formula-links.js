// 식이 읽는 다른 표. 값은 확정된 것만 내주고 권한은 내주는 표의 것을 따른다.

import { plain } from "./sources.js";

/** 다른 표에서 값을 가져올 때 쓰는 이름. 앱의 메서드와 섞이지 않게 한다. */
export const LINK = Symbol("omgr link");

const refuse = (error) => ({ error });
const isCode = (value) => typeof value === "string" && /^#[A-Z0-9_/]+[!?]?$/.test(value);

/** 표 하나가 다른 표에 값을 내주는 창구. 화면을 다시 만들어도 남는다. */
export class GridLink {
  #live;
  #watchers = new Set();
  #told = false;

  /** `live()`는 지금 화면이다. 떼었으면 null이다. */
  constructor(live) {
    this.#live = live;
  }

  /** 값이 바뀔 때 부를 함수를 건다. 끊는 함수를 돌려준다. */
  watch(run) {
    this.#watchers.add(run);
    return () => this.#watchers.delete(run);
  }

  /** 자료가 바뀌었다. 한 번에 여러 번 바뀌어도 한 번만 알린다. */
  changed() {
    if (this.#told || this.#watchers.size === 0) return;
    this.#told = true;
    queueMicrotask(() => {
      this.#told = false;
      for (const run of [...this.#watchers]) run();
    });
  }

  /** 이 표의 식이 거쳐 거쳐 `target`을 읽는지 */
  reaches(target, seen = new Set()) {
    if (seen.has(this)) return false;
    seen.add(this);
    return (this.#live()?.formulas?.links() ?? []).some((link) => link === target || link.reaches(target, seen));
  }

  /** `{ columns: [{ key, title, values }] }`이나 읽을 수 없는 까닭 `{ error }` */
  read(asker) {
    const view = this.#live();
    if (!view?.snapshot || view.snapshot.status === "denied") return refuse(view?.snapshot ? "#PERMISSION!" : "#REF!");
    if (this === asker || this.reaches(asker)) return refuse("#CIRC!");
    const { access, options, snapshot, source, rows: shown } = view;
    let rows;
    if (options.local) {
      if (!["ready", "empty", "noMatch"].includes(snapshot.status)) return refuse("#N/A");
      rows = source.known;
    } else {
      const { search, filters, condition } = view.asked;
      const narrowed = search.trim() !== "" || Object.keys(filters).length > 0 || Boolean(condition);
      rows = shown.received();
      // 받은 일부의 합계를 전체의 합계로 보이지 않는다.
      if (view.tree || narrowed || rows.length !== snapshot.total) return refuse("#N/A");
    }
    const { rowKey } = options;
    return {
      columns: options.columns.map(({ key, title }) => ({
        key, title,
        values: !snapshot.columns.includes(key) || access.masked(null, key) ? null : rows.map((row) => {
          if (access.masked(row[rowKey], key)) return { error: "#PERMISSION!" };
          const value = plain(row[key]);
          return view.formulas && isCode(value) ? { error: value } : value;
        }),
      })),
    };
  }
}
