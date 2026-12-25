// 행과 셀의 권한, 가린 셀의 판정. 화면 전체의 권한은 핵심 로직이 맡는다.
// 여기서 허용해도 서버가 다시 확인해야 한다. 화면은 쓸 수 없는 일을 미리 보이지 않게 할 뿐이다.

import { isHeadingKey } from "./group-text.js";

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const names = (value) => (Array.isArray(value) ? value.filter((name) => typeof name === "string") : []);

/** `capture()`한 둘이 다른지. 행의 판정은 양쪽에서 모두 받은 행만 견준다. */
export const accessDiffers = (before, after) =>
  before.all !== after.all || [...before.rows].some(([key, sign]) => after.rows.has(key) && after.rows.get(key) !== sign);

export class AccessLayer {
  #view;
  /** 서버가 알려 준 행별 거부: 키 → { deny, cells } */
  #denied = new Map();
  /** 서버가 가렸다고 알린 열. null이면 알리지 않았다. */
  #masked = null;
  /** 행마다 가린 열이 다를 때: 키 → 열 */
  #maskedRows = new Map();
  /** 서버가 거부한 명령 */
  #commands = {};
  /** 서버가 정한 반출의 제한 */
  egress = {};
  /** 고른 채 화면을 떠난 행에서 막힌 명령: 키 → 명령 */
  #refusals = new Map();

  constructor(view) {
    this.#view = view;
  }

  clear() {
    this.#reset();
    this.#refusals.clear();
  }

  #reset() {
    this.egress = {};
    this.#denied.clear();
    this.#masked = null;
    this.#maskedRows.clear();
    this.#commands = {};
  }

  /** 응답의 판정을 받는다. `fresh`면 새 결과이므로 앞선 것을 버린다. 모양이 다른 판정은 모두 거부로 본다. */
  adopt({ access = null, masked, permissions } = {}, { fresh = true, rows = [] } = {}) {
    if (fresh) this.#reset();
    this.adoptGlobal(permissions);
    if (isObject(access)) {
      for (const [key, rule] of Object.entries(access)) {
        const cells = isObject(rule?.cells) ? Object.entries(rule.cells).map(([column, actions]) => [column, names(actions)]) : [];
        this.#denied.set(key, { deny: isObject(rule) ? names(rule.deny) : ["detail", "copy", "select", "reveal"], cells: new Map(cells) });
      }
    }
    if (Array.isArray(masked)) this.#masked = new Set([...(this.#masked ?? []), ...names(masked)]);
    else if (isObject(masked)) {
      // 행별로 알리는 서버는 가리지 않은 행을 적지 않아도 된다.
      this.#masked ??= new Set();
      const { rowKey } = this.#view.options;
      for (const row of rows) if (typeof row?.[rowKey] === "string") this.#maskedRows.set(row[rowKey], new Set(names(masked[row[rowKey]])));
    }
  }

  /** 명령과 반출의 제한. 조회를 거절한 오류에 실린 것도 받는다. */
  adoptGlobal(permissions) {
    if (isObject(permissions?.commands)) this.#commands = permissions.commands;
    if (isObject(permissions?.egress)) this.egress = permissions.egress;
  }

  /** 가린 셀과 판정이 달라졌는지 견줄 글자. `keys`는 지금 받은 행이다. */
  capture(keys) {
    const rows = new Map([...keys].map((key) => {
      const { deny = [], cells = [] } = this.#denied.get(key) ?? {};
      return [key, JSON.stringify([[...deny].sort(), [...cells].sort(), [...(this.#maskedRows.get(key) ?? [])].sort()])];
    }));
    return { all: JSON.stringify([this.#masked && [...this.#masked].sort(), Object.entries(this.#commands).sort(), Object.entries(this.egress).sort()]), rows };
  }

  /** 그 셀이 가린 값인지 */
  masked(key, column) {
    if (this.#masked === null) return Boolean(this.#view.columnsByKey.get(column)?.mask);
    return this.#masked.has(column) || (this.#maskedRows.get(key)?.has(column) ?? false);
  }

  /** 행마다 따로 가린 셀 `[키, 열]` */
  get maskedCells() {
    return [...this.#maskedRows].flatMap(([key, names]) => [...names].map((name) => [key, name]));
  }

  /** 명령을 막았는지. 기본 명령과 앱의 명령에 함께 쓴다. */
  blocks(command) {
    return this.#view.options.permissions.commands?.[command] === false || this.#commands[command] === false;
  }

  /** 행이나 셀에 그 동작을 할 수 있는지. `column`이 null이면 행 전체다. 화면 전체의 권한은 보지 않는다. */
  allows(action, { key = null, column = null, row = key === null ? undefined : this.#view.rows.rowOf(key) }) {
    if (column !== null && this.#view.columnsByKey.get(column)?.permissions[action] === false) return false;
    if (key !== null && this.#view.levels?.denies(action, key, column, row)) return false;
    // 묶음의 줄은 원본 행이 아니다. 보이는 글자를 옮기는 일만 할 수 있다.
    if (isHeadingKey(key) && action !== "copy") return false;
    const rule = this.#denied.get(key);
    if (rule && (rule.deny.includes(action) || (column !== null && rule.cells.get(column)?.includes(action)))) return false;
    const { can } = this.#view.options;
    if (!can) return true;
    try {
      return can({ action, key, column, row: row && { ...row } }) === true;
    } catch (error) {
      this.#view.handlerFailed(error);
      return false;
    }
  }

  /** 쪽을 넘기기 전에 고른 행의 판정을 남긴다. 다시 받으면 새로 판정한다. `picked`는 지금 받은 행 가운데 고른 것이다. */
  remember(commands, picked, isPicked) {
    for (const key of [...this.#refusals.keys()]) if (!isPicked(key)) this.#refusals.delete(key);
    for (const key of picked) {
      const refused = commands.filter((name) => !this.allows(name, { key }));
      if (refused.length > 0) this.#refusals.set(key, new Set(refused));
      else this.#refusals.delete(key);
    }
  }

  /** 지금은 받지 않은 고른 행 가운데 그 명령을 막았던 행이 있는지 */
  refusedAway(command, isAway) {
    return [...this.#refusals].some(([key, names]) => names.has(command) && isAway(key));
  }

  /** 행이나 셀에 따라 갈리는 규칙이 있는지. 없으면 셀마다 묻지 않는다. */
  varies(action) {
    if (this.#view.options.can || this.#view.options.columns.some(({ permissions }) => permissions[action] === false) || this.#view.levels?.varies(action)) return true;
    return [...this.#denied.values()].some(({ deny, cells }) => deny.includes(action) || [...cells.values()].some((actions) => actions.includes(action)));
  }
}
