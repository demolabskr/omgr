// 개발 도구가 기록에 남겨도 되는 이름. 여기에 없는 글자는 값이 아니라 종류와 개수로만 남긴다.

/** createGrid의 옵션. 단위 시험이 index.d.ts와 견준다. */
export const OPTIONS = [
  "rows", "loadRows", "loadPage", "plugins", "parent", "columns", "rowKey", "label", "columnGroups", "theme", "region", "density", "rowSizing",
  "height", "bottomGap", "minHeight", "maxHeight", "resizableHeight", "layout", "toolbar", "commands", "icons", "components", "panel", "renderDetail",
  "views", "presets", "contextMenu", "interaction", "paging", "virtualScroll", "checkboxes", "motion", "pinnedRows", "summaryRows", "pinLimits", "formats",
  "settings", "pageSize", "pageSizes", "defaultSort", "defaultFilters", "defaultCondition", "filters", "initialState", "searchMode", "searchDelay",
  "advancedSearch", "multiSort", "maxSortKeys", "recentSearches", "storage", "pager", "rowClick", "detailHref", "renderExpanded", "detailGrid", "keys", "loading", "states",
  "permissions", "can", "reveal", "audit", "auditTargets", "auditValues", "editing", "formulas", "find", "findCells", "aggregates", "aggregate",
  "live", "presence", "split", "cards", "compare", "statusItems", "importing", "exporting", "jobs", "printing", "watermark", "tree", "group", "egress", "cache", "openDetail", "verifySelection",
  "prepareExport", "startExport", "getExportStatus", "downloadExport", "approveExport", "pollInterval", "locale", "direction", "messages",
];

/** 열의 옵션 */
export const COLUMN_OPTIONS = [
  "key", "title", "width", "flex", "minWidth", "maxWidth", "resizable", "movable", "hideable", "hidden", "wrap", "pin", "cell", "type", "align",
  "sortable", "filterable", "searchable", "exportable", "printable", "permissions", "editable", "formula", "formulas", "numeric", "editor", "compare",
  "rules", "duplicate", "import", "rollup", "group", "mask", "options", "searchOptions", "format",
];

/** 폐기 예정인 옵션과 대신 쓸 이름. 지금은 없다. */
export const DEPRECATED = {};

/** 오류 위치에 나오는 안쪽의 이름 */
const INNER = `acquire across action add addresses aliases animate apply approval areas as background bar basis block bold bottom by calculated cells centerHeight centerWidth check
  childPageSize children chunk coerce collapsed collapsible color column command config conflicts connection container css csv currency date decimal defaults delay
  depth description detail detect digits dimColor dimOpacity direction display dispose edges edit empty enabled end errors expanded expandLimit expr extend extends extras field fileName
  fill fiscalStart follow free from functions grids groups help highlight href html icon id idle includeChildren initial interval into items join json keep kind kinds
  left length levelOf levels limit limits lines list load loadChildren loadLeaves lock locked many mapping mask match max maxBytes maxDepth maxFiles maxLength maxRows me menu min minLength mode modes
  mount move name names nameValues near newTab nullText number offline omgr on op open order orientation own pace page paper parse paste path pattern photo place position preset
  priority read readonly reason refresh register release remove reorder render renew representative required requires resize retries right rounding row rowHeight rule run save scope scopes seconds select
  send separator server setOptions setup share sheets show side size skip sort source spinner spot start state statuses step steps stick store stored strict stringify style subtotal target test text time
  timeZone to tone tones top totals trail transfer undo unique unit unmount update user validate value values verify version view visibility weekStart when worker write zone`.split(/\s+/);

export const PATHS = new Set([...OPTIONS, ...COLUMN_OPTIONS, ...INNER]);

const SIDES = ["left", "right", "top", "bottom"];

/** 공개 메서드의 인수에서 이름을 남기는 자리. 적지 않은 자리는 종류와 개수만 남는다. */
export const ARGUMENTS = {
  on: ["event"], once: ["event"],
  setOptions: ["options"], runCommand: ["command"], openPanel: ["panel"],
  use: [], enablePlugin: ["plugin"], disablePlugin: ["plugin"], removePlugin: ["plugin"], configurePlugin: ["plugin"],
  setFilter: ["column"], setSort: ["column", ["asc", "desc"]], setPage: ["number"], setPageSize: ["number"], scrollToRow: ["number"],
  editCell: [null, "column"], getFormula: [null, "column"], setFormula: [null, "column"], focusCell: ["number", "number"], setLoading: [null, "flag", "column"],
  fillCells: [["down", "right"]], setConnection: [["online", "reconnecting", "offline"]],
  pinColumns: ["columns", SIDES], pinRows: [null, SIDES], setPinsCollapsed: ["flag"],
  moveColumn: ["column"], setColumnHidden: ["column", "flag"], setColumnWidth: ["column", "number"], fitColumns: ["columns"], setGroupCollapsed: [null, "flag"], resetColumn: ["column"],
  setTheme: ["theme"], setDensity: [["extraCompact", "compact", "standard", "comfortable", "large"]], setLocale: ["locale"],
};

/** 돌려준 수가 건수인 메서드. 다른 것이 돌려준 글자와 객체는 남기지 않는다. */
export const COUNTED = ["recalculate", "paste", "fillCells", "deleteRows", "restoreRows"];

/** 이벤트의 필드마다 남겨도 되는 낱말 */
export const FIELDS = {
  source: ["user", "api", "server", "remote"],
  kind: [
    "search", "filter", "condition", "sort", "page", "pageSize", "reset", "refresh", "view", "move", "hide", "width", "group", "density", "theme", "formats", "pin",
    "split", "cards", "apply", "save", "remove", "default", "use", "enable", "disable", "configure", "export", "import",
  ],
  status: [
    "idle", "loading", "ready", "empty", "noMatch", "denied", "failed", "invalidQuery", "needsInput", "invalidKeys", "active", "disabled", "removed",
    "queued", "preparing", "running", "writing", "zipping", "cancelling", "cancelled", "done", "partial", "expired",
  ],
  action: ["paste", "clear", "cut", "fill", "replace", "addRows", "duplicate", "undo", "redo", "edit", "delete", "revert"],
  scope: ["all", "page", "selected", "cells", "everything", "compare"],
  mode: ["append", "upsert", "update", "replace", "compare"],
  subtotal: ["none", "top", "bottom", "both", "collapsed"],
};
/** 수이거나 목록이면 개수를 남기는 필드 */
export const COUNTS = ["total", "count", "page", "pages", "rows", "cells", "keys", "columns", "changes", "formulas", "by", "added", "changed", "removed", "saved", "failed", "conflicts", "waiting", "elapsed"];
/** 참거짓을 남기는 필드 */
export const FLAGS = ["open", "all", "stopped", "removed"];
