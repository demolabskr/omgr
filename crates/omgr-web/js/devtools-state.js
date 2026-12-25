// 표의 상태를 이름과 건수로 요약한다. 값, 검색어와 행 키는 옮기지 않는다.

import { safePath } from "./devtools-record.js";
import { VERSION } from "./version.js";

/** 기본은 꺼져 있고 옵션으로 켜는 기능 */
const FEATURES = ["editing", "formulas", "find", "views", "jobs", "exporting", "printing", "importing", "tree", "group", "panel", "cache", "reveal", "aggregates", "parent", "audit"];

/** 상세 조건에 든 규칙의 수 */
const rulesIn = (condition) => (condition === null || condition === undefined ? 0 : (condition.all ?? condition.any)?.reduce((sum, part) => sum + rulesIn(part), 0) ?? 1);

/** `inner`는 표의 안쪽이다. 떼어 둔 표면 옵션으로 아는 것만 있다. */
export function readSnapshot({ id, options, plugins, view }) {
  const base = { grid: id, version: VERSION, attached: Boolean(view?.snapshot), plugins: plugins?.known.size ?? 0 };
  if (!options) return base;
  const look = { locale: options.locale, theme: view?.theme ?? options.theme, density: view?.density ?? options.density, layout: options.layout.preset };
  const features = FEATURES.filter((name) => options[name] !== null && options[name] !== undefined && options[name] !== false);
  const known = { ...base, source: options.loadPage ? "loadPage" : options.loadRows ? "loadRows" : "rows", paging: options.paging, features, look };
  if (!view?.snapshot) return known;
  const { status, error, query, total, matched, selectedCount, allSelected } = view.snapshot;
  const items = view.columns.snapshot.items.filter(({ kind }) => kind === "column");
  const pinned = items.filter(({ pin }) => pin).length;
  return {
    ...known, status, error: error ?? null, connection: view.connection,
    page: query.page, pageSize: query.pageSize, total, matched: matched ?? null, selected: selectedCount, selectedAll: allSelected,
    search: query.search !== "", filters: Object.keys(query.filters).length, conditions: rulesIn(query.condition), sort: query.sort.map(({ key, direction }) => ({ column: key, direction })),
    columns: { visible: view.columns.visible.length, hidden: items.filter(({ hidden }) => hidden).length, pinned },
    rows: { received: view.rows.received().length, kept: options.local ? view.source.known.length : null, drawn: [...view.rows.drawn()].length, virtual: Boolean(view.rows.virtual) },
    unsaved: view.edits ? view.edits.counts.rows : null,
    permissions: Object.fromEntries(Object.entries(view.permitted).filter(([, allowed]) => typeof allowed === "boolean")),
  };
}

/** 켠 플러그인과 실패한 까닭 */
export function readPluginList({ plugins }, names) {
  if (!plugins) return [];
  return plugins.list().map(({ id, version, status, requiredBy, uses }) => {
    const { failure } = plugins.known.get(id);
    const path = status === "failed" && failure?.path ? safePath(failure.path, names) : null;
    return { id, version, status, requiredBy, uses: uses.map((at) => safePath(at, names)), code: status === "failed" ? failure?.code ?? "PLUGIN_FAILED" : null, path };
  });
}

/** 쓰는 중인 메모리(바이트). 잴 수 없으면 null이다. `load`가 참일 때만 핵심 모듈을 읽는다. */
export async function readMemory(load) {
  const page = globalThis.performance?.memory?.usedJSHeapSize ?? null;
  let core = null;
  if (load) {
    try {
      // 표가 이미 읽은 모듈이라 다시 내려받지 않는다.
      const { default: init } = await import("./wasm/omgr_web.js");
      core = (await init()).memory.buffer.byteLength;
    } catch {
      // 묶는 도구가 모듈을 옮겼으면 잴 수 없는 것으로 보인다.
    }
  }
  return { page, core };
}
