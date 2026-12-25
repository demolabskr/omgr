// 단계마다 다른 셀, 편집기, 서식과 권한. 열의 자리와 너비는 모든 단계가 함께 쓴다. 규약은 docs/tree.md다.

import { OmgrError } from "./core.js";

/** 단계마다 바꿀 수 있는 것. 자료형, 너비, 정렬처럼 열 전체에 걸리는 것은 바꾸지 못한다. */
const OWN = ["cell", "editable", "editor", "rules", "format", "align", "options", "searchOptions", "permissions"];
/** 단계별 열에서 다시 읽은 것 가운데 쓰는 것. 나머지는 원래 열의 것이다. */
const READ = ["cell", "editable", "editor", "rules", "format", "align", "options", "searchOptions"];
const ACTIONS = ["detail", "copy", "select", "reveal", "edit", "delete"];

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

/** 단계에 없는 열. 자리만 지키고 값을 보이지 않는다. */
const blank = (column) => ({ ...column, blank: true, cell: null, editable: false, editor: null, rules: {}, format: null });

const narrowed = (own, given) => ({ ...given, ...Object.fromEntries(Object.entries(own).filter(([, allowed]) => allowed === false)) });

/** `raw`는 앱이 준 열, `columns`는 읽은 열이다. `readColumns`로 단계의 열을 원래 열과 같은 규칙으로 읽는다. */
export function readLevels(levels, { raw, columns, readColumns }) {
  if (levels === undefined || levels === null) return null;
  check(Array.isArray(levels) && levels.length > 0, "tree.levels");
  return levels.map((level, index) => {
    const path = `tree.levels[${index}]`;
    check(isObject(level), path);
    const { columns: given = {}, permissions = {} } = level;
    check(isObject(given), `${path}.columns`);
    check(isObject(permissions), `${path}.permissions`);
    for (const [name, allowed] of Object.entries(permissions)) check(ACTIONS.includes(name) && typeof allowed === "boolean", `${path}.permissions.${name}`);
    const own = new Map(Object.entries(given).map(([key, override]) => {
      const at = `${path}.columns.${key}`;
      const place = columns.findIndex((column) => column.key === key);
      check(place >= 0, at);
      const column = columns[place];
      if (override === false) return [key, blank(column)];
      check(isObject(override), at);
      for (const name of Object.keys(override)) check(OWN.includes(name), `${at}.${name}`);
      let read;
      try {
        [read] = readColumns([{ ...raw[place], ...override }]);
      } catch (error) {
        throw error instanceof OmgrError && error.path ? new OmgrError(error.code, error.path.replace("columns[0]", at)) : error;
      }
      // 화면에서 막은 동작을 단계에서 다시 풀지 않는다.
      return [key, { ...column, ...Object.fromEntries(READ.map((name) => [name, read[name]])), permissions: narrowed(column.permissions, read.permissions) }];
    }));
    return { columns: own, denied: new Set(ACTIONS.filter((name) => permissions[name] === false)) };
  });
}

/** 언어를 바꾸면 단계별 열의 이름도 고른다. */
export const localizeLevels = (levels, change) => levels && levels.map((level) => ({ ...level, columns: new Map([...level.columns].map(([key, column]) => [key, change(column)])) }));

export class Levels {
  #view;
  #failed = false;

  constructor(view) {
    this.#view = view;
  }

  get #option() {
    return this.#view.options.tree;
  }

  /** 맨 위 행이 0인 깊이. 화면에 없는 행은 자료의 상하 관계로 센다. */
  depthOf(key, row) {
    const { tree, source, edits, options } = this.#view;
    const known = tree?.node(key)?.depth;
    if (known !== undefined) return known;
    const above = (name) => source.parentOf?.(name) ?? null;
    const { form, field } = this.#option;
    // 저장하지 않은 새 행은 아직 자료에 없다.
    const fresh = options.local && !source.rowOf?.(key) ? row ?? edits?.freshRow(key) : null;
    let depth = 0;
    let at = above(key);
    if (fresh && form === "parent") at = typeof fresh[field] === "string" && fresh[field] !== "" ? fresh[field] : null;
    for (const seen = new Set([key]); at !== null && !seen.has(at); at = above(at)) {
      seen.add(at);
      depth += 1;
    }
    return depth;
  }

  /** 그 행에 쓰는 단계. 정한 단계보다 깊으면 마지막 것을 쓴다. */
  of(key, row) {
    const { levels, levelOf } = this.#option;
    if (!levels || typeof key !== "string") return null;
    const depth = this.depthOf(key, row);
    let at = depth;
    if (levelOf) {
      try {
        const given = row ?? this.#view.rows.rowOf(key) ?? this.#view.source.rowOf?.(key);
        const answer = levelOf({ key, row: given && { ...given }, depth });
        if (Number.isSafeInteger(answer) && answer >= 0) at = answer;
      } catch (error) {
        // 셀마다 부르므로 한 번만 알린다.
        if (!this.#failed) this.#view.handlerFailed(error);
        this.#failed = true;
      }
    }
    return levels[Math.min(at, levels.length - 1)];
  }

  columnOf(key, name, row) {
    return this.of(key, row)?.columns.get(name);
  }

  denies(action, key, column, row) {
    const level = this.of(key, row);
    return Boolean(level && (level.denied.has(action) || (column !== null && level.columns.get(column)?.permissions[action] === false)));
  }

  /** 한 단계라도 막은 동작인지 */
  varies(action) {
    return this.#option.levels.some(({ denied, columns }) => denied.has(action) || [...columns.values()].some(({ permissions }) => permissions[action] === false));
  }

  get editable() {
    return this.#option.levels.some(({ columns }) => [...columns.values()].some((column) => column.editable !== false));
  }
}
