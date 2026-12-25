// 계층형 표의 옵션. 규약은 docs/tree.md다.

import { OmgrError } from "./core.js";
import { KINDS as GROUP_KINDS, kindFits } from "./options-group.js";
import { readFunction } from "./registry.js";

const PAGES = ["roots", "rows", "children"];
const MATCHES = ["path", "only", "subtree"];
const ORDERS = ["siblings", "roots", "children", "flat", "given"];
const SELECTS = ["single", "shown", "all"];
const SCOPES = ["descendants", "children", "leaves", "shown", "matched"];
const KINDS = ["sum", "avg", "min", "max", "count"];
/** 부모를 적는 방식 */
const FORMS = ["parent", "children", "path"];
/** 서버 처리에서 한 번에 펼치며 받을 하위 행의 기본 한도 */
const LIMIT = 1000;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value !== "";
const isCount = (value) => Number.isSafeInteger(value) && value > 0;

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

function oneOf(list, value, path) {
  check(list.includes(value), path);
  return value;
}

/** 행을 옮길 수 있는 화면. 적지 않으면 옮길 수 없다. */
function readMove(move, { form, field, rowKey, local, sort }) {
  if (move === undefined || move === null || move === false) return null;
  const given = move === true ? {} : move;
  check(isObject(given), "tree.move");
  for (const name of Object.keys(given)) check(["into", "reorder", "confirm", "can", "save"].includes(name), `tree.move.${name}`);
  const { into = true, reorder = true, confirm = "parent" } = given;
  for (const [name, value] of Object.entries({ into, reorder })) check(typeof value === "boolean", `tree.move.${name}`);
  check(into || reorder, "tree.move.into");
  check(typeof confirm === "boolean" || confirm === "parent", "tree.move.confirm");
  const save = readFunction(given.save, "tree.move.save");
  // 서버에 있는 자료를 화면에서만 옮기면 저장된 것처럼 보인다.
  check(local || save !== null, "tree.move.save");
  // 계층을 펴서 보이는 표에는 옮길 자리가 없다. 경로가 곧 키면 옮길 때마다 다른 행이 된다.
  check(sort !== "flat" && !(form === "path" && field === rowKey), "tree.move");
  return { into, reorder, confirm, can: readFunction(given.can, "tree.move.can"), save };
}

/** `true`면 모두, 숫자면 그 단계까지 펼친다. */
function depthOf(expanded) {
  if (expanded === true) return null;
  if (expanded === false) return 0;
  check(Number.isSafeInteger(expanded) && expanded >= 0, "tree.expanded");
  return expanded;
}

export function readTree(tree, { local, list, columns, rowKey, readSort }) {
  if (tree === undefined || tree === null) return null;
  check(isObject(tree), "tree");
  const forms = FORMS.filter((name) => tree[name] !== undefined);
  // 서버 처리는 응답의 `nodes`가 관계를 알려 주므로 적지 않아도 된다.
  check(forms.length === 1 || (!local && forms.length === 0), "tree.parent");
  const [form = null] = forms;
  const { separator = "/", column = null, load = "expand", childPageSize = 50, maxDepth = null, match = "path", sort = "siblings", select = "single" } = tree;
  if (form) check(isText(tree[form]), `tree.${form}`);
  check(isText(separator), "tree.separator");
  check(column === null || columns.some(({ key }) => key === column), "tree.column");
  check(load === "expand" || load === "all" || isCount(load), "tree.load");
  check(isCount(childPageSize), "tree.childPageSize");
  check(maxDepth === null || isCount(maxDepth), "tree.maxDepth");
  const expandLimit = tree.expandLimit === undefined ? (local ? null : LIMIT) : tree.expandLimit;
  check(expandLimit === null || isCount(expandLimit), "tree.expandLimit");
  const page = list ? "rows" : oneOf(PAGES, tree.page ?? "roots", "tree.page");
  const loadChildren = readFunction(tree.loadChildren, "tree.loadChildren");
  const loadLeaves = readFunction(tree.loadLeaves, "tree.loadLeaves");
  oneOf(SELECTS, select, "tree.select");
  // 보이는 행을 서버가 펴 주는 방식이 아니면 하위 행을 받을 길이 있어야 한다.
  check(local || page === "rows" || loadChildren !== null, "tree.loadChildren");
  check(local || select !== "all" || loadLeaves !== null, "tree.loadLeaves");
  for (const name of ["accordion", "counts", "lines", "trail", "stick"]) check(tree[name] === undefined || typeof tree[name] === "boolean", `tree.${name}`);
  const levels = Array.isArray(sort) && sort.map((item, index) => {
    const at = `tree.sort[${index}]`;
    const read = readSort(item, at);
    check(read.every(({ key }) => columns.some((column) => column.key === key && column.sortable)), at);
    return read;
  });
  return {
    form, field: form && tree[form], separator, column, load, page, childPageSize, maxDepth, expandLimit,
    expanded: depthOf(tree.expanded ?? 0),
    accordion: tree.accordion ?? false,
    match: oneOf(MATCHES, match, "tree.match"),
    sort: levels || oneOf(ORDERS, sort, "tree.sort"),
    select, counts: tree.counts ?? true, icon: tree.icon === "folder" ? "folder" : readFunction(tree.icon, "tree.icon"), lines: tree.lines ?? false, trail: tree.trail ?? false, stick: tree.stick ?? false, levelOf: readFunction(tree.levelOf, "tree.levelOf"), loadChildren, loadLeaves,
    move: readMove(tree.move, { form, field: form && tree[form], rowKey, local, sort }),
  };
}

/** 상위 행의 셀에 보일 소계 */
export function readRollup(rollup, type, path, { grouped = false } = {}) {
  if (rollup === undefined || rollup === null) return null;
  const given = isObject(rollup) ? rollup : { kind: rollup };
  const { kind, scope = "descendants", own = false } = given;
  // 묶음의 소계는 통계와 날짜, 글자 열의 집계도 쓴다.
  check(typeof kind === "function" || (grouped ? GROUP_KINDS : KINDS).includes(kind), `${path}.kind`);
  check(grouped ? kindFits(kind, type) : type === "number", path);
  oneOf(SCOPES, scope, `${path}.scope`);
  check(typeof own === "boolean", `${path}.own`);
  return { kind, scope, own };
}
